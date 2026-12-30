import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { jsonRead, writeJSON } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_TRA_ROOT = path.resolve(__dirname, '..', '..');

export const DEFAULT_GITHUB_REPO = 'artemka121212/AgentLingua';
export const DEFAULT_UPDATE_INITIAL_DELAY_MS = 15_000;
export const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const DEFAULT_UPDATE_MIN_GAP_MS = 60 * 60 * 1000; // 1 hour across daemon restarts
export const DEFAULT_UPDATE_NOTIFY_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours per update ID
const GITHUB_FETCH_TIMEOUT_MS = 10_000;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_40_RE = /^[0-9a-f]{40}$/i;

export function decodeXmlEntities(raw) {
  return String(raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function normalizeRepoSlug(rawRepo) {
  const s = String(rawRepo || '').trim();
  if (!s) return DEFAULT_GITHUB_REPO;
  const ghMatch = /github\.com[/:]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?(?:[/?#].*)?$/i.exec(s);
  const candidate = (ghMatch ? ghMatch[1] : s).replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  return REPO_SLUG_RE.test(candidate) ? candidate : DEFAULT_GITHUB_REPO;
}

export function readPackageMeta(traRoot = DEFAULT_TRA_ROOT) {
  const pkgPath = path.join(path.resolve(traRoot), 'package.json');
  const pkg = jsonRead(pkgPath, {}) || {};
  const repoRaw = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || pkg.homepage || '';
  return {
    name: String(pkg.name || 'tra-translator'),
    version: String(pkg.version || '0.0.0').trim(),
    repo: normalizeRepoSlug(repoRaw)
  };
}

export function parseSemver(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^v(?=\d)/i, '');
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : []
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const x = aPre[i];
    const y = bPre[i];
    if (x === y) continue;
    const xn = /^\d+$/.test(x) ? Number(x) : null;
    const yn = /^\d+$/.test(y) ? Number(y) : null;
    if (xn !== null && yn !== null) return xn > yn ? 1 : -1;
    if (xn !== null) return -1;
    if (yn !== null) return 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

export function validateGithubRepoUrl(rawUrl, repo = DEFAULT_GITHUB_REPO) {
  const normalizedRepo = normalizeRepoSlug(repo);
  const fallback = `https://github.com/${normalizedRepo}/releases`;
  const s = String(rawUrl || '').trim();
  if (!s) return fallback;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 'github.com') return fallback;
    const prefix = `/${normalizedRepo.toLowerCase()}`;
    const lowerPath = u.pathname.toLowerCase();
    if (lowerPath !== prefix && !lowerPath.startsWith(`${prefix}/`)) return fallback;
    return u.toString();
  } catch {
    return fallback;
  }
}

function extractFirstAtomEntry(xml) {
  const text = String(xml || '');
  const start = text.indexOf('<entry');
  if (start < 0) return null;
  const startEnd = text.indexOf('>', start);
  if (startEnd < 0) return null;
  const end = text.indexOf('</entry>', startEnd + 1);
  if (end < 0) return null;
  const block = text.slice(startEnd + 1, end);

  const readTag = tag => {
    const openRe = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
    const m = openRe.exec(block);
    return m ? decodeXmlEntities(m[1]).trim() : '';
  };

  let href = '';
  const linkRe = /<link\b([^>]*)\/?>/gi;
  let lm;
  while ((lm = linkRe.exec(block)) !== null) {
    const attrs = lm[1] || '';
    const hrefMatch = /\bhref=["']([^"']+)["']/i.exec(attrs);
    if (hrefMatch && hrefMatch[1]) {
      href = decodeXmlEntities(hrefMatch[1]).trim();
      if (/\brel=["']alternate["']/i.test(attrs)) break;
    }
  }

  return {
    id: readTag('id'),
    title: readTag('title').replace(/\s+/g, ' ').trim(),
    updated: readTag('updated'),
    href
  };
}

export function parseReleasesAtom(xml, repo = DEFAULT_GITHUB_REPO) {
  const entry = extractFirstAtomEntry(xml);
  if (!entry) return null;
  const tagFromHref = /\/releases\/tag\/([^/?#]+)/i.exec(entry.href || '')?.[1] || '';
  const tagFromId = /\/([^/\s]+)$/.exec(entry.id || '')?.[1] || '';
  const tag = decodeURIComponent(tagFromHref || tagFromId || '').trim();
  const parsed = parseSemver(tag);
  if (!tag || !parsed) return null;
  return {
    tag,
    version: `${parsed.major}.${parsed.minor}.${parsed.patch}${parsed.prerelease.length ? `-${parsed.prerelease.join('.')}` : ''}`,
    title: entry.title || `Release ${tag}`,
    updated: entry.updated || null,
    url: validateGithubRepoUrl(entry.href || `https://github.com/${normalizeRepoSlug(repo)}/releases/tag/${encodeURIComponent(tag)}`, repo),
    source: 'releases.atom'
  };
}

export function parseCommitsAtom(xml, repo = DEFAULT_GITHUB_REPO, branch = 'main') {
  const entry = extractFirstAtomEntry(xml);
  if (!entry) return null;
  const shaFromId = /Commit\/([0-9a-f]{40})/i.exec(entry.id || '')?.[1] || '';
  const shaFromHref = /\/commit\/([0-9a-f]{40})/i.exec(entry.href || '')?.[1] || '';
  const sha = (shaFromId || shaFromHref).toLowerCase();
  if (!SHA_40_RE.test(sha)) return null;
  return {
    sha,
    shortSha: sha.slice(0, 7),
    branch,
    title: entry.title || `New commit ${sha.slice(0, 7)}`,
    updated: entry.updated || null,
    url: validateGithubRepoUrl(entry.href || `https://github.com/${normalizeRepoSlug(repo)}/commit/${sha}`, repo),
    source: `commits/${branch}.atom`
  };
}

export function readLocalGitInfo(traRoot = DEFAULT_TRA_ROOT, { execFileSyncImpl = execFileSync } = {}) {
  const root = path.resolve(traRoot);
  const gitMarker = path.join(root, '.git');
  if (!fs.existsSync(gitMarker)) {
    return { isGitRepo: false, branch: null, headSha: null, shortSha: null };
  }
  const runGit = args =>
    String(
      execFileSyncImpl('git', args, {
        cwd: root,
        encoding: 'utf8',
        timeout: 2500,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      }) || ''
    ).trim();
  try {
    const headSha = runGit(['rev-parse', 'HEAD']).toLowerCase();
    const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (!SHA_40_RE.test(headSha)) {
      return { isGitRepo: true, branch: branch || null, headSha: null, shortSha: null };
    }
    return {
      isGitRepo: true,
      branch: branch || null,
      headSha,
      shortSha: headSha.slice(0, 7)
    };
  } catch {
    return { isGitRepo: false, branch: null, headSha: null, shortSha: null };
  }
}

export function isCommitAncestorOfHead(traRoot, sha, { execFileSyncImpl = execFileSync } = {}) {
  if (!SHA_40_RE.test(String(sha || ''))) return false;
  try {
    execFileSyncImpl('git', ['merge-base', '--is-ancestor', String(sha), 'HEAD'], {
      cwd: path.resolve(traRoot),
      timeout: 2500,
      windowsHide: true,
      stdio: 'ignore'
    });
    return true;
  } catch {
    return false;
  }
}

function combinedSignal(parentSignal, timeoutMs = GITHUB_FETCH_TIMEOUT_MS) {
  const t = AbortSignal.timeout(timeoutMs);
  return parentSignal ? AbortSignal.any([parentSignal, t]) : t;
}

export async function fetchLatestReleaseInfo({ repo = DEFAULT_GITHUB_REPO, fetchImpl = fetch, signal } = {}) {
  const slug = normalizeRepoSlug(repo);
  const headers = { 'user-agent': 'AgentLingua-Updater' };

  try {
    const atomRes = await fetchImpl(`https://github.com/${slug}/releases.atom`, {
      method: 'GET',
      headers,
      signal: combinedSignal(signal)
    });
    if (atomRes?.ok) {
      const xml = await atomRes.text();
      const parsed = parseReleasesAtom(xml, slug);
      if (parsed) return parsed;
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  try {
    const redirRes = await fetchImpl(`https://github.com/${slug}/releases/latest`, {
      method: 'GET',
      redirect: 'manual',
      headers,
      signal: combinedSignal(signal)
    });
    const loc = redirRes?.headers?.get?.('location') || '';
    const tagMatch = /\/releases\/tag\/([^/?#]+)/i.exec(loc);
    if (tagMatch?.[1]) {
      const tag = decodeURIComponent(tagMatch[1]).trim();
      const sv = parseSemver(tag);
      if (sv) {
        return {
          tag,
          version: `${sv.major}.${sv.minor}.${sv.patch}${sv.prerelease.length ? `-${sv.prerelease.join('.')}` : ''}`,
          title: `AgentLingua ${tag}`,
          updated: null,
          url: validateGithubRepoUrl(loc, slug),
          source: 'releases/latest'
        };
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  try {
    const pkgRes = await fetchImpl(`https://raw.githubusercontent.com/${slug}/main/package.json`, {
      method: 'GET',
      headers,
      signal: combinedSignal(signal)
    });
    if (pkgRes?.ok) {
      const pkg = await pkgRes.json();
      const sv = parseSemver(pkg?.version);
      if (sv) {
        const version = `${sv.major}.${sv.minor}.${sv.patch}${sv.prerelease.length ? `-${sv.prerelease.join('.')}` : ''}`;
        return {
          tag: `v${version}`,
          version,
          title: `AgentLingua v${version}`,
          updated: null,
          url: `https://github.com/${slug}/releases`,
          source: 'raw/package.json'
        };
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  return null;
}

export async function fetchLatestCommitInfo({ repo = DEFAULT_GITHUB_REPO, branch = 'main', fetchImpl = fetch, signal } = {}) {
  const slug = normalizeRepoSlug(repo);
  const safeBranch = /^[A-Za-z0-9._/-]+$/.test(String(branch || '')) ? String(branch) : 'main';
  try {
    const res = await fetchImpl(`https://github.com/${slug}/commits/${encodeURIComponent(safeBranch)}.atom`, {
      method: 'GET',
      headers: { 'user-agent': 'AgentLingua-Updater' },
      signal: combinedSignal(signal)
    });
    if (!res?.ok) return null;
    const xml = await res.text();
    return parseCommitsAtom(xml, slug, safeBranch);
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

export async function checkForUpdates({
  traRoot = DEFAULT_TRA_ROOT,
  repo = null,
  currentVersion = null,
  localGit = null,
  isAncestorFn = null,
  fetchImpl = fetch,
  signal,
  now = () => Date.now()
} = {}) {
  const meta = readPackageMeta(traRoot);
  const resolvedRepo = normalizeRepoSlug(repo || meta.repo);
  const localVer = String(currentVersion || meta.version || '0.0.0').trim();
  const gitInfo = localGit || readLocalGitInfo(traRoot);
  const checkCommitChannel = Boolean(gitInfo?.isGitRepo && gitInfo?.headSha && (gitInfo.branch === 'main' || gitInfo.branch === 'master'));

  const [release, commit] = await Promise.all([
    fetchLatestReleaseInfo({ repo: resolvedRepo, fetchImpl, signal }),
    checkCommitChannel
      ? fetchLatestCommitInfo({ repo: resolvedRepo, branch: gitInfo.branch || 'main', fetchImpl, signal })
      : Promise.resolve(null)
  ]);

  const checkedAt = new Date(now()).toISOString();
  const base = {
    ok: Boolean(release || commit),
    checkedAt,
    repo: resolvedRepo,
    currentVersion: localVer,
    latestVersion: release?.version || localVer,
    currentSha: gitInfo?.headSha || null,
    latestSha: commit?.sha || null,
    isGitRepo: Boolean(gitInfo?.isGitRepo),
    branch: gitInfo?.branch || null,
    available: false,
    kind: 'none',
    updateId: null,
    tag: release?.tag || null,
    title: '',
    url: `https://github.com/${resolvedRepo}/releases`,
    publishedAt: release?.updated || commit?.updated || null,
    source: release?.source || commit?.source || null
  };

  if (release?.version && compareSemver(release.version, localVer) > 0) {
    return {
      ...base,
      available: true,
      kind: 'release',
      updateId: `release:${release.tag}`,
      latestVersion: release.version,
      tag: release.tag,
      title: release.title || `AgentLingua ${release.tag}`,
      url: validateGithubRepoUrl(release.url, resolvedRepo),
      publishedAt: release.updated || null,
      source: release.source
    };
  }

  if (checkCommitChannel && commit?.sha && gitInfo.headSha && commit.sha !== gitInfo.headSha) {
    const ancestorCheck =
      typeof isAncestorFn === 'function'
        ? Boolean(isAncestorFn(commit.sha))
        : isCommitAncestorOfHead(traRoot, commit.sha);
    if (!ancestorCheck) {
      const compareUrl = `https://github.com/${resolvedRepo}/compare/${gitInfo.headSha.slice(0, 7)}...${commit.sha.slice(0, 7)}`;
      return {
        ...base,
        available: true,
        kind: 'commit',
        updateId: `commit:${commit.sha.slice(0, 12)}`,
        latestSha: commit.sha,
        title: commit.title || `New commits on ${gitInfo.branch}`,
        url: validateGithubRepoUrl(compareUrl, resolvedRepo),
        publishedAt: commit.updated || null,
        source: commit.source
      };
    }
  }

  return base;
}

export function readUpdateState(dataDir) {
  const filePath = path.join(path.resolve(dataDir), 'update-state.json');
  const raw = jsonRead(filePath, {}) || {};
  return {
    lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
    notifiedId: typeof raw.notifiedId === 'string' ? raw.notifiedId : null,
    notifiedAt: typeof raw.notifiedAt === 'string' ? raw.notifiedAt : null,
    skippedId: typeof raw.skippedId === 'string' ? raw.skippedId : null,
    latest: raw.latest && typeof raw.latest === 'object' ? raw.latest : null
  };
}

export function writeUpdateState(dataDir, state) {
  const filePath = path.join(path.resolve(dataDir), 'update-state.json');
  writeJSON(filePath, state);
  return state;
}

export function shouldNotifyUpdate(state, result, { now = Date.now(), forceNotify = false, cooldownMs = DEFAULT_UPDATE_NOTIFY_COOLDOWN_MS } = {}) {
  if (!result?.available || !result?.updateId) return false;
  if (forceNotify) return true;
  if (state?.skippedId && state.skippedId === result.updateId) return false;
  if (state?.notifiedId === result.updateId && state?.notifiedAt) {
    const elapsed = now - Date.parse(state.notifiedAt);
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < cooldownMs) {
      return false;
    }
  }
  return true;
}

export function localizeUpdateCopy(lang, update) {
  const primary = String(lang || 'en').split('-')[0].toLowerCase();
  const isCommit = update?.kind === 'commit';
  const badge = isCommit
    ? `${update?.branch || 'main'} · ${String(update?.latestSha || '').slice(0, 7)}`
    : `v${String(update?.currentVersion || '').replace(/^v/i, '')} -> v${String(update?.latestVersion || '').replace(/^v/i, '')}`;

  const summaryRaw = String(update?.title || '').replace(/\s+/g, ' ').trim();
  const summary = summaryRaw.length > 180 ? `${summaryRaw.slice(0, 177)}...` : summaryRaw;

  if (primary === 'ru') {
    return {
      lang: 'ru',
      heading: isCommit ? 'Новые исправления AgentLingua' : 'Доступно обновление AgentLingua',
      badge,
      summary: summary || (isCommit ? 'На GitHub опубликованы новые изменения в ветке main.' : 'На GitHub вышла новая версия переводчика.'),
      openBtn: 'Открыть GitHub',
      copyBtn: 'Копировать git pull',
      copiedBtn: 'Скопировано!',
      skipBtn: 'Пропустить',
      hint: isCommit ? 'Обновите локальный репозиторий или посмотрите изменения на GitHub.' : 'Нажмите, чтобы открыть страницу релиза на GitHub.'
    };
  }
  if (primary === 'zh') {
    return {
      lang: 'zh',
      heading: isCommit ? 'AgentLingua 有新提交可用' : 'AgentLingua 有新版本可用',
      badge,
      summary: summary || 'GitHub 仓库已发布新更新。',
      openBtn: '打开 GitHub',
      copyBtn: '复制 git pull',
      copiedBtn: '已复制!',
      skipBtn: '跳过此版本',
      hint: '点击打开 GitHub 查看更新详情。'
    };
  }
  return {
    lang: 'en',
    heading: isCommit ? 'AgentLingua Update on GitHub' : 'AgentLingua Update Available',
    badge,
    summary: summary || (isCommit ? 'New commits are available on GitHub.' : 'A new release is available on GitHub.'),
    openBtn: 'Open GitHub',
    copyBtn: 'Copy git pull',
    copiedBtn: 'Copied!',
    skipBtn: 'Skip',
    hint: isCommit ? 'Pull the latest changes or inspect the diff on GitHub.' : 'Click to view the release notes on GitHub.'
  };
}

export function buildUpdatePopupPayload({ update, traRoot = DEFAULT_TRA_ROOT, dataDir, targetLanguage = 'en' }) {
  const repo = normalizeRepoSlug(update?.repo || DEFAULT_GITHUB_REPO);
  const safeUrl = validateGithubRepoUrl(update?.url, repo);
  const copy = localizeUpdateCopy(targetLanguage, update);
  const root = path.resolve(traRoot);
  const copyCommand = update?.isGitRepo ? `git -C "${root}" pull` : '';
  return {
    heading: copy.heading,
    badge: copy.badge,
    summary: copy.summary,
    hint: copy.hint,
    openBtn: copy.openBtn,
    copyBtn: copy.copyBtn,
    copiedBtn: copy.copiedBtn,
    skipBtn: copy.skipBtn,
    url: safeUrl,
    updateId: String(update?.updateId || ''),
    copyCommand,
    dataDir: dataDir ? path.resolve(dataDir) : '',
    preview: Boolean(update?.preview)
  };
}

export function showDesktopUpdateNotification({
  update,
  traRoot = DEFAULT_TRA_ROOT,
  dataDir,
  targetLanguage = 'en',
  platform = process.platform,
  spawnImpl = spawn
} = {}) {
  if (!update) return { shown: false, reason: 'missing_update' };
  const payload = buildUpdatePopupPayload({ update, traRoot, dataDir, targetLanguage });

  if (platform === 'win32') {
    const scriptPath = path.join(path.resolve(traRoot), 'scripts', 'UpdatePopup.ps1');
    if (!fs.existsSync(scriptPath)) {
      return { shown: false, reason: 'popup_script_missing', scriptPath };
    }
    const targetDir = dataDir ? path.resolve(dataDir) : path.join(path.resolve(traRoot), '.local');
    fs.mkdirSync(targetDir, { recursive: true });
    const payloadFile = path.join(targetDir, 'update-popup-payload.json');
    writeJSON(payloadFile, payload);
    try {
      const child = spawnImpl(
        'powershell.exe',
        [
          '-STA',
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          scriptPath,
          '-PayloadFile',
          payloadFile
        ],
        { cwd: path.resolve(traRoot), detached: true, windowsHide: true, stdio: 'ignore' }
      );
      child?.unref?.();
      return { shown: true, method: 'win32_popup', pid: child?.pid || null, payloadFile };
    } catch (err) {
      return { shown: false, reason: err?.message || 'spawn_failed' };
    }
  }

  if (platform === 'darwin') {
    const clean = s => String(s || '').replace(/["\\\r\n]/g, ' ').trim();
    const script = `display notification "${clean(payload.summary)}" with title "${clean(payload.heading)}" subtitle "${clean(payload.badge)}"`;
    try {
      const child = spawnImpl('osascript', ['-e', script], { detached: true, stdio: 'ignore' });
      child?.unref?.();
      return { shown: true, method: 'macos_notification', pid: child?.pid || null };
    } catch (err) {
      return { shown: false, reason: err?.message || 'spawn_failed' };
    }
  }

  if (platform === 'linux') {
    try {
      const child = spawnImpl('notify-send', [`${payload.heading} (${payload.badge})`, `${payload.summary}\n${payload.url}`], {
        detached: true,
        stdio: 'ignore'
      });
      child?.unref?.();
      return { shown: true, method: 'linux_notify_send', pid: child?.pid || null };
    } catch (err) {
      return { shown: false, reason: err?.message || 'spawn_failed' };
    }
  }

  return { shown: false, reason: 'unsupported_platform' };
}

export function createUpdateController({
  dataDir,
  traRoot = DEFAULT_TRA_ROOT,
  readSettings = () => ({ checkUpdates: true, targetLanguage: 'en' }),
  fetchImpl = fetch,
  spawnImpl = spawn,
  notifierImpl = null,
  autoCheck = false,
  initialDelayMs = DEFAULT_UPDATE_INITIAL_DELAY_MS,
  intervalMs = DEFAULT_UPDATE_CHECK_INTERVAL_MS,
  minCheckGapMs = DEFAULT_UPDATE_MIN_GAP_MS,
  notifyCooldownMs = DEFAULT_UPDATE_NOTIFY_COOLDOWN_MS,
  now = () => Date.now(),
  repo = null
} = {}) {
  const resolvedDataDir = path.resolve(dataDir);
  const resolvedRoot = path.resolve(traRoot);
  let state = readUpdateState(resolvedDataDir);
  let initialTimer = null;
  let repeatTimer = null;
  let activeController = null;
  let inFlight = null;
  let allowSchedule = Boolean(autoCheck);
  let closed = false;

  const isDisabledByEnv = () => {
    const v = String(process.env.TRA_DISABLE_UPDATE_CHECK || '').trim().toLowerCase();
    return v === '1' || v === 'true' || v === 'yes';
  };

  const getEnabled = () => {
    if (isDisabledByEnv()) return false;
    try {
      const s = readSettings() || {};
      return s.checkUpdates !== false;
    } catch {
      return true;
    }
  };

  const getTargetLanguage = () => {
    try {
      return String(readSettings()?.targetLanguage || 'en');
    } catch {
      return 'en';
    }
  };

  const notifyNow = updateObj => {
    if (typeof notifierImpl === 'function') {
      return notifierImpl({
        update: updateObj,
        traRoot: resolvedRoot,
        dataDir: resolvedDataDir,
        targetLanguage: getTargetLanguage()
      });
    }
    return showDesktopUpdateNotification({
      update: updateObj,
      traRoot: resolvedRoot,
      dataDir: resolvedDataDir,
      targetLanguage: getTargetLanguage(),
      spawnImpl
    });
  };

  async function check({ force = false, notify = true, forceNotify = false } = {}) {
    if (closed) return getStatus();
    if (!force && !getEnabled()) {
      return { ...getStatus(), skippedReason: 'disabled' };
    }
    if (inFlight) return inFlight;

    state = readUpdateState(resolvedDataDir);
    const nowMs = now();
    if (!force && state.lastCheckedAt) {
      const elapsed = nowMs - Date.parse(state.lastCheckedAt);
      if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < minCheckGapMs && state.latest) {
        let notification = { shown: false, reason: 'cached' };
        if (notify && shouldNotifyUpdate(state, state.latest, { now: nowMs, forceNotify, cooldownMs: notifyCooldownMs })) {
          notification = notifyNow(state.latest);
          if (notification?.shown) {
            state = writeUpdateState(resolvedDataDir, {
              ...state,
              notifiedId: state.latest.updateId,
              notifiedAt: new Date(nowMs).toISOString()
            });
          }
        }
        return { ...state.latest, cached: true, notification, skippedId: state.skippedId || null };
      }
    }

    const controller = new AbortController();
    activeController = controller;
    inFlight = (async () => {
      try {
        const result = await checkForUpdates({
          traRoot: resolvedRoot,
          repo,
          fetchImpl,
          signal: controller.signal,
          now
        });
        const nextState = {
          ...state,
          lastCheckedAt: result.checkedAt,
          latest: result
        };
        let notification = { shown: false, reason: result.available ? 'suppressed' : 'up_to_date' };
        if (notify && shouldNotifyUpdate(nextState, result, { now: now(), forceNotify, cooldownMs: notifyCooldownMs })) {
          notification = notifyNow(result);
          if (notification?.shown) {
            nextState.notifiedId = result.updateId;
            nextState.notifiedAt = new Date(now()).toISOString();
          }
        }
        state = writeUpdateState(resolvedDataDir, nextState);
        return { ...result, cached: false, notification, skippedId: state.skippedId || null };
      } finally {
        if (activeController === controller) activeController = null;
        inFlight = null;
      }
    })();

    return inFlight;
  }

  function dismiss(updateId, { permanent = true } = {}) {
    state = readUpdateState(resolvedDataDir);
    const id = String(updateId || state.latest?.updateId || '').trim();
    const nowIso = new Date(now()).toISOString();
    const nextState = {
      ...state,
      ...(id ? { notifiedId: id, notifiedAt: nowIso } : {}),
      ...(permanent && id ? { skippedId: id } : {})
    };
    state = writeUpdateState(resolvedDataDir, nextState);
    return { dismissed: Boolean(id), updateId: id || null, permanent: Boolean(permanent) };
  }

  function previewPopup({ targetLanguage = null } = {}) {
    const meta = readPackageMeta(resolvedRoot);
    const gitInfo = readLocalGitInfo(resolvedRoot);
    const curLatest = state?.latest;
    const sample =
      curLatest?.available
        ? { ...curLatest, preview: true }
        : {
            available: true,
            preview: true,
            kind: 'release',
            repo: meta.repo,
            currentVersion: meta.version,
            latestVersion: (() => {
              const sv = parseSemver(meta.version);
              return sv ? `${sv.major}.${sv.minor}.${sv.patch + 1}` : '1.3.1';
            })(),
            isGitRepo: gitInfo.isGitRepo,
            branch: gitInfo.branch || 'main',
            updateId: `preview:${meta.version}`,
            title: 'Preview notification: desktop update alerts from GitHub are active.',
            url: `https://github.com/${meta.repo}/releases`
          };
    if (typeof notifierImpl === 'function') {
      return notifierImpl({
        update: sample,
        traRoot: resolvedRoot,
        dataDir: resolvedDataDir,
        targetLanguage: targetLanguage || getTargetLanguage()
      });
    }
    return showDesktopUpdateNotification({
      update: sample,
      traRoot: resolvedRoot,
      dataDir: resolvedDataDir,
      targetLanguage: targetLanguage || getTargetLanguage(),
      spawnImpl
    });
  }

  function getStatus() {
    const meta = readPackageMeta(resolvedRoot);
    return {
      enabled: getEnabled(),
      repo: normalizeRepoSlug(repo || meta.repo),
      currentVersion: meta.version,
      lastCheckedAt: state.lastCheckedAt || null,
      available: Boolean(state.latest?.available),
      kind: state.latest?.kind || 'none',
      updateId: state.latest?.updateId || null,
      latestVersion: state.latest?.latestVersion || meta.version,
      latestSha: state.latest?.latestSha || null,
      title: state.latest?.title || '',
      url: state.latest?.url || `https://github.com/${normalizeRepoSlug(repo || meta.repo)}/releases`,
      skippedId: state.skippedId || null,
      notifiedAt: state.notifiedAt || null
    };
  }

  function stopTimers() {
    if (initialTimer) {
      clearTimeout(initialTimer);
      initialTimer = null;
    }
    if (repeatTimer) {
      clearInterval(repeatTimer);
      repeatTimer = null;
    }
  }

  function start() {
    allowSchedule = true;
    if (closed || initialTimer || repeatTimer) return;
    if (!getEnabled()) return;
    initialTimer = setTimeout(() => {
      initialTimer = null;
      if (!closed) void check({ force: false, notify: true }).catch(() => {});
    }, Math.max(0, Number(initialDelayMs) || 0));
    initialTimer.unref?.();

    if (Number(intervalMs) > 0) {
      repeatTimer = setInterval(() => {
        if (!closed) void check({ force: false, notify: true }).catch(() => {});
      }, Number(intervalMs));
      repeatTimer.unref?.();
    }
  }

  function syncEnabled() {
    if (closed) return;
    if (!getEnabled()) {
      stopTimers();
    } else if (allowSchedule && !initialTimer && !repeatTimer) {
      start();
    }
  }

  function close() {
    closed = true;
    stopTimers();
    try {
      activeController?.abort();
    } catch {}
    activeController = null;
  }

  if (autoCheck) start();

  return {
    start,
    syncEnabled,
    close,
    check,
    dismiss,
    previewPopup,
    getStatus
  };
}
