import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  compareSemver,
  parseReleasesAtom,
  parseCommitsAtom,
  validateGithubRepoUrl,
  checkForUpdates,
  shouldNotifyUpdate,
  buildUpdatePopupPayload,
  showDesktopUpdateNotification,
  performSelfUpdate,
  createUpdateController
} from '../src/core/updater.mjs';
import { readTranslatorSettings, saveTranslatorSettings } from '../src/core/translator.mjs';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tra-updater-test-'));
}

test('compareSemver orders stable and prerelease versions accurately', () => {
  assert.equal(compareSemver('1.3.1', '1.3.0'), 1);
  assert.equal(compareSemver('v1.4.0', '1.3.9'), 1);
  assert.equal(compareSemver('1.3.0', 'v1.3.0'), 0);
  assert.equal(compareSemver('1.3.0', '1.3.0-beta.1'), 1);
  assert.equal(compareSemver('1.3.0-beta.2', '1.3.0-beta.1'), 1);
  assert.equal(compareSemver('1.2.9', '1.3.0'), -1);
});

test('parseReleasesAtom and validateGithubRepoUrl parse release feed and reject foreign URLs', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/12345/v1.4.0</id>
    <updated>2026-12-30T17:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/artemka121212/AgentLingua/releases/tag/v1.4.0"/>
    <title>AgentLingua v1.4.0 &amp; Desktop Notifications</title>
  </entry>
</feed>`;
  const rel = parseReleasesAtom(xml, 'artemka121212/AgentLingua');
  assert.ok(rel);
  assert.equal(rel.tag, 'v1.4.0');
  assert.equal(rel.version, '1.4.0');
  assert.equal(rel.title, 'AgentLingua v1.4.0 & Desktop Notifications');
  assert.equal(rel.url, 'https://github.com/artemka121212/AgentLingua/releases/tag/v1.4.0');

  assert.equal(
    validateGithubRepoUrl('https://evil.example/artemka121212/AgentLingua/releases', 'artemka121212/AgentLingua'),
    'https://github.com/artemka121212/AgentLingua/releases'
  );
  assert.equal(
    validateGithubRepoUrl('https://github.com/other/repo/releases/tag/v9.0.0', 'artemka121212/AgentLingua'),
    'https://github.com/artemka121212/AgentLingua/releases'
  );
  assert.equal(
    validateGithubRepoUrl('javascript:alert(1)', 'artemka121212/AgentLingua'),
    'https://github.com/artemka121212/AgentLingua/releases'
  );
});

test('parseCommitsAtom extracts latest 40-char commit SHA and title', () => {
  const sha = 'abcdef0123456789abcdef0123456789abcdef01';
  const xml = `<feed><entry>
    <id>tag:github.com,2008:Grit::Commit/${sha}</id>
    <link rel="alternate" href="https://github.com/artemka121212/AgentLingua/commit/${sha}"/>
    <title>  fix(native): keep links clickable  </title>
    <updated>2026-12-30T18:00:00Z</updated>
  </entry></feed>`;
  const c = parseCommitsAtom(xml, 'artemka121212/AgentLingua', 'main');
  assert.ok(c);
  assert.equal(c.sha, sha);
  assert.equal(c.shortSha, 'abcdef0');
  assert.equal(c.title, 'fix(native): keep links clickable');
});

test('checkForUpdates falls back from releases.atom to releases/latest redirect and detects release update', async () => {
  const fetchMock = async url => {
    const s = String(url);
    if (s.endsWith('/releases.atom')) {
      return { ok: false, status: 503, text: async () => '' };
    }
    if (s.endsWith('/releases/latest')) {
      return {
        ok: false,
        status: 302,
        headers: new Headers({ location: 'https://github.com/artemka121212/AgentLingua/releases/tag/v1.3.2' })
      };
    }
    return { ok: false, status: 404, text: async () => '' };
  };

  const res = await checkForUpdates({
    currentVersion: '1.3.0',
    repo: 'artemka121212/AgentLingua',
    localGit: { isGitRepo: false, branch: null, headSha: null, shortSha: null },
    fetchImpl: fetchMock
  });
  assert.equal(res.available, true);
  assert.equal(res.kind, 'release');
  assert.equal(res.latestVersion, '1.3.2');
  assert.equal(res.updateId, 'release:v1.3.2');
  assert.equal(res.source, 'releases/latest');
});

test('checkForUpdates detects main-branch commit updates for git installs and avoids false alerts when ahead', async () => {
  const localSha = '1111111111111111111111111111111111111111';
  const remoteSha = '2222222222222222222222222222222222222222';
  const fetchMock = async url => {
    const s = String(url);
    if (s.endsWith('/releases.atom')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          `<feed><entry><id>tag:github.com,2008:Repository/1/v1.3.0</id><link rel="alternate" href="https://github.com/artemka121212/AgentLingua/releases/tag/v1.3.0"/><title>v1.3.0</title></entry></feed>`
      };
    }
    if (s.endsWith('/commits/main.atom')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          `<feed><entry><id>tag:github.com,2008:Grit::Commit/${remoteSha}</id><link rel="alternate" href="https://github.com/artemka121212/AgentLingua/commit/${remoteSha}"/><title>fix(daemon): stop duplicate spawns</title></entry></feed>`
      };
    }
    return { ok: false, status: 404, text: async () => '' };
  };

  // Remote commit NOT an ancestor of HEAD -> update available!
  const behind = await checkForUpdates({
    currentVersion: '1.3.0',
    repo: 'artemka121212/AgentLingua',
    localGit: { isGitRepo: true, branch: 'main', headSha: localSha, shortSha: localSha.slice(0, 7) },
    isAncestorFn: () => false,
    fetchImpl: fetchMock
  });
  assert.equal(behind.available, true);
  assert.equal(behind.kind, 'commit');
  assert.equal(behind.updateId, `commit:${remoteSha.slice(0, 12)}`);
  assert.equal(behind.url, 'https://github.com/artemka121212/AgentLingua/compare/1111111...2222222');

  // Remote commit IS an ancestor of HEAD (local repo is ahead of origin/main) -> NO false alert!
  const ahead = await checkForUpdates({
    currentVersion: '1.3.0',
    repo: 'artemka121212/AgentLingua',
    localGit: { isGitRepo: true, branch: 'main', headSha: localSha, shortSha: localSha.slice(0, 7) },
    isAncestorFn: () => true,
    fetchImpl: fetchMock
  });
  assert.equal(ahead.available, false);
  assert.equal(ahead.kind, 'none');
});

test('createUpdateController deduplicates 24h notifications, respects Skip, and honors checkUpdates setting', async () => {
  const tmpDir = makeTmpDir();
  try {
    let clock = Date.parse('2026-12-30T12:00:00Z');
    let remoteTag = 'v1.4.0';
    const shownEvents = [];

    const fetchMock = async url => {
      if (String(url).endsWith('/releases.atom')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            `<feed><entry><id>tag:github.com,2008:Repository/1/${remoteTag}</id><link rel="alternate" href="https://github.com/artemka121212/AgentLingua/releases/tag/${remoteTag}"/><title>AgentLingua ${remoteTag}</title></entry></feed>`
        };
      }
      return { ok: false, status: 404, text: async () => '' };
    };

    saveTranslatorSettings(tmpDir, { checkUpdates: true, targetLanguage: 'ru' });
    assert.equal(readTranslatorSettings(tmpDir).checkUpdates, true);

    const ctrl = createUpdateController({
      dataDir: tmpDir,
      readSettings: () => readTranslatorSettings(tmpDir),
      fetchImpl: fetchMock,
      notifierImpl: args => {
        shownEvents.push(args);
        return { shown: true, method: 'mock' };
      },
      autoCheck: false,
      now: () => clock
    });

    // 1st check -> pops up notification
    const r1 = await ctrl.check({ force: true, notify: true });
    assert.equal(r1.available, true);
    assert.equal(r1.notification.shown, true);
    assert.equal(shownEvents.length, 1);
    assert.equal(shownEvents[0].targetLanguage, 'ru');

    // 2nd check 2 hours later -> suppressed by 24h cooldown
    clock += 2 * 60 * 60 * 1000;
    const r2 = await ctrl.check({ force: true, notify: true });
    assert.equal(r2.notification.shown, false);
    assert.equal(shownEvents.length, 1);

    // Dismiss permanently -> still suppressed even after 48 hours
    ctrl.dismiss('release:v1.4.0', { permanent: true });
    clock += 48 * 60 * 60 * 1000;
    const r3 = await ctrl.check({ force: true, notify: true });
    assert.equal(r3.notification.shown, false);
    assert.equal(shownEvents.length, 1);

    // Newer version ships -> notifies immediately!
    remoteTag = 'v1.4.1';
    const r4 = await ctrl.check({ force: true, notify: true });
    assert.equal(r4.latestVersion, '1.4.1');
    assert.equal(r4.notification.shown, true);
    assert.equal(shownEvents.length, 2);

    // Disabled via settings -> non-forced check skips cleanly
    saveTranslatorSettings(tmpDir, { checkUpdates: false });
    assert.equal(readTranslatorSettings(tmpDir).checkUpdates, false);
    const r5 = await ctrl.check({ force: false, notify: true });
    assert.equal(r5.skippedReason, 'disabled');

    ctrl.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('showDesktopUpdateNotification writes non-secret payload and spawns UpdatePopup.ps1 on win32', () => {
  const tmpDir = makeTmpDir();
  try {
    const calls = [];
    const res = showDesktopUpdateNotification({
      update: {
        available: true,
        kind: 'release',
        repo: 'artemka121212/AgentLingua',
        currentVersion: '1.3.0',
        latestVersion: '1.3.5',
        isGitRepo: true,
        updateId: 'release:v1.3.5',
        title: 'Desktop update popup & Codex retry fix',
        url: 'https://github.com/artemka121212/AgentLingua/releases/tag/v1.3.5'
      },
      dataDir: tmpDir,
      targetLanguage: 'ru',
      platform: 'win32',
      spawnImpl: (exe, args, opts) => {
        calls.push({ exe, args, opts });
        return { pid: 4242, unref() {} };
      }
    });

    assert.equal(res.shown, true);
    assert.equal(res.method, 'win32_popup');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].exe, 'powershell.exe');
    assert.ok(calls[0].args.includes('-STA'));
    assert.ok(calls[0].args.some(a => a.endsWith('UpdatePopup.ps1')));

    const payload = JSON.parse(fs.readFileSync(res.payloadFile, 'utf8'));
    assert.equal(payload.heading, 'Доступно обновление AgentLingua');
    assert.equal(payload.badge, 'v1.3.0 -> v1.3.5');
    assert.equal(payload.updateBtn, 'Обновить');
    assert.equal(payload.detailsBtn, 'Что нового');
    assert.equal(payload.skipBtn, 'Пропустить');
    assert.equal(payload.url, 'https://github.com/artemka121212/AgentLingua/releases/tag/v1.3.5');
    assert.equal(payload.canSelfUpdate, true);
    assert.equal('adminToken' in payload, false);

    // Non-git install marks canSelfUpdate=false so clicking Update opens GitHub directly
    const zipPayload = buildUpdatePopupPayload({
      update: {
        available: true,
        kind: 'release',
        repo: 'artemka121212/AgentLingua',
        currentVersion: '1.3.0',
        latestVersion: '1.3.5',
        isGitRepo: false,
        updateId: 'release:v1.3.5',
        title: 'Release',
        url: 'https://github.com/artemka121212/AgentLingua/releases/tag/v1.3.5'
      },
      dataDir: tmpDir,
      targetLanguage: 'en'
    });
    assert.equal(zipPayload.updateBtn, 'Update');
    assert.equal(zipPayload.canSelfUpdate, false);
    assert.equal(shouldNotifyUpdate({ skippedId: 'release:v1.3.5' }, { available: true, updateId: 'release:v1.3.5' }), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('performSelfUpdate fast-forwards cleanly, preserves non-overlapping local edits, and blocks overlapping conflicts', () => {
  const tmpDir = makeTmpDir();
  const git = (cwd, args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  try {
    const bareDir = path.join(tmpDir, 'origin.git');
    const authorDir = path.join(tmpDir, 'author');
    const userDir = path.join(tmpDir, 'user');
    const dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(bareDir, { recursive: true });
    fs.mkdirSync(authorDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });

    git(bareDir, ['init', '--bare', '-b', 'main']);
    git(authorDir, ['init', '-b', 'main']);
    git(authorDir, ['config', 'user.email', 'test@example.com']);
    git(authorDir, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(authorDir, 'package.json'), JSON.stringify({ name: 'tra-translator', version: '1.3.0' }));
    fs.writeFileSync(path.join(authorDir, 'app.txt'), 'v1\n');
    fs.writeFileSync(path.join(authorDir, 'local-only.txt'), 'original\n');
    git(authorDir, ['add', '.']);
    git(authorDir, ['commit', '-m', 'init']);
    git(authorDir, ['remote', 'add', 'origin', bareDir]);
    git(authorDir, ['push', '-u', 'origin', 'main']);

    // Clone user copy
    git(tmpDir, ['clone', '-b', 'main', bareDir, userDir]);
    git(userDir, ['config', 'user.email', 'user@example.com']);
    git(userDir, ['config', 'user.name', 'User']);

    // Case 1: Already up to date
    const rUpToDate = performSelfUpdate({ traRoot: userDir, dataDir });
    assert.equal(rUpToDate.ok, true);
    assert.equal(rUpToDate.status, 'up_to_date');
    assert.equal(rUpToDate.changed, false);

    // Push upstream commit modifying app.txt + package.json (NOT local-only.txt)
    fs.writeFileSync(path.join(authorDir, 'package.json'), JSON.stringify({ name: 'tra-translator', version: '1.3.1' }));
    fs.writeFileSync(path.join(authorDir, 'app.txt'), 'v2\n');
    git(authorDir, ['add', '.']);
    git(authorDir, ['commit', '-m', 'release 1.3.1']);
    git(authorDir, ['push', 'origin', 'main']);

    // User has a non-overlapping local edit in local-only.txt
    fs.writeFileSync(path.join(userDir, 'local-only.txt'), 'my custom edit\n');

    // Case 2: Safe fast-forward succeeds AND preserves user's non-overlapping edit
    const rUpdated = performSelfUpdate({ traRoot: userDir, dataDir });
    assert.equal(rUpdated.ok, true);
    assert.equal(rUpdated.status, 'updated');
    assert.equal(rUpdated.changed, true);
    assert.equal(rUpdated.afterVersion, '1.3.1');
    assert.equal(fs.readFileSync(path.join(userDir, 'app.txt'), 'utf8').trim(), 'v2');
    assert.equal(fs.readFileSync(path.join(userDir, 'local-only.txt'), 'utf8').trim(), 'my custom edit');

    // Case 3: Push upstream commit modifying local-only.txt -> MUST refuse to clobber user edit!
    fs.writeFileSync(path.join(authorDir, 'local-only.txt'), 'upstream conflict\n');
    git(authorDir, ['add', '.']);
    git(authorDir, ['commit', '-m', 'conflict commit']);
    git(authorDir, ['push', 'origin', 'main']);

    const rConflict = performSelfUpdate({ traRoot: userDir, dataDir });
    assert.equal(rConflict.ok, false);
    assert.equal(rConflict.reason, 'dirty_conflict');
    assert.ok(rConflict.conflictFiles.includes('local-only.txt'));
    assert.equal(fs.readFileSync(path.join(userDir, 'local-only.txt'), 'utf8').trim(), 'my custom edit');

    // Case 4: Non-git directory returns fallback cleanly
    const plainDir = path.join(tmpDir, 'zip-install');
    fs.mkdirSync(plainDir, { recursive: true });
    fs.writeFileSync(path.join(plainDir, 'package.json'), JSON.stringify({ name: 'tra-translator', version: '1.3.0' }));
    const rNonGit = performSelfUpdate({ traRoot: plainDir, dataDir });
    assert.equal(rNonGit.ok, false);
    assert.equal(rNonGit.reason, 'not_git_repo');
    assert.match(rNonGit.fallbackUrl, /^https:\/\/github\.com\//);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
