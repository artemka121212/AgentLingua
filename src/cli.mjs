#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  jsonRead,
  readJsonConfigStrict,
  writeJSON,
  atomicWrite,
  acquireDaemonStartupLock,
  hasManagedClaudeTranslate,
  hasManagedOpenCodeTranslate,
  recordInstallBackup,
  readBaselineForClient,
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
  hasStoredCustomApiKey,
  hasStoredBackupApiKey,
  clearGlobalTranslationCache,
  getGlobalTranslationCacheStats,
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
import { createUpdateController, performSelfUpdate } from './core/updater.mjs';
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
  node src/cli.mjs auto-fallback on | off   Enable or disable hands-free failover to all configured providers
  node src/cli.mjs cascade on | off         Enable or disable Tier-2/Tier-3 safety cascade (Google AI / Codex)
  node src/cli.mjs paid-models on | off     Allow or block paid models on OpenRouter/OrcaRouter/Numes (default: off)
  node src/cli.mjs reset-cooldowns          Clear route cooldowns on the running daemon immediately
  node src/cli.mjs clear-cache              Clear 30-day persistent global translation cache
  node src/cli.mjs check-update             Check GitHub for updates [--notify] [--preview] [--force]
  node src/cli.mjs update                   Pull latest safe fast-forward update from GitHub & restart daemon
  node src/cli.mjs updates on | off         Enable or disable automatic GitHub update popups
  node src/cli.mjs hotkey-start             Start Windows global hotkey tray (Ctrl+Alt+E / Ctrl+Alt+R)
  node src/cli.mjs hotkey-stop              Stop Windows global hotkey tray helper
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
  fs.mkdirSync(codexHome, { recursive: true });
  const cfgPath = path.join(codexHome, 'config.toml');
  const legacyBackupPath = path.join(dataDir, 'codex-config.pre-tra.toml.bak');
  const current = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, 'utf8') : '';
  const gatewayUrl = `http://127.0.0.1:${port}/v1`;
  const nextToml = patchCodexTranslate(
    current,
    translateBridgeConfig(gatewayUrl),
    force,
    [gatewayUrl, 'http://127.0.0.1:3210/v1', 'http://localhost:3210/v1']
  );
  createTranslatorBridge({ bridgeDir: dataDir, codexHome, autoSyncPricing: false, enableNativeAutoWatch: false }).close();
  const bak = recordInstallBackup(dataDir, 'codex', {
    targetPath: cfgPath,
    snapshotName: 'codex-config.toml',
    rawContent: current,
    installed: { openai_base_url: gatewayUrl },
    legacyMirrorPath: current ? legacyBackupPath : null
  });
  atomicWrite(cfgPath, nextToml);
  return { cfgPath, gatewayUrl, backupPath: bak.snapshotPath };
}

function uninstallCodexClient({ dataDir, codexHome, port }) {
  const cfgPath = path.join(codexHome, 'config.toml');
  if (!fs.existsSync(cfgPath)) return { cfgPath, existed: false };
  const baseInfo = readBaselineForClient(dataDir, 'codex', {
    snapshotName: 'codex-config.toml',
    legacyPaths: [
      path.join(dataDir, 'codex-config.pre-tra.toml.bak'),
      path.join(dataDir, 'codex-baseline.toml')
    ]
  });
  const baseline = baseInfo.raw || '';
  const current = fs.readFileSync(cfgPath, 'utf8');
  const knownUrls = [`http://127.0.0.1:${port}/v1`];
  if (baseInfo.entry?.installed?.openai_base_url) knownUrls.push(baseInfo.entry.installed.openai_base_url);
  const restored = stripCodexTranslate(current, baseline, knownUrls);
  if (restored === current) return { cfgPath, existed: true, changed: false };
  atomicWrite(cfgPath, restored);
  return { cfgPath, existed: true, changed: true };
}

function installGrokClient({ dataDir, grokHome, port }) {
  const cfgPath = path.join(grokHome, 'config.toml');
  if (!fs.existsSync(cfgPath)) return { cfgPath, skipped: true };
  const rawCfg = fs.readFileSync(cfgPath, 'utf8');
  const legacyBackupPath = path.join(dataDir, 'grok-config.pre-tra.toml.bak');
  const proxyUrl = `http://127.0.0.1:${port}/grok/v1`;
  const nextToml = patchGrokTranslate(rawCfg, proxyUrl);
  recordInstallBackup(dataDir, 'grok', {
    targetPath: cfgPath,
    snapshotName: 'grok-config.toml',
    rawContent: rawCfg,
    installed: { cli_chat_proxy_base_url: proxyUrl },
    legacyMirrorPath: legacyBackupPath
  });
  atomicWrite(cfgPath, nextToml);

  const modelsCachePath = path.join(grokHome, 'models_cache.json');
  if (fs.existsSync(modelsCachePath)) {
    const rawCache = fs.readFileSync(modelsCachePath, 'utf8');
    const cacheBak = path.join(dataDir, 'grok-models_cache.pre-tra.json.bak');
    recordInstallBackup(dataDir, 'grok-models-cache', {
      targetPath: modelsCachePath,
      snapshotName: 'grok-models_cache.json',
      rawContent: rawCache,
      installed: { proxyUrl },
      legacyMirrorPath: cacheBak
    });
    const patchedCache = patchGrokModelsCache(rawCache, proxyUrl);
    atomicWrite(modelsCachePath, patchedCache);
  }
  return { cfgPath, proxyUrl, skipped: false };
}

function uninstallGrokClient({ dataDir, grokHome }) {
  const cfgPath = path.join(grokHome, 'config.toml');
  if (fs.existsSync(cfgPath)) {
    const baseInfo = readBaselineForClient(dataDir, 'grok', {
      snapshotName: 'grok-config.toml',
      legacyPaths: [path.join(dataDir, 'grok-config.pre-tra.toml.bak')]
    });
    const baseline = baseInfo.raw || '';
    const current = fs.readFileSync(cfgPath, 'utf8');
    const restored = stripGrokTranslate(current, baseline);
    if (restored !== current) atomicWrite(cfgPath, restored);
  }
  const modelsCachePath = path.join(grokHome, 'models_cache.json');
  if (fs.existsSync(modelsCachePath)) {
    const currentCache = fs.readFileSync(modelsCachePath, 'utf8');
    const restoredCache = stripGrokModelsCache(currentCache);
    if (restoredCache !== currentCache) atomicWrite(modelsCachePath, restoredCache);
  }
  return { cfgPath };
}

function installClaudeClient({ dataDir, claudeHome, port }) {
  const cfgPath = path.join(claudeHome, 'settings.json');
  const parsed = readJsonConfigStrict(cfgPath);
  if (!parsed.exists) return { cfgPath, skipped: true };
  const proxyUrl = `http://127.0.0.1:${port}/anthropic`;
  const nextObj = patchClaudeTranslate(parsed.data, proxyUrl);
  recordInstallBackup(dataDir, 'claude', {
    targetPath: cfgPath,
    snapshotName: 'claude-settings.json',
    rawContent: parsed.raw,
    before: { ANTHROPIC_BASE_URL: parsed.data?.env?.ANTHROPIC_BASE_URL ?? null },
    installed: { ANTHROPIC_BASE_URL: proxyUrl },
    legacyMirrorPath: path.join(dataDir, 'claude-settings.pre-tra.json.bak')
  });
  writeJSON(cfgPath, nextObj);
  return { cfgPath, proxyUrl, skipped: false };
}

function uninstallClaudeClient({ dataDir, claudeHome }) {
  const cfgPath = path.join(claudeHome, 'settings.json');
  const parsed = readJsonConfigStrict(cfgPath);
  if (!parsed.exists) return { cfgPath, existed: false, changed: false };
  const baseInfo = readBaselineForClient(dataDir, 'claude', {
    snapshotName: 'claude-settings.json',
    legacyPaths: [path.join(dataDir, 'claude-settings.pre-tra.json.bak')]
  });
  const installedUrl = baseInfo.entry?.installed?.ANTHROPIC_BASE_URL || null;
  if (!hasManagedClaudeTranslate(parsed.data, installedUrl)) {
    return { cfgPath, existed: true, changed: false };
  }
  let baseline = null;
  if (baseInfo.path) {
    baseline = readJsonConfigStrict(baseInfo.path).data;
  }
  backupOnce(cfgPath, path.join(dataDir, 'claude-settings.pre-uninstall.json.bak'));
  const restored = stripClaudeTranslate(parsed.data, baseline, installedUrl);
  writeJSON(cfgPath, restored);
  return { cfgPath, existed: true, changed: true };
}

function installKimiClient({ dataDir, kimiHome, port }) {
  const cfgPath = path.join(kimiHome, 'config.toml');
  if (!fs.existsSync(cfgPath)) return { cfgPath, skipped: true };
  const raw = fs.readFileSync(cfgPath, 'utf8');
  const patched = patchKimiTranslate(raw, port);
  recordInstallBackup(dataDir, 'kimi', {
    targetPath: cfgPath,
    snapshotName: 'kimi-config.toml',
    rawContent: raw,
    installed: { port },
    legacyMirrorPath: path.join(dataDir, 'kimi-config.pre-tra.toml.bak')
  });
  atomicWrite(cfgPath, patched);
  return { cfgPath, skipped: false };
}

function uninstallKimiClient({ kimiHome }) {
  const cfgPath = path.join(kimiHome, 'config.toml');
  if (!fs.existsSync(cfgPath)) return { cfgPath, existed: false, changed: false };
  const raw = fs.readFileSync(cfgPath, 'utf8');
  const restored = stripKimiTranslate(raw);
  if (restored === raw) return { cfgPath, existed: true, changed: false };
  atomicWrite(cfgPath, restored);
  return { cfgPath, existed: true, changed: true };
}

function installOpenCodeClient({ dataDir, openCodeHome, port }) {
  const cfgPath = path.join(openCodeHome, 'opencode.json');
  const parsed = readJsonConfigStrict(cfgPath);
  if (!parsed.exists) return { cfgPath, skipped: true };
  const nextObj = patchOpenCodeTranslate(parsed.data, port);
  recordInstallBackup(dataDir, 'opencode', {
    targetPath: cfgPath,
    snapshotName: 'opencode.json',
    rawContent: parsed.raw,
    installed: { port },
    legacyMirrorPath: path.join(dataDir, 'opencode.pre-tra.json.bak')
  });
  writeJSON(cfgPath, nextObj);
  return { cfgPath, skipped: false };
}

function uninstallOpenCodeClient({ dataDir, openCodeHome }) {
  const cfgPath = path.join(openCodeHome, 'opencode.json');
  const parsed = readJsonConfigStrict(cfgPath);
  if (!parsed.exists) return { cfgPath, existed: false, changed: false };
  if (!hasManagedOpenCodeTranslate(parsed.data)) {
    return { cfgPath, existed: true, changed: false };
  }
  if (dataDir) {
    backupOnce(cfgPath, path.join(dataDir, 'opencode.pre-uninstall.json.bak'));
  }
  const restored = stripOpenCodeTranslate(parsed.data);
  writeJSON(cfgPath, restored);
  return { cfgPath, existed: true, changed: true };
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
  const probe = async (timeoutMs = 2500) => {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health?lite=1`, { signal: AbortSignal.timeout(timeoutMs) });
      return r.ok;
    } catch {
      return false;
    }
  };
  if (await probe(2500)) {
    return { alreadyRunning: true, url: `http://127.0.0.1:${port}/` };
  }

  const releaseLock = acquireDaemonStartupLock(dataDir, 15_000);
  let childPid = null;
  try {
    if (releaseLock) {
      if (await probe(1500)) {
        return { alreadyRunning: true, url: `http://127.0.0.1:${port}/` };
      }
      const child = spawn(
        process.execPath,
        [path.join(srcDir, 'server.mjs'), '--port', String(port), '--data-dir', dataDir],
        { cwd: traRoot, detached: true, windowsHide: true, stdio: 'ignore' }
      );
      childPid = child.pid;
      child.unref();
    }
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 250));
      if (await probe(1000)) {
        return { alreadyRunning: !releaseLock, pid: childPid, url: `http://127.0.0.1:${port}/` };
      }
    }
  } finally {
    releaseLock?.();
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

function inspectProcessIdentity(pid) {
  try {
    if (process.platform === 'win32') {
      const ps = [
        "$ErrorActionPreference = 'Stop'",
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"`,
        'if (-not $p) { Write-Output "NOT_FOUND"; exit 0 }',
        'ConvertTo-Json -InputObject @{ pid = [int]$p.ProcessId; name = [string]$p.Name; commandLine = [string]$p.CommandLine; creationDate = if ($p.CreationDate) { $p.CreationDate.ToUniversalTime().ToString("o") } else { $null } } -Compress'
      ].join('; ');
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000
      });
      if (r.error || r.status !== 0) {
        return { state: 'error', error: r.error?.message || (r.stderr || r.stdout || 'inspect failed').trim() };
      }
      const txt = String(r.stdout || '').trim();
      if (!txt || txt === 'NOT_FOUND') return { state: 'not_found' };
      return { state: 'found', info: JSON.parse(txt) };
    }
    const r = spawnSync('ps', ['-p', String(pid), '-o', 'comm=,args='], {
      encoding: 'utf8',
      timeout: 5000
    });
    if (r.error) return { state: 'error', error: r.error.message };
    const txt = String(r.stdout || '').trim();
    if (r.status !== 0 || !txt) return { state: 'not_found' };
    const [name, ...rest] = txt.split(/\s+/);
    return { state: 'found', info: { pid, name, commandLine: rest.join(' ') || txt, creationDate: null } };
  } catch (err) {
    return { state: 'error', error: err.message };
  }
}

function isVerifiedTraDaemonProcess(info, { gatewayInfo, dataDir }) {
  if (!info) return false;
  const name = String(info.name || '').toLowerCase();
  const cmd = String(info.commandLine || '');
  if (!/^node(?:\.exe)?$/i.test(name) && !/\bnode(?:\.exe)?\b/i.test(cmd)) return false;
  if (!/(?:^|[\s"'\\/])server\.mjs(?:$|[\s"'])/i.test(cmd)) return false;
  if (gatewayInfo?.scriptPath) {
    const normCmd = cmd.replace(/\\/g, '/').toLowerCase();
    const normScript = String(gatewayInfo.scriptPath).replace(/\\/g, '/').toLowerCase();
    if (!normCmd.includes(normScript) && !normCmd.includes('server.mjs')) return false;
  }
  if (dataDir && /--data-dir/i.test(cmd)) {
    const normCmd = cmd.replace(/\\/g, '/').toLowerCase();
    const normDataDir = path.resolve(dataDir).replace(/\\/g, '/').toLowerCase();
    if (!normCmd.includes(normDataDir)) return false;
  }
  if (gatewayInfo?.startedAt && info.creationDate) {
    const startedMs = Date.parse(gatewayInfo.startedAt);
    const createdMs = Date.parse(info.creationDate);
    if (Number.isFinite(startedMs) && Number.isFinite(createdMs) && Math.abs(startedMs - createdMs) > 120000) {
      return false;
    }
  }
  return true;
}

async function stopDaemonSafely({ dataDir, port }) {
  const pidFile = path.join(dataDir, 'server.pid');
  const infoFile = path.join(dataDir, 'gateway.json');
  const gatewayInfo = jsonRead(infoFile, null);
  const hasPidFile = fs.existsSync(pidFile);
  if (!hasPidFile && !gatewayInfo) {
    return { stopped: false, reason: 'not_running', message: 'TRA Translator daemon is not running (no server.pid).' };
  }

  // 1. Prefer authenticated graceful shutdown over HTTP
  const gwPort = Number(gatewayInfo?.port || port);
  if (gatewayInfo?.adminToken && Number.isInteger(gwPort) && gwPort > 0) {
    try {
      const headers = {
        'content-type': 'application/json',
        host: `127.0.0.1:${gwPort}`,
        'x-tra-bridge-token': String(gatewayInfo.adminToken)
      };
      if (gatewayInfo.instanceId) headers['x-tra-instance-id'] = String(gatewayInfo.instanceId);
      const r = await fetch(`http://127.0.0.1:${gwPort}/api/shutdown`, {
        method: 'POST',
        headers,
        signal: AbortSignal.timeout(2500)
      });
      if (r.ok) {
        const body = await r.json().catch(() => null);
        if (body?.ok) {
          if (hasPidFile) {
            try { fs.rmSync(pidFile, { force: true }); } catch {}
          }
          return { stopped: true, method: 'graceful_http', pid: body.pid ?? gatewayInfo.pid ?? null, message: `Stopped TRA Translator daemon gracefully (PID ${body.pid ?? gatewayInfo.pid ?? 'unknown'}).` };
        }
      }
    } catch {}
  }

  // 2. Fallback termination ONLY after verifying PID ownership & identity
  const pidRaw = hasPidFile ? fs.readFileSync(pidFile, 'utf8').trim() : String(gatewayInfo?.pid || '');
  const pid = Number(pidRaw);
  if (!Number.isInteger(pid) || pid <= 0) {
    return { stopped: false, reason: 'invalid_pid', uncertain: true, message: `Invalid server.pid content; kept ${pidFile} for inspection.` };
  }
  if (gatewayInfo?.pid && Number(gatewayInfo.pid) !== pid) {
    return { stopped: false, reason: 'pid_mismatch', uncertain: true, message: `server.pid (${pid}) does not match gateway.json (${gatewayInfo.pid}); refusing to signal and preserving diagnostic files.` };
  }

  const probe = inspectProcessIdentity(pid);
  if (probe.state === 'not_found') {
    if (hasPidFile) fs.rmSync(pidFile, { force: true });
    return { stopped: false, reason: 'stale_pid', message: `Removed stale server.pid (PID ${pid} is no longer running).` };
  }
  if (probe.state !== 'found') {
    return { stopped: false, reason: 'unverifiable', uncertain: true, message: `Refused to terminate PID ${pid}: unable to verify process identity (${probe.error}). Preserved server.pid.` };
  }
  if (!isVerifiedTraDaemonProcess(probe.info, { gatewayInfo, dataDir })) {
    return { stopped: false, reason: 'reused_pid', uncertain: true, message: `Refused to terminate PID ${pid}: running process (${probe.info?.name || 'unknown'}) does not match TRA Translator daemon. Preserved server.pid.` };
  }

  try {
    process.kill(pid);
    if (hasPidFile) fs.rmSync(pidFile, { force: true });
    return { stopped: true, method: 'verified_signal', pid, message: `Stopped verified TRA Translator daemon (PID ${pid}).` };
  } catch (err) {
    return { stopped: false, reason: 'kill_failed', uncertain: true, message: `Could not stop verified PID ${pid}: ${err.message}. Preserved server.pid.` };
  }
}

function captureSnapshotState(filePath) {
  if (!fs.existsSync(filePath)) return { path: filePath, existed: false, isDir: false, content: null };
  const stat = fs.statSync(filePath);
  if (stat.isDirectory()) return { path: filePath, existed: true, isDir: true, content: null };
  return { path: filePath, existed: true, isDir: false, content: fs.readFileSync(filePath) };
}

function restoreSnapshotState(snap) {
  if (!snap) return;
  if (!snap.existed) {
    if (fs.existsSync(snap.path)) fs.rmSync(snap.path, { recursive: true, force: true });
    return;
  }
  if (!snap.isDir && snap.content !== null) {
    fs.mkdirSync(path.dirname(snap.path), { recursive: true });
    atomicWrite(snap.path, snap.content);
  }
}

  if (cmd === 'stop') {
    const res = await stopDaemonSafely({ dataDir, port });
    console.log(res.message);
    if (res.uncertain) process.exitCode = 1;
    return;
  }

  async function pushDaemonAction(action, payload = {}, timeoutMs = 2000) {
    const gw = jsonRead(path.join(dataDir, 'gateway.json'), null);
    const livePort = Number(gw?.port || port);
    const token = gw?.adminToken || jsonRead(path.join(dataDir, 'bridge-token.json'), null)?.adminToken || '';
    if (!token || !livePort) return { notified: false };
    try {
      const res = await fetch(`http://127.0.0.1:${livePort}/api/bridge/action`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          host: `127.0.0.1:${livePort}`,
          'x-tra-bridge-token': String(token)
        },
        body: JSON.stringify({ action, payload }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!res.ok) return { notified: false };
      const body = await res.json();
      return { notified: Boolean(body?.ok), value: body?.value };
    } catch {
      return { notified: false };
    }
  }

  if (cmd === 'on' || cmd === 'off') {
    createTranslatorBridge({ bridgeDir: dataDir, codexHome, autoSyncPricing: false, enableNativeAutoWatch: false }).close();
    const enabled = cmd === 'on';
    const next = saveTranslatorSettings(dataDir, { enabled });
    if (flags['gemini-dir'] || process.env.TRA_GEMINI_DIR || path.resolve(dataDir) === path.resolve(defaultBridgeDataDir())) {
      syncAntigravityOutputRule({
        pluginsRoot: path.join(geminiDir, 'config', 'plugins'),
        geminiDir,
        enabled: next.enabled,
        outputMode: next.antigravityOutputMode || 'native'
      });
    }
    await pushDaemonAction('toggle', { enabled });
    console.log(`TRA Translator is now ${next.enabled ? 'ENABLED' : 'DISABLED'} (model: ${next.model}).`);
    return;
  }

  if (cmd === 'auto-fallback' || cmd === 'cascade') {
    const modeArg = String(rest[0] || '').trim().toLowerCase();
    if (modeArg !== 'on' && modeArg !== 'off') {
      throw new Error(`Usage: node src/cli.mjs ${cmd} on | off`);
    }
    const enabled = modeArg === 'on';
    const patch = cmd === 'auto-fallback' ? { autoFallback: enabled } : { enableCascade: enabled };
    const next = saveTranslatorSettings(dataDir, patch);
    const pushed = await pushDaemonAction('configure', patch);
    const label = cmd === 'auto-fallback' ? 'Auto-Fallback (all configured providers)' : 'Safety Cascade (Tier-2/Tier-3)';
    console.log(
      `${label} is now ${enabled ? 'ENABLED' : 'DISABLED'} (enableCascade=${next.enableCascade !== false}, autoFallback=${next.autoFallback === true}${pushed.notified ? ', live daemon updated' : ''}).`
    );
    return;
  }

  if (cmd === 'reset-cooldowns') {
    const pushed = await pushDaemonAction('resetRouteHealth', {});
    if (pushed.notified) {
      console.log(JSON.stringify({ reset: true, routeHealth: pushed.value }, null, 2));
    } else {
      console.log('Daemon is not running; cooldowns are in-memory and start clean on next launch.');
    }
    return;
  }

  if (cmd === 'update') {
    const res = performSelfUpdate({ traRoot, dataDir });
    let pluginSynced = false;
    let daemonRestarted = false;

    if (res.ok && res.changed) {
      try {
        const pluginsRoot = path.join(geminiDir, 'config', 'plugins');
        const st = antigravityPluginStatus({ pluginsRoot });
        if (st?.installed) {
          const settings = readTranslatorSettings(dataDir);
          installAntigravityPlugin({
            pluginsRoot,
            sourceRoot: traRoot,
            dataDir,
            geminiDir,
            outputMode: settings.antigravityOutputMode || 'native'
          });
          pluginSynced = true;
        }
      } catch {}

      if (!flags['no-restart']) {
        let wasRunning = false;
        try {
          const probe = await fetch(`http://127.0.0.1:${port}/health?lite=1`, { signal: AbortSignal.timeout(1000) });
          wasRunning = probe.ok;
        } catch {}
        if (wasRunning) {
          await stopDaemonSafely({ dataDir, port });
          const deadline = Date.now() + 2500;
          while (Date.now() < deadline) {
            try {
              const p = await fetch(`http://127.0.0.1:${port}/health?lite=1`, { signal: AbortSignal.timeout(250) });
              if (!p.ok) break;
            } catch {
              break;
            }
            await new Promise(r => setTimeout(r, 150));
          }
          await ensureDaemonStarted({ port, dataDir });
          daemonRestarted = true;
        }
      }
    }

    const out = { ...res, pluginSynced, daemonRestarted };
    if (!out.ok) process.exitCode = 1;
    if (flags.json) {
      console.log(JSON.stringify(out));
    } else {
      console.log(out.message);
      if (out.changed) {
        console.log(
          `Details: pluginSynced=${pluginSynced}, daemonRestarted=${daemonRestarted}`
        );
      }
    }
    return;
  }

  if (cmd === 'paid-models') {
    const modeArg = String(rest[0] || '').trim().toLowerCase();
    if (modeArg !== 'on' && modeArg !== 'off') {
      throw new Error('Usage: node src/cli.mjs paid-models on | off');
    }
    const enabled = modeArg === 'on';
    const next = saveTranslatorSettings(dataDir, { allowPaidRouterModels: enabled });
    const pushed = await pushDaemonAction('configure', { allowPaidRouterModels: enabled });
    console.log(
      `Paid models on multi-model routers (OpenRouter/OrcaRouter/Numes) are now ${next.allowPaidRouterModels === true ? 'ALLOWED' : 'BLOCKED (Free only)'}${pushed.notified ? ' (live daemon updated)' : ''}.`
    );
    return;
  }

  if (cmd === 'updates') {
    const modeArg = String(rest[0] || '').trim().toLowerCase();
    if (modeArg !== 'on' && modeArg !== 'off') {
      throw new Error('Usage: node src/cli.mjs updates on | off');
    }
    const enabled = modeArg === 'on';
    const next = saveTranslatorSettings(dataDir, { checkUpdates: enabled });
    const pushed = await pushDaemonAction('configure', { checkUpdates: enabled });
    console.log(
      `Automatic GitHub update notifications are now ${next.checkUpdates !== false ? 'ENABLED' : 'DISABLED'}${pushed.notified ? ' (live daemon updated)' : ''}.`
    );
    return;
  }

  if (cmd === 'check-update') {
    const preview = Boolean(flags.preview);
    const force = flags.force !== undefined ? Boolean(flags.force) : true;
    const notify = Boolean(flags.notify || preview);
    const localUpdater = createUpdateController({
      dataDir,
      traRoot,
      readSettings: () => readTranslatorSettings(dataDir),
      autoCheck: false
    });
    try {
      if (preview) {
        const res = localUpdater.previewPopup({ targetLanguage: flags.lang ? String(flags.lang) : null });
        console.log(JSON.stringify({ preview: true, notification: res }, null, 2));
        return;
      }
      const pushed = flags.local
        ? { notified: false }
        : await pushDaemonAction('checkUpdate', { force, notify, forceNotify: Boolean(flags.notify) }, 15_000);
      const result = pushed.notified
        ? pushed.value
        : await localUpdater.check({ force, notify, forceNotify: Boolean(flags.notify) });
      console.log(JSON.stringify(result, null, 2));
      return;
    } finally {
      localUpdater.close();
    }
  }

  if (cmd === 'clear-cache') {
    clearGlobalTranslationCache(dataDir);
    const gw = jsonRead(path.join(dataDir, 'gateway.json'), null);
    if (gw?.port && gw?.adminToken) {
      try {
        await fetch(`http://127.0.0.1:${gw.port}/api/bridge/action`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            host: `127.0.0.1:${gw.port}`,
            'x-tra-bridge-token': String(gw.adminToken)
          },
          body: JSON.stringify({ action: 'clearTranslationCache', payload: {} }),
          signal: AbortSignal.timeout(1500)
        });
      } catch {}
    }
    console.log(`Cleared global translation cache in ${dataDir} (conversation history retained separately)`);
    return;
  }

  if (cmd === 'hotkey-start') {
    if (process.platform !== 'win32') {
      console.error('Global hotkey tray helper (scripts/TranslateHotkey.ps1) is Windows-only.');
      process.exitCode = 1;
      return;
    }
    const hotkeyScript = path.join(traRoot, 'scripts', 'TranslateHotkey.ps1');
    if (!fs.existsSync(hotkeyScript)) {
      console.error(`Hotkey script not found: ${hotkeyScript}`);
      process.exitCode = 1;
      return;
    }
    await ensureDaemonStarted({ port, dataDir });
    const child = spawn(
      'powershell.exe',
      [
        '-STA',
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        hotkeyScript,
        '-DataDir',
        dataDir,
        '-DefaultPort',
        String(port)
      ],
      { cwd: traRoot, detached: true, windowsHide: true, stdio: 'ignore' }
    );
    child.unref();
    console.log(`Started AgentLingua Hotkey Tray (PID ${child.pid || 'detached'}) — Ctrl+Alt+E (Native->EN), Ctrl+Alt+R (EN->Native).`);
    return;
  }

  if (cmd === 'hotkey-stop') {
    if (process.platform !== 'win32') return;
    const stopFile = path.join(dataDir, 'hotkey.stop');
    try { fs.writeFileSync(stopFile, String(Date.now()), 'utf8'); } catch {}
    const psEsc = s => String(s).replace(/'/g, "''");
    const normDataDir = path.resolve(dataDir);
    const cmdStr =
      `$targetDir = '${psEsc(normDataDir)}'; ` +
      "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | " +
      "Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*-File*TranslateHotkey.ps1*' -and $_.CommandLine -like ('*' + $targetDir + '*') } | " +
      'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmdStr], {
      windowsHide: true,
      stdio: 'ignore'
    });
    try { fs.rmSync(stopFile, { force: true }); } catch {}
    console.log('Stopped AgentLingua Hotkey Tray helper (if running).');
    return;
  }

  if (cmd === 'install-antigravity') {
    createTranslatorBridge({ bridgeDir: dataDir, codexHome, autoSyncPricing: false, enableNativeAutoWatch: false }).close();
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
    if (!res.existed) {
      console.log('No ~/.claude/settings.json found.');
    } else if (!res.changed) {
      console.log(`No TRA-managed Claude setting found in ${res.cfgPath}; file left untouched.`);
    } else {
      console.log(`Restored Claude settings at ${res.cfgPath}`);
    }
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
    const res = uninstallOpenCodeClient({ dataDir, openCodeHome });
    if (!res.existed) {
      console.log('No ~/.config/opencode/opencode.json found.');
    } else if (!res.changed) {
      console.log(`No TRA-managed OpenCode provider found in ${res.cfgPath}; file left untouched.`);
    } else {
      console.log(`Restored OpenCode config at ${res.cfgPath}`);
    }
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
    // Phase 1: Pre-flight validation across all selected destinations before writing anything
    const gatewayUrl = `http://127.0.0.1:${port}/v1`;
    const codexCfgPath = path.join(codexHome, 'config.toml');
    if (fs.existsSync(codexCfgPath)) {
      const currentCodex = fs.readFileSync(codexCfgPath, 'utf8');
      patchCodexTranslate(
        currentCodex,
        translateBridgeConfig(gatewayUrl),
        Boolean(flags.force),
        [gatewayUrl, 'http://127.0.0.1:3210/v1', 'http://localhost:3210/v1']
      );
    }
    const claudeCfgPath = path.join(claudeHome, 'settings.json');
    if (fs.existsSync(claudeCfgPath)) readJsonConfigStrict(claudeCfgPath);
    const openCodeCfgPath = path.join(openCodeHome, 'opencode.json');
    if (fs.existsSync(openCodeCfgPath)) readJsonConfigStrict(openCodeCfgPath);
    const grokCfgPath = path.join(grokHome, 'config.toml');
    if (fs.existsSync(grokCfgPath)) fs.readFileSync(grokCfgPath, 'utf8');
    const kimiCfgPath = path.join(kimiHome, 'config.toml');
    if (fs.existsSync(kimiCfgPath)) fs.readFileSync(kimiCfgPath, 'utf8');

    // Phase 2: Journal snapshots & commit transactionally
    const pluginsRoot = path.join(geminiDir, 'config', 'plugins');
    const pluginDir = path.join(pluginsRoot, 'tra-translator');
    const pluginDirExisted = fs.existsSync(pluginDir);
    const pluginBackupTmp = pluginDirExisted ? path.join(dataDir, `.install-rollback-plugin-${Date.now()}`) : null;
    if (pluginDirExisted) fs.cpSync(pluginDir, pluginBackupTmp, { recursive: true });

    const rollbackActions = [];
    const journalFile = p => {
      const snap = captureSnapshotState(p);
      rollbackActions.push(() => restoreSnapshotState(snap));
    };

    try {
      journalFile(path.join(geminiDir, 'GEMINI.md'));
      rollbackActions.push(() => {
        if (pluginDirExisted && pluginBackupTmp && fs.existsSync(pluginBackupTmp)) {
          fs.rmSync(pluginDir, { recursive: true, force: true });
          fs.cpSync(pluginBackupTmp, pluginDir, { recursive: true });
        } else if (!pluginDirExisted) {
          fs.rmSync(pluginDir, { recursive: true, force: true });
        }
      });

      createTranslatorBridge({ bridgeDir: dataDir, codexHome, autoSyncPricing: false, enableNativeAutoWatch: false }).close();
      const agyRes = installAntigravityPlugin({
        pluginsRoot,
        sourceRoot: traRoot,
        dataDir,
        geminiDir,
        exposeMcpTools: Boolean(flags['with-mcp'])
      });

      journalFile(codexCfgPath);
      const codexRes = installCodexClient({ dataDir, codexHome, port, force: Boolean(flags.force) });

      journalFile(grokCfgPath);
      journalFile(path.join(grokHome, 'models_cache.json'));
      const grokRes = installGrokClient({ dataDir, grokHome, port });

      journalFile(claudeCfgPath);
      const claudeRes = installClaudeClient({ dataDir, claudeHome, port });

      journalFile(kimiCfgPath);
      const kimiRes = installKimiClient({ dataDir, kimiHome, port });

      journalFile(openCodeCfgPath);
      const openCodeRes = installOpenCodeClient({ dataDir, openCodeHome, port });

      journalFile(startupCmdPath());
      const autostartRes = installAutostart({ port, dataDir });

      if (pluginBackupTmp && fs.existsSync(pluginBackupTmp)) {
        fs.rmSync(pluginBackupTmp, { recursive: true, force: true });
      }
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
    } catch (err) {
      const rollbackErrors = [];
      for (let i = rollbackActions.length - 1; i >= 0; i--) {
        try {
          rollbackActions[i]();
        } catch (rbErr) {
          rollbackErrors.push(rbErr.message);
        }
      }
      if (pluginBackupTmp && fs.existsSync(pluginBackupTmp)) {
        try { fs.rmSync(pluginBackupTmp, { recursive: true, force: true }); } catch {}
      }
      if (rollbackErrors.length > 0) {
        throw new Error(`${err.message} (rollback warnings: ${rollbackErrors.join('; ')})`);
      }
      throw err;
    }
  }

  if (cmd === 'uninstall-all') {
    const errors = [];
    const runStep = (name, fn) => {
      try {
        return fn();
      } catch (err) {
        errors.push({ step: name, error: err.message });
        return { error: err.message, skipped: true };
      }
    };
    const agyRes = runStep('antigravity', () =>
      uninstallAntigravityPlugin({
        pluginsRoot: path.join(geminiDir, 'config', 'plugins'),
        geminiDir
      })
    );
    const codexRes = runStep('codex', () => uninstallCodexClient({ dataDir, codexHome, port }));
    const grokRes = runStep('grok', () => uninstallGrokClient({ dataDir, grokHome }));
    const claudeRes = runStep('claude', () => uninstallClaudeClient({ dataDir, claudeHome }));
    const kimiRes = runStep('kimi', () => uninstallKimiClient({ kimiHome }));
    const openCodeRes = runStep('openCode', () => uninstallOpenCodeClient({ dataDir, openCodeHome }));
    const autostartRes = runStep('autostart', () => uninstallAutostart());
    if (errors.length > 0) process.exitCode = 1;
    console.log(
      JSON.stringify(
        {
          antigravity: agyRes,
          codex: codexRes,
          grok: grokRes,
          claude: claudeRes,
          kimi: kimiRes,
          openCode: openCodeRes,
          autostart: autostartRes,
          ...(errors.length > 0 ? { errors } : {})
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
    createTranslatorBridge({ bridgeDir: dataDir, codexHome, autoSyncPricing: false, enableNativeAutoWatch: false }).close();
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

    const fallbackUpdater = liveHealth?.updateStatus
      ? null
      : createUpdateController({ dataDir, traRoot, readSettings: () => readTranslatorSettings(dataDir), autoCheck: false });
    const updatesStatus = liveHealth?.updateStatus || fallbackUpdater.getStatus();
    fallbackUpdater?.close();

    console.log(
      JSON.stringify(
        {
          dataDir,
          daemon: { port, online: daemonOnline, dashboardUrl: `http://127.0.0.1:${port}/` },
          updates: updatesStatus,
          translator: {
            enabled: settings.enabled,
            antigravityOutputMode: settings.antigravityOutputMode,
            antigravityAutoAttach: settings.antigravityAutoAttach,
            mode: settings.connectionId || 'antigravity-direct',
            model: settings.model || 'gemini-3.5-flash-lite',
            targetLanguage: settings.targetLanguage,
            showIndicators: settings.showIndicators,
            enableCascade: settings.enableCascade !== false,
            autoFallback: settings.autoFallback === true,
            hasCustomApiKey: hasStoredCustomApiKey(settings),
            hasCustomApiKey2: hasStoredBackupApiKey(settings),
            codexBackendReady: liveHealth?.codexBackendReady ?? false,
            cacheStats: liveHealth?.cacheStats || getGlobalTranslationCacheStats(dataDir),
            effectiveRoute: liveHealth?.effectiveRoute || null,
            googleAiModelStats: liveHealth?.googleAiModelStats || getGoogleAiModelStats()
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
