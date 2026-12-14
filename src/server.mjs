import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createTranslatorBridge, defaultBridgeDataDir, DEFAULT_BRIDGE_PORT } from './bridge.mjs';
import { writeJSON } from './core/lib.mjs';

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
const bridge = createTranslatorBridge({ bridgeDir: dataDir, enableNativeAutoWatch: true });

const server = http.createServer(async (req, res) => {
  const hostHeader = String(req.headers.host || '');
  if (hostHeader && ![`127.0.0.1:${port}`, `localhost:${port}`].includes(hostHeader)) {
    res.writeHead(403);
    res.end('Forbidden host');
    return;
  }
  try {
    const handled = await bridge.handleHttpRequest(req, res);
    if (!handled) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
    }
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
  }
});

const pidFile = path.join(dataDir, 'server.pid');
const infoFile = path.join(dataDir, 'gateway.json');

const cleanup = () => {
  try { bridge.close?.(); } catch {}
  try { fs.rmSync(pidFile, { force: true }); } catch {}
  try { server.close(); } catch {}
  process.exit(0);
};
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

server.listen(port, '127.0.0.1', () => {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(pidFile, String(process.pid), 'utf8');
  writeJSON(infoFile, {
    port,
    pid: process.pid,
    adminToken: bridge.getAdminToken(),
    startedAt: new Date().toISOString()
  });
  console.log(`TRA Translator listening on http://127.0.0.1:${port} (dataDir: ${dataDir})`);
});

server.on('error', err => {
  console.error(`TRA Translator failed to start on 127.0.0.1:${port}: ${err.message}`);
  process.exitCode = 1;
});
