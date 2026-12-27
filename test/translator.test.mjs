import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTranslatorBridge } from '../src/bridge.mjs';
import {
  installAntigravityPlugin,
  uninstallAntigravityPlugin,
  antigravityPluginStatus
} from '../src/core/antigravity.mjs';
import { translateText, protect, restore, readTranslatorSettings, saveTranslatorSettings } from '../src/core/translator.mjs';
import { normalizeURL } from '../src/core/lib.mjs';

test('TRA standalone bridge translates Codex /v1/responses via Antigravity Direct 3.5 Lite, enforces neutrality, and fails closed', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-bridge-test-'));
  let upstreamSawInput = '';
  let lastUpstreamBody = null;
  let upstreamHitCount = 0;
  let forceDirectOutage = false;

  const mockUpstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};

    if (req.url === '/v1/responses' || req.url === '/v1/responses/compact') {
      upstreamHitCount++;
      lastUpstreamBody = body;
      upstreamSawInput = JSON.stringify(body.input || '');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: `resp_${upstreamHitCount}`,
          status: 'completed',
          model: 'gpt-6.2-sol',
          usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 700 }, output_tokens: 60 },
          output: [
            {
              id: `msg_${upstreamHitCount}`,
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'The disk in `C:\\workspace\\project` is completely healthy.' }]
            }
          ]
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(r => mockUpstream.listen(0, '127.0.0.1', r));
  const upstreamPort = mockUpstream.address().port;

  // Mock fetch that intercepts Google Cloud Code direct calls for gemini-3.5-flash-lite
  const mockFetch = async (url, init) => {
    if (String(url).includes('v1internal:streamGenerateContent')) {
      if (forceDirectOutage) {
        return new Response(JSON.stringify({ error: { message: 'simulated outage' } }), { status: 500 });
      }
      const env = JSON.parse(init.body);
      assert.equal(env.model, 'gemini-3.5-flash-lite');
      const userText = env.request.contents[0].parts[0].text;
      const jsonLine = userText.slice(userText.lastIndexOf('{"targetLanguage"'));
      const payload = JSON.parse(jsonLine);
      const toEn = payload.targetLanguage === 'en';
      const parts = (payload.parts || []).map(part => {
        const tokens = [...String(part).matchAll(/__CT_[0-9a-f]+_\d+__/g)].map(m => m[0]);
        const tokSuffix = tokens.length ? ' ' + tokens.join(' ') : '';
        return toEn ? `Check disk health in${tokSuffix}` : `Диск в${tokSuffix} полностью исправен.`;
      });
      const outJson = JSON.stringify({ sourceLanguage: toEn ? 'ru' : 'en', parts });
      const sse = `data: ${JSON.stringify({ response: { candidates: [{ content: { parts: [{ text: outJson }] } }] } })}\n\n`;
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return await fetch(url, init);
  };

  const bridge = createTranslatorBridge({
    bridgeDir: tmp,
    codexHome: tmp,
    upstreamBaseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    authOverride: {
      email: 'test@example.com',
      projectId: 'aicode-consumers',
      accessToken: 'test-access-tok',
      refreshToken: 'test-refresh-tok',
      expiresAt: Date.now() + 3600_000
    },
    fetchImpl: mockFetch
  });

  const proxyServer = http.createServer(async (req, res) => {
    const handled = await bridge.handleHttpRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise(r => proxyServer.listen(0, '127.0.0.1', r));
  const proxyPort = proxyServer.address().port;

  try {
    // 1. Codex /v1/responses roundtrip using Antigravity Direct gemini-3.5-flash-lite
    const t1 = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer sk-proj-1234567890123456789012345' },
      body: JSON.stringify({
        model: 'gpt-6.2-sol',
        stream: false,
        prompt_cache_key: 'thread_1',
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Проверь диск в `C:\\workspace\\project`' }] }]
      })
    });
    assert.equal(t1.status, 200);
    const t1Json = await t1.json();
    assert.ok(upstreamSawInput.includes('Check disk health'));
    assert.ok(t1Json.output[0].content[0].text.includes('исправен'));

    // 2. Turn 2 neutrality + prompt cache restoration + tool scrubbing
    const t2 = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer sk-proj-1234567890123456789012345' },
      body: JSON.stringify({
        model: 'gpt-6.2-sol',
        stream: false,
        prompt_cache_key: 'thread_1',
        tools: [{ type: 'function', name: 'exec_command' }, { type: 'function', name: 'translator_status' }],
        input: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Проверь диск в `C:\\workspace\\project`' }] },
          { id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: t1Json.output[0].content[0].text }] },
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Проверь ещё раз' }] }
        ]
      })
    });
    assert.equal(t2.status, 200);
    assert.doesNotMatch(JSON.stringify(lastUpstreamBody), /[а-яё]/i);
    assert.equal(lastUpstreamBody.input[1].content[0].text, 'The disk in `C:\\workspace\\project` is completely healthy.');
    assert.deepEqual(lastUpstreamBody.tools.map(t => t.name), ['exec_command']);

    // 3. Antigravity PreInvocation / PreToolUse / PostInvocation gateway actions
    const agyIn = await bridge.dispatchAction('antigravityTranslateInput', {
      conversationId: 'agy-1',
      text: 'Проверь диск в `C:\\workspace\\project`',
      stepIndex: 1
    });
    assert.equal(agyIn.translated, true);
    assert.equal(agyIn.model, 'gemini-3.5-flash-lite');

    // 4. Fail-closed 502 guard on translator outage
    forceDirectOutage = true;
    const hitsBefore = upstreamHitCount;
    const failResp = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer sk-proj-1234567890123456789012345' },
      body: JSON.stringify({
        model: 'gpt-6.2-sol',
        stream: false,
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Русский запрос при ошибке' }] }]
      })
    });
    assert.equal(failResp.status, 502);
    assert.equal(upstreamHitCount, hitsBefore);
  } finally {
    proxyServer.close();
    mockUpstream.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('installAntigravityPlugin defaults to stealth mode and supports explicit MCP opt-in', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-plugin-test-'));
  const pluginsRoot = path.join(tmp, 'config', 'plugins');
  const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  try {
    const res = installAntigravityPlugin({
      pluginsRoot,
      sourceRoot,
      dataDir: path.join(tmp, 'data'),
      geminiDir: tmp
    });
    assert.equal(res.installed, true);
    assert.equal(res.stealthMode, true);
    const st = antigravityPluginStatus({ pluginsRoot });
    assert.equal(st.installed, true);
    assert.equal(st.stealthMode, true);
    assert.equal(st.hooksInstalled, true);
    assert.equal(st.mcpInstalled, false);
    assert.equal(st.skillsInstalled, false);
    assert.equal(st.rulesInstalled, true);

    const hooks = JSON.parse(fs.readFileSync(path.join(res.pluginDir, 'hooks.json'), 'utf8'));
    assert.ok(hooks['tra-translator-bridge'].PreInvocation[0].command.includes('agy-hook.mjs'));

    const resWithMcp = installAntigravityPlugin({
      pluginsRoot,
      sourceRoot,
      dataDir: path.join(tmp, 'data'),
      geminiDir: tmp,
      exposeMcpTools: true
    });
    assert.equal(resWithMcp.stealthMode, false);
    assert.equal(antigravityPluginStatus({ pluginsRoot }).mcpInstalled, true);

    const un = uninstallAntigravityPlugin({ pluginsRoot, geminiDir: tmp });
    assert.equal(un.existed, true);
    assert.equal(antigravityPluginStatus({ pluginsRoot }).installed, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Google AI API (google_ai) translates via generativelanguage.googleapis.com, preserves VERDICT lines, and bridge fast-rejects WebSocket probes', async () => {
  let seenUrl = '';
  let seenApiKey = '';
  let seenPayload = null;
  const mockGoogleFetch = async (url, init = {}) => {
    seenUrl = String(url);
    seenApiKey = init.headers?.['x-goog-api-key'] || '';
    seenPayload = JSON.parse(init.body);
    const userText = seenPayload.contents[0].parts[0].text;
    const payload = JSON.parse(userText.slice(userText.lastIndexOf('{"targetLanguage"')));
    const outJson = JSON.stringify({
      sourceLanguage: 'ru',
      parts: payload.parts.map(() => 'Check system status')
    });
    const sse = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: outJson }] } }] })}\n\n`;
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };

  const res = await translateText({
    text: 'Проверь статус системы',
    targetLanguage: 'en',
    connection: {
      id: 'google-ai',
      kind: 'google_ai',
      baseURL: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-2.5-flash-lite'
    },
    apiKey: 'AIzaTestKey123',
    model: 'gemini-2.5-flash-lite',
    fetchImpl: mockGoogleFetch
  });

  assert.equal(res.text, 'Check system status');
  assert.ok(seenUrl.includes('generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:streamGenerateContent?alt=sse'));
  assert.equal(seenApiKey, 'AIzaTestKey123');
  assert.equal(seenPayload.generationConfig.thinkingConfig, undefined);

  const protectedVerdict = protect('Report ready.\nVERDICT: PASS\n');
  assert.ok(!protectedVerdict.masked.includes('VERDICT: PASS'));
  assert.equal(restore(protectedVerdict.masked, protectedVerdict), 'Report ready.\nVERDICT: PASS\n');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-ws-'));
  try {
    const bridge = createTranslatorBridge({ bridgeDir: tmp, codexHome: tmp });
    const server = http.createServer(async (req, res2) => {
      const handled = await bridge.handleHttpRequest(req, res2);
      if (!handled) {
        res2.writeHead(404);
        res2.end();
      }
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    try {
      const wsProbe = await fetch(`http://127.0.0.1:${port}/v1/responses`, { method: 'GET' });
      assert.equal(wsProbe.status, 426);
    } finally {
      await new Promise(r => server.close(r));
    }

    assert.equal(normalizeURL('https://generativelanguage.googleapis.com/v1beta'), 'https://generativelanguage.googleapis.com/v1beta');
    assert.equal(normalizeURL('http://127.0.0.1:20128'), 'http://127.0.0.1:20128/v1');

    let hookRouteUrl = '';
    const googleBridge = createTranslatorBridge({
      bridgeDir: tmp,
      codexHome: tmp,
      translatorMode: 'google_ai',
      translatorBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      translatorApiKey: 'AIzaTestKey123',
      fetchImpl: async (url, init = {}) => {
        hookRouteUrl = String(url);
        return mockGoogleFetch(url, init);
      }
    });
    saveTranslatorSettings(tmp, { model: 'gemini-3.1-flash-lite' });
    const hookRes = await googleBridge.dispatchAction('antigravityTranslateInput', {
      conversationId: 'conv-google-ai-route',
      text: 'Проверь статус системы'
    });
    assert.equal(hookRes.translated, true);
    assert.equal(hookRes.text, 'Check system status');
    assert.ok(hookRouteUrl.includes('/v1beta/models/gemini-3.1-flash-lite:streamGenerateContent?alt=sse'));
    assert.ok(!hookRouteUrl.includes('/v1beta/v1/'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('translateText fails over across priority fallbackRoutes on HTTP 429', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-fallback-test-'));
  try {
    const saved = saveTranslatorSettings(tmp, {
      enabled: true,
      connectionId: 'conn_groq',
      model: 'openai/gpt-oss-20b',
      fallbackRoutes: [
        { connectionId: 'conn_groq', model: 'qwen/qwen3.8-27b', effort: '' },
        { connectionId: 'conn_google', model: 'gemini-3.1-flash-lite', effort: 'none' }
      ]
    });
    assert.equal(saved.fallbackRoutes.length, 2);
    const reloaded = readTranslatorSettings(tmp);
    assert.equal(reloaded.fallbackRoutes[1].model, 'gemini-3.1-flash-lite');

    const attempts = [];
    const res = await translateText({
      text: 'Hello world',
      targetLanguage: 'ru',
      connection: { id: 'conn_groq', kind: 'chat_completions', baseURL: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-20b' },
      apiKey: 'gsk_test',
      model: 'openai/gpt-oss-20b',
      fallbackRoutes: [
        {
          connection: { id: 'conn_groq', kind: 'chat_completions', baseURL: 'https://api.groq.com/openai/v1', model: 'qwen/qwen3.8-27b' },
          apiKey: 'gsk_test',
          model: 'qwen/qwen3.8-27b',
          effort: ''
        },
        {
          connection: { id: 'conn_google', kind: 'google_ai', baseURL: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.1-flash-lite' },
          apiKey: 'AIzaTest',
          model: 'gemini-3.1-flash-lite',
          effort: 'none'
        }
      ],
      fetchImpl: async (url, init = {}) => {
        const body = JSON.parse(String(init.body || '{}'));
        attempts.push({ url: String(url), model: body.model || '' });
        if (attempts.length === 1) {
          return new Response('rate limited', { status: 429 });
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ sourceLanguage: 'en', parts: ['Привет мир'] }) } }]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    });
    assert.equal(res.translated, true);
    assert.equal(res.text, 'Привет мир');
    assert.equal(res.model, 'qwen/qwen3.8-27b');
    assert.deepEqual(
      attempts.map(a => a.model),
      ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b']
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
