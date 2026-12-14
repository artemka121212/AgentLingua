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
import { saveTranslatorSettings } from '../src/core/translator.mjs';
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
