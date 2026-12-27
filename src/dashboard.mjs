import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  efforts,
  normalizeURL,
  parseModels,
  normalizeModel,
  translateBridgeConfig,
  isOwnTranslateBridgeUrl,
  extractRootOpenaiBaseUrl,
  patchCodexTranslate,
  stripCodexTranslate,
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
  readTranslatorState,
  getGoogleAiModelStats,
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
  const uiDir = path.join(traRoot, 'ui');
  const assetsDir = path.join(traRoot, 'assets');
  const helper = path.join(traRoot, 'Credential.ps1');
  const pkg = jsonRead(path.join(traRoot, 'package.json'), { name: 'tra-translator', version: '1.0.0' });

  const stateFile = path.join(resolvedDataDir, 'state.json');
  const modelStateFile = path.join(resolvedDataDir, 'model-state.json');
  const uiStateFile = path.join(resolvedDataDir, 'provider-ui-state.json');

  const keyCache = new Map();
  const codec = keyCodec || {
    protect: (id, plainKey) => {
      const credFile = path.join(resolvedDataDir, 'credentials', `${id}-${crypto.randomUUID()}.dpapi`);
      if (process.platform === 'win32' && fs.existsSync(helper)) {
        credential(helper, 'Protect', credFile, plainKey);
      } else {
        credential(helper, 'Protect', credFile, plainKey, { platform: 'posix' });
      }
      keyCache.set(credFile, plainKey);
      return credFile;
    },
    read: credFile => {
      if (!credFile) return '';
      if (keyCache.has(credFile)) return keyCache.get(credFile);
      const plain =
        process.platform === 'win32' && fs.existsSync(helper)
          ? credential(helper, 'Read', credFile)
          : credential(helper, 'Read', credFile, undefined, { platform: 'posix' });
      keyCache.set(credFile, plain);
      return plain;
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
    if (conn?.credentialFile && fs.existsSync(conn.credentialFile)) {
      try {
        const dec = codec.read(conn.credentialFile);
        if (dec) return dec;
      } catch {}
    }
    if (conn && tSettings?.customApiKey && (!conn.connectionId || conn.id === tSettings.connectionId || conn.id === 'custom-openai')) {
      return String(tSettings.customApiKey);
    }
    return '';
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
    if (tSettings?.providerKeys?.[conn?.id]) return true;
    if (tSettings?.customApiKey && (conn?.id === tSettings.connectionId || conn?.id === 'custom-openai')) return true;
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
      if (tSettings.customApiKey && inferredKind !== 'codex_backend') {
        try {
          credFile = codec.protect(customId, String(tSettings.customApiKey));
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
    if (!process.env.TRA_GEMINI_DIR && resolvedCodexHome !== path.join(home, '.codex')) {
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
      if (!fs.existsSync(baselinePath)) {
        atomicWrite(baselinePath, raw);
      }
      const next = patchCodexTranslate(raw, translateBridgeConfig(currentGatewayBaseUrl()), true, [currentGatewayBaseUrl()]);
      atomicWrite(cfgPath, next);
    } else {
      const baseline = fs.existsSync(baselinePath) ? fs.readFileSync(baselinePath, 'utf8') : '';
      const next = stripCodexTranslate(raw, baseline, [currentGatewayBaseUrl()]);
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
      connections,
      models,
      translator: {
        ...translator,
        customApiKey: undefined,
        customApiKey2: undefined,
        providerKeys: undefined,
        hasCustomApiKey: Boolean(translator.customApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
        hasCustomApiKey2: Boolean(translator.customApiKey2 || translator.providerKeys?.['google-ai-2']),
        enableCascade: translator.enableCascade !== false,
        translatorModelStats: getGoogleAiModelStats(),
        connectionId: selectedId || null,
        model: activeTranslatorModel || '',
        hasProvider,
        hasModel,
        ready,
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
      if (typeof payload.name === 'string' && payload.name.trim()) next.name = payload.name.trim();
      if (typeof payload.kind === 'string' && VALID_CONNECTION_KINDS.includes(payload.kind)) {
        next.kind = payload.kind;
      }
      const rawUrl = typeof payload.baseUrl === 'string' ? payload.baseUrl : payload.baseURL;
      if (typeof rawUrl === 'string' && rawUrl.trim()) {
        next.baseURL = normalizeConnectionBaseUrl(next.kind, rawUrl);
        next.baseUrl = next.baseURL;
      }
      if (typeof payload.model === 'string' && payload.model.trim()) next.model = payload.model.trim();
      if (typeof payload.effort === 'string') next.effort = payload.effort.trim();
      if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
        next.credentialFile = codec.protect(id, payload.apiKey.trim());
      }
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
      const state = loadState();
      const id = payload.id || state.selected || 'custom-openai';
      const conn = state.connections[id];
      if (!conn) throw Error('Подключение не найдено.');

      let parsed;
      if (conn.kind === 'antigravity_direct') {
        parsed = buildAntigravityDirectModelList();
      } else if (conn.kind === 'codex_backend') {
        parsed = buildCodexBackendModelList();
      } else if (conn.kind === 'native_cli') {
        parsed = buildNativeCliModelList(conn.baseURL || conn.baseUrl);
      } else if (conn.kind === 'google_ai') {
        const base = normalizeConnectionBaseUrl('google_ai', conn.baseURL || conn.baseUrl);
        const tSettings = readTranslatorSettings(resolvedDataDir);
        const key = resolveConnectionSecret(conn, tSettings);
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
        if (!conn.baseURL) throw Error('Укажите Base URL сервера.');
        const tSettings = readTranslatorSettings(resolvedDataDir);
        const key = resolveConnectionSecret(conn, tSettings);
        const headers =
          conn.kind === 'anthropic'
            ? { 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key } : {}) }
            : key
              ? { Authorization: 'Bearer ' + key }
              : {};
        let res;
        try {
          res = await fetchImpl(apiEndpoint(conn.baseURL, 'models'), {
            headers,
            redirect: 'error',
            signal: AbortSignal.timeout(30000)
          });
        } catch {
          throw Error('Не удалось подключиться к /v1/models. Проверьте Base URL и сеть.');
        }
        if (!res.ok) throw Error(`Сервер моделей ответил HTTP ${res.status}.`);
        const body = await res.json();
        parsed = parseModels(Array.isArray(body) ? { data: body } : body.data ? body : { data: body.models || [] });
      }

      conn.models = parsed;
      conn.fetchedAt = new Date().toISOString();
      if (!conn.model || !parsed.some(m => m.eligible && m.id === conn.model)) {
        const preferred =
          parsed.find(m => m.eligible && /flash-lite/i.test(m.id)) ||
          parsed.find(m => m.eligible && /flash/i.test(m.id)) ||
          parsed.find(m => m.eligible);
        conn.model = preferred?.id ?? '';
      }
      state.connections[id] = conn;
      if (!state.selected) state.selected = id;
      saveState(state);
      loadModelState(state);

      const t = readTranslatorSettings(resolvedDataDir);
      if (!t.connectionId || !t.model) {
        syncTranslatorSettingsFromConnection(conn, { model: conn.model });
      }
      return { id, count: parsed.filter(m => m.eligible).length, selectedModel: conn.model };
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
      const snap = getSnapshot();
      const targets = snap.models.filter(m => !payload.connectionId || m.connectionId === payload.connectionId);
      if (!targets.length) throw Error('Сначала загрузите список моделей.');
      const batchSize = payload.batchSize === 20 ? 20 : 10;
      for (const t of targets) {
        checkQueue.set(modelKey(t.connectionId, t.id), { connectionId: t.connectionId, id: t.id });
      }
      launchChecks(batchSize);
      return { started: true, total: targets.length, batchSize };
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
      const saved = syncTranslatorSettingsFromConnection(conn, patch);
      syncAgyRulesIfManagedHost(saved);
      if (nativeBridge) {
        nativeBridge.pushSettings();
        if (saved.enabled && saved.antigravityOutputMode === 'cdp_native' && saved.antigravityAutoAttach !== false) {
          void nativeBridge.reconcile({ startup: false }).catch(() => undefined);
        }
      }
      return {
        saved: true,
        translator: { ...saved, customApiKey: undefined, customApiKey2: undefined, providerKeys: undefined },
        nativeCdp: nativeBridge ? nativeBridge.getStatus() : null
      };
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
        translator: { ...saved, customApiKey: undefined, customApiKey2: undefined, providerKeys: undefined }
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
        model: modelId,
        latencyMs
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
      const id = 'conn_' + crypto.randomUUID().replaceAll('-', '').slice(0, 10);
      const baseURL = normalizeConnectionBaseUrl(preset.kind, payload.baseUrl || preset.baseUrl || '');
      const conn = {
        id,
        name: String(payload.name || preset.name).trim(),
        kind: preset.kind,
        baseURL,
        baseUrl: baseURL,
        credentialFile: '',
        model: '',
        effort: '',
        models: [],
        fetchedAt: null
      };
      if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
        conn.credentialFile = codec.protect(id, payload.apiKey.trim());
      }
      state.connections[id] = conn;
      if (payload.primary || !state.selected) state.selected = id;
      saveState(state);

      let modelsCount = 0;
      let selectedModel = '';
      let refreshError = null;
      const canAutoLoad =
        preset.kind === 'native_cli' ||
        preset.kind === 'antigravity_direct' ||
        preset.kind === 'codex_backend' ||
        Boolean(conn.credentialFile) ||
        (!preset.requiresKey && Boolean(baseURL));
      if (canAutoLoad) {
        try {
          const r = await dispatch('refreshModels', { id });
          modelsCount = r.count || 0;
          selectedModel = r.selectedModel || '';
        } catch (err) {
          refreshError = err.message;
        }
      }
      return { id, presetId: preset.id, name: conn.name, kind: conn.kind, modelsCount, selectedModel, refreshError };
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

      const eligibleModels = (activeConn.models || []).filter(m => m.eligible !== false);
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
              fetchImpl
            });
            const latencyMs = Date.now() - t0;
            const outText = String(res?.text || '').trim();
            const placeholdersOk = outText.includes('src/app.mjs') && outText.includes('user_count');
            liveResults[cand.id] = {
              status: outText ? 'online' : 'offline',
              latencyMs,
              placeholdersOk,
              detail: outText ? `OK (${latencyMs} мс): ${outText.slice(0, 80)}` : 'Пустой ответ'
            };
            ms.models[modelKey(cid, cand.id)] = {
              ...ms.models[modelKey(cid, cand.id)],
              status: outText ? 'online' : 'offline',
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
      return { cleared: true };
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
    handleHttpRequest,
    close: () => {
      checkJob?.controller.abort();
      checkQueue.clear();
      economics.stopAutoPricingSync();
    }
  };
}
