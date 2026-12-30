import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createTranslatorBridge } from '../src/bridge.mjs';
import { saveTranslatorSettings, protect, restore, readTranslatorState, updateTranslatorState, translateText } from '../src/core/translator.mjs';
import { acquireDaemonStartupLock } from '../src/core/lib.mjs';
import {
  antigravityPluginStatus,
  installAntigravityPlugin,
  syncAntigravityOutputRule,
  upsertManagedGeminiRule
} from '../src/core/antigravity.mjs';
import { buildBootstrap, inspectCdpPageCompatibility, loadNativeScriptPair, wireStepCodecExpression } from '../src/native/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const traRoot = path.resolve(__dirname, '..');

function makeMockTranslatorServer({ failNext = false } = {}) {
  const state = { failNext, calls: 0 };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gemini-3.1-flash-lite', object: 'model' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      state.calls++;
      if (state.failNext) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Simulated translator outage' } }));
        return;
      }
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
          return `Please inspect the file and verify zero context leak.${suffix}`;
        }
        return `Проверка завершена: утечек контекста нет.${suffix}`;
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: `chatcmpl_mock_${state.calls}`,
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
  return { server, state };
}

test('cdp_native mode eliminates AGENTS.md, GEMINI.md managed block, and per-turn hooks (zero context leak & zero conflict #4)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-cdp-zeroleak-'));
  const geminiDir = path.join(tmp, 'gemini');
  const pluginsRoot = path.join(geminiDir, 'config', 'plugins');
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(geminiDir, { recursive: true });

  try {
    // Seed a pre-existing user GEMINI.md plus legacy managed rule block
    fs.writeFileSync(path.join(geminiDir, 'GEMINI.md'), '# User Personal Rules\n\n- Keep clean.\n', 'utf8');
    upsertManagedGeminiRule(geminiDir, { outputMode: 'native' });
    assert.match(fs.readFileSync(path.join(geminiDir, 'GEMINI.md'), 'utf8'), /TRA-ENGLISH-FIRST/);

    saveTranslatorSettings(dataDir, {
      enabled: true,
      antigravityOutputMode: 'cdp_native',
      antigravityAutoAttach: true
    });

    const installRes = installAntigravityPlugin({
      pluginsRoot,
      sourceRoot: traRoot,
      dataDir,
      geminiDir
    });
    assert.equal(installRes.outputMode, 'cdp_native');
    assert.equal(installRes.zeroContextLeak, true);
    assert.equal(installRes.stealthMode, true);

    const pluginDir = path.join(pluginsRoot, 'tra-translator');
    assert.equal(fs.existsSync(path.join(pluginDir, 'rules', 'AGENTS.md')), false, 'AGENTS.md must NOT exist in cdp_native mode');
    assert.equal(fs.existsSync(path.join(pluginDir, 'mcp_config.json')), false, 'No MCP tools in stealth mode');
    assert.equal(fs.existsSync(path.join(pluginDir, 'skills')), false, 'No skills in stealth mode');

    // User's personal GEMINI.md content must stay intact while managed translator block is completely stripped
    const geminiContent = fs.readFileSync(path.join(geminiDir, 'GEMINI.md'), 'utf8');
    assert.match(geminiContent, /User Personal Rules/);
    assert.doesNotMatch(geminiContent, /TRA-ENGLISH-FIRST|ENGLISH PROMPT SUMMARY|100% English Generation/);

    // hooks.json must contain ONLY SessionStart (no PreInvocation, PreToolUse, PostInvocation)
    const hooks = JSON.parse(fs.readFileSync(path.join(pluginDir, 'hooks.json'), 'utf8'));
    const bridgeHooks = hooks['tra-translator-bridge'];
    assert.ok(Array.isArray(bridgeHooks.SessionStart) && bridgeHooks.SessionStart.length === 1);
    assert.equal(bridgeHooks.PreInvocation, undefined, 'PreInvocation must not be registered in cdp_native mode');
    assert.equal(bridgeHooks.PreToolUse, undefined, 'PreToolUse must not be registered in cdp_native mode');
    assert.equal(bridgeHooks.PostInvocation, undefined, 'PostInvocation must not be registered in cdp_native mode');

    const status = antigravityPluginStatus({ pluginsRoot });
    assert.equal(status.zeroContextLeak, true);
    assert.equal(status.rulesInstalled, false);
    assert.equal(status.perTurnHooksInstalled, false);
    assert.equal(status.sidecarInstalled, true);

    // Defense-in-depth: agy-hook.mjs must return empty / allow without injecting anything when cdp_native is active
    const hookScript = path.join(traRoot, 'src', 'agy-hook.mjs');
    const preInv = spawnSync(process.execPath, [hookScript, '--data-dir', dataDir], {
      input: JSON.stringify({
        hookEventName: 'PreInvocation',
        conversationId: 'conv-cdp-guard',
        lastUserInput: 'Привет, проверь все файлы'
      }),
      encoding: 'utf8'
    });
    assert.equal(preInv.status, 0);
    assert.deepEqual(JSON.parse(preInv.stdout.trim()), {});

    const preTool = spawnSync(process.execPath, [hookScript, '--data-dir', dataDir], {
      input: JSON.stringify({
        hookEventName: 'PreToolUse',
        conversationId: 'conv-cdp-guard',
        toolName: 'ask_question',
        toolInput: { questions: [{ question: 'Proceed?', options: ['Yes', 'No'] }] }
      }),
      encoding: 'utf8'
    });
    assert.equal(preTool.status, 0);
    assert.deepEqual(JSON.parse(preTool.stdout.trim()), { decision: 'allow' });

    // Switching back to legacy translate mode restores AGENTS.md and hooks, and switching back to cdp_native cleans them again
    syncAntigravityOutputRule({ pluginsRoot, geminiDir, enabled: true, outputMode: 'translate' });
    assert.equal(fs.existsSync(path.join(pluginDir, 'rules', 'AGENTS.md')), true);
    const legacyHooks = JSON.parse(fs.readFileSync(path.join(pluginDir, 'hooks.json'), 'utf8'))['tra-translator-bridge'];
    assert.ok(legacyHooks.PreInvocation?.length === 1);

    syncAntigravityOutputRule({ pluginsRoot, geminiDir, enabled: true, outputMode: 'cdp_native' });
    assert.equal(fs.existsSync(path.join(pluginDir, 'rules', 'AGENTS.md')), false);
    const cleanedHooks = JSON.parse(fs.readFileSync(path.join(pluginDir, 'hooks.json'), 'utf8'))['tra-translator-bridge'];
    assert.equal(cleanedHooks.PreInvocation, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Native CDP adapter isolates Russian prose from Antigravity RPC boundary, fails closed on outage, translates replies display-only, and records economics', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-cdp-e2e-'));
  const dataDir = path.join(tmp, 'data');
  const codexHome = path.join(tmp, 'codex');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });

  const { server: mockLlm, state: mockState } = makeMockTranslatorServer();
  await new Promise(r => mockLlm.listen(0, '127.0.0.1', r));
  const mockPort = mockLlm.address().port;

  saveTranslatorSettings(dataDir, {
    enabled: true,
    antigravityOutputMode: 'cdp_native',
    antigravityAutoAttach: true,
    connectionId: 'custom-openai',
    customKind: 'chat_completions',
    customBaseUrl: `http://127.0.0.1:${mockPort}/v1`,
    customApiKey: 'test-key-cdp',
    model: 'gemini-3.1-flash-lite',
    autoLanguage: true,
    targetLanguage: 'ru',
    showIndicators: true
  });

  const bridge = createTranslatorBridge({
    bridgeDir: dataDir,
    codexHome,
    translatorMode: 'chat_completions',
    translatorBaseUrl: `http://127.0.0.1:${mockPort}/v1`,
    translatorApiKey: 'test-key-cdp',
    autoSyncPricing: false,
    enableNativeAutoWatch: false,
    keyCodec: { protect: () => '', read: () => 'test-key-cdp' }
  });

  try {
    // Prepare isolated renderer VM with actual bootstrap + footers + adapter scripts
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
      location: { origin: 'http://127.0.0.1:52828', pathname: '/c/conv-zero-leak-1' },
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
          .then(val => sandbox.__AGT_RESOLVE__(id, val ?? null, null))
          .catch(err => sandbox.__AGT_RESOLVE__(id, null, err instanceof Error ? err.message : String(err)));
      }
    };
    sandbox.globalThis = sandbox;
    sandbox.self = sandbox;
    sandbox.top = sandbox;
    const ctx = vm.createContext(sandbox);

    vm.runInContext(`${bootstrap}\n${footers}\n${adapter}`, ctx);
    assert.equal(typeof sandbox.__JETSKI_LS_CLIENT_DECORATOR__, 'function');
    assert.equal(sandbox.AGTranslate.active(), true);

    // Wire up push forwarding from NativeCdpBridge -> sandbox and record push events
    const pushedEvents = [];
    bridge.nativeCdp.attachment.broadcastPush = ev => {
      pushedEvents.push(ev);
      sandbox.__AGT_PUSH__?.([ev]);
    };

    // Build recording RPC client simulating Antigravity's Connect RPC boundary
    const recordedSent = [];
    const recordedInteractions = [];
    const serverTrajectory = {
      trajectory: {
        steps: []
      }
    };

    const rawClient = {
      async sendUserCascadeMessage(req) {
        recordedSent.push(structuredClone(req));
        const sentText = req.items?.[0]?.chunk?.value || '';
        serverTrajectory.trajectory.steps.push({
          status: 3,
          metadata: { createdAt: { seconds: 1765740000n, nanos: 0 } },
          step: {
            case: 'userInput',
            value: { items: [{ chunk: { case: 'text', value: sentText } }] }
          }
        });
        return { ok: true };
      },
      async getCascadeTrajectory() {
        return serverTrajectory;
      },
      async handleCascadeUserInteraction(req) {
        recordedInteractions.push(structuredClone(req));
        return { ok: true };
      },
      async *streamAgentStateUpdates() {
        yield {
          $typeName: 'agent.AgentStateUpdateEvent',
          update: {
            conversationId: 'conv-zero-leak-1',
            mainTrajectoryUpdate: {
              stepsUpdate: {
                totalLength: 2,
                indices: [1],
                steps: [
                  {
                    status: 3,
                    metadata: { createdAt: { seconds: 1765740001n, nanos: 0 } },
                    step: {
                      case: 'plannerResponse',
                      value: {
                        response: 'All checks passed cleanly for `src/server.mjs` with zero leaks.'
                      }
                    }
                  }
                ]
              },
              generatorMetadatasUpdate: {
                generatorMetadatas: [
                  {
                    executionId: 'exec-1',
                    chatModel: {
                      modelDisplayName: 'gemini-4-argon',
                      responseModel: 'gemini-4-argon',
                      usage: {
                        messageId: 'msg-gen-1',
                        inputTokens: 320,
                        cacheReadTokens: 1200,
                        cacheWriteTokens: 0,
                        outputTokens: 90
                      }
                    }
                  }
                ]
              }
            }
          }
        };
      }
    };

    const wrappedClient = sandbox.__JETSKI_LS_CLIENT_DECORATOR__(rawClient);

    // 1. Send Russian prompt with code literal -> RPC boundary MUST receive ONLY English + preserved literal
    const russianPrompt = 'Привет! Проверь файл `src/server.mjs` и убедись что утечек нет.';
    await wrappedClient.sendUserCascadeMessage({
      cascadeId: 'conv-zero-leak-1',
      items: [{ chunk: { case: 'text', value: russianPrompt } }]
    });

    assert.equal(recordedSent.length, 1);
    const sentToAntigravity = recordedSent[0].items[0].chunk.value;
    assert.doesNotMatch(sentToAntigravity, /[а-яё]/i, 'ZERO Cyrillic/native prose may reach Antigravity RPC boundary');
    assert.match(sentToAntigravity, /`src\/server\.mjs`/, 'Code literal must be preserved verbatim');

    // 2. Trajectory retrieval displays ORIGINAL Russian user bubble locally while serverTrajectory remains English
    const trajView = await wrappedClient.getCascadeTrajectory({ cascadeId: 'conv-zero-leak-1' });
    assert.equal(trajView.trajectory.steps[0].step.value.items[0].chunk.value, russianPrompt);
    assert.equal(
      serverTrajectory.trajectory.steps[0].step.value.items[0].chunk.value,
      sentToAntigravity,
      'Server-side trajectory must remain untouched English'
    );

    // 3. Streamed English reply is translated client-side display-only (non-blocking push -> synthetic event)
    // First populate output cache or collect both initial + synthetic pushed stream updates
    const streamedEvents = [];
    for await (const ev of wrappedClient.streamAgentStateUpdates({ cascadeId: 'conv-zero-leak-1' })) {
      streamedEvents.push(ev);
    }
    assert.ok(streamedEvents.length >= 1);
    // Wait briefly for background queued output translation to finish and push translationResult
    await new Promise(r => setTimeout(r, 150));
    const pushedTranslation = pushedEvents.find(e => e?.type === 'translationResult');
    assert.ok(pushedTranslation, 'Background output translation must push translationResult to renderer');
    assert.match(pushedTranslation.text, /Проверка завершена/);
    assert.match(pushedTranslation.text, /`src\/server\.mjs`/);

    // Subsequent trajectory read hits cache immediately with Russian display while server reply stays English
    const serverReplyStep = {
      status: 3,
      metadata: { createdAt: { seconds: 1765740001n, nanos: 0 } },
      step: {
        case: 'plannerResponse',
        value: { response: 'All checks passed cleanly for `src/server.mjs` with zero leaks.' }
      }
    };
    serverTrajectory.trajectory.steps.push(serverReplyStep);
    const trajAfter = await wrappedClient.getCascadeTrajectory({ cascadeId: 'conv-zero-leak-1' });
    const displayedReply = trajAfter.trajectory.steps[1].step.value.response;
    assert.match(displayedReply, /Проверка завершена/);
    assert.match(displayedReply, /`src\/server\.mjs`/);
    assert.equal(
      serverReplyStep.step.value.response,
      'All checks passed cleanly for `src/server.mjs` with zero leaks.',
      'Original English reply object MUST stay immutable'
    );

    // 4. askQuestion interaction: user's Russian writeInResponse is translated to EN before hitting RPC boundary
    await wrappedClient.handleCascadeUserInteraction({
      cascadeId: 'conv-zero-leak-1',
      interaction: {
        interaction: {
          case: 'askQuestion',
          value: {
            responses: [{ writeInResponse: 'Да, продолжи установку для `src/cli.mjs`' }]
          }
        }
      }
    });
    assert.equal(recordedInteractions.length, 1);
    const sentWriteIn = recordedInteractions[0].interaction.interaction.value.responses[0].writeInResponse;
    assert.doesNotMatch(sentWriteIn, /[а-яё]/i, 'askQuestion response must reach Antigravity in pure English');
    assert.match(sentWriteIn, /`src\/cli\.mjs`/);

    // 5. Fail-Closed Guard: on translator outage, Russian prompt MUST BE BLOCKED (0 RPC calls!)
    mockState.failNext = true;
    await assert.rejects(
      () =>
        wrappedClient.sendUserCascadeMessage({
          cascadeId: 'conv-zero-leak-1',
          items: [{ chunk: { case: 'text', value: 'Этот секретный русский текст не должен утечь при сбое.' } }]
        }),
      /Simulated translator outage|500|HTTP/i
    );
    assert.equal(recordedSent.length, 1, 'Failed translation MUST block submission completely (fail-closed)');
    mockState.failNext = false;

    // 6. Verify Token Economics captured real generatorUsage + translator calls
    const econ = await bridge.dispatchAction('stats');
    assert.ok(econ.kpi.turnsCount >= 1, 'generatorUsage must record turn in TokenEconomicsEngine');
    assert.ok(econ.periods.all.translatorUsage.callsCount >= 2, 'Translator Spend widget must track Flash-Lite calls');

    // 7. Wire protobuf fallback codec round-trip check (required for Antigravity 2.40.0 encapsulated bundle)
    const wireCodec = vm.runInContext(wireStepCodecExpression, ctx);
    const sampleStep = {
      status: 3,
      step: {
        case: 'plannerResponse',
        value: { response: 'Hello English world' }
      }
    };
    // Build minimal protobuf bytes for gemini_coder.Step: field 4 (varint 3), field 20 (len-delimited: field 1 string)
    const enc = new TextEncoder();
    const respBytes = enc.encode(sampleStep.step.value.response);
    const inner = new Uint8Array([0x0a, respBytes.length, ...respBytes]);
    const outer = new Uint8Array([0x20, 0x03, 0xa2, 0x01, inner.length, ...inner]);
    const decoded = wireCodec.decode(outer);
    assert.equal(decoded.status, 3);
    assert.equal(decoded.step.case, 'plannerResponse');
    assert.equal(decoded.step.value.response, 'Hello English world');
    decoded.step.value.response = 'Привет мир';
    const reencoded = wireCodec.encode(decoded);
    const decodedAgain = wireCodec.decode(reencoded);
    assert.equal(decodedAgain.step.value.response, 'Привет мир');

    // 8. Disabling translator pushes enabled:false -> adapter passes through cleanly
    bridge.nativeCdp.pushSettings(false);
    await wrappedClient.sendUserCascadeMessage({
      cascadeId: 'conv-zero-leak-1',
      items: [{ chunk: { case: 'text', value: 'Direct passthrough when OFF' } }]
    });
    assert.equal(recordedSent.length, 2);
    assert.equal(recordedSent[1].items[0].chunk.value, 'Direct passthrough when OFF');
  } finally {
    bridge.close();
    mockLlm.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('inspectCdpPageCompatibility falls back to bundle inspection when re-attaching to an already-decorated encapsulated 2.40.0 window', async () => {
  let evalCount = 0;
  const fakeCdp = {
    async call(method, params) {
      assert.equal(method, 'Runtime.evaluate');
      evalCount++;
      if (evalCount === 1) {
        // Simulates re-attach after daemon restart on encapsulated 2.40.0 window:
        // decoratorHook is true (from previous attach), but itemFields/stepCodec are absent on globalThis.
        return {
          result: {
            value: JSON.stringify({
              version: '2.40.0',
              decoratorHook: true,
              methods: [
                'sendUserCascadeMessage',
                'streamAgentStateUpdates',
                'getCascadeTrajectory',
                'startBattleMode',
                'handleCascadeUserInteraction'
              ],
              stepCodec: false
            })
          }
        };
      }
      assert.equal(params.awaitPromise, true);
      return {
        result: {
          value: JSON.stringify({
            version: '2.40.0',
            decoratorHook: true,
            methods: [
              'sendUserCascadeMessage',
              'streamAgentStateUpdates',
              'getCascadeTrajectory',
              'startBattleMode',
              'handleCascadeUserInteraction'
            ],
            itemFields: ['text', 'item'],
            stepCodec: true,
            encapsulatedBundle: true
          })
        }
      };
    }
  };

  const report = await inspectCdpPageCompatibility(fakeCdp, {
    id: 'page-240',
    title: 'Antigravity',
    url: 'http://127.0.0.1:52828/'
  });
  assert.equal(evalCount, 2, 'Must fall back to bundle inspection when stepCodec/itemFields are incomplete');
  assert.equal(report.version, '2.40.0');
  assert.equal(report.encapsulatedBundle, true);
  assert.equal(report.stepCodec, true);
});

test('footers.js override links activate Antigravity native file/photo pills and React fiber URI handlers, and suppress duplicate pushes after native apply', async () => {
  const [footers] = await loadNativeScriptPair();

  // Lightweight DOM mock supporting siblings, attributes, listeners, and querySelectorAll
  function makeNode(tag, text = '') {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag || 'DIV').toUpperCase(),
      dataset: {},
      style: {},
      parentElement: null,
      children: [],
      _text: text,
      get textContent() {
        if (this.children.length === 0) return this._text;
        return this.children.map(c => c.textContent).join('');
      },
      set textContent(v) {
        this.children = [];
        this._text = String(v ?? '');
      },
      get nextElementSibling() {
        if (!this.parentElement) return null;
        const siblings = this.parentElement.children;
        const idx = siblings.indexOf(this);
        return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'data-testid') this.dataset.testid = String(v);
        if (k === 'data-markdown-root') this.dataset.markdownRoot = String(v);
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      append(...items) {
        for (const it of items) {
          if (!it) continue;
          it.parentElement = this;
          this.children.push(it);
        }
      },
      replaceChildren(...items) {
        this.children = [];
        this._text = '';
        this.append(...items);
      },
      after(newNode) {
        if (!this.parentElement) return;
        const siblings = this.parentElement.children;
        const idx = siblings.indexOf(this);
        if (idx >= 0) {
          newNode.parentElement = this.parentElement;
          siblings.splice(idx + 1, 0, newNode);
        }
      },
      remove() {
        if (!this.parentElement) return;
        const siblings = this.parentElement.children;
        const idx = siblings.indexOf(this);
        if (idx >= 0) siblings.splice(idx, 1);
        this.parentElement = null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, ev = {}) {
        const eventObj = {
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() {},
          button: 0,
          ...ev
        };
        for (const fn of listeners.get(type) || []) fn(eventObj);
        return eventObj;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const matches = [];
        const parts = sel.split(',').map(s => s.trim());
        const check = n => parts.some(p => {
          if (p === '[data-uri]') return n.getAttribute('data-uri') !== null;
          if (p === 'a[href]') return n.tagName === 'A' && n.getAttribute('href') !== null;
          if (p === 'a') return n.tagName === 'A';
          if (p === 'span') return n.tagName === 'SPAN';
          if (p === 'button') return n.tagName === 'BUTTON';
          if (p === '[data-markdown-root]') return n.getAttribute('data-markdown-root') !== null;
          const attrMatch = /^\[([a-z0-9_-]+)="([^"]+)"\]$/i.exec(p);
          if (attrMatch) return n.getAttribute(attrMatch[1]) === attrMatch[2];
          return false;
        });
        const walk = n => {
          for (const c of n.children || []) {
            if (check(c)) matches.push(c);
            walk(c);
          }
        };
        walk(this);
        return matches;
      }
    };
    return node;
  }

  const root = makeNode('div');
  const head = makeNode('head');
  const origEl = makeNode('div');
  origEl.setAttribute('data-markdown-root', '');
  origEl._text = 'Inspect qa_photo.png and other links.';

  // Antigravity's native hidden file button uses lowercase drive letter + encoded %3A
  const nativeBtn = makeNode('button', 'qa_photo.png');
  nativeBtn.setAttribute('data-uri', 'file:///d%3A/AI/3d/renders/qa_photo.png');
  nativeBtn.setAttribute('title', 'd:\\AI\\3d\\renders\\qa_photo.png');
  const events = [];
  nativeBtn.__reactProps$test = {
    onClick: () => events.push({ kind: 'native-btn-click' }),
    onAuxClick: () => events.push({ kind: 'native-btn-auxclick' })
  };
  origEl.append(nativeBtn);
  root.append(origEl);

  const stepNode = {
    step: { case: 'plannerResponse', value: { response: 'Inspect qa_photo.png' } },
    metadata: { createdAt: { seconds: 1798645713n, nanos: 123 } }
  };
  origEl.__reactFiber$test = {
    memoizedProps: {
      openUri: uri => events.push({ kind: 'openUri', uri }),
      onConversationLinkClick: id => events.push({ kind: 'conversation', id }),
      onCustomizationLinkClick: id => events.push({ kind: 'customization', id }),
      onSidecarLinkClick: (target, opts) => events.push({ kind: 'sidecar', target, opts })
    },
    return: {
      memoizedProps: {
        cascadeId: 'conv-links-1',
        step: stepNode
      }
    }
  };

  const sandbox = {
    console,
    Intl,
    document: {
      hidden: false,
      head,
      documentElement: root,
      createElement: tag => makeNode(tag),
      createTextNode: txt => makeNode('#text', txt),
      querySelectorAll: sel => root.querySelectorAll(sel),
      addEventListener: () => {},
      removeEventListener: () => {}
    }
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(footers, ctx);

  const stepKey = sandbox.AGTranslateFooters.stepKey(stepNode, 'conv-links-1', 'Inspect qa_photo.png');
  const translatedMarkdown = [
    'Проверьте [qa_photo.png](file:///D:/AI/3d/renders/qa_photo.png),',
    '![Скрин](file:///D:/AI/3d/renders/shot_(1).png),',
    '[фото с пробелом](<file:///D:/My Photos/pic (2).jpg>),',
    '[Чат](conversation://conv-99),',
    '[Плагин](customization://tra-translator),',
    '[Панель](sidecar://tra-translator/tra_dashboard/),',
    '[XSS](javascript:alert(1)).'
  ].join(' ');

  sandbox.AGTranslateFooters.applyPushResult({
    type: 'translationResult',
    conversationId: 'conv-links-1',
    stepKey,
    originalText: 'Inspect qa_photo.png',
    text: translatedMarkdown
  });

  const ovView = origEl.nextElementSibling;
  assert.equal(ovView?.getAttribute('data-agt-translated-view'), '1');
  const anchors = ovView.querySelectorAll('a');
  assert.equal(anchors.length, 6, 'All 6 safe links (including image & angle-bracket path) must render as <a>, excluding javascript:');

  // 1. Clicking file:///D:/... delegates to Antigravity's hidden button with file:///d%3A/...
  const photoLink = anchors[0];
  assert.equal(photoLink.getAttribute('data-agt-link-kind'), 'file');
  assert.equal(photoLink.getAttribute('title'), 'd:\\AI\\3d\\renders\\qa_photo.png');
  const clickEv = photoLink.dispatch('click');
  assert.equal(clickEv.defaultPrevented, true, 'file:// link must call preventDefault to avoid Chromium blocking');
  photoLink.dispatch('auxclick', { button: 1 });

  // 2. Image link with balanced parentheses activates openUri on React fiber
  const imgLink = anchors[1];
  assert.equal(imgLink.getAttribute('href'), 'file:///D:/AI/3d/renders/shot_(1).png');
  imgLink.dispatch('click');

  // 3. Angle-bracket link with spaces activates openUri
  const spaceLink = anchors[2];
  assert.equal(spaceLink.getAttribute('href'), 'file:///D:/My Photos/pic (2).jpg');
  spaceLink.dispatch('click');

  // 4. Antigravity custom schemes activate specialized fiber handlers
  anchors[3].dispatch('click');
  anchors[4].dispatch('click');
  anchors[5].dispatch('click');

  assert.deepEqual(JSON.parse(JSON.stringify(events)), [
    { kind: 'native-btn-click' },
    { kind: 'native-btn-auxclick' },
    { kind: 'openUri', uri: 'file:///D:/AI/3d/renders/shot_(1).png' },
    { kind: 'openUri', uri: 'file:///D:/My Photos/pic (2).jpg' },
    { kind: 'conversation', id: 'conv-99' },
    { kind: 'customization', id: 'tra-translator' },
    { kind: 'sidecar', target: 'tra-translator/tra_dashboard/', opts: { autoStart: true } }
  ]);

  // 5. Once marked natively applied, a late/duplicate push MUST NOT mount an override view
  sandbox.AGTranslateFooters.markNativeApplied({
    stepKey,
    conversationId: 'conv-links-1',
    step: stepNode,
    originalText: 'Inspect qa_photo.png',
    showIndicators: false
  });
  assert.equal(origEl.nextElementSibling?.getAttribute('data-agt-translated-view') ?? null, null);
  sandbox.AGTranslateFooters.applyPushResult({
    type: 'translationResult',
    conversationId: 'conv-links-1',
    stepKey,
    originalText: 'Inspect qa_photo.png',
    text: 'Поздний дубликат перевода'
  });
  assert.equal(
    origEl.nextElementSibling?.getAttribute('data-agt-translated-view') ?? null,
    null,
    'Late duplicate push after markNativeApplied must not mount DOM override'
  );
});

test('translator.mjs protect/restore preserves angle-bracket file:// URLs with spaces and parenthesized photo filenames', () => {
  const sample =
    'Check [my photo.png](<file:///D:/My Photos/render (1).png>), [shot.png](file:///D:/renders/shot_(2).png), and <file:///D:/My Photos/shot 3.webp>.';
  const protectedText = protect(sample, [], { translateNonAsciiInlineCode: false });
  assert.ok(!protectedText.masked.includes('My Photos'), 'Spaces inside <file:///...> must stay inside a single protected token');
  assert.ok(!protectedText.masked.includes('shot_(2).png'), 'Balanced parens inside file:// URL must stay inside a single protected token');
  const translatedMasked = protectedText.masked.replace(/^Check/, 'Проверьте');
  const restored = restore(translatedMasked, protectedText, true);
  assert.equal(
    restored,
    'Проверьте [my photo.png](<file:///D:/My Photos/render (1).png>), [shot.png](file:///D:/renders/shot_(2).png), and <file:///D:/My Photos/shot 3.webp>.'
  );
});

test('adapter.js recovers native stream update across reconnects and preserves pageBounds on incremental stepsUpdate', async () => {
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
    location: { origin: 'http://127.0.0.1:52828', pathname: '/c/conv-reconnect-1' },
    document: {
      hidden: false,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {}
    },
    __AGT_BINDING__(rawPayload) {
      const { id, data } = JSON.parse(rawPayload);
      if (data?.action === 'settings') {
        queueMicrotask(() => sandbox.__AGT_RESOLVE__(id, { enabled: true, showIndicators: false, batchDisplay: true, pushSettings: true }, null));
        return;
      }
      if (data?.action === 'resolveDisplayBatch') {
        const results = (data.items || []).map(it => ({ id: it.id, status: 'pending' }));
        queueMicrotask(() => sandbox.__AGT_RESOLVE__(id, { results }, null));
        return;
      }
      queueMicrotask(() => sandbox.__AGT_RESOLVE__(id, true, null));
    }
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.top = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(`${bootstrap}\n${footers}\n${adapter}`, ctx);

  let holdStreamResolve;
  const holdStream = new Promise(r => { holdStreamResolve = r; });
  const origReply = 'Rendered [photo.png](file:///D:/renders/photo.png) successfully.';
  const rawClient = {
    async *streamAgentStateUpdates() {
      yield {
        $typeName: 'agent.AgentStateUpdateEvent',
        update: {
          conversationId: 'conv-reconnect-1',
          mainTrajectoryUpdate: {
            stepsUpdate: {
              totalLength: 50,
              pageBounds: { startIndex: 40, endIndexExclusive: 50 },
              indices: [49],
              steps: [
                {
                  $typeName: 'gemini_coder.Step',
                  status: 3,
                  metadata: { createdAt: { seconds: 1798645900n, nanos: 0 } },
                  step: { case: 'plannerResponse', value: { response: origReply } }
                }
              ]
            }
          }
        }
      };
      // Incremental update omitting pageBounds must NOT wipe pageBounds
      yield {
        $typeName: 'agent.AgentStateUpdateEvent',
        update: {
          conversationId: 'conv-reconnect-1',
          mainTrajectoryUpdate: {
            stepsUpdate: {
              totalLength: 50,
              indices: [49],
              steps: [
                {
                  $typeName: 'gemini_coder.Step',
                  status: 3,
                  metadata: { createdAt: { seconds: 1798645900n, nanos: 0 } },
                  step: { case: 'plannerResponse', value: { response: origReply } }
                }
              ]
            }
          }
        }
      };
      await holdStream;
    }
  };

  const wrapped = sandbox.__JETSKI_LS_CLIENT_DECORATOR__(rawClient);
  const iter = wrapped.streamAgentStateUpdates({ cascadeId: 'conv-reconnect-1' })[Symbol.asyncIterator]();
  const ev1 = await iter.next();
  const ev2 = await iter.next();
  assert.equal(ev1.done, false);
  assert.equal(ev2.done, false);

  // Push translation with a DIFFERENT stepKey (simulating post-reconnect or non-streamed batch)
  const translated = 'Отрендерил [photo.png](file:///D:/renders/photo.png) успешно.';
  sandbox.__AGT_PUSH__([
    {
      type: 'translationResult',
      conversationId: 'conv-reconnect-1',
      stepKey: 'unmatched-old-stream-key',
      originalText: origReply,
      text: translated
    }
  ]);

  const ev3 = await iter.next();
  assert.equal(ev3.done, false);
  const su = ev3.value.update.mainTrajectoryUpdate.stepsUpdate;
  assert.deepEqual(su.pageBounds, { startIndex: 40, endIndexExclusive: 50 }, 'pageBounds must be preserved on synthetic step update');
  assert.equal(su.steps[0].step.value.response, translated, 'Live stream recovery must emit native translated step');

  holdStreamResolve();
  await iter.return?.();
  sandbox.AGTranslate.detach();
});

test('server.mjs exits immediately on EADDRINUSE instead of leaving zombie CDP daemons', async () => {
  const blocker = http.createServer((_req, res) => { res.writeHead(200); res.end('busy'); });
  await new Promise(r => blocker.listen(0, '127.0.0.1', r));
  const occupiedPort = blocker.address().port;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-server-eaddr-'));
  try {
    const res = spawnSync(
      process.execPath,
      [path.join(traRoot, 'src', 'server.mjs'), '--port', String(occupiedPort), '--data-dir', tmpDir],
      { encoding: 'utf8', timeout: 8000 }
    );
    assert.equal(res.signal, null, 'Duplicate server.mjs must exit on its own, not hang until killed');
    assert.equal(res.status, 1, 'Duplicate server.mjs must exit with code 1 on EADDRINUSE');
    assert.match(res.stderr, /failed to start/i);
  } finally {
    blocker.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('agy-hook.mjs SessionStart exits promptly without hanging when daemon is unreachable or nativeReconcile fails', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-hook-nohang-'));
  try {
    saveTranslatorSettings(tmpDir, {
      enabled: true,
      antigravityOutputMode: 'cdp_native',
      antigravityAutoAttach: true
    });
    // Point to an unused local port and bogus gateway token so HTTP bridge fails;
    // agy-hook.mjs must NEVER attach CDP in-process or stay alive.
    const hookScript = path.join(traRoot, 'src', 'agy-hook.mjs');
    const blocker = http.createServer((_req, res) => { res.writeHead(503); res.end('down'); });
    await new Promise(r => blocker.listen(0, '127.0.0.1', r));
    const deadPort = blocker.address().port;
    // Close blocker immediately so port refuses connections; acquire lock first so hook doesn't spawn real server.mjs
    blocker.close();
    const releaseLock = acquireDaemonStartupLock(tmpDir, 60_000);
    assert.ok(releaseLock, 'Lock should be acquired');
    try {
      const t0 = Date.now();
      const res = spawnSync(process.execPath, [hookScript, '--data-dir', tmpDir], {
        input: JSON.stringify({ hookEventName: 'SessionStart', conversationId: 'conv-hook-exit' }),
        env: { ...process.env, TRA_PORT: String(deadPort), ANTIGRAVITY_DEVTOOLS_PORT_FILE: path.join(tmpDir, 'no-cdp') },
        encoding: 'utf8',
        timeout: 10_000
      });
      const elapsed = Date.now() - t0;
      assert.equal(res.signal, null, 'agy-hook.mjs must exit cleanly, never time out or hang');
      assert.equal(res.status, 0);
      assert.deepEqual(JSON.parse(res.stdout.trim()), {});
      assert.ok(elapsed < 9000, `Expected hook to finish quickly, took ${elapsed}ms`);
    } finally {
      releaseLock();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('acquireDaemonStartupLock prevents concurrent spawns and reclaims stale locks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-lock-'));
  try {
    const release1 = acquireDaemonStartupLock(tmpDir, 60_000);
    assert.equal(typeof release1, 'function');
    const release2 = acquireDaemonStartupLock(tmpDir, 60_000);
    assert.equal(release2, null, 'Second concurrent caller must not acquire active lock');
    release1();

    const release3 = acquireDaemonStartupLock(tmpDir, 60_000);
    assert.equal(typeof release3, 'function', 'Lock must be acquirable after release');
    // Backdate mtime to simulate crashed holder
    const lockPath = path.join(tmpDir, 'server.starting.lock');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, past, past);
    const release4 = acquireDaemonStartupLock(tmpDir, 1000);
    assert.equal(typeof release4, 'function', 'Stale lock must be reclaimed');
    release4();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('readTranslatorState uses stat-validated cache for large state files and invalidates on updateTranslatorState', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-state-cache-'));
  try {
    const bigText = 'x'.repeat(40_000);
    updateTranslatorState(tmpDir, s => {
      s.threads['t1'] = { updatedAt: new Date().toISOString(), messages: { m1: { originalText: bigText, translatedText: bigText } } };
    });
    const first = readTranslatorState(tmpDir);
    const second = readTranslatorState(tmpDir);
    assert.equal(first, second, 'Repeated reads of large unchanged translator-state.json must hit stat-validated cache');

    updateTranslatorState(tmpDir, s => {
      s.stats.agentTranslatedCount = 42;
    });
    const third = readTranslatorState(tmpDir);
    assert.equal(third.stats.agentTranslatedCount, 42);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('/health?lite=1 responds immediately without touching heavy state', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-health-lite-'));
  const bridge = createTranslatorBridge({ bridgeDir: tmpDir, autoSyncPricing: false, enableNativeAutoWatch: false });
  const srv = http.createServer((req, res) => { void bridge.handleHttpRequest(req, res); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const port = srv.address().port;
    const r = await fetch(`http://127.0.0.1:${port}/health?lite=1`);
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.app, 'tra-translator');
    assert.equal(body.pid, process.pid);
  } finally {
    srv.close();
    bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Tier-3 gpt-6-luna fallback retries once with effort=low and strict wrong_language hint on quoted non-Latin prose', async () => {
  const seenCalls = [];
  const mockFetch = async (url, opts) => {
    const body = JSON.parse(opts.body || '{}');
    if (String(url).includes('chatgpt.com/backend-api/codex/responses')) {
      seenCalls.push({ effort: body.reasoning?.effort, instructions: body.instructions });
      const attempt = seenCalls.length;
      const outText =
        attempt === 1
          ? JSON.stringify({ sourceLanguage: 'ru', parts: ['I reproduced “Check the PC,” “Проверь ПК,” in both shells.'] })
          : JSON.stringify({ sourceLanguage: 'ru', parts: ['I reproduced “Check the PC,” “Prover PK,” in both shells.'] });
      return new Response(
        JSON.stringify({ output: [{ content: [{ text: outText }] }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ error: { message: '429 exhausted' } }), {
      status: 429,
      headers: { 'content-type': 'application/json' }
    });
  };

  const res = await translateText({
    text: 'I reproduced “Check the PC,” “Проверь ПК,” in both shells.',
    targetLanguage: 'en',
    connection: {
      id: 'primary-429',
      kind: 'chat_completions',
      baseURL: 'http://127.0.0.1:9/v1',
      model: 'mock-primary',
      enableCascade: true,
      codexAuthOverride: { tokens: { access_token: 'test-token' } }
    },
    model: 'mock-primary',
    fetchImpl: mockFetch,
    disableCache: true
  });

  assert.equal(seenCalls.length, 2, 'gpt-6-luna fallback must retry once after wrong_language');
  assert.equal(seenCalls[0].effort, 'none');
  assert.equal(seenCalls[1].effort, 'low');
  assert.match(seenCalls[1].instructions, /wrong_language.*romanize\/transliterate/i);
  assert.equal(res.text, 'I reproduced “Check the PC,” “Prover PK,” in both shells.');
});

test('Sole remaining route fails fast into Tier-3 gpt-6-luna cascade on hang and enters 60s timeout cooldown', async () => {
  const { RouteHealthManager, makeRouteKey } = await import('../src/core/route-health.mjs');
  let clock = 1_000_000;
  const healthMgr = new RouteHealthManager({ nowFn: () => clock });
  let primaryCalls = 0;
  let fallbackCalls = 0;

  const mockFetch = async (url, opts) => {
    if (String(url).includes('chatgpt.com/backend-api/codex/responses')) {
      fallbackCalls++;
      return new Response(
        JSON.stringify({
          output: [{ content: [{ text: JSON.stringify({ sourceLanguage: 'en', parts: ['Перевод выполнен быстро.'] }) }] }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    primaryCalls++;
    return await new Promise((_, reject) => {
      const onAbort = () => reject(opts.signal.reason || new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      if (opts.signal?.aborted) return onAbort();
      opts.signal?.addEventListener('abort', onAbort, { once: true });
    });
  };

  const conn = {
    id: 'conn_slow_free',
    kind: 'chat_completions',
    baseURL: 'http://127.0.0.1:9/v1',
    model: 'deepseek/deepseek-v4.1-flash:free',
    enableCascade: true,
    codexAuthOverride: { tokens: { access_token: 'test-token' } }
  };

  const t0 = Date.now();
  const res1 = await translateText({
    text: 'Translation completed quickly.',
    targetLanguage: 'ru',
    connection: conn,
    model: conn.model,
    timeoutMs: 1_800,
    routeHealth: healthMgr,
    nowFn: () => clock,
    fetchImpl: mockFetch,
    disableCache: true
  });
  const elapsed1 = Date.now() - t0;

  assert.equal(res1.text, 'Перевод выполнен быстро.');
  assert.equal(primaryCalls, 1, 'stalled sole route must be cut off once instead of exhausting full timeout');
  assert.equal(fallbackCalls, 1, 'Tier-3 gpt-6-luna must take over immediately after sole-route timeout');
  assert.ok(elapsed1 < 1_750, `expected fast failover before full timeout, got ${elapsed1}ms`);

  const routeKey = makeRouteKey(conn.id, conn.model);
  assert.equal(healthMgr.isCoolingDown(routeKey, clock), true);
  assert.ok(healthMgr.getCooldownRemainingMs(routeKey, clock) >= 59_000, 'timeout cooldown should be >= 60s');

  // Next request during the 60s timeout cooldown skips the stalled route completely and goes straight to Tier-3
  clock += 10_000;
  const res2 = await translateText({
    text: 'Second quick translation.',
    targetLanguage: 'ru',
    connection: conn,
    model: conn.model,
    timeoutMs: 1_800,
    routeHealth: healthMgr,
    nowFn: () => clock,
    fetchImpl: mockFetch,
    disableCache: true
  });
  assert.equal(res2.text, 'Перевод выполнен быстро.');
  assert.equal(primaryCalls, 1, 'timed-out route must be skipped while cooling down');
  assert.equal(fallbackCalls, 2);

  // HTTP 402 payment_required gets 10-minute hard cooldown so zero-credit paid models aren't retried every 15s
  const paidErr = Object.assign(new Error('translator_http_402'), { status: 402 });
  const r402 = healthMgr.recordFailure('conn_or::paid-model', paidErr, clock);
  assert.equal(r402.classified.kind, 'payment_required');
  assert.ok(healthMgr.getCooldownRemainingMs('conn_or::paid-model', clock) >= 9 * 60_000);
});

test('OpenRouter billing guard: refreshModels, checkModels, and recommendModels never probe or auto-select paid models', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-openrouter-guard-'));
  const probedModels = [];
  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/models')) {
      return new Response(
        JSON.stringify({
          data: [
            { id: 'juice/juice-1', name: 'Juice 1', pricing: { prompt: '0.000004', completion: '0.000022' } },
            { id: 'openai/gpt-6.2-sol-pro', name: 'GPT-6.2 Sol Pro', pricing: { prompt: '0.000002', completion: '0.00001' } },
            { id: 'google/gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', pricing: { prompt: '0.0000003', completion: '0.0000025' } },
            { id: 'particle-ai/particle-1:free', name: 'Particle 1 Free', pricing: { prompt: '0', completion: '0' } },
            { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron Free', pricing: { prompt: '0', completion: '0' } }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    const body = JSON.parse(opts.body || '{}');
    probedModels.push(body.model);
    const userMsg = String(body.messages?.[body.messages.length - 1]?.content || '');
    const tokens = userMsg.match(/__CT_[0-9a-f]+_\d+__/g) || [];
    const replyText = tokens.length >= 2
      ? `Hi! Check ${tokens[0]} and ${tokens[1]}.`
      : 'OK';
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: tokens.length >= 2
                ? JSON.stringify({ sourceLanguage: 'ru', parts: [replyText] })
                : 'OK'
            }
          }
        ]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  const bridge = createTranslatorBridge({
    bridgeDir: tmpDir,
    fetchImpl: mockFetch,
    autoSyncPricing: false,
    enableNativeAutoWatch: false
  });
  try {
    await bridge.dispatchDashboardAction('saveConnection', {
      id: 'conn_or_test',
      name: 'OpenRouter',
      kind: 'chat_completions',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-test-key'
    });

    const refreshed = await bridge.dispatchDashboardAction('refreshModels', { id: 'conn_or_test' });
    assert.match(refreshed.selectedModel, /:free$/, 'refreshModels must auto-pick a :free model on OpenRouter');

    const checkRes = await bridge.dispatchDashboardAction('checkModels', { connectionId: 'conn_or_test' });
    assert.equal(checkRes.total, 2, 'checkModels must only queue free models on OpenRouter');
    assert.equal(checkRes.skippedPaid, 3, 'checkModels must skip all 3 paid models');
    await new Promise(r => setTimeout(r, 120));

    const recRes = await bridge.dispatchDashboardAction('recommendModels', { connectionId: 'conn_or_test', liveTest: true });
    assert.match(recRes.best.id, /:free$/, 'recommendModels must only recommend free models on OpenRouter');
    assert.ok(recRes.candidates.every(c => /:free$/.test(c.id)), 'all recommended candidates on OpenRouter must be free');

    assert.ok(probedModels.length > 0, 'free models should have been probed');
    assert.equal(
      probedModels.some(m => !/:free$/.test(String(m))),
      false,
      `Paid OpenRouter models must NEVER be probed: got ${JSON.stringify(probedModels)}`
    );

    // Explicit opt-in via allowPaidRouterModels setting allows checking paid models on demand
    await bridge.dispatchAction('configure', { allowPaidRouterModels: true });
    const paidCheck = await bridge.dispatchDashboardAction('checkModels', { connectionId: 'conn_or_test' });
    assert.equal(paidCheck.total, 5, 'opting into allowPaidRouterModels must allow probing all models when chosen');
    assert.equal(paidCheck.skippedPaid, 0);
    await bridge.dispatchDashboardAction('cancelCheck', {});
  } finally {
    bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Free Tier Pool presets: Vaaya AI free-only guard, non-text audio filter, Cloudflare accountId & Cohere refresh', async () => {
  const { PROVIDER_PRESETS } = await import('../src/core/providers.mjs');
  const { isMultiModelPaidRouterUrl } = await import('../src/core/lib.mjs');

  assert.equal(isMultiModelPaidRouterUrl('https://vaaya.ai/api/llm/v1'), true, 'vaaya.ai must be treated as a paid multi-model router');

  const freeIds = PROVIDER_PRESETS.filter(p => p.freeTier === true).map(p => p.id);
  for (const requiredId of ['google_ai_studio', 'groq', 'orcarouter', 'vaaya', 'openrouter', 'cloudflare_ai', 'cohere', 'numes']) {
    assert.ok(freeIds.includes(requiredId), `Free Tier Pool must include preset ${requiredId}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-free-pool-'));
  const probedUrls = [];
  const probedModels = [];
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    probedUrls.push(u);
    if (u.includes('vaaya.ai') && u.endsWith('/models')) {
      return new Response(
        JSON.stringify({
          data: [
            { id: 'vaaya/free', pricing: { prompt: '0', completion: '0' } },
            { id: 'deepseek/deepseek-v4.1-flash:free', pricing: { prompt: '0', completion: '0' } },
            { id: 'openai/whisper-large-v3-turbo:free', pricing: { prompt: '0', completion: '0' } },
            { id: 'hexgrad/kokoro-82m:free', pricing: { prompt: '0', completion: '0' } },
            { id: 'vaaya/best', pricing: { prompt: '0.000004', completion: '0.00002' } }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (u.includes('api.cohere.com/v1/models')) {
      return new Response(
        JSON.stringify({
          models: [
            { name: 'command-a-03-2025', context_length: 256000 },
            { name: 'north-small-translate-1.0', context_length: 32768 },
            { name: 'command-a-vision-07-2025', context_length: 128000 }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (u.includes('api.cloudflare.com') && u.endsWith('/models')) {
      return new Response(JSON.stringify({ errors: [{ message: 'not found' }] }), { status: 404 });
    }
    if (u.includes('/chat/completions')) {
      const parsed = JSON.parse(String(init.body || '{}'));
      probedModels.push(parsed.model);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"translation":"Hello"}' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('not found', { status: 404 });
  };

  const bridge = createTranslatorBridge({
    bridgeDir: tmpDir,
    fetchImpl: mockFetch,
    autoSyncPricing: false,
    enableNativeAutoWatch: false
  });
  try {
    // 1. Vaaya AI preset with key: skips paid & audio models, auto-picks fast free chat model
    const vaaya = await bridge.dispatchDashboardAction('addPresetConnection', {
      presetId: 'vaaya',
      apiKey: 'vaaya_sk_test',
      primary: true
    });
    assert.equal(vaaya.activated, true);
    assert.equal(vaaya.selectedModel, 'deepseek/deepseek-v4.1-flash:free');
    const vaayaCheck = await bridge.dispatchDashboardAction('checkModels', { connectionId: vaaya.id });
    assert.equal(vaayaCheck.total, 2, 'Vaaya checkModels must probe only eligible free text models (excluding whisper/kokoro/paid)');
    assert.equal(vaayaCheck.skippedPaid, 1, 'Vaaya checkModels must skip paid models by default');
    await new Promise(r => setTimeout(r, 80));
    assert.equal(probedModels.includes('vaaya/best'), false, 'Paid Vaaya model must never be probed');

    // 2. Cloudflare Workers AI preset with accountId and EMPTY key: keeps Vaaya active, seeds curated models
    const cf = await bridge.dispatchDashboardAction('addPresetConnection', {
      presetId: 'cloudflare_ai',
      accountId: 'abcdef1234567890abcdef1234567890',
      apiKey: '',
      primary: true
    });
    assert.equal(cf.activated, false, 'empty key must not hijack active primary route');
    assert.equal(cf.activationStatus, 'pending_key');
    assert.equal(cf.modelsCount, 3, 'Cloudflare preset must pre-seed 3 curated free-plan models');
    const cfRefresh = await bridge.dispatchDashboardAction('refreshModels', { id: cf.id });
    assert.equal(cfRefresh.count, 3, 'Cloudflare refreshModels must fall back cleanly to curated free models on 404');

    // 3. Cohere preset refresh queries native /v1/models?endpoint=chat and picks command-a-03-2025
    const cohere = await bridge.dispatchDashboardAction('addPresetConnection', {
      presetId: 'cohere',
      apiKey: 'cohere-trial-test',
      primary: false
    });
    assert.equal(cohere.modelsCount, 2, 'Cohere refreshModels must filter vision and keep chat/translate models');
    assert.equal(cohere.selectedModel, 'command-a-03-2025');
  } finally {
    bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
