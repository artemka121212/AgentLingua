import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const MAX_PORT = 65535;
const DISCOVER_TIMEOUT_MS = 3_000;
const CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_CALL_TIMEOUT_MS = 15_000;

function envOr(rawEnv, key, fallback) {
  const val = rawEnv?.[key]?.trim();
  return val && val.length > 0 ? val : fallback;
}

function resolvePlatformAppData(platform, rawEnv, home) {
  if (platform === 'win32') return envOr(rawEnv, 'APPDATA', path.join(home, 'AppData', 'Roaming'));
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support');
  return envOr(rawEnv, 'XDG_CONFIG_HOME', path.join(home, '.config'));
}

export function resolveDevToolsPortFile(rawEnv = process.env) {
  const override = rawEnv?.ANTIGRAVITY_DEVTOOLS_PORT_FILE?.trim();
  if (override) return path.resolve(override);
  const base = envOr(rawEnv, 'ANTIGRAVITY_USER_DATA_DIR', resolvePlatformAppData(process.platform, rawEnv, os.homedir()));
  return path.join(base, 'antigravity', 'DevToolsActivePort');
}

export async function readDevToolsEndpoint(rawEnv = process.env) {
  const portFile = resolveDevToolsPortFile(rawEnv);
  let raw;
  try {
    raw = await fs.readFile(portFile, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new Error(
        `Antigravity DevToolsActivePort not found (${portFile}). Launch Antigravity with --remote-debugging-port=0 (run "node src/cli.mjs configure-shortcuts" and restart Antigravity).`
      );
    }
    throw err;
  }
  const lines = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const port = Number(lines[0]);
  if (!Number.isInteger(port) || port < 1 || port > MAX_PORT) {
    throw new Error('Invalid Antigravity debugging port.');
  }
  const browserPath = lines[1]?.startsWith('/devtools/') ? lines[1] : null;
  return {
    portFile,
    port,
    browserWebSocketUrl: browserPath ? `ws://127.0.0.1:${String(port)}${browserPath}` : null
  };
}

export function isLoopbackAppPage(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.type !== 'page' || typeof target.url !== 'string') return false;
  try {
    const url = new URL(target.url);
    const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    return (url.protocol === 'https:' || url.protocol === 'http:') && loopback && Boolean(url.port);
  } catch {
    return false;
  }
}

export async function discoverPages(rawEnv = process.env) {
  const { port } = await readDevToolsEndpoint(rawEnv);
  const res = await fetch(`http://127.0.0.1:${String(port)}/json/list`, {
    signal: AbortSignal.timeout(DISCOVER_TIMEOUT_MS),
    redirect: 'error'
  });
  if (!res.ok) throw new Error('Antigravity debugging interface is unavailable.');
  const rawTargets = await res.json();
  return Array.isArray(rawTargets) ? rawTargets.filter(isLoopbackAppPage) : [];
}

export async function discoverBrowser(rawEnv = process.env) {
  const { browserWebSocketUrl } = await readDevToolsEndpoint(rawEnv);
  return browserWebSocketUrl;
}

function waitSocketOpen(ws) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      reject(new Error('Debugging connection timed out.'));
    }, CONNECT_TIMEOUT_MS);
    ws.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
    ws.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        reject(new Error('Debugging connection failed.'));
      },
      { once: true }
    );
  });
}

function resolvePendingCall(msg, pending) {
  if (typeof msg.id !== 'number') return;
  const task = pending.get(msg.id);
  if (!task) return;
  pending.delete(msg.id);
  clearTimeout(task.timer);
  if (msg.error) task.reject(new Error(msg.error?.message || 'CDP error'));
  else task.resolve(msg.result && typeof msg.result === 'object' ? msg.result : {});
}

function dispatchCdpPayload(rawText, pending, listeners) {
  let msg;
  try {
    msg = JSON.parse(rawText);
  } catch {
    return;
  }
  if (!msg || typeof msg !== 'object') return;
  if (typeof msg.id === 'number') {
    resolvePendingCall(msg, pending);
    return;
  }
  if (typeof msg.method !== 'string' || !msg.method) return;
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
  for (const listener of listeners.get(msg.method) ?? []) {
    void Promise.resolve()
      .then(() => {
        listener(params);
      })
      .catch(() => undefined);
  }
}

export async function connectCdp(url) {
  const u = new URL(url);
  if (u.protocol !== 'ws:' || (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost')) {
    throw new Error('Only local Antigravity debugging connections are allowed.');
  }
  const ws = new WebSocket(url);
  await waitSocketOpen(ws);
  ws.addEventListener('error', () => {});
  let sequence = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener('message', event => {
    dispatchCdpPayload(typeof event.data === 'string' ? event.data : '', pending, listeners);
  });
  ws.addEventListener('close', () => {
    for (const task of pending.values()) {
      clearTimeout(task.timer);
      task.reject(new Error('Antigravity disconnected.'));
    }
    pending.clear();
    for (const listener of listeners.get('close') ?? []) {
      try {
        listener({});
      } catch {}
    }
  });
  return {
    call(method, params = {}, timeoutMs = DEFAULT_CALL_TIMEOUT_MS) {
      if (ws.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error('Antigravity is disconnected.'));
      }
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Debugging operation timed out: ${method}`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    on(method, fn) {
      const set = listeners.get(method) ?? new Set();
      set.add(fn);
      listeners.set(method, set);
      return () => {
        set.delete(fn);
      };
    },
    close() {
      try {
        ws.close();
      } catch {}
    }
  };
}
