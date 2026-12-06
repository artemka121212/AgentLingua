import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTranslatorBridge } from '../src/bridge.mjs';
import { assertOutboundContextNeutrality } from '../src/core/translator.mjs';
import {
  installAntigravityPlugin,
  uninstallAntigravityPlugin
} from '../src/core/antigravity.mjs';
import {
  patchGrokTranslate,
  stripGrokTranslate,
  patchClaudeTranslate,
  stripClaudeTranslate,
  patchKimiTranslate,
  stripKimiTranslate,
  patchOpenCodeTranslate,
  stripOpenCodeTranslate
} from '../src/core/lib.mjs';

function makeMockTranslatorFetch({ outageRef }) {
  return async (url, init) => {
    if (String(url).includes('v1internal:streamGenerateContent')) {
      if (outageRef.outage) {
        return new Response(JSON.stringify({ error: { message: 'simulated outage' } }), { status: 500 });
      }
      const env = JSON.parse(init.body);
      assert.equal(env.model, 'gemini-3.5-flash-lite');
      const userText = env.request.contents[0].parts[0].text;
      const jsonLine = userText.slice(userText.lastIndexOf('{"targetLanguage"'));
      const payload = JSON.parse(jsonLine);
      const toEn = payload.targetLanguage === 'en';
      const parts = (payload.parts || []).map(part => {
        const s = String(part);
        const tokens = [...s.matchAll(/__CT_[0-9a-f]+_\d+__/g)].map(m => m[0]);
        const tokSuffix = tokens.length ? ' ' + tokens.join(' ') : '';
        if (toEn) {
          if (s.includes('Выбрать А')) return `Option A${tokSuffix}`;
          if (s.includes('Вариант Б')) return `Option B${tokSuffix}`;
          if (s.includes('Да')) return `Yes${tokSuffix}`;
          if (s.includes('второй')) return `Check the second step cleanly${tokSuffix}`;
          return `Check system health and logs${tokSuffix}`;
        }
        if (s.includes('Choose mode')) return `Выберите режим${tokSuffix}`;
        if (s.includes('Fast')) return `Быстрый${tokSuffix}`;
        if (s.includes('Safe')) return `Безопасный${tokSuffix}`;
        return `Система проверена и работает исправно.${tokSuffix}`;
      });
      const outJson = JSON.stringify({ sourceLanguage: toEn ? 'ru' : 'en', parts });
      const sse = `data: ${JSON.stringify({ response: { candidates: [{ content: { parts: [{ text: outJson }] } }] } })}\n\n`;
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return await fetch(url, init);
  };
}

test('Multi-client neutrality: Codex/Grok Responses (array & string input), models rewrite, Chat Completions, Anthropic Messages, and 502 guard', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-multi-test-'));
  const recordedRequests = [];
  const outageRef = { outage: false };

  const mockUpstream = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    recordedRequests.push({ method: req.method, url: req.url, body });

    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          models: {
            'grok-4.7': {
              info: { id: 'grok-4.7', base_url: 'https://cli-chat-proxy.grok.com/v1' }
            }
          }
        })
      );
      return;
    }

    if (req.url === '/v1/responses') {
      const hasAsk = JSON.stringify(body.input).includes('ask_user_question_turn');
      if (hasAsk) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'resp_ask',
            status: 'completed',
            output: [
              {
                id: 'fc_ask_1',
                type: 'function_call',
                call_id: 'call_ask_1',
                name: 'ask_user_question',
                arguments: JSON.stringify({
                  questions: [{ question: 'Choose mode', options: ['Fast', 'Safe'] }]
                })
              }
            ]
          })
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'resp_1',
          status: 'completed',
          model: body.model || 'grok-4.7',
          usage: { input_tokens: 100, output_tokens: 20 },
          output: [
            {
              id: 'msg_en_1',
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'The disk check in `C:\\workspace\\project` succeeded.' }]
            }
          ]
        })
      );
      return;
    }

    if (req.url === '/v1/chat/completions') {
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl_1',
            object: 'chat.completion.chunk',
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'Thinking in EN. ' }, finish_reason: null }]
          })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl_1',
            object: 'chat.completion.chunk',
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta: { content: 'All checks passed cleanly.' }, finish_reason: null }]
          })}\n\n`
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl_1',
            object: 'chat.completion.chunk',
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
          })}\n\n`
        );
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl_json_1',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'The Kimi audit completed with zero errors.' },
              finish_reason: 'stop'
            }
          ],
          usage: { prompt_tokens: 80, completion_tokens: 15 }
        })
      );
      return;
    }

    if (req.url === '/v1/messages') {
      if (body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const events = [
          { type: 'message_start', message: { id: 'msg_anth_sse', type: 'message', role: 'assistant', usage: { input_tokens: 90, cache_read_input_tokens: 40 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'Reasoning in EN' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig_abc_123' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Claude service verified.' } },
          { type: 'content_block_stop', index: 1 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 25 } },
          { type: 'message_stop' }
        ];
        for (const ev of events) {
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'msg_anth_json',
          type: 'message',
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Internal analysis in EN', signature: 'sig_xyz_999' },
            { type: 'text', text: 'Claude verified all endpoints.' },
            {
              type: 'tool_use',
              id: 'toolu_ask_1',
              name: 'AskUserQuestion',
              input: { questions: [{ question: 'Choose mode', options: [{ label: 'Fast', description: 'Safe' }] }] }
            }
          ],
          usage: { input_tokens: 60, output_tokens: 18 }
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
    bridgeDir: tmp,
    codexHome: tmp,
    upstreamBaseUrl: `http://127.0.0.1:${upstreamPort}/v1`,
    authOverride: {
      email: 'test@example.com',
      projectId: 'aicode-consumers',
      accessToken: 'tok',
      refreshToken: 'ref',
      expiresAt: Date.now() + 3600_000
    },
    fetchImpl: makeMockTranslatorFetch({ outageRef })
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
    // 1. Grok /grok/v1/models rewrite
    const modelsRes = await fetch(`http://127.0.0.1:${proxyPort}/grok/v1/models`);
    assert.equal(modelsRes.status, 200);
    const modelsJson = await modelsRes.json();
    assert.equal(modelsJson.models['grok-4.7'].info.base_url, `http://127.0.0.1:${proxyPort}/grok/v1`);

    // 2. Grok /grok/v1/responses with string body.input (must NOT bypass translation)
    const strRes = await fetch(`http://127.0.0.1:${proxyPort}/grok/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'grok-4.7', stream: false, input: 'Проверь логи в `C:\\workspace\\project`' })
    });
    assert.equal(strRes.status, 200);
    const strUp = recordedRequests.at(-1).body;
    assert.equal(typeof strUp.input, 'string');
    assert.doesNotMatch(strUp.input, /[а-яё]/i);

    // 3. Grok /grok/v1/responses mixed <system-reminder> + RU prompt & Turn 2 1:1 restoration
    const g1 = await fetch(`http://127.0.0.1:${proxyPort}/grok/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'grok-4.7',
        stream: false,
        prompt_cache_key: 'grok_thread_1',
        input: [
          {
            type: 'message',
            role: 'user',
            content: '<system-reminder>\nCurrent date: 2026-11-20\n</system-reminder>\nПроверь систему'
          }
        ]
      })
    });
    assert.equal(g1.status, 200);
    const g1Json = await g1.json();
    const g1Up = recordedRequests.at(-1).body;
    assert.doesNotMatch(JSON.stringify(g1Up), /[а-яё]/i);
    assert.match(g1Up.input[0].content, /<system-reminder>/);
    assert.match(g1Json.output[0].content[0].text, /Система проверена/);

    const g2 = await fetch(`http://127.0.0.1:${proxyPort}/grok/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'grok-4.7',
        stream: false,
        prompt_cache_key: 'grok_thread_1',
        tools: [{ type: 'function', name: 'read_file' }, { type: 'function', name: 'translator_status' }],
        input: [
          { type: 'message', role: 'user', content: '<system-reminder>\nCurrent date: 2026-11-20\n</system-reminder>\nПроверь систему' },
          { id: 'msg_en_1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: g1Json.output[0].content[0].text }] },
          { type: 'message', role: 'user', content: 'Проверь второй шаг' }
        ]
      })
    });
    assert.equal(g2.status, 200);
    const g2Up = recordedRequests.at(-1).body;
    assert.doesNotMatch(JSON.stringify(g2Up), /[а-яё]/i);
    assert.equal(g2Up.input[1].content[0].text, 'The disk check in `C:\\workspace\\project` succeeded.');
    assert.deepEqual(g2Up.tools.map(t => t.name), ['read_file']);

    // 4. Chat Completions (/upstream/api.example.com/v1/chat/completions) JSON + SSE + Turn 2 restoration
    const c1 = await fetch(`http://127.0.0.1:${proxyPort}/upstream/api.example.com/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session-id': 'kimi-1' },
      body: JSON.stringify({
        model: 'kimi-k3',
        stream: false,
        tools: [{ type: 'function', function: { name: 'bash' } }, { type: 'function', function: { name: 'translator_toggle' } }],
        messages: [
          { role: 'system', content: 'You are helpful.' },
          { role: 'user', content: 'Проверь состояние' }
        ]
      })
    });
    assert.equal(c1.status, 200);
    const c1Json = await c1.json();
    assert.match(c1Json.choices[0].message.content, /Система проверена/);
    const c1Up = recordedRequests.at(-1).body;
    assert.doesNotMatch(JSON.stringify(c1Up), /[а-яё]/i);
    assert.deepEqual(c1Up.tools.map(t => t.function.name), ['bash']);

    const c2 = await fetch(`http://127.0.0.1:${proxyPort}/upstream/api.example.com/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-session-id': 'kimi-1' },
      body: JSON.stringify({
        model: 'kimi-k3',
        stream: true,
        messages: [
          { role: 'system', content: 'You are helpful.' },
          { role: 'user', content: 'Проверь состояние' },
          { role: 'assistant', content: c1Json.choices[0].message.content },
          { role: 'user', content: 'Проверь второй шаг' }
        ]
      })
    });
    assert.equal(c2.status, 200);
    const c2Sse = await c2.text();
    assert.match(c2Sse, /Thinking in EN/);
    assert.match(c2Sse, /Система проверена/);
    assert.match(c2Sse, /data: \[DONE\]/);
    const c2Up = recordedRequests.at(-1).body;
    assert.doesNotMatch(JSON.stringify(c2Up), /[а-яё]/i);
    assert.equal(c2Up.messages[2].content, 'The Kimi audit completed with zero errors.');

    // 5. Anthropic Messages (/anthropic/v1/messages) JSON + SSE + thinking/signature/cache_control + AskUserQuestion
    const a1 = await fetch(`http://127.0.0.1:${proxyPort}/anthropic/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-claude-code-session-id': 'claude-1' },
      body: JSON.stringify({
        model: 'claude-sonnet-5',
        stream: false,
        system: [{ type: 'text', text: 'You are a coding agent.', cache_control: { type: 'ephemeral' } }],
        tools: [{ name: 'Read' }, { name: 'mcp__tra_translator__translator_status' }],
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: '<system-reminder>Env OK</system-reminder>\nПроверь сервис' }]
          }
        ]
      })
    });
    assert.equal(a1.status, 200);
    const a1Json = await a1.json();
    assert.equal(a1Json.content[0].thinking, 'Internal analysis in EN');
    assert.equal(a1Json.content[0].signature, 'sig_xyz_999');
    assert.match(a1Json.content[1].text, /Система проверена/);
    assert.equal(a1Json.content[2].input.questions[0].question, 'Выберите режим');
    const a1Up = recordedRequests.at(-1).body;
    assert.equal(a1Up.system[0].cache_control.type, 'ephemeral');
    assert.deepEqual(a1Up.tools.map(t => t.name), ['Read']);
    assert.doesNotMatch(JSON.stringify(a1Up), /[а-яё]/i);

    const a2 = await fetch(`http://127.0.0.1:${proxyPort}/anthropic/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-claude-code-session-id': 'claude-1' },
      body: JSON.stringify({
        model: 'claude-sonnet-5',
        stream: true,
        system: [{ type: 'text', text: 'You are a coding agent.', cache_control: { type: 'ephemeral' } }],
        messages: [
          { role: 'user', content: [{ type: 'text', text: '<system-reminder>Env OK</system-reminder>\nПроверь сервис' }] },
          { role: 'assistant', content: a1Json.content },
          {
            role: 'user',
            content: [
              { type: 'tool_result', tool_use_id: 'toolu_ask_1', content: 'Выбрать А' },
              { type: 'text', text: 'Проверь второй шаг' }
            ]
          }
        ]
      })
    });
    assert.equal(a2.status, 200);
    const a2Sse = await a2.text();
    assert.match(a2Sse, /sig_abc_123/);
    assert.match(a2Sse, /Система проверена/);
    const a2Up = recordedRequests.at(-1).body;
    assert.doesNotMatch(JSON.stringify(a2Up), /[а-яё]/i);
    assert.equal(a2Up.messages[1].content[0].signature, 'sig_xyz_999');
    assert.equal(a2Up.messages[1].content[1].text, 'Claude verified all endpoints.');
    assert.equal(a2Up.messages[1].content[2].input.questions[0].question, 'Choose mode');

    // 6. Fail-closed 502 guard across all 3 protocols + direct neutrality assertion
    outageRef.outage = true;
    const hitsBefore = recordedRequests.length;
    for (const [ep, payload] of [
      ['/v1/responses', { model: 'gpt-6-astra', stream: false, input: 'Русский запрос' }],
      ['/v1/chat/completions', { model: 'kimi-k3', stream: false, messages: [{ role: 'user', content: 'Русский запрос' }] }],
      ['/anthropic/v1/messages', { model: 'claude-sonnet-5', stream: false, messages: [{ role: 'user', content: 'Русский запрос' }] }]
    ]) {
      const failRes = await fetch(`http://127.0.0.1:${proxyPort}${ep}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      });
      assert.equal(failRes.status, 502);
      const errJson = await failRes.json();
      assert.equal(errJson.error.type, 'bridge_neutrality_guard');
    }
    assert.equal(recordedRequests.length, hitsBefore);

    assert.throws(
      () =>
        assertOutboundContextNeutrality(
          { messages: [{ role: 'user', content: 'Секретный русский текст' }] },
          { protocol: 'chat_completions' }
        ),
      /Outbound neutrality guard/
    );
    // Allowed: non-question tool output containing workspace file snippet
    assert.doesNotThrow(() =>
      assertOutboundContextNeutrality({
        input: [
          { type: 'function_call', call_id: 'call_read_1', name: 'read_file', arguments: '{"path":"README.md"}' },
          { type: 'function_call_output', call_id: 'call_read_1', output: 'Комментарий в файле' }
        ]
      })
    );
  } finally {
    proxyServer.close();
    mockUpstream.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Stealth Antigravity plugin & multi-client config patch/strip helpers are reversible', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-cfg-test-'));
  const pluginsRoot = path.join(tmp, 'config', 'plugins');
  const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  try {
    const res = installAntigravityPlugin({ pluginsRoot, sourceRoot, dataDir: path.join(tmp, 'data'), geminiDir: tmp });
    const agentsMd = fs.readFileSync(path.join(res.pluginDir, 'rules', 'AGENTS.md'), 'utf8');
    assert.doesNotMatch(agentsMd, /translator|bridge/i);
    assert.equal(fs.existsSync(path.join(res.pluginDir, 'mcp_config.json')), false);
    assert.equal(fs.existsSync(path.join(res.pluginDir, 'skills')), false);
    uninstallAntigravityPlugin({ pluginsRoot, geminiDir: tmp });

    const grokOrig = '[models]\ndefault = "grok-4.7"\n';
    const grokPatched = patchGrokTranslate(grokOrig, 'http://127.0.0.1:24131/grok/v1');
    assert.match(grokPatched, /\[endpoints\]\s*cli_chat_proxy_base_url = "http:\/\/127\.0\.0\.1:24131\/grok\/v1"/);
    assert.equal(stripGrokTranslate(grokPatched, grokOrig).trim(), grokOrig.trim());

    const claudeOrig = { model: 'sonnet', hooks: {} };
    const claudePatched = patchClaudeTranslate(claudeOrig, 'http://127.0.0.1:24131/anthropic');
    assert.equal(claudePatched.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:24131/anthropic');
    assert.deepEqual(stripClaudeTranslate(claudePatched, claudeOrig), claudeOrig);

    const kimiOrig = 'default_model = "kimi-k3"\n\n[providers.example]\nbase_url = "https://api.example.com/v1"\n';
    const kimiPatched = patchKimiTranslate(kimiOrig, 24131);
    assert.match(kimiPatched, /http:\/\/127\.0\.0\.1:24131\/upstream\/api\.example\.com\/v1/);
    assert.equal(stripKimiTranslate(kimiPatched), kimiOrig);

    const ocOrig = { provider: { exampleapi: { options: { baseURL: 'https://exampleapi.com/v1', apiKey: 'k' } } } };
    const ocPatched = patchOpenCodeTranslate(ocOrig, 24131);
    assert.equal(ocPatched.provider.exampleapi.options.baseURL, 'http://127.0.0.1:24131/upstream/exampleapi.com/v1');
    assert.deepEqual(stripOpenCodeTranslate(ocPatched), ocOrig);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
