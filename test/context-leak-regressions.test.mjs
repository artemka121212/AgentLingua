import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createTranslatorBridge } from '../src/bridge.mjs';
import {
  assertOutboundContextNeutrality,
  hasTargetLanguage,
  hasTranslatableNonLatinInCode,
  isAutonomousOrcaDispatch,
  saveTranslatorSettings
} from '../src/core/translator.mjs';
import { buildBootstrap, loadNativeScriptPair } from '../src/native/index.mjs';

const CYR = /[а-яё]/i;

function makeDeterministicMockTranslator() {
  return http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.method === 'GET' || req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gemini-3.5-flash-lite', object: 'model' }] }));
      return;
    }
    const body = JSON.parse(raw || '{}');
    const msg = body.messages?.at(-1)?.content;
    const userPrompt = Array.isArray(msg) ? msg.map(p => p.text || '').join('') : String(msg || '');
    const idx = userPrompt.lastIndexOf('{"targetLanguage"');
    const payload = JSON.parse(idx >= 0 ? userPrompt.slice(idx) : '{"parts":[]}');
    const toEn = payload.targetLanguage === 'en';
    const parts = (payload.parts || []).map(part => {
      const s = String(part);
      if (toEn) {
        return s.replace(/[а-яё]+/gi, 'english');
      }
      return `Переведено: ${s}`;
    });
    const outContent = JSON.stringify({ sourceLanguage: toEn ? 'ru' : 'en', parts });
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ id: 'mock_tr', choices: [{ index: 0, delta: { content: outContent } }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'mock_tr',
        choices: [{ index: 0, message: { role: 'assistant', content: outContent }, finish_reason: 'stop' }]
      })
    );
  });
}

test('Zero-leak unit guards: multiline unpaired backticks, markdown links, LaTeX, inline/fenced comments, and Orca false-positive', () => {
  // 1. Unpaired backtick across newlines must NOT hide Russian prose
  const unpaired = 'Check `start\nПривет мир, это русский текст в контексте\nend` now.';
  assert.equal(hasTargetLanguage(unpaired, 'en'), false);
  assert.throws(
    () => assertOutboundContextNeutrality({ input: [{ role: 'user', content: unpaired }] }),
    /Outbound neutrality guard/
  );

  // 2. Markdown link anchor text in Russian must NOT be stripped
  const mdLink = 'Please review [Отчёт по аудиту безопасности](https://example.com/report) now.';
  assert.equal(hasTargetLanguage(mdLink, 'en'), false);
  assert.throws(
    () => assertOutboundContextNeutrality({ input: [{ role: 'user', content: mdLink }] }),
    /Outbound neutrality guard/
  );

  // 3. LaTeX containing Russian must NOT be stripped
  const latexRu = 'Check formula \\(\\text{скорость} = x + y\\) now.';
  assert.equal(hasTargetLanguage(latexRu, 'en'), false);
  assert.throws(
    () => assertOutboundContextNeutrality({ input: [{ role: 'user', content: latexRu }] }),
    /Outbound neutrality guard/
  );

  // 4. Inline backticks and fenced comments with Russian prose are detected, while real disk paths stay preserved
  assert.equal(hasTranslatableNonLatinInCode('Fix `неправильный пароль` in auth.ts'), true);
  assert.equal(hasTranslatableNonLatinInCode('Fix:\n```js\n// Проверь утечку\nconst x = 1;\n```'), true);
  assert.equal(hasTranslatableNonLatinInCode('Fix:\n```js\n/* Блочный комментарий */\nconst x = 1;\n```'), true);
  assert.equal(hasTranslatableNonLatinInCode('Check `C:\\workspace\\проекты\\отчет.md` now.'), false);
  assert.equal(hasTranslatableNonLatinInCode('Check `invalid path /var/log/тест` now.'), false);
  // Engineering diameter symbol (Ø3.5 mm) must NOT be misclassified as Danish/Norwegian
  assert.equal(hasTargetLanguage('3-size fit-check plate (Ø3.5 + Ø4.5 + Ø6.0 mm, ~15 min print)', 'en'), true);
  // Developer inline code literal stays allowed (H05 compatibility)
  assert.doesNotThrow(() =>
    assertOutboundContextNeutrality({ input: [{ role: 'developer', content: 'Keep the literal `Да` as written.' }] })
  );

  // 5. Orca heuristic must NEVER bypass when human prompt contains Russian prose
  assert.equal(
    isAutonomousOrcaDispatch({
      input: [{ role: 'user', content: 'Проверь этот отчёт:\nVERDICT: PASS\nИ напиши итог.' }]
    }),
    false
  );
  // Still allows explicit pure-English VERDICT dispatch
  assert.equal(
    isAutonomousOrcaDispatch({
      input: [{ role: 'user', content: 'Review complete.\nVERDICT: PASS\n' }]
    }),
    true
  );
});

test('End-to-end zero-leak regression matrix across HTTP Proxy (/v1/responses) and Antigravity CDP (cdp_native)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-zero-leak-reg-'));
  const capturedUpstream = [];
  const mockTranslator = makeDeterministicMockTranslator();
  const mockUpstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    capturedUpstream.push(body);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'resp_1',
        status: 'completed',
        model: body.model || 'gpt-6-astra',
        output: [{ id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] }]
      })
    );
  });

  await new Promise(r => mockTranslator.listen(0, '127.0.0.1', r));
  await new Promise(r => mockUpstream.listen(0, '127.0.0.1', r));
  const trPort = mockTranslator.address().port;
  const upPort = mockUpstream.address().port;

  saveTranslatorSettings(tmp, {
    enabled: true,
    antigravityOutputMode: 'cdp_native',
    connectionId: 'custom-openai',
    customKind: 'chat_completions',
    customBaseUrl: `http://127.0.0.1:${trPort}/v1`,
    customApiKey: 'test-key',
    model: 'gemini-3.5-flash-lite',
    targetLanguage: 'ru',
    enableCascade: false,
    autoFallback: false
  });

  const bridge = createTranslatorBridge({
    bridgeDir: tmp,
    codexHome: tmp,
    translatorMode: 'chat_completions',
    translatorBaseUrl: `http://127.0.0.1:${trPort}/v1`,
    translatorApiKey: 'test-key',
    upstreamBaseUrl: `http://127.0.0.1:${upPort}/v1`,
    autoSyncPricing: false,
    keyCodec: { protect: () => '', read: () => 'test-key' }
  });

  const proxy = http.createServer(async (req, res) => {
    const ok = await bridge.handleHttpRequest(req, res);
    if (!ok) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise(r => proxy.listen(0, '127.0.0.1', r));
  const proxyPort = proxy.address().port;

  const [footers, adapter] = await loadNativeScriptPair();
  const bootstrap = buildBootstrap(30_000);
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    BigInt,
    URL,
    Intl,
    structuredClone,
    location: { origin: 'http://127.0.0.1:63690', pathname: '/c/conv-zero-leak-reg' },
    document: {
      hidden: false,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    __AGT_BINDING__(rawPayload) {
      const { id, data } = JSON.parse(rawPayload);
      if (data?.action === 'adapterReady') {
        queueMicrotask(() => sandbox.__AGT_RESOLVE__(id, true, null));
        return;
      }
      void bridge.nativeCdp
        .handleBridgeAction(data, {})
        .then(v => sandbox.__AGT_RESOLVE__(id, v ?? null, null))
        .catch(e => sandbox.__AGT_RESOLVE__(id, null, e.message));
    }
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.top = sandbox;
  vm.runInContext(`${bootstrap}\n${footers}\n${adapter}`, vm.createContext(sandbox));

  const cdpSent = [];
  const wrappedClient = sandbox.__JETSKI_LS_CLIENT_DECORATOR__({
    async sendUserCascadeMessage(req) {
      cdpSent.push(req);
      return { ok: true };
    },
    async handleCascadeUserInteraction(req) {
      cdpSent.push(req);
      return { ok: true };
    },
    async createTrigger(req) {
      cdpSent.push(req);
      return { ok: true };
    },
    async updateTrigger(req) {
      cdpSent.push(req);
      return { ok: true };
    },
    async putNativeMemory(req) {
      cdpSent.push(req);
      return { ok: true };
    },
    async getCascadeTrajectory() {
      return { trajectory: { steps: [] } };
    },
    async *streamAgentStateUpdates() {}
  });

  const cleanVectors = [
    ['unpaired backtick across newlines', 'Check `start\nПривет мир, это русский текст в контексте\nend` now.'],
    ['markdown link anchor', 'Please review [Отчёт по аудиту безопасности](https://example.com/report) now.'],
    ['markdown link with <path>', 'See [Итоговый отчёт](<C:/workspace/project/README.md>) please.'],
    ['inline backticks with pure Russian', 'Fix `неправильный пароль` in auth.ts.'],
    ['fenced code block // comment in EN prompt', 'Fix this:\n```js\n// Проверь утечку русского языка\nconst x = 1;\n```'],
    ['fenced code block /* */ comment in EN prompt', 'Fix this:\n```js\n/* Блочный комментарий */\nconst x = 1;\n```'],
    ['LaTeX math with Russian text', 'Check formula \\(\\text{скорость} = x + y\\) please.'],
    ['VERDICT line inside Russian prompt', 'Проверь этот отчёт:\nVERDICT: PASS\nИ скажи, всё ли чисто.'],
    [
      'Codex rollout JSON line inside system prompt',
      'Analyze this rollout and produce JSON with findings:\n{"type":"message","role":"user","content":[{"type":"input_text","text":"проведи аудит папки"}]}'
    ]
  ];

  try {
    for (const [label, prompt] of cleanVectors) {
      const httpRes = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-6-astra',
          stream: false,
          prompt_cache_key: `reg_${Math.random().toString(36).slice(2)}`,
          input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] }]
        })
      });
      assert.equal(httpRes.status, 200, `HTTP Proxy should succeed on ${label}`);
      const upJson = JSON.stringify(capturedUpstream.at(-1));
      assert.equal(CYR.test(upJson), false, `HTTP Proxy leaked Cyrillic on ${label}: ${upJson}`);

      await wrappedClient.sendUserCascadeMessage({
        cascadeId: 'conv-zero-leak-reg',
        items: [{ chunk: { case: 'text', value: prompt } }]
      });
      const cdpJson = JSON.stringify(cdpSent.at(-1));
      assert.equal(CYR.test(cdpJson), false, `CDP Native leaked Cyrillic on ${label}: ${cdpJson}`);
    }

    // Inline backtick mixing Russian prose + POSIX path translates prose while preserving path verbatim
    const mixedPathPrompt = 'Исправь ошибку `неверный путь /var/log/test.log` прямо сейчас.';
    const mixedRes = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-6-astra',
        stream: false,
        prompt_cache_key: 'reg_mixed_path',
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: mixedPathPrompt }] }]
      })
    });
    assert.equal(mixedRes.status, 200);
    const mixedSent = JSON.stringify(capturedUpstream.at(-1));
    assert.equal(CYR.test(mixedSent), false);
    assert.match(mixedSent, /\/var\/log\/test\.log/);

    // Inline backtick with Cyrillic disk path + Russian prose translates prose while preserving Cyrillic path
    const cyrPathPrompt = 'Исправь ошибку `неверный путь /var/log/тест` прямо сейчас.';
    const cyrPathRes = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-6-astra',
        stream: false,
        prompt_cache_key: 'reg_cyr_path',
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: cyrPathPrompt }] }]
      })
    });
    assert.equal(cyrPathRes.status, 200, 'Preserved Cyrillic filesystem path inside inline backtick must not cause false 502');
    const cyrPathSent = capturedUpstream.at(-1).input[0].content[0].text;
    assert.match(cyrPathSent, /\/var\/log\/тест/);
    assert.doesNotMatch(cyrPathSent, /неверный|путь|Исправь/);

    // Unmapped handleCascadeUserInteraction case translates Russian feedback/reason fields while preserving non-prose contract fields
    await wrappedClient.handleCascadeUserInteraction({
      cascadeId: 'conv-zero-leak-reg',
      interaction: {
        interaction: {
          case: 'confirmCommand',
          value: {
            toolCallId: 'call_123',
            approved: false,
            rejectReason: 'Не запускай эту команду'
          }
        }
      }
    });
    const sentInteraction = cdpSent.at(-1).interaction.interaction.value;
    assert.equal(sentInteraction.toolCallId, 'call_123');
    assert.equal(sentInteraction.approved, false);
    assert.equal(CYR.test(sentInteraction.rejectReason), false, 'handleCascadeUserInteraction rejectReason must be translated');

    // Unquoted Cyrillic file path in Antigravity CDP must preserve path verbatim without false submission block
    await wrappedClient.sendUserCascadeMessage({
      cascadeId: 'conv-zero-leak-reg',
      items: [{ chunk: { case: 'text', value: 'Проверь файл C:\\workspace\\проекты\\отчет.md пожалуйста' } }]
    });
    const sentPathMsg = cdpSent.at(-1).items[0].chunk.value;
    assert.match(sentPathMsg, /C:\\workspace\\проекты\\отчет\.md/);
    assert.doesNotMatch(sentPathMsg, /Проверь|файл|пожалуйста/);

    // createTrigger / updateTrigger / putNativeMemory translate user prose while preserving structural fields
    await wrappedClient.createTrigger({
      backend: 2,
      trigger: {
        triggerId: 'trig_1',
        cronExpression: '0 9 * * *',
        title: 'Ежедневная сводка',
        prompt: 'Проверь почту и сделай сводку'
      }
    });
    const sentCreateTrig = cdpSent.at(-1).trigger;
    assert.equal(sentCreateTrig.triggerId, 'trig_1');
    assert.equal(sentCreateTrig.cronExpression, '0 9 * * *');
    assert.equal(CYR.test(sentCreateTrig.title), false);
    assert.equal(CYR.test(sentCreateTrig.prompt), false);

    await wrappedClient.updateTrigger({
      backend: 2,
      trigger: { triggerId: 'trig_1', prompt: 'Обновленная задача для проверки' },
      updateMask: ['prompt']
    });
    assert.equal(CYR.test(cdpSent.at(-1).trigger.prompt), false);
    assert.deepEqual(cdpSent.at(-1).updateMask, ['prompt']);

    await wrappedClient.putNativeMemory({
      memoryId: 'mem_1',
      title: 'Предпочтения сборки',
      content: 'Всегда запускай тесты перед релизом'
    });
    assert.equal(cdpSent.at(-1).memoryId, 'mem_1');
    assert.equal(CYR.test(cdpSent.at(-1).title), false);
    assert.equal(CYR.test(cdpSent.at(-1).content), false);
  } finally {
    bridge.close();
    proxy.close();
    mockTranslator.close();
    mockUpstream.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
