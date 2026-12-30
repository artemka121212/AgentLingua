import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createTranslatorBridge, defaultBridgeDataDir, DEFAULT_BRIDGE_PORT } from './bridge.mjs';
import { writeJSON } from './core/lib.mjs';
import { readTranslatorSettings } from './core/translator.mjs';
import { syncAntigravityOutputRule, defaultGeminiDir } from './core/antigravity.mjs';

function parseArgs(argv) {
  const out = { port: Number(process.env.TRA_PORT || DEFAULT_BRIDGE_PORT), dataDir: defaultBridgeDataDir() };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) {
      out.port = Number(argv[++i]);
    } else if (argv[i] === '--data-dir' && argv[i + 1]) {
      out.dataDir = path.resolve(argv[++i]);
    }
  }
  return out;
}

const { port, dataDir } = parseArgs(process.argv.slice(2));
const instanceId = crypto.randomUUID();
const scriptPath = fileURLToPath(import.meta.url);
const bridge = createTranslatorBridge({ bridgeDir: dataDir, enableNativeAutoWatch: false });
if (process.env.TRA_GEMINI_DIR || path.resolve(dataDir) === path.resolve(defaultBridgeDataDir())) {
  try {
    const bootSettings = readTranslatorSettings(dataDir);
    syncAntigravityOutputRule({
      geminiDir: defaultGeminiDir(),
      enabled: bootSettings.enabled,
      outputMode: bootSettings.antigravityOutputMode || 'native'
    });
  } catch {}
}

const pidFile = path.join(dataDir, 'server.pid');
const infoFile = path.join(dataDir, 'gateway.json');
const errLogFile = path.join(dataDir, 'server.err.log');

let shuttingDown = false;
let server = null;

function removeOwnPidFile() {
  try {
    if (fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) {
      fs.rmSync(pidFile, { force: true });
    }
  } catch {}
}

const cleanup = (exitProcess = true) => {
  if (shuttingDown) return;
  shuttingDown = true;
  try { bridge.close?.(); } catch {}
  removeOwnPidFile();
  try { server?.closeAllConnections?.(); } catch {}
  try { server?.close(); } catch {}
  if (exitProcess) process.exit(0);
};

server = http.createServer(async (req, res) => {
  const hostHeader = String(req.headers.host || '');
  const boundPort = server.address()?.port ?? port;
  const allowedHosts = new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `127.0.0.1:${boundPort}`,
    `localhost:${boundPort}`
  ]);
  if (hostHeader && !allowedHosts.has(hostHeader)) {
    res.writeHead(403);
    res.end('Forbidden host');
    return;
  }
  if (req.method === 'POST' && String(req.url || '').split('?')[0] === '/api/shutdown') {
    const token = String(req.headers['x-tra-bridge-token'] || '');
    const expected = bridge.getAdminToken();
    const reqInstance = String(req.headers['x-tra-instance-id'] || '');
    if (!expected || token !== expected) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
      return;
    }
    if (reqInstance && reqInstance !== instanceId) {
      res.writeHead(409, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Instance mismatch' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, stopping: true, pid: process.pid, instanceId }));
    res.on('finish', () => setImmediate(() => cleanup(true)));
    return;
  }
  try {
    const handled = await bridge.handleHttpRequest(req, res);
    if (!handled && !res.headersSent) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
    }
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    } else if (!res.writableEnded) {
      try {
        res.destroy(err);
      } catch {
        try { res.end(); } catch {}
      }
    }
  }
});

function appendErrLog(label, err) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    fs.appendFileSync(errLogFile, `[${new Date().toISOString()}] ${label}: ${msg}\n`, 'utf8');
  } catch {}
}

process.on('unhandledRejection', err => {
  appendErrLog('unhandledRejection', err);
});
process.on('uncaughtException', err => {
  appendErrLog('uncaughtException', err);
});

process.on('SIGINT', () => cleanup(true));
process.on('SIGTERM', () => cleanup(true));

server.listen(port, '127.0.0.1', () => {
  const listeningPort = server.address()?.port ?? port;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(pidFile, String(process.pid), 'utf8');
  writeJSON(infoFile, {
    port: listeningPort,
    pid: process.pid,
    instanceId,
    scriptPath,
    dataDir,
    adminToken: bridge.getAdminToken(),
    startedAt: new Date().toISOString()
  });
  bridge.nativeCdp?.startAutoWatch?.();
  bridge.updater?.start?.();
  console.log(`TRA Translator listening on http://127.0.0.1:${listeningPort} (dataDir: ${dataDir})`);
});

server.on('error', err => {
  console.error(`TRA Translator failed to start on 127.0.0.1:${port}: ${err.message}`);
  try { bridge.close?.(); } catch {}
  removeOwnPidFile();
  process.exit(1);
});
