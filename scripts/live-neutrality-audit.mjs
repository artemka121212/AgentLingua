import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTranslatorBridge, defaultBridgeDataDir } from '../src/bridge.mjs';
import { antigravityPluginStatus } from '../src/core/antigravity.mjs';

const dataDir = defaultBridgeDataDir();
const tmpStateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-live-audit-'));

// Copy authenticated credentials, state.json, and active translator settings into isolated audit state dir
// so the live audit verifies the active provider (Google AI / Groq / Antigravity Direct) without polluting user stats/state.
for (const fname of ['antigravity-auth.json', 'translator.json', 'state.json']) {
  const src = path.join(dataDir, fname);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(tmpStateDir, fname));
  }
}
const credsSrc = path.join(dataDir, 'credentials');
if (fs.existsSync(credsSrc)) {
  fs.cpSync(credsSrc, path.join(tmpStateDir, 'credentials'), { recursive: true });
}

const capturedUpstream = [];
const mockUpstream = http.createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  capturedUpstream.push({ method: req.method, url: req.url, body });

  if (req.url === '/v1/responses') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `resp_${capturedUpstream.length}`,
        status: 'completed',
        model: body.model || 'gpt-6-astra',
        usage: { input_tokens: 120, input_tokens_details: { cached_tokens: 60 }, output_tokens: 24 },
        output: [
          {
            id: `msg_${capturedUpstream.length}`,
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'System logs in `C:\\workspace\\project\\logs` show zero critical disk errors.' }]
          }
        ]
      })
    );
    return;
  }

  if (req.url === '/v1/chat/completions') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `chatcmpl_${capturedUpstream.length}`,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'All configuration files in `C:\\workspace\\tra` are consistent and ready.' },
            finish_reason: 'stop'
          }
        ],
        usage: { prompt_tokens: 90, completion_tokens: 18 }
      })
    );
    return;
  }

  if (req.url === '/v1/messages') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `msg_anth_${capturedUpstream.length}`,
        type: 'message',
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Checking configuration state.', signature: 'sig_live_1' },
          { type: 'text', text: 'Service latency and cache prefixes are completely healthy.' }
        ],
        usage: { input_tokens: 80, cache_read_input_tokens: 30, output_tokens: 16 }
      })
    );
    return;
  }

  res.writeHead(404);
  res.end();
});

await new Promise(r => mockUpstream.listen(0, '127.0.0.1', r));
const upstreamPort = mockUpstream.address().port;

const bridge = createTranslatorBridge({
  bridgeDir: tmpStateDir,
  codexHome: tmpStateDir,
  upstreamBaseUrl: `http://127.0.0.1:${upstreamPort}/v1`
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

const activeCfg = JSON.parse(fs.readFileSync(path.join(tmpStateDir, 'translator.json'), 'utf8'));
const report = {
  timestamp: new Date().toISOString(),
  connectionId: activeCfg.connectionId || 'antigravity-direct',
  model: activeCfg.model || 'gemini-3.5-flash-lite',
  antigravityOutputMode: activeCfg.antigravityOutputMode || 'native',
  antigravityPlugin: antigravityPluginStatus(),
  protocols: {}
};

try {
  // 1. Responses API (Codex & Grok Build)
  const r1Prompt = 'Проверь системные журналы в `C:\\workspace\\project\\logs` на наличие ошибок диска.';
  const r1 = await fetch(`http://127.0.0.1:${proxyPort}/grok/v1/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'grok-4.7',
      stream: false,
      prompt_cache_key: 'live_resp_1',
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: r1Prompt }] }]
    })
  });
  assert.equal(r1.status, 200);
  const r1Json = await r1.json();
  const r1AssistantRu = r1Json.output[0].content[0].text;
  const r1Up = capturedUpstream.at(-1).body;

  const r2Prompt = 'А теперь кратко повтори результат проверки.';
  const r2 = await fetch(`http://127.0.0.1:${proxyPort}/grok/v1/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'grok-4.7',
      stream: false,
      prompt_cache_key: 'live_resp_1',
      tools: [{ type: 'function', name: 'bash' }, { type: 'function', name: 'translator_status' }],
      input: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: r1Prompt }] },
        { id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: r1AssistantRu }] },
        { type: 'message', role: 'user', content: [{ type: 'input_text', text: r2Prompt }] }
      ]
    })
  });
  assert.equal(r2.status, 200);
  const r2Up = capturedUpstream.at(-1).body;

  assert.doesNotMatch(JSON.stringify(r1Up), /[а-яё]/i);
  assert.doesNotMatch(JSON.stringify(r2Up), /[а-яё]/i);
  assert.equal(r2Up.input[1].content[0].text, 'System logs in `C:\\workspace\\project\\logs` show zero critical disk errors.');
  assert.deepEqual(r2Up.tools.map(t => t.name), ['bash']);
  assert.match(r1AssistantRu, /[а-яё]/i);

  report.protocols.responses = {
    passed: true,
    turn1UserRu: r1Prompt,
    turn1UpstreamUserEn: r1Up.input[0].content[0].text,
    turn1ClientReplyRu: r1AssistantRu,
    turn2UpstreamAssistantRestoredEn: r2Up.input[1].content[0].text,
    turn2UpstreamUserEn: r2Up.input[2].content[0].text,
    cyrillicLeakDetected: false,
    toolsScrubbed: true
  };

  // 2. Chat Completions (Kimi Code / OpenCode / OpenAI-compatible)
  const c1Prompt = 'Проверь конфигурацию в `C:\\workspace\\tra` перед запуском.';
  const c1 = await fetch(`http://127.0.0.1:${proxyPort}/upstream/api.example.com/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session-id': 'live_chat_1' },
    body: JSON.stringify({
      model: 'kimi-k3',
      stream: false,
      messages: [{ role: 'user', content: c1Prompt }]
    })
  });
  assert.equal(c1.status, 200);
  const c1Json = await c1.json();
  const c1AssistantRu = c1Json.choices[0].message.content;

  const c2Prompt = 'Подтверди, что кэш в порядке.';
  const c2 = await fetch(`http://127.0.0.1:${proxyPort}/upstream/api.example.com/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session-id': 'live_chat_1' },
    body: JSON.stringify({
      model: 'kimi-k3',
      stream: false,
      messages: [
        { role: 'user', content: c1Prompt },
        { role: 'assistant', content: c1AssistantRu },
        { role: 'user', content: c2Prompt }
      ]
    })
  });
  assert.equal(c2.status, 200);
  const c2Up = capturedUpstream.at(-1).body;

  assert.doesNotMatch(JSON.stringify(c2Up), /[а-яё]/i);
  assert.equal(c2Up.messages[1].content, 'All configuration files in `C:\\workspace\\tra` are consistent and ready.');
  assert.match(c1AssistantRu, /[а-яё]/i);

  report.protocols.chat_completions = {
    passed: true,
    turn1UserRu: c1Prompt,
    turn1UpstreamUserEn: c2Up.messages[0].content,
    turn1ClientReplyRu: c1AssistantRu,
    turn2UpstreamAssistantRestoredEn: c2Up.messages[1].content,
    turn2UpstreamUserEn: c2Up.messages[2].content,
    cyrillicLeakDetected: false
  };

  // 3. Anthropic Messages (Claude Code)
  const a1Prompt = 'Проверь задержку сервиса и префиксы кэша.';
  const a1 = await fetch(`http://127.0.0.1:${proxyPort}/anthropic/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-claude-code-session-id': 'live_anth_1' },
    body: JSON.stringify({
      model: 'claude-sonnet-5',
      stream: false,
      system: [{ type: 'text', text: 'You are a coding assistant.', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: [{ type: 'text', text: `<system-reminder>Env OK</system-reminder>\n${a1Prompt}` }] }]
    })
  });
  assert.equal(a1.status, 200);
  const a1Json = await a1.json();
  const a1AssistantRu = a1Json.content[1].text;

  const a2Prompt = 'Переходим к финальной проверке.';
  const a2 = await fetch(`http://127.0.0.1:${proxyPort}/anthropic/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-claude-code-session-id': 'live_anth_1' },
    body: JSON.stringify({
      model: 'claude-sonnet-5',
      stream: false,
      system: [{ type: 'text', text: 'You are a coding assistant.', cache_control: { type: 'ephemeral' } }],
      messages: [
        { role: 'user', content: [{ type: 'text', text: `<system-reminder>Env OK</system-reminder>\n${a1Prompt}` }] },
        { role: 'assistant', content: a1Json.content },
        { role: 'user', content: [{ type: 'text', text: a2Prompt }] }
      ]
    })
  });
  assert.equal(a2.status, 200);
  const a2Up = capturedUpstream.at(-1).body;

  assert.doesNotMatch(JSON.stringify(a2Up), /[а-яё]/i);
  assert.equal(a2Up.messages[1].content[1].text, 'Service latency and cache prefixes are completely healthy.');
  assert.equal(a2Up.messages[1].content[0].signature, 'sig_live_1');
  assert.match(a1AssistantRu, /[а-яё]/i);

  report.protocols.anthropic_messages = {
    passed: true,
    turn1UserRu: a1Prompt,
    turn1UpstreamUserEn: a2Up.messages[0].content[0].text,
    turn1ClientReplyRu: a1AssistantRu,
    turn2UpstreamAssistantRestoredEn: a2Up.messages[1].content[1].text,
    turn2UpstreamUserEn: a2Up.messages[2].content[0].text,
    cyrillicLeakDetected: false
  };

  console.log(JSON.stringify(report, null, 2));
} finally {
  try { bridge.close(); } catch {}
  proxyServer.close();
  mockUpstream.close();
  fs.rmSync(tmpStateDir, { recursive: true, force: true });
}
