import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  efforts,
  normalizeURL,
  parseModels,
  normalizeModel,
  isFreeModelMeta,
  isMultiModelPaidRouterUrl,
  translateBridgeConfig,
  isOwnTranslateBridgeUrl,
  extractRootOpenaiBaseUrl,
  patchCodexTranslate,
  stripCodexTranslate,
  recordInstallBackup,
  readBaselineForClient,
  hash,
  jsonRead,
  writeJSON,
  atomicWrite,
  realUserProfile,
  credential
} from './core/lib.mjs';
import { sseEvents } from './core/protocol.mjs';
import {
  LANGUAGES,
  readTranslatorSettings,
  saveTranslatorSettings,
  sanitizePublicTranslatorSettings,
  readProtectedTranslatorSecret,
  hasStoredCustomApiKey,
  hasStoredBackupApiKey,
  canUseLegacyCustomApiKey,
  readTranslatorState,
  getGoogleAiModelStats,
  getGlobalTranslationCacheStats,
  clearGlobalTranslationCache,
  translateText
} from './core/translator.mjs';
import { antigravityPluginStatus, configureAntigravityShortcuts, syncAntigravityOutputRule } from './core/antigravity.mjs';
import { readAntigravityAuth, isNonThinkingFlashLite } from './core/antigravity-direct.mjs';
import {
  getProviderPreset,
  detectLocalProviders,
  buildNativeCliModelList,
  resolveCliBinary,
  recommendBestModels
} from './core/providers.mjs';
import { getRouteHealthManager } from './core/route-health.mjs';

const VALID_CONNECTION_KINDS = ['omniroute', 'responses', 'chat_completions', 'anthropic', 'google_ai', 'native_cli', 'antigravity_direct', 'codex_backend'];

const isBuiltInKind = kind => kind === 'antigravity_direct' || kind === 'codex_backend';

function modelKey(connectionId, modelId) {
  return `${connectionId}::${modelId}`;
}

function connFingerprint(c) {
  return hash(JSON.stringify([c.kind || 'omniroute', c.baseURL || c.baseUrl || '', c.credentialFile || ''])).slice(0, 24);
}

function apiEndpoint(baseUrl, suffix) {
  const norm = normalizeURL(baseUrl);
  return norm.replace(/\/+$/, '') + '/' + suffix.replace(/^\/+/, '');
}

function normalizeConnectionBaseUrl(kind, rawUrl) {
  const val = String(rawUrl || '').trim();
  if (kind === 'antigravity_direct') {
    return val || 'cloudcode://antigravity-direct';
  }
  if (kind === 'codex_backend') {
    return val || 'https://chatgpt.com/backend-api/codex/responses';
  }
  if (kind === 'native_cli') {
    const clean = val.replace(/^cli:\/\//i, '').replace(/\/+$/, '').toLowerCase();
    return `cli://${clean || 'gemini'}`;
  }
  if (kind === 'google_ai') {
    const clean = (val || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
    try {
      const u = new URL(clean);
      return !u.pathname || u.pathname === '/' ? `${clean}/v1beta` : clean;
    } catch {
      return clean;
    }
  }
  if (!val) return '';
  return normalizeURL(val);
}

function inferDefaultConnectionName(baseUrl = '', kind = 'omniroute') {
  if (kind === 'antigravity_direct') return 'Antigravity Direct (Cloud Code)';
  if (kind === 'codex_backend') return 'Codex Backend (GPT-6 Luna)';
  const s = String(baseUrl || '').toLowerCase();
  if (kind === 'native_cli') {
    if (s.includes('claude')) return 'Claude Code CLI (Нативный)';
    if (s.includes('codex')) return 'Codex CLI (Нативный)';
    return 'Gemini CLI (Нативный)';
  }
  if (kind === 'google_ai' || s.includes('generativelanguage.googleapis.com')) return 'Google AI (Gemini API)';
  if (s.includes('api.groq.com')) return 'Groq Cloud API';
  if (s.includes('api.deepseek.com')) return 'DeepSeek API';
  if (s.includes('api.numes.ai')) return 'Numes AI';
  if (s.includes('opencode.ai/zen')) return 'OpenCode Zen';
  if (s.includes(':20128') || s.includes('omniroute')) return 'OmniRoute Gateway';
  return 'API-провайдер переводчика';
}

export function createDashboardController({
  dataDir,
  codexHome,
  traRoot,
  adminToken,
  economics,
  nativeBridge = null,
  updater = null,
  routeHealth = null,
  resolveRoute = null,
  fetchImpl = fetch,
  antigravityDirectModels = [],
  defaultPort = 24131,
  keyCodec = null,
  autoSyncPricing = undefined,
  pricingSyncIntervalMs = undefined,
  pricingUrl = undefined,
  readRequestBuffer,
  decodeRequestBuffer,
  onAntigravityChatAction = null
}) {
  const resolvedDataDir = path.resolve(dataDir);
  const resolvedCodexHome = path.resolve(codexHome);
  const activeRouteHealth = routeHealth || getRouteHealthManager(resolvedDataDir);
  const uiDir = path.join(traRoot, 'ui');
  const assetsDir = path.join(traRoot, 'assets');
  const helper = path.join(traRoot, 'Credential.ps1');
  const pkg = jsonRead(path.join(traRoot, 'package.json'), { name: 'tra-translator', version: '1.0.0' });

  const stateFile = path.join(resolvedDataDir, 'state.json');
  const modelStateFile = path.join(resolvedDataDir, 'model-state.json');
  const uiStateFile = path.join(resolvedDataDir, 'provider-ui-state.json');

  const keyCache = new Map();
  const keyErrorCooldown = new Map();
  const codec = keyCodec || {
    protect: (id, plainKey) => {
      const credFile = path.join(resolvedDataDir, 'credentials', `${id}-${crypto.randomUUID()}.dpapi`);
      if (process.platform === 'win32' && fs.existsSync(helper)) {
        credential(helper, 'Protect', credFile, plainKey);
      } else {
        credential(helper, 'Protect', credFile, plainKey, { platform: 'posix' });
      }
      keyErrorCooldown.delete(credFile);
      keyCache.set(credFile, plainKey);
      return credFile;
    },
    read: credFile => {
      if (!credFile) return '';
      if (keyCache.has(credFile)) return keyCache.get(credFile);
      const errUntil = keyErrorCooldown.get(credFile) || 0;
      if (errUntil > Date.now()) return '';
      try {
        const plain =
          process.platform === 'win32' && fs.existsSync(helper)
            ? credential(helper, 'Read', credFile)
            : credential(helper, 'Read', credFile, undefined, { platform: 'posix' });
        keyCache.set(credFile, plain);
        return plain;
      } catch (err) {
        keyErrorCooldown.set(credFile, Date.now() + 30_000);
        throw err;
      }
    }
  };

  function currentGatewayPort() {
    const info = jsonRead(path.join(resolvedDataDir, 'gateway.json'), null);
    return Number(info?.port) || defaultPort;
  }

  function computeUiBuildHash() {
    try {
      const parts = ['index.html', 'style.css', 'renderer.js'].map(name => {
        const p = path.join(uiDir, name);
        const st = fs.existsSync(p) ? fs.statSync(p) : null;
        return st ? `${name}:${st.size}:${Math.trunc(st.mtimeMs)}` : `${name}:0`;
      });
      return hash(parts.join('|')).slice(0, 12);
    } catch {
      return '0';
    }
  }

  function currentGatewayBaseUrl() {
    return `http://127.0.0.1:${currentGatewayPort()}/v1`;
  }

  function resolveConnectionSecret(conn, tSettings = readTranslatorSettings(resolvedDataDir)) {
    if (!conn) return '';
    if (conn.credentialFile && fs.existsSync(conn.credentialFile)) {
      try {
        const dec = codec.read(conn.credentialFile);
        if (dec) return dec;
      } catch {}
    }
    const providerSecret = readProtectedTranslatorSecret(tSettings, 'provider', {
      connectionId: conn.id,
      fallbackReader: p => codec.read(p)
    });
    if (providerSecret) return providerSecret;
    const legacySecret = readProtectedTranslatorSecret(tSettings, 'primary', {
      connectionId: conn.id,
      baseUrl: conn.baseURL || conn.baseUrl || '',
      fallbackReader: p => codec.read(p)
    });
    if (legacySecret) return legacySecret;
    return '';
  }

  function resolveGoogleBackupSecret(tSettings = readTranslatorSettings(resolvedDataDir)) {
    return readProtectedTranslatorSecret(tSettings, 'backup_google', {
      fallbackReader: p => codec.read(p)
    });
  }

  function hasConnectionSecret(conn, tSettings = readTranslatorSettings(resolvedDataDir)) {
    if (conn?.kind === 'antigravity_direct') {
      const auth = readAntigravityAuth(resolvedDataDir);
      return Boolean(auth?.refreshToken || auth?.accessToken);
    }
    if (conn?.kind === 'codex_backend') {
      const auth = jsonRead(path.join(resolvedCodexHome, 'auth.json'), null);
      return Boolean(auth?.tokens?.access_token || auth?.OPENAI_API_KEY);
    }
    if (conn?.kind === 'native_cli') {
      const cliName = String(conn.baseURL || conn.baseUrl || 'cli://gemini').replace(/^cli:\/\//i, '').trim();
      return Boolean(resolveCliBinary(cliName));
    }
    if (conn?.credentialFile && fs.existsSync(conn.credentialFile)) return true;
    if (conn?.id && tSettings?.providerCredentialFiles?.[conn.id] && fs.existsSync(tSettings.providerCredentialFiles[conn.id])) return true;
    if (conn?.id && tSettings?.providerKeys?.[conn.id]) return true;
    if (canUseLegacyCustomApiKey(tSettings, { connectionId: conn?.id, baseUrl: conn?.baseURL || conn?.baseUrl || '' })) return true;
    return false;
  }

  function buildCodexBackendModelList() {
    return ['gpt-6-luna', 'gpt-5.6-luna'].map(id =>
      normalizeModel({
        id,
        name: id,
        owned_by: 'openai-codex',
        eligible: true,
        context: 400000
      })
    );
  }

  function buildAntigravityDirectModelList() {
    return (antigravityDirectModels || []).map(id =>
      normalizeModel({
        id,
        name: id,
        owned_by: 'google-cloudcode',
        eligible: true,
        context: 1048576
      })
    );
  }

  function loadState() {
    const state = jsonRead(stateFile, { version: 1, selected: null, desiredRoute: 'translate', connections: {} });
    state.connections ||= {};
    const tSettings = readTranslatorSettings(resolvedDataDir);

    for (const [id, conn] of Object.entries(state.connections)) {
      conn.id = id;
      conn.kind = VALID_CONNECTION_KINDS.includes(conn.kind) ? conn.kind : 'omniroute';
      conn.baseURL = conn.baseURL || conn.baseUrl || (conn.kind === 'antigravity_direct' ? 'cloudcode://antigravity-direct' : '');
      conn.baseUrl = conn.baseURL;
      conn.name = conn.name || inferDefaultConnectionName(conn.baseURL, conn.kind);
      conn.models = Array.isArray(conn.models) ? conn.models.map(normalizeModel) : [];
    }

    // Seed OmniRoute / custom-openai connection from translator.json only if not already saved in state.json
    const customId =
      tSettings.connectionId && tSettings.connectionId !== 'antigravity-direct'
        ? tSettings.connectionId
        : tSettings.customBaseUrl
          ? 'custom-openai'
          : null;
    if (customId && !state.connections[customId] && (tSettings.customBaseUrl || tSettings.customKind === 'codex_backend' || customId === 'codex-backend')) {
      const inferredKind = tSettings.customKind || (customId === 'codex-backend' ? 'codex_backend' : 'chat_completions');
      const baseURL = normalizeConnectionBaseUrl(inferredKind, tSettings.customBaseUrl);
      let credFile = '';
      const seededSecret =
        readProtectedTranslatorSecret(tSettings, 'provider', { connectionId: customId, fallbackReader: p => codec.read(p) }) ||
        readProtectedTranslatorSecret(tSettings, 'primary', { connectionId: customId, baseUrl: baseURL, fallbackReader: p => codec.read(p) });
      if (seededSecret && inferredKind !== 'codex_backend') {
        try {
          credFile = codec.protect(customId, seededSecret);
        } catch {}
      }
      state.connections[customId] = {
        id: customId,
        name: inferDefaultConnectionName(baseURL, inferredKind),
        kind: inferredKind,
        baseURL,
        baseUrl: baseURL,
        credentialFile: credFile,
        model: tSettings.model || (inferredKind === 'codex_backend' ? 'gpt-6-luna' : ''),
        effort: tSettings.effort ?? '',
        models: inferredKind === 'codex_backend' ? buildCodexBackendModelList() : [],
        fetchedAt: inferredKind === 'codex_backend' ? new Date().toISOString() : null
      };
    }

    // Seed Antigravity Direct only when no connections exist yet (fresh setup)
    if (Object.keys(state.connections).length === 0) {
      state.connections['antigravity-direct'] = {
        id: 'antigravity-direct',
        name: 'Antigravity Direct (Cloud Code)',
        kind: 'antigravity_direct',
        baseURL: 'cloudcode://antigravity-direct',
        baseUrl: 'cloudcode://antigravity-direct',
        credentialFile: '',
        model: 'gemini-3.5-flash-lite',
        effort: 'none',
        models: buildAntigravityDirectModelList(),
        fetchedAt: new Date().toISOString()
      };
    } else if (state.connections['antigravity-direct'] && !state.connections['antigravity-direct'].models.length) {
      state.connections['antigravity-direct'].models = buildAntigravityDirectModelList();
    }

    const activeConnId = tSettings.connectionId && state.connections[tSettings.connectionId] ? tSettings.connectionId : null;
    if (!state.selected || !state.connections[state.selected]) {
      state.selected = activeConnId || customId || Object.keys(state.connections)[0] || null;
    }

    return state;
  }

  function saveState(state) {
    const clean = structuredClone(state);
    for (const conn of Object.values(clean.connections || {})) {
      if (conn && typeof conn === 'object') {
        conn.baseURL = conn.baseURL || conn.baseUrl || '';
        delete conn.baseUrl;
      }
    }
    writeJSON(stateFile, clean);
  }

  function loadModelState(state) {
    const ms = jsonRead(modelStateFile, { version: 1, models: {} });
    ms.models ||= {};
    let changed = false;
    for (const [cid, conn] of Object.entries(state.connections)) {
      const fp = connFingerprint(conn);
      const eligible = (conn.models || []).filter(m => m.eligible);
      const anyExplicit = eligible.some(m => ms.models[modelKey(cid, m.id)]?.enabled !== undefined);
      if (!anyExplicit && eligible.length > 0) {
        const defaultModel = conn.model || eligible[0].id;
        for (const m of eligible.slice(0, 40)) {
          const k = modelKey(cid, m.id);
          ms.models[k] = {
            ...ms.models[k],
            enabled: true,
            fingerprint: fp
          };
        }
        const defKey = modelKey(cid, defaultModel);
        ms.models[defKey] = {
          ...ms.models[defKey],
          enabled: true,
          fingerprint: fp
        };
        changed = true;
      }
    }
    if (changed) writeJSON(modelStateFile, ms);
    return ms;
  }

  function saveModelState(ms) {
    writeJSON(modelStateFile, ms);
  }

  function syncTranslatorSettingsFromConnection(conn, extraPatch = {}) {
    if (!conn) return saveTranslatorSettings(resolvedDataDir, extraPatch);
    const patch = { ...extraPatch, connectionId: conn.id };
    if (conn.kind === 'antigravity_direct') {
      patch.customKind = '';
      patch.customBaseUrl = '';
    } else if (conn.kind === 'codex_backend') {
      patch.customKind = 'codex_backend';
      patch.customBaseUrl = conn.baseURL || 'https://chatgpt.com/backend-api/codex/responses';
    } else {
      patch.customKind = conn.kind || 'chat_completions';
      patch.customBaseUrl = conn.baseURL || conn.baseUrl || '';
    }
    return saveTranslatorSettings(resolvedDataDir, patch);
  }

  function syncAgyRulesIfManagedHost(settings) {
    const home = realUserProfile();
    const defaultDataDir = process.env.TRA_DATA_DIR ? path.resolve(process.env.TRA_DATA_DIR) : path.resolve(traRoot, '.local');
    const isDefaultHostProfile =
      resolvedCodexHome === path.join(home, '.codex') &&
      path.resolve(resolvedDataDir) === defaultDataDir;
    if (!process.env.TRA_GEMINI_DIR && !isDefaultHostProfile) {
      return;
    }
    const geminiDir = process.env.TRA_GEMINI_DIR ? path.resolve(process.env.TRA_GEMINI_DIR) : path.join(home, '.gemini');
    const pluginsRoot = path.join(geminiDir, 'config', 'plugins');
    syncAntigravityOutputRule({
      pluginsRoot,
      geminiDir,
      enabled: settings?.enabled === true,
      outputMode: settings?.antigravityOutputMode || 'native'
    });
  }

  function collectMultiClientRouting() {
    const home = realUserProfile();
    const port = currentGatewayPort();
    const gwUrls = [`http://127.0.0.1:${port}/v1`, `http://localhost:${port}/v1`];

    const codexCfgPath = path.join(resolvedCodexHome, 'config.toml');
    const codexCfgText = fs.existsSync(codexCfgPath) ? fs.readFileSync(codexCfgPath, 'utf8').replace(/\0+/g, '') : '';
    const currentOpenaiBaseUrl = extractRootOpenaiBaseUrl(codexCfgText);
    const codexActive = isOwnTranslateBridgeUrl(currentOpenaiBaseUrl, gwUrls);

    const agyPluginsRoot = process.env.TRA_GEMINI_DIR
      ? path.join(path.resolve(process.env.TRA_GEMINI_DIR), 'config', 'plugins')
      : path.join(home, '.gemini', 'config', 'plugins');
    const agyStatus = antigravityPluginStatus({ pluginsRoot: agyPluginsRoot });

    const grokCfgPath = path.join(home, '.grok', 'config.toml');
    const grokText = fs.existsSync(grokCfgPath) ? fs.readFileSync(grokCfgPath, 'utf8') : '';
    const grokUrl = /^\s*cli_chat_proxy_base_url\s*=\s*["']([^"']+)["']/m.exec(grokText)?.[1] || '';
    const grokActive = /127\.0\.0\.1:\d+\/grok\/v1|localhost:\d+\/grok\/v1/i.test(grokUrl);

    const claudeCfg = jsonRead(path.join(home, '.claude', 'settings.json'), {});
    const claudeUrl = String(claudeCfg?.env?.ANTHROPIC_BASE_URL || '');
    const claudeActive = /127\.0\.0\.1:\d+\/anthropic|localhost:\d+\/anthropic/i.test(claudeUrl);

    const kimiCfgPath = path.join(home, '.kimi-code', 'config.toml');
    const kimiText = fs.existsSync(kimiCfgPath) ? fs.readFileSync(kimiCfgPath, 'utf8') : '';
    const kimiUrl = /^\s*base_url\s*=\s*["']([^"']+)["']/m.exec(kimiText)?.[1] || '';
    const kimiActive = /127\.0\.0\.1:\d+\/upstream\//i.test(kimiUrl);

    const openCodeCfg = jsonRead(path.join(home, '.config', 'opencode', 'opencode.json'), {});
    const openCodeProviders = Object.entries(openCodeCfg?.provider || {})
      .filter(([, p]) => /127\.0\.0\.1:\d+\/upstream\//i.test(String(p?.options?.baseURL || '')))
      .map(([k]) => k);
    const openCodeActive = openCodeProviders.length > 0;

    const clients = {
      codex: { active: codexActive, target: currentOpenaiBaseUrl || 'direct' },
      antigravity: {
        active: Boolean(agyStatus?.installed),
        target: agyStatus?.installed
          ? agyStatus.zeroContextLeak
            ? 'cdp_native'
            : agyStatus.stealthMode
              ? 'stealth'
              : 'mcp'
          : 'none',
        zeroContextLeak: Boolean(agyStatus?.zeroContextLeak)
      },
      grok: { active: grokActive, target: grokUrl || 'direct' },
      claudeCode: { active: claudeActive, target: claudeUrl || 'direct' },
      kimiCode: { active: kimiActive, target: kimiUrl || 'not configured' },
      openCode: { active: openCodeActive, providers: openCodeProviders }
    };

    const activeNames = [
      codexActive ? 'Codex' : null,
      clients.antigravity.active ? 'Antigravity' : null,
      grokActive ? 'Grok' : null,
      claudeActive ? 'Claude Code' : null,
      kimiActive ? 'Kimi' : null,
      openCodeActive ? `OpenCode(${openCodeProviders.length})` : null
    ].filter(Boolean);

    return {
      configuredRoute: codexActive || activeNames.length > 0 ? 'translate' : 'base',
      interceptActive: codexActive || activeNames.length > 0,
      codexInterceptActive: codexActive,
      interceptUrl: activeNames.length
        ? `http://127.0.0.1:${port} [${activeNames.join(', ')}]`
        : null,
      externalBaseUrl: !codexActive ? currentOpenaiBaseUrl : null,
      activeClients: activeNames,
      clients
    };
  }

  function applyCodexRoute(mode) {
    const cfgPath = path.join(resolvedCodexHome, 'config.toml');
    if (!fs.existsSync(cfgPath)) {
      if (mode === 'translate') {
        fs.mkdirSync(resolvedCodexHome, { recursive: true });
        atomicWrite(cfgPath, translateBridgeConfig(currentGatewayBaseUrl()));
      }
      return collectMultiClientRouting();
    }
    const backupDir = path.join(resolvedDataDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const baselinePath = path.join(resolvedDataDir, 'codex-baseline.toml');
    if (mode === 'translate') {
      const gatewayUrl = currentGatewayBaseUrl();
      recordInstallBackup(resolvedDataDir, 'codex', {
        targetPath: cfgPath,
        snapshotName: 'codex-config.toml',
        rawContent: raw,
        installed: { openai_base_url: gatewayUrl },
        legacyMirrorPath: baselinePath
      });
      const next = patchCodexTranslate(raw, translateBridgeConfig(gatewayUrl), true, [gatewayUrl]);
      atomicWrite(cfgPath, next);
    } else {
      const baseInfo = readBaselineForClient(resolvedDataDir, 'codex', {
        snapshotName: 'codex-config.toml',
        legacyPaths: [
          path.join(resolvedDataDir, 'codex-config.pre-tra.toml.bak'),
          baselinePath
        ]
      });
      const baseline = baseInfo.raw || '';
      const knownUrls = [currentGatewayBaseUrl()];
      if (baseInfo.entry?.installed?.openai_base_url) knownUrls.push(baseInfo.entry.installed.openai_base_url);
      const next = stripCodexTranslate(raw, baseline, knownUrls);
      atomicWrite(cfgPath, next);
    }
    return collectMultiClientRouting();
  }

  let checkJob = null;
  const checkQueue = new Map();

  async function probeViaTranslator(conn, modelId, apiKey, label) {
    try {
      const t0 = Date.now();
      const res = await translateText({
        text: 'Привет',
        targetLanguage: 'en',
        connection: { ...conn, id: conn.id, dataDir: resolvedDataDir, model: modelId },
        apiKey,
        model: modelId,
        effort: 'none',
        timeoutMs: 25000,
        strictSingleModel: true,
        disableCache: true,
        fetchImpl
      });
      const ms = Date.now() - t0;
      return res?.text?.trim()
        ? { status: 'online', detail: `Получен ответ (${label}, ${ms} мс)`, latencyMs: ms }
        : { status: 'offline', detail: 'API не вернул текстовый ответ' };
    } catch (err) {
      return { status: 'offline', detail: err.message || `Ошибка ${label}` };
    }
  }

  async function probeModel(conn, modelId, apiKey, signal) {
    const kind = conn.kind || 'omniroute';
    if (kind === 'google_ai') return await probeViaTranslator({ ...conn, kind: 'google_ai' }, modelId, apiKey, 'Google AI API');
    if (kind === 'antigravity_direct') return await probeViaTranslator({ ...conn, kind: 'antigravity_direct' }, modelId, '', 'Antigravity Direct');
    if (kind === 'codex_backend') return await probeViaTranslator({ ...conn, kind: 'codex_backend', codexHome: resolvedCodexHome }, modelId, '', 'Codex Backend');
    if (kind === 'native_cli') return await probeViaTranslator({ ...conn, kind: 'native_cli' }, modelId, '', 'Native CLI');

    const baseUrl = conn.baseURL || conn.baseUrl;
    const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    try {
      let endpoint, request, headers;
      if (kind === 'anthropic') {
        endpoint = apiEndpoint(baseUrl, 'messages');
        request = { model: modelId, stream: false, max_tokens: 32, messages: [{ role: 'user', content: 'Reply OK.' }] };
        headers = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(apiKey ? { 'x-api-key': apiKey } : {}) };
      } else if (kind === 'chat_completions') {
        endpoint = apiEndpoint(baseUrl, 'chat/completions');
        request = { model: modelId, stream: false, max_tokens: 32, messages: [{ role: 'user', content: 'Reply OK.' }] };
        headers = { 'content-type': 'application/json', ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}) };
      } else {
        endpoint = apiEndpoint(baseUrl, 'responses');
        request = { model: modelId, stream: false, max_output_tokens: 32, input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Reply OK.' }] }] };
        headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}) };
      }

      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(request),
        signal: combinedSignal,
        redirect: 'error'
      });
      if (!response.ok) return { status: 'offline', detail: 'HTTP ' + response.status };

      const ct = response.headers.get('content-type') || '';
      if (ct.includes('text/event-stream')) {
        let text = '';
        for await (const ev of sseEvents(response.body)) {
          if (ev.type === 'response.output_text.delta' && ev.delta) text += ev.delta;
          if (ev.type === 'response.completed') text = text || 'OK';
        }
        return text.trim() ? { status: 'online', detail: 'Получен потоковый ответ' } : { status: 'offline', detail: 'Пустой SSE поток' };
      }

      const data = await response.json();
      const msg = data.choices?.[0]?.message;
      const rawContent = msg?.content;
      const text =
        kind === 'anthropic'
          ? (data.content || []).map(x => x.text || x.thinking || '').join('')
          : kind === 'chat_completions'
            ? (Array.isArray(rawContent) ? rawContent.map(x => x.text || '').join('') : String(rawContent || '')) || String(msg?.reasoning_content || msg?.reasoning || '')
            : (data.output || []).flatMap(x => x.content || x.summary || []).map(x => x.text || '').join('') ||
              (data.status === 'completed' && Array.isArray(data.output) && data.output.length ? 'OK' : '');

      return typeof text === 'string' && text.trim()
        ? { status: 'online', detail: 'Получен текстовый ответ' }
        : { status: 'offline', detail: 'API не вернул текстовый ответ' };
    } catch {
      return {
        status: 'offline',
        detail: signal.aborted ? 'Проверка остановлена' : 'Нет ответа за 30 секунд или ошибка соединения'
      };
    }
  }

  function launchChecks(batchSize = 10) {
    if (checkJob?.running || !checkQueue.size) return;
    const current = {
      id: crypto.randomUUID(),
      running: true,
      total: checkQueue.size,
      done: 0,
      online: 0,
      offline: 0,
      batchSize,
      controller: new AbortController()
    };
    checkJob = current;

    current.promise = (async () => {
      const tSettings = readTranslatorSettings(resolvedDataDir);
      while (checkQueue.size && !current.controller.signal.aborted) {
        const batch = [...checkQueue.values()].slice(0, batchSize);
        const state = loadState();
        const results = await Promise.all(
          batch.map(async item => {
            const conn = state.connections[item.connectionId];
            if (!conn) return { item, conn: null, result: { status: 'offline', detail: 'Подключение удалено' } };
            const key = resolveConnectionSecret(conn, tSettings);
            const result = await probeModel(conn, item.id, key, current.controller.signal);
            return { item, conn, result };
          })
        );

        const freshState = loadState();
        const ms = loadModelState(freshState);
        for (const { item, conn, result } of results) {
          if (current.controller.signal.aborted) break;
          const k = modelKey(item.connectionId, item.id);
          if (conn && freshState.connections[item.connectionId]) {
            ms.models[k] = {
              ...ms.models[k],
              ...result,
              fingerprint: connFingerprint(conn),
              checkedAt: new Date().toISOString()
            };
          }
          checkQueue.delete(k);
          current.done++;
          if (result.status === 'online') current.online++;
          else current.offline++;
        }
        saveModelState(ms);
      }
    })()
      .catch(err => {
        current.error = err.message;
      })
      .finally(() => {
        current.running = false;
        current.cancelled = current.controller.signal.aborted;
      });
  }

  function getSnapshot() {
    const state = loadState();
    const ms = loadModelState(state);
    const translator = readTranslatorSettings(resolvedDataDir);
    const tState = readTranslatorState(resolvedDataDir);
    const uiState = jsonRead(uiStateFile, {});
    const routing = collectMultiClientRouting();

    const connections = Object.entries(state.connections).map(([id, c]) => ({
      id,
      name: c.name || id,
      kind: c.kind || 'omniroute',
      baseUrl: c.baseURL || c.baseUrl || '',
      model: c.model || '',
      effort: c.effort || '',
      hasKey: hasConnectionSecret(c, translator),
      fetchedAt: c.fetchedAt || null
    }));

    const models = [];
    for (const [cid, c] of Object.entries(state.connections)) {
      const fp = connFingerprint(c);
      for (const m of (c.models || []).filter(x => x.eligible)) {
        const k = modelKey(cid, m.id);
        const ctrl = ms.models[k] || {};
        const fresh = ctrl.fingerprint === fp;
        models.push({
          id: m.id,
          name: m.name || m.id,
          context: m.context,
          efforts: m.efforts || [],
          vision: !!m.vision,
          connectionId: cid,
          connectionName: c.name || cid,
          enabled: ctrl.enabled !== false,
          status: fresh ? ctrl.status || 'unchecked' : 'unchecked',
          checkedAt: fresh ? ctrl.checkedAt || null : null,
          detail: fresh ? ctrl.detail || null : null
        });
      }
    }

    const selectedId =
      (translator.connectionId && state.connections[translator.connectionId] ? translator.connectionId : null) ||
      (state.selected && state.connections[state.selected] ? state.selected : null) ||
      connections[0]?.id ||
      null;
    const primaryConn = selectedId ? state.connections[selectedId] : null;
    const hasProvider = !!(primaryConn && (isBuiltInKind(primaryConn.kind) || primaryConn.baseURL || primaryConn.baseUrl));
    const candidateModel = translator.model || primaryConn?.model || null;
    const hasModel = !!(
      hasProvider &&
      candidateModel &&
      (!Array.isArray(primaryConn.models) ||
        primaryConn.models.length === 0 ||
        primaryConn.models.some(m => m.eligible && m.id === candidateModel))
    );
    const activeTranslatorModel = hasModel ? candidateModel : null;
    const ready = !!(translator.enabled && hasProvider && hasModel && routing.interceptActive);

    const buildRouteChainForHealth = () => {
      const chain = [];
      const seen = new Set();
      if (selectedId && activeTranslatorModel) {
        const c = state.connections[selectedId];
        seen.add(`${selectedId}::${activeTranslatorModel}`);
        chain.push({
          connectionId: selectedId,
          connectionName: c?.name || selectedId,
          kind: c?.kind || '',
          model: activeTranslatorModel,
          effort: translator.effort || c?.effort || ''
        });
      }
      for (const fb of Array.isArray(translator.fallbackRoutes) ? translator.fallbackRoutes : []) {
        const fbCid = fb?.connectionId || selectedId;
        const fbConn = fbCid ? state.connections[fbCid] : null;
        const fbModel = fb?.model || fbConn?.model || '';
        if (!fbCid || !fbModel) continue;
        const k = `${fbCid}::${fbModel}`;
        if (seen.has(k)) continue;
        seen.add(k);
        chain.push({
          connectionId: fbCid,
          connectionName: fbConn?.name || fbCid,
          kind: fbConn?.kind || '',
          model: fbModel,
          effort: fb.effort || fbConn?.effort || ''
        });
      }
      if (translator.autoFallback === true && translator.enableCascade !== false) {
        const allowPaid = translator.allowPaidRouterModels === true;
        for (const [otherId, otherConn] of Object.entries(state.connections || {})) {
          if (!otherConn || otherId === selectedId) continue;
          const otherBase = otherConn.baseURL || otherConn.baseUrl || '';
          const isPaidRouter = isMultiModelPaidRouterUrl(otherBase);
          const otherModel =
            isPaidRouter && !allowPaid
              ? (otherConn.model && isFreeModelMeta(otherConn.model)
                  ? otherConn.model
                  : otherConn.models?.find(m => m.eligible && isFreeModelMeta(m))?.id || '')
              : otherConn.model || otherConn.models?.find(m => m.eligible)?.id || '';
          if (!otherModel) continue;
          if (!isBuiltInKind(otherConn.kind) && !otherBase) continue;
          const isLocal = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])/i.test(String(otherConn.baseURL || otherConn.baseUrl || ''));
          if (!isLocal && otherConn.kind !== 'native_cli' && !hasConnectionSecret(otherConn, translator)) continue;
          const k = `${otherId}::${otherModel}`;
          if (seen.has(k)) continue;
          seen.add(k);
          chain.push({
            connectionId: otherId,
            connectionName: otherConn.name || otherId,
            kind: otherConn.kind || '',
            model: otherModel,
            effort: otherConn.effort || ''
          });
        }
      }
      return chain;
    };
    const routeHealthReport = activeRouteHealth.getChainReport(buildRouteChainForHealth());

    return {
      version: pkg.version || '1.0.0',
      uiBuildHash: computeUiBuildHash(),
      selectedId,
      activeModel: activeTranslatorModel,
      activeEffort: translator.effort ?? primaryConn?.effort ?? '',
      desiredRoute: state.desiredRoute ?? 'translate',
      routing,
      plugin: {
        installed: routing.clients.antigravity.active || routing.clients.codex.active,
        enabled: routing.interceptActive,
        clients: routing.clients
      },
      gatewayPort: currentGatewayPort(),
      nativeCdp: nativeBridge ? nativeBridge.getStatus() : null,
      updateStatus: updater ? updater.getStatus() : null,
      routeHealth: routeHealthReport,
      connections,
      models,
      translator: {
        ...sanitizePublicTranslatorSettings(translator),
        hasCustomApiKey: hasStoredCustomApiKey(translator),
        hasCustomApiKey2: hasStoredBackupApiKey(translator),
        codexBackendReady: Boolean(
          (() => {
            const c = jsonRead(path.join(resolvedCodexHome, 'auth.json'), null);
            return c?.tokens?.access_token || c?.OPENAI_API_KEY;
          })()
        ),
        cacheStats: getGlobalTranslationCacheStats(resolvedDataDir),
        enableCascade: translator.enableCascade !== false,
        autoFallback: translator.autoFallback === true,
        translatorModelStats: getGoogleAiModelStats(),
        connectionId: selectedId || null,
        model: activeTranslatorModel || '',
        hasProvider,
        hasModel,
        ready,
        effectiveRoute: routeHealthReport.effectiveRoute,
        status: tState.status || null,
        stats: tState.stats || { userTranslatedCount: 0, agentTranslatedCount: 0 },
        recentTranslations: (tState.recentTranslations || []).slice(-25).reverse()
      },
      languages: LANGUAGES,
      efforts,
      uiState,
      economics: economics.getDashboardData(),
      checkJob: checkJob
        ? {
            id: checkJob.id,
            running: checkJob.running,
            total: checkJob.total,
            done: checkJob.done,
            online: checkJob.online,
            offline: checkJob.offline,
            batchSize: checkJob.batchSize,
            cancelled: checkJob.cancelled,
            error: checkJob.error
          }
        : null
    };
  }

  async function dispatch(action, payload = {}) {
    if (action === 'snapshot') return getSnapshot();

    if (action === 'createConnection') {
      const state = loadState();
      const id = 'conn_' + crypto.randomUUID().replaceAll('-', '').slice(0, 10);
      state.connections[id] = {
        id,
        name: 'Провайдер переводчика',
        kind: 'omniroute',
        baseURL: '',
        baseUrl: '',
        credentialFile: '',
        model: '',
        effort: '',
        models: [],
        fetchedAt: null
      };
      if (!state.selected) state.selected = id;
      saveState(state);
      return { id, saved: true };
    }

    if (action === 'saveConnection') {
      const state = loadState();
      const id = (payload.id || state.selected || 'default').trim();
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw Error('Некорректный ID подключения.');
      const existing = state.connections[id] || {
        id,
        name: payload.name || id,
        kind: 'omniroute',
        baseURL: '',
        credentialFile: '',
        model: '',
        effort: '',
        models: []
      };
      const next = { ...existing };
      const prevOrigin = (() => {
        try { return existing.baseURL ? new URL(existing.baseURL).origin.toLowerCase() : ''; } catch { return ''; }
      })();
      if (typeof payload.name === 'string' && payload.name.trim()) next.name = payload.name.trim();
      if (typeof payload.kind === 'string' && VALID_CONNECTION_KINDS.includes(payload.kind)) {
        next.kind = payload.kind;
      }
      const rawUrl = typeof payload.baseUrl === 'string' ? payload.baseUrl : payload.baseURL;
      if (typeof rawUrl === 'string' && rawUrl.trim()) {
        next.baseURL = normalizeConnectionBaseUrl(next.kind, rawUrl);
        next.baseUrl = next.baseURL;
      }
      const nextOrigin = (() => {
        try { return next.baseURL ? new URL(next.baseURL).origin.toLowerCase() : ''; } catch { return ''; }
      })();
      if (typeof payload.model === 'string' && payload.model.trim()) next.model = payload.model.trim();
      if (typeof payload.effort === 'string') next.effort = payload.effort.trim();
      if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
        next.credentialFile = codec.protect(id, payload.apiKey.trim());
      } else if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin) {
        // Origin changed without reconfirming a credential: clear old credential reference
        next.credentialFile = '';
      }
      next.revision = (Number(existing.revision) || 0) + 1;
      state.connections[id] = next;
      if (payload.primary || !state.selected) state.selected = id;
      saveState(state);
      loadModelState(state);
      if (payload.primary) {
        const nextModel = next.model || next.models?.find(m => m.eligible)?.id || '';
        syncTranslatorSettingsFromConnection(next, nextModel ? { model: nextModel } : {});
      }
      return { id, saved: true, primary: state.selected === id };
    }

    if (action === 'removeConnection') {
      const state = loadState();
      const id = payload.id;
      if (!id || !state.connections[id]) throw Error('Подключение не найдено.');
      delete state.connections[id];
      if (state.selected === id) {
        state.selected = Object.keys(state.connections)[0] || null;
      }
      saveState(state);
      const t = readTranslatorSettings(resolvedDataDir);
      if (t.connectionId === id || !state.connections[t.connectionId]) {
        const fallbackId = state.selected;
        const fallbackConn = fallbackId ? state.connections[fallbackId] : null;
        const fallbackModel = fallbackConn?.model || fallbackConn?.models?.find(m => m.eligible)?.id || '';
        const canStayEnabled = !!(fallbackConn && (isBuiltInKind(fallbackConn.kind) || fallbackConn.baseURL) && fallbackModel);
        syncTranslatorSettingsFromConnection(fallbackConn, {
          enabled: canStayEnabled ? t.enabled : false,
          model: fallbackModel
        });
      }
      return { saved: true };
    }

    if (action === 'refreshModels') {
      const initialState = loadState();
      const id = payload.id || initialState.selected || 'custom-openai';
      const snapConn = initialState.connections[id];
      if (!snapConn) throw Error('Подключение не найдено.');
      const expectedRevision = Number(snapConn.revision) || 0;
      const expectedKind = snapConn.kind;
      const expectedBaseUrl = snapConn.baseURL || snapConn.baseUrl || '';

      let parsed;
      if (snapConn.kind === 'antigravity_direct') {
        parsed = buildAntigravityDirectModelList();
      } else if (snapConn.kind === 'codex_backend') {
        parsed = buildCodexBackendModelList();
      } else if (snapConn.kind === 'native_cli') {
        parsed = buildNativeCliModelList(expectedBaseUrl);
      } else if (snapConn.kind === 'google_ai') {
        const base = normalizeConnectionBaseUrl('google_ai', expectedBaseUrl);
        const tSettings = readTranslatorSettings(resolvedDataDir);
        const key = resolveConnectionSecret(snapConn, tSettings);
        if (!key) throw Error('Укажите API-ключ Google AI.');
        let res;
        try {
          res = await fetchImpl(`${base.replace(/\/+$/, '')}/models?pageSize=100`, {
            headers: { 'x-goog-api-key': key },
            redirect: 'error',
            signal: AbortSignal.timeout(30000)
          });
        } catch {
          throw Error('Не удалось подключиться к Google AI /v1beta/models. Проверьте сеть и ключ.');
        }
        if (!res.ok) throw Error(`Google AI API ответил HTTP ${res.status}.`);
        const body = await res.json();
        const rawModels = Array.isArray(body?.models) ? body.models : [];
        const geminiModels = rawModels
          .filter(m => !Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent'))
          .map(m => ({
            id: String(m.name || '').replace(/^models\//i, ''),
            name: m.displayName || String(m.name || '').replace(/^models\//i, ''),
            owned_by: 'google-ai'
          }))
          .filter(m => m.id && !/(?:embedding|aqa|imagen|veo)/i.test(m.id));
        parsed = parseModels({ data: geminiModels });
      } else {
        if (!expectedBaseUrl) throw Error('Укажите Base URL сервера.');
        const tSettings = readTranslatorSettings(resolvedDataDir);
        const key = resolveConnectionSecret(snapConn, tSettings);
        const isCohereCompat = /^https:\/\/api\.cohere\.(?:ai|com)\/compatibility\/v1\/?$/i.test(expectedBaseUrl);
        const isCloudflareAi = /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[^/]+\/ai\/v1\/?$/i.test(expectedBaseUrl);

        if (isCohereCompat) {
          let cohereParsed = null;
          if (key) {
            try {
              const r = await fetchImpl('https://api.cohere.com/v1/models?endpoint=chat&page_size=50', {
                headers: { Authorization: 'Bearer ' + key },
                redirect: 'error',
                signal: AbortSignal.timeout(20000)
              });
              if (r.ok) {
                const body = await r.json();
                const arr = Array.isArray(body?.models) ? body.models : [];
                const mapped = arr
                  .map(m => ({
                    id: String(m.name || m.id || '').trim(),
                    name: String(m.name || m.id || '').trim(),
                    context: Number(m.context_length) || 128000,
                    owned_by: 'cohere'
                  }))
                  .filter(m => m.id && !/(?:vision|reasoning|embed|rerank|tiny-aya)/i.test(m.id));
                if (mapped.length > 0) cohereParsed = parseModels({ data: mapped });
              }
            } catch {}
          }
          parsed = cohereParsed || parseModels({ data: getProviderPreset('cohere')?.curatedModels || [] });
        } else {
          const headers =
            snapConn.kind === 'anthropic'
              ? { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) }
              : key
                ? { Authorization: 'Bearer ' + key }
                : {};
          let res;
          try {
            res = await fetchImpl(apiEndpoint(expectedBaseUrl, 'models'), {
              headers,
              redirect: 'error',
              signal: AbortSignal.timeout(30000)
            });
          } catch {
            if (isCloudflareAi) {
              parsed = parseModels({ data: getProviderPreset('cloudflare_ai')?.curatedModels || [] });
            } else {
              throw Error('Не удалось подключиться к /v1/models. Проверьте Base URL и сеть.');
            }
          }
          if (!parsed) {
            if (!res.ok) {
              if (isCloudflareAi) {
                parsed = parseModels({ data: getProviderPreset('cloudflare_ai')?.curatedModels || [] });
              } else {
                throw Error(`Сервер моделей ответил HTTP ${res.status}.`);
              }
            } else {
              const body = await res.json();
              const arr = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : null;
              if (arr && arr.length > 0) {
                parsed = parseModels({ data: arr });
              } else if (isCloudflareAi) {
                parsed = parseModels({ data: getProviderPreset('cloudflare_ai')?.curatedModels || [] });
              } else {
                parsed = parseModels(Array.isArray(body) ? { data: body } : body.data ? body : { data: body.models || [] });
              }
            }
          }
        }
      }

      // Re-read fresh state after async network call so concurrent additions/edits/deletions are never discarded
      const freshState = loadState();
      const freshConn = freshState.connections[id];
      if (!freshConn) {
        return { id, count: 0, selectedModel: '', skipped: true, reason: 'connection_deleted' };
      }
      if (
        (Number(freshConn.revision) || 0) !== expectedRevision ||
        freshConn.kind !== expectedKind ||
        (freshConn.baseURL || freshConn.baseUrl || '') !== expectedBaseUrl
      ) {
        return { id, count: 0, selectedModel: freshConn.model || '', skipped: true, reason: 'connection_modified' };
      }

      freshConn.models = parsed;
      freshConn.fetchedAt = new Date().toISOString();
      if (!freshConn.model || !parsed.some(m => m.eligible && m.id === freshConn.model)) {
        const eligibleList = parsed.filter(m => m.eligible);
        const allowPaid = readTranslatorSettings(resolvedDataDir).allowPaidRouterModels === true;
        const freePool =
          isMultiModelPaidRouterUrl(expectedBaseUrl) && !allowPaid
            ? eligibleList.filter(m => isFreeModelMeta(m))
            : [];
        const pickPool = freePool.length > 0 ? freePool : eligibleList;
        const preferred =
          pickPool.find(m => /flash-lite/i.test(m.id)) ||
          pickPool.find(m => /deepseek-v4\.1-flash|command-a-03|command-a-translate|north-small-translate/i.test(m.id)) ||
          pickPool.find(m => /flash/i.test(m.id)) ||
          pickPool[0];
        freshConn.model = preferred?.id ?? '';
      }
      freshState.connections[id] = freshConn;
      if (!freshState.selected) freshState.selected = id;
      saveState(freshState);
      loadModelState(freshState);

      const t = readTranslatorSettings(resolvedDataDir);
      if (!t.connectionId || !t.model) {
        syncTranslatorSettingsFromConnection(freshConn, { model: freshConn.model });
      }
      return { id, count: parsed.filter(m => m.eligible).length, selectedModel: freshConn.model };
    }

    if (action === 'refreshAllModels') {
      const state = loadState();
      const results = [];
      for (const [id, conn] of Object.entries(state.connections)) {
        if (!conn.baseURL && !isBuiltInKind(conn.kind)) continue;
        try {
          const r = await dispatch('refreshModels', { id });
          results.push(r);
        } catch (err) {
          results.push({ id, error: err.message });
        }
      }
      return { results };
    }

    if (action === 'setModelEnabled') {
      const state = loadState();
      const ms = loadModelState(state);
      const k = modelKey(payload.connectionId, payload.model);
      const conn = state.connections[payload.connectionId];
      if (!conn) throw Error('Подключение не найдено.');
      ms.models[k] = {
        ...ms.models[k],
        enabled: payload.enabled === true,
        fingerprint: ms.models[k]?.fingerprint || connFingerprint(conn)
      };
      if (payload.enabled === true && (!conn.model || payload.makeDefault)) {
        conn.model = payload.model;
      }
      saveState(state);
      saveModelState(ms);
      return { saved: true };
    }

    if (action === 'setBulkModelsEnabled') {
      const state = loadState();
      const ms = loadModelState(state);
      for (const item of payload.items || []) {
        const conn = state.connections[item.connectionId];
        if (!conn) continue;
        const k = modelKey(item.connectionId, item.model);
        ms.models[k] = {
          ...ms.models[k],
          enabled: (item.enabled ?? payload.enabled) === true,
          fingerprint: ms.models[k]?.fingerprint || connFingerprint(conn)
        };
      }
      saveModelState(ms);
      return { saved: true };
    }

    if (action === 'checkModels') {
      if (checkJob?.running) throw Error('Проверка уже выполняется.');
      const state = loadState();
      const snap = getSnapshot();
      const savedAllowPaid = readTranslatorSettings(resolvedDataDir).allowPaidRouterModels === true;
      const includePaid =
        typeof payload.includePaid === 'boolean' ? payload.includePaid : savedAllowPaid;
      let skippedPaid = 0;
      const targets = snap.models.filter(m => {
        if (payload.connectionId && m.connectionId !== payload.connectionId) return false;
        if (!includePaid) {
          const conn = state.connections[m.connectionId];
          const base = conn?.baseURL || conn?.baseUrl || '';
          if (isMultiModelPaidRouterUrl(base) && !isFreeModelMeta(m)) {
            skippedPaid++;
            return false;
          }
        }
        return true;
      });
      if (!targets.length) {
        if (skippedPaid > 0) {
          return { started: false, total: 0, skippedPaid, message: 'Платные модели роутера пропущены, чтобы не тратить баланс.' };
        }
        throw Error('Сначала загрузите список моделей.');
      }
      const batchSize = payload.batchSize === 20 ? 20 : 10;
      for (const t of targets) {
        checkQueue.set(modelKey(t.connectionId, t.id), { connectionId: t.connectionId, id: t.id });
      }
      launchChecks(batchSize);
      return { started: true, total: targets.length, skippedPaid, batchSize };
    }

    if (action === 'cancelCheck') {
      checkJob?.controller.abort();
      checkQueue.clear();
      return { cancelled: true };
    }

    if (action === 'toggleTranslator') {
      const current = readTranslatorSettings(resolvedDataDir);
      const nextEnabled = typeof payload.enabled === 'boolean' ? payload.enabled : !current.enabled;
      return dispatch('saveTranslator', { ...payload, enabled: nextEnabled });
    }

    if (action === 'saveTranslator') {
      if (payload.effort && !efforts.includes(payload.effort)) throw Error('Некорректный уровень effort.');
      const patch = { ...payload };
      const current = readTranslatorSettings(resolvedDataDir);
      const state = loadState();
      const candidateCid = patch.connectionId || current.connectionId || state.selected || Object.keys(state.connections)[0] || null;
      const cid = candidateCid && state.connections[candidateCid] ? candidateCid : Object.keys(state.connections)[0] || null;
      const conn = cid ? state.connections[cid] : null;
      patch.connectionId = cid;
      if (conn && !patch.model) {
        patch.model =
          (current.connectionId === cid && current.model ? current.model : '') ||
          conn.model ||
          conn.models?.find(m => m.eligible)?.id ||
          '';
      } else if (!conn) {
        patch.model = '';
      }
      const wantsEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
      if (wantsEnabled) {
        if (!conn || (!isBuiltInKind(conn.kind) && !(conn.baseURL || conn.baseUrl))) {
          const disabled = saveTranslatorSettings(resolvedDataDir, { ...patch, enabled: false, connectionId: null, model: '' });
          syncAgyRulesIfManagedHost(disabled);
          throw Error('Сначала добавьте и настройте API провайдер для переводчика на вкладке «API Провайдеры».');
        }
        if (!patch.model) {
          const disabled = saveTranslatorSettings(resolvedDataDir, { ...patch, enabled: false, connectionId: cid, model: '' });
          syncAgyRulesIfManagedHost(disabled);
          throw Error('Сначала загрузите и выберите модель переводчика.');
        }
      }
      if (conn && patch.model) {
        conn.model = patch.model;
        if (patch.effort !== undefined) conn.effort = patch.effort;
        state.selected = cid;
        saveState(state);
      }
      if (typeof patch.customApiKey2 === 'string' && patch.customApiKey2.trim()) {
        // Encrypt backup Google AI key with OS DPAPI / AES-256-GCM instead of saving plaintext in translator.json
        patch.googleBackupCredentialFile = codec.protect('google_ai_backup_2', patch.customApiKey2.trim());
        delete patch.customApiKey2;
        patch.clearApiKey2 = true;
      } else if (patch.clearApiKey2 === true) {
        patch.clearEncryptedBackupKey = true;
      }
      const saved = syncTranslatorSettingsFromConnection(conn, patch);
      syncAgyRulesIfManagedHost(saved);
      if (typeof patch.checkUpdates === 'boolean') {
        updater?.syncEnabled?.();
      }
      if (nativeBridge) {
        nativeBridge.pushSettings();
        if (saved.enabled && saved.antigravityOutputMode === 'cdp_native' && saved.antigravityAutoAttach !== false) {
          void nativeBridge.reconcile({ startup: false }).catch(() => undefined);
        }
      }
      return {
        saved: true,
        translator: sanitizePublicTranslatorSettings(saved),
        nativeCdp: nativeBridge ? nativeBridge.getStatus() : null,
        updateStatus: updater ? updater.getStatus() : null
      };
    }

    if (action === 'checkUpdate') {
      if (!updater) return { ok: false, available: false, reason: 'updater_unavailable' };
      return await updater.check({
        force: payload.force !== false,
        notify: payload.notify !== false,
        forceNotify: payload.forceNotify !== false
      });
    }

    if (action === 'previewUpdatePopup') {
      if (!updater) return { shown: false, reason: 'updater_unavailable' };
      return updater.previewPopup({ targetLanguage: payload.targetLanguage || null });
    }

    if (action === 'setDefaultModel' || action === 'selectTranslatorModel') {
      const state = loadState();
      const ms = loadModelState(state);
      const cid = payload.connectionId || state.selected || Object.keys(state.connections)[0];
      const conn = state.connections[cid];
      if (!conn) throw Error('Подключение не найдено.');
      if (payload.model) {
        if (!conn.models.some(m => m.eligible && m.id === payload.model)) {
          throw Error('Модель не найдена в каталоге выбранного подключения.');
        }
        conn.model = payload.model;
        ms.models[modelKey(cid, payload.model)] = {
          ...ms.models[modelKey(cid, payload.model)],
          enabled: true,
          fingerprint: connFingerprint(conn)
        };
      }
      if (payload.effort !== undefined) {
        conn.effort = payload.effort;
      }
      state.selected = cid;
      state.connections[cid] = conn;
      saveModelState(ms);
      saveState(state);

      const saved = syncTranslatorSettingsFromConnection(conn, {
        model: conn.model,
        ...(payload.effort !== undefined ? { effort: payload.effort } : {}),
        ...(typeof payload.enabled === 'boolean' ? { enabled: payload.enabled } : {})
      });
      return {
        saved: true,
        connectionId: cid,
        model: conn.model,
        effort: conn.effort,
        translator: sanitizePublicTranslatorSettings(saved)
      };
    }

    if (action === 'testActiveRoute' || action === 'testTranslator') {
      const state = loadState();
      const t = readTranslatorSettings(resolvedDataDir);
      const cid = payload.connectionId || t.connectionId || state.selected || Object.keys(state.connections)[0];
      const conn = state.connections[cid];
      if (!conn) throw Error('Сначала добавьте и настройте API провайдер для переводчика.');
      const modelId = payload.model || t.model || conn.model || conn.models?.find(m => m.eligible)?.id;
      if (!modelId) throw Error('Сначала выберите модель переводчика.');
      const key = resolveConnectionSecret(conn, t);
      const t0 = Date.now();
      const sampleInput = payload.sampleText || 'Привет! Проверь файл `src/app.mjs` и переменную `user_count`.';
      const toEn = await translateText({
        text: sampleInput,
        targetLanguage: 'en',
        connection: { ...conn, dataDir: resolvedDataDir, model: modelId },
        apiKey: key,
        model: modelId,
        effort: payload.effort ?? t.effort ?? '',
        dataDir: resolvedDataDir,
        routeHealth: activeRouteHealth,
        timeoutMs: 30000,
        fetchImpl
      });
      const latencyMs = Date.now() - t0;
      const ms = loadModelState(state);
      const k = modelKey(cid, modelId);
      ms.models[k] = {
        ...ms.models[k],
        status: 'online',
        detail: `Перевод выполнен (${latencyMs} мс): ${toEn.text}`,
        fingerprint: connFingerprint(conn),
        checkedAt: new Date().toISOString()
      };
      saveModelState(ms);
      return {
        status: 'online',
        detail: `Перевод User → EN (${latencyMs} мс): "${toEn.text}"`,
        translatedSample: toEn.text,
        connectionId: cid,
        model: toEn.model || modelId,
        latencyMs
      };
    }

    if (action === 'saveFallbackRoutes') {
      const list = Array.isArray(payload.fallbackRoutes) ? payload.fallbackRoutes : [];
      const saved = saveTranslatorSettings(resolvedDataDir, { fallbackRoutes: list });
      return { saved: true, fallbackRoutes: saved.fallbackRoutes };
    }

    if (action === 'resetRouteHealth') {
      if (payload?.key) activeRouteHealth.resetRoute(String(payload.key));
      else activeRouteHealth.resetAll();
      return { reset: true, routeHealth: getSnapshot().routeHealth };
    }

    if (action === 'testCodexPipeline') {
      const t = readTranslatorSettings(resolvedDataDir);
      const route = typeof resolveRoute === 'function' ? await resolveRoute(t) : null;
      if (!route?.connection || !route?.model) {
        throw Error('Сначала настройте провайдер и модель переводчика.');
      }
      const routing = collectMultiClientRouting();
      const sampleRu = 'В Кодексе проверь файл `src/bridge.mjs` и статус `codex_proxy`.';
      const t0 = Date.now();
      let toEn;
      let backRu;
      let enMs = 0;
      let ruMs = 0;
      try {
        toEn = await translateText({
          text: sampleRu,
          targetLanguage: 'en',
          connection: route.connection,
          apiKey: route.apiKey,
          apiKeys: route.apiKeys,
          model: route.model,
          effort: route.effort || t.effort || '',
          fallbackRoutes: route.fallbackRoutes || [],
          instructions: t.instructions || '',
          timeoutMs: 30000,
          dataDir: resolvedDataDir,
          routeHealth: activeRouteHealth,
          disableCache: true,
          fetchImpl
        });
        enMs = Date.now() - t0;
        const t1 = Date.now();
        backRu = await translateText({
          text: toEn.text,
          targetLanguage: t.targetLanguage || 'ru',
          connection: route.connection,
          apiKey: route.apiKey,
          apiKeys: route.apiKeys,
          model: route.model,
          effort: route.effort || t.effort || '',
          fallbackRoutes: route.fallbackRoutes || [],
          instructions: t.instructions || '',
          timeoutMs: 30000,
          dataDir: resolvedDataDir,
          routeHealth: activeRouteHealth,
          disableCache: true,
          fetchImpl
        });
        ruMs = Date.now() - t1;
      } catch (err) {
        return {
          ok: false,
          liveOk: false,
          primaryOk: false,
          usedFallback: false,
          cacheUsed: false,
          codexRouted: routing.codexInterceptActive,
          codexTarget: routing.clients.codex.target,
          fullyReady: false,
          placeholdersOk: false,
          error: err.message || 'Pipeline live check failed',
          detail: `Live check failed: ${err.message || 'error'} (Codex routing: ${routing.codexInterceptActive ? 'active' : 'inactive'})`,
          routeHealth: getSnapshot().routeHealth
        };
      }
      const placeholdersOk =
        toEn.text.includes('src/bridge.mjs') &&
        toEn.text.includes('codex_proxy') &&
        backRu.text.includes('src/bridge.mjs') &&
        backRu.text.includes('codex_proxy');
      const cacheUsed = Boolean(toEn.cached || backRu.cached);
      const liveOk = !cacheUsed;
      const modelIn = toEn.model || route.model;
      const modelOut = backRu.model || route.model;
      const usedFallback = modelIn !== route.model || modelOut !== route.model;
      const primaryOk = liveOk && !usedFallback;
      const ok = Boolean(liveOk && placeholdersOk);
      const fullyReady = Boolean(ok && routing.codexInterceptActive);
      return {
        ok,
        liveOk,
        primaryOk,
        cacheUsed,
        codexRouted: routing.codexInterceptActive,
        codexTarget: routing.clients.codex.target,
        fullyReady,
        modelIn,
        modelOut,
        usedFallback,
        enMs,
        ruMs,
        placeholdersOk,
        sampleEn: toEn.text,
        sampleRuBack: backRu.text,
        detail: `${fullyReady ? 'Codex OK' : ok ? 'Translator OK (Codex routing inactive)' : 'Codex WARN'} (${enMs + ruMs} мс · ${modelIn} → ${modelOut} · маркеры ${placeholdersOk ? 'OK' : 'WARN'}): "${toEn.text}" → "${backRu.text}"`,
        routeHealth: getSnapshot().routeHealth
      };
    }

    if (action === 'detectProviders') {
      const presets = await detectLocalProviders({ dataDir: resolvedDataDir, codexHome: resolvedCodexHome, fetchImpl });
      return { presets };
    }

    if (action === 'addPresetConnection') {
      const preset = getProviderPreset(payload.presetId);
      if (!preset) throw Error('Неизвестный пресет провайдера.');
      const state = loadState();
      const prevSelected = state.selected || null;
      const wantsPrimary = payload.primary === true || !prevSelected;
      const id = 'conn_' + crypto.randomUUID().replaceAll('-', '').slice(0, 10);
      let rawBaseUrl = String(payload.baseUrl || preset.baseUrl || '').trim();
      if (!rawBaseUrl && preset.urlTemplate) {
        const acct = String(payload.accountId || '').trim();
        if (acct) {
          if (!/^[a-zA-Z0-9_-]{8,80}$/.test(acct)) {
            throw Error('Некорректный Account ID (ожидаются буквы/цифры без пробелов).');
          }
          rawBaseUrl = preset.urlTemplate.replace('{ACCOUNT_ID}', acct);
        }
      }
      const baseURL = normalizeConnectionBaseUrl(preset.kind, rawBaseUrl);
      const seededModels =
        Array.isArray(preset.curatedModels) && preset.curatedModels.length > 0
          ? parseModels({ data: preset.curatedModels })
          : [];
      const conn = {
        id,
        name: String(payload.name || preset.name).trim(),
        kind: preset.kind,
        baseURL,
        baseUrl: baseURL,
        credentialFile: '',
        model: seededModels.find(m => m.eligible)?.id || '',
        effort: '',
        models: seededModels,
        fetchedAt: seededModels.length > 0 ? new Date().toISOString() : null,
        revision: 1
      };
      if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
        conn.credentialFile = codec.protect(id, payload.apiKey.trim());
      }
      state.connections[id] = conn;
      saveState(state);

      let modelsCount = seededModels.filter(m => m.eligible).length;
      let selectedModel = conn.model;
      let refreshError = null;
      const canAutoLoad =
        preset.kind === 'native_cli' ||
        preset.kind === 'antigravity_direct' ||
        preset.kind === 'codex_backend' ||
        (Boolean(conn.credentialFile) && Boolean(baseURL)) ||
        (!preset.requiresKey && Boolean(baseURL));
      if (canAutoLoad) {
        try {
          const r = await dispatch('refreshModels', { id });
          modelsCount = r.count || modelsCount;
          selectedModel = r.selectedModel || selectedModel;
        } catch (err) {
          refreshError = err.message;
        }
      }

      let activated = false;
      let activationStatus = 'added';
      const hasAuthIfRequired = !preset.requiresKey || Boolean(conn.credentialFile);
      if (wantsPrimary) {
        const freshState = loadState();
        const freshConn = freshState.connections[id];
        const validModel =
          selectedModel ||
          freshConn?.model ||
          freshConn?.models?.find(m => m.eligible)?.id ||
          '';
        if (freshConn && validModel && hasAuthIfRequired) {
          freshConn.model = validModel;
          freshState.selected = id;
          freshState.connections[id] = freshConn;
          saveState(freshState);
          syncTranslatorSettingsFromConnection(freshConn, { model: validModel });
          activated = true;
          activationStatus = 'active';
        } else if (!hasAuthIfRequired) {
          activationStatus = 'pending_key';
        } else {
          activationStatus = refreshError ? 'failed' : 'pending_model';
        }
      } else if (!hasAuthIfRequired) {
        activationStatus = 'pending_key';
      }

      return {
        id,
        presetId: preset.id,
        name: conn.name,
        kind: conn.kind,
        modelsCount,
        selectedModel,
        refreshError,
        activated,
        activationStatus
      };
    }

    if (action === 'recommendModels') {
      const state = loadState();
      const t = readTranslatorSettings(resolvedDataDir);
      const cid = payload.connectionId || state.selected || t.connectionId || Object.keys(state.connections)[0];
      const conn = state.connections[cid];
      if (!conn) throw Error('Подключение не найдено.');

      let activeConn = conn;
      if (payload.refresh === true || !Array.isArray(conn.models) || !conn.models.length) {
        await dispatch('refreshModels', { id: cid });
        activeConn = loadState().connections[cid] || conn;
      }

      const allEligible = (activeConn.models || []).filter(m => m.eligible !== false);
      const isPaidRouter = isMultiModelPaidRouterUrl(activeConn.baseURL || activeConn.baseUrl || '');
      const includePaid =
        typeof payload.includePaid === 'boolean' ? payload.includePaid : t.allowPaidRouterModels === true;
      const freeOnly = isPaidRouter && !includePaid ? allEligible.filter(m => isFreeModelMeta(m)) : [];
      const eligibleModels = isPaidRouter && !includePaid ? freeOnly : allEligible;
      const initialRank = recommendBestModels(eligibleModels, {
        kind: activeConn.kind,
        baseUrl: activeConn.baseURL || activeConn.baseUrl || ''
      });

      const liveResults = {};
      let testedCount = 0;
      const shouldLiveTest = payload.liveTest !== false && eligibleModels.length > 0;
      if (shouldLiveTest) {
        const key = resolveConnectionSecret(activeConn, t);
        const topCandidates = initialRank.candidates.slice(0, Math.min(Math.max(Number(payload.topN) || 3, 1), 3));
        const ms = loadModelState(loadState());
        const fp = connFingerprint(activeConn);
        const sample = 'Привет! Проверь файл `src/app.mjs` и переменную `user_count`.';
        for (const cand of topCandidates) {
          testedCount++;
          const t0 = Date.now();
          try {
            const res = await translateText({
              text: sample,
              targetLanguage: 'en',
              connection: { ...activeConn, dataDir: resolvedDataDir, model: cand.id },
              apiKey: key,
              model: cand.id,
              effort: isNonThinkingFlashLite(cand.id) ? 'none' : '',
              timeoutMs: 22000,
              strictSingleModel: true,
              disableCache: true,
              fetchImpl
            });
            const latencyMs = Date.now() - t0;
            const outText = String(res?.text || '').trim();
            const normExpected = String(cand.id || '').replace(/^models\//i, '');
            const normServed = String(res?.model || cand.id || '').replace(/^models\//i, '');
            const exactModelMatched = normServed === normExpected;
            const placeholdersOk = outText.includes('src/app.mjs') && outText.includes('user_count');
            const isOnline = Boolean(outText && exactModelMatched);
            liveResults[cand.id] = {
              status: isOnline ? 'online' : 'offline',
              latencyMs,
              placeholdersOk: isOnline ? placeholdersOk : false,
              detail: isOnline
                ? `OK (${latencyMs} мс): ${outText.slice(0, 80)}`
                : !exactModelMatched
                  ? `Модель заменена ответом ${normServed}`
                  : 'Пустой ответ'
            };
            ms.models[modelKey(cid, cand.id)] = {
              ...ms.models[modelKey(cid, cand.id)],
              status: isOnline ? 'online' : 'offline',
              detail: liveResults[cand.id].detail,
              fingerprint: fp,
              checkedAt: new Date().toISOString()
            };
          } catch (err) {
            liveResults[cand.id] = {
              status: 'offline',
              latencyMs: Date.now() - t0,
              placeholdersOk: false,
              error: err.message || 'Ошибка проверки'
            };
            ms.models[modelKey(cid, cand.id)] = {
              ...ms.models[modelKey(cid, cand.id)],
              status: 'offline',
              detail: err.message || 'Ошибка проверки',
              fingerprint: fp,
              checkedAt: new Date().toISOString()
            };
          }
        }
        saveModelState(ms);
      }

      const finalRank = recommendBestModels(eligibleModels, {
        kind: activeConn.kind,
        baseUrl: activeConn.baseURL || activeConn.baseUrl || '',
        liveResults
      });
      return {
        connectionId: cid,
        best: finalRank.best,
        candidates: finalRank.candidates.slice(0, 6),
        testedCount
      };
    }

    if (action === 'applyRecommendedModel') {
      const state = loadState();
      const cid = payload.connectionId || state.selected;
      const conn = state.connections[cid];
      if (!conn) throw Error('Подключение не найдено.');
      const modelId = String(payload.model || '').trim();
      if (!modelId) throw Error('Модель не указана.');
      conn.model = modelId;
      conn.effort = isNonThinkingFlashLite(modelId) ? 'none' : '';
      state.connections[cid] = conn;
      if (payload.makePrimary !== false) state.selected = cid;
      saveState(state);
      syncTranslatorSettingsFromConnection(conn, {
        model: modelId,
        effort: conn.effort
      });
      return { saved: true, connectionId: cid, model: modelId };
    }

    if (action === 'switchRoute') {
      const normRoute = payload.route === 'omniroute' || payload.route === 'translate' ? 'translate' : 'base';
      const state = loadState();
      state.desiredRoute = normRoute;
      saveState(state);
      const routing = applyCodexRoute(normRoute);
      if (normRoute === 'base' && payload.disableTranslator) {
        saveTranslatorSettings(resolvedDataDir, { enabled: false });
      }
      return { ...routing, desiredRoute: normRoute };
    }

    if (action === 'installPlugin') {
      const state = loadState();
      state.desiredRoute = 'translate';
      saveState(state);
      const routing = applyCodexRoute('translate');
      syncAgyRulesIfManagedHost(readTranslatorSettings(resolvedDataDir));
      nativeBridge?.pushSettings();
      return { installed: true, enabled: true, routing, desktopRestart: { restarted: false, relaunched: false } };
    }

    if (action === 'disablePlugin') {
      const state = loadState();
      state.desiredRoute = 'base';
      saveState(state);
      const saved = saveTranslatorSettings(resolvedDataDir, { enabled: false });
      syncAgyRulesIfManagedHost(saved);
      nativeBridge?.pushSettings(false);
      const routing = applyCodexRoute('base');
      return { disabled: true, desiredRoute: 'base', routing, desktopRestart: { restarted: false, relaunched: false } };
    }

    if (action === 'inspectNative') {
      if (!nativeBridge) throw Error('Native CDP bridge недоступен в этом контроллере.');
      const reports = await nativeBridge.inspect();
      return { reports, nativeCdp: nativeBridge.getStatus() };
    }

    if (action === 'attachNative') {
      if (!nativeBridge) throw Error('Native CDP bridge недоступен в этом контроллере.');
      const nativeCdp = await nativeBridge.attach();
      return { attached: Boolean(nativeCdp.attached), nativeCdp };
    }

    if (action === 'detachNative') {
      if (!nativeBridge) throw Error('Native CDP bridge недоступен в этом контроллере.');
      const nativeCdp = await nativeBridge.detach({ manual: true });
      return { attached: Boolean(nativeCdp.attached), nativeCdp };
    }

    if (action === 'reconcileNative') {
      if (!nativeBridge) throw Error('Native CDP bridge недоступен в этом контроллере.');
      const nativeCdp = await nativeBridge.reconcile({ startup: Boolean(payload?.startup) });
      return { nativeCdp };
    }

    if (action === 'configureShortcuts') {
      return configureAntigravityShortcuts({ dryRun: Boolean(payload?.dryRun) });
    }

    if (action === 'clearNativeHistory') {
      if (!nativeBridge) throw Error('Native CDP bridge недоступен в этом контроллере.');
      return nativeBridge.clearHistory();
    }

    if (action === 'clearTranslationCache') {
      clearGlobalTranslationCache(resolvedDataDir);
      return { cleared: true, cacheStats: getGlobalTranslationCacheStats(resolvedDataDir) };
    }

    if (action === 'saveBackupGoogleKey') {
      const rawKey = String(payload.apiKey || '').trim();
      if (!rawKey) throw Error('Укажите резервный API-ключ Google AI.');
      const encryptedPath = codec.protect('google_ai_backup_2', rawKey);
      saveTranslatorSettings(resolvedDataDir, {
        googleBackupCredentialFile: encryptedPath,
        clearApiKey2: true
      });
      return { saved: true, hasCustomApiKey2: true };
    }

    if (action === 'clearBackupGoogleKey') {
      const cur = readTranslatorSettings(resolvedDataDir);
      if (cur.googleBackupCredentialFile && fs.existsSync(cur.googleBackupCredentialFile)) {
        try {
          fs.rmSync(cur.googleBackupCredentialFile, { force: true });
        } catch {}
      }
      saveTranslatorSettings(resolvedDataDir, {
        clearApiKey2: true,
        clearEncryptedBackupKey: true
      });
      return { cleared: true, hasCustomApiKey2: false };
    }

    if (action === 'getLiveChat') {
      if (!onAntigravityChatAction) throw Error('Live Chat недоступен в этом контроллере.');
      return await onAntigravityChatAction('antigravityGetLiveChat', payload);
    }

    if (action === 'retranslateTurn') {
      if (!onAntigravityChatAction) throw Error('Retranslate недоступен в этом контроллере.');
      return await onAntigravityChatAction('antigravityRetranslateTurn', payload);
    }

    if (action === 'saveUiState') {
      const current = jsonRead(uiStateFile, {});
      const next = { ...current, ...payload };
      writeJSON(uiStateFile, next);
      return { saved: true, uiState: next };
    }

    if (action === 'getEconomics') return economics.getDashboardData();

    if (action === 'syncEconomicsPricing') {
      const syncRes = await economics.startAutoPricingSync({
        intervalMs: payload?.intervalMs || pricingSyncIntervalMs,
        fetchImpl,
        pricingUrl: payload?.pricingUrl || pricingUrl,
        runImmediately: true
      });
      return { ...syncRes, economics: economics.getDashboardData() };
    }

    if (action === 'saveEconomicsPricing') {
      const pricing = economics.setPricing(payload || {});
      return { saved: true, pricing, economics: economics.getDashboardData() };
    }

    if (action === 'saveModelRate') {
      const rate = economics.setModelRate(payload?.modelId || payload?.id, payload || {});
      return { saved: true, rate, economics: economics.getDashboardData() };
    }

    if (action === 'resetModelRate') {
      const rate = economics.resetModelRate(payload?.modelId || payload?.id);
      return { reset: true, rate, economics: economics.getDashboardData() };
    }

    if (action === 'resetEconomicsSession') {
      return { reset: true, economics: economics.resetSession() };
    }

    if (action === 'exportEconomics') {
      return economics.exportData(payload?.format || 'json');
    }

    if (action === 'restartDesktop') {
      return { restarted: false, relaunched: false };
    }

    if (action === 'startTray') {
      return { started: false };
    }

    throw Error(`Неизвестное действие: ${action}`);
  }

  function isAllowedUiOrigin(originHeader, reqPort) {
    if (!originHeader) return true;
    try {
      const u = new URL(originHeader);
      return (
        u.protocol === 'http:' &&
        (u.hostname === '127.0.0.1' || u.hostname === 'localhost') &&
        Number(u.port || 80) === Number(reqPort || currentGatewayPort())
      );
    } catch {
      return false;
    }
  }

  async function handleHttpRequest(req, res, pathname) {
    const reqPort = Number(
      req.socket?.localPort ||
        String(req.headers.host || '').split(':')[1] ||
        currentGatewayPort()
    );

    if (
      req.method === 'GET' &&
      (pathname === '/' || pathname === '/index.html' || pathname === '/style.css' || pathname === '/renderer.js' || pathname === '/icon.svg')
    ) {
      const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      if (secFetchSite === 'cross-site' || !isAllowedUiOrigin(req.headers.origin, reqPort)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden cross-origin asset request' }));
        return true;
      }
      const filePath =
        pathname === '/icon.svg'
          ? path.join(assetsDir, 'icon.svg')
          : path.resolve(uiDir, pathname === '/' ? 'index.html' : pathname.slice(1));
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const mimeTypes = {
          '.html': 'text/html; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.js': 'application/javascript; charset=utf-8',
          '.svg': 'image/svg+xml'
        };
        const ext = path.extname(filePath);
        res.writeHead(200, {
          'content-type': mimeTypes[ext] || 'application/octet-stream',
          'cache-control': 'no-store, no-cache, must-revalidate',
          pragma: 'no-cache'
        });
        if (pathname === '/renderer.js') {
          const rawJs = fs.readFileSync(filePath, 'utf8');
          res.end(`window.__CT_ADMIN_TOKEN__ = ${JSON.stringify(adminToken)};\n` + rawJs);
        } else {
          res.end(fs.readFileSync(filePath));
        }
        return true;
      }
    }

    if (pathname === '/api/live-chat') {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Method Not Allowed' }));
        return true;
      }
      const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      if (secFetchSite === 'cross-site' || !isAllowedUiOrigin(req.headers.origin, reqPort)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden cross-origin request' }));
        return true;
      }
      try {
        const urlObj = new URL(req.url || '/api/live-chat', `http://127.0.0.1:${reqPort}`);
        const conversationId = urlObj.searchParams.get('conversationId') || '';
        const etag = urlObj.searchParams.get('etag') || '';
        const value = await dispatch('getLiveChat', { conversationId, etag });
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' });
        res.end(JSON.stringify({ ok: true, value }));
      } catch (err) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return true;
    }

    if (pathname === '/api/action') {
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Method Not Allowed' }));
        return true;
      }
      const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden cross-site request' }));
        return true;
      }
      if (!isAllowedUiOrigin(req.headers.origin, reqPort) || !isAllowedUiOrigin(req.headers.referer, reqPort)) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden origin' }));
        return true;
      }
      const contentType = String(req.headers['content-type'] || '').trim();
      if (!/^application\/json\b/i.test(contentType)) {
        res.writeHead(415, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Content-Type must be application/json' }));
        return true;
      }
      const suppliedToken =
        String(req.headers['x-codex-translate-token'] || '').trim() ||
        String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      if (!suppliedToken || suppliedToken !== adminToken) {
        res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Missing or invalid management token' }));
        return true;
      }
      const rawBuf = await readRequestBuffer(req, 16 * 1024 * 1024);
      const raw = decodeRequestBuffer(rawBuf, req.headers['content-encoding']);
      const { action, payload } = JSON.parse(raw || '{}');
      try {
        const value = await dispatch(action, payload || {});
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, value }));
      } catch (err) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return true;
    }

    return false;
  }

  function bootstrap() {
    const state = loadState();
    saveState(state);
    loadModelState(state);
    if (autoSyncPricing) {
      void economics
        .startAutoPricingSync({
          intervalMs: pricingSyncIntervalMs,
          fetchImpl,
          pricingUrl,
          runImmediately: true
        })
        .catch(() => {});
    }
    // Auto-populate model catalog on startup if an HTTP connection has none yet
    for (const [cid, conn] of Object.entries(state.connections)) {
      if (!isBuiltInKind(conn.kind) && conn.baseURL && (!conn.models || conn.models.length === 0)) {
        void dispatch('refreshModels', { id: cid }).catch(() => {});
      }
    }
  }

  return {
    bootstrap,
    dispatch,
    getSnapshot,
    loadState,
    resolveConnectionSecret,
    resolveGoogleBackupSecret,
    handleHttpRequest,
    close: () => {
      checkJob?.controller.abort();
      checkQueue.clear();
      economics.stopAutoPricingSync();
    }
  };
}
