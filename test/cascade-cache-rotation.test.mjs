import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTranslatorBridge } from '../src/bridge.mjs';
import {
  translateText,
  saveTranslatorSettings,
  clearGlobalTranslationCache,
  resetGoogleAiRotationState,
  resetGroqRotationState,
  isGoogleAiSlowModel,
  getGoogleAiModelStats,
  isAutonomousOrcaDispatch,
  GROQ_ROTATION_MODELS
} from '../src/core/translator.mjs';

function makeGoogleSse(text, sourceLanguage = 'ru') {
  const outJson = JSON.stringify({ sourceLanguage, parts: [text] });
  const sse = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: outJson }] } }] })}\n\n`;
  return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function makeChatJson(text, sourceLanguage = 'ru') {
  const outJson = JSON.stringify({ sourceLanguage, parts: [text] });
  return new Response(
    JSON.stringify({
      id: 'chat-1',
      choices: [{ index: 0, message: { role: 'assistant', content: outJson }, finish_reason: 'stop' }]
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

function makeCodexSse(text, sourceLanguage = 'ru') {
  const outJson = JSON.stringify({ sourceLanguage, parts: [text] });
  const sse =
    `event: response.completed\n` +
    `data: ${JSON.stringify({
      type: 'response.completed',
      response: { output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: outJson }] }] }
    })}\n\n`;
  return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

test('30-day persistent global cache & in-flight deduplication avoid redundant API calls', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-cache-test-'));
  let fetchCalls = 0;
  const mockFetch = async () => {
    fetchCalls++;
    await new Promise(r => setTimeout(r, 35));
    return makeChatJson('Check project build status');
  };

  try {
    const conn = {
      id: 'custom-openai',
      kind: 'chat_completions',
      baseURL: 'https://api.example.com/v1',
      model: 'fast-model',
      cacheDataDir: tmp
    };

    // 1. Concurrent identical calls share a single in-flight upstream request
    const [r1, r2] = await Promise.all([
      translateText({ text: 'Проверь статус сборки проекта', targetLanguage: 'en', connection: conn, apiKey: 'k', model: 'fast-model', fetchImpl: mockFetch }),
      translateText({ text: 'Проверь статус сборки проекта', targetLanguage: 'en', connection: conn, apiKey: 'k', model: 'fast-model', fetchImpl: mockFetch })
    ]);
    assert.equal(fetchCalls, 1);
    assert.equal(r1.text, 'Check project build status');
    assert.equal(r2.text, 'Check project build status');

    // 2. Subsequent call hits memory/disk cache with 0 API calls
    const r3 = await translateText({ text: 'Проверь статус сборки проекта', targetLanguage: 'en', connection: conn, apiKey: 'k', model: 'fast-model', fetchImpl: mockFetch });
    assert.equal(fetchCalls, 1);
    assert.equal(r3.cached, true);
    assert.equal(r3.text, 'Check project build status');
    assert.ok(fs.existsSync(path.join(tmp, 'translation-cache.json')));

    // 3. Clearing cache removes file and forces fresh upstream call
    clearGlobalTranslationCache(tmp);
    assert.equal(fs.existsSync(path.join(tmp, 'translation-cache.json')), false);
    const r4 = await translateText({ text: 'Проверь статус сборки проекта', targetLanguage: 'en', connection: conn, apiKey: 'k', model: 'fast-model', fetchImpl: mockFetch });
    assert.equal(fetchCalls, 2);
    assert.equal(r4.text, 'Check project build status');
  } finally {
    clearGlobalTranslationCache(tmp);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Google AI dual-key 429 cooldown failover, slow-model filter, and Groq rotation work cleanly', async () => {
  resetGoogleAiRotationState();
  resetGroqRotationState();

  assert.equal(isGoogleAiSlowModel('gemma-4-27b'), true);
  assert.equal(isGoogleAiSlowModel('gemini-4-pro'), true);
  assert.equal(isGoogleAiSlowModel('gemini-3.1-flash-lite'), false);

  // 1. Google AI dual-key failover on 429
  const seenGoogleAttempts = [];
  const mockGoogle = async (url, init = {}) => {
    const key = init.headers?.['x-goog-api-key'] || '';
    seenGoogleAttempts.push({ url: String(url), key });
    if (key === 'AIzaKeyOne') {
      return new Response(JSON.stringify({ error: { message: 'Quota exceeded, retryDelay: "30s"' } }), { status: 429 });
    }
    return makeGoogleSse('System diagnostics complete');
  };

  const gRes = await translateText({
    text: 'Диагностика системы завершена',
    targetLanguage: 'en',
    connection: {
      id: 'google-ai',
      kind: 'google_ai',
      baseURL: 'https://generativelanguage.googleapis.com/v1beta',
      model: 'gemini-3.1-flash-lite'
    },
    apiKey: 'AIzaKeyOne',
    apiKeys: ['AIzaKeyOne', 'AIzaKeyTwo'],
    model: 'gemini-3.1-flash-lite',
    fetchImpl: mockGoogle
  });
  assert.equal(gRes.text, 'System diagnostics complete');
  assert.equal(seenGoogleAttempts[0].key, 'AIzaKeyOne');
  assert.equal(seenGoogleAttempts[1].key, 'AIzaKeyTwo');
  const stats = getGoogleAiModelStats();
  assert.ok(stats.some(s => s.model === 'gemini-3.1-flash-lite' && s.samples >= 1));

  // 2. Groq fast rotation across models on 503
  const seenGroqModels = [];
  const mockGroq = async (_url, init = {}) => {
    const parsed = JSON.parse(String(init.body || '{}'));
    seenGroqModels.push(parsed.model);
    if (seenGroqModels.length === 1) {
      return new Response(JSON.stringify({ error: 'rate limited' }), { status: 503 });
    }
    return makeChatJson('Deploy the new release');
  };

  const qRes = await translateText({
    text: 'Выкати новый релиз',
    targetLanguage: 'en',
    connection: {
      id: 'groq',
      kind: 'chat_completions',
      baseURL: 'https://api.groq.com/openai/v1',
      model: GROQ_ROTATION_MODELS[0]
    },
    apiKey: 'gsk_test',
    model: GROQ_ROTATION_MODELS[0],
    fetchImpl: mockGroq
  });
  assert.equal(qRes.text, 'Deploy the new release');
  assert.equal(seenGroqModels[0], GROQ_ROTATION_MODELS[0]);
  assert.equal(seenGroqModels[1], GROQ_ROTATION_MODELS[1]);
  assert.equal(qRes.model, GROQ_ROTATION_MODELS[1]);
});

test('3-tier cascade fails over Primary -> Google AI -> Codex Backend (gpt-6-luna)', async () => {
  resetGoogleAiRotationState();
  const calls = [];
  let failGoogle = false;

  const mockCascadeFetch = async (url, init = {}) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('api.groq.com')) {
      return new Response('overloaded', { status: 503 });
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      if (failGoogle) return new Response('quota', { status: 429 });
      return makeGoogleSse('Tier two Google AI succeeded');
    }
    if (u.includes('chatgpt.com/backend-api/codex/responses')) {
      const body = JSON.parse(String(init.body || '{}'));
      assert.equal(body.model, 'gpt-6-luna');
      assert.equal(body.reasoning?.effort, 'none');
      return makeCodexSse('Tier three Codex Luna succeeded');
    }
    return new Response('not found', { status: 404 });
  };

  // Tier 1 (Groq fails) -> Tier 2 (Google AI succeeds)
  const rTier2 = await translateText({
    text: 'Проверь второй уровень каскада',
    targetLanguage: 'en',
    connection: {
      id: 'groq',
      kind: 'chat_completions',
      baseURL: 'https://api.groq.com/openai/v1',
      model: 'openai/gpt-oss-120b',
      enableCascade: true,
      googleFallbackKeys: ['AIzaCascadeKey1'],
      codexAuthOverride: { tokens: { access_token: 'codex-tok', account_id: 'acct-1' } }
    },
    apiKey: 'gsk_fail',
    model: 'openai/gpt-oss-120b',
    fetchImpl: mockCascadeFetch
  });
  assert.equal(rTier2.text, 'Tier two Google AI succeeded');
  assert.match(rTier2.model, /\(cascade\)$/);

  // Tier 1 (Groq fails) -> Tier 2 (Google AI 429) -> Tier 3 (Codex Luna succeeds)
  failGoogle = true;
  resetGoogleAiRotationState();
  const rTier3 = await translateText({
    text: 'Проверь третий уровень каскада',
    targetLanguage: 'en',
    connection: {
      id: 'groq',
      kind: 'chat_completions',
      baseURL: 'https://api.groq.com/openai/v1',
      model: 'openai/gpt-oss-120b',
      enableCascade: true,
      googleFallbackKeys: ['AIzaCascadeKey2'],
      codexAuthOverride: { tokens: { access_token: 'codex-tok', account_id: 'acct-1' } }
    },
    apiKey: 'gsk_fail',
    model: 'openai/gpt-oss-120b',
    fetchImpl: mockCascadeFetch
  });
  assert.equal(rTier3.text, 'Tier three Codex Luna succeeded');
  assert.equal(rTier3.model, 'gpt-6-luna (fallback)');
});

test('/raw bypass route, bypass headers, and dashboard secret redaction for customApiKey2 & providerKeys', async () => {
  assert.equal(isAutonomousOrcaDispatch({}, { 'x-agentlingua-bypass': '1' }), true);
  assert.equal(isAutonomousOrcaDispatch({}, { originator: 'orca_desktop' }), true);
  assert.equal(isAutonomousOrcaDispatch({ input: [{ role: 'user', content: 'Обычный запрос' }] }, {}), false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-raw-test-'));
  let upstreamSawText = '';
  const mockUpstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    upstreamSawText = JSON.stringify(body.input || '');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'resp_raw',
        status: 'completed',
        model: 'gpt-6.2-sol',
        output: [{ id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Raw English reply' }] }]
      })
    );
  });
  await new Promise(r => mockUpstream.listen(0, '127.0.0.1', r));
  const upPort = mockUpstream.address().port;

  const bridge = createTranslatorBridge({
    bridgeDir: tmp,
    codexHome: tmp,
    upstreamBaseUrl: `http://127.0.0.1:${upPort}/v1`,
    autoSyncPricing: false
  });
  saveTranslatorSettings(tmp, {
    connectionId: 'groq',
    customKind: 'chat_completions',
    customBaseUrl: 'https://api.groq.com/openai/v1',
    customApiKey: 'gsk_super_secret_primary_999',
    customApiKey2: 'AIzaSuperSecretSecondary888',
    model: 'openai/gpt-oss-120b'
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
    // 1. /raw/v1/responses bypasses translation completely
    const rawResp = await fetch(`http://127.0.0.1:${proxyPort}/raw/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer sk-test' },
      body: JSON.stringify({
        model: 'gpt-6.2-sol',
        stream: false,
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Сырой запрос без перевода' }] }]
      })
    });
    assert.equal(rawResp.status, 200);
    assert.ok(upstreamSawText.includes('Сырой запрос без перевода'));

    // 2. Dashboard snapshot never leaks customApiKey, customApiKey2, or providerKeys
    const snap = bridge.getSnapshot();
    const snapStr = JSON.stringify(snap);
    assert.ok(!snapStr.includes('gsk_super_secret_primary_999'));
    assert.ok(!snapStr.includes('AIzaSuperSecretSecondary888'));
    assert.equal(snap.translator.hasCustomApiKey, true);
    assert.equal(snap.translator.hasCustomApiKey2, true);
    assert.equal(snap.translator.providerKeys, undefined);

    // 3. clearTranslationCache action works
    const cleared = await bridge.dispatchDashboardAction('clearTranslationCache', {});
    assert.equal(cleared.cleared, true);
  } finally {
    bridge.close();
    proxyServer.close();
    mockUpstream.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
