import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { jsonRead, writeJSON, normalizeURL, isFreeModelMeta, isMultiModelPaidRouterUrl } from './core/lib.mjs';
import { ProtocolError } from './core/protocol.mjs';
import {
  readTranslatorSettings,
  saveTranslatorSettings,
  sanitizePublicTranslatorSettings,
  readProtectedTranslatorSecret,
  hasStoredCustomApiKey,
  hasStoredBackupApiKey,
  readTranslatorState,
  isCompactionRequest,
  isAutoReviewRequest,
  isAutonomousOrcaDispatch,
  isAutonomousAgentRequest,
  isInternalHelperRequest,
  isTranslatorSelfCall,
  getGoogleAiModelStats,
  getGlobalTranslationCacheStats,
  clearGlobalTranslationCache,
  flushGlobalTranslationCache,
  translateText,
  translateRequestInput,
  translateResponsesSseStream,
  translateResponsesJsonOutput,
  translateChatCompletionsRequest,
  translateChatCompletionsSseStream,
  translateChatCompletionsJsonOutput,
  translateAnthropicMessagesRequest,
  translateAnthropicMessagesSseStream,
  translateAnthropicMessagesJsonOutput
} from './core/translator.mjs';
import { TokenEconomicsEngine, countTokens } from './core/economics.mjs';
import { executeAntigravityGatewayAction, syncAntigravityOutputRule, defaultGeminiDir } from './core/antigravity.mjs';
import { readAntigravityAuth, stripAntigravityPrefix } from './core/antigravity-direct.mjs';
import { getRouteHealthManager } from './core/route-health.mjs';
import { createUpdateController } from './core/updater.mjs';
import { NativeCdpBridge } from './native/index.mjs';
import { createDashboardController } from './dashboard.mjs';

const srcDir = path.dirname(fileURLToPath(import.meta.url));
export const traRoot = path.resolve(srcDir, '..');
export const DEFAULT_BRIDGE_PORT = 24131;

export function defaultBridgeDataDir() {
  return process.env.TRA_DATA_DIR ? path.resolve(process.env.TRA_DATA_DIR) : path.join(traRoot, '.local');
}

function readRequestBuffer(req, maxBytes = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        reject(new ProtocolError('Request body too large', 413));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function decodeRequestBuffer(rawBuf, contentEncoding = '') {
  if (!rawBuf || rawBuf.length === 0) return '';
  const enc = String(contentEncoding || '').toLowerCase().trim();
  const isZstdMagic =
    rawBuf.length >= 4 &&
    rawBuf[0] === 0x28 &&
    rawBuf[1] === 0xb5 &&
    rawBuf[2] === 0x2f &&
    rawBuf[3] === 0xfd;
  if (enc === 'zstd' || isZstdMagic) return zlib.zstdDecompressSync(rawBuf).toString('utf8');
  if (enc === 'gzip' || (rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b)) return zlib.gunzipSync(rawBuf).toString('utf8');
  if (enc === 'br') return zlib.brotliDecompressSync(rawBuf).toString('utf8');
  if (enc === 'deflate') return zlib.inflateSync(rawBuf).toString('utf8');
  return rawBuf.toString('utf8');
}

function buildForwardHeaders(reqHeaders) {
  const out = {};
  const skip = new Set([
    'host',
    'connection',
    'content-length',
    'transfer-encoding',
    'content-encoding',
    'accept-encoding',
    'upgrade',
    'sec-websocket-key',
    'sec-websocket-version',
    'sec-websocket-extensions',
    'sec-websocket-protocol'
  ]);
  for (const [k, v] of Object.entries(reqHeaders || {})) {
    if (v === undefined || skip.has(k.toLowerCase())) continue;
    out[k] = v;
  }
  return out;
}

export const ANTIGRAVITY_DIRECT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.8-flash-low',
  'gemini-3.8-flash-medium',
  'gemini-3.8-flash-high',
  'gemini-3-flash'
];

export function createTranslatorBridge({
  bridgeDir = defaultBridgeDataDir(),
  codexHome = path.join(os.homedir(), '.codex'),
  translatorMode = null, // 'antigravity_direct' (default) | 'chat_completions' | 'responses' | 'anthropic' | 'omniroute'
  translatorBaseUrl = null,
  translatorApiKey = null,
  upstreamBaseUrl = null,
  authOverride = null,
  fetchImpl = fetch,
  autoSyncPricing = undefined,
  pricingSyncIntervalMs = undefined,
  pricingUrl = undefined,
  keyCodec = null,
  enableNativeAutoWatch = false,
  nativeAttachmentOptions = {},
  enableUpdateCheck = false,
  updateCheckOptions = {}
} = {}) {
  const dataDir = path.resolve(bridgeDir);
  const resolvedCodexHome = path.resolve(codexHome);
  fs.mkdirSync(dataDir, { recursive: true });

  const settingsFile = path.join(dataDir, 'translator.json');
  if (!fs.existsSync(settingsFile)) {
    saveTranslatorSettings(dataDir, {
      enabled: true,
      translateInput: true,
      connectionId: translatorMode === 'chat_completions' ? 'custom-openai' : 'antigravity-direct',
      model: 'gemini-3.5-flash-lite',
      effort: 'none',
      targetLanguage: 'ru',
      showIndicators: false,
      timeoutMs: 120000
    });
  } else {
    const existingSettings = readTranslatorSettings(dataDir);
    if (!existingSettings.connectionId || !existingSettings.model) {
      saveTranslatorSettings(dataDir, {
        connectionId: existingSettings.connectionId || 'antigravity-direct',
        model: existingSettings.model || 'gemini-3.5-flash-lite'
      });
    }
  }

  const tokenFile = path.join(dataDir, 'bridge-token.json');
  const existingTokenObj = jsonRead(tokenFile, null);
  const adminToken =
    typeof existingTokenObj?.adminToken === 'string' && existingTokenObj.adminToken.length >= 32
      ? existingTokenObj.adminToken
      : crypto.randomBytes(32).toString('hex');
  writeJSON(tokenFile, {
    adminToken,
    updatedAt: new Date().toISOString()
  });

  const economics = new TokenEconomicsEngine({ dataDir, codexHome: resolvedCodexHome });
  const routeHealth = getRouteHealthManager(dataDir);
  const nativeCdp = new NativeCdpBridge({
    dataDir,
    resolveRoute: settings => resolveTranslatorRoute(settings),
    economics,
    fetchImpl,
    attachmentOptions: nativeAttachmentOptions,
    autoWatch: Boolean(enableNativeAutoWatch)
  });

  const updater = createUpdateController({
    dataDir,
    traRoot,
    readSettings: () => readTranslatorSettings(dataDir),
    fetchImpl,
    autoCheck: Boolean(enableUpdateCheck),
    ...updateCheckOptions
  });

  const dashboard = createDashboardController({
    dataDir,
    codexHome: resolvedCodexHome,
    traRoot,
    adminToken,
    economics,
    nativeBridge: nativeCdp,
    updater,
    routeHealth,
    resolveRoute: settings => resolveTranslatorRoute(settings),
    fetchImpl,
    antigravityDirectModels: ANTIGRAVITY_DIRECT_MODELS,
    defaultPort: DEFAULT_BRIDGE_PORT,
    keyCodec,
    autoSyncPricing: autoSyncPricing !== undefined ? Boolean(autoSyncPricing) : !upstreamBaseUrl,
    pricingSyncIntervalMs,
    pricingUrl,
    readRequestBuffer,
    decodeRequestBuffer,
    onAntigravityChatAction: (action, payload = {}) =>
      executeAntigravityGatewayAction({
        action,
        payload,
        dataDir,
        resolveRoute: resolveTranslatorRoute,
        economics,
        fetchImpl
      })
  });
  dashboard.bootstrap();

  function buildSharedBridgeMeta(state, settings) {
    const pKeys = settings?.providerKeys && typeof settings.providerKeys === 'object' ? settings.providerKeys : {};
    const isGoogleKeyFormat = k => /^(?:AIza|AQ\.)/i.test(String(k || '').trim());
    const stateGoogleKeys = Object.values(state.connections || {})
      .filter(c => c?.kind === 'google_ai')
      .map(c => dashboard.resolveConnectionSecret(c, settings))
      .filter(Boolean);
    const encryptedBackupKey = dashboard.resolveGoogleBackupSecret ? dashboard.resolveGoogleBackupSecret(settings) : '';
    const googleProvKey = readProtectedTranslatorSecret(settings, 'provider', { connectionId: 'google-ai' });
    const googleProvKey2 = readProtectedTranslatorSecret(settings, 'provider', { connectionId: 'google-ai-2' });
    const primaryGoogleCandidate = readProtectedTranslatorSecret(settings, 'primary', {
      connectionId: settings.legacyKeyConnectionId || settings.connectionId || 'custom-openai',
      baseUrl: settings.customBaseUrl || ''
    });
    const googleFallbackKeys = [
      ...stateGoogleKeys,
      encryptedBackupKey,
      googleProvKey,
      googleProvKey2,
      isGoogleKeyFormat(primaryGoogleCandidate) ? primaryGoogleCandidate : '',
      process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || ''
    ]
      .map(k => String(k || '').trim())
      .filter((k, idx, arr) => k && arr.indexOf(k) === idx);
    const isLiveFetch = fetchImpl === fetch;
    return {
      isLiveFetch,
      pKeys,
      googleFallbackKeys,
      sharedBridgeMeta: {
        cacheDataDir: dataDir,
        codexHome: resolvedCodexHome,
        enableCascade: settings.enableCascade !== false && !translatorBaseUrl && isLiveFetch,
        googleFallbackKeys
      }
    };
  }

  function resolveSingleTranslatorRoute({ connId, rawModel, effort, state, settings, bridgeMeta = null }) {
    const stateConn = state.connections?.[connId] || null;
    const meta = bridgeMeta || buildSharedBridgeMeta(state, settings);
    const resolvedKind = translatorMode || stateConn?.kind || settings.customKind || '';

    if (!translatorBaseUrl && (connId === 'codex-backend' || resolvedKind === 'codex_backend')) {
      const cleanModel = String(rawModel || stateConn?.model || 'gpt-6-luna').trim() || 'gpt-6-luna';
      const baseURL = 'https://chatgpt.com/backend-api/codex/responses';
      return {
        connectionId: connId || 'codex-backend',
        connection: {
          ...meta.sharedBridgeMeta,
          id: connId || 'codex-backend',
          name: stateConn?.name || 'Codex Backend (GPT-6 Luna)',
          kind: 'codex_backend',
          baseURL,
          baseUrl: baseURL,
          model: cleanModel
        },
        apiKey: '',
        model: cleanModel,
        effort: 'none'
      };
    }

    if (
      translatorBaseUrl ||
      (connId !== 'antigravity-direct' &&
        (stateConn?.kind !== 'antigravity_direct') &&
        (settings.customBaseUrl || stateConn?.baseURL || stateConn?.baseUrl))
    ) {
      const kind = resolvedKind || 'chat_completions';
      const rawBase = translatorBaseUrl || stateConn?.baseURL || stateConn?.baseUrl || settings.customBaseUrl;
      let baseURL;
      if (kind === 'native_cli') {
        const clean = String(rawBase || 'cli://gemini').trim().replace(/\/+$/, '');
        baseURL = clean.startsWith('cli://') ? clean : `cli://${clean}`;
      } else if (kind === 'google_ai') {
        const clean = String(rawBase || 'https://generativelanguage.googleapis.com/v1beta')
          .trim()
          .replace(/\/+$/, '')
          .replace(/\/(v\d+(?:alpha|beta))\/v1$/i, '/$1');
        try {
          const u = new URL(clean);
          baseURL = !u.pathname || u.pathname === '/' ? `${clean}/v1beta` : clean;
        } catch {
          baseURL = clean;
        }
      } else {
        baseURL = normalizeURL(rawBase);
      }
      const primaryKey =
        kind === 'native_cli'
          ? ''
          : (translatorApiKey ??
              (stateConn
                ? dashboard.resolveConnectionSecret(stateConn, settings)
                : (readProtectedTranslatorSecret(settings, 'provider', { connectionId: connId }) ||
                   readProtectedTranslatorSecret(settings, 'primary', { connectionId: connId, baseUrl: baseURL }))));
      const apiKeys =
        kind === 'google_ai'
          ? [primaryKey, ...meta.googleFallbackKeys].filter((k, idx, arr) => k && arr.indexOf(k) === idx)
          : undefined;
      const resolvedKey = kind === 'google_ai' ? (apiKeys?.[0] || primaryKey) : primaryKey;
      const cleanModel = kind === 'google_ai' ? stripAntigravityPrefix(rawModel || 'gemini-3.1-flash-lite') : rawModel;
      return {
        connectionId: connId,
        connection: {
          ...meta.sharedBridgeMeta,
          id: connId,
          name: stateConn?.name || (kind === 'google_ai' ? 'Google AI (Gemini API)' : 'Custom OpenAI-Compatible Endpoint'),
          kind,
          baseURL,
          baseUrl: baseURL,
          model: cleanModel,
          ...(apiKeys ? { apiKeys } : {}),
          rotateModels: !translatorBaseUrl && settings.rotateModels !== false && meta.isLiveFetch && !(Array.isArray(settings.fallbackRoutes) && settings.fallbackRoutes.length > 0),
          ...(Array.isArray(settings.rotationModels) && settings.rotationModels.length
            ? { rotationModels: settings.rotationModels }
            : {})
        },
        apiKey: resolvedKey,
        ...(apiKeys ? { apiKeys } : {}),
        model: cleanModel,
        effort: typeof effort === 'string' ? effort : stateConn?.effort || ''
      };
    }

    const cleanModel = stripAntigravityPrefix(rawModel);
    return {
      connectionId: 'antigravity-direct',
      connection: {
        ...meta.sharedBridgeMeta,
        id: 'antigravity-direct',
        name: 'Antigravity Direct (Cloud Code · Zero OmniRoute)',
        kind: 'antigravity_direct',
        dataDir,
        authOverride,
        model: cleanModel
      },
      apiKey: '',
      model: cleanModel,
      effort: 'none'
    };
  }

  async function resolveTranslatorRoute(settings = readTranslatorSettings(dataDir)) {
    const state = dashboard.loadState();
    const bridgeMeta = buildSharedBridgeMeta(state, settings);
    const connId = settings.connectionId || state.selected || 'antigravity-direct';
    const stateConn = state.connections?.[connId] || null;
    const rawModel = settings.model || stateConn?.model || 'gemini-3.5-flash-lite';
    const primary = resolveSingleTranslatorRoute({
      connId,
      rawModel,
      effort: settings.effort,
      state,
      settings,
      bridgeMeta
    });
    const fallbackRoutes = [];
    const seen = new Set([`${primary.connectionId}:${primary.model}`]);
    for (const fb of Array.isArray(settings.fallbackRoutes) ? settings.fallbackRoutes : []) {
      const fbConnId = fb?.connectionId || connId;
      if (fbConnId !== 'antigravity-direct' && fbConnId !== 'codex-backend' && !state.connections?.[fbConnId]) continue;
      const fbConn = state.connections?.[fbConnId] || null;
      const fbModel = fb?.model || fbConn?.model || '';
      if (!fbModel) continue;
      const key = `${fbConnId}:${fbModel}`;
      if (seen.has(key)) continue;
      seen.add(key);
      fallbackRoutes.push(
        resolveSingleTranslatorRoute({
          connId: fbConnId,
          rawModel: fbModel,
          effort: typeof fb.effort === 'string' ? fb.effort : fbConn?.effort || '',
          state,
          settings,
          bridgeMeta
        })
      );
    }
    // Opt-in auto-fallback: only append additional configured connections when the user
    // explicitly opted into BOTH enableCascade and autoFallback.
    if (settings.autoFallback === true && settings.enableCascade !== false && !translatorBaseUrl) {
      const auth = readAntigravityAuth(dataDir);
      const hasAgyAuth = Boolean(auth?.refreshToken || auth?.accessToken || authOverride);
      const codexAuth = jsonRead(path.join(resolvedCodexHome, 'auth.json'), null);
      const hasCodexAuth = Boolean(codexAuth?.tokens?.access_token || codexAuth?.OPENAI_API_KEY);
      for (const [otherId, otherConn] of Object.entries(state.connections || {})) {
        if (!otherConn || otherId === connId) continue;
        if (otherConn.kind === 'antigravity_direct' && !hasAgyAuth) continue;
        if (otherConn.kind === 'codex_backend' && !hasCodexAuth) continue;
        const otherBase = otherConn.baseURL || otherConn.baseUrl || '';
        if (otherConn.kind !== 'antigravity_direct' && otherConn.kind !== 'codex_backend' && !otherBase) continue;
        const isPaidRouter = isMultiModelPaidRouterUrl(otherBase);
        const allowPaid = settings.allowPaidRouterModels === true;
        const otherModel =
          isPaidRouter && !allowPaid
            ? (otherConn.model && isFreeModelMeta(otherConn.model)
                ? otherConn.model
                : otherConn.models?.find(m => m.eligible && isFreeModelMeta(m))?.id || '')
            : otherConn.model || otherConn.models?.find(m => m.eligible)?.id || '';
        if (!otherModel) continue;
        const key = `${otherId}:${otherModel}`;
        if (seen.has(key)) continue;
        const resolved = resolveSingleTranslatorRoute({
          connId: otherId,
          rawModel: otherModel,
          effort: otherConn.effort || '',
          state,
          settings,
          bridgeMeta
        });
        const isLocal = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])/i.test(String(resolved.connection?.baseURL || ''));
        if (
          resolved.connection?.kind !== 'antigravity_direct' &&
          resolved.connection?.kind !== 'codex_backend' &&
          resolved.connection?.kind !== 'native_cli' &&
          !isLocal &&
          !resolved.apiKey
        ) {
          continue;
        }
        seen.add(key);
        fallbackRoutes.push(resolved);
      }
    }
    return { ...primary, fallbackRoutes };
  }

  function parseProxyRoute(pathname, search = '') {
    const normalizeApiSubPath = sub =>
      sub.match(/(\/(?:responses(?:\/compact)?|chat\/completions|messages(?:\/count_tokens)?|models))$/)?.[1] ||
      sub.replace(/^\/v1(?=\/|$)/, '') ||
      '/';

    let bypassTranslation = false;
    let effectivePath = pathname;
    if (pathname === '/raw' || pathname.startsWith('/raw/')) {
      bypassTranslation = true;
      effectivePath = pathname.slice('/raw'.length) || '/';
    }

    if (effectivePath === '/grok/v1' || effectivePath.startsWith('/grok/v1/')) {
      const subPath = effectivePath.slice('/grok/v1'.length) || '/';
      const apiSubPath = normalizeApiSubPath(subPath);
      return {
        routeKind: 'grok',
        bypassTranslation,
        upstreamFixedRoot: 'https://cli-chat-proxy.grok.com/v1',
        subPath,
        apiSubPath,
        subPathWithQuery: subPath + search,
        apiSubPathWithQuery: apiSubPath + search
      };
    }
    if (effectivePath === '/xai/v1' || effectivePath.startsWith('/xai/v1/')) {
      const subPath = effectivePath.slice('/xai/v1'.length) || '/';
      const apiSubPath = normalizeApiSubPath(subPath);
      return {
        routeKind: 'xai',
        bypassTranslation,
        upstreamFixedRoot: 'https://api.x.ai/v1',
        subPath,
        apiSubPath,
        subPathWithQuery: subPath + search,
        apiSubPathWithQuery: apiSubPath + search
      };
    }
    if (effectivePath === '/anthropic' || effectivePath.startsWith('/anthropic/')) {
      const subPath = effectivePath.slice('/anthropic'.length) || '/';
      const apiSubPath = normalizeApiSubPath(subPath);
      return {
        routeKind: 'anthropic',
        bypassTranslation,
        upstreamFixedRoot: 'https://api.anthropic.com',
        subPath,
        apiSubPath,
        subPathWithQuery: subPath + search,
        apiSubPathWithQuery: apiSubPath + search
      };
    }
    const upMatch = /^\/upstream\/([^/]+)(\/.*)?$/.exec(effectivePath);
    if (upMatch) {
      const host = upMatch[1];
      const bareHost = host.split(':')[0].toLowerCase();
      const validHost =
        /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(host) &&
        bareHost.includes('.') &&
        !/^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?|\[?fe80:|\[?fc|\[?fd)/i.test(
          bareHost
        );
      if (!validHost) {
        return { routeKind: 'forbidden', error: 'Forbidden upstream host' };
      }
      const subPath = upMatch[2] || '/';
      const apiSubPath = normalizeApiSubPath(subPath);
      return {
        routeKind: 'upstream',
        bypassTranslation,
        upstreamFixedRoot: `https://${host}`,
        subPath,
        apiSubPath,
        subPathWithQuery: subPath + search,
        apiSubPathWithQuery: apiSubPath + search
      };
    }
    for (const prefix of ['/codex/v1', '/openai/v1', '/v1']) {
      if (effectivePath === prefix || effectivePath.startsWith(prefix + '/')) {
        const subPath = effectivePath.slice(prefix.length) || '/';
        const apiSubPath = normalizeApiSubPath(subPath);
        return {
          routeKind: prefix === '/v1' ? 'default' : prefix.slice(1, -3),
          bypassTranslation,
          upstreamFixedRoot: null,
          subPath,
          apiSubPath,
          subPathWithQuery: subPath + search,
          apiSubPathWithQuery: apiSubPath + search
        };
      }
    }
    return null;
  }

  function resolveBaseUpstreamUrl(req, routeInfo) {
    if (upstreamBaseUrl) {
      return upstreamBaseUrl.replace(/\/+$/, '') + (routeInfo.apiSubPathWithQuery || routeInfo.subPathWithQuery);
    }
    if (routeInfo.upstreamFixedRoot) {
      return routeInfo.upstreamFixedRoot + routeInfo.subPathWithQuery;
    }
    const authHeader = String(req.headers.authorization || '');
    const accountId = req.headers['chatgpt-account-id'];
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!accountId && /^xai-/i.test(token)) {
      return 'https://api.x.ai/v1' + routeInfo.subPathWithQuery;
    }
    const isApiKeyAuth = !accountId && /^sk-(?:proj-|svcacct-|admin-|[A-Za-z0-9]{20,})/.test(token);
    const baseRoot = isApiKeyAuth ? 'https://api.openai.com/v1' : 'https://chatgpt.com/backend-api/codex';
    return baseRoot + routeInfo.subPathWithQuery;
  }

  async function dispatchAction(action, payload = {}) {
    if (
      action === 'antigravityTranslateInput' ||
      action === 'antigravityTranslateQuestions' ||
      action === 'antigravityTranslateOutput' ||
      action === 'antigravityGetLiveChat' ||
      action === 'antigravityRetranslateTurn'
    ) {
      return await executeAntigravityGatewayAction({
        action,
        payload,
        dataDir,
        resolveRoute: resolveTranslatorRoute,
        economics,
        fetchImpl
      });
    }

    if (action === 'nativeStatus') return nativeCdp.getStatus();
    if (action === 'nativeInspect') return await nativeCdp.inspect();
    if (action === 'nativeAttach') return await nativeCdp.attach();
    if (action === 'nativeDetach') return await nativeCdp.detach({ manual: payload?.manual !== false });
    if (action === 'nativeReconcile') return await nativeCdp.reconcile({ startup: Boolean(payload?.startup) });
    if (action === 'clearNativeHistory') return nativeCdp.clearHistory();
    if (action === 'clearCache') {
      clearGlobalTranslationCache(dataDir);
      return { cleared: true };
    }

    if (action === 'status') {
      const settings = readTranslatorSettings(dataDir);
      const state = readTranslatorState(dataDir);
      const auth = readAntigravityAuth(dataDir);
      return {
        enabled: settings.enabled,
        antigravityOutputMode: settings.antigravityOutputMode,
        antigravityAutoAttach: settings.antigravityAutoAttach !== false,
        connectionId: settings.connectionId || 'antigravity-direct',
        model: settings.model || 'gemini-3.5-flash-lite',
        targetLanguage: settings.targetLanguage,
        showIndicators: Boolean(settings.showIndicators),
        enableCascade: settings.enableCascade !== false,
        autoFallback: settings.autoFallback === true,
        hasCustomApiKey: hasStoredCustomApiKey(settings),
        hasCustomApiKey2: hasStoredBackupApiKey(settings),
        codexBackendReady: Boolean(
          (() => {
            const c = jsonRead(path.join(resolvedCodexHome, 'auth.json'), null);
            return c?.tokens?.access_token || c?.OPENAI_API_KEY;
          })()
        ),
        cacheStats: getGlobalTranslationCacheStats(dataDir),
        translatorModelStats: getGoogleAiModelStats(),
        antigravityDirectAuth: Boolean(auth?.refreshToken || auth?.accessToken),
        antigravityEmail: auth?.email || null,
        antigravityProjectId: auth?.projectId || null,
        availableModels: ANTIGRAVITY_DIRECT_MODELS,
        nativeCdp: nativeCdp.getStatus(),
        stats: state.stats || { userTranslatedCount: 0, agentTranslatedCount: 0 },
        status: state.status || { state: 'idle' }
      };
    }

    if (action === 'stats') {
      return economics.getDashboardData();
    }

    if (action === 'toggle') {
      const cur = readTranslatorSettings(dataDir);
      const saved = saveTranslatorSettings(dataDir, {
        enabled: typeof payload.enabled === 'boolean' ? payload.enabled : !cur.enabled
      });
      const isDefaultHostProfile =
        resolvedCodexHome === path.join(os.homedir(), '.codex') &&
        path.resolve(dataDir) === path.resolve(defaultBridgeDataDir());
      if (process.env.TRA_GEMINI_DIR || isDefaultHostProfile) {
        syncAntigravityOutputRule({
          geminiDir: defaultGeminiDir(),
          enabled: saved.enabled,
          outputMode: saved.antigravityOutputMode || 'native'
        });
      }
      nativeCdp.pushSettings();
      if (saved.enabled && saved.antigravityOutputMode === 'cdp_native' && saved.antigravityAutoAttach !== false) {
        void nativeCdp.reconcile({ startup: false }).catch(() => undefined);
      }
      return sanitizePublicTranslatorSettings(saved);
    }

    if (action === 'configure') {
      const saved = saveTranslatorSettings(dataDir, payload);
      const isDefaultHostProfile =
        resolvedCodexHome === path.join(os.homedir(), '.codex') &&
        path.resolve(dataDir) === path.resolve(defaultBridgeDataDir());
      if (process.env.TRA_GEMINI_DIR || isDefaultHostProfile) {
        syncAntigravityOutputRule({
          geminiDir: defaultGeminiDir(),
          enabled: saved.enabled,
          outputMode: saved.antigravityOutputMode || 'native'
        });
      }
      nativeCdp.pushSettings();
      if (typeof payload?.checkUpdates === 'boolean') {
        updater.syncEnabled();
      }
      if (saved.enabled && saved.antigravityOutputMode === 'cdp_native' && saved.antigravityAutoAttach !== false) {
        void nativeCdp.reconcile({ startup: false }).catch(() => undefined);
      }
      return sanitizePublicTranslatorSettings(saved);
    }

    if (action === 'translateText') {
      const route = await resolveTranslatorRoute();
      return await translateText({
        text: String(payload.text || ''),
        targetLanguage: String(payload.targetLanguage || 'en'),
        connection: route.connection,
        apiKey: route.apiKey,
        apiKeys: route.apiKeys,
        model: route.model,
        effort: route.effort,
        fallbackRoutes: route.fallbackRoutes || [],
        dataDir,
        routeHealth,
        fetchImpl
      });
    }

    if (action === 'clearTranslationCache') {
      clearGlobalTranslationCache(dataDir);
      return { cleared: true, cacheStats: getGlobalTranslationCacheStats(dataDir) };
    }

    if (action === 'routeHealth') {
      const route = await resolveTranslatorRoute();
      const chain = route ? [route, ...(route.fallbackRoutes || [])] : [];
      return routeHealth.getChainReport(chain);
    }

    if (action === 'resetRouteHealth') {
      if (payload?.key) routeHealth.resetRoute(String(payload.key));
      else routeHealth.resetAll();
      const route = await resolveTranslatorRoute();
      const chain = route ? [route, ...(route.fallbackRoutes || [])] : [];
      return routeHealth.getChainReport(chain);
    }

    if (action === 'checkUpdate') {
      return await updater.check({
        force: Boolean(payload?.force),
        notify: payload?.notify !== false,
        forceNotify: Boolean(payload?.forceNotify)
      });
    }

    if (action === 'dismissUpdate') {
      return updater.dismiss(payload?.updateId || payload?.id, {
        permanent: payload?.permanent !== false
      });
    }

    if (action === 'previewUpdatePopup') {
      return updater.previewPopup({ targetLanguage: payload?.targetLanguage || null });
    }

    if (action === 'updateStatus') {
      return updater.getStatus();
    }

    throw new Error(`Unsupported bridge action: ${action}`);
  }

  async function handleHttpRequest(req, res) {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;

    if (
      String(req.headers?.upgrade || '').toLowerCase() === 'websocket' ||
      (req.method === 'GET' && /^\/(?:raw\/)?(?:(?:grok|xai)\/)?v1\/responses$/.test(pathname))
    ) {
      // Codex 0.167+ only triggers HTTP SSE fallback on 426 Upgrade Required (405 causes 5x WebSocket retries and failure).
      res.writeHead(426, { 'content-type': 'application/json; charset=utf-8', connection: 'close' });
      res.end(JSON.stringify({ detail: 'Upgrade Required' }));
      return true;
    }

    if (req.method === 'GET' && (pathname === '/health' || pathname === '/status')) {
      if (urlObj.searchParams.get('lite') === '1') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, app: 'tra-translator', pid: process.pid }));
        return true;
      }
      const settings = readTranslatorSettings(dataDir);
      const state = readTranslatorState(dataDir);
      const auth = readAntigravityAuth(dataDir);
      const resolvedRoute = await resolveTranslatorRoute(settings).catch(() => null);
      const healthChain = resolvedRoute ? [resolvedRoute, ...(resolvedRoute.fallbackRoutes || [])] : [];
      const routeHealthReport = routeHealth.getChainReport(healthChain);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          app: 'tra-translator',
          pid: process.pid,
          mode: settings.connectionId || 'antigravity-direct',
          antigravityOutputMode: settings.antigravityOutputMode || 'native',
          translatorEnabled: Boolean(settings.enabled),
          activeModel: settings.model || 'gemini-3.5-flash-lite',
          enableCascade: settings.enableCascade !== false,
          codexBackendReady: Boolean(
            (() => {
              const c = jsonRead(path.join(resolvedCodexHome, 'auth.json'), null);
              return c?.tokens?.access_token || c?.OPENAI_API_KEY;
            })()
          ),
          cacheStats: getGlobalTranslationCacheStats(dataDir),
          effectiveRoute: routeHealthReport.effectiveRoute,
          routeHealth: routeHealthReport.routes,
          googleAiModelStats: getGoogleAiModelStats(),
          targetLanguage: settings.targetLanguage || 'ru',
          antigravityDirectAuth: Boolean(auth?.refreshToken || auth?.accessToken),
          nativeCdp: nativeCdp.getStatus(),
          updateStatus: updater.getStatus(),
          stats: state.stats || { userTranslatedCount: 0, agentTranslatedCount: 0 }
        })
      );
      return true;
    }

    if (pathname === '/api/bridge/action') {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Method Not Allowed' }));
        return true;
      }
      const remote = String(req.socket?.remoteAddress || '');
      if (remote && !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Loopback only' }));
        return true;
      }
      const supplied = String(req.headers['x-tra-bridge-token'] || '').trim();
      if (!supplied || supplied !== adminToken) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid bridge token' }));
        return true;
      }
      try {
        const rawBuf = await readRequestBuffer(req, 16 * 1024 * 1024);
        const body = JSON.parse(decodeRequestBuffer(rawBuf, req.headers['content-encoding']) || '{}');
        const value = await dispatchAction(body.action, body.payload || {});
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, value }));
      } catch (err) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return true;
    }

    const dashboardHandled = await dashboard.handleHttpRequest(req, res, pathname);
    if (dashboardHandled) {
      return true;
    }

    const routeInfo = parseProxyRoute(pathname, urlObj.search || '');
    if (!routeInfo) {
      return false;
    }
    if (routeInfo.routeKind === 'forbidden') {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: routeInfo.error }));
      return true;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    if (
      routeInfo.routeKind === 'default' &&
      req.method === 'GET' &&
      routeInfo.apiSubPath === '/models' &&
      !upstreamBaseUrl &&
      !req.headers.authorization &&
      !req.headers['chatgpt-account-id']
    ) {
      const snap = dashboard.getSnapshot();
      const data =
        Array.isArray(snap.models) && snap.models.length > 0
          ? snap.models.map(m => ({
              id: m.id,
              object: 'model',
              name: m.name || m.id,
              owned_by: m.connectionName || 'tra-translator',
              context_length: m.context ?? 128000,
              capabilities: { tool_calling: true, effort_tiers: m.efforts || [] }
            }))
          : ANTIGRAVITY_DIRECT_MODELS.map(id => ({ id, object: 'model', owned_by: 'antigravity-direct' }));
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ object: 'list', data }));
      return true;
    }

    if (routeInfo.routeKind === 'grok' && req.method === 'GET' && routeInfo.apiSubPath === '/models') {
      const forwardHeaders = buildForwardHeaders(req.headers);
      delete forwardHeaders['if-none-match'];
      delete forwardHeaders['if-modified-since'];
      const targetUrl = resolveBaseUpstreamUrl(req, routeInfo);
      const upstreamRes = await fetchImpl(targetUrl, {
        method: 'GET',
        headers: forwardHeaders,
        signal: controller.signal,
        redirect: 'error'
      });
      const rawModelsText = await upstreamRes.text();
      const localPort = Number(
        req.socket?.localPort ||
          urlObj.port ||
          String(req.headers.host || '').split(':')[1] ||
          DEFAULT_BRIDGE_PORT
      );
      const rewritten = rawModelsText
        .replace(/https:\/\/cli-chat-proxy\.grok\.com\/v1/gi, `http://127.0.0.1:${localPort}/grok/v1`)
        .replace(/https:\\\/\\\/cli-chat-proxy\.grok\.com\\\/v1/gi, `http:\\/\\/127.0.0.1:${localPort}\\/grok\\/v1`);
      res.writeHead(upstreamRes.status, {
        'content-type': upstreamRes.headers.get('content-type') || 'application/json; charset=utf-8',
        'cache-control': 'no-cache'
      });
      res.end(rewritten);
      return true;
    }

    const executeTranslatedProtocol = async ({
      protocol,
      defaultStreaming,
      translateInputFn,
      translateSseFn,
      translateJsonFn,
      heartbeatLine = ': keepalive\n\n',
      toEconomicsBody = b => b
    }) => {
      let rawBuf = await readRequestBuffer(req);
      let rawText = decodeRequestBuffer(rawBuf, req.headers['content-encoding']);
      rawBuf = null;
      let body = JSON.parse(rawText);
      rawText = null;

      const tSettings = readTranslatorSettings(dataDir);
      const tRoute = tSettings.enabled ? await resolveTranslatorRoute(tSettings) : null;
      const isStreaming = defaultStreaming ? body.stream !== false : body.stream === true;
      let nativeMetadata = null;
      try {
        nativeMetadata = JSON.parse(
          body.client_metadata?.['x-codex-turn-metadata'] || req.headers['x-codex-turn-metadata'] || 'null'
        );
      } catch {}

      const isCompaction =
        nativeMetadata?.request_kind === 'compaction' ||
        Boolean(nativeMetadata?.compaction) ||
        isCompactionRequest(body);
      const isSubagent =
        nativeMetadata?.subagent_kind === 'thread_spawn' ||
        Boolean(nativeMetadata?.parent_thread_id);
      const isAutonomous =
        Boolean(routeInfo.bypassTranslation) || isAutonomousAgentRequest(body, req.headers);
      const isHelperOrReview = isInternalHelperRequest(body) || isAutoReviewRequest(body);
      const isSelfCall = isTranslatorSelfCall(body);
      const translatorActive = Boolean(tSettings.enabled && tRoute?.connection && tRoute?.model);

      const shouldTranslateInput = translatorActive && !isSelfCall && !isAutonomous;
      const shouldTranslateOutput =
        translatorActive && !isCompaction && !isSubagent && !isHelperOrReview && !isAutonomous;

      const threadId =
        nativeMetadata?.thread_id ||
        nativeMetadata?.conversation_id ||
        body.client_metadata?.session_id ||
        body.prompt_cache_key ||
        req.headers['x-session-id'] ||
        req.headers['x-claude-code-session-id'] ||
        body.metadata?.user_id ||
        body.user ||
        `${routeInfo.routeKind || 'default'}:${protocol}`;
      const requestEffort =
        body.reasoning?.effort ||
        body.reasoning_effort ||
        body.effort ||
        body.collaboration_mode?.settings?.reasoning_effort ||
        nativeMetadata?.reasoning_effort ||
        '';

      const turnUsageAcc = {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        callsCount: 0,
        cacheHits: 0,
        lastModel: ''
      };
      const handleTurnTranslatorUsage = ev => {
        if (!ev) return;
        try {
          if (ev.cached) {
            turnUsageAcc.cacheHits += 1;
            economics.recordTranslatorCacheHit?.({
              model: ev.model || tRoute?.model || '',
              direction: ev.direction || 'proxy',
              threadId: ev.threadId || threadId
            });
            return;
          }
          const rec = economics.recordTranslatorCall({
            model: ev.model || tRoute?.model || '',
            connectionId: ev.connectionId || '',
            inputTokens: ev.inputTokens,
            outputTokens: ev.outputTokens,
            usageSource: ev.usageSource || 'api',
            direction: ev.direction || 'proxy',
            threadId: ev.threadId || threadId
          });
          if (rec) {
            turnUsageAcc.callsCount += 1;
            turnUsageAcc.inputTokens += rec.inputTokens;
            turnUsageAcc.outputTokens += rec.outputTokens;
            turnUsageAcc.totalTokens += rec.totalTokens;
            turnUsageAcc.costUsd += rec.costUsd;
            if (rec.model) turnUsageAcc.lastModel = rec.model;
          }
        } catch {}
      };
      const resolveTurnRoute = async settingsArg => {
        const resolved = await resolveTranslatorRoute(settingsArg);
        if (!resolved) return resolved;
        return {
          ...resolved,
          connection: resolved.connection
            ? { ...resolved.connection, onUsage: handleTurnTranslatorUsage }
            : resolved.connection,
          fallbackRoutes: Array.isArray(resolved.fallbackRoutes)
            ? resolved.fallbackRoutes.map(fb => ({
                ...fb,
                connection: fb.connection
                  ? { ...fb.connection, onUsage: handleTurnTranslatorUsage }
                  : fb.connection
              }))
            : []
        };
      };

      let rawRequestBody = shouldTranslateInput && !isHelperOrReview ? structuredClone(body) : null;
      let turnContext = null;
      if (shouldTranslateInput) {
        try {
          body = await translateInputFn({
            body,
            threadId,
            dataDir,
            resolveRoute: resolveTurnRoute,
            fetchImpl,
            signal: controller.signal
          });
        } catch (err) {
          const status = err instanceof ProtocolError && err.status ? err.status : 502;
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: { message: err.message, type: 'bridge_neutrality_guard' } }));
          return true;
        }
        if (!isHelperOrReview) {
          try {
            turnContext = economics.prepareTurnContext({
              threadId,
              rawRequestBody: toEconomicsBody(rawRequestBody),
              translatedRequestBody: toEconomicsBody(body),
              translatorState: readTranslatorState(dataDir)
            });
            if (turnContext) {
              delete turnContext.enItems;
              delete turnContext.nativeItems;
            }
          } catch {}
        }
        rawRequestBody = null;
      }

      const requestModel = body.model || '';
      const onTurnCompleted = ({ usage, replyEnText, replyNativeText, translatorModel }) => {
        try {
          const effectiveTranslatorModel = turnUsageAcc.lastModel || translatorModel || tRoute?.model || '';
          economics.recordTurn({
            threadId,
            model: requestModel,
            reasoningEffort: requestEffort,
            translatorModel: effectiveTranslatorModel,
            turnContext,
            apiUsage: usage || null,
            replyEnText,
            replyNativeText,
            translatorTokens: turnUsageAcc.totalTokens,
            translatorInputTokens: turnUsageAcc.inputTokens,
            translatorOutputTokens: turnUsageAcc.outputTokens,
            translatorCostOverride: turnUsageAcc.costUsd
          });
        } catch {}
      };

      const forwardHeaders = buildForwardHeaders(req.headers);
      forwardHeaders['content-type'] = 'application/json';
      forwardHeaders.accept =
        body.stream === true
          ? 'text/event-stream'
          : body.stream === false
            ? 'application/json'
            : 'application/json, text/event-stream';

      const targetUrl = resolveBaseUpstreamUrl(req, routeInfo);
      const serializedBody = JSON.stringify(body);
      body = null;
      const upstreamRes = await fetchImpl(targetUrl, {
        method: 'POST',
        headers: forwardHeaders,
        body: serializedBody,
        signal: controller.signal,
        redirect: 'error'
      });

      if (!upstreamRes.ok) {
        const errText = await upstreamRes.text();
        res.writeHead(upstreamRes.status, {
          'content-type': upstreamRes.headers.get('content-type') || 'application/json'
        });
        res.end(errText);
        return true;
      }

      const contentType = String(upstreamRes.headers.get('content-type') || '');
      const contentTypeLower = contentType.toLowerCase();
      const isExplicitSse = contentTypeLower.includes('text/event-stream');
      const isExplicitJson = contentTypeLower.includes('application/json') || contentTypeLower.includes('+json');
      const onHeartbeat = () => {
        if (!res.writableEnded) res.write(heartbeatLine);
      };

      const sendSseResponse = async streamSource => {
        res.writeHead(upstreamRes.status, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive'
        });
        try {
          if (shouldTranslateOutput) {
            await translateSseFn(streamSource, {
              threadId,
              dataDir,
              resolveRoute: resolveTurnRoute,
              fetchImpl,
              signal: controller.signal,
              onTurnCompleted,
              onHeartbeat,
              writeSse: (typeOrEv, maybeEv) => {
                if (res.writableEnded) return;
                if (maybeEv !== undefined) res.write(`event: ${typeOrEv}\ndata: ${JSON.stringify(maybeEv)}\n\n`);
                else res.write(`event: ${typeOrEv.type}\ndata: ${JSON.stringify(typeOrEv)}\n\n`);
              },
              writeChunk: objOrDone => {
                if (!res.writableEnded) {
                  res.write(`data: ${typeof objOrDone === 'string' ? objOrDone : JSON.stringify(objOrDone)}\n\n`);
                }
              }
            });
            if (!res.writableEnded) res.end();
          } else if (Array.isArray(streamSource)) {
            for (const part of streamSource) {
              if (!res.writableEnded) res.write(part);
            }
            if (!res.writableEnded) res.end();
          } else {
            await pipeline(Readable.fromWeb(streamSource), res, { signal: controller.signal });
          }
        } catch (err) {
          if (!res.writableEnded) {
            try {
              res.destroy(err);
            } catch {
              try { res.end(); } catch {}
            }
          }
          throw err;
        }
        return true;
      };

      if (isExplicitSse) {
        return await sendSseResponse(upstreamRes.body);
      }

      const rawRespText = await upstreamRes.text();
      if (!isExplicitJson && /^\s*(?:event:|data:)/m.test(rawRespText)) {
        return await sendSseResponse([rawRespText]);
      }

      let json;
      try {
        if (!rawRespText.trim()) throw new Error('Empty upstream response body');
        json = JSON.parse(rawRespText);
      } catch (err) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            error: {
              message: `Upstream returned an unreadable or empty response (${err.message})`,
              type: 'invalid_upstream_response'
            }
          })
        );
        return true;
      }

      const finalJson = shouldTranslateOutput
        ? await translateJsonFn(json, {
            threadId,
            dataDir,
            resolveRoute: resolveTurnRoute,
            fetchImpl,
            signal: controller.signal,
            onTurnCompleted
          })
        : json;
      res.writeHead(upstreamRes.status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(finalJson));
      return true;
    };

    if (req.method === 'POST' && routeInfo.apiSubPath === '/responses') {
      return await executeTranslatedProtocol({
        protocol: 'responses',
        defaultStreaming: true,
        translateInputFn: translateRequestInput,
        translateSseFn: translateResponsesSseStream,
        translateJsonFn: translateResponsesJsonOutput
      });
    }

    if (req.method === 'POST' && routeInfo.apiSubPath === '/chat/completions') {
      return await executeTranslatedProtocol({
        protocol: 'chat_completions',
        defaultStreaming: false,
        translateInputFn: translateChatCompletionsRequest,
        translateSseFn: translateChatCompletionsSseStream,
        translateJsonFn: translateChatCompletionsJsonOutput,
        toEconomicsBody: b => (b ? { ...b, input: Array.isArray(b.messages) ? b.messages : [] } : b)
      });
    }

    if (req.method === 'POST' && routeInfo.apiSubPath === '/messages') {
      return await executeTranslatedProtocol({
        protocol: 'anthropic_messages',
        defaultStreaming: false,
        translateInputFn: translateAnthropicMessagesRequest,
        translateSseFn: translateAnthropicMessagesSseStream,
        translateJsonFn: translateAnthropicMessagesJsonOutput,
        heartbeatLine: 'event: ping\ndata: {"type":"ping"}\n\n',
        toEconomicsBody: b =>
          b
            ? {
                ...b,
                input: Array.isArray(b.messages) ? b.messages : [],
                instructions: typeof b.system === 'string' ? b.system : ''
              }
            : b
      });
    }

    // Transparently proxy all other endpoints (/models, /responses/compact, /messages/count_tokens, etc.)
    const rawBuf = req.method === 'GET' || req.method === 'HEAD' ? null : await readRequestBuffer(req);
    let bodyText = rawBuf ? decodeRequestBuffer(rawBuf, req.headers['content-encoding']) : undefined;
    if (
      req.method === 'POST' &&
      (routeInfo.apiSubPath === '/responses/compact' || routeInfo.apiSubPath === '/messages/count_tokens') &&
      bodyText
    ) {
      let parsedHelper = null;
      try {
        parsedHelper = JSON.parse(bodyText);
      } catch {}
      if (parsedHelper) {
        const isHelperAutonomous =
          Boolean(routeInfo.bypassTranslation) || isAutonomousAgentRequest(parsedHelper, req.headers);
        const tSettings = readTranslatorSettings(dataDir);
        const tRoute = !isHelperAutonomous && tSettings.enabled ? await resolveTranslatorRoute(tSettings) : null;
        if (!isHelperAutonomous && tSettings.enabled && tRoute?.connection && tRoute?.model) {
          try {
            const sanitized =
              routeInfo.apiSubPath === '/messages/count_tokens'
                ? await translateAnthropicMessagesRequest({
                    body: parsedHelper,
                    threadId: parsedHelper.metadata?.user_id || 'count_tokens',
                    dataDir,
                    resolveRoute: resolveTranslatorRoute,
                    fetchImpl,
                    signal: controller.signal
                  })
                : await translateRequestInput({
                    body: parsedHelper,
                    threadId: parsedHelper.prompt_cache_key || 'compact',
                    dataDir,
                    resolveRoute: resolveTranslatorRoute,
                    fetchImpl,
                    signal: controller.signal
                  });
            bodyText = JSON.stringify(sanitized);
          } catch (err) {
            const status = err instanceof ProtocolError && err.status ? err.status : 502;
            res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: { message: err.message, type: 'bridge_neutrality_guard' } }));
            return true;
          }
        }
      }
    }

    const forwardHeaders = buildForwardHeaders(req.headers);
    const targetUrl = resolveBaseUpstreamUrl(req, routeInfo);
    const upstreamRes = await fetchImpl(targetUrl, {
      method: req.method,
      headers: forwardHeaders,
      body: bodyText,
      signal: controller.signal,
      redirect: 'error'
    });
    res.writeHead(upstreamRes.status, {
      'content-type': upstreamRes.headers.get('content-type') || 'application/json',
      'cache-control': 'no-cache'
    });
    if (upstreamRes.body) {
      await pipeline(Readable.fromWeb(upstreamRes.body), res, { signal: controller.signal });
    } else {
      res.end();
    }
    return true;
  }

  return {
    dataDir,
    getAdminToken: () => adminToken,
    nativeCdp,
    updater,
    dispatchAction,
    dispatchDashboardAction: dashboard.dispatch,
    getSnapshot: dashboard.getSnapshot,
    handleHttpRequest,
    close: () => {
      flushGlobalTranslationCache(dataDir);
      updater.close();
      nativeCdp.close();
      dashboard.close();
    }
  };
}
