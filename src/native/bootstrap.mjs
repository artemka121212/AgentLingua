import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeBindingsExpression, wireStepCodecExpression } from './compatibility.mjs';

const MIN_BRIDGE_TIMEOUT_MS = 125_000;
const BRIDGE_TIMEOUT_PADDING_MS = 15_000;
const MAX_BRIDGE_TIMEOUT_MS = 615_000;
const MAX_IPC_LIFETIME_MS = 600_000;

const nativeDir = path.dirname(fileURLToPath(import.meta.url));

export function buildBootstrap(timeoutMs = MIN_BRIDGE_TIMEOUT_MS) {
  const parsed = Number(timeoutMs) + BRIDGE_TIMEOUT_PADDING_MS;
  const clamped = Math.min(MAX_BRIDGE_TIMEOUT_MS, Number.isFinite(parsed) ? parsed : MIN_BRIDGE_TIMEOUT_MS);
  const bridgeTimeout = Math.max(MIN_BRIDGE_TIMEOUT_MS, clamped);
  return `(() => {
  let seq = 0, cachedCodec, currentTimeout = ${String(bridgeTimeout)};
  const pending = new Map();
  const clearTimers = p => { clearTimeout(p.timer); clearTimeout(p.hardTimer); };
  const expire = id => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimers(p);
    p.reject(Error('TRA Translator companion timed out. Submission blocked.'));
  };
  globalThis.__AGT_SET_TIMEOUT__ = ms => {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return;
    const next = Math.round(ms) + ${String(BRIDGE_TIMEOUT_PADDING_MS)};
    currentTimeout = Math.max(${String(MIN_BRIDGE_TIMEOUT_MS)}, Math.min(${String(MAX_BRIDGE_TIMEOUT_MS)}, next));
  };
  globalThis.__AGT_TOUCH__ = id => {
    const p = pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    p.timer = setTimeout(() => expire(id), currentTimeout);
  };
  globalThis.__AGT_RESOLVE__ = (id, value, error) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimers(p);
    error ? p.reject(Error(error)) : p.resolve(value);
  };
  globalThis.__AGT_RESOLVE_BATCH__ = items => {
    if (!Array.isArray(items)) return;
    for (const entry of items) {
      if (Array.isArray(entry)) globalThis.__AGT_RESOLVE__(entry[0], entry[1], entry[2]);
    }
  };
  globalThis.__AGT_PUSH__ = events => {
    if (!Array.isArray(events)) return;
    for (const ev of events) {
      try { globalThis.__AGT_ON_PUSH__?.(ev); } catch {}
    }
  };
  globalThis.AGTranslateBridge = data => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => expire(id), currentTimeout);
    const hardTimer = setTimeout(() => expire(id), Math.max(${String(MAX_IPC_LIFETIME_MS)}, currentTimeout));
    pending.set(id, { resolve, reject, timer, hardTimer });
    globalThis.__AGT_BINDING__(JSON.stringify({ id, data }));
  });
  const wireFallback = ${wireStepCodecExpression};
  const resolveCodec = () => {
    if (cachedCodec) return cachedCodec;
    const { decode, encode, schema } = ${nativeBindingsExpression};
    if (schema && typeof decode === 'function' && typeof encode === 'function') {
      cachedCodec = { decode: bytes => decode(schema, bytes), encode: step => encode(schema, step) };
      return cachedCodec;
    }
    return wireFallback;
  };
  globalThis.AGTranslateStepCodec = {
    decode(bytes) { return resolveCodec().decode(bytes); },
    encode(step) { return resolveCodec().encode(step); }
  };
})();`;
}

export async function loadNativeScriptPair() {
  const [footers, adapter] = await Promise.all([
    fs.readFile(path.join(nativeDir, 'footers.js'), 'utf8'),
    fs.readFile(path.join(nativeDir, 'adapter.js'), 'utf8')
  ]);
  return [footers, adapter];
}
