import crypto from 'node:crypto';
import path from 'node:path';
import { jsonRead, writeJSON } from '../core/lib.mjs';
import {
  detectLanguage,
  hasTargetLanguage,
  hasTranslatableNonLatinInCode,
  isAutonomousOrcaDispatch,
  readTranslatorSettings,
  readTranslatorState,
  resolveTargetLanguage,
  stripTranslationIndicators,
  translateText,
  updateTranslatorState
} from '../core/translator.mjs';
import { countTokens } from '../core/economics.mjs';
import { NativeAttachment } from './attach.mjs';
import { SUPPORTED_APP_VERSIONS } from './compatibility.mjs';
import { readDevToolsEndpoint } from './cdp.mjs';

const MAX_TEXT_LENGTH = 200_000;
const NON_BLOCKING_RACE_MS = 25;
const DEFAULT_COOLDOWN_MS = 30_000;
const TRANSIENT_FAILURE_THRESHOLD = 2;
const MAX_COOLDOWN_ENTRIES = 200;
const MAX_HISTORY_RECORDS = 1500;
const MAX_THREAD_META = 200;
const MAX_PUSH_TARGETS = 500;
const MAX_ACTIVE_CONCURRENCY = 4;
const MAX_BACKGROUND_CONCURRENCY = 2;
const AUTO_WATCH_INTERVAL_MS = 6_000;
const AUTO_WATCH_DETACHED_INTERVAL_MS = 1_500;
const MAX_SEEN_GEN_IDS = 2000;

const NON_LATIN_SCRIPT_RE =
  /[а-яёіїєґўәғқңөұүһ\u0370-\u03ff\u0530-\u058f\u0590-\u05ff\u0600-\u06ff\u0900-\u09ff\u0e00-\u0e7f\u10a0-\u10ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/i;

const HARD_OUTAGE_RE =
  /fetch failed|econnrefused|enotfound|econnreset|etimedout|http\s*(?:401|403|404|500|502|503|504)\b/i;
const TRANSIENT_OUTAGE_RE = /aborted due to timeout|timeout|http\s*429|rate.?limit|stream_failed|response_error/i;
const LOCAL_VALIDATION_RE = /literal_integrity|unexpected_literal|wrong_language|invalid_json|invalid_translation|empty_translation/i;

const FAILURE_BANNERS = [
  '> TRA Translator: reply translation failed; original shown. Check the control panel.',
  '> Antigravity Translate: reply translation failed; original shown. Check the control panel.'
];

function hashKey(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function stripFailureBanner(text) {
  let out = String(text ?? '');
  for (const banner of FAILURE_BANNERS) {
    if (!out.includes(banner)) continue;
    out = out
      .replaceAll(`\n\n${banner}`, '')
      .replaceAll(`\n${banner}`, '')
      .replaceAll(banner, '');
  }
  return out.trim();
}

function hasNonLatinProse(text) {
  const stripped = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\r\n]+`/g, ' ')
    .replace(/\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$|\\\([\s\S]*?\\\)/g, m => (NON_LATIN_SCRIPT_RE.test(m) ? m : ' '))
    .replace(/\[([^\]]*)\]\([^)]*\)/g, (_full, label) => (NON_LATIN_SCRIPT_RE.test(label) ? ` ${label} ` : ' '))
    .replace(/https?:\/\/\S+|file:\/\/\S+/gi, ' ');
  return NON_LATIN_SCRIPT_RE.test(stripped);
}

function isValidLangCode(code) {
  return typeof code === 'string' && /^[a-z]{2,3}$/.test(code);
}

export class FailureCooldownCache {
  constructor() {
    this.entries = new Map();
  }

  _key(targetLanguage, text) {
    return hashKey(JSON.stringify([targetLanguage, text]));
  }

  get(targetLanguage, text, nowMs = Date.now()) {
    const k = this._key(targetLanguage, text);
    const hit = this.entries.get(k);
    if (!hit) return undefined;
    if (nowMs >= hit.expiresAt) {
      this.entries.delete(k);
      return undefined;
    }
    return hit;
  }

  set(targetLanguage, text, info, nowMs = Date.now()) {
    const k = this._key(targetLanguage, text);
    if (this.entries.has(k)) this.entries.delete(k);
    else if (this.entries.size >= MAX_COOLDOWN_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(k, {
      expiresAt: nowMs + DEFAULT_COOLDOWN_MS,
      reason: info.reason,
      partial: Boolean(info.partial)
    });
  }

  delete(targetLanguage, text) {
    this.entries.delete(this._key(targetLanguage, text));
  }

  clear() {
    this.entries.clear();
  }
}

export class TranslatorCircuitBreaker {
  constructor() {
    this.states = new Map();
  }

  checkOutputAllowed(key, nowMs = Date.now()) {
    const entry = this.states.get(key);
    if (!entry || entry.openedUntil === 0) return { allowed: true };
    if (nowMs >= entry.openedUntil) {
      this.states.delete(key);
      return { allowed: true };
    }
    return { allowed: false, reason: entry.lastReason };
  }

  recordFailure(key, error, nowMs = Date.now()) {
    if (error instanceof Error && error.name === 'AbortError') return;
    const msg = error instanceof Error ? error.message : String(error || 'Translation error');
    if (LOCAL_VALIDATION_RE.test(msg)) return;
    if (HARD_OUTAGE_RE.test(msg)) {
      this.states.set(key, {
        failures: TRANSIENT_FAILURE_THRESHOLD,
        openedUntil: nowMs + DEFAULT_COOLDOWN_MS,
        lastReason: msg
      });
      return;
    }
    if (TRANSIENT_OUTAGE_RE.test(msg)) {
      const failures = (this.states.get(key)?.failures ?? 0) + 1;
      const openedUntil = failures >= TRANSIENT_FAILURE_THRESHOLD ? nowMs + DEFAULT_COOLDOWN_MS : 0;
      this.states.set(key, { failures, openedUntil, lastReason: msg });
    }
  }

  recordSuccess(key) {
    this.states.delete(key);
  }

  clear() {
    this.states.clear();
  }
}

export class TranslationPriorityQueue {
  constructor() {
    this.activeConversationId = '';
    this.runningTotal = 0;
    this.runningBackground = 0;
    this.queue = [];
  }

  setActiveConversation(conversationId) {
    const clean = String(conversationId || '').trim();
    if (this.activeConversationId === clean) return;
    this.activeConversationId = clean;
    this.pump();
  }

  isActive(conversationId) {
    if (!this.activeConversationId) return true;
    return conversationId === this.activeConversationId;
  }

  enqueue(conversationId, task) {
    return new Promise((resolve, reject) => {
      this.queue.push({
        conversationId,
        run: () => Promise.resolve().then(task).then(resolve, reject)
      });
      this.pump();
    });
  }

  pickNextIndex() {
    if (this.runningTotal >= MAX_ACTIVE_CONCURRENCY || this.queue.length === 0) return -1;
    const activeIdx = this.queue.findIndex(item => this.isActive(item.conversationId));
    if (activeIdx >= 0) return activeIdx;
    if (this.runningBackground >= MAX_BACKGROUND_CONCURRENCY) return -1;
    return 0;
  }

  launch(entry) {
    const background = !this.isActive(entry.conversationId);
    this.runningTotal++;
    if (background) this.runningBackground++;
    void entry.run().finally(() => {
      this.runningTotal--;
      if (background) this.runningBackground--;
      this.pump();
    });
  }

  pump() {
    for (;;) {
      const idx = this.pickNextIndex();
      if (idx < 0) return;
      const [entry] = this.queue.splice(idx, 1);
      if (entry) this.launch(entry);
    }
  }
}

export class NativeHistoryIndex {
  constructor(records = []) {
    this.records = [];
    this.byKey = new Map();
    this.outputByLangText = new Map();
    this.outputByTranslated = new Map();
    this.userOriginals = new Map();
    this._outBuckets = new Map();
    this._revBuckets = new Map();
    this._userBuckets = new Map();
    this.rebuild(records);
  }

  _outKey(targetLanguage, original) {
    return hashKey(JSON.stringify([targetLanguage, original]));
  }

  _userKey(conversationId, translated) {
    return hashKey(JSON.stringify([conversationId, translated]));
  }

  _revOutKey(conversationId, translated) {
    return hashKey(JSON.stringify([conversationId, translated]));
  }

  _pushBucket(bucketMap, indexMap, k, record, valueFn) {
    let list = bucketMap.get(k);
    if (!list) {
      list = [];
      bucketMap.set(k, list);
    }
    list.push(record);
    indexMap.set(k, valueFn(list));
  }

  _evictFromBucket(bucketMap, indexMap, k, oldRecord, valueFn) {
    const list = bucketMap.get(k);
    if (!list) return;
    const idx = list.indexOf(oldRecord);
    if (idx >= 0) list.splice(idx, 1);
    if (list.length === 0) {
      bucketMap.delete(k);
      indexMap.delete(k);
    } else {
      indexMap.set(k, valueFn(list));
    }
  }

  rebuild(records = []) {
    this.records = [];
    this.byKey.clear();
    this.outputByLangText.clear();
    this.outputByTranslated.clear();
    this.userOriginals.clear();
    this._outBuckets.clear();
    this._revBuckets.clear();
    this._userBuckets.clear();
    for (const rec of Array.isArray(records) ? records : []) {
      if (rec && typeof rec === 'object' && rec.key) this.add(rec);
    }
  }

  add(record) {
    this.records.push(record);
    this.byKey.set(record.key, record);
    if (record.direction === 'output') {
      const outK = this._outKey(record.targetLanguage, record.original);
      this._pushBucket(this._outBuckets, this.outputByLangText, outK, record, list => list[list.length - 1]);
      const revK = this._revOutKey(record.conversationId, record.translated);
      this._pushBucket(this._revBuckets, this.outputByTranslated, revK, record, list => list[list.length - 1]);
    } else if (record.direction === 'input') {
      const userK = this._userKey(record.conversationId, record.translated);
      this._pushBucket(this._userBuckets, this.userOriginals, userK, record, list => list[list.length - 1].original);
    }
    if (this.records.length > MAX_HISTORY_RECORDS) {
      const evicted = this.records.splice(0, this.records.length - MAX_HISTORY_RECORDS);
      for (const old of evicted) {
        if (this.byKey.get(old.key) === old) this.byKey.delete(old.key);
        if (old.direction === 'output') {
          this._evictFromBucket(
            this._outBuckets,
            this.outputByLangText,
            this._outKey(old.targetLanguage, old.original),
            old,
            list => list[list.length - 1]
          );
          this._evictFromBucket(
            this._revBuckets,
            this.outputByTranslated,
            this._revOutKey(old.conversationId, old.translated),
            old,
            list => list[list.length - 1]
          );
        } else if (old.direction === 'input') {
          this._evictFromBucket(
            this._userBuckets,
            this.userOriginals,
            this._userKey(old.conversationId, old.translated),
            old,
            list => list[list.length - 1].original
          );
        }
      }
    }
  }

  getByKey(key) {
    return this.byKey.get(key);
  }

  getOutputFallback(targetLanguage, original) {
    return this.outputByLangText.get(this._outKey(targetLanguage, original));
  }

  getUserOriginal(conversationId, translated) {
    const userK = this._userKey(conversationId, translated);
    const list = this._userBuckets.get(userK);
    if (!list || list.length === 0) return undefined;
    const firstOrig = list[0].original;
    if (list.some(r => r.original !== firstOrig)) return undefined;
    return firstOrig;
  }

  findMappedOutputOriginal(conversationId, translatedText) {
    const revK = this._revOutKey(conversationId, translatedText);
    const list = this._revBuckets.get(revK);
    if (!list || list.length === 0) return null;
    const firstOrig = list[0].original;
    // Ambiguous duplicate translations mapping to distinct originals must not guess
    if (list.some(r => r.original !== firstOrig)) return null;
    return firstOrig ?? null;
  }

  clear() {
    this.records = [];
    this.byKey.clear();
    this.outputByLangText.clear();
    this.outputByTranslated.clear();
    this.userOriginals.clear();
    this._outBuckets.clear();
    this._revBuckets.clear();
    this._userBuckets.clear();
  }
}

class PushTargetRegistry {
  constructor() {
    this.targets = new Map();
  }

  register(key, target) {
    let bucket = this.targets.get(key);
    if (!bucket) {
      if (this.targets.size >= MAX_PUSH_TARGETS) {
        const oldest = this.targets.keys().next().value;
        if (oldest !== undefined) this.targets.delete(oldest);
      }
      bucket = new Map();
      this.targets.set(key, bucket);
    }
    bucket.set(target.stepKey, target);
  }

  drain(key) {
    const bucket = this.targets.get(key);
    if (!bucket) return [];
    this.targets.delete(key);
    return [...bucket.values()];
  }

  clear() {
    this.targets.clear();
  }
}

function toOutcome(record) {
  const from = isValidLangCode(record.sourceLanguage) ? record.sourceLanguage : detectLanguage(record.original) || 'en';
  const to = isValidLangCode(record.targetLanguage) ? record.targetLanguage : 'en';
  const changed = Boolean(record.original !== record.translated && from !== to && !record.passthrough);
  return {
    text: record.translated,
    receipt: changed ? { from, to } : null
  };
}

async function raceNonBlocking(nonBlocking, forceRetry, direction, task, cleanInput) {
  if (direction !== 'output' || !nonBlocking || forceRetry) return task;
  void task.catch(() => undefined);
  let timer;
  const timeoutPromise = new Promise(resolve => {
    timer = setTimeout(() => {
      resolve({ text: cleanInput, receipt: null, pending: true });
    }, NON_BLOCKING_RACE_MS);
    timer.unref();
  });
  try {
    return await Promise.race([task, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class NativeCdpBridge {
  constructor({
    dataDir,
    resolveRoute,
    economics = null,
    fetchImpl = fetch,
    attachmentOptions = {},
    autoWatch = false
  }) {
    this.dataDir = path.resolve(dataDir);
    this.resolveRoute = resolveRoute;
    this.economics = economics;
    this.fetchImpl = fetchImpl;
    this.historyFile = path.join(this.dataDir, 'native-history.json');

    const persisted = jsonRead(this.historyFile, { version: 1, records: [] });
    this.historyIndex = new NativeHistoryIndex(Array.isArray(persisted?.records) ? persisted.records : []);

    this.breaker = new TranslatorCircuitBreaker();
    this.cooldown = new FailureCooldownCache();
    this.priorityQueue = new TranslationPriorityQueue();
    this.pushTargets = new PushTargetRegistry();
    this.inflight = new Map();
    this.seenGenIds = new Set();
    this.threadMeta = new Map();
    this.nativeModels = [];
    this.activeModel = '';
    this.lastError = null;
    this.busy = false;
    this.manualDetach = false;
    this.reconciling = null;
    this.watchTimer = null;
    this.saveTimer = null;

    this.attachment = new NativeAttachment(
      (data, runtime) => this.handleBridgeAction(data, runtime),
      state => {
        if (state.attached) {
          this.pushSettings();
        }
      },
      {
        ...attachmentOptions,
        getTimeoutMs: () => readTranslatorSettings(this.dataDir).timeoutMs || 120_000
      }
    );

    if (autoWatch) {
      this.startAutoWatch();
    }
  }

  _scheduleHistorySave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        writeJSON(this.historyFile, {
          version: 1,
          updatedAt: new Date().toISOString(),
          records: this.historyIndex.records.slice(-MAX_HISTORY_RECORDS)
        });
      } catch {}
    }, 300);
    this.saveTimer.unref();
  }

  isCdpModeEnabled(settings = readTranslatorSettings(this.dataDir)) {
    return Boolean(settings.enabled === true && settings.antigravityOutputMode === 'cdp_native');
  }

  buildRendererSettings(settings = readTranslatorSettings(this.dataDir)) {
    return {
      enabled: this.isCdpModeEnabled(settings),
      showIndicators: Boolean(settings.showIndicators),
      timeoutMs: Number(settings.timeoutMs) || 120_000,
      batchDisplay: true,
      pushSettings: true
    };
  }

  pushSettings(overrideEnabled = undefined) {
    const settings = readTranslatorSettings(this.dataDir);
    const payload = this.buildRendererSettings(settings);
    if (typeof overrideEnabled === 'boolean') payload.enabled = overrideEnabled;
    this.attachment.broadcastPush({ type: 'settings', ...payload });
    return payload;
  }

  getStatus() {
    const settings = readTranslatorSettings(this.dataDir);
    const st = this.attachment.state;
    return {
      attached: Boolean(st.attached),
      pages: Number(st.pages || 0),
      appVersion: st.appVersion || null,
      windows: Array.isArray(st.windows) ? st.windows : [],
      busy: this.busy,
      modeActive: this.isCdpModeEnabled(settings),
      autoAttach: settings.antigravityAutoAttach !== false,
      activeModel: this.activeModel || null,
      nativeModelsCount: this.nativeModels.length,
      error: st.error || this.lastError || null,
      supportedAppVersions: st.appVersion ? [st.appVersion] : SUPPORTED_APP_VERSIONS
    };
  }

  async inspect() {
    return await this.attachment.inspect();
  }

  async attach() {
    if (this.busy) throw new Error('A native CDP connection operation is already running.');
    this.busy = true;
    this.manualDetach = false;
    this.lastError = null;
    try {
      const state = await this.attachment.attach();
      this.pushSettings();
      return this.getStatus();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.attachment.state.error = this.lastError;
      await this.attachment.detach().catch(() => undefined);
      throw err;
    } finally {
      this.busy = false;
    }
  }

  async detach({ manual = true } = {}) {
    if (manual) this.manualDetach = true;
    this.busy = true;
    try {
      this.pushSettings(false);
      await this.attachment.detach();
      return this.getStatus();
    } finally {
      this.busy = false;
    }
  }

  async reconcile({ startup = false } = {}) {
    if (startup) this.manualDetach = false;
    if (this.reconciling) return this.reconciling;
    this.reconciling = this._runReconcile().finally(() => {
      this.reconciling = null;
    });
    return this.reconciling;
  }

  async _runReconcile() {
    const settings = readTranslatorSettings(this.dataDir);
    const wantsCdp = settings.antigravityOutputMode === 'cdp_native';
    const autoAttach = settings.antigravityAutoAttach !== false;

    if (!wantsCdp) {
      if (this.attachment.state.attached) {
        this.pushSettings(false);
      }
      return this.getStatus();
    }
    if (this.busy) return this.getStatus();

    if (this.attachment.state.attached) {
      if (autoAttach) {
        await this.attachment.syncPages().catch(() => undefined);
      }
      this.pushSettings();
      return this.getStatus();
    }

    if (autoAttach && !this.manualDetach) {
      try {
        await readDevToolsEndpoint();
      } catch {
        return this.getStatus();
      }
      this.busy = true;
      try {
        await this.attachment.attach();
        this.lastError = null;
        this.pushSettings();
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
      } finally {
        this.busy = false;
      }
    }
    return this.getStatus();
  }

  startAutoWatch() {
    if (this.watchTimer) return;
    const scheduleNext = () => {
      const delay = this.attachment.state.attached ? AUTO_WATCH_INTERVAL_MS : AUTO_WATCH_DETACHED_INTERVAL_MS;
      this.watchTimer = setTimeout(() => {
        this.watchTimer = null;
        const settings = readTranslatorSettings(this.dataDir);
        const shouldPoll =
          settings.antigravityOutputMode === 'cdp_native' &&
          settings.antigravityAutoAttach !== false &&
          !this.manualDetach;
        const done = shouldPoll ? this.reconcile({ startup: false }).catch(() => undefined) : Promise.resolve();
        void done.finally(() => {
          if (!this._watchStopped) scheduleNext();
        });
      }, delay);
      this.watchTimer.unref();
    };
    this._watchStopped = false;
    void this.reconcile({ startup: true }).catch(() => undefined).finally(() => {
      if (!this._watchStopped && !this.watchTimer) scheduleNext();
    });
  }

  stopAutoWatch() {
    this._watchStopped = true;
    if (!this.watchTimer) return;
    clearTimeout(this.watchTimer);
    this.watchTimer = null;
  }

  async _resolveRouteOrThrow(settings) {
    const route = await this.resolveRoute(settings);
    if (!route?.connection || !route?.model) {
      throw new Error('Select a translator provider and model first.');
    }
    return route;
  }

  _threadRecord(convId) {
    let rec = this.threadMeta.get(convId);
    if (rec) {
      this.threadMeta.delete(convId);
      this.threadMeta.set(convId, rec);
      return rec;
    }
    if (this.threadMeta.size >= MAX_THREAD_META) {
      const oldest = this.threadMeta.keys().next().value;
      if (oldest !== undefined) this.threadMeta.delete(oldest);
    }
    rec = {
      model: '',
      effort: '',
      lastUserOriginal: '',
      lastUserTranslated: '',
      lastReplyEn: '',
      lastReplyNative: ''
    };
    this.threadMeta.set(convId, rec);
    return rec;
  }

  _targetLanguageFor(settings, convId, direction, cachedState = null) {
    if (direction === 'input') return 'en';
    const tState = cachedState || readTranslatorState(this.dataDir);
    const threadKey = `antigravity:${convId}`;
    const thread = tState.threads?.[threadKey] || null;
    return resolveTargetLanguage(settings, thread) || settings.targetLanguage || 'ru';
  }

  _cacheKey(convId, direction, cleanInput, targetLanguage, route, settings) {
    return hashKey(
      JSON.stringify([
        convId,
        direction,
        cleanInput,
        targetLanguage,
        route.connectionId || route.connection?.id || '',
        route.connection?.kind || '',
        route.model || '',
        route.effort || settings.effort || '',
        settings.instructions || ''
      ])
    );
  }

  _isAlreadyInTarget(text, targetLanguage, direction) {
    const clean = String(text || '').trim();
    if (!clean) return true;
    const detected = detectLanguage(clean);
    if (direction === 'input') {
      if (hasNonLatinProse(clean) || hasTranslatableNonLatinInCode(clean)) return false;
      if (detected === 'en' || detected === null) return true;
      return false;
    }
    if (targetLanguage === 'en') return true;
    if (detected === null) return true;
    if (detected === targetLanguage) return true;
    return false;
  }

  _recordStateAndEconomics({ convId, direction, original, translated, sourceLang, targetLang, model, durationMs, passthrough, agentModel, cached = false, usageRecordedAtTransport = false }) {
    const nowIso = new Date().toISOString();
    const threadKey = `antigravity:${convId}`;
    const meta = this._threadRecord(convId);
    if (agentModel) meta.model = agentModel;
    if (direction === 'input') {
      meta.lastUserOriginal = original;
      meta.lastUserTranslated = translated;
    } else {
      meta.lastReplyEn = original;
      meta.lastReplyNative = translated;
    }

    updateTranslatorState(this.dataDir, s => {
      if (convId !== 'default') s.activeAntigravityConvId = convId;
      const t = (s.threads[threadKey] ||= { initialLanguage: null, lastUserLanguage: null, messages: {} });
      if (direction === 'input') {
        if (sourceLang && sourceLang !== 'und') {
          if (!t.initialLanguage || (t.initialLanguage === 'en' && sourceLang !== 'en')) {
            t.initialLanguage = sourceLang;
          }
          t.lastUserLanguage = sourceLang;
        }
        t.lastUserOriginal = original;
        t.lastUserTranslated = translated;
      }
      t.updatedAt = nowIso;
      if (!passthrough) {
        s.stats ||= { userTranslatedCount: 0, agentTranslatedCount: 0 };
        if (direction === 'input') s.stats.userTranslatedCount = (s.stats.userTranslatedCount || 0) + 1;
        else s.stats.agentTranslatedCount = (s.stats.agentTranslatedCount || 0) + 1;

        s.recentTranslations ||= [];
        s.recentTranslations.push({
          id: crypto.randomUUID(),
          direction: direction === 'input' ? 'user->agent' : 'agent->user',
          sourceLanguage: sourceLang,
          targetLanguage: targetLang,
          model,
          durationMs,
          originalPreview: original.slice(0, 400),
          translatedPreview: translated.slice(0, 400),
          fullOriginal: original.slice(0, 12000),
          fullTranslated: translated.slice(0, 12000),
          at: nowIso
        });
        s.status = {
          state: 'active',
          direction: direction === 'input' ? 'user->agent' : 'agent->user',
          phase:
            direction === 'input'
              ? `CDP Native: запрос → EN (${sourceLang.toUpperCase()} → EN · ${(durationMs / 1000).toFixed(1)}с)`
              : `CDP Native: ответ → ${targetLang.toUpperCase()} (EN → ${targetLang.toUpperCase()} · ${(durationMs / 1000).toFixed(1)}с)`,
          updatedAt: nowIso
        };
      }
    });

    if (this.economics && !passthrough) {
      if (usageRecordedAtTransport) {
        // Already recorded per actual provider attempt at the transport boundary
      } else if (cached) {
        this.economics.recordTranslatorCacheHit?.({
          model,
          direction: direction === 'input' ? 'user->agent' : 'agent->user',
          threadId: threadKey,
          at: nowIso
        });
      } else {
        this.economics.recordTranslatorCall({
          model,
          inputTokens: countTokens(original),
          outputTokens: countTokens(translated),
          usageSource: 'estimated',
          direction: direction === 'input' ? 'user->agent' : 'agent->user',
          threadId: threadKey,
          at: nowIso
        });
      }
    }
  }

  async _executeTranslation({ cleanInput, direction, convId, targetLanguage, key, route, settings, agentModel, onActivity }) {
    const circuitKey = `${route.connectionId || route.connection?.id || 'default'}:${route.model}`;
    const t0 = Date.now();
    const threadKey = `antigravity:${convId}`;
    let usageRecordedAtTransport = false;
    try {
      onActivity?.();
      const res = await translateText({
        text: cleanInput,
        targetLanguage,
        connection: route.connection,
        apiKey: route.apiKey,
        apiKeys: route.apiKeys,
        model: route.model,
        effort: route.effort || settings.effort || '',
        fallbackRoutes: route.fallbackRoutes || [],
        instructions: settings.instructions || '',
        timeoutMs: settings.timeoutMs || 120_000,
        dataDir: this.dataDir,
        fetchImpl: this.fetchImpl,
        direction: direction === 'input' ? 'user->agent' : 'agent->user',
        threadId: threadKey,
        onUsage: ev => {
          if (!this.economics) return;
          usageRecordedAtTransport = true;
          if (ev.cached) {
            this.economics.recordTranslatorCacheHit?.({
              model: ev.model || route.model,
              direction: ev.direction || (direction === 'input' ? 'user->agent' : 'agent->user'),
              threadId: ev.threadId || threadKey
            });
          } else {
            this.economics.recordTranslatorCall({
              model: ev.model || route.model,
              connectionId: ev.connectionId || route.connectionId || '',
              inputTokens: ev.inputTokens,
              outputTokens: ev.outputTokens,
              usageSource: ev.usageSource || 'api',
              direction: ev.direction || (direction === 'input' ? 'user->agent' : 'agent->user'),
              threadId: ev.threadId || threadKey
            });
          }
        }
      });
      onActivity?.();
      const durationMs = Date.now() - t0;
      this.breaker.recordSuccess(circuitKey);
      this.cooldown.delete(targetLanguage, cleanInput);
      this.lastError = null;

      const detected = detectLanguage(cleanInput);
      const sourceLang = isValidLangCode(res.sourceLanguage)
        ? res.sourceLanguage
        : isValidLangCode(detected)
          ? detected
          : direction === 'input'
            ? settings.targetLanguage || 'ru'
            : 'en';

      const translated = String(res.text || '').trim();
      if (!translated) throw new Error('Translator returned an empty response.');
      if (!hasTargetLanguage(translated, targetLanguage)) {
        throw new Error(`Translator returned prose not in target language (${targetLanguage}). Submission blocked.`);
      }
      const passthrough = Boolean(res.passthrough || translated === cleanInput);

      const actualModel = res.model || route.model;
      const record = {
        key,
        at: new Date().toISOString(),
        conversationId: convId,
        direction,
        original: cleanInput,
        translated,
        sourceLanguage: sourceLang,
        targetLanguage,
        model: actualModel,
        passthrough
      };
      this.historyIndex.add(record);
      this._scheduleHistorySave();

      this._recordStateAndEconomics({
        convId,
        direction,
        original: cleanInput,
        translated,
        sourceLang,
        targetLang: targetLanguage,
        model: actualModel,
        durationMs,
        passthrough,
        agentModel,
        cached: Boolean(res.cached),
        usageRecordedAtTransport
      });

      return toOutcome(record);
    } catch (err) {
      this.breaker.recordFailure(circuitKey, err);
      const msg = err instanceof Error ? err.message : String(err || 'Translation failed');
      this.lastError = msg;
      if (direction === 'output') {
        this.cooldown.set(targetLanguage, cleanInput, { reason: msg, partial: false });
      }
      updateTranslatorState(this.dataDir, s => {
        s.status = {
          state: 'error',
          direction: direction === 'input' ? 'user->agent' : 'agent->user',
          reason: msg,
          updatedAt: new Date().toISOString()
        };
      });
      throw err;
    }
  }

  _runDeduplicated(params, queued = false) {
    const { convId, key } = params;
    const existing = this.inflight.get(key);
    if (existing) return existing;

    const run = () => this._executeTranslation(params);
    const task = (queued ? this.priorityQueue.enqueue(convId, run) : run())
      .then(outcome => {
        for (const target of this.pushTargets.drain(key)) {
          this.attachment.broadcastPush({
            type: 'translationResult',
            ...target,
            text: outcome.text,
            receipt: outcome.receipt
          });
        }
        return outcome;
      })
      .catch(err => {
        const msg = err instanceof Error ? err.message : 'Translation failed';
        for (const target of this.pushTargets.drain(key)) {
          this.attachment.broadcastPush({
            type: 'translationResult',
            ...target,
            error: msg
          });
        }
        throw err;
      })
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, task);
    return task;
  }

  async translateForBridge(req, onActivity) {
    const rawText = typeof req.text === 'string' ? req.text : '';
    if (rawText.length > MAX_TEXT_LENGTH) throw new Error('Unsupported translation payload.');
    if (!rawText.trim()) return { text: rawText, receipt: null };

    const direction = req.direction === 'output' ? 'output' : 'input';
    const convId = String(req.conversationId || 'default').trim() || 'default';
    const forceRetry = req.forceRetry === true;
    const nonBlocking = req.nonBlocking === true;
    const agentModel = typeof req.agentModel === 'string' ? req.agentModel.trim() : '';
    if (agentModel) {
      this._threadRecord(convId).model = agentModel;
      this.activeModel = agentModel;
      this.economics?.noteActiveCodexRequest?.({ model: agentModel });
    }

    const cleanInput = direction === 'input' ? stripFailureBanner(rawText) : stripTranslationIndicators(rawText);
    if (isAutonomousOrcaDispatch({ input: [{ role: 'user', content: cleanInput }] })) {
      return { text: rawText, receipt: null };
    }

    // If user copied/quoted a previously translated Russian assistant reply back into input, restore its English original
    if (direction === 'input') {
      const mapped = this.historyIndex.findMappedOutputOriginal(convId, cleanInput);
      if (mapped && !hasNonLatinProse(mapped)) {
        return { text: mapped, receipt: null };
      }
      if (cleanInput !== rawText && !hasNonLatinProse(cleanInput) && detectLanguage(cleanInput) === 'en') {
        return { text: cleanInput, receipt: null };
      }
    }

    const settings = readTranslatorSettings(this.dataDir);
    const targetLanguage = this._targetLanguageFor(settings, convId, direction);

    // Track user input language even when passthrough (e.g. user wrote in English)
    if (direction === 'input' && req.trackLanguage !== false) {
      const det = detectLanguage(cleanInput);
      if (det && det !== 'und') {
        const threadKey = `antigravity:${convId}`;
        updateTranslatorState(this.dataDir, s => {
          const t = (s.threads[threadKey] ||= { initialLanguage: null, lastUserLanguage: null, messages: {} });
          t.lastUserLanguage = det;
          if (!t.initialLanguage) t.initialLanguage = det;
          t.updatedAt = new Date().toISOString();
        });
      }
    }

    if (this._isAlreadyInTarget(cleanInput, targetLanguage, direction)) {
      return { text: cleanInput, receipt: null };
    }

    const route = await this._resolveRouteOrThrow(settings);
    if (forceRetry) this.cooldown.delete(targetLanguage, cleanInput);

    const key = this._cacheKey(convId, direction, cleanInput, targetLanguage, route, settings);
    const directHit = this.historyIndex.getByKey(key);
    if (directHit && !forceRetry && hasTargetLanguage(directHit.translated, targetLanguage)) {
      this.economics?.recordTranslatorCacheHit?.({
        model: directHit.model || route.model,
        direction: direction === 'input' ? 'user->agent' : 'agent->user',
        threadId: `antigravity:${convId}`
      });
      return toOutcome(directHit);
    }
    if (direction === 'output' && !forceRetry) {
      const fallbackHit = this.historyIndex.getOutputFallback(targetLanguage, cleanInput);
      if (fallbackHit && hasTargetLanguage(fallbackHit.translated, targetLanguage)) {
        this.economics?.recordTranslatorCacheHit?.({
          model: fallbackHit.model || route.model,
          direction: 'agent->user',
          threadId: `antigravity:${convId}`
        });
        return toOutcome(fallbackHit);
      }
    }

    if (direction === 'output' && !forceRetry) {
      const circuitKey = `${route.connectionId || route.connection?.id || 'default'}:${route.model}`;
      const gate = this.breaker.checkOutputAllowed(circuitKey);
      if (!gate.allowed) {
        throw new Error('Translator unavailable (fast-fail safeguard). Showing original reply.');
      }
    }

    const queued = direction === 'output' && nonBlocking && !forceRetry;
    const task = this._runDeduplicated(
      { cleanInput, direction, convId, targetLanguage, key, route, settings, agentModel, onActivity },
      queued
    );
    return await raceNonBlocking(nonBlocking, forceRetry, direction, task, cleanInput);
  }

  async handleDisplayBatch(req) {
    if (typeof req.activeConversationId === 'string' && req.activeConversationId.trim()) {
      this.priorityQueue.setActiveConversation(req.activeConversationId.trim());
    }
    const items = Array.isArray(req.items) ? req.items : [];
    const settings = readTranslatorSettings(this.dataDir);
    const batchTranslatorState = items.some(it => it && it.kind !== 'user') ? readTranslatorState(this.dataDir) : null;
    let route = null;
    let routeError = null;
    try {
      route = await this._resolveRouteOrThrow(settings);
    } catch (err) {
      routeError = err instanceof Error ? err.message : 'Translator unconfigured.';
    }

    const results = items.map(item => {
      if (!item || typeof item !== 'object') return { id: '', status: 'passthrough', text: '' };
      const itemId = String(item.id ?? '');
      const rawText = typeof item.text === 'string' ? item.text : '';
      const convId = String(item.conversationId || 'default').trim() || 'default';

      if (item.kind === 'user') {
        const original = this.historyIndex.getUserOriginal(convId, rawText);
        return original !== undefined
          ? { id: itemId, status: 'hit', text: original }
          : { id: itemId, status: 'passthrough', text: rawText };
      }

      if (!rawText.trim()) return { id: itemId, status: 'passthrough', text: rawText };
      if (item.agentModel) {
        this._threadRecord(convId).model = String(item.agentModel);
        this.activeModel = String(item.agentModel);
      }

      const targetLanguage = this._targetLanguageFor(settings, convId, 'output', batchTranslatorState);
      const cleanInput = stripTranslationIndicators(rawText);
      if (this._isAlreadyInTarget(cleanInput, targetLanguage, 'output')) {
        return { id: itemId, status: 'passthrough', text: rawText };
      }
      if (!route) {
        return { id: itemId, status: 'failed', reason: routeError || 'Translator unconfigured.', partial: false };
      }

      const key = this._cacheKey(convId, 'output', cleanInput, targetLanguage, route, settings);
      const cached = this.historyIndex.getByKey(key) ?? this.historyIndex.getOutputFallback(targetLanguage, cleanInput);
      if (cached) {
        const out = toOutcome(cached);
        return { id: itemId, status: 'hit', text: out.text, receipt: out.receipt };
      }

      const circuitKey = `${route.connectionId || route.connection?.id || 'default'}:${route.model}`;
      const gate = this.breaker.checkOutputAllowed(circuitKey);
      if (!gate.allowed) {
        return {
          id: itemId,
          status: 'failed',
          reason: 'Translator unavailable (fast-fail safeguard). Showing original reply.',
          partial: false
        };
      }
      const cd = this.cooldown.get(targetLanguage, cleanInput);
      if (cd) {
        return { id: itemId, status: 'failed', reason: cd.reason, partial: cd.partial };
      }

      this.pushTargets.register(key, {
        conversationId: convId,
        stepKey: typeof item.stepKey === 'string' && item.stepKey ? item.stepKey : itemId,
        originalText: rawText
      });
      if (!this.inflight.has(key)) {
        void this._runDeduplicated(
          {
            cleanInput,
            direction: 'output',
            convId,
            targetLanguage,
            key,
            route,
            settings,
            agentModel: typeof item.agentModel === 'string' ? item.agentModel : ''
          },
          true
        ).catch(() => undefined);
      }
      return { id: itemId, status: 'pending' };
    });

    return { results };
  }

  _recordGeneratorUsage(req) {
    const convId = String(req.conversationId || 'default').trim() || 'default';
    const calls = Array.isArray(req.calls) ? req.calls : [];
    if (!calls.length || !this.economics) return;

    const settings = readTranslatorSettings(this.dataDir);
    const meta = this._threadRecord(convId);
    const threadKey = `antigravity:${convId}`;
    const tState = readTranslatorState(this.dataDir);

    for (const call of calls) {
      const callId = String(call?.callId || '').trim();
      if (!callId || this.seenGenIds.has(callId)) continue;
      this.seenGenIds.add(callId);
      if (this.seenGenIds.size > MAX_SEEN_GEN_IDS) {
        this.seenGenIds.delete(this.seenGenIds.values().next().value);
      }
      const inTok = Math.max(0, Number(call.inputTokens || 0));
      const cacheRead = Math.max(0, Number(call.cacheReadTokens || 0));
      const cacheWrite = Math.max(0, Number(call.cacheWriteTokens || 0));
      const outTok = Math.max(0, Number(call.outputTokens || 0));
      if (!inTok && !cacheRead && !outTok) continue;

      const model = String(call.responseModel || call.model || meta.model || this.activeModel || 'gemini-4-argon').trim();
      this.activeModel = model;
      this.economics.noteActiveCodexRequest?.({ model });

      const userOrig = meta.lastUserOriginal || '';
      const userTrans = meta.lastUserTranslated || userOrig;
      const replyEn = meta.lastReplyEn || '';
      const replyNative = meta.lastReplyNative || replyEn;

      const turnContext = this.economics.prepareTurnContext({
        threadId: threadKey,
        rawRequestBody: {
          model,
          input: userOrig ? [{ role: 'user', content: userOrig }] : []
        },
        translatedRequestBody: {
          model,
          input: userTrans ? [{ role: 'user', content: userTrans }] : []
        },
        translatorState: tState
      });

      this.economics.recordTurn({
        threadId: threadKey,
        model,
        translatorModel: settings.model || 'gemini-3.1-flash-lite',
        turnContext,
        apiUsage: {
          prompt_tokens: inTok + cacheRead + cacheWrite,
          cached_tokens: cacheRead,
          cache_creation_input_tokens: cacheWrite,
          output_tokens: outTok
        },
        replyEnText: replyEn,
        replyNativeText: replyNative,
        translatorTokens: 0,
        translatorInputTokens: 0,
        translatorOutputTokens: 0,
        at: new Date().toISOString()
      });
    }
  }

  async handleBridgeAction(raw, runtime) {
    const req = raw && typeof raw === 'object' ? raw : {};
    const action = String(req.action || '');

    if (action === 'settings') {
      return this.buildRendererSettings();
    }
    if (action === 'translate') {
      const res = await this.translateForBridge(req, runtime?.onActivity);
      return req.receipt === true || req.nonBlocking === true ? res : res.text;
    }
    if (action === 'resolveDisplayBatch') {
      return await this.handleDisplayBatch(req);
    }
    if (action === 'displayUser') {
      const convId = String(req.conversationId || 'default').trim() || 'default';
      const txt = typeof req.text === 'string' ? req.text : '';
      return this.historyIndex.getUserOriginal(convId, txt) ?? txt;
    }
    if (action === 'activeConversation') {
      if (typeof req.conversationId === 'string') {
        this.priorityQueue.setActiveConversation(req.conversationId);
      }
      return true;
    }
    if (action === 'activeModel') {
      const m = typeof req.model === 'string' ? req.model.trim() : '';
      if (m) {
        this.activeModel = m;
        this.economics?.noteActiveCodexRequest?.({ model: m });
      }
      return true;
    }
    if (action === 'nativeModels') {
      if (Array.isArray(req.models)) this.nativeModels = req.models.slice(0, 100);
      return true;
    }
    if (action === 'generatorUsage') {
      this._recordGeneratorUsage(req);
      return true;
    }
    if (action === 'usage') {
      if (typeof req.model === 'string' && req.model.trim()) {
        this.activeModel = req.model.trim();
        this.economics?.noteActiveCodexRequest?.({ model: this.activeModel });
      }
      return true;
    }
    if (action === 'outputError') {
      this.lastError = typeof req.error === 'string' ? req.error : 'Output translation error';
      return true;
    }
    return true;
  }

  clearHistory() {
    this.historyIndex.clear();
    this.breaker.clear();
    this.cooldown.clear();
    this.lastError = null;
    try {
      writeJSON(this.historyFile, { version: 1, updatedAt: new Date().toISOString(), records: [] });
    } catch {}
    return { cleared: true };
  }

  close() {
    this.stopAutoWatch();
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.threadMeta.clear();
    this.pushTargets.clear();
    this.inflight.clear();
    this.seenGenIds.clear();
    void this.attachment.detach().catch(() => undefined);
  }
}
