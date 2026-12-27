import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { jsonRead, writeJSON } from './lib.mjs';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';

export const ANTIGRAVITY_RUNTIME_BASE_URLS = [
  'https://daily-cloudcode-pa.googleapis.com',
  'https://cloudcode-pa.googleapis.com'
];

export const ANTIGRAVITY_BOOTSTRAP_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';

export const ANTIGRAVITY_DEFAULT_SYSTEM =
  'You are Antigravity, a powerful agentic AI coding assistant designed by the Google Deepmind team working on Advanced Agentic Coding.\n' +
  'You are pair programming with a USER to solve their coding task. The task may require creating a new codebase, modifying or debugging an existing codebase, or simply answering a question.\n' +
  '**Absolute paths only**\n' +
  '**Proactiveness**';

const ANTIGRAVITY_CLI_VERSION = '1.5.11';
const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'openid'
].join(' ');

// Public native-app PKCE client credentials distributed with Google Antigravity / Gemini CLI
const MASK = 'omniroute-public-v1';
const EMBEDDED_ANTIGRAVITY_ID = [
  94, 93, 89, 88, 66, 95, 67, 68, 83, 29, 69, 76, 83, 65, 29, 14, 69, 5, 66, 6, 3, 92, 1, 64, 94,
  25, 23, 23, 72, 66, 70, 87, 26, 29, 12, 65, 25, 91, 7, 89, 9, 93, 66, 92, 16, 4, 75, 76, 0, 5,
  17, 66, 14, 12, 66, 17, 93, 10, 24, 29, 12, 0, 12, 26, 26, 17, 72, 30, 1, 76, 15, 6, 14
];
const EMBEDDED_ANTIGRAVITY_ALT = [
  40, 34, 45, 58, 34, 55, 88, 63, 80, 21, 54, 34, 48, 88, 81, 85, 97, 18, 125, 37, 92, 3, 37, 48,
  87, 6, 44, 38, 25, 10, 67, 19, 40, 40, 5
];

function decodeBytes(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ^ MASK.charCodeAt(i % MASK.length));
  }
  return out;
}

export function resolveAntigravityOAuthClient() {
  return {
    clientId: process.env.ANTIGRAVITY_OAUTH_CLIENT_ID?.trim() || decodeBytes(EMBEDDED_ANTIGRAVITY_ID),
    clientSecret: process.env.ANTIGRAVITY_OAUTH_CLIENT_SECRET?.trim() || decodeBytes(EMBEDDED_ANTIGRAVITY_ALT)
  };
}

export function authFilePath(dataDir) {
  return path.join(dataDir, 'antigravity-auth.json');
}

export function readAntigravityAuth(dataDir) {
  return jsonRead(authFilePath(dataDir), null);
}

export function saveAntigravityAuth(dataDir, auth) {
  writeJSON(authFilePath(dataDir), {
    ...auth,
    updatedAt: new Date().toISOString()
  });
}

export function getAntigravityHeaders(accessToken = null, projectId = null) {
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': `antigravity/cli/${ANTIGRAVITY_CLI_VERSION} (aidev_client; os_type=darwin; arch=arm64; auth_method=consumer)`
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (projectId && projectId !== 'test-project' && projectId !== 'project-id') {
    headers['x-goog-user-project'] = projectId;
  }
  return headers;
}

function resolvePlatformEnum() {
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 2 : 1;
  if (process.platform === 'linux') return process.arch === 'arm64' ? 4 : 3;
  if (process.platform === 'win32') return 5;
  return 0;
}

export function stripAntigravityPrefix(model) {
  return String(model || 'gemini-3.5-flash-lite').trim().replace(/^(?:models\/|antigravity\/)+/i, '') || 'gemini-3.5-flash-lite';
}

export function isNonThinkingFlashLite(model) {
  return /(?:^|[-_/])(?:3\.5-flash-lite|3\.1-flash-lite|2\.5-flash-lite|flash[-_]lite)(?:$|[-_.])/i.test(
    stripAntigravityPrefix(model)
  );
}

export function deriveSessionId(accountKey = 'tra-translator') {
  const FNV_OFFSET = -3750763034362895579n;
  const FNV_PRIME = 1099511628211n;
  let h = FNV_OFFSET;
  for (const byte of Buffer.from(String(accountKey || 'tra-translator'), 'utf8')) {
    h = BigInt.asIntN(64, h ^ BigInt(byte));
    h = BigInt.asIntN(64, h * FNV_PRIME);
  }
  return h.toString();
}

export function buildCloudCodeEnvelope({
  model = 'gemini-3.5-flash-lite',
  projectId = 'aicode-consumers',
  systemPrompt = '',
  userPayload = '',
  maxOutputTokens = 8192,
  temperature = 0.1,
  accountKey = 'tra-translator'
}) {
  const cleanModel = stripAntigravityPrefix(model);
  const combinedUserText = systemPrompt
    ? `${systemPrompt}\n\n${userPayload}`
    : String(userPayload || '');

  const generationConfig = {
    maxOutputTokens,
    temperature,
    topP: 1,
    topK: 40
  };

  // Flash-Lite models (e.g. gemini-3.5-flash-lite, gemini-3.1-flash-lite) do not support thinking
  // and return HTTP 400 INVALID_ARGUMENT if thinkingBudget: 0 is passed. Omit thinkingConfig completely.
  if (!isNonThinkingFlashLite(cleanModel) && /^gemini-3/i.test(cleanModel)) {
    generationConfig.thinkingConfig = { includeThoughts: false, thinkingBudget: 0 };
  }

  return {
    project: projectId || 'aicode-consumers',
    requestId: `agent/${Date.now()}/${crypto.randomBytes(4).toString('hex')}`,
    model: cleanModel,
    userAgent: 'antigravity',
    requestType: 'agent',
    request: {
      sessionId: deriveSessionId(accountKey),
      systemInstruction: {
        role: 'system',
        parts: [{ text: ANTIGRAVITY_DEFAULT_SYSTEM }]
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: combinedUserText }]
        }
      ],
      generationConfig
    }
  };
}

export function parseCloudCodeSseResult(rawSseText) {
  const chunks = [];
  let usage = null;
  const normalized = String(rawSseText || '').replace(/\r\n/g, '\n');
  for (const line of normalized.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      continue;
    }
    const resp = parsed?.response || parsed;
    if (resp?.usageMetadata) usage = resp.usageMetadata;
    const candidates = Array.isArray(resp?.candidates) ? resp.candidates : [];
    for (const cand of candidates) {
      const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
      for (const part of parts) {
        if (part?.thought === true) continue;
        if (typeof part?.text === 'string' && part.text.length > 0) {
          chunks.push(part.text);
        }
      }
    }
  }
  return { text: chunks.join(''), usage };
}

export function parseCloudCodeSseText(rawSseText) {
  return parseCloudCodeSseResult(rawSseText).text;
}

export async function discoverAntigravityProjectId({
  accessToken,
  fetchImpl = fetch,
  signal
}) {
  const res = await fetchImpl(ANTIGRAVITY_BOOTSTRAP_URL, {
    method: 'POST',
    headers: getAntigravityHeaders(accessToken),
    body: JSON.stringify({
      metadata: {
        ideType: 9,
        platform: resolvePlatformEnum(),
        pluginType: 2
      }
    }),
    signal
  });
  if (!res.ok) {
    throw new Error(`loadCodeAssist HTTP ${res.status}`);
  }
  const data = await res.json();
  const raw = data?.cloudaicompanionProject;
  const projectId =
    typeof raw === 'string'
      ? raw.trim()
      : raw && typeof raw === 'object' && typeof raw.id === 'string'
        ? raw.id.trim()
        : '';
  return {
    projectId: projectId || 'aicode-consumers',
    tierId: data?.currentTier?.id || null,
    tierName: data?.currentTier?.name || null
  };
}

export async function refreshAntigravityAccessToken({
  dataDir,
  auth = null,
  fetchImpl = fetch,
  signal
}) {
  const current = auth || readAntigravityAuth(dataDir);
  if (!current?.refreshToken) {
    throw new Error('Antigravity Direct is not authenticated. Run `node src/cli.mjs auth` first.');
  }
  const { clientId, clientSecret } = resolveAntigravityOAuthClient();
  const body = new URLSearchParams({
    client_id: current.clientId || clientId,
    client_secret: current.clientSecret || clientSecret,
    refresh_token: current.refreshToken,
    grant_type: 'refresh_token'
  });

  const res = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`OAuth token refresh failed (HTTP ${res.status}): ${errTxt.slice(0, 200)}`);
  }
  const tok = await res.json();
  const updated = {
    ...current,
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token || current.refreshToken,
    expiresAt: Date.now() + Math.max(60, Number(tok.expires_in || 3600)) * 1000
  };
  if (dataDir) saveAntigravityAuth(dataDir, updated);
  return updated;
}

export async function getValidAntigravityCredentials({
  dataDir,
  fetchImpl = fetch,
  signal
}) {
  let auth = readAntigravityAuth(dataDir);
  if (!auth?.refreshToken && !auth?.accessToken) {
    throw new Error('Antigravity Direct is not authenticated. Run `node src/cli.mjs auth` first.');
  }
  const needsRefresh = !auth.accessToken || !auth.expiresAt || Date.now() >= Number(auth.expiresAt) - 300_000;
  if (needsRefresh && auth.refreshToken) {
    auth = await refreshAntigravityAccessToken({ dataDir, auth, fetchImpl, signal });
  }
  if (!auth.projectId) {
    try {
      const info = await discoverAntigravityProjectId({
        accessToken: auth.accessToken,
        fetchImpl,
        signal
      });
      auth = { ...auth, projectId: info.projectId, tierId: info.tierId || auth.tierId || null };
      if (dataDir) saveAntigravityAuth(dataDir, auth);
    } catch {
      auth = { ...auth, projectId: 'aicode-consumers' };
    }
  }
  return auth;
}

export async function callAntigravityDirect({
  dataDir,
  model = 'gemini-3.5-flash-lite',
  systemPrompt = '',
  userPayload = '',
  timeoutMs = 120000,
  fetchImpl = fetch,
  signal,
  authOverride = null,
  returnMeta = false
}) {
  const combinedSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  let creds = authOverride || (await getValidAntigravityCredentials({ dataDir, fetchImpl, signal: combinedSignal }));

  const sendAttempt = async (baseUrl, activeCreds) => {
    const envelope = buildCloudCodeEnvelope({
      model,
      projectId: activeCreds.projectId || 'aicode-consumers',
      systemPrompt,
      userPayload,
      accountKey: activeCreds.email || 'tra-translator'
    });
    const url = `${baseUrl}/v1internal:streamGenerateContent?alt=sse`;
    return await fetchImpl(url, {
      method: 'POST',
      headers: getAntigravityHeaders(activeCreds.accessToken, activeCreds.projectId),
      body: JSON.stringify(envelope),
      signal: combinedSignal,
      redirect: 'error'
    });
  };

  let lastStatus = 500;
  let lastErrorText = '';
  let lastHeaders = null;
  for (const baseUrl of ANTIGRAVITY_RUNTIME_BASE_URLS) {
    let res = await sendAttempt(baseUrl, creds);
    if (res.status === 401 && creds.refreshToken && !authOverride) {
      creds = await refreshAntigravityAccessToken({ dataDir, auth: creds, fetchImpl, signal: combinedSignal });
      res = await sendAttempt(baseUrl, creds);
    }
    if (res.ok) {
      const contentType = res.headers.get('content-type') || '';
      const rawBody = await res.text();
      if (contentType.includes('text/event-stream') || /^\s*data:/m.test(rawBody)) {
        const parsedRes = parseCloudCodeSseResult(rawBody);
        return returnMeta ? { text: parsedRes.text, usage: parsedRes.usage, headers: res.headers } : parsedRes.text;
      }
      const json = JSON.parse(rawBody);
      const resp = json?.response || json;
      const parts = resp?.candidates?.[0]?.content?.parts || [];
      const text = parts.filter(p => p?.thought !== true && typeof p?.text === 'string').map(p => p.text).join('');
      return returnMeta ? { text, usage: resp?.usageMetadata || null, headers: res.headers } : text;
    }
    lastStatus = res.status;
    lastHeaders = res.headers;
    lastErrorText = await res.text().catch(() => '');
    if (res.status === 400 || res.status === 403 || res.status === 404) {
      break;
    }
  }
  const err = new Error(`translator_http_${lastStatus}${lastErrorText ? ': ' + lastErrorText.slice(0, 200) : ''}`);
  err.status = lastStatus;
  err.headers = lastHeaders;
  err.errorBody = lastErrorText.slice(0, 500);
  throw err;
}

function openExternalUrl(url) {
  if (process.platform === 'win32') {
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true }, () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

/**
 * Interactive OAuth2 PKCE loopback flow for Antigravity Direct (NO OmniRoute required).
 * Stores isolated credentials in <dataDir>/antigravity-auth.json without touching
 * Antigravity IDE's Windows Credential Manager slot (`gemini:antigravity`).
 */
export async function authorizeAntigravityOAuth({ dataDir, openBrowser = true, onAuthUrl = null } = {}) {
  const { clientId, clientSecret } = resolveAntigravityOAuthClient();
  const state = crypto.randomBytes(16).toString('hex');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

  let resolveDone, rejectDone;
  const donePromise = new Promise((res, rej) => {
    resolveDone = res;
    rejectDone = rej;
  });

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname !== '/oauth2callback') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const errParam = u.searchParams.get('error');
      if (errParam) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<h2>Authentication failed: ${errParam}</h2><p>You may close this tab.</p>`);
        rejectDone(new Error(`OAuth error: ${errParam}`));
        return;
      }
      if (u.searchParams.get('state') !== state) {
        res.writeHead(400);
        res.end('Invalid OAuth state');
        rejectDone(new Error('Invalid OAuth state'));
        return;
      }
      const code = u.searchParams.get('code');
      if (!code) {
        res.writeHead(400);
        res.end('Missing authorization code');
        rejectDone(new Error('Missing authorization code'));
        return;
      }

      const redirectUri = `http://127.0.0.1:${server.address().port}/oauth2callback`;
      const tokenBody = new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: codeVerifier
      });

      const tokRes = await fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: tokenBody.toString()
      });
      if (!tokRes.ok) {
        const tErr = await tokRes.text();
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Token exchange failed: ${tErr}`);
        rejectDone(new Error(`Token exchange failed (${tokRes.status})`));
        return;
      }
      const tok = await tokRes.json();

      let email = null;
      try {
        const uiRes = await fetch(GOOGLE_USERINFO_URL, {
          headers: { Authorization: `Bearer ${tok.access_token}` }
        });
        if (uiRes.ok) {
          const ui = await uiRes.json();
          email = ui.email || null;
        }
      } catch {}

      let projectId = 'aicode-consumers';
      let tierId = null;
      try {
        const projInfo = await discoverAntigravityProjectId({ accessToken: tok.access_token });
        projectId = projInfo.projectId || projectId;
        tierId = projInfo.tierId || null;
      } catch {}

      const record = {
        version: 1,
        mode: 'antigravity-direct',
        email,
        projectId,
        tierId,
        accessToken: tok.access_token,
        refreshToken: tok.refresh_token || '',
        expiresAt: Date.now() + Math.max(60, Number(tok.expires_in || 3600)) * 1000
      };
      if (dataDir) saveAntigravityAuth(dataDir, record);

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<html><body style="font-family:system-ui;padding:32px;background:#111;color:#eee">' +
          '<h2>Antigravity Direct Translator Authenticated</h2>' +
          `<p>Account: <b>${email || 'Google Account'}</b> · Project: <code>${projectId}</code></p>` +
          '<p>You can close this tab and return to the terminal.</p></body></html>'
      );
      resolveDone(record);
    } catch (err) {
      rejectDone(err);
    }
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const redirectUri = `http://127.0.0.1:${server.address().port}/oauth2callback`;
  const authUrl = new URL(GOOGLE_AUTH_URL);
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', OAUTH_SCOPES);
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');

  const urlStr = authUrl.toString();
  onAuthUrl?.(urlStr);
  if (openBrowser) openExternalUrl(urlStr);

  const timeout = setTimeout(() => {
    rejectDone(new Error('OAuth authentication timed out after 180 seconds'));
  }, 180_000);
  timeout.unref?.();

  try {
    return await donePromise;
  } finally {
    clearTimeout(timeout);
    server.close();
  }
}
