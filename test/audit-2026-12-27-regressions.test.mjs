import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as T from '../src/core/translator.mjs';
import { createTranslatorBridge } from '../src/bridge.mjs';
import { parseApiUsage, TokenEconomicsEngine, inferDefaultModelRate } from '../src/core/economics.mjs';
import { prices, rateFor, canonicalModel } from '../src/core/pricing.mjs';
import {
  patchCodexTranslate,
  stripCodexTranslate,
  translateBridgeConfig,
  patchClaudeTranslate,
  stripClaudeTranslate
} from '../src/core/lib.mjs';
import { installAntigravityPlugin, configureAntigravityShortcuts } from '../src/core/antigravity.mjs';
import { RouteHealthManager, makeRouteKey } from '../src/core/route-health.mjs';
import { recommendBestModels } from '../src/core/providers.mjs';
import { NativeHistoryIndex, NativeCdpBridge } from '../src/native/native-engine.mjs';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const traRoot = path.resolve(testDir, '..');
const cliPath = path.join(traRoot, 'src', 'cli.mjs');
const serverPath = path.join(traRoot, 'src', 'server.mjs');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeChatReply(value, src = 'ru', usage = { prompt_tokens: 81, completion_tokens: 23 }) {
  return Response.json({
    choices: [{ message: { content: JSON.stringify({ parts: [value], sourceLanguage: src }) } }],
    usage
  });
}

function sseChunks(events) {
  return [events.map(ev => `data: ${JSON.stringify(ev)}\n\n`).join('')];
}

// ============================================================================
// H01, M01, M02 — Config safety, reversible backups, transactional install-all
// ============================================================================
test('H01: uninstall-opencode and uninstall-claude refuse invalid/commented JSON and leave unmanaged files byte-for-byte intact', () => {
  const tmp = makeTmpDir('tra-h01-');
  try {
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const invalidJson = '{"theme":"dark",\n// User comment\n"other": "keep"}';
    const truncatedJson = '{"theme":"dark",';
    const unmanagedValid = '{\n  "theme": "dark",\n  "other": "keep"\n}\n';

    for (const [cmd, file, flag] of [
      ['uninstall-opencode', 'opencode.json', '--opencode-home'],
      ['uninstall-claude', 'settings.json', '--claude-home']
    ]) {
      for (const [label, content, expectFailure] of [
        ['comments', invalidJson, true],
        ['truncated', truncatedJson, true],
        ['unmanaged', unmanagedValid, false]
      ]) {
        const home = path.join(tmp, `${cmd}-${label}`);
        fs.mkdirSync(home, { recursive: true });
        const target = path.join(home, file);
        fs.writeFileSync(target, content, 'utf8');
        const res = spawnSync(process.execPath, [cliPath, cmd, '--data-dir', dataDir, flag, home], {
          encoding: 'utf8',
          windowsHide: true
        });
        if (expectFailure) {
          assert.notEqual(res.status, 0, `${cmd} must fail on ${label}`);
        } else {
          assert.equal(res.status, 0, `${cmd} should cleanly no-op on ${label}: ${res.stderr}`);
        }
        assert.equal(
          fs.readFileSync(target, 'utf8'),
          content,
          `${cmd} (${label}) must keep original bytes intact`
        );
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M01: Codex omniroute_bridge & Claude localhost upstream round-trip cleanly and unify backups', () => {
  const tmp = makeTmpDir('tra-m01-');
  try {
    const baseline =
      'model_provider = "omniroute_bridge"\n' +
      'model_catalog_json = "omniroute.json"\n' +
      '[model_providers.omniroute_bridge]\n' +
      'name = "My provider"\n' +
      'base_url = "http://localhost:3210/v1"\n';
    const patched = patchCodexTranslate(baseline, translateBridgeConfig('http://127.0.0.1:24131/v1'));
    const restored = stripCodexTranslate(patched, baseline);
    assert.match(restored, /model_provider = "omniroute_bridge"/);
    assert.match(restored, /model_catalog_json = "omniroute\.json"/);
    assert.match(restored, /\[model_providers\.omniroute_bridge\]/);
    assert.match(restored, /base_url = "http:\/\/localhost:3210\/v1"/);

    // Claude pre-existing local router must be restored
    const priorClaude = { env: { ANTHROPIC_BASE_URL: 'http://localhost:3333/api', OTHER: 'ok' } };
    const patchedClaude = patchClaudeTranslate(priorClaude, 'http://127.0.0.1:24131/anthropic');
    const restoredClaude = stripClaudeTranslate(patchedClaude, priorClaude);
    assert.deepEqual(restoredClaude, priorClaude);

    // CLI install-codex writes unified pre-tra-backups/codex-config.toml + manifest
    const dataDir = path.join(tmp, 'data');
    const codexHome = path.join(tmp, 'codex');
    fs.mkdirSync(codexHome, { recursive: true });
    fs.writeFileSync(path.join(codexHome, 'config.toml'), baseline, 'utf8');
    const inst = spawnSync(
      process.execPath,
      [cliPath, 'install-codex', '--data-dir', dataDir, '--codex-home', codexHome],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.equal(inst.status, 0, inst.stderr);
    assert.ok(fs.existsSync(path.join(dataDir, 'pre-tra-backups', 'codex-config.toml')));
    assert.ok(fs.existsSync(path.join(dataDir, 'install-backups.json')));

    const uninst = spawnSync(
      process.execPath,
      [cliPath, 'uninstall-codex', '--data-dir', dataDir, '--codex-home', codexHome],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.equal(uninst.status, 0, uninst.stderr);
    const finalCodex = fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8');
    assert.match(finalCodex, /model_provider = "omniroute_bridge"/);
    assert.match(finalCodex, /\[model_providers\.omniroute_bridge\]/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M02: install-all pre-validates destinations and leaves profile untouched on Codex conflict', () => {
  const tmp = makeTmpDir('tra-m02-');
  try {
    const dataDir = path.join(tmp, 'data');
    const codexHome = path.join(tmp, 'codex');
    const geminiDir = path.join(tmp, 'gemini');
    fs.mkdirSync(codexHome, { recursive: true });
    fs.writeFileSync(path.join(codexHome, 'config.toml'), 'openai_base_url = "https://existing.invalid/v1"\n', 'utf8');

    const res = spawnSync(
      process.execPath,
      [cliPath, 'install-all', '--data-dir', dataDir, '--codex-home', codexHome, '--gemini-dir', geminiDir],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.notEqual(res.status, 0, 'install-all must fail on unmanaged openai_base_url');
    assert.equal(
      fs.existsSync(path.join(geminiDir, 'config', 'plugins', 'tra-translator', 'plugin.json')),
      false,
      'Antigravity plugin must NOT remain written after failed install-all'
    );
    assert.equal(
      fs.existsSync(path.join(geminiDir, 'GEMINI.md')),
      false,
      'GEMINI.md must NOT remain written after failed install-all'
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// M03, L01, L02 — Safe stop, hotkey-stop import, shortcut update reporting
// ============================================================================
test('M03: stop refuses to signal unverified/reused PID and gracefully shuts down authenticated daemon', async () => {
  const tmp = makeTmpDir('tra-m03-');
  try {
    // 1. Reused PID (current test process PID is node running node:test, NOT server.mjs)
    const staleDir = path.join(tmp, 'reused');
    fs.mkdirSync(staleDir, { recursive: true });
    fs.writeFileSync(path.join(staleDir, 'server.pid'), String(process.pid), 'utf8');
    const stopReused = spawnSync(process.execPath, [cliPath, 'stop', '--data-dir', staleDir], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.notEqual(stopReused.status, 0, 'stop must refuse to kill a non-TRA process');
    assert.ok(fs.existsSync(path.join(staleDir, 'server.pid')), 'server.pid must be preserved for diagnostics');

    // 2. Non-existent stale PID cleans up safely without throwing
    const deadDir = path.join(tmp, 'dead');
    fs.mkdirSync(deadDir, { recursive: true });
    fs.writeFileSync(path.join(deadDir, 'server.pid'), '87654321', 'utf8');
    const stopDead = spawnSync(process.execPath, [cliPath, 'stop', '--data-dir', deadDir], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(stopDead.status, 0, stopDead.stderr);
    assert.equal(fs.existsSync(path.join(deadDir, 'server.pid')), false);

    // 3. Authenticated graceful HTTP shutdown against a live ephemeral server.mjs daemon
    const liveDir = path.join(tmp, 'live-daemon');
    fs.mkdirSync(liveDir, { recursive: true });
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, [serverPath, '--port', '0', '--data-dir', liveDir], {
      cwd: traRoot,
      windowsHide: true,
      stdio: 'ignore'
    });
    try {
      const gwPath = path.join(liveDir, 'gateway.json');
      for (let i = 0; i < 40 && !fs.existsSync(gwPath); i++) {
        await new Promise(r => setTimeout(r, 50));
      }
      assert.ok(fs.existsSync(gwPath), 'Daemon should write gateway.json');
      const gw = JSON.parse(fs.readFileSync(gwPath, 'utf8'));
      assert.ok(gw.port > 0 && gw.instanceId && gw.adminToken);
      const stopLive = spawnSync(process.execPath, [cliPath, 'stop', '--data-dir', liveDir, '--port', String(gw.port)], {
        encoding: 'utf8',
        windowsHide: true
      });
      assert.equal(stopLive.status, 0, stopLive.stderr);
      assert.match(stopLive.stdout, /gracefully/i);
      await new Promise(r => setTimeout(r, 150));
      assert.equal(fs.existsSync(path.join(liveDir, 'server.pid')), false);
    } finally {
      try { child.kill(); } catch {}
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('L01: cli.mjs imports execFileSync for hotkey-stop without ReferenceError', () => {
  const cliSrc = fs.readFileSync(cliPath, 'utf8');
  assert.match(cliSrc, /import\s*\{[^}]*\bexecFileSync\b[^}]*\}\s*from\s*['"]node:child_process['"]/);
});

test('L02: configureAntigravityShortcuts reports would_update, updated, and already_configured cleanly on Windows', { skip: process.platform !== 'win32' }, () => {
  const tmp = makeTmpDir('tra-l02-');
  try {
    const fakeExe = path.join(tmp, 'Antigravity.exe');
    const fakeLnk = path.join(tmp, 'Antigravity.lnk');
    fs.writeFileSync(fakeExe, '', 'utf8');
    const psCreate =
      `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${fakeLnk.replace(/'/g, "''")}'); ` +
      `$s.TargetPath = '${fakeExe.replace(/'/g, "''")}'; $s.Arguments = ''; $s.Save()`;
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCreate], { windowsHide: true });

    const dry = configureAntigravityShortcuts({ dryRun: true, roots: [tmp] });
    assert.equal(dry.found, 1);
    assert.equal(dry.updated, 1);
    assert.equal(dry.shortcuts[0].status, 'would_update');
    assert.equal(dry.errors.length, 0);

    const real = configureAntigravityShortcuts({ dryRun: false, roots: [tmp] });
    assert.equal(real.found, 1);
    assert.equal(real.updated, 1);
    assert.equal(real.shortcuts[0].status, 'updated');

    const second = configureAntigravityShortcuts({ dryRun: false, roots: [tmp] });
    assert.equal(second.found, 1);
    assert.equal(second.updated, 0);
    assert.equal(second.shortcuts[0].status, 'already_configured');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// H02, H03, H04, L04 — Routing policy, credential isolation, secret redaction, timeout
// ============================================================================
test('H02 + L04: disabling cascade/autoFallback never contacts secondary provider and partial save preserves timeoutMs', async () => {
  const tmp = makeTmpDir('tra-h02-');
  try {
    const firstSave = T.saveTranslatorSettings(tmp, {
      connectionId: 'primary',
      model: 'gemini-3.1-flash-lite',
      enabled: true,
      autoLanguage: false,
      targetLanguage: 'ru',
      enableCascade: false,
      autoFallback: false,
      timeoutMs: 8000,
      customKind: 'chat_completions',
      customBaseUrl: 'https://primary.invalid/v1'
    });
    assert.equal(firstSave.autoFallback, false);
    assert.equal(firstSave.timeoutMs, 8000);

    // L04: unrelated setting update must preserve timeoutMs
    const partial = T.saveTranslatorSettings(tmp, { showIndicators: true });
    assert.equal(partial.timeoutMs, 8000);
    const resetTimeout = T.saveTranslatorSettings(tmp, { timeoutMs: null });
    assert.equal(resetTimeout.timeoutMs, 120000);

    fs.writeFileSync(
      path.join(tmp, 'state.json'),
      JSON.stringify({
        version: 1,
        selected: 'primary',
        connections: {
          primary: {
            id: 'primary',
            kind: 'chat_completions',
            baseURL: 'https://primary.invalid/v1',
            model: 'gemini-3.1-flash-lite',
            models: [{ id: 'gemini-3.1-flash-lite', eligible: true }]
          },
          secondary: {
            id: 'secondary',
            kind: 'chat_completions',
            baseURL: 'https://secondary.invalid/v1',
            model: 'backup',
            models: [{ id: 'backup', eligible: true }],
            credentialFile: path.join(tmp, 'dummy-key')
          }
        }
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(tmp, 'dummy-key'), 'synthetic', 'utf8');

    const contacted = [];
    const br = createTranslatorBridge({
      bridgeDir: tmp,
      codexHome: path.join(tmp, 'codex'),
      autoSyncPricing: false,
      fetchImpl: async url => {
        const host = new URL(url).hostname;
        contacted.push(host);
        if (host === 'primary.invalid') return new Response('unavailable', { status: 503 });
        return makeChatReply('Should not be reached');
      },
      keyCodec: { read: () => 'synthetic', protect: () => path.join(tmp, 'dummy-key') }
    });
    try {
      await br.dispatchDashboardAction('saveTranslator', {
        enableCascade: false,
        autoFallback: false,
        fallbackRoutes: []
      });
      const snap = br.getSnapshot();
      assert.deepEqual(snap.routeHealth.routes.map(r => r.connectionId), ['primary']);
      await assert.rejects(
        () => br.dispatchAction('translateText', { text: 'Проверь этот код', targetLanguage: 'en' }),
        /503|cooling/
      );
      assert.ok(contacted.every(h => h === 'primary.invalid'), `Unexpected hosts contacted: ${contacted.join(', ')}`);
      assert.equal(contacted.includes('secondary.invalid'), false);
    } finally {
      br.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H03 + H04 + M11: secrets encrypt on save, never leak in management replies or unrelated connections, and delayed refresh preserves concurrent saves', async () => {
  const tmp = makeTmpDir('tra-h03-h04-m11-');
  try {
    const marker = 'audit-fixture-secret-marker-xyz';
    T.saveTranslatorSettings(tmp, {
      connectionId: 'primary',
      model: 'gemini-3.1-flash-lite',
      enabled: true,
      customKind: 'chat_completions',
      customBaseUrl: 'https://primary.invalid/v1',
      customApiKey: marker
    });

    // H04: translator.json must NOT contain plaintext secret
    const rawSettings = fs.readFileSync(path.join(tmp, 'translator.json'), 'utf8');
    assert.equal(rawSettings.includes(marker), false, 'translator.json must encrypt customApiKey');

    let releasePrimaryRefresh;
    const primaryRefreshPaused = new Promise(r => { releasePrimaryRefresh = r; });
    let usedMarkerOnOther = false;
    const br = createTranslatorBridge({
      bridgeDir: tmp,
      codexHome: path.join(tmp, 'codex'),
      autoSyncPricing: false,
      fetchImpl: async (url, init = {}) => {
        const host = new URL(url).hostname;
        if (host === 'primary.invalid') {
          await primaryRefreshPaused;
          return Response.json({ data: [{ id: 'gemini-3.1-flash-lite' }] });
        }
        if (host === 'other.invalid') {
          if (JSON.stringify(init.headers || {}).includes(marker)) usedMarkerOnOther = true;
          return Response.json({ data: [{ id: 'other-model' }] });
        }
        return Response.json({ data: [{ id: 'fallback' }] });
      },
      keyCodec: {
        protect: (id, key) => {
          const p = path.join(tmp, `${id}.key`);
          fs.writeFileSync(p, key, 'utf8');
          return p;
        },
        read: p => fs.readFileSync(p, 'utf8')
      }
    });

    try {
      // H04: toggle, configure, status, snapshot must NEVER contain marker
      const toggleRes = await br.dispatchAction('toggle', { enabled: false });
      const confRes = await br.dispatchAction('configure', { showIndicators: true });
      const statusRes = await br.dispatchAction('status');
      const snapRes = br.getSnapshot();
      for (const [label, obj] of [
        ['toggle', toggleRes],
        ['configure', confRes],
        ['status', statusRes],
        ['snapshot', snapRes]
      ]) {
        assert.equal(JSON.stringify(obj).includes(marker), false, `${label} leaked secret marker`);
      }

      // M11: concurrent saveConnection while startup refreshModels is paused must NOT be discarded
      await br.dispatchDashboardAction('saveConnection', {
        id: 'other',
        kind: 'chat_completions',
        baseUrl: 'https://other.invalid/v1'
      });
      releasePrimaryRefresh();
      await new Promise(r => setTimeout(r, 30));
      assert.equal(
        br.getSnapshot().connections.some(c => c.id === 'other'),
        true,
        'delayed refreshModels must not overwrite newly saved provider'
      );

      // H03: refreshing keyless `other` connection must NOT send primary's legacy marker
      await br.dispatchDashboardAction('refreshModels', { id: 'other' });
      assert.equal(usedMarkerOnOther, false, 'legacy primary API key must never be sent to an unrelated connection');
    } finally {
      br.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// H05, H06, H07, M04, M05, M06, M07 — Translation & streaming integrity
// ============================================================================
test('H05: cross-thread history never rewrites opaque function outputs or developer inline code literals', async () => {
  const tmp = makeTmpDir('tra-h05-');
  try {
    const conn = { id: 'primary', kind: 'chat_completions', baseURL: 'https://primary.invalid/v1' };
    const resolveRoute = async () => ({ connection: conn, model: 'm', apiKey: '' });
    T.saveTranslatorSettings(tmp, { connectionId: 'primary', model: 'm', enabled: true, autoLanguage: false, targetLanguage: 'ru' });

    const opts = { resolveRoute, dataDir: tmp, fetchImpl: async () => makeChatReply('Yes') };
    const first = await T.translateRequestInput({ ...opts, threadId: 'A', body: { input: 'Да' } });
    assert.equal(first.input, 'Yes');

    const rawFuncOut = '{"city":"Даллас","literal":"Да"}';
    const replay = await T.translateRequestInput({
      ...opts,
      threadId: 'B',
      body: {
        input: [
          { type: 'function_call_output', call_id: 'unrelated', output: rawFuncOut },
          { type: 'message', role: 'developer', content: 'Keep the literal `Да` as written.' }
        ]
      }
    });
    assert.equal(replay.input[0].output, rawFuncOut, 'Opaque function_call_output must stay byte-for-byte intact');
    assert.equal(replay.input[1].content, 'Keep the literal `Да` as written.', 'Developer inline code literal must not be rewritten');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H06 + M13: omitted stream returns valid JSON on JSON upstream, and economics charges actual API tokens with zero cost on cache hits', async () => {
  const tmp = makeTmpDir('tra-h06-m13-');
  try {
    const conn = { id: 'primary', kind: 'chat_completions', baseURL: 'https://primary.invalid/v1' };
    const model = 'gemini-3.1-flash-lite';
    T.saveTranslatorSettings(tmp, {
      connectionId: 'primary',
      model,
      enabled: true,
      autoLanguage: false,
      targetLanguage: 'ru',
      enableCascade: false,
      autoFallback: false,
      customKind: 'chat_completions',
      customBaseUrl: conn.baseURL
    });
    fs.writeFileSync(
      path.join(tmp, 'state.json'),
      JSON.stringify({
        version: 1,
        selected: 'primary',
        connections: { primary: { ...conn, model, models: [{ id: model, eligible: true }] } }
      }),
      'utf8'
    );

    let events = [];
    const mockFetch = async (url, init) => {
      const host = new URL(url).hostname;
      const req = JSON.parse(init.body);
      events.push(host);
      if (host === 'primary.invalid') {
        const p = JSON.parse(req.messages.at(-1).content);
        return p.targetLanguage === 'en'
          ? makeChatReply('Check this code', 'ru', { prompt_tokens: 81, completion_tokens: 23 })
          : makeChatReply('Всё готово', 'en', { prompt_tokens: 81, completion_tokens: 23 });
      }
      if (host === 'agent.invalid') {
        return Response.json({
          id: 'resp_1',
          model: 'agent',
          output: [{ type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text: 'Everything is ready' }] }],
          usage: { input_tokens: 30, output_tokens: 12 }
        });
      }
      throw Error('Unexpected host ' + host);
    };

    const br = createTranslatorBridge({
      bridgeDir: tmp,
      codexHome: path.join(tmp, 'codex'),
      upstreamBaseUrl: 'https://agent.invalid',
      fetchImpl: mockFetch,
      autoSyncPricing: false
    });
    const server = http.createServer(async (req, res) => {
      try { await br.handleHttpRequest(req, res); } catch (e) { if (!res.headersSent) res.writeHead(502); res.end(e.message); }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    try {
      const send = async (id, stream) => {
        events = [];
        const body = { model: 'gpt-6.2-sol', input: [{ role: 'user', content: 'Проверь код.' }] };
        if (stream !== undefined) body.stream = stream;
        const resp = await fetch(`http://127.0.0.1:${server.address().port}/v1/responses`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-session-id': id },
          body: JSON.stringify(body)
        });
        const txt = await resp.text();
        return { resp, txt, events: [...events] };
      };

      // Turn 1: 2 real translator calls (81/23 each)
      const t1 = await send('one', false);
      assert.equal(t1.resp.status, 200);
      assert.match(t1.resp.headers.get('content-type') || '', /application\/json/);
      assert.ok(t1.txt.length > 50);
      const store1 = JSON.parse(fs.readFileSync(path.join(tmp, 'token-economics.json'), 'utf8'));
      assert.equal(store1.translatorCalls.length, 2);
      assert.equal(store1.translatorCalls[0].inputTokens, 81);
      assert.equal(store1.translatorCalls[0].outputTokens, 23);
      assert.equal(store1.translatorCalls[0].usageSource, 'api');

      // Turn 2: cached -> 0 new billable translatorCalls, cacheHits incremented
      const t2 = await send('two', false);
      assert.equal(t2.resp.status, 200);
      assert.deepEqual(t2.events, ['agent.invalid']);
      const store2 = JSON.parse(fs.readFileSync(path.join(tmp, 'token-economics.json'), 'utf8'));
      assert.equal(store2.translatorCalls.length, 2, 'Cache hits must NOT add billable translatorCalls');
      assert.ok((store2.translatorCacheHits?.length || 0) >= 2, 'Cache hits should be counted separately at $0 cost');

      // H06: stream omitted with JSON upstream returns full valid JSON (never empty 200 SSE!)
      const t3 = await send('omitted', undefined);
      assert.equal(t3.resp.status, 200);
      assert.match(t3.resp.headers.get('content-type') || '', /application\/json/);
      const parsedT3 = JSON.parse(t3.txt);
      assert.equal(parsedT3.id, 'resp_1');
    } finally {
      server.close();
      br.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H07: translator & NativeCdpBridge reject wrong-language echo even if model reports sourceLanguage=en', async () => {
  const tmp = makeTmpDir('tra-h07-');
  try {
    const conn = { id: 'primary', kind: 'chat_completions', baseURL: 'https://primary.invalid/v1' };
    const resolveRoute = async () => ({ connection: conn, model: 'm', apiKey: '' });
    T.saveTranslatorSettings(tmp, {
      connectionId: 'primary',
      model: 'm',
      enabled: true,
      antigravityOutputMode: 'cdp_native',
      enableCascade: false
    });
    const native = new NativeCdpBridge({
      dataDir: tmp,
      resolveRoute,
      fetchImpl: async () => makeChatReply('Проверь этот проект.', 'en')
    });
    try {
      await assert.rejects(
        () => native.handleBridgeAction({ action: 'translate', direction: 'input', text: 'Проверь этот проект.', conversationId: 'N' }),
        /wrong_language|target language/i
      );
      // Code-only message remains valid passthrough
      const codeOnly = await native.handleBridgeAction({
        action: 'translate',
        direction: 'input',
        text: '`npm run check`',
        conversationId: 'N'
      });
      assert.equal(codeOnly, '`npm run check`');
    } finally {
      native.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M04: interrupted SSE stream closes promptly and response.incomplete emits pending items BEFORE terminal event with incomplete status', async () => {
  const eventsOut = [];
  await T.translateResponsesSseStream(
    sseChunks([
      { type: 'response.output_item.added', output_index: 0, item: { type: 'message', role: 'assistant', id: 'm', content: [] } },
      { type: 'response.output_text.delta', item_id: 'm', delta: 'Partial answer' },
      { type: 'response.incomplete', response: { status: 'incomplete', output: [] } }
    ]),
    { writeSse: ev => eventsOut.push([ev.type, ev.item?.status ?? null]) }
  );
  const terminalIdx = eventsOut.findIndex(([type]) => type === 'response.incomplete');
  assert.ok(terminalIdx >= 0, 'response.incomplete must be emitted');
  assert.equal(terminalIdx, eventsOut.length - 1, 'No events may follow response.incomplete');
  const itemDone = eventsOut.find(([type]) => type === 'response.output_item.done');
  assert.ok(itemDone, 'Pending item should flush before terminal event');
  assert.equal(itemDone[1], 'incomplete', 'Incomplete item must not be marked completed');

  // Transport error mid-stream must close/abort downstream promptly
  const tmp = makeTmpDir('tra-m04-');
  try {
    const br = createTranslatorBridge({
      bridgeDir: tmp,
      codexHome: path.join(tmp, 'codex'),
      upstreamBaseUrl: 'https://agent.invalid',
      autoSyncPricing: false,
      fetchImpl: async () => {
        const body = new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: {"type":"response.created","response":{"id":"m"}}\n\n'));
            setTimeout(() => c.error(new Error('Simulated upstream interruption')), 20);
          }
        });
        return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
    });
    const srv = http.createServer(async (req, res) => {
      try {
        await br.handleHttpRequest(req, res);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(502);
          res.end(err.message);
        } else if (!res.writableEnded) {
          res.destroy(err);
        }
      }
    });
    srv.listen(0, '127.0.0.1');
    await once(srv, 'listening');
    try {
      const closedPromise = new Promise(resolve => {
        const req = http.request(
          { hostname: '127.0.0.1', port: srv.address().port, path: '/v1/responses', method: 'POST', headers: { 'content-type': 'application/json' } },
          res => {
            res.resume();
            res.on('end', () => resolve('end'));
            res.on('close', () => resolve('close'));
            res.on('error', () => resolve('error'));
          }
        );
        req.on('error', () => resolve('req_error'));
        req.end(JSON.stringify({ model: 'demo', input: 'Hello', stream: true }));
      });
      const outcome = await Promise.race([
        closedPromise,
        new Promise(r => setTimeout(() => r('timeout'), 600))
      ]);
      assert.notEqual(outcome, 'timeout', 'Interrupted stream must close/abort promptly instead of hanging');
    } finally {
      srv.closeAllConnections?.();
      srv.close();
      br.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M05: streaming chat completions preserves multiple choices with independent buffers and single [DONE]', async () => {
  const chunks = [];
  await T.translateChatCompletionsSseStream(
    sseChunks([
      { choices: [{ index: 0, delta: { content: 'First' } }, { index: 1, delta: { content: 'Second' } }] },
      { choices: [{ index: 1, delta: { content: ' choice' } }, { index: 0, delta: { content: ' choice' } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }, { index: 1, delta: {}, finish_reason: 'stop' }] }
    ]),
    { writeChunk: c => chunks.push(c) }
  );
  const doneCount = chunks.filter(c => c === '[DONE]').length;
  assert.equal(doneCount, 1);
  const c0Text = chunks
    .filter(c => typeof c === 'object' && c.choices?.[0]?.index === 0 && c.choices[0].delta?.content)
    .map(c => c.choices[0].delta.content)
    .join('');
  const c1Text = chunks
    .filter(c => typeof c === 'object' && c.choices?.[0]?.index === 1 && c.choices[0].delta?.content)
    .map(c => c.choices[0].delta.content)
    .join('');
  assert.equal(c0Text, 'First choice');
  assert.equal(c1Text, 'Second choice');
});

test('M06: translateAnthropicMessagesRequest translates both string and block-array system prompts without 502', async () => {
  const tmp = makeTmpDir('tra-m06-');
  try {
    const conn = { id: 'primary', kind: 'chat_completions', baseURL: 'https://primary.invalid/v1' };
    const resolveRoute = async () => ({ connection: conn, model: 'm', apiKey: '' });
    T.saveTranslatorSettings(tmp, { connectionId: 'primary', model: 'm', enabled: true, autoLanguage: false, targetLanguage: 'ru' });
    const opts = { resolveRoute, dataDir: tmp, fetchImpl: async () => makeChatReply('Please be brief.') };

    const resStr = await T.translateAnthropicMessagesRequest({
      ...opts,
      threadId: 'claude-str',
      body: { system: 'Пожалуйста, отвечайте кратко.', messages: [{ role: 'user', content: 'Hello' }] }
    });
    assert.equal(resStr.system, 'Please be brief.');

    const resArr = await T.translateAnthropicMessagesRequest({
      ...opts,
      threadId: 'claude-arr',
      body: {
        system: [{ type: 'text', text: 'Пожалуйста, отвечайте кратко.', cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: 'Hello' }]
      }
    });
    assert.equal(resArr.system[0].text, 'Please be brief.');
    assert.deepEqual(resArr.system[0].cache_control, { type: 'ephemeral' });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M07: long unbroken text never splits __CT_...__ placeholder at chunk boundary', async () => {
  const conn = { id: 'primary', kind: 'chat_completions', baseURL: 'https://primary.invalid/v1' };
  const route = { connection: conn, model: 'm', apiKey: '' };
  for (const padLen of [4790, 4795, 4799, 4800]) {
    const lit = '文'.repeat(padLen) + '`src/important.mjs`后';
    const res = await T.translateText({
      ...route,
      text: lit,
      targetLanguage: 'en',
      fetchImpl: async (_url, init) => {
        const part = JSON.parse(JSON.parse(init.body).messages.at(-1).content).parts[0];
        return makeChatReply(part.replaceAll('文', 'a').replaceAll('后', 'end'), 'zh');
      }
    });
    assert.equal(res.text.includes('`src/important.mjs`'), true, `Lost path at padLen=${padLen}`);
    assert.equal(res.text.includes('__CT_'), false, `Leaked placeholder marker at padLen=${padLen}`);
  }
});

// ============================================================================
// M08, M09, M10, M12, M14, M15, M17, M18 — Cache, native history, recs, accounting, cooldown, cancel
// ============================================================================
test('M08: clearing cache from another process invalidates memory and prevents delayed flush resurrection', async () => {
  const tmp = makeTmpDir('tra-m08-');
  try {
    const conn = { id: 'primary', kind: 'chat_completions', baseURL: 'https://primary.invalid/v1', cacheDataDir: tmp };
    let providerCalls = 0;
    const params = {
      connection: conn,
      model: 'm',
      apiKey: '',
      text: 'Проверь этот проект.',
      targetLanguage: 'en',
      fetchImpl: async () => {
        providerCalls++;
        return makeChatReply('Check this project.');
      }
    };

    await T.translateText(params);
    assert.equal(providerCalls, 1);
    const cacheFile = path.join(tmp, 'translation-cache.json');
    assert.equal(fs.existsSync(cacheFile), true);

    // Clear from a separate child CLI process
    const clearRes = spawnSync(process.execPath, [cliPath, 'clear-cache', '--data-dir', tmp], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(clearRes.status, 0, clearRes.stderr);
    assert.equal(fs.existsSync(cacheFile), false);

    // Delayed flush in original process MUST NOT resurrect cleared file
    T.flushGlobalTranslationCache(tmp);
    assert.equal(fs.existsSync(cacheFile), false, 'Delayed flush after external clear must not recreate cache');

    // Next translateText in original process must miss cache and call provider again
    const afterClear = await T.translateText(params);
    assert.equal(Boolean(afterClear.cached), false);
    assert.equal(providerCalls, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M09: NativeHistoryIndex evicts from all secondary indexes, scopes reverse lookups per thread, and rejects ambiguous duplicates', () => {
  const hist = new NativeHistoryIndex();
  for (let i = 0; i < 2000; i++) {
    hist.add({
      key: String(i),
      conversationId: 'A',
      direction: 'output',
      targetLanguage: 'ru',
      original: `original ${i}`,
      translated: `перевод ${i}`
    });
  }
  assert.equal(hist.records.length, 1500);
  assert.equal(hist.byKey.size, 1500);
  assert.equal(hist.outputByLangText.size, 1500);
  assert.equal(hist.outputByTranslated.size, 1500);
  assert.equal(hist.getOutputFallback('ru', 'original 0'), undefined);
  assert.equal(hist.findMappedOutputOriginal('A', 'перевод 0'), null);
  assert.equal(hist.findMappedOutputOriginal('B', 'перевод 1999'), null, 'Cross-thread reverse lookup must be isolated');
  assert.equal(hist.findMappedOutputOriginal('A', 'перевод 1999'), 'original 1999');

  // Ambiguous duplicate translation in same thread must return null
  hist.add({ key: 'dup1', conversationId: 'C', direction: 'output', targetLanguage: 'ru', original: 'Alpha', translated: 'Общий ответ' });
  hist.add({ key: 'dup2', conversationId: 'C', direction: 'output', targetLanguage: 'ru', original: 'Beta', translated: 'Общий ответ' });
  assert.equal(hist.findMappedOutputOriginal('C', 'Общий ответ'), null);
});

test('M10 + M12: offline winner returns null, strict live probes disallow rotation/cache, and preset primary activates consistently', async () => {
  const tmp = makeTmpDir('tra-m10-m12-');
  try {
    // Offline-only candidate must return best = null
    const offlineOnly = recommendBestModels([{ id: 'gemini-3.1-flash-lite' }], {
      liveResults: { 'gemini-3.1-flash-lite': { status: 'offline' } }
    });
    assert.equal(offlineOnly.best, null);

    const modelsTried = [];
    let allDown = false;
    let probeCalls = 0;
    const fakeGoogle = async (url, init) => {
      if (url.includes('pageSize=')) return Response.json({ models: [{ name: 'models/gemini-3.1-flash-lite' }] });
      const requested = url.split('/models/')[1].split(':')[0];
      modelsTried.push(requested);
      probeCalls++;
      if (allDown || requested === 'gemini-3.1-flash-lite') {
        return new Response('Model missing', { status: 404 });
      }
      const { targetLanguage, parts } = JSON.parse(JSON.parse(init.body).contents[0].parts[0].text);
      const en = targetLanguage === 'en';
      const ans = (en ? 'Check file ' : 'Проверь файл ') + (parts[0].match(/__CT_[0-9a-f]+_\d+__/g) || []).join(' ');
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ parts: [ans], sourceLanguage: en ? 'ru' : 'en' }) }] } }] });
    };

    const br = createTranslatorBridge({
      bridgeDir: tmp,
      codexHome: path.join(tmp, 'codex'),
      autoSyncPricing: false,
      fetchImpl: fakeGoogle,
      keyCodec: {
        protect: () => {
          const p = path.join(tmp, 'dummy.key');
          fs.writeFileSync(p, 'fixture', 'utf8');
          return p;
        },
        read: () => 'fixture'
      }
    });

    try {
      // M12: addPresetConnection(primary: true) must activate new provider in snapshot & settings
      const added = await br.dispatchDashboardAction('addPresetConnection', {
        presetId: 'google_ai_studio',
        primary: true,
        apiKey: 'fixture'
      });
      assert.equal(added.activated, true);
      assert.equal(added.activationStatus, 'active');
      assert.equal(br.getSnapshot().selectedId, added.id);

      // M10a: recommendModels must NOT silently rotate to gemini-3.5-flash-lite when gemini-3.1-flash-lite returns 404
      const rec = await br.dispatchDashboardAction('recommendModels', {
        connectionId: added.id,
        liveTest: true,
        topN: 1
      });
      assert.deepEqual(modelsTried, ['gemini-3.1-flash-lite']);
      assert.equal(rec.best, null);
      assert.equal(rec.candidates[0].status, 'offline');

      // M10b: testCodexPipeline must bypass cache and report failure when all providers are down
      allDown = true;
      probeCalls = 0;
      const pipe = await br.dispatchDashboardAction('testCodexPipeline');
      assert.equal(pipe.ok, false);
      assert.equal(pipe.liveOk, false);
      assert.equal(pipe.codexRouted, false);
      assert.equal(pipe.fullyReady, false);
    } finally {
      br.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M14 + M15: Anthropic JSON/SSE usage parity, string-vs-array input parity, and 100% pricing/economics catalog parity', async () => {
  // M14a: Anthropic JSON vs SSE usage
  const usage = { input_tokens: 100, cache_read_input_tokens: 300, cache_creation_input_tokens: 700, output_tokens: 20 };
  let streamUsage = null;
  await T.translateAnthropicMessagesSseStream(
    sseChunks([{ type: 'message_start', message: { id: 'm', usage } }, { type: 'message_stop' }]),
    { writeSse: () => {}, onTurnCompleted: x => { streamUsage = x.usage; } }
  );
  let jsonUsage = null;
  await T.translateAnthropicMessagesJsonOutput(
    { id: 'm', content: [], usage },
    { onTurnCompleted: x => { jsonUsage = x.usage; } }
  );
  assert.deepEqual(parseApiUsage(streamUsage), parseApiUsage(usage));
  assert.deepEqual(parseApiUsage(jsonUsage), parseApiUsage(usage));
  assert.equal(parseApiUsage(streamUsage).totalIn, 1100);
  assert.equal(parseApiUsage(streamUsage).inCacheWrite, 700);

  // M14b: String vs array Responses input
  const tmp = makeTmpDir('tra-m14-');
  try {
    const ec = new TokenEconomicsEngine({ dataDir: tmp, codexHome: path.join(tmp, 'codex') });
    const ctxStr = ec.prepareTurnContext({
      rawRequestBody: { input: 'Проверь код' },
      translatedRequestBody: { input: 'Check code' }
    });
    const ctxArr = ec.prepareTurnContext({
      rawRequestBody: { input: [{ type: 'message', role: 'user', content: 'Проверь код' }] },
      translatedRequestBody: { input: [{ type: 'message', role: 'user', content: 'Check code' }] }
    });
    assert.ok(ctxStr.fullEnTokens > 0);
    assert.ok(ctxStr.currentTurnUserTransTokens > 0);
    assert.equal(ctxStr.fullEnTokens, ctxArr.fullEnTokens);
    assert.equal(ctxStr.currentTurnUserTransTokens, ctxArr.currentTurnUserTransTokens);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // M15: Every catalog model + qualified variants must match between pricing.mjs and economics.mjs
  for (const p of prices) {
    const a = rateFor(p.id);
    const b = inferDefaultModelRate(p.id);
    assert.ok(a, `pricing.rateFor(${p.id}) must resolve (canonical=${canonicalModel(p.id)})`);
    assert.equal(a.input, b.priceInPerMillion, `Input rate mismatch for ${p.id}`);
    assert.equal(a.output, b.priceOutPerMillion, `Output rate mismatch for ${p.id}`);
  }
  for (const qualified of ['qwen/qwen3.8-27b', 'nvidia/nemotron-3-ultra', 'openai/gpt-oss-20b']) {
    const a = rateFor(qualified);
    const b = inferDefaultModelRate(qualified);
    assert.ok(a, `Qualified lookup failed for ${qualified}`);
    assert.equal(a.input, b.priceInPerMillion, `Qualified input mismatch for ${qualified}`);
    assert.equal(a.output, b.priceOutPerMillion, `Qualified output mismatch for ${qualified}`);
  }
});

test('M17 + M18: cooling route is not called until expiry, and cancelling one waiter does not cancel other waiters', async () => {
  // M17: cooling sole route must NOT be called immediately
  const health = new RouteHealthManager();
  const conn = { id: 'primary', kind: 'chat_completions', baseURL: 'https://primary.invalid/v1' };
  const model = 'gemini-3.1-flash-lite';
  const key = makeRouteKey('primary', model);
  health.recordFailure(key, { status: 429, message: 'translator_http_429', headers: new Headers({ 'retry-after': '90' }) });
  assert.ok(health.getCooldownRemainingMs(key) > 80_000);

  let requests = 0;
  await assert.rejects(
    () =>
      T.translateText({
        connection: conn,
        model,
        apiKey: '',
        text: 'Проверь этот проект!',
        targetLanguage: 'en',
        routeHealth: health,
        fetchImpl: async () => {
          requests++;
          return makeChatReply('Check this project!');
        }
      }),
    /cooling_down/
  );
  assert.equal(requests, 0, 'Cooling route must not be called immediately');

  // M18: cancelling first waiter must not cancel second waiter; cancelling all waiters aborts upstream
  const tmp = makeTmpDir('tra-m18-');
  try {
    let providerCalls = 0;
    let upstreamAborted = false;
    const ac1 = new AbortController();
    const params = {
      connection: { ...conn, cacheDataDir: tmp },
      model,
      apiKey: '',
      text: 'Проверь всю документацию.',
      targetLanguage: 'en',
      fetchImpl: async (_u, init) => {
        providerCalls++;
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 40);
          init.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            upstreamAborted = true;
            reject(init.signal.reason || new DOMException('Aborted', 'AbortError'));
          });
        });
        return makeChatReply('Check the documentation.');
      }
    };
    const p1 = T.translateText({ ...params, signal: ac1.signal });
    const p2 = T.translateText(params);
    ac1.abort();
    const [r1, r2] = await Promise.allSettled([p1, p2]);
    assert.equal(providerCalls, 1);
    assert.equal(r1.status, 'rejected');
    assert.equal(r1.reason?.name, 'AbortError');
    assert.equal(r2.status, 'fulfilled');
    assert.equal(r2.value.text, 'Check the documentation.');
    assert.equal(upstreamAborted, false);

    // Cancelling ALL waiters while upstream is in-flight aborts upstream and cleans up registry
    const acA = new AbortController();
    const acB = new AbortController();
    let secondFetchStartedResolve;
    const secondFetchStarted = new Promise(r => { secondFetchStartedResolve = r; });
    let secondCalls = 0;
    const params2 = {
      ...params,
      text: 'Проверь отмену всех ожидающих.',
      fetchImpl: async (_u, init) => {
        secondCalls++;
        secondFetchStartedResolve?.();
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, 60);
          init.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            upstreamAborted = true;
            reject(init.signal.reason || new DOMException('Aborted', 'AbortError'));
          });
        });
        return makeChatReply('Check cancelling all waiters.');
      }
    };
    const q1 = T.translateText({ ...params2, signal: acA.signal });
    const q2 = T.translateText({ ...params2, signal: acB.signal });
    await secondFetchStarted;
    acA.abort();
    acB.abort();
    const [s1, s2] = await Promise.allSettled([q1, q2]);
    assert.equal(s1.status, 'rejected');
    assert.equal(s2.status, 'rejected');
    assert.equal(upstreamAborted, true);
    // Subsequent fresh request succeeds cleanly (proving registry cleanup)
    const freshAfterAbort = await T.translateText(params2);
    assert.equal(freshAfterAbort.text, 'Check cancelling all waiters.');
    assert.equal(secondCalls, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// M16, L03 — Hotkey PowerShell guards & Antigravity mode documentation alignment
// ============================================================================
test('M16: TranslateHotkey.ps1 parses cleanly and enforces focus & clipboard ownership guards', { skip: process.platform !== 'win32' }, () => {
  const hotkeyScript = path.join(traRoot, 'scripts', 'TranslateHotkey.ps1');
  const rollbackScript = path.join(traRoot, 'Rollback.ps1');
  const psCheck = [
    "$ErrorActionPreference = 'Stop'",
    `foreach ($f in @('${hotkeyScript.replace(/'/g, "''")}', '${rollbackScript.replace(/'/g, "''")}')) {`,
    '  $errs = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$null, [ref]$errs)',
    '  if ($errs -and $errs.Count -gt 0) { throw "Parse error in ${f}: $($errs[0].Message)" }',
    '}',
    `. '${hotkeyScript.replace(/'/g, "''")}' -LoadFunctionsOnly`,
    '$f1 = [pscustomobject]@{ ForegroundHwnd = 100L; ProcessId = [uint32]50; ThreadId = [uint32]1; FocusHwnd = 200L; CaretHwnd = 200L }',
    '$f2 = [pscustomobject]@{ ForegroundHwnd = 999L; ProcessId = [uint32]50; ThreadId = [uint32]1; FocusHwnd = 200L; CaretHwnd = 200L }',
    '$gOk = Test-CanPasteInPlace -OriginFocus $f1 -CurrentFocus $f1 -ExpectedClipSeq 42 -CurrentClipSeq 42',
    '$gFocus = Test-CanPasteInPlace -OriginFocus $f1 -CurrentFocus $f2 -ExpectedClipSeq 42 -CurrentClipSeq 42',
    '$gClip = Test-CanPasteInPlace -OriginFocus $f1 -CurrentFocus $f1 -ExpectedClipSeq 42 -CurrentClipSeq 43',
    'ConvertTo-Json -InputObject @{ ok = $gOk; focus = $gFocus; clip = $gClip } -Compress'
  ].join('\n');

  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCheck], {
    encoding: 'utf8',
    windowsHide: true
  }).trim();
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok.Allowed, true);
  assert.equal(parsed.focus.Allowed, false);
  assert.equal(parsed.focus.Reason, 'focus_changed');
  assert.equal(parsed.clip.Allowed, false);
  assert.equal(parsed.clip.Reason, 'clipboard_changed');
});

test('L03: clean install defaults to native, explicit --mode cdp_native selects cdp_native, and docs align', () => {
  const tmp = makeTmpDir('tra-l03-');
  try {
    const geminiDir = path.join(tmp, 'gemini');
    const pluginsRoot = path.join(geminiDir, 'config', 'plugins');
    const defRes = installAntigravityPlugin({
      sourceRoot: traRoot,
      dataDir: path.join(tmp, 'data-default'),
      geminiDir,
      pluginsRoot
    });
    assert.equal(defRes.outputMode, 'native');
    assert.equal(defRes.zeroContextLeak, false);

    const cdpRes = installAntigravityPlugin({
      sourceRoot: traRoot,
      dataDir: path.join(tmp, 'data-cdp'),
      geminiDir,
      pluginsRoot,
      outputMode: 'cdp_native'
    });
    assert.equal(cdpRes.outputMode, 'cdp_native');
    assert.equal(cdpRes.zeroContextLeak, true);

    const readme = fs.readFileSync(path.join(traRoot, 'README.md'), 'utf8');
    const arch = fs.readFileSync(path.join(traRoot, 'docs', 'ARCHITECTURE.md'), 'utf8');
    const setup = fs.readFileSync(path.join(traRoot, 'AGENT_SETUP.md'), 'utf8');
    assert.doesNotMatch(readme, /Native CDP \(`cdp_native`, default\)/i);
    assert.doesNotMatch(arch, /`"cdp_native"`, default/i);
    assert.match(readme, /--mode cdp_native/);
    assert.match(arch, /--mode cdp_native/);
    assert.match(setup, /--mode cdp_native/);
    assert.doesNotMatch(setup, /Expect `14\/14` passing tests/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Static UI consistency: unique HTML IDs, resolved renderer refs, matched dashboard actions, and native-strings parity', () => {
  const html = fs.readFileSync(path.join(traRoot, 'ui', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(traRoot, 'ui', 'renderer.js'), 'utf8');
  const dispatch = fs.readFileSync(path.join(traRoot, 'src', 'dashboard.mjs'), 'utf8');
  const native = JSON.parse(fs.readFileSync(path.join(traRoot, 'ui', 'native-strings.json'), 'utf8'));

  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  const dupIds = ids.filter((x, i) => ids.indexOf(x) !== i);
  assert.deepEqual(dupIds, [], 'Duplicate HTML IDs found');

  const refs = [...new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]))];
  const missingRefs = refs.filter(x => !ids.includes(x));
  assert.deepEqual(missingRefs, [], 'Unresolved renderer DOM ID references');

  const actions = [...new Set([...js.matchAll(/(?:enqueue|request)\(\s*'([^']+)'/g)].map(m => m[1]))];
  const missingActions = actions.filter(x => !dispatch.includes(`action === '${x}'`));
  assert.deepEqual(missingActions, [], 'Unmatched dashboard actions in renderer.js');

  for (const lang of ['en', 'ru', 'zh']) {
    const missingKeys = Object.keys(native.en).filter(k => !(k in native[lang]));
    assert.deepEqual(missingKeys, [], `Missing native-strings keys for ${lang}`);
  }
});

// ============================================================================
// Extended Remediation Matrix Tests (MCP, CLI, Streams, Clock, Concurrency, Fallback Ledger)
// ============================================================================
test('H04 extended: MCP server JSON-RPC tools/call and CLI status never leak raw secret marker', async () => {
  const tmp = makeTmpDir('tra-h04-mcp-');
  const marker = 'mcp-cli-secret-marker-987654';
  try {
    T.saveTranslatorSettings(tmp, {
      connectionId: 'primary',
      model: 'gemini-3.1-flash-lite',
      enabled: true,
      customKind: 'chat_completions',
      customBaseUrl: 'https://primary.invalid/v1',
      customApiKey: marker
    });

    // 1. CLI status output must never contain marker
    const cliStatus = spawnSync(process.execPath, [cliPath, 'status', '--data-dir', tmp, '--codex-home', path.join(tmp, 'codex')], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(cliStatus.status, 0, cliStatus.stderr);
    assert.equal(cliStatus.stdout.includes(marker), false, 'CLI status leaked secret marker');

    // 2. MCP server JSON-RPC tools/call must never serialize marker
    const mcpScript = path.join(traRoot, 'src', 'mcp-server.mjs');
    const rpcInput = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'translator_status', arguments: {} } }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'translator_toggle', arguments: { enabled: false } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'translator_configure', arguments: { showIndicators: true } } })
    ].join('\n') + '\n';
    const mcpRes = spawnSync(process.execPath, [mcpScript, '--data-dir', tmp], {
      input: rpcInput,
      encoding: 'utf8',
      env: { ...process.env, TRA_GEMINI_DIR: path.join(tmp, 'gemini') },
      windowsHide: true,
      timeout: 15000
    });
    assert.equal(mcpRes.status, 0, mcpRes.stderr);
    const lines = mcpRes.stdout.trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
    assert.equal(lines.length, 4);
    assert.equal(mcpRes.stdout.includes(marker), false, 'MCP tool output leaked secret marker');
    assert.equal(JSON.parse(lines[2].result.content[0].text).enabled, false);
    assert.equal(JSON.parse(lines[3].result.content[0].text).showIndicators, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H05 + M01 extended: escaped JSON stays intact, user edits after install are preserved on strip', async () => {
  const tmp = makeTmpDir('tra-h05-m01-ext-');
  try {
    const conn = { id: 'primary', kind: 'chat_completions', baseURL: 'https://primary.invalid/v1' };
    const resolveRoute = async () => ({ connection: conn, model: 'm', apiKey: '' });
    T.saveTranslatorSettings(tmp, { connectionId: 'primary', model: 'm', enabled: true, autoLanguage: false, targetLanguage: 'ru' });
    const opts = { resolveRoute, dataDir: tmp, fetchImpl: async () => makeChatReply('Yes') };
    await T.translateRequestInput({ ...opts, threadId: 'T1', body: { input: 'Да' } });

    const escapedPayload = '{"raw":"{\\"answer\\":\\"Да\\",\\"word\\":\\"Даллас\\"}"}';
    const out = await T.translateRequestInput({
      ...opts,
      threadId: 'T2',
      body: { input: [{ type: 'function_call_output', call_id: 'call_opaque_1', output: escapedPayload }] }
    });
    assert.equal(out.input[0].output, escapedPayload);

    // M01: if user edited openai_base_url AFTER install, stripCodexTranslate preserves the user's edited URL
    const baseline =
      'model_provider = "omniroute_bridge"\n[model_providers.omniroute_bridge]\nbase_url = "http://localhost:3210/v1"\n';
    const userEditedAfterInstall =
      '# Generated by codex-translate\nopenai_base_url = "https://custom-user-edit.example/v1"\n';
    const stripped = stripCodexTranslate(userEditedAfterInstall, baseline, ['http://127.0.0.1:24131/v1']);
    assert.match(stripped, /https:\/\/custom-user-edit\.example\/v1/);
    assert.doesNotMatch(stripped, /omniroute_bridge/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('H06 + M04 extended: Responses stream matrix (omitted/true/false x JSON/SSE/empty/500) and failed/cancelled terminal events', async () => {
  // M04: failed and cancelled terminal events flush pending items BEFORE terminal event with non-completed status
  for (const termType of ['response.failed', 'response.cancelled']) {
    const seen = [];
    await T.translateResponsesSseStream(
      sseChunks([
        { type: 'response.output_item.added', output_index: 0, item: { type: 'message', role: 'assistant', id: 'm1', content: [] } },
        { type: 'response.output_text.delta', item_id: 'm1', delta: 'Partial text' },
        { type: termType, response: { status: termType.split('.')[1], output: [] } },
        { type: 'response.output_text.delta', item_id: 'm1', delta: 'Trailing ignored' }
      ]),
      { writeSse: ev => seen.push([ev.type, ev.item?.status ?? null]) }
    );
    const termIdx = seen.findIndex(([t]) => t === termType);
    assert.equal(termIdx, seen.length - 1, `Nothing may follow ${termType}`);
    const itemDone = seen.find(([t]) => t === 'response.output_item.done');
    assert.ok(itemDone);
    assert.equal(itemDone[1], 'incomplete');
  }

  // H06 full upstream matrix
  const tmp = makeTmpDir('tra-h06-matrix-');
  try {
    let mode = 'json';
    const br = createTranslatorBridge({
      bridgeDir: tmp,
      codexHome: path.join(tmp, 'codex'),
      upstreamBaseUrl: 'https://agent.invalid',
      autoSyncPricing: false,
      fetchImpl: async () => {
        if (mode === 'json') {
          return Response.json({ id: 'resp_json', output: [] });
        }
        if (mode === 'sse') {
          return new Response('event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_sse","output":[]}}\n\n', {
            status: 200,
            headers: { 'content-type': 'text/event-stream' }
          });
        }
        if (mode === 'empty') {
          return new Response('', { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({ error: { message: 'upstream boom' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' }
        });
      }
    });
    const srv = http.createServer(async (req, res) => {
      await br.handleHttpRequest(req, res);
    });
    srv.listen(0, '127.0.0.1');
    await once(srv, 'listening');
    try {
      const post = async streamVal => {
        const body = { model: 'gpt-6.2-sol', input: 'Hello' };
        if (streamVal !== undefined) body.stream = streamVal;
        const r = await fetch(`http://127.0.0.1:${srv.address().port}/v1/responses`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body)
        });
        return { status: r.status, ct: r.headers.get('content-type') || '', text: await r.text() };
      };
      for (const streamOpt of [undefined, false, true]) {
        mode = 'json';
        const rJson = await post(streamOpt);
        assert.equal(rJson.status, 200);
        assert.match(rJson.ct, /application\/json/);
        assert.equal(JSON.parse(rJson.text).id, 'resp_json');

        mode = 'sse';
        const rSse = await post(streamOpt);
        assert.equal(rSse.status, 200);
        assert.match(rSse.ct, /text\/event-stream/);
        assert.match(rSse.text, /resp_sse/);

        mode = 'empty';
        const rEmpty = await post(streamOpt);
        assert.equal(rEmpty.status, 502);

        mode = 'error';
        const rErr = await post(streamOpt);
        assert.equal(rErr.status, 500);
        assert.match(rErr.text, /upstream boom/);
      }
    } finally {
      srv.close();
      br.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M07 extended: Groq 2600-char chunk boundary never splits placeholders', async () => {
  const groqConn = { id: 'groq', kind: 'chat_completions', baseURL: 'https://api.groq.com/openai/v1' };
  for (const padLen of [2590, 2595, 2599, 2600]) {
    const lit = '文'.repeat(padLen) + '`src/groq_boundary.mjs`后';
    const res = await T.translateText({
      connection: groqConn,
      model: 'qwen/qwen3.8-27b',
      apiKey: 'k',
      text: lit,
      targetLanguage: 'en',
      fetchImpl: async (_u, init) => {
        const part = JSON.parse(JSON.parse(init.body).messages.at(-1).content).parts[0];
        return makeChatReply(part.replaceAll('文', 'a').replaceAll('后', 'end'), 'zh');
      }
    });
    assert.equal(res.text.includes('`src/groq_boundary.mjs`'), true, `Groq lost literal at padLen=${padLen}`);
    assert.equal(res.text.includes('__CT_'), false, `Groq leaked marker at padLen=${padLen}`);
  }
});

test('M11 extended: delayed refreshModels does not clobber concurrent edit or re-add deleted connection', async () => {
  const tmp = makeTmpDir('tra-m11-ext-');
  try {
    let releaseEditRefresh;
    const editPaused = new Promise(r => { releaseEditRefresh = r; });
    let releaseDelRefresh;
    const delPaused = new Promise(r => { releaseDelRefresh = r; });

    const br = createTranslatorBridge({
      bridgeDir: tmp,
      codexHome: path.join(tmp, 'codex'),
      autoSyncPricing: false,
      fetchImpl: async url => {
        const host = new URL(url).hostname;
        if (host === 'edit-old.invalid') {
          await editPaused;
          return Response.json({ data: [{ id: 'stale-model' }] });
        }
        if (host === 'delete-me.invalid') {
          await delPaused;
          return Response.json({ data: [{ id: 'ghost-model' }] });
        }
        return Response.json({ data: [{ id: 'fresh-model' }] });
      }
    });
    try {
      await br.dispatchDashboardAction('saveConnection', { id: 'c_edit', kind: 'chat_completions', baseUrl: 'https://edit-old.invalid/v1' });
      await br.dispatchDashboardAction('saveConnection', { id: 'c_del', kind: 'chat_completions', baseUrl: 'https://delete-me.invalid/v1' });

      const pEdit = br.dispatchDashboardAction('refreshModels', { id: 'c_edit' });
      const pDel = br.dispatchDashboardAction('refreshModels', { id: 'c_del' });

      // Mutate c_edit and remove c_del while both refreshes are in flight
      await br.dispatchDashboardAction('saveConnection', { id: 'c_edit', kind: 'chat_completions', baseUrl: 'https://edit-new.invalid/v1' });
      await br.dispatchDashboardAction('removeConnection', { id: 'c_del' });

      releaseEditRefresh();
      releaseDelRefresh();
      const [resEdit, resDel] = await Promise.all([pEdit, pDel]);
      assert.equal(resEdit.skipped, true);
      assert.equal(resEdit.reason, 'connection_modified');
      assert.equal(resDel.skipped, true);
      assert.equal(resDel.reason, 'connection_deleted');

      const snap = br.getSnapshot();
      assert.equal(snap.connections.find(c => c.id === 'c_edit')?.baseUrl, 'https://edit-new.invalid/v1');
      assert.equal(snap.connections.some(c => c.id === 'c_del'), false);
    } finally {
      br.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('M13 + M17 extended: fallback attempt usage reconciles serving model, and injected clock governs cooldown expiry & recovery', async () => {
  let clock = 10_000_000;
  const health = new RouteHealthManager({ nowFn: () => clock });
  const primaryConn = { id: 'primary', kind: 'chat_completions', baseURL: 'https://primary.invalid/v1' };
  const backupConn = { id: 'backup', kind: 'chat_completions', baseURL: 'https://backup.invalid/v1' };
  const recorded = [];

  // Primary returns 429 with 30s Retry-After -> fallback backup serves with exact tokens (120 in / 45 out)
  let primaryCalls = 0;
  let backupCalls = 0;
  const mockFetch = async url => {
    const host = new URL(url).hostname;
    if (host === 'primary.invalid') {
      primaryCalls++;
      if (primaryCalls === 1) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '30' } });
      }
      return makeChatReply('Primary recovered', 'ru', { prompt_tokens: 50, completion_tokens: 15 });
    }
    backupCalls++;
    return makeChatReply('Fallback served', 'ru', { prompt_tokens: 120, completion_tokens: 45 });
  };

  const r1 = await T.translateText({
    connection: primaryConn,
    model: 'gemini-3.1-flash-lite',
    apiKey: '',
    fallbackRoutes: [{ connection: backupConn, model: 'qwen/qwen3.8-27b', apiKey: '' }],
    text: 'Проверь переключение маршрута.',
    targetLanguage: 'en',
    routeHealth: health,
    nowFn: () => clock,
    fetchImpl: mockFetch,
    onUsage: ev => recorded.push(ev)
  });
  assert.equal(r1.text, 'Fallback served');
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].model, 'qwen/qwen3.8-27b');
  assert.equal(recorded[0].inputTokens, 120);
  assert.equal(recorded[0].outputTokens, 45);
  assert.equal(recorded[0].usageSource, 'api');

  // Reconcile into TokenEconomicsEngine ledger
  const tmp = makeTmpDir('tra-m13-fb-');
  try {
    const ec = new TokenEconomicsEngine({ dataDir: tmp, codexHome: path.join(tmp, 'codex') });
    const ledgerEntry = ec.recordTranslatorCall(recorded[0]);
    assert.equal(ledgerEntry.model, 'qwen/qwen3.8-27b');
    assert.equal(ledgerEntry.priceInPerMillion, 0.1);
    assert.equal(ledgerEntry.priceOutPerMillion, 0.3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Put backup in 20s cooldown too -> exhausted pool rejects with retryAfterMs = 20000 and 0 network calls
  health.recordFailure(makeRouteKey('backup', 'qwen/qwen3.8-27b'), { status: 429, headers: { 'retry-after': '20' } }, clock);
  const callsBefore = primaryCalls + backupCalls;
  await assert.rejects(
    () =>
      T.translateText({
        connection: primaryConn,
        model: 'gemini-3.1-flash-lite',
        apiKey: '',
        fallbackRoutes: [{ connection: backupConn, model: 'qwen/qwen3.8-27b', apiKey: '' }],
        text: 'Оба маршрута на паузе.',
        targetLanguage: 'en',
        routeHealth: health,
        nowFn: () => clock,
        fetchImpl: mockFetch
      }),
    err => err.code === 'translator_routes_cooling_down' && err.retryAfterMs === 20_000
  );
  assert.equal(primaryCalls + backupCalls, callsBefore);

  // Advance controlled clock past primary's 30s cooldown -> primary automatically recovers and serves
  clock += 31_000;
  const rRecovered = await T.translateText({
    connection: primaryConn,
    model: 'gemini-3.1-flash-lite',
    apiKey: '',
    text: 'Основной маршрут восстановился.',
    targetLanguage: 'en',
    routeHealth: health,
    nowFn: () => clock,
    fetchImpl: mockFetch
  });
  assert.equal(rRecovered.text, 'Primary recovered');
  assert.equal(primaryCalls, 2);
});

test('L01 extended: cli.mjs hotkey-stop runs cleanly on Windows without ReferenceError', { skip: process.platform !== 'win32' }, () => {
  const tmp = makeTmpDir('tra-l01-run-');
  try {
    const res = spawnSync(process.execPath, [cliPath, 'hotkey-stop', '--data-dir', tmp], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Stopped AgentLingua Hotkey Tray helper/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Hands-free CLI auto-fallback & cascade controls enable automatic provider failover without Dashboard clicks', async () => {
  const tmp = makeTmpDir('tra-autofb-cli-');
  try {
    // Fresh settings default to autoFallback=false, enableCascade=true
    const initial = T.readTranslatorSettings(tmp);
    assert.equal(initial.autoFallback, false);
    assert.equal(initial.enableCascade, true);

    // Enable auto-fallback via CLI
    const onRes = spawnSync(process.execPath, [cliPath, 'auto-fallback', 'on', '--data-dir', tmp], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(onRes.status, 0, onRes.stderr);
    assert.equal(T.readTranslatorSettings(tmp).autoFallback, true);

    // Toggle cascade off and back on via CLI
    const casOff = spawnSync(process.execPath, [cliPath, 'cascade', 'off', '--data-dir', tmp], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(casOff.status, 0, casOff.stderr);
    assert.equal(T.readTranslatorSettings(tmp).enableCascade, false);

    const casOn = spawnSync(process.execPath, [cliPath, 'cascade', 'on', '--data-dir', tmp], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(casOn.status, 0, casOn.stderr);
    assert.equal(T.readTranslatorSettings(tmp).enableCascade, true);

    // With autoFallback=true + enableCascade=true, failing primary automatically routes to secondary configured provider
    T.saveTranslatorSettings(tmp, {
      connectionId: 'primary',
      model: 'gemini-3.1-flash-lite',
      enabled: true,
      autoLanguage: false,
      targetLanguage: 'ru',
      enableCascade: true,
      autoFallback: true,
      fallbackRoutes: [],
      customKind: 'chat_completions',
      customBaseUrl: 'https://primary.invalid/v1'
    });
    fs.writeFileSync(
      path.join(tmp, 'state.json'),
      JSON.stringify({
        version: 1,
        selected: 'primary',
        connections: {
          primary: {
            id: 'primary',
            kind: 'chat_completions',
            baseURL: 'https://primary.invalid/v1',
            model: 'gemini-3.1-flash-lite',
            models: [{ id: 'gemini-3.1-flash-lite', eligible: true }]
          },
          secondary: {
            id: 'secondary',
            kind: 'chat_completions',
            baseURL: 'https://secondary.invalid/v1',
            model: 'qwen/qwen3.8-27b',
            models: [{ id: 'qwen/qwen3.8-27b', eligible: true }],
            credentialFile: path.join(tmp, 'sec-key')
          }
        }
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(tmp, 'sec-key'), 'synthetic', 'utf8');

    const hosts = [];
    const br = createTranslatorBridge({
      bridgeDir: tmp,
      codexHome: path.join(tmp, 'codex'),
      autoSyncPricing: false,
      fetchImpl: async url => {
        const host = new URL(url).hostname;
        hosts.push(host);
        if (host === 'primary.invalid') return new Response('rate limited', { status: 429, headers: { 'retry-after': '60' } });
        return makeChatReply('Auto-switched cleanly.');
      },
      keyCodec: { read: () => 'synthetic', protect: () => path.join(tmp, 'sec-key') }
    });
    try {
      const out = await br.dispatchAction('translateText', { text: 'Переключи провайдер автоматически.', targetLanguage: 'en' });
      assert.equal(out.text, 'Auto-switched cleanly.');
      assert.deepEqual(hosts, ['primary.invalid', 'secondary.invalid']);
    } finally {
      br.close();
    }

    // Turn auto-fallback back off cleanly
    const offRes = spawnSync(process.execPath, [cliPath, 'auto-fallback', 'off', '--data-dir', tmp], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(offRes.status, 0, offRes.stderr);
    assert.equal(T.readTranslatorSettings(tmp).autoFallback, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
