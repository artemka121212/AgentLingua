import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROVIDER_PRESETS,
  detectLocalProviders,
  buildNativeCliModelList,
  recommendBestModels
} from '../src/core/providers.mjs';
import { createDashboardController } from '../src/dashboard.mjs';
import { TokenEconomicsEngine } from '../src/core/economics.mjs';
import { createTranslatorBridge } from '../src/bridge.mjs';

test('recommendBestModels ranks low-cost translation models first and disqualifies offline models', () => {
  const googleModels = [
    { id: 'gemini-4-argon', name: 'Gemini 4 Argon', eligible: true },
    { id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro', eligible: true },
    { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite', eligible: true },
    { id: 'gemini-2.5-flash-preview-tts', name: 'TTS', eligible: false }
  ];
  const r1 = recommendBestModels(googleModels, {
    kind: 'google_ai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    liveResults: {
      'gemini-3.1-flash-lite': { status: 'online', latencyMs: 850, placeholdersOk: true },
      'gemini-4-argon': { status: 'online', latencyMs: 2200, placeholdersOk: true }
    }
  });
  assert.equal(r1.best?.id, 'gemini-3.1-flash-lite');
  assert.equal(r1.candidates.some(c => c.id.includes('tts')), false);

  const openaiModels = [
    { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', eligible: true },
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', eligible: true }
  ];
  const r2 = recommendBestModels(openaiModels, {
    kind: 'responses',
    baseUrl: 'https://api.openai.com/v1',
    liveResults: {
      'gpt-6-luna': { status: 'offline', error: 'HTTP 404' },
      'gpt-6.2-astra': { status: 'online', latencyMs: 900, placeholdersOk: true }
    }
  });
  assert.equal(r2.best?.id, 'gpt-6.2-astra');

  const r3 = recommendBestModels(openaiModels, {
    kind: 'responses',
    baseUrl: 'https://api.openai.com/v1'
  });
  assert.equal(r3.best?.id, 'gpt-6-luna');
});

test('detectLocalProviders and native_cli routing work cleanly without secrets or OpenAI URL mangling', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-providers-test-'));
  try {
    const mockExec = (cmd, args) => {
      if (args[0] === 'gemini') return 'C:\\Users\\test\\AppData\\Roaming\\npm\\gemini.cmd\n';
      throw new Error('not found');
    };
    const mockFetch = async url => {
      if (String(url).includes(':1234/')) {
        return new Response(JSON.stringify({ data: [{ id: 'local-qwen-14b' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      throw new Error('ECONNREFUSED');
    };
    const detected = await detectLocalProviders({ dataDir: tmp, fetchImpl: mockFetch, execFileSyncImpl: mockExec });
    assert.ok(detected.length === PROVIDER_PRESETS.length);
    const cliGemini = detected.find(p => p.id === 'cli_gemini');
    assert.equal(cliGemini?.available, true);
    const lms = detected.find(p => p.id === 'lm_studio');
    assert.equal(lms?.available, true);
    assert.equal(lms?.detectedModelCount, 1);

    const cliModels = buildNativeCliModelList('cli://claude');
    assert.ok(cliModels.some(m => m.id === 'claude-haiku-4-5' && m.eligible));

    const bridge = createTranslatorBridge({
      bridgeDir: tmp,
      codexHome: tmp,
      translatorMode: 'native_cli',
      translatorBaseUrl: 'cli://gemini'
    });
    const addedCli = await bridge.dispatchDashboardAction('addPresetConnection', {
      presetId: 'cli_gemini',
      primary: true
    });
    assert.equal(addedCli.kind, 'native_cli');
    assert.ok(addedCli.modelsCount >= 3);
    const snap = bridge.getSnapshot();
    const cliConn = snap.connections.find(c => c.id === addedCli.id);
    assert.equal(cliConn?.kind, 'native_cli');
    assert.equal(cliConn?.baseUrl, 'cli://gemini');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('dashboard actions addPresetConnection, recommendModels, and applyRecommendedModel work end-to-end', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-dash-rec-'));
  try {
    const economics = new TokenEconomicsEngine({ dataDir: tmp, codexHome: tmp });
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes('/v1beta/models?pageSize=')) {
        return new Response(
          JSON.stringify({
            models: [
              { name: 'models/gemini-4-argon', displayName: 'Gemini 4 Argon', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-3.1-flash-lite', displayName: 'Gemini 3.1 Flash Lite', supportedGenerationMethods: ['generateContent'] }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.includes(':streamGenerateContent')) {
        const body = JSON.parse(init.body);
        const text = body.contents[0].parts[0].text;
        const payload = JSON.parse(text.slice(text.lastIndexOf('{"targetLanguage"')));
        const translatedParts = payload.parts.map(p =>
          String(p).replace('Привет! Проверь файл', 'Hello! Check file').replace('и переменную', 'and variable')
        );
        const sse = `data: ${JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ sourceLanguage: 'ru', parts: translatedParts }) }] } }]
        })}\n\n`;
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      throw new Error('Unexpected fetch ' + u);
    };

    const controller = createDashboardController({
      dataDir: tmp,
      codexHome: tmp,
      traRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
      adminToken: 'test-token-12345678901234567890123456789012',
      economics,
      fetchImpl: mockFetch,
      keyCodec: {
        protect: (_id, key) => {
          const p = path.join(tmp, 'cred.txt');
          fs.writeFileSync(p, key, 'utf8');
          return p;
        },
        read: p => fs.readFileSync(p, 'utf8')
      }
    });

    const added = await controller.dispatch('addPresetConnection', {
      presetId: 'google_ai_studio',
      apiKey: 'AIzaTestKey123',
      primary: true
    });
    assert.equal(added.kind, 'google_ai');
    assert.equal(added.modelsCount, 2);

    const rec = await controller.dispatch('recommendModels', {
      connectionId: added.id,
      liveTest: true,
      topN: 2
    });
    assert.equal(rec.best?.id, 'gemini-3.1-flash-lite');
    assert.equal(rec.best?.placeholdersOk, true);
    assert.equal(rec.testedCount, 2);

    const applied = await controller.dispatch('applyRecommendedModel', {
      connectionId: added.id,
      model: rec.best.id,
      makePrimary: true
    });
    assert.equal(applied.saved, true);
    assert.equal(applied.model, 'gemini-3.1-flash-lite');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
