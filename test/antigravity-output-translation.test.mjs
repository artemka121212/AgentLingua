import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createTranslatorBridge } from '../src/bridge.mjs';
import { saveTranslatorSettings, translateText } from '../src/core/translator.mjs';
import {
  buildNeutralEnglishRuleMarkdown,
  installAntigravityPlugin,
  syncAntigravityOutputRule
} from '../src/core/antigravity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const traRoot = path.resolve(__dirname, '..');

function makeMockTranslatorServer() {
  return http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'antigravity/gemini-3.5-flash-lite', object: 'model' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(raw || '{}');
      const msg = body.messages?.at(-1)?.content;
      const userPrompt = Array.isArray(msg) ? msg.map(p => p.text || '').join('') : String(msg || '');
      const jsonLine = userPrompt.slice(userPrompt.lastIndexOf('{"targetLanguage"'));
      const payload = JSON.parse(jsonLine);
      const toEn = payload.targetLanguage === 'en';
      const parts = (payload.parts || []).map(part => {
        const markers = [...String(part).matchAll(/__CT_[0-9a-f]+_\d+__/g)].map(m => m[0]);
        const suffix = markers.length ? ' ' + markers.join(' ') : '';
        if (toEn) {
          return `Check the gateway status and inspect configuration safely.${suffix}`;
        }
        return `Проверка шлюза выполнена успешно, конфигурация проверена и работает стабильно.${suffix}`;
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl_mock_1',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify({ sourceLanguage: toEn ? 'ru' : 'en', parts })
              },
              finish_reason: 'stop'
            }
          ]
        })
      );
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
}

test('buildNeutralEnglishRuleMarkdown & syncAntigravityOutputRule dynamically toggle EN-only vs native output rules without leaks', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-rule-sync-'));
  const geminiDir = path.join(tmp, 'gemini');
  const pluginsRoot = path.join(geminiDir, 'config', 'plugins');
  try {
    const ruleTranslate = buildNeutralEnglishRuleMarkdown({ outputMode: 'translate' });
    assert.match(ruleTranslate, /100% English Generation/);
    assert.match(ruleTranslate, /all user-facing replies/);
    assert.doesNotMatch(ruleTranslate, /translator|bridge/i);

    const ruleNative = buildNeutralEnglishRuleMarkdown({ outputMode: 'native' });
    assert.match(ruleNative, /same language as the user's request/);
    assert.match(ruleNative, /\[ENGLISH PROMPT SUMMARY\]/);
    assert.doesNotMatch(ruleNative, /translator|bridge/i);

    installAntigravityPlugin({
      pluginsRoot,
      sourceRoot: traRoot,
      dataDir: path.join(tmp, 'data'),
      geminiDir
    });

    const agentsPath = path.join(pluginsRoot, 'tra-translator', 'rules', 'AGENTS.md');
    const geminiMdPath = path.join(geminiDir, 'GEMINI.md');
    assert.match(fs.readFileSync(agentsPath, 'utf8'), /same language as the user's request/);
    assert.match(fs.readFileSync(geminiMdPath, 'utf8'), /same language as the user's request/);

    // Enabling translate mode switches both files to 100% EN generation
    const resTranslate = syncAntigravityOutputRule({
      pluginsRoot,
      geminiDir,
      enabled: true,
      outputMode: 'translate'
    });
    assert.equal(resTranslate.effectiveMode, 'translate');
    assert.match(fs.readFileSync(agentsPath, 'utf8'), /100% English Generation/);
    assert.match(fs.readFileSync(geminiMdPath, 'utf8'), /100% English Generation/);

    // Disabling translator automatically restores native reply guidance in both files
    const resOff = syncAntigravityOutputRule({
      pluginsRoot,
      geminiDir,
      enabled: false,
      outputMode: 'translate'
    });
    assert.equal(resOff.effectiveMode, 'native');
    assert.match(fs.readFileSync(agentsPath, 'utf8'), /same language as the user's request/);
    assert.match(fs.readFileSync(geminiMdPath, 'utf8'), /same language as the user's request/);

    // Re-enabling in translate mode switches back to 100% EN generation
    const resOn = syncAntigravityOutputRule({
      pluginsRoot,
      geminiDir,
      enabled: true,
      outputMode: 'translate'
    });
    assert.equal(resOn.effectiveMode, 'translate');
    assert.match(fs.readFileSync(agentsPath, 'utf8'), /100% English Generation/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Antigravity EN->RU output translation preserves code/links/embeds, records outputSavedTokens, and serves /api/live-chat + etag + retranslate', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-agy-out-'));
  const dataDir = path.join(tmp, 'data');
  const codexHome = path.join(tmp, 'codex');
  const geminiDir = path.join(tmp, 'gemini');
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(geminiDir, { recursive: true });

  const prevGeminiEnv = process.env.TRA_GEMINI_DIR;
  process.env.TRA_GEMINI_DIR = geminiDir;

  const mockLlm = makeMockTranslatorServer();
  await new Promise(r => mockLlm.listen(0, '127.0.0.1', r));
  const mockLlmPort = mockLlm.address().port;

  fs.mkdirSync(dataDir, { recursive: true });
  saveTranslatorSettings(dataDir, {
    enabled: true,
    antigravityOutputMode: 'translate',
    connectionId: 'custom-openai',
    customKind: 'chat_completions',
    customBaseUrl: `http://127.0.0.1:${mockLlmPort}/v1`,
    customApiKey: 'mock-key-123',
    model: 'antigravity/gemini-3.5-flash-lite',
    autoLanguage: true,
    targetLanguage: 'ru',
    showIndicators: false
  });

  const bridge = createTranslatorBridge({
    bridgeDir: dataDir,
    codexHome,
    translatorMode: 'chat_completions',
    translatorBaseUrl: `http://127.0.0.1:${mockLlmPort}/v1`,
    translatorApiKey: 'mock-key-123',
    autoSyncPricing: false
  });

  const bridgeServer = http.createServer(async (req, res) => {
    const handled = await bridge.handleHttpRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end('Not found');
    }
  });
  await new Promise(r => bridgeServer.listen(0, '127.0.0.1', r));
  const bridgePort = bridgeServer.address().port;

  try {
    const convId = '1b106062-test-4000-8000-000000000001';
    const inRes = await bridge.dispatchAction('antigravityTranslateInput', {
      conversationId: convId,
      text: 'Проверь шлюз и покажи статус сервисов.',
      stepIndex: 1,
      modelName: 'gemini-4-argon',
      geminiDir
    });
    assert.equal(inRes.translated, true);

    const enReply = [
      'System inspection completed successfully across all services.',
      '',
      'Updated [agy-hook.mjs](file:///C:/workspace/project/src/agy-hook.mjs) and generated the live panel.',
      '',
      '```powershell',
      'Get-Process node | Select-Object Id, ProcessName',
      '```',
      '',
      '<agent-embed src="file:///C:/artifacts/panel.html"></agent-embed>'
    ].join('\n');

    const outRes = await bridge.dispatchAction('antigravityTranslateOutput', {
      conversationId: convId,
      text: enReply,
      stepIndex: 2,
      userStepIndex: 1,
      modelName: 'gemini-4-argon',
      usage: { inputTokens: 200, cacheReadTokens: 1000, outputTokens: 120 },
      geminiDir
    });

    assert.equal(outRes.translated, true);
    assert.equal(outRes.targetLanguage, 'ru');
    assert.match(outRes.text, /file:\/\/\/C:\/workspace\/project\/src\/agy-hook\.mjs/);
    assert.match(outRes.text, /```powershell[\s\S]*Get-Process node/);
    assert.match(outRes.text, /<agent-embed src="file:\/\/\/C:\/artifacts\/panel\.html"><\/agent-embed>/);

    // Verify TokenEconomicsEngine captured positive output token savings
    const stats = await bridge.dispatchAction('stats');
    assert.ok(stats.kpi.turnsCount >= 1);
    assert.ok(stats.recentTurns[0].outputSavedTokens > 0, 'outputSavedTokens must be positive for EN->RU reply');

    // Verify GET /api/live-chat returns full translated turn & supports etag
    const chatRes = await fetch(
      `http://127.0.0.1:${bridgePort}/api/live-chat?conversationId=${encodeURIComponent(convId)}`
    );
    assert.equal(chatRes.status, 200);
    const chatJson = await chatRes.json();
    assert.equal(chatJson.ok, true);
    assert.equal(chatJson.value.conversationId, convId);
    assert.equal(chatJson.value.turns.length, 1);
    assert.equal(chatJson.value.turns[0].userOriginal, 'Проверь шлюз и покажи статус сервисов.');
    assert.match(chatJson.value.turns[0].replyTranslated, /Проверка шлюза выполнена успешно/);
    assert.ok(chatJson.value.turns[0].savedOutputTokens > 0);

    const etagRes = await fetch(
      `http://127.0.0.1:${bridgePort}/api/live-chat?conversationId=${encodeURIComponent(convId)}&etag=${encodeURIComponent(chatJson.value.etag)}`
    );
    const etagJson = await etagRes.json();
    assert.equal(etagJson.ok, true);
    assert.equal(etagJson.value.unchanged, true);

    // Backfill read-only transcript turns for another conversation and test retranslateTurn
    const conv2 = '2b206062-test-4000-8000-000000000002';
    const transcriptDir = path.join(geminiDir, 'antigravity', 'brain', conv2, '.system_generated', 'logs');
    fs.mkdirSync(transcriptDir, { recursive: true });
    const transcriptFile = path.join(transcriptDir, 'transcript.jsonl');
    fs.writeFileSync(
      transcriptFile,
      [
        JSON.stringify({
          step_index: 1,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          content: '<USER_REQUEST>\nHow is disk health?\n</USER_REQUEST>',
          created_at: '2026-11-21T03:00:00Z'
        }),
        JSON.stringify({
          step_index: 2,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          content: 'SMART checks passed on all drives with zero reallocated sectors.',
          tool_calls: [],
          model: 'gemini-4-argon',
          created_at: '2026-11-21T03:00:05Z'
        })
      ].join('\n') + '\n',
      'utf8'
    );

    const bfRes = await fetch(
      `http://127.0.0.1:${bridgePort}/api/live-chat?conversationId=${encodeURIComponent(conv2)}`
    );
    const bfJson = await bfRes.json();
    assert.equal(bfJson.ok, true);
    assert.equal(bfJson.value.turns.length, 1);
    assert.equal(bfJson.value.turns[0].backfilled, true);
    assert.equal(bfJson.value.turns[0].replyEn, 'SMART checks passed on all drives with zero reallocated sectors.');

    const retrRes = await bridge.dispatchAction('antigravityRetranslateTurn', {
      conversationId: conv2,
      turnId: bfJson.value.turns[0].id,
      geminiDir
    });
    assert.equal(retrRes.translated, true);
    assert.match(retrRes.turn.replyTranslated, /Проверка шлюза выполнена успешно/);
  } finally {
    if (prevGeminiEnv === undefined) delete process.env.TRA_GEMINI_DIR;
    else process.env.TRA_GEMINI_DIR = prevGeminiEnv;
    bridge.close();
    bridgeServer.close();
    mockLlm.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('agy-hook.mjs ignores [plan review] PreInvocation and translates terminal PLANNER_RESPONSE via local gateway', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-hook-sub-'));
  const dataDir = path.join(tmp, 'data');
  const codexHome = path.join(tmp, 'codex');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });

  const mockLlm = makeMockTranslatorServer();
  await new Promise(r => mockLlm.listen(0, '127.0.0.1', r));
  const mockLlmPort = mockLlm.address().port;

  saveTranslatorSettings(dataDir, {
    enabled: true,
    antigravityOutputMode: 'translate',
    connectionId: 'custom-openai',
    customKind: 'chat_completions',
    customBaseUrl: `http://127.0.0.1:${mockLlmPort}/v1`,
    customApiKey: 'mock-key-hook',
    model: 'antigravity/gemini-3.5-flash-lite',
    autoLanguage: true,
    targetLanguage: 'ru'
  });

  const bridge = createTranslatorBridge({
    bridgeDir: dataDir,
    codexHome,
    translatorMode: 'chat_completions',
    translatorBaseUrl: `http://127.0.0.1:${mockLlmPort}/v1`,
    translatorApiKey: 'mock-key-hook',
    autoSyncPricing: false
  });
  const server = http.createServer(async (req, res) => {
    const handled = await bridge.handleHttpRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  fs.writeFileSync(
    path.join(dataDir, 'gateway.json'),
    JSON.stringify({ port, pid: process.pid, adminToken: bridge.getAdminToken() }),
    'utf8'
  );

  const convId = 'hook-conv-123456';
  const transcriptPath = path.join(tmp, 'transcript.jsonl');
  const hookScript = path.join(traRoot, 'src', 'agy-hook.mjs');

  const runHook = inputObj =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [hookScript, '--data-dir', dataDir], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', d => (stdout += d));
      child.stderr.on('data', d => (stderr += d));
      child.on('error', reject);
      child.on('close', status => resolve({ status, stdout, stderr }));
      child.stdin.end(JSON.stringify(inputObj));
    });

  try {
    // 1. Real user turn PreInvocation
    fs.writeFileSync(
      transcriptPath,
      JSON.stringify({
        step_index: 10,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>\nПроверь диск.\n</USER_REQUEST>'
      }) + '\n',
      'utf8'
    );
    const runPreUser = await runHook({
      hookEventName: 'PreInvocation',
      conversationId: convId,
      transcriptPath,
      modelName: 'gemini-4-argon'
    });
    assert.equal(runPreUser.status, 0);
    const preOut = JSON.parse(runPreUser.stdout.trim());
    assert.ok(Array.isArray(preOut.injectSteps) && preOut.injectSteps.length === 1);
    const injectedMsg = preOut.injectSteps[0]?.systemMessage?.systemMessage || '';
    assert.match(injectedMsg, /^\[ENGLISH PROMPT SUMMARY\]/);
    assert.match(injectedMsg, /Check the gateway status/);
    assert.doesNotMatch(injectedMsg, /translator|bridge|<TRANSLATED_USER_REQUEST_EN>/i);
    assert.equal(preOut.injectSteps[0]?.systemMessage?.metadata, undefined);

    // 2. Hidden [plan review due] SYSTEM PreInvocation must NOT clobber lastUserOriginal
    fs.writeFileSync(
      transcriptPath,
      [
        JSON.stringify({
          step_index: 10,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          content: '<USER_REQUEST>\nПроверь диск.\n</USER_REQUEST>'
        }),
        JSON.stringify({
          step_index: 11,
          source: 'SYSTEM',
          type: 'USER_INPUT',
          content: '[plan review] Plan mode is on...'
        })
      ].join('\n') + '\n',
      'utf8'
    );
    const runPreReview = await runHook({
      hookEventName: 'PreInvocation',
      conversationId: convId,
      transcriptPath,
      modelName: 'gemini-4-argon'
    });
    assert.equal(runPreReview.status, 0);
    assert.equal(runPreReview.stdout.trim(), '{}');

    const hookStateAfter = JSON.parse(fs.readFileSync(path.join(dataDir, 'antigravity-hook-state.json'), 'utf8'));
    assert.equal(hookStateAfter.conversations[convId].lastUserOriginal, 'Проверь диск.');

    // 3. PostInvocation translates terminal PLANNER_RESPONSE and writes clean {}
    fs.writeFileSync(
      transcriptPath,
      [
        JSON.stringify({
          step_index: 10,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          content: '<USER_REQUEST>\nПроверь диск.\n</USER_REQUEST>'
        }),
        JSON.stringify({
          step_index: 12,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          content: 'Disk verification passed with zero errors.',
          tool_calls: [],
          input_tokens: 150,
          cache_read_tokens: 900,
          output_tokens: 30
        })
      ].join('\n') + '\n',
      'utf8'
    );

    const runPost = await runHook({
      hookEventName: 'PostInvocation',
      conversationId: convId,
      transcriptPath,
      modelName: 'gemini-4-argon'
    });
    assert.equal(runPost.status, 0);
    assert.equal(runPost.stdout.trim(), '{}');

    const tState = JSON.parse(fs.readFileSync(path.join(dataDir, 'translator-state.json'), 'utf8'));
    const rec = tState.threads[`antigravity:${convId}`];
    assert.ok(rec.turnFeed.length >= 1);
    const doneTurn = rec.turnFeed.find(x => x.plannerStepIndex === 12);
    assert.ok(doneTurn);
    assert.match(doneTurn.replyTranslated, /Проверка шлюза выполнена успешно/);
  } finally {
    bridge.close();
    server.close();
    mockLlm.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('multi-chunk translateText sends 1 part per request cleanly and preserves order', async () => {
  const seenPartCounts = [];
  const mockLlm = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(raw || '{}');
      const msg = body.messages?.at(-1)?.content;
      const userPrompt = Array.isArray(msg) ? msg.map(p => p.text || '').join('') : String(msg || '');
      const payload = JSON.parse(userPrompt.slice(userPrompt.lastIndexOf('{"targetLanguage"')));
      seenPartCounts.push(payload.parts.length);
      const parts = payload.parts.map((p, idx) => `Переведённый фрагмент #${idx + 1} (${String(p).slice(0, 12)})`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: JSON.stringify({ sourceLanguage: 'en', parts }) },
              finish_reason: 'stop'
            }
          ]
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(r => mockLlm.listen(0, '127.0.0.1', r));
  const port = mockLlm.address().port;

  try {
    const longParagraph = 'This detailed engineering diagnostics report confirms system health and cache efficiency. ';
    const longText = Array.from({ length: 110 }, (_, i) => `Section ${i + 1}: ${longParagraph}`).join('\n');
    const out = await translateText({
      text: longText,
      targetLanguage: 'ru',
      connection: {
        kind: 'chat_completions',
        baseURL: `http://127.0.0.1:${port}/v1`,
        model: 'antigravity/gemini-3.5-flash-lite'
      },
      apiKey: 'mock-key',
      model: 'antigravity/gemini-3.5-flash-lite'
    });
    assert.equal(out.translated, true);
    assert.ok(out.chunksTotal >= 3, `expected >= 3 chunks, got ${out.chunksTotal}`);
    assert.ok(seenPartCounts.every(n => n === 1), `each multi-chunk call must send 1 chunk, got ${seenPartCounts}`);
    assert.match(out.text, /Переведённый фрагмент #1/);
  } finally {
    mockLlm.close();
  }
});
