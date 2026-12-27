#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  jsonRead,
  writeJSON,
  patchCodexTranslate,
  stripCodexTranslate,
  translateBridgeConfig,
  patchGrokTranslate,
  stripGrokTranslate,
  patchGrokModelsCache,
  stripGrokModelsCache,
  patchClaudeTranslate,
  stripClaudeTranslate,
  patchKimiTranslate,
  stripKimiTranslate,
  patchOpenCodeTranslate,
  stripOpenCodeTranslate
} from './core/lib.mjs';
import {
  readTranslatorSettings,
  saveTranslatorSettings,
  clearGlobalTranslationCache,
  getGoogleAiModelStats
} from './core/translator.mjs';
import {
  installAntigravityPlugin,
  uninstallAntigravityPlugin,
  antigravityPluginStatus,
  configureAntigravityShortcuts,
  syncAntigravityOutputRule
} from './core/antigravity.mjs';
import { NativeAttachment } from './native/index.mjs';
import { authorizeAntigravityOAuth, readAntigravityAuth } from './core/antigravity-direct.mjs';
import { createTranslatorBridge, defaultBridgeDataDir, DEFAULT_BRIDGE_PORT } from './bridge.mjs';

const srcDir = path.dirname(fileURLToPath(import.meta.url));
const traRoot = path.resolve(srcDir, '..');

function parseArgs(argv) {
  const args = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      args.push(a);
    }
  }
  return { cmd: args[0] || 'help', rest: args.slice(1), flags };
}

function printHelp() {
  console.log(`TRA Translator CLI (Standalone · Direct Antigravity gemini-3.5-flash-lite · Zero OmniRoute)

Usage:
  node src/cli.mjs auth                     Authenticate Google account directly for Antigravity (opens browser)
  node src/cli.mjs start                    Start standalone HTTP proxy & dashboard on 127.0.0.1:${DEFAULT_BRIDGE_PORT}
  node src/cli.mjs panel                    Start daemon if needed and open web Dashboard UI
  node src/cli.mjs stop                     Stop standalone daemon
  node src/cli.mjs status                   Show translator status, auth, plugin & all client proxy states
  node src/cli.mjs on | off                 Enable or disable translation
  node src/cli.mjs clear-cache              Clear 30-day persistent global translation cache
  node src/cli.mjs install-all              Install across Antigravity, Codex, Grok, Claude, Kimi, OpenCode & Autostart
  node src/cli.mjs uninstall-all            Remove proxy/hooks from all clients and restore backups
  node src/cli.mjs install-antigravity      Install standalone tra-translator plugin
     [--mode cdp_native|translate|native] [--configure-shortcuts] [--with-mcp]
  node src/cli.mjs uninstall-antigravity    Remove tra-translator plugin from Antigravity
  node src/cli.mjs native-inspect           Check Antigravity Desktop CDP compatibility (read-only)
  node src/cli.mjs native-attach            Attach zero-leak CDP translator to running Antigravity windows
  node src/cli.mjs native-detach            Detach CDP translator from Antigravity windows
  node src/cli.mjs configure-shortcuts      Add --remote-debugging-port=0 to Windows Antigravity shortcuts
  node src/cli.mjs install-codex            Configure ~/.codex/config.toml -> :${DEFAULT_BRIDGE_PORT}/v1
  node src/cli.mjs uninstall-codex          Restore ~/.codex/config.toml
  node src/cli.mjs install-grok             Configure ~/.grok/config.toml -> :${DEFAULT_BRIDGE_PORT}/grok/v1
  node src/cli.mjs uninstall-grok           Restore ~/.grok/config.toml & models_cache.json
  node src/cli.mjs install-claude           Configure ~/.claude/settings.json -> :${DEFAULT_BRIDGE_PORT}/anthropic
  node src/cli.mjs uninstall-claude         Restore ~/.claude/settings.json
  node src/cli.mjs install-kimi             Configure ~/.kimi-code/config.toml -> :${DEFAULT_BRIDGE_PORT}/upstream/...
  node src/cli.mjs uninstall-kimi           Restore ~/.kimi-code/config.toml
  node src/cli.mjs install-opencode         Configure ~/.config/opencode/opencode.json -> :${DEFAULT_BRIDGE_PORT}/upstream/...
  node src/cli.mjs uninstall-opencode       Restore ~/.config/opencode/opencode.json
  node src/cli.mjs install-autostart        Create Windows Startup silent launcher
  node src/cli.mjs uninstall-autostart      Remove Windows Startup launcher
  node src/cli.mjs agy "<prompt>"           Run Antigravity CLI (agy -p) via EN-only stealth wrapper
  node src/cli.mjs test-translate "<text>"  [--to en|ru] Translate sample text via Direct Antigravity 3.5 Lite`);
}

function startupCmdPath(env = process.env) {
  const appData = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'TRA-Translator.cmd');
}

function legacyStartupVbsPath(env = process.env) {
  const appData = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'TRA-Translator.vbs');
}

function backupOnce(srcPath, bakPath) {
  if (fs.existsSync(srcPath) && !fs.existsSync(bakPath)) {
    fs.mkdirSync(path.dirname(bakPath), { recursive: true });
    fs.copyFileSync(srcPath, bakPath);
  }
}

function installCodexClient({ dataDir, codexHome, port, force = false }) {
  createTranslatorBridge({ bridgeDir: dataDir, codexHome });
  fs.mkdirSync(codexHome, { recursive: true });
  const cfgPath = path.join(codexHome, 'config.toml');
  const backupPath = path.join(dataDir, 'codex-config.pre-tra.toml.bak');
  const current = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : '';
  if (current && !fs.existsSync(backupPath)) fs.writeFileSync(backupPath, current, 'utf8');
  const gatewayUrl = `http://127.0.0.1:${port}/v1`;
  const nextToml = patchCodexTranslate(
    current,
    translateBridgeConfig(gatewayUrl),
    force,
    [gatewayUrl, 'http://127.0.0.1:3210/v1', 'http://localhost:3210/v1']
  );
  fs.writeFileSync(cfgPath, nextToml, 'utf8');
  return { cfgPath, gatewayUrl, backupPath };
}

function uninstallCodexClient({ dataDir, codexHome, port }) {
  const cfgPath = path.join(codexHome, 'config.toml');
  if (!fs.existsSync(cfgPath)) return { cfgPath, existed: false };
  const backupPath = path.join(dataDir, 'codex-config.pre-tra.toml.bak');
  const baseline = fs.existsSync(backupPath) ? fs.readFileSync(backupPath, 'utf8') : '';
  const current = fs.readFileSync(cfgPath, 'utf8');
  const restored = stripCodexTranslate(current, baseline, [`http://127.0.0.1:${port}/v1`]);
  fs.writeFileSync(cfgPath, restored, 'utf8');
  return { cfgPath, existed: true };
}

function installGrokClient({ dataDir, grokHome, port }) {
  const cfgPath = path.join(grokHome, 'config.toml');
  if (!fs.existsSync(cfgPath)) return { cfgPath, skipped: true };
  const backupPath = path.join(dataDir, 'grok-config.pre-tra.toml.bak');
  backupOnce(cfgPath, backupPath);
  const proxyUrl = `http://127.0.0.1:${port}/grok/v1`;
  const nextToml = patchGrokTranslate(fs.readFileSync(cfgPath, 'utf8'), proxyUrl);
  fs.writeFileSync(cfgPath, nextToml, 'utf8');

  const modelsCachePath = path.join(grokHome, 'models_cache.json');
  if (fs.existsSync(modelsCachePath)) {
    const cacheBak = path.join(dataDir, 'grok-models_cache.pre-tra.json.bak');
    backupOnce(modelsCachePath, cacheBak);
    const patchedCache = patchGrokModelsCache(fs.readFileSync(modelsCachePath, 'utf8'), proxyUrl);
    fs.writeFileSync(modelsCachePath, patchedCache, 'utf8');
  }
  return { cfgPath, proxyUrl, skipped: false };
}

function uninstallGrokClient({ dataDir, grokHome }) {
  const cfgPath = path.join(grokHome, 'config.toml');
  if (fs.existsSync(cfgPath)) {
    const backupPath = path.join(dataDir, 'grok-config.pre-tra.toml.bak');
    const baseline = fs.existsSync(backupPath) ? fs.readFileSync(backupPath, 'utf8') : '';
    const restored = stripGrokTranslate(fs.readFileSync(cfgPath, 'utf8'), baseline);
    fs.writeFileSync(cfgPath, restored, 'utf8');
  }
  const modelsCachePath = path.join(grokHome, 'models_cache.json');
  if (fs.existsSync(modelsCachePath)) {
    const restoredCache = stripGrokModelsCache(fs.readFileSync(modelsCachePath, 'utf8'));
    fs.writeFileSync(modelsCachePath, restoredCache, 'utf8');
  }
  return { cfgPath };
}

function installClaudeClient({ dataDir, claudeHome, port }) {
  const cfgPath = path.join(claudeHome, 'settings.json');
  if (!fs.existsSync(cfgPath)) return { cfgPath, skipped: true };
  const backupPath = path.join(dataDir, 'claude-settings.pre-tra.json.bak');
  backupOnce(cfgPath, backupPath);
  const proxyUrl = `http://127.0.0.1:${port}/anthropic`;
  const nextObj = patchClaudeTranslate(jsonRead(cfgPath, {}), proxyUrl);
  writeJSON(cfgPath, nextObj);
  return { cfgPath, proxyUrl, skipped: false };
}

function uninstallClaudeClient({ dataDir, claudeHome }) {
  const cfgPath = path.join(claudeHome, 'settings.json');
  if (!fs.existsSync(cfgPath)) return { cfgPath, existed: false };
  const backupPath = path.join(dataDir, 'claude-settings.pre-tra.json.bak');
  const baseline = fs.existsSync(backupPath) ? jsonRead(backupPath, null) : null;
  const restored = stripClaudeTranslate(jsonRead(cfgPath, {}), baseline);
  writeJSON(cfgPath, restored);
  return { cfgPath, existed: true };
}

function installKimiClient({ dataDir, kimiHome, port }) {
  const cfgPath = path.join(kimiHome, 'config.toml');
  if (!fs.existsSync(cfgPath)) return { cfgPath, skipped: true };
  const backupPath = path.join(dataDir, 'kimi-config.pre-tra.toml.bak');
  backupOnce(cfgPath, backupPath);
  const patched = patchKimiTranslate(fs.readFileSync(cfgPath, 'utf8'), port);
  fs.writeFileSync(cfgPath, patched, 'utf8');
  return { cfgPath, skipped: false };
}

function uninstallKimiClient({ kimiHome }) {
  const cfgPath = path.join(kimiHome, 'config.toml');
  if (!fs.existsSync(cfgPath)) return { cfgPath, existed: false };
  const restored = stripKimiTranslate(fs.readFileSync(cfgPath, 'utf8'));
  fs.writeFileSync(cfgPath, restored, 'utf8');
  return { cfgPath, existed: true };
}

function installOpenCodeClient({ dataDir, openCodeHome, port }) {
  const cfgPath = path.join(openCodeHome, 'opencode.json');
  if (!fs.existsSync(cfgPath)) return { cfgPath, skipped: true };
  const backupPath = path.join(dataDir, 'opencode.pre-tra.json.bak');
  backupOnce(cfgPath, backupPath);
  const nextObj = patchOpenCodeTranslate(jsonRead(cfgPath, {}), port);
  writeJSON(cfgPath, nextObj);
  return { cfgPath, skipped: false };
}

function uninstallOpenCodeClient({ openCodeHome }) {
  const cfgPath = path.join(openCodeHome, 'opencode.json');
  if (!fs.existsSync(cfgPath)) return { cfgPath, existed: false };
  const restored = stripOpenCodeTranslate(jsonRead(cfgPath, {}));
  writeJSON(cfgPath, restored);
  return { cfgPath, existed: true };
}

function installAutostart({ port, dataDir }) {
  if (process.platform !== 'win32') return { supported: false };
  const cmdPath = startupCmdPath();
  const vbsPath = legacyStartupVbsPath();
  fs.mkdirSync(path.dirname(cmdPath), { recursive: true });
  if (fs.existsSync(vbsPath)) fs.rmSync(vbsPath, { force: true });
  const cliPath = path.join(srcDir, 'cli.mjs');
  const psEsc = s => String(s).replace(/'/g, "''");
  const cmdContent =
    '@echo off\r\n' +
    `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "Start-Process -FilePath '${psEsc(process.execPath)}' -ArgumentList @('${psEsc(cliPath)}','start','--port','${port}','--data-dir','${psEsc(dataDir)}') -WindowStyle Hidden"\r\n`;
  fs.writeFileSync(cmdPath, cmdContent, 'utf8');
  return { supported: true, cmdPath };
}

function uninstallAutostart() {
  const cmdPath = startupCmdPath();
  const vbsPath = legacyStartupVbsPath();
  const existed = fs.existsSync(cmdPath) || fs.existsSync(vbsPath);
  if (fs.existsSync(cmdPath)) fs.rmSync(cmdPath, { force: true });
  if (fs.existsSync(vbsPath)) fs.rmSync(vbsPath, { force: true });
  return { cmdPath, existed };
}

async function ensureDaemonStarted({ port, dataDir }) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
    if (r.ok) {
      return { alreadyRunning: true, url: `http://127.0.0.1:${port}/` };
    }
  } catch {}

  const child = spawn(
    process.execPath,
    [path.join(srcDir, 'server.mjs'), '--port', String(port), '--data-dir', dataDir],
    { cwd: traRoot, detached: true, windowsHide: true, stdio: 'ignore' }
  );
  child.unref();
  for (let i = 0; i < 16; i++) {
    await new Promise(r => setTimeout(r, 250));
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
      if (r.ok) {
        return { alreadyRunning: false, pid: child.pid, url: `http://127.0.0.1:${port}/` };
      }
    } catch {}
  }
  throw new Error(`Timed out waiting for TRA Translator on 127.0.0.1:${port}`);
}

function openDashboardUrl(url) {
  if (process.platform === 'win32') {
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    });
    child.unref();
    return;
  }
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(opener, [url], { detached: true, stdio: 'ignore' });
  child.unref();
}

async function main() {
  const { cmd, rest, flags } = parseArgs(process.argv.slice(2));
  const dataDir = flags['data-dir'] ? path.resolve(String(flags['data-dir'])) : defaultBridgeDataDir();
  const port = Number(flags.port || process.env.TRA_PORT || DEFAULT_BRIDGE_PORT);
  const codexHome = flags['codex-home'] ? path.resolve(String(flags['codex-home'])) : path.join(os.homedir(), '.codex');
  const geminiDir = flags['gemini-dir'] ? path.resolve(String(flags['gemini-dir'])) : path.join(os.homedir(), '.gemini');
  const grokHome = flags['grok-home'] ? path.resolve(String(flags['grok-home'])) : path.join(os.homedir(), '.grok');
  const claudeHome = flags['claude-home'] ? path.resolve(String(flags['claude-home'])) : path.join(os.homedir(), '.claude');
  const kimiHome = flags['kimi-home'] ? path.resolve(String(flags['kimi-home'])) : path.join(os.homedir(), '.kimi-code');
  const openCodeHome = flags['opencode-home']
    ? path.resolve(String(flags['opencode-home']))
    : path.join(os.homedir(), '.config', 'opencode');

  fs.mkdirSync(dataDir, { recursive: true });

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp();
    return;
  }

  if (cmd === 'auth') {
    console.log('Starting Google OAuth2 PKCE flow for Antigravity Direct (no OmniRoute)...');
    const auth = await authorizeAntigravityOAuth({
      dataDir,
      openBrowser: !flags['no-browser'],
      onAuthUrl: url => console.log(`\nIf the browser does not open automatically, visit:\n${url}\n`)
    });
    saveTranslatorSettings(dataDir, {
      connectionId: 'antigravity-direct',
      model: 'gemini-3.5-flash-lite'
    });
    console.log(`Authenticated! Account: ${auth.email || 'Google Account'} · Project: ${auth.projectId}`);
    return;
  }

  if (cmd === 'start') {
    const res = await ensureDaemonStarted({ port, dataDir });
    if (res.alreadyRunning) {
      console.log(`TRA Translator daemon already running on ${res.url}`);
    } else {
      console.log(`TRA Translator started on ${res.url} (PID ${res.pid})`);
    }
    return;
  }

  if (cmd === 'panel' || cmd === 'dashboard') {
    const res = await ensureDaemonStarted({ port, dataDir });
    openDashboardUrl(res.url);
    console.log(`Dashboard URL: ${res.url}`);
    return;
  }

  if (cmd === 'stop') {
    const pidFile = path.join(dataDir, 'server.pid');
    if (!fs.existsSync(pidFile)) {
      console.log('TRA Translator daemon is not running (no server.pid).');
      return;
    }
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid);
        console.log(`Stopped TRA Translator daemon (PID ${pid}).`);
      } catch (err) {
        console.log(`Could not stop PID ${pid}: ${err.message}`);
      }
    }
    fs.rmSync(pidFile, { force: true });
    return;
  }

  if (cmd === 'on' || cmd === 'off') {
    createTranslatorBridge({ bridgeDir: dataDir, codexHome });
    const enabled = cmd === 'on';
    const next = saveTranslatorSettings(dataDir, { enabled });
    syncAntigravityOutputRule({
      pluginsRoot: path.join(geminiDir, 'config', 'plugins'),
      geminiDir,
      enabled: next.enabled,
      outputMode: next.antigravityOutputMode || 'native'
    });
    console.log(`TRA Translator is now ${next.enabled ? 'ENABLED' : 'DISABLED'} (model: ${next.model}).`);
    return;
  }

  if (cmd === 'clear-cache') {
    clearGlobalTranslationCache(dataDir);
    console.log(`Cleared global translation cache in ${dataDir}`);
    return;
  }

  if (cmd === 'install-antigravity') {
    createTranslatorBridge({ bridgeDir: dataDir, codexHome });
    const requestedMode =
      flags.mode === 'cdp_native' || flags.mode === 'translate' || flags.mode === 'native'
        ? String(flags.mode)
        : null;
    if (requestedMode) {
      saveTranslatorSettings(dataDir, { antigravityOutputMode: requestedMode });
    }
    const res = installAntigravityPlugin({
      pluginsRoot: path.join(geminiDir, 'config', 'plugins'),
      sourceRoot: traRoot,
      dataDir,
      geminiDir,
      exposeMcpTools: Boolean(flags['with-mcp']),
      outputMode: requestedMode
    });
    let shortcutsRes = null;
    if (flags['configure-shortcuts']) {
      shortcutsRes = configureAntigravityShortcuts({ dryRun: Boolean(flags['dry-run']) });
    }
    console.log(
      `Installed Antigravity plugin (stealth=${res.stealthMode}, mode=${res.outputMode}, zeroContextLeak=${res.zeroContextLeak}) at: ${res.pluginDir}`
    );
    console.log(`URI: ${res.customizationUri}`);
    if (shortcutsRes) {
      console.log(`Shortcuts matched: ${shortcutsRes.found}; updated: ${shortcutsRes.updated}`);
    }
    return;
  }

  if (cmd === 'configure-shortcuts') {
    const res = configureAntigravityShortcuts({ dryRun: Boolean(flags['dry-run']) });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'native-inspect') {
    const att = new NativeAttachment(async () => null);
    const reports = await att.inspect();
    console.log(JSON.stringify(reports, null, 2));
    return;
  }

  if (cmd === 'native-attach' || cmd === 'native-detach') {
    const daemon = await ensureDaemonStarted({ port, dataDir });
    const gw = jsonRead(path.join(dataDir, 'gateway.json'), null);
    const token = gw?.adminToken || jsonRead(path.join(dataDir, 'bridge-token.json'), null)?.adminToken || '';
    const action = cmd === 'native-attach' ? 'nativeAttach' : 'nativeDetach';
    const res = await fetch(`${daemon.url.replace(/\/+$/, '')}/api/bridge/action`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: `127.0.0.1:${port}`,
        'x-tra-bridge-token': token
      },
      body: JSON.stringify({ action, payload: {} }),
      signal: AbortSignal.timeout(30000)
    });
    const body = await res.json();
    if (!body?.ok) throw new Error(body?.error || `${action} failed`);
    console.log(JSON.stringify(body.value, null, 2));
    return;
  }

  if (cmd === 'uninstall-antigravity') {
    const res = uninstallAntigravityPlugin({
      pluginsRoot: path.join(geminiDir, 'config', 'plugins'),
      geminiDir
    });
    console.log(`Uninstalled Antigravity plugin (${res.existed ? 'removed' : 'not present'}): ${res.pluginDir}`);
    return;
  }

  if (cmd === 'install-codex') {
    const res = installCodexClient({ dataDir, codexHome, port, force: Boolean(flags.force) });
    console.log(`Configured ${res.cfgPath} -> openai_base_url = "${res.gatewayUrl}"`);
    console.log(`Backup saved to ${res.backupPath}`);
    return;
  }

  if (cmd === 'uninstall-codex') {
    const res = uninstallCodexClient({ dataDir, codexHome, port });
    console.log(res.existed ? `Removed TRA Translator proxy URL from ${res.cfgPath}` : 'No ~/.codex/config.toml found.');
    return;
  }

  if (cmd === 'install-grok') {
    const res = installGrokClient({ dataDir, grokHome, port });
    console.log(res.skipped ? `Grok config not found: ${res.cfgPath}` : `Configured ${res.cfgPath} -> ${res.proxyUrl}`);
    return;
  }

  if (cmd === 'uninstall-grok') {
    const res = uninstallGrokClient({ dataDir, grokHome });
    console.log(`Restored Grok config & models cache at ${res.cfgPath}`);
    return;
  }

  if (cmd === 'install-claude') {
    const res = installClaudeClient({ dataDir, claudeHome, port });
    console.log(res.skipped ? `Claude settings not found: ${res.cfgPath}` : `Configured ${res.cfgPath} -> ${res.proxyUrl}`);
    return;
  }

  if (cmd === 'uninstall-claude') {
    const res = uninstallClaudeClient({ dataDir, claudeHome });
    console.log(res.existed ? `Restored Claude settings at ${res.cfgPath}` : 'No ~/.claude/settings.json found.');
    return;
  }

  if (cmd === 'install-kimi') {
    const res = installKimiClient({ dataDir, kimiHome, port });
    console.log(res.skipped ? `Kimi config not found: ${res.cfgPath}` : `Configured ${res.cfgPath}`);
    return;
  }

  if (cmd === 'uninstall-kimi') {
    const res = uninstallKimiClient({ kimiHome });
    console.log(res.existed ? `Restored Kimi config at ${res.cfgPath}` : 'No ~/.kimi-code/config.toml found.');
    return;
  }

  if (cmd === 'install-opencode') {
    const res = installOpenCodeClient({ dataDir, openCodeHome, port });
    console.log(res.skipped ? `OpenCode config not found: ${res.cfgPath}` : `Configured ${res.cfgPath}`);
    return;
  }

  if (cmd === 'uninstall-opencode') {
    const res = uninstallOpenCodeClient({ openCodeHome });
    console.log(res.existed ? `Restored OpenCode config at ${res.cfgPath}` : 'No ~/.config/opencode/opencode.json found.');
    return;
  }

  if (cmd === 'install-autostart') {
    const res = installAutostart({ port, dataDir });
    console.log(res.supported ? `Installed Startup launcher: ${res.cmdPath}` : 'Windows Startup launcher only supported on win32.');
    return;
  }

  if (cmd === 'uninstall-autostart') {
    const res = uninstallAutostart();
    console.log(res.existed ? `Removed Startup launcher: ${res.cmdPath}` : 'No Startup launcher present.');
    return;
  }

  if (cmd === 'install-all') {
    createTranslatorBridge({ bridgeDir: dataDir, codexHome });
    const agyRes = installAntigravityPlugin({
      pluginsRoot: path.join(geminiDir, 'config', 'plugins'),
      sourceRoot: traRoot,
      dataDir,
      geminiDir,
      exposeMcpTools: Boolean(flags['with-mcp'])
    });
    const codexRes = installCodexClient({ dataDir, codexHome, port, force: Boolean(flags.force) });
    const grokRes = installGrokClient({ dataDir, grokHome, port });
    const claudeRes = installClaudeClient({ dataDir, claudeHome, port });
    const kimiRes = installKimiClient({ dataDir, kimiHome, port });
    const openCodeRes = installOpenCodeClient({ dataDir, openCodeHome, port });
    const autostartRes = installAutostart({ port, dataDir });
    console.log(
      JSON.stringify(
        {
          antigravity: agyRes,
          codex: codexRes,
          grok: grokRes,
          claude: claudeRes,
          kimi: kimiRes,
          openCode: openCodeRes,
          autostart: autostartRes
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'uninstall-all') {
    const agyRes = uninstallAntigravityPlugin({
      pluginsRoot: path.join(geminiDir, 'config', 'plugins'),
      geminiDir
    });
    const codexRes = uninstallCodexClient({ dataDir, codexHome, port });
    const grokRes = uninstallGrokClient({ dataDir, grokHome });
    const claudeRes = uninstallClaudeClient({ dataDir, claudeHome });
    const kimiRes = uninstallKimiClient({ kimiHome });
    const openCodeRes = uninstallOpenCodeClient({ openCodeHome });
    const autostartRes = uninstallAutostart();
    console.log(
      JSON.stringify(
        {
          antigravity: agyRes,
          codex: codexRes,
          grok: grokRes,
          claude: claudeRes,
          kimi: kimiRes,
          openCode: openCodeRes,
          autostart: autostartRes
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'agy') {
    const promptText = String(flags.prompt || flags.p || rest.join(' ')).trim();
    if (!promptText) {
      throw new Error('Usage: node src/cli.mjs agy "<prompt>" [--model <m>] [--mode <mode>] [--effort <e>]');
    }
    const agyExe =
      process.env.AGY_EXE || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe');
    const bridge = createTranslatorBridge({ bridgeDir: dataDir, codexHome });
    const settings = readTranslatorSettings(dataDir);
    const enRes = settings.enabled
      ? await bridge.dispatchAction('translateText', { text: promptText, targetLanguage: 'en' })
      : { text: promptText, sourceLanguage: 'en' };

    const agyArgs = ['-p', enRes.text];
    if (flags.model) agyArgs.push('--model', String(flags.model));
    if (flags.mode) agyArgs.push('--mode', String(flags.mode));
    if (flags.effort) agyArgs.push('--effort', String(flags.effort));
    if (flags['dangerously-skip-permissions']) agyArgs.push('--dangerously-skip-permissions');

    const runRes = spawnSync(agyExe, agyArgs, { encoding: 'utf8', cwd: flags.cwd ? path.resolve(String(flags.cwd)) : process.cwd() });
    if (runRes.stderr) process.stderr.write(runRes.stderr);
    if (runRes.status !== 0) {
      process.exitCode = runRes.status || 1;
      if (runRes.stdout) process.stdout.write(runRes.stdout);
      return;
    }
    const rawOut = String(runRes.stdout || '').trim();
    if (!rawOut) return;
    const outTargetLang = settings.autoLanguage !== false && enRes.sourceLanguage && enRes.sourceLanguage !== 'en' && enRes.sourceLanguage !== 'und'
      ? enRes.sourceLanguage
      : settings.targetLanguage || 'ru';
    const ruRes = settings.enabled && outTargetLang !== 'en'
      ? await bridge.dispatchAction('translateText', { text: rawOut, targetLanguage: outTargetLang })
      : { text: rawOut };
    process.stdout.write(ruRes.text + '\n');
    return;
  }

  if (cmd === 'test-translate') {
    const text = rest.join(' ').trim() || 'Привет! Проверь статус проекта без лишних запросов.';
    const targetLanguage = String(flags.to || 'en');
    const bridge = createTranslatorBridge({ bridgeDir: dataDir, codexHome });
    const out = await bridge.dispatchAction('translateText', { text, targetLanguage });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'status') {
    createTranslatorBridge({ bridgeDir: dataDir, codexHome });
    const settings = readTranslatorSettings(dataDir);
    const auth = readAntigravityAuth(dataDir);
    const agyStatus = antigravityPluginStatus({ pluginsRoot: path.join(geminiDir, 'config', 'plugins') });
    const codexCfg = fs.existsSync(path.join(codexHome, 'config.toml'))
      ? fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8')
      : '';
    const codexProxyLine =
      /^\s*openai_base_url\s*=\s*["']([^"']+)["']/m.exec(codexCfg)?.[1] || 'direct (api.openai.com / chatgpt.com)';
    const grokCfg = fs.existsSync(path.join(grokHome, 'config.toml'))
      ? fs.readFileSync(path.join(grokHome, 'config.toml'), 'utf8')
      : '';
    const grokProxyLine =
      /^\s*cli_chat_proxy_base_url\s*=\s*["']([^"']+)["']/m.exec(grokCfg)?.[1] || 'direct (cli-chat-proxy.grok.com)';
    const claudeCfg = jsonRead(path.join(claudeHome, 'settings.json'), {});
    const claudeProxyLine = claudeCfg?.env?.ANTHROPIC_BASE_URL || 'direct (api.anthropic.com)';
    const kimiCfg = fs.existsSync(path.join(kimiHome, 'config.toml'))
      ? fs.readFileSync(path.join(kimiHome, 'config.toml'), 'utf8')
      : '';
    const kimiBaseUrl = /^\s*base_url\s*=\s*["']([^"']+)["']/m.exec(kimiCfg)?.[1] || 'not configured';
    const openCodeCfg = jsonRead(path.join(openCodeHome, 'opencode.json'), {});
    const openCodeProxiedProviders = Object.entries(openCodeCfg?.provider || {})
      .filter(([, p]) => /127\.0\.0\.1:\d+\/upstream\//.test(String(p?.options?.baseURL || '')))
      .map(([k]) => k);
    const autostartPath = startupCmdPath();

    let daemonOnline = false;
    let liveHealth = null;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
      daemonOnline = r.ok;
      if (r.ok) liveHealth = await r.json();
    } catch {}

    console.log(
      JSON.stringify(
        {
          dataDir,
          daemon: { port, online: daemonOnline, dashboardUrl: `http://127.0.0.1:${port}/` },
          translator: {
            enabled: settings.enabled,
            antigravityOutputMode: settings.antigravityOutputMode,
            antigravityAutoAttach: settings.antigravityAutoAttach,
            mode: settings.connectionId || 'antigravity-direct',
            model: settings.model || 'gemini-3.5-flash-lite',
            targetLanguage: settings.targetLanguage,
            showIndicators: settings.showIndicators,
            enableCascade: settings.enableCascade !== false,
            hasCustomApiKey: Boolean(settings.customApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
            hasCustomApiKey2: Boolean(settings.customApiKey2 || settings.providerKeys?.['google-ai-2']),
            googleAiModelStats: getGoogleAiModelStats()
          },
          antigravityNativeCdp: liveHealth?.nativeCdp || null,
          antigravityDirectAuth: {
            authenticated: Boolean(auth?.refreshToken || auth?.accessToken),
            email: auth?.email || null,
            projectId: auth?.projectId || null
          },
          antigravityPlugin: agyStatus,
          codex: { openaiBaseUrl: codexProxyLine },
          grok: { cliChatProxyBaseUrl: grokProxyLine },
          claudeCode: { anthropicBaseUrl: claudeProxyLine },
          kimiCode: { baseUrl: kimiBaseUrl },
          openCode: { proxiedProviders: openCodeProxiedProviders },
          autostart: { installed: fs.existsSync(autostartPath), path: autostartPath }
        },
        null,
        2
      )
    );
    return;
  }

  printHelp();
  process.exitCode = 1;
}

await main();
