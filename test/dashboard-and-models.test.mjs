import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createTranslatorBridge } from '../src/bridge.mjs';
import { normalizeModel, parseModels } from '../src/core/lib.mjs';
import { rateFor, canonicalModel } from '../src/core/pricing.mjs';
import { inferDefaultModelRate, resolveOpenAiEncoding, calculateTurnEconomics } from '../src/core/economics.mjs';
import { installAntigravityPlugin, antigravityPluginStatus, parseAntigravityTranscript } from '../src/core/antigravity.mjs';

async function listenBridge(bridge) {
  const server = http.createServer(async (req, res) => {
    const handled = await bridge.handleHttpRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end('Not found');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { server, baseUrl: `http://127.0.0.1:${port}`, port };
}

test('new 2026 models resolve context, efforts, encoding, and tariff presets accurately', () => {
  const fable = normalizeModel({ id: 'dva/claude-fable-5-1-max' });
  assert.equal(fable.context, 1000000);
  assert.ok(fable.efforts.includes('max'));
  assert.equal(resolveOpenAiEncoding('dva/claude-fable-5-1-max'), 'cl100k_base');
  assert.equal(inferDefaultModelRate('dva/claude-fable-5-1-max').priceInPerMillion, 3.0);

  const oss = normalizeModel({ id: 'antigravity/gpt-oss-120b-medium' });
  assert.equal(resolveOpenAiEncoding('antigravity/gpt-oss-120b-medium'), 'o200k_harmony');
  assert.equal(rateFor('antigravity/gpt-oss-120b-medium').input, 0.15);

  const sonar = normalizeModel({ id: 'antigravity/gemini-4-hydrogen-sonar' });
  assert.equal(sonar.context, 1048576);
  assert.equal(canonicalModel('antigravity/gemini-4-hydrogen-sonar'), 'gemini-4-hydrogen');

  const gptMini = inferDefaultModelRate('gpt-5.4-mini');
  assert.equal(gptMini.priceInPerMillion, 0.75);
  assert.equal(gptMini.priceOutPerMillion, 4.5);

  assert.equal(inferDefaultModelRate('glm-5-3-flash').priceInPerMillion, 0.1);
  assert.equal(inferDefaultModelRate('swe-1-7-lightning').priceInPerMillion, 0.25);
  assert.equal(inferDefaultModelRate('minimax-m3.1-flash').priceInPerMillion, 0.15);
  assert.equal(inferDefaultModelRate('kimi-k3').priceInPerMillion, 2.0);
});

test('dashboard UI serves static assets with admin token, protects /api/action, and manages OmniRoute catalog without leaking secrets', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-dash-'));
  const bridgeDir = path.join(tmpRoot, 'data');
  const codexHome = path.join(tmpRoot, 'codex');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'model = "gpt-5.4"\n', 'utf8');

  const fakeModels = {
    object: 'list',
    data: [
      { id: 'antigravity/gemini-3.5-flash-lite', object: 'model', owned_by: 'antigravity' },
      { id: 'dva/claude-fable-5-1-max', object: 'model', owned_by: 'dva' },
      { id: 'gpt-5.4-mini', object: 'model', owned_by: 'openai' }
    ]
  };

  let lastUpstreamBody = null;
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/models')) {
      return new Response(JSON.stringify(fakeModels), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.endsWith('/chat/completions')) {
      lastUpstreamBody = JSON.parse(String(init.body || '{}'));
      const rawMsg = lastUpstreamBody.messages?.at(-1)?.content;
      const userPrompt = Array.isArray(rawMsg) ? rawMsg.map(p => p.text || '').join('') : String(rawMsg || '');
      let translated = 'OK';
      try {
        const parsedPrompt = JSON.parse(userPrompt);
        if (Array.isArray(parsedPrompt.parts)) {
          const markers = [...String(parsedPrompt.parts[0] || '').matchAll(/__CT_[a-f0-9]+_\d+__/g)].map(m => m[0]);
          translated = JSON.stringify({
            sourceLanguage: 'ru',
            parts: [`Hello! Check file ${markers[0] || ''} and variable ${markers[1] || ''}.`]
          });
        }
      } catch {}
      return new Response(
        JSON.stringify({
          id: 'cmpl-1',
          choices: [{ index: 0, message: { role: 'assistant', content: translated }, finish_reason: 'stop' }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  };

  const memKeys = new Map();
  const keyCodec = {
    protect: (id, plain) => {
      const f = path.join(bridgeDir, `${id}.mem`);
      memKeys.set(f, plain);
      fs.mkdirSync(bridgeDir, { recursive: true });
      fs.writeFileSync(f, 'enc', 'utf8');
      return f;
    },
    read: f => memKeys.get(f) || ''
  };

  const bridge = createTranslatorBridge({
    bridgeDir,
    codexHome,
    fetchImpl: mockFetch,
    autoSyncPricing: false,
    keyCodec
  });
  const { server, baseUrl } = await listenBridge(bridge);

  try {
    // 1. HTML + JS token injection + cross-site guard
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.match(htmlText, /TRA Translator/);

    const jsRes = await fetch(`${baseUrl}/renderer.js`);
    assert.equal(jsRes.status, 200);
    const jsText = await jsRes.text();
    const tokenMatch = /^window\.__CT_ADMIN_TOKEN__\s*=\s*"([a-f0-9]+)";/m.exec(jsText);
    assert.ok(tokenMatch, 'admin token should be injected in /renderer.js');
    const token = tokenMatch[1];

    const badOrigin = await fetch(`${baseUrl}/api/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site', 'x-codex-translate-token': token },
      body: JSON.stringify({ action: 'snapshot' })
    });
    assert.equal(badOrigin.status, 403);

    const postAction = async (action, payload = {}) => {
      const r = await fetch(`${baseUrl}/api/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-codex-translate-token': token },
        body: JSON.stringify({ action, payload })
      });
      assert.equal(r.status, 200);
      const data = await r.json();
      assert.equal(data.ok, true, `action ${action} failed: ${data.error}`);
      return data.value;
    };

    // 2. Save custom OmniRoute connection & verify secret stays out of snapshot
    const created = await postAction('createConnection');
    await postAction('saveConnection', {
      id: created.id,
      name: 'Test OmniRoute',
      kind: 'chat_completions',
      baseUrl: 'http://127.0.0.1:20128/v1',
      apiKey: 'sk-super-secret-value-1234',
      primary: true
    });

    const refreshed = await postAction('refreshModels', { id: created.id });
    assert.equal(refreshed.count, 3);

    const snap = await postAction('snapshot');
    const snapJson = JSON.stringify(snap);
    assert.ok(!snapJson.includes('sk-super-secret-value-1234'), 'snapshot must never expose raw API key');
    const customConn = snap.connections.find(c => c.id === created.id);
    assert.equal(customConn.hasKey, true);

    await postAction('selectTranslatorModel', { connectionId: created.id, model: 'antigravity/gemini-3.5-flash-lite' });
    const testRes = await postAction('testTranslator', { connectionId: created.id, model: 'antigravity/gemini-3.5-flash-lite' });
    assert.equal(testRes.status, 'online');
    assert.match(testRes.translatedSample, /src\/app\.mjs/);
    assert.ok(lastUpstreamBody?.model === 'antigravity/gemini-3.5-flash-lite');

    // 3. Economics actions
    const savedRate = await postAction('saveModelRate', { modelId: 'gpt-5.4-mini', priceInPerMillion: 0.8, priceOutPerMillion: 4.8 });
    assert.equal(savedRate.saved, true);
    const exported = await postAction('exportEconomics', { format: 'json' });
    assert.ok(String(exported.content || '').length > 10);
  } finally {
    bridge.close();
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('token economics scales only translatable dialogue tokens, never English code or system context', () => {
  const m = calculateTurnEconomics({
    inUncached: 100000,
    inCached: 900000,
    outEn: 1000,
    dialogueEnTokens: 200,
    historyEnTokens: 200,
    historyNativeTokens: 360, // kRatio = 1.8x -> +160 real prose tokens
    virtualOutTokens: 1800
  });
  // Input savings must equal only 160 tokens (1.8 - 1) * 200 dialogue tokens, NOT 800,000 fake tokens!
  assert.equal(m.inputSavedTokens, 160);
  assert.equal(m.outputSavedTokens, 800);
  assert.equal(m.savedTokens, 960);
  assert.equal(m.virtualIn, 1000160);
});

test('installAntigravityPlugin installs UI sidecar pane while preserving stealth mode', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-sidecar-'));
  const pluginsRoot = path.join(tmpRoot, 'plugins');
  const geminiDir = path.join(tmpRoot, 'gemini');
  try {
    const res = installAntigravityPlugin({
      pluginsRoot,
      geminiDir,
      dataDir: path.join(tmpRoot, 'data')
    });
    assert.equal(res.stealthMode, true);
    assert.equal(res.sidecarInstalled, true);
    const sidecarJson = JSON.parse(
      fs.readFileSync(path.join(res.pluginDir, 'sidecars', 'tra_dashboard', 'sidecar.json'), 'utf8')
    );
    assert.equal(sidecarJson.has_web_ui, true);
    assert.equal(sidecarJson.agent_permissions?.allows_user_interactions, false);
    assert.equal(sidecarJson.ui_config?.views?.[0]?.entrypoint, 'SIDECAR_UI_ENTRYPOINT_AUX_PANE');
    assert.ok(fs.existsSync(path.join(res.pluginDir, 'sidecars', 'tra_dashboard', 'main.mjs')));
    const st = antigravityPluginStatus({ pluginsRoot });
    assert.equal(st.sidecarInstalled, true);
    assert.equal(st.mcpInstalled, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('parseModels excludes TTS/image models and loadState preserves existing custom connection baseURL', async () => {
  const parsed = parseModels({
    data: [
      { id: 'models/gemini-2.5-flash-preview-tts', owned_by: 'google' },
      { id: 'models/nano-banana-pro-preview', owned_by: 'google' },
      { id: 'models/gemini-3.1-flash-lite', owned_by: 'google' }
    ]
  });
  assert.equal(parsed.find(m => m.id === 'models/gemini-2.5-flash-preview-tts').eligible, false);
  assert.equal(parsed.find(m => m.id === 'models/nano-banana-pro-preview').eligible, false);
  assert.equal(parsed.find(m => m.id === 'models/gemini-3.1-flash-lite').eligible, true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-preserve-url-'));
  fs.writeFileSync(
    path.join(tmp, 'translator.json'),
    JSON.stringify({
      version: 1,
      enabled: true,
      connectionId: 'conn_custom_1',
      model: 'models/gemini-3.1-flash-lite',
      customKind: 'chat_completions',
      customBaseUrl: 'http://127.0.0.1:20128/v1'
    })
  );
  fs.writeFileSync(
    path.join(tmp, 'state.json'),
    JSON.stringify({
      version: 1,
      selected: 'conn_custom_1',
      connections: {
        conn_custom_1: {
          id: 'conn_custom_1',
          name: 'Google AI Studio',
          kind: 'chat_completions',
          baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
          model: 'models/gemini-3.1-flash-lite',
          models: [{ id: 'models/gemini-3.1-flash-lite', eligible: true }]
        }
      }
    })
  );
  const bridge = createTranslatorBridge({
    bridgeDir: tmp,
    codexHome: path.join(tmp, '.codex'),
    autoSyncPricing: false
  });
  try {
    const snap = bridge.getSnapshot();
    const conn = snap.connections.find(c => c.id === 'conn_custom_1');
    assert.equal(conn.baseUrl, 'https://generativelanguage.googleapis.com/v1beta/openai');
  } finally {
    bridge.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('updated tariffs, translator cost accounting, and non-repeating transcript usage delta', () => {
  // 1. Updated tariffs in pricing.mjs & economics.mjs
  assert.equal(rateFor('gemini-3.1-flash-lite').input, 0.25);
  assert.equal(rateFor('gemini-3.1-flash-lite').output, 1.5);
  assert.equal(rateFor('gemini-4-carbon').input, 4);
  assert.equal(rateFor('gemini-4-carbon').output, 20);
  assert.equal(rateFor('gemini-4-hydrogen').input, 1.5);
  assert.equal(rateFor('gemini-4-hydrogen').output, 7.5);
  assert.equal(rateFor('gpt-6-luna').input, 0.1);
  assert.equal(rateFor('gpt-6-luna').output, 0.5);
  assert.equal(inferDefaultModelRate('models/gemini-3.1-flash-lite').priceInPerMillion, 0.25);
  assert.equal(inferDefaultModelRate('models/gemini-3.1-flash-lite').priceOutPerMillion, 1.5);
  assert.equal(inferDefaultModelRate('gpt-6-luna').priceInPerMillion, 0.1);

  // 2. Real translator token cost when translatorModel is set
  const turn = calculateTurnEconomics({
    inUncached: 1000,
    inCached: 9000,
    outEn: 200,
    translatorTokens: 2000,
    translatorInputTokens: 1000,
    translatorOutputTokens: 1000,
    translatorModel: 'models/gemini-3.1-flash-lite',
    pricing: inferDefaultModelRate('gemini-4-hydrogen-high')
  });
  // (1000*0.25 + 1000*1.5) / 1e6 = 0.00175
  assert.equal(Number(turn.translationCost.toFixed(6)), 0.00175);

  // 3. parseAntigravityTranscript respects sincePlannerStep so wakeups never double-count prior steps
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-transcript-delta-'));
  try {
    const tPath = path.join(tmp, 'transcript.jsonl');
    const lines = [
      { step_index: 1, type: 'USER_INPUT', content: '<USER_REQUEST>Привет</USER_REQUEST>' },
      { step_index: 2, type: 'PLANNER_RESPONSE', input_tokens: 1000, cache_read_tokens: 50000, output_tokens: 100, tool_calls: [{ name: 'run_command' }] },
      { step_index: 3, type: 'PLANNER_RESPONSE', input_tokens: 500, cache_read_tokens: 51000, output_tokens: 50, content: 'Waiting...' },
      { step_index: 4, type: 'SYSTEM_MESSAGE', content: 'Task finished' },
      { step_index: 5, type: 'PLANNER_RESPONSE', input_tokens: 300, cache_read_tokens: 51500, output_tokens: 80, content: 'Done!' }
    ];
    fs.writeFileSync(tPath, lines.map(x => JSON.stringify(x)).join('\n') + '\n');

    const first = parseAntigravityTranscript(tPath, { sincePlannerStep: -1 });
    assert.equal(first.maxPlannerStepIndex, 5);
    assert.equal(first.usage.inputTokens, 1800);
    assert.equal(first.usage.cacheReadTokens, 152500);
    assert.equal(first.usage.outputTokens, 230);

    const afterStep3 = parseAntigravityTranscript(tPath, { sincePlannerStep: 3 });
    assert.equal(afterStep3.usage.inputTokens, 300);
    assert.equal(afterStep3.usage.cacheReadTokens, 51500);
    assert.equal(afterStep3.usage.outputTokens, 80);

    const afterStep5 = parseAntigravityTranscript(tPath, { sincePlannerStep: 5 });
    assert.equal(afterStep5.usage.inputTokens, 0);
    assert.equal(afterStep5.usage.cacheReadTokens, 0);
    assert.equal(afterStep5.usage.outputTokens, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

