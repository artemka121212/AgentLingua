import path from 'node:path';

// Per-route health, rate-limit header parser, and cooldown-aware failover manager.
// Shared across Codex HTTP proxy, Antigravity CDP Native, and all multi-client routes.

const MIN_COOLDOWN_MS = 5_000;
const MAX_TPM_COOLDOWN_MS = 90_000;
const MAX_RPD_COOLDOWN_MS = 30 * 60_000;
const HARD_ERROR_COOLDOWN_MS = 10 * 60_000;
const CAPACITY_BASE_COOLDOWN_MS = 45_000;
const TRANSIENT_BASE_COOLDOWN_MS = 15_000;
const MAX_TRANSIENT_COOLDOWN_MS = 180_000;

export function makeRouteKey(connectionId, model, keyFingerprint = '') {
  const base = `${String(connectionId || 'default').trim()}::${String(model || '').trim()}`;
  return keyFingerprint ? `${base}::${String(keyFingerprint).trim()}` : base;
}

/**
 * Parses Go/Groq/OpenAI duration strings like "14m24s", "59.827s", "899.99ms", "24h0m0s", "1h2m3.5s".
 */
export function parseDurationToMs(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.round(raw * 1000);
  const str = String(raw).trim();
  if (!str) return null;
  if (/^\d+(?:\.\d+)?$/.test(str)) {
    const secs = Number(str);
    return Number.isFinite(secs) && secs > 0 ? Math.round(secs * 1000) : null;
  }
  let totalMs = 0;
  let matched = false;
  const re = /(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/gi;
  let m;
  while ((m = re.exec(str)) !== null) {
    matched = true;
    const val = Number(m[1]);
    const unit = m[2].toLowerCase();
    if (unit === 'ms') totalMs += val;
    else if (unit === 's') totalMs += val * 1000;
    else if (unit === 'm') totalMs += val * 60_000;
    else if (unit === 'h') totalMs += val * 3_600_000;
    else if (unit === 'd') totalMs += val * 86_400_000;
  }
  return matched && totalMs > 0 ? Math.round(totalMs) : null;
}

export function parseRetryAfterMs(headers) {
  if (!headers) return null;
  const get = name => {
    if (typeof headers.get === 'function') return headers.get(name);
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) return v;
    }
    return null;
  };
  const retryAfter = get('retry-after');
  if (retryAfter != null && String(retryAfter).trim()) {
    const clean = String(retryAfter).trim();
    if (/^\d+(?:\.\d+)?$/.test(clean)) {
      return Math.max(1000, Math.round(Number(clean) * 1000));
    }
    const asDate = Date.parse(clean);
    if (Number.isFinite(asDate)) {
      const delta = asDate - Date.now();
      if (delta > 0) return delta;
    }
  }
  const resetReq = parseDurationToMs(get('x-ratelimit-reset-requests'));
  const resetTok = parseDurationToMs(get('x-ratelimit-reset-tokens'));
  const remReqRaw = get('x-ratelimit-remaining-requests');
  const remTokRaw = get('x-ratelimit-remaining-tokens');
  const remReq = remReqRaw !== null && remReqRaw !== '' ? Number(remReqRaw) : null;
  const remTok = remTokRaw !== null && remTokRaw !== '' ? Number(remTokRaw) : null;
  if (remReq === 0 && resetReq) return resetReq;
  if (remTok !== null && remTok < 400 && resetTok) return resetTok;
  return resetTok || resetReq || null;
}

export function extractRateLimitHeaders(headers) {
  if (!headers) return {};
  const get = name => {
    if (typeof headers.get === 'function') return headers.get(name);
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) return v;
    }
    return null;
  };
  const num = val => (val !== null && val !== undefined && val !== '' && Number.isFinite(Number(val)) ? Number(val) : null);
  return {
    retryAfterMs: parseRetryAfterMs(headers),
    limitRequests: num(get('x-ratelimit-limit-requests')),
    remainingRequests: num(get('x-ratelimit-remaining-requests')),
    resetRequestsMs: parseDurationToMs(get('x-ratelimit-reset-requests')),
    limitTokens: num(get('x-ratelimit-limit-tokens')),
    remainingTokens: num(get('x-ratelimit-remaining-tokens')),
    resetTokensMs: parseDurationToMs(get('x-ratelimit-reset-tokens'))
  };
}

export function classifyProviderError({ name = '', status = 0, errorBody = '', responseBody = '', message = '', headers = null } = {}) {
  const rawBody = String(errorBody || responseBody || '');
  const combined = `${String(message || '')} ${rawBody}`.trim();
  const lower = combined.toLowerCase();
  const rl = extractRateLimitHeaders(headers);

  // Extract "try again in 14m24s" / "try again in 899ms" / Google AI retryDelay: "30s" / "Please retry in 30s" hints
  const bodyRetryMatch = /try again in\s+([0-9.]+(?:ms|s|m|h|d)(?:[0-9.]+(?:ms|s|m|h|d))*)/i.exec(combined);
  const googleRetryMatch =
    /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i.exec(rawBody) ||
    /Please retry in\s+(\d+(?:\.\d+)?)s/i.exec(rawBody);
  const bodyRetryMs = bodyRetryMatch
    ? parseDurationToMs(bodyRetryMatch[1])
    : googleRetryMatch
      ? Math.ceil(Number(googleRetryMatch[1]) * 1000) + 1000
      : null;
  const hintMs = rl.retryAfterMs || bodyRetryMs || null;

  if (
    status === 401 ||
    status === 402 ||
    status === 403 ||
    status === 404 ||
    /translator_http_(?:401|402|403|404)\b/.test(lower) ||
    (status === 400 && /api_key_invalid|api key not valid/i.test(lower))
  ) {
    return {
      kind: status === 402 || /translator_http_402\b/.test(lower) ? 'payment_required' : 'auth_or_missing',
      invalidKey: status === 401 || status === 403 || /api_key_invalid|api key not valid/i.test(lower),
      cooldownMs: HARD_ERROR_COOLDOWN_MS,
      reason: status === 402 || /translator_http_402\b/.test(lower) ? 'HTTP 402 insufficient credits' : `HTTP ${status || lower.match(/40[134]/)?.[0] || 400}`
    };
  }

  if (status === 429 || /translator_http_429|rate[_ -]?limit|quota|too many requests/i.test(lower)) {
    if (/provider capacity|overloaded|temporarily unavailable/i.test(lower)) {
      return {
        kind: 'capacity_overloaded',
        cooldownMs: Math.max(MIN_COOLDOWN_MS, Math.min(hintMs || CAPACITY_BASE_COOLDOWN_MS, 5 * 60_000)),
        reason: '429 provider capacity exhausted'
      };
    }
    const isDaily =
      /\b(?:rpd|tpd|per day|perday|generaterequestsperday|daily|insufficient_quota|exceeded your current quota)\b/i.test(lower) ||
      (rl.remainingRequests === 0 && rl.resetRequestsMs && rl.resetRequestsMs >= 5 * 60_000) ||
      (hintMs !== null && hintMs >= 5 * 60_000);
    if (isDaily) {
      return {
        kind: 'rpd_exhausted',
        cooldownMs: Math.max(60_000, Math.min(hintMs || 15 * 60_000, MAX_RPD_COOLDOWN_MS)),
        reason: '429 daily quota / RPD exhausted'
      };
    }
    return {
      kind: 'tpm_rpm_limit',
      cooldownMs: Math.max(MIN_COOLDOWN_MS, Math.min(hintMs || 20_000, MAX_TPM_COOLDOWN_MS)),
      reason: /\btpm|tokens per minute\b/i.test(lower) ? '429 TPM rate limit' : '429 rate limit'
    };
  }

  if (status === 400 || /translator_http_400\b/.test(lower)) {
    return {
      kind: 'bad_request',
      cooldownMs: 30_000,
      reason: 'HTTP 400 bad request'
    };
  }

  if (status >= 500 || /translator_http_5\d\d|timeout|aborted|fetch failed|econn|enotfound|socket/i.test(lower)) {
    const isTimeoutErr =
      String(name || '') === 'TimeoutError' ||
      /aborted due to timeout|\btimeout\b|etimedout/i.test(lower);
    return {
      kind: 'transient_outage',
      cooldownMs: isTimeoutErr ? 60_000 : TRANSIENT_BASE_COOLDOWN_MS,
      reason: status >= 500 ? `HTTP ${status}` : message?.slice(0, 80) || 'network/timeout error'
    };
  }

  // Local validation failures (invalid_json, literal_integrity, wrong_language):
  // do not place the provider in a long outage cooldown after a single hiccup.
  if (/invalid_json|literal_integrity|unexpected_literal|wrong_language|empty_translation|invalid_part_count/.test(lower)) {
    return {
      kind: 'validation_error',
      cooldownMs: 0,
      reason: message?.slice(0, 80) || 'validation error'
    };
  }

  return {
    kind: 'unknown_error',
    cooldownMs: TRANSIENT_BASE_COOLDOWN_MS,
    reason: message?.slice(0, 80) || 'error'
  };
}

export class RouteHealthManager {
  constructor({ nowFn = () => Date.now() } = {}) {
    this.routes = new Map();
    this.nowFn = typeof nowFn === 'function' ? nowFn : () => Date.now();
  }

  now() {
    return Number(this.nowFn());
  }

  _ensure(key) {
    let rec = this.routes.get(key);
    if (!rec) {
      rec = {
        key,
        cooldownUntil: 0,
        consecutiveFailures: 0,
        successCount: 0,
        errorCount: 0,
        lastErrorKind: null,
        lastErrorReason: null,
        lastErrorAt: null,
        lastSuccessAt: null,
        lastLatencyMs: null,
        remainingRequests: null,
        remainingTokens: null,
        limitRequests: null,
        limitTokens: null,
        requestsResetAt: 0,
        tokensResetAt: 0
      };
      this.routes.set(key, rec);
    }
    return rec;
  }

  isCoolingDown(key, nowMs = this.now()) {
    const rec = this.routes.get(key);
    if (!rec) return false;
    if (rec.cooldownUntil > nowMs) return true;
    return false;
  }

  getCooldownRemainingMs(key, nowMs = this.now()) {
    const rec = this.routes.get(key);
    if (!rec || rec.cooldownUntil <= nowMs) return 0;
    return rec.cooldownUntil - nowMs;
  }

  /**
   * Orders routeChain by priority:
   * 1) Healthy routes with sufficient TPM headroom (in user priority order)
   * 2) Healthy routes whose live TPM bucket looks tight for estimatedTokens
   * 3) Cooled-down routes sorted by earliest expiry (excluded from `available` until expiry)
   */
  orderRoutes(routeChain, nowMs = this.now(), { estimatedTokens = 0 } = {}) {
    const healthy = [];
    const tightTpm = [];
    const cooling = [];
    const neededTokens = Number.isFinite(estimatedTokens) && estimatedTokens > 0 ? Math.ceil(estimatedTokens * 1.25) : 0;
    for (const entry of Array.isArray(routeChain) ? routeChain : []) {
      const baseKey = makeRouteKey(entry.connection?.id || entry.connectionId, entry.model);
      const scopedKey = entry.keyFingerprint
        ? makeRouteKey(entry.connection?.id || entry.connectionId, entry.model, entry.keyFingerprint)
        : baseKey;
      const rec = this.routes.get(scopedKey) || (scopedKey !== baseKey ? this.routes.get(baseKey) : null);
      if (rec && rec.cooldownUntil > nowMs) {
        cooling.push({ entry, cooldownUntil: rec.cooldownUntil });
      } else if (
        rec &&
        neededTokens > 0 &&
        rec.remainingTokens !== null &&
        rec.tokensResetAt > nowMs &&
        rec.remainingTokens < neededTokens
      ) {
        tightTpm.push({ entry, remainingTokens: rec.remainingTokens });
      } else {
        healthy.push(entry);
      }
    }
    tightTpm.sort((a, b) => b.remainingTokens - a.remainingTokens);
    cooling.sort((a, b) => a.cooldownUntil - b.cooldownUntil);
    const available = [...healthy, ...tightTpm.map(t => t.entry)];
    const coolingEntries = cooling.map(c => c.entry);
    const nextRetryAfterMs = cooling.length > 0 ? Math.max(0, cooling[0].cooldownUntil - nowMs) : 0;
    return {
      ordered: [...available, ...coolingEntries],
      available,
      cooling: coolingEntries,
      healthyCount: healthy.length,
      tightTpmCount: tightTpm.length,
      coolingCount: cooling.length,
      nextRetryAfterMs
    };
  }

  recordSuccess(key, { latencyMs = null, headers = null } = {}, nowMs = this.now()) {
    const rec = this._ensure(key);
    rec.consecutiveFailures = 0;
    rec.cooldownUntil = 0;
    rec.lastErrorKind = null;
    rec.lastErrorReason = null;
    rec.successCount++;
    rec.lastSuccessAt = new Date(nowMs).toISOString();
    if (Number.isFinite(latencyMs) && latencyMs >= 0) {
      rec.lastLatencyMs = Math.round(latencyMs);
    }

    // Proactive rate-limit awareness: if provider signals 0 remaining requests on HTTP 200,
    // cool down immediately before the next request hits 429.
    const rl = extractRateLimitHeaders(headers);
    if (rl.limitRequests !== null) rec.limitRequests = rl.limitRequests;
    if (rl.remainingRequests !== null) {
      rec.remainingRequests = rl.remainingRequests;
      rec.requestsResetAt = rl.resetRequestsMs ? nowMs + rl.resetRequestsMs : nowMs + 60 * 60_000;
    }
    if (rl.limitTokens !== null) rec.limitTokens = rl.limitTokens;
    if (rl.remainingTokens !== null) {
      rec.remainingTokens = rl.remainingTokens;
      rec.tokensResetAt = rl.resetTokensMs ? nowMs + rl.resetTokensMs : nowMs + 60_000;
    }

    if (rl.remainingRequests === 0) {
      const cd = Math.max(30_000, Math.min(rl.resetRequestsMs || 10 * 60_000, MAX_RPD_COOLDOWN_MS));
      rec.cooldownUntil = nowMs + cd;
      rec.lastErrorKind = 'proactive_rpd_zero';
      rec.lastErrorReason = '0 requests remaining (proactive cooldown)';
    } else if (rl.remainingTokens !== null && rl.limitTokens !== null && rl.remainingTokens < 350 && rl.resetTokensMs) {
      const cd = Math.max(MIN_COOLDOWN_MS, Math.min(rl.resetTokensMs, MAX_TPM_COOLDOWN_MS));
      rec.cooldownUntil = nowMs + cd;
      rec.lastErrorKind = 'proactive_tpm_low';
      rec.lastErrorReason = `Low token bucket (${rl.remainingTokens}/${rl.limitTokens} TPM)`;
    }
    return rec;
  }

  recordFailure(key, errorOrInfo, nowMs = this.now()) {
    const rec = this._ensure(key);
    rec.consecutiveFailures++;
    rec.errorCount++;
    rec.lastErrorAt = new Date(nowMs).toISOString();

    const info =
      errorOrInfo instanceof Error
        ? {
            name: errorOrInfo.name || '',
            status: Number(errorOrInfo.status || 0),
            errorBody: errorOrInfo.errorBody || errorOrInfo.responseBody || '',
            message: errorOrInfo.message || '',
            headers: errorOrInfo.headers || null
          }
        : errorOrInfo || {};

    const rl = extractRateLimitHeaders(info.headers);
    if (rl.limitRequests !== null) rec.limitRequests = rl.limitRequests;
    if (rl.remainingRequests !== null) {
      rec.remainingRequests = rl.remainingRequests;
      rec.requestsResetAt = rl.resetRequestsMs ? nowMs + rl.resetRequestsMs : nowMs + 60 * 60_000;
    }
    if (rl.limitTokens !== null) rec.limitTokens = rl.limitTokens;
    if (rl.remainingTokens !== null) {
      rec.remainingTokens = rl.remainingTokens;
      rec.tokensResetAt = rl.resetTokensMs ? nowMs + rl.resetTokensMs : nowMs + 60_000;
    }

    const classified = classifyProviderError(info);
    rec.lastErrorKind = classified.kind;
    rec.lastErrorReason = classified.reason;

    if (classified.cooldownMs > 0) {
      let cd = classified.cooldownMs;
      if (classified.kind === 'transient_outage' || classified.kind === 'capacity_overloaded') {
        const mult = Math.min(4, Math.pow(2, Math.max(0, rec.consecutiveFailures - 1)));
        cd = Math.min(cd * mult, classified.kind === 'capacity_overloaded' ? 5 * 60_000 : MAX_TRANSIENT_COOLDOWN_MS);
      }
      rec.cooldownUntil = Math.max(rec.cooldownUntil, nowMs + cd);
    } else if (classified.kind === 'validation_error' && rec.consecutiveFailures >= 3) {
      // If a model fails JSON/placeholder validation 3 times consecutively, briefly cool it down so fallbacks take over.
      rec.cooldownUntil = Math.max(rec.cooldownUntil, nowMs + 30_000);
    }
    return { record: rec, classified };
  }

  getRouteStatus(key, nowMs = this.now()) {
    const rec = this.routes.get(key);
    if (!rec) {
      return {
        key,
        status: 'ready',
        cooldownRemainingMs: 0,
        consecutiveFailures: 0,
        successCount: 0,
        errorCount: 0,
        lastErrorKind: null,
        lastErrorReason: null,
        lastLatencyMs: null,
        remainingRequests: null,
        remainingTokens: null
      };
    }
    const remainingMs = rec.cooldownUntil > nowMs ? rec.cooldownUntil - nowMs : 0;
    const activeRemainingRequests =
      rec.remainingRequests !== null && (!rec.requestsResetAt || nowMs < rec.requestsResetAt) ? rec.remainingRequests : null;
    const activeRemainingTokens =
      rec.remainingTokens !== null && (!rec.tokensResetAt || nowMs < rec.tokensResetAt) ? rec.remainingTokens : null;
    return {
      key,
      status: remainingMs > 0 ? 'cooldown' : rec.successCount > 0 ? 'healthy' : 'ready',
      cooldownRemainingMs: remainingMs,
      cooldownUntil: remainingMs > 0 ? new Date(rec.cooldownUntil).toISOString() : null,
      consecutiveFailures: rec.consecutiveFailures,
      successCount: rec.successCount,
      errorCount: rec.errorCount,
      lastErrorKind: rec.lastErrorKind,
      lastErrorReason: rec.lastErrorReason,
      lastErrorAt: rec.lastErrorAt,
      lastSuccessAt: rec.lastSuccessAt,
      lastLatencyMs: rec.lastLatencyMs,
      remainingRequests: activeRemainingRequests,
      remainingTokens: activeRemainingTokens,
      limitRequests: rec.limitRequests,
      limitTokens: rec.limitTokens
    };
  }

  getChainReport(routeChain = [], nowMs = this.now()) {
    const items = [];
    for (let i = 0; i < routeChain.length; i++) {
      const r = routeChain[i];
      const connId = r.connectionId || r.connection?.id || 'default';
      const key = makeRouteKey(connId, r.model);
      const st = this.getRouteStatus(key, nowMs);
      items.push({
        priority: i,
        role: i === 0 ? 'primary' : `fallback_${i}`,
        connectionId: connId,
        connectionName: r.connection?.name || r.connectionName || connId,
        kind: r.connection?.kind || r.kind || '',
        model: r.model || '',
        effort: r.effort || '',
        ...st
      });
    }
    const available = items.find(it => it.status !== 'cooldown') || null;
    const allCoolingDown = items.length > 0 && !available;
    const nextRetryAfterMs = allCoolingDown
      ? Math.min(...items.map(it => Number(it.cooldownRemainingMs || 0)).filter(ms => ms > 0))
      : 0;
    const effective = available || items[0] || null;
    return {
      allCoolingDown,
      nextRetryAfterMs: Number.isFinite(nextRetryAfterMs) ? nextRetryAfterMs : 0,
      effectiveRoute: effective
        ? {
            priority: effective.priority,
            role: effective.role,
            connectionId: effective.connectionId,
            connectionName: effective.connectionName,
            model: effective.model,
            status: effective.status,
            cooldownRemainingMs: effective.cooldownRemainingMs || 0
          }
        : null,
      routes: items
    };
  }

  resetRoute(key) {
    this.routes.delete(key);
  }

  resetAll() {
    this.routes.clear();
  }
}

export const defaultRouteHealth = new RouteHealthManager();

const healthByDataDir = new Map();

export function getRouteHealthManager(dataDir = '') {
  if (!dataDir) return defaultRouteHealth;
  const resolved = path.resolve(String(dataDir));
  let mgr = healthByDataDir.get(resolved);
  if (!mgr) {
    mgr = new RouteHealthManager();
    healthByDataDir.set(resolved, mgr);
  }
  return mgr;
}
