import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTranslatorBridge } from '../src/bridge.mjs';
import { saveTranslatorSettings, translateText } from '../src/core/translator.mjs';
import {
  RouteHealthManager,
  makeRouteKey,
  parseDurationToMs,
  classifyProviderError
} from '../src/core/route-health.mjs';
import { rateFor } from '../src/core/pricing.mjs';

test('RouteHealthManager parses durations, RPD/TPM 429 headers, proactive 0-remaining cooldown, and skips cooled-down routes', () => {
  assert.equal(parseDurationToMs('14m24s'), 864_000);
  assert.equal(parseDurationToMs('59.827s'), 59_827);
  assert.equal(parseDurationToMs('899.5ms'), 900);
  assert.equal(parseDurationToMs('1h2m3s'), 3_723_000);

  const rpd = classifyProviderError({
    status: 429,
    headers: { 'retry-after': '864', 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '24h0m0s' },
    errorBody: '{"error":{"message":"Rate limit reached on requests per day (RPD): Limit 100, Used 100"}}'
  });
  assert.equal(rpd.kind, 'rpd_exhausted');
  assert.equal(rpd.cooldownMs, 864_000);

  const tpm = classifyProviderError({
    status: 429,
    headers: { 'retry-after': '12', 'x-ratelimit-remaining-tokens': '23', 'x-ratelimit-reset-tokens': '12s' },
    errorBody: '{"error":{"message":"Rate limit reached on tokens per minute (TPM)"}}'
  });
  assert.equal(tpm.kind, 'tpm_rpm_limit');
  assert.equal(tpm.cooldownMs, 12_000);

  const mgr = new RouteHealthManager();
  const now = 1_000_000;
  const chain = [
    { connectionId: 'groq', model: 'openai/gpt-oss-20b' },
    { connectionId: 'groq', model: 'qwen/qwen3.8-27b' },
    { connectionId: 'google', model: 'gemini-3.1-flash-lite' }
  ];

  // Put primary in RPD cooldown
  mgr.recordFailure(
    makeRouteKey('groq', 'openai/gpt-oss-20b'),
    {
      status: 429,
      headers: { 'retry-after': '600' },
      errorBody: 'requests per day (RPD) exhausted'
    },
    now
  );

  // Healthy routes come first; primary pushed to end
  const plan1 = mgr.orderRoutes(chain, now + 1000);
  assert.equal(plan1.healthyCount, 2);
  assert.equal(plan1.coolingCount, 1);
  assert.deepEqual(
    plan1.ordered.map(r => r.model),
    ['qwen/qwen3.8-27b', 'gemini-3.1-flash-lite', 'openai/gpt-oss-20b']
  );

  // Proactive cooldown on HTTP 200 when remaining requests == 0
  mgr.recordSuccess(
    makeRouteKey('groq', 'qwen/qwen3.8-27b'),
    {
      latencyMs: 380,
      headers: { 'x-ratelimit-limit-requests': '100', 'x-ratelimit-remaining-requests': '0', 'x-ratelimit-reset-requests': '10m' }
    },
    now + 2000
  );
  const plan2 = mgr.orderRoutes(chain, now + 3000);
  assert.equal(plan2.healthyCount, 1);
  assert.equal(plan2.ordered[0].model, 'gemini-3.1-flash-lite');

  const report = mgr.getChainReport(chain, now + 3000);
  assert.equal(report.effectiveRoute.model, 'gemini-3.1-flash-lite');
  assert.equal(report.effectiveRoute.priority, 2);

  // Reset restores primary immediately
  mgr.resetAll();
  const plan3 = mgr.orderRoutes(chain, now + 4000);
  assert.equal(plan3.ordered[0].model, 'openai/gpt-oss-20b');
});

test('Codex /v1/responses fails over across fallbackRoutes on 429, skips cooled-down primary on subsequent turns, surgically sanitizes AGENTS.md, and streams long replies cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-codex-redesign-'));
  const translatorCalls = [];
  const upstreamBodies = [];
  let turnCounter = 0;

  const longParagraph1 =
    'First detailed engineering paragraph explaining how the Codex proxy architecture isolates native user prompts from the frontier model context window while preserving full technical fidelity, markdown structure, and exact identifiers across multiple turns. ' +
    'Every code block and inline file reference stays protected with salted tokens so nothing is mutated during translation. ' +
    'This guarantees deterministic behavior even for complex multi-file Windows and Node.js workstation diagnostics.';
  const longCodeBlock = '```js\nexport function verifyProxy(port = 24131) {\n  return `http://127.0.0.1:${port}/v1/responses`;\n}\n```';
  const longParagraph2 =
    'Second detailed engineering paragraph covering the shared RouteHealthManager that inspects Retry-After and rate-limit reset headers to place rate-limited providers into automatic cooldown and immediately switch to the next healthy backup provider without wasting latency. ' +
    'When the cooldown expires, the route automatically returns to half-open recovery so normal priority ordering resumes transparently.';
  const longParagraph3 =
    'Third concise summary paragraph confirming all checks passed and the full English reply is stored in cache for byte-identical Turn 2 Prompt Cache restoration.';
  const fullLongReplyEn = `${longParagraph1}\n\n${longCodeBlock}\n\n${longParagraph2}\n\n${longParagraph3}`;

  const mockUpstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    if (req.url === '/v1/responses') {
      turnCounter++;
      upstreamBodies.push(body);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const writeEv = ev => res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);

      writeEv({ type: 'response.created', response: { id: `resp_${turnCounter}`, status: 'in_progress', output: [] } });
      // 1. Intermediate Codex 0.180 commentary bubble (must NOT get AgentLingua footer)
      writeEv({
        type: 'response.output_item.added',
        output_index: 0,
        item: { id: `msg_comm_${turnCounter}`, type: 'message', role: 'assistant', phase: 'commentary', status: 'in_progress', content: [] }
      });
      writeEv({
        type: 'response.content_part.added',
        item_id: `msg_comm_${turnCounter}`,
        output_index: 0,
        content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] }
      });
      writeEv({
        type: 'response.output_text.delta',
        item_id: `msg_comm_${turnCounter}`,
        output_index: 0,
        content_index: 0,
        delta: 'Checking the proxy configuration now.'
      });
      writeEv({
        type: 'response.output_item.done',
        output_index: 0,
        item: {
          id: `msg_comm_${turnCounter}`,
          type: 'message',
          role: 'assistant',
          phase: 'commentary',
          status: 'completed',
          content: [{ type: 'output_text', text: 'Checking the proxy configuration now.', annotations: [] }]
        }
      });

      // 2. Final answer streamed in multiple deltas (triggers progressive paragraph streaming on Turn 1)
      writeEv({
        type: 'response.output_item.added',
        output_index: 1,
        item: { id: `msg_final_${turnCounter}`, type: 'message', role: 'assistant', phase: 'final_answer', status: 'in_progress', content: [] }
      });
      writeEv({
        type: 'response.content_part.added',
        item_id: `msg_final_${turnCounter}`,
        output_index: 1,
        content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] }
      });
      const pieces =
        turnCounter === 1
          ? [longParagraph1 + '\n\n', longCodeBlock + '\n\n', longParagraph2 + '\n\n', longParagraph3]
          : ['Second turn completed cleanly.'];
      for (const p of pieces) {
        writeEv({
          type: 'response.output_text.delta',
          item_id: `msg_final_${turnCounter}`,
          output_index: 1,
          content_index: 0,
          delta: p
        });
      }
      const combinedFinal = pieces.join('');
      writeEv({
        type: 'response.output_item.done',
        output_index: 1,
        item: {
          id: `msg_final_${turnCounter}`,
          type: 'message',
          role: 'assistant',
          phase: 'final_answer',
          status: 'completed',
          content: [{ type: 'output_text', text: combinedFinal, annotations: [] }]
        }
      });
      writeEv({
        type: 'response.completed',
        response: {
          id: `resp_${turnCounter}`,
          status: 'completed',
          model: 'gpt-6.3-astra',
          usage: { input_tokens: 1200, input_tokens_details: { cached_tokens: 900 }, output_tokens: 240 },
          output: [
            {
              id: `msg_comm_${turnCounter}`,
              type: 'message',
              role: 'assistant',
              phase: 'commentary',
              content: [{ type: 'output_text', text: 'Checking the proxy configuration now.' }]
            },
            {
              id: `msg_final_${turnCounter}`,
              type: 'message',
              role: 'assistant',
              phase: 'final_answer',
              content: [{ type: 'output_text', text: combinedFinal }]
            }
          ]
        }
      });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(r => mockUpstream.listen(0, '127.0.0.1', r));
  const upstreamPort = mockUpstream.address().port;

  // Mock fetch serving Groq (gpt-oss-20b = 429 RPD, qwen3.8 = 200 with <think> block) + Google AI Studio (200)
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('https://api.groq.com/')) {
      const reqBody = JSON.parse(String(init.body || '{}'));
      const model = reqBody.model || '';
      const userMsg = reqBody.messages?.at(-1)?.content || '';
      translatorCalls.push({ provider: 'groq', model, payloadLen: userMsg.length, temp: reqBody.temperature, hasRespFmt: Boolean(reqBody.response_format) });
      if (model === 'openai/gpt-oss-20b') {
        return new Response(
          JSON.stringify({ error: { message: 'Rate limit reached on requests per day (RPD): Limit 100, Used 100. Please try again in 14m24s.' } }),
          {
            status: 429,
            headers: {
              'content-type': 'application/json',
              'retry-after': '864',
              'x-ratelimit-remaining-requests': '0',
              'x-ratelimit-reset-requests': '14m24s'
            }
          }
        );
      }
      const parsedPayload = JSON.parse(userMsg);
      const toEn = parsedPayload.targetLanguage === 'en';
      const parts = (parsedPayload.parts || []).map(part => {
        const s = String(part);
        const tokens = [...s.matchAll(/__CT_[0-9a-f]+_\d+__/g)].map(m => m[0]);
        const tokSuffix = tokens.length ? ' ' + tokens.join(' ') : '';
        if (toEn) {
          if (s.includes('запусти проверку')) return `Run checkup trigger${tokSuffix}`;
          return `Redesign the Codex translator completely${tokSuffix}`;
        }
        if (s.includes('Checking the proxy')) return `Проверяю конфигурацию прокси.${tokSuffix}`;
        const outPieces = [];
        if (s.includes('First detailed')) outPieces.push('Первый подробный инженерный абзац о прокси Codex.');
        if (s.includes('Second detailed')) outPieces.push('Второй абзац о менеджере здоровья маршрутов.');
        if (s.includes('Third concise')) outPieces.push('Третий итоговый абзац подтверждает готовность.');
        if (outPieces.length) return `${outPieces.join('\n\n')}${tokSuffix}`;
        return `Второй ход успешно завершён.${tokSuffix}`;
      });
      // Include a <think> block with malformed brace to verify extractFinalJSON strips <think> cleanly!
      const content = `<think>checking {unclosed brace</think>\n${JSON.stringify({ sourceLanguage: toEn ? 'ru' : 'en', parts })}`;
      return new Response(
        JSON.stringify({ choices: [{ message: { content } }] }),
        { status: 200, headers: { 'content-type': 'application/json', 'x-ratelimit-remaining-requests': '80', 'x-ratelimit-limit-requests': '100' } }
      );
    }
    return await fetch(url, init);
  };

  const bridge = createTranslatorBridge({
    bridgeDir: tmp,
    codexHome: tmp,
    upstreamBaseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    fetchImpl: mockFetch,
    keyCodec: { protect: (_id, k) => k, read: k => k }
  });

  // Configure Groq primary (dead 429) + Groq Qwen fallback (healthy)
  await bridge.dispatchDashboardAction('saveConnection', {
    id: 'conn_groq',
    name: 'Groq Cloud API',
    kind: 'chat_completions',
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKey: 'gsk_test',
    model: 'openai/gpt-oss-20b',
    primary: true
  });
  saveTranslatorSettings(tmp, {
    enabled: true,
    connectionId: 'conn_groq',
    model: 'openai/gpt-oss-20b',
    showIndicators: true,
    fallbackRoutes: [{ connectionId: 'conn_groq', model: 'qwen/qwen3.8-27b', effort: '' }]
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
    // Turn 1: Includes huge English AGENTS.md with just ONE Russian line + Russian user prompt
    const englishPreamble = 'Follow strict enterprise Windows reliability rules.\n'.repeat(40);
    const agentsBlock = `# AGENTS.md instructions for D:\\AI\\winmaster\n\n<INSTRUCTIONS>\n${englishPreamble}Trigger phrase: запусти проверку\n\`\`\`powershell\nGet-Process # Keep fenced code untouched\n\`\`\`\n</INSTRUCTIONS>`;

    const r1 = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer sk-proj-1234567890123456789012345' },
      body: JSON.stringify({
        model: 'gpt-6.3-astra',
        stream: true,
        prompt_cache_key: 'codex_redesign_thread',
        input: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: agentsBlock }] },
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'в кодексе переводчик не работает, надо его переделать полностью' }] }
        ]
      })
    });
    assert.equal(r1.status, 200);
    const sseText = await r1.text();
    const events = sseText
      .split('\n\n')
      .map(block => {
        const line = block.split('\n').find(l => l.startsWith('data:'));
        return line ? JSON.parse(line.slice(5).trim()) : null;
      })
      .filter(Boolean);

    // Verify zero Cyrillic leaked upstream AND AGENTS.md English lines stayed byte-identical!
    assert.doesNotMatch(JSON.stringify(upstreamBodies[0]), /[а-яё]/i);
    assert.ok(upstreamBodies[0].input[0].content[0].text.includes(englishPreamble));
    assert.ok(upstreamBodies[0].input[0].content[0].text.includes('Get-Process # Keep fenced code untouched'));

    // Verify surgical sanitization: the AGENTS.md translator call was tiny (< 400 chars), NOT the whole 2.2KB block!
    const qwenCalls = translatorCalls.filter(c => c.model === 'qwen/qwen3.8-27b');
    assert.ok(qwenCalls.length >= 3);
    assert.equal(qwenCalls[0].temp, 0);
    assert.equal(qwenCalls[0].hasRespFmt, true);
    assert.ok(qwenCalls[0].payloadLen < 400, `Expected surgical line translation (<400 chars), got ${qwenCalls[0].payloadLen}`);

    // Verify gpt-oss-20b was hit ONLY ONCE across the entire turn (immediately cooled down after first 429!)
    const deadPrimaryHits = translatorCalls.filter(c => c.model === 'openai/gpt-oss-20b').length;
    assert.equal(deadPrimaryHits, 1, `Expected dead primary hit only once, got ${deadPrimaryHits}`);

    // Verify commentary item got translated with NO AgentLingua footer
    const commDone = events.find(e => e.type === 'response.output_item.done' && e.item?.id === 'msg_comm_1');
    assert.ok(commDone);
    assert.match(commDone.item.content[0].text, /Проверяю конфигурацию прокси/);
    assert.doesNotMatch(commDone.item.content[0].text, /AgentLingua/);

    // Verify final_answer streamed progressively (>1 output_text.delta before footer) AND kept fenced code intact AND got footer
    const finalDeltas = events.filter(e => e.type === 'response.output_text.delta' && e.item_id === 'msg_final_1');
    assert.ok(finalDeltas.length >= 3, `Expected progressive streaming (>=3 deltas), got ${finalDeltas.length}`);
    const finalDone = events.find(e => e.type === 'response.output_item.done' && e.item?.id === 'msg_final_1');
    const translatedFinalText = finalDone.item.content[0].text;
    assert.match(translatedFinalText, /Первый подробный инженерный абзац/);
    assert.ok(translatedFinalText.includes(longCodeBlock), 'Fenced code block must survive progressive streaming verbatim');
    assert.match(translatedFinalText, /Второй абзац/);
    assert.match(translatedFinalText, /Третий итоговый абзац/);
    assert.match(translatedFinalText, /AgentLingua/);

    // Turn 2: Sends Turn 1's streamed translated reply back; verifies 1:1 exact English restoration for Prompt Cache!
    const r2 = await fetch(`http://127.0.0.1:${proxyPort}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer sk-proj-1234567890123456789012345' },
      body: JSON.stringify({
        model: 'gpt-6.3-astra',
        stream: true,
        prompt_cache_key: 'codex_redesign_thread',
        input: [
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'в кодексе переводчик не работает, надо его переделать полностью' }] },
          { id: 'msg_final_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: translatedFinalText }] },
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'продолжай проверку' }] }
        ]
      })
    });
    assert.equal(r2.status, 200);
    await r2.text();
    assert.equal(upstreamBodies[1].input[1].content[0].text, fullLongReplyEn, 'Turn 2 must restore byte-identical English original for Prompt Cache');
    assert.equal(
      translatorCalls.filter(c => c.model === 'openai/gpt-oss-20b').length,
      1,
      'Cooled-down primary must NOT be hammered on Turn 2'
    );

    // Check /health reports effectiveRoute via fallback & cooldown on primary
    const healthRes = await fetch(`http://127.0.0.1:${proxyPort}/health`);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.effectiveRoute.model, 'qwen/qwen3.8-27b');
    assert.equal(healthJson.routeHealth[0].status, 'cooldown');
    assert.equal(healthJson.routeHealth[1].status, 'healthy');

    // Check dashboard actions: testCodexPipeline, saveFallbackRoutes, resetRouteHealth, and gpt-6.3-astra pricing
    const pipeTest = await bridge.dispatchDashboardAction('testCodexPipeline', {});
    assert.equal(pipeTest.ok, true);
    assert.equal(pipeTest.placeholdersOk, true);
    assert.equal(pipeTest.modelIn, 'qwen/qwen3.8-27b');

    const resetRes = await bridge.dispatchDashboardAction('resetRouteHealth', {});
    assert.equal(resetRes.reset, true);
    assert.equal(resetRes.routeHealth.routes[0].status, 'ready');

    assert.equal(rateFor('gpt-6.3-astra')?.id, 'gpt-6.3-astra');
    assert.equal(rateFor('qwen/qwen3.8-27b')?.id, 'qwen3.8-27b');
  } finally {
    proxyServer.close();
    mockUpstream.close();
    bridge.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('detectLanguage does not false-positive on Codex 0.180 developer skill lines or Google Fonts catalogs', async () => {
  const { detectLanguage, hasTargetLanguage } = await import('../src/core/translator.mjs');
  const samples = [
    '- win-checkup: (file: r13/win-checkup/SKILL.md)',
    '- imagegen: (file: r1/imagegen/SKILL.md)',
    '- Do not introduce unsolicited warnings, disclaimers, approval flows, or safety/compliance checklists due to hypothetical risk.',
    'Fonts: Open Sans, Noto Sans, Work Sans, DM Sans, Plus Jakarta Sans, IBM Plex Sans, Source Sans 3, Archivo Black, Barlow Condensed'
  ];
  for (const s of samples) {
    const det = detectLanguage(s);
    assert.ok(det === 'en' || det === 'und' || det === null, `Unexpected non-English detection (${det}) for: ${s}`);
    assert.equal(hasTargetLanguage(s, 'en'), true, `hasTargetLanguage(..., 'en') returned false for: ${s}`);
  }
  // Still detects real Cyrillic, French, Spanish, German prose accurately
  assert.equal(detectLanguage('в кодексе переводчик не работает'), 'ru');
  assert.equal(detectLanguage('Bonjour, pouvez-vous expliquer cette erreur dans le fichier?'), 'fr');
  assert.equal(detectLanguage('Hola, puedes explicar porque falla este archivo?'), 'es');
  assert.equal(detectLanguage('Hallo, kannst du bitte diesen Fehler in der Datei erklaren?'), 'de');
});

test('chat_completions retries cleanly without response_format if a provider returns HTTP 400', async () => {
  const seenPayloads = [];
  const res = await translateText({
    text: 'Привет мир',
    targetLanguage: 'en',
    connection: { id: 'custom-local', kind: 'chat_completions', baseURL: 'https://example.invalid/v1', model: 'local-model' },
    apiKey: 'test',
    model: 'local-model',
    fetchImpl: async (_url, init = {}) => {
      const body = JSON.parse(String(init.body || '{}'));
      seenPayloads.push(body);
      if (body.response_format) {
        return new Response('{"error":"response_format not supported"}', { status: 400 });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ sourceLanguage: 'ru', parts: ['Hello world'] }) } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
  });
  assert.equal(res.text, 'Hello world');
  assert.equal(seenPayloads.length, 2);
  assert.ok(seenPayloads[0].response_format);
  assert.equal(seenPayloads[1].response_format, undefined);
});

test('v1.2.0 regression guards: Fonts catalog non-false-positive, smart codex_exec Russian vs English routing, and encrypted backup key storage', async () => {
  const { detectLanguage, isAutonomousOrcaDispatch } = await import('../src/core/translator.mjs');

  // 1. Spanish-sounding font catalog line must NOT trigger Spanish false-positive
  const fontsLine = 'Fonts: Archivo Black, Barlow Condensed, Cormorant Garamond, Playfair Display, Alegreya, Merriweather, Lora';
  const fontsDet = detectLanguage(fontsLine);
  assert.ok(fontsDet === null || fontsDet === 'en' || fontsDet === 'und', `Fonts line falsely detected as ${fontsDet}`);

  // 2. Smart codex_exec rule:
  //    - Human running `codex exec` with Russian prompt MUST be translated (NOT bypassed!)
  //    - Headless pure-English `codex exec` automation/CI run MUST bypass cleanly
  //    - Explicit Orca workspace/originator ALWAYS bypasses regardless of text
  assert.equal(
    isAutonomousOrcaDispatch(
      { input: [{ role: 'user', content: 'Проверь сборку проекта и ответь кратко' }] },
      { originator: 'codex_exec' }
    ),
    false,
    'Human Russian codex exec prompt must NOT be bypassed'
  );
  assert.equal(
    isAutonomousOrcaDispatch(
      { input: [{ role: 'user', content: 'Run unit tests and summarize failures in English.' }] },
      { originator: 'codex_exec' }
    ),
    true,
    'Pure-English headless codex exec run should bypass cleanly'
  );
  assert.equal(
    isAutonomousOrcaDispatch(
      { input: [{ role: 'user', content: 'Проверь сборку' }] },
      { originator: 'orca_desktop' }
    ),
    true,
    'Explicit orca_desktop originator must always bypass'
  );

  // 3. Dashboard encrypts customApiKey2 via keyCodec instead of storing plaintext in translator.json
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-v120-secret-'));
  const protectedFiles = [];
  const mockCodec = {
    protect(id, secret) {
      const p = path.join(tmp, `${id}.enc`);
      fs.writeFileSync(p, Buffer.from(secret, 'utf8').toString('base64'), 'utf8');
      protectedFiles.push(p);
      return p;
    },
    read(p) {
      return Buffer.from(fs.readFileSync(p, 'utf8'), 'base64').toString('utf8');
    }
  };
  const bridge = createTranslatorBridge({
    bridgeDir: tmp,
    codexHome: tmp,
    autoSyncPricing: false,
    keyCodec: mockCodec
  });
  try {
    await bridge.dispatchDashboardAction('saveConnection', {
      id: 'conn_google',
      name: 'Google AI',
      kind: 'google_ai',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIzaPrimarySecret111',
      model: 'gemini-3.1-flash-lite',
      primary: true
    });
    await bridge.dispatchDashboardAction('saveTranslator', {
      connectionId: 'conn_google',
      model: 'gemini-3.1-flash-lite',
      customApiKey2: 'AIzaBackupSecret222'
    });
    const rawSettingsFile = fs.readFileSync(path.join(tmp, 'translator.json'), 'utf8');
    assert.ok(!rawSettingsFile.includes('AIzaBackupSecret222'), 'Backup Google key must NOT be stored plaintext in translator.json');
    assert.ok(protectedFiles.some(p => p.includes('google_ai_backup_2')), 'Backup Google key must be encrypted via keyCodec');
    const snap = bridge.getSnapshot();
    assert.equal(snap.translator.hasCustomApiKey2, true);
    assert.ok(!JSON.stringify(snap).includes('AIzaBackupSecret222'));
    assert.equal(typeof snap.translator.codexBackendReady, 'boolean');
    assert.equal(typeof snap.translator.cacheStats?.entries, 'number');

    // 4. Dedicated saveBackupGoogleKey / clearBackupGoogleKey actions encrypt and clean up cleanly
    const saved2 = await bridge.dispatchDashboardAction('saveBackupGoogleKey', { apiKey: 'AIzaRotatedBackup333' });
    assert.equal(saved2.saved, true);
    assert.equal(saved2.hasCustomApiKey2, true);
    const rawAfterSave2 = fs.readFileSync(path.join(tmp, 'translator.json'), 'utf8');
    assert.ok(!rawAfterSave2.includes('AIzaRotatedBackup333'));
    const cleared2 = await bridge.dispatchDashboardAction('clearBackupGoogleKey', {});
    assert.equal(cleared2.cleared, true);
    assert.equal(cleared2.hasCustomApiKey2, false);
    assert.equal(bridge.getSnapshot().translator.hasCustomApiKey2, false);
  } finally {
    bridge.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('v1.2.1 RouteHealthManager preemptively skips TPM-tight routes for large chunks and expires stale TPM buckets', async () => {
  const { getGlobalTranslationCacheStats, clearGlobalTranslationCache } = await import('../src/core/translator.mjs');
  const mgr = new RouteHealthManager();
  const now = 5_000_000;
  const chain = [
    { connectionId: 'groq', model: 'qwen/qwen3.8-27b' },
    { connectionId: 'google', model: 'gemini-3.1-flash-lite' }
  ];

  // Record HTTP 200 on Groq with only 1200 TPM remaining and 30s until bucket reset
  mgr.recordSuccess(
    makeRouteKey('groq', 'qwen/qwen3.8-27b'),
    {
      latencyMs: 390,
      headers: {
        'x-ratelimit-limit-tokens': '8000',
        'x-ratelimit-remaining-tokens': '1200',
        'x-ratelimit-reset-tokens': '30s',
        'x-ratelimit-limit-requests': '100',
        'x-ratelimit-remaining-requests': '40',
        'x-ratelimit-reset-requests': '10m'
      }
    },
    now
  );

  // Small chunk (300 tok -> 375 needed <= 1200): Groq stays first
  const smallPlan = mgr.orderRoutes(chain, now + 1000, { estimatedTokens: 300 });
  assert.equal(smallPlan.ordered[0].model, 'qwen/qwen3.8-27b');
  assert.equal(smallPlan.tightTpmCount, 0);

  // Large chunk (2000 tok -> 2500 needed > 1200): Groq is preemptively moved behind Gemini without hitting 429!
  const largePlan = mgr.orderRoutes(chain, now + 1000, { estimatedTokens: 2000 });
  assert.equal(largePlan.ordered[0].model, 'gemini-3.1-flash-lite');
  assert.equal(largePlan.tightTpmCount, 1);

  // After 31s (>30s TPM reset window): stale TPM bucket expires automatically; Groq returns to priority #1
  const afterReset = mgr.orderRoutes(chain, now + 31_000, { estimatedTokens: 2000 });
  assert.equal(afterReset.ordered[0].model, 'qwen/qwen3.8-27b');
  assert.equal(afterReset.tightTpmCount, 0);
  const stAfterReset = mgr.getRouteStatus(makeRouteKey('groq', 'qwen/qwen3.8-27b'), now + 31_000);
  assert.equal(stAfterReset.remainingTokens, null);
  assert.equal(stAfterReset.remainingRequests, 40);

  // Global cache stats tracks entries & hits accurately
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-cache-stats-'));
  try {
    clearGlobalTranslationCache(tmp);
    const conn = { id: 'custom-stats', kind: 'chat_completions', baseURL: 'https://example.invalid/v1', model: 'm1', cacheDataDir: tmp };
    const mockFetch = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ sourceLanguage: 'ru', parts: ['Hello stats'] }) } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    await translateText({ text: 'Привет статистика', targetLanguage: 'en', connection: conn, apiKey: 'k', model: 'm1', fetchImpl: mockFetch });
    assert.deepEqual(getGlobalTranslationCacheStats(tmp), { entries: 1, hits: 0, maxEntries: 3000, ttlDays: 30 });
    await translateText({ text: 'Привет статистика', targetLanguage: 'en', connection: conn, apiKey: 'k', model: 'm1', fetchImpl: mockFetch });
    assert.deepEqual(getGlobalTranslationCacheStats(tmp), { entries: 1, hits: 1, maxEntries: 3000, ttlDays: 30 });
  } finally {
    clearGlobalTranslationCache(tmp);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
