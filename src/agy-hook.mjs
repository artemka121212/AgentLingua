import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { jsonRead, writeJSON, acquireDaemonStartupLock } from './core/lib.mjs';
import { readTranslatorSettings, isAutonomousOrcaDispatch } from './core/translator.mjs';
import { extractCleanUserRequest, parseAntigravityTranscript } from './core/antigravity.mjs';
import { createTranslatorBridge, defaultBridgeDataDir, DEFAULT_BRIDGE_PORT } from './bridge.mjs';

const srcDir = path.dirname(fileURLToPath(import.meta.url));
const traRoot = path.resolve(srcDir, '..');

function parseCliDataDir(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data-dir' && argv[i + 1]) return path.resolve(argv[i + 1]);
  }
  return defaultBridgeDataDir();
}

function loadHookState(filePath) {
  const data = jsonRead(filePath, { version: 1, conversations: {} });
  data.conversations ||= {};
  return data;
}

function saveHookState(filePath, state) {
  const keys = Object.keys(state.conversations || {});
  if (keys.length > 120) {
    for (const k of keys.slice(0, keys.length - 100)) {
      delete state.conversations[k];
    }
  }
  writeJSON(filePath, state);
}

const DAEMON_ONLY_ACTIONS = new Set(['nativeReconcile', 'nativeAttach', 'nativeDetach', 'nativeStatus']);

function readStdinWithTimeout(timeoutMs = 3000) {
  return new Promise(resolve => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }
    let chunks = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.removeListener('data', onData);
      process.stdin.removeListener('end', onEnd);
      process.stdin.removeListener('error', onError);
      try { process.stdin.pause(); } catch {}
      try { process.stdin.unref?.(); } catch {}
      resolve(chunks);
    };
    const onData = chunk => { chunks += String(chunk); };
    const onEnd = () => finish();
    const onError = () => finish();
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
    process.stdin.on('end', onEnd);
    process.stdin.on('error', onError);
    try { process.stdin.resume(); } catch {}
  });
}

async function ensureBridgeServerStarted(dataDir, port = Number(process.env.TRA_PORT || DEFAULT_BRIDGE_PORT)) {
  const probeHealth = async (timeoutMs = 2500) => {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health?lite=1`, {
        headers: { connection: 'close' },
        signal: AbortSignal.timeout(timeoutMs)
      });
      return res.ok;
    } catch {
      return false;
    }
  };
  if (await probeHealth(2500)) return port;

  const releaseLock = acquireDaemonStartupLock(dataDir, 15_000);
  try {
    if (releaseLock) {
      if (await probeHealth(1500)) return port;
      const nodeCmd = /antigravity\.exe$/i.test(process.execPath) ? 'node' : process.execPath;
      const child = spawn(
        nodeCmd,
        [path.join(srcDir, 'server.mjs'), '--port', String(port), '--data-dir', dataDir],
        {
          cwd: traRoot,
          detached: true,
          windowsHide: true,
          stdio: 'ignore'
        }
      );
      child.unref();
    }
    for (let i = 0; i < 16; i++) {
      await new Promise(r => setTimeout(r, 250));
      if (await probeHealth(1000)) return port;
    }
  } catch {
    /* best-effort startup */
  } finally {
    releaseLock?.();
  }
  return null;
}

async function callBridgeAction(dataDir, action, payload, timeoutMs = 90000) {
  const gw = jsonRead(path.join(dataDir, 'gateway.json'), null);
  const port = Number(gw?.port || process.env.TRA_PORT || DEFAULT_BRIDGE_PORT);
  const token = gw?.adminToken || jsonRead(path.join(dataDir, 'bridge-token.json'), null)?.adminToken;

  if (token) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/bridge/action`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          host: `127.0.0.1:${port}`,
          connection: 'close',
          'x-tra-bridge-token': token
        },
        body: JSON.stringify({ action, payload }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (res.ok) {
        const body = await res.json();
        if (body?.ok) return body.value;
      }
    } catch {}
  }

  // Never run persistent CDP/daemon-only actions in-process inside a short-lived hook.
  if (DAEMON_ONLY_ACTIONS.has(action)) {
    return { skipped: true, reason: 'daemon_unreachable' };
  }

  // Fallback in-process via Direct Antigravity Cloud Code (zero OmniRoute, zero daemon dependency)
  const fallbackBridge = createTranslatorBridge({
    bridgeDir: dataDir,
    autoSyncPricing: false,
    enableNativeAutoWatch: false
  });
  try {
    return await fallbackBridge.dispatchAction(action, payload);
  } finally {
    try { fallbackBridge.close?.(); } catch {}
  }
}

const ORCA_ENV_KEYS = [
  'TRA_ORCA_ENGLISH_ONLY',
  'ORCA_PANE_KEY',
  'ORCA_TAB_ID',
  'ORCA_WORKTREE_ID',
  'ORCA_AGENT_HOOK_PORT',
  'ORCA_AGENT_LAUNCH_TOKEN',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_RUN_ID',
  'ORCA_DISPATCH_ID',
  'ORCA_TASK_ID'
];
const ORCA_PATH_RE = /[\\/]orca[\\/]workspaces[\\/]/i;

function isOrcaRuntimeContext(payload = {}) {
  for (const key of ORCA_ENV_KEYS) {
    const v = String(process.env[key] || '').trim();
    if (v && v !== '0' && v.toLowerCase() !== 'false') return true;
  }
  const paths = [
    process.cwd(),
    payload?.cwd,
    payload?.workspacePath,
    payload?.workingDirectory
  ];
  for (const p of paths) {
    if (typeof p === 'string' && ORCA_PATH_RE.test(p)) return true;
  }
  return false;
}

async function run() {
  if (process.env.TRA_DISABLE_HOOK === '1') {
    process.stdout.write('{}\n');
    return;
  }
  const dataDir = parseCliDataDir(process.argv.slice(2));
  let rawInput = '';
  try {
    rawInput = await readStdinWithTimeout(3000);
  } catch {}

  let payload = {};
  try {
    payload = rawInput.trim() ? JSON.parse(rawInput) : {};
  } catch {
    payload = {};
  }

  const eventName = String(payload.hookEventName || '');

  if (eventName === 'SessionStart') {
    await ensureBridgeServerStarted(dataDir);
    const settingsOnStart = readTranslatorSettings(dataDir);
    if (settingsOnStart.enabled && settingsOnStart.antigravityOutputMode === 'cdp_native' && settingsOnStart.antigravityAutoAttach !== false) {
      await callBridgeAction(dataDir, 'nativeReconcile', { startup: true }, 7000).catch(() => {});
    }
    process.stdout.write('{}\n');
    return;
  }

  // Autonomous or Orca multi-agent sessions remain strictly English-only (0 bridge calls).
  if (isOrcaRuntimeContext(payload)) {
    if (eventName === 'PreToolUse') {
      process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
    } else {
      process.stdout.write('{}\n');
    }
    return;
  }

  const settings = readTranslatorSettings(dataDir);
  // Zero-leak anti-conflict guard: in cdp_native mode, translation happens outside LLM context via CDP,
  // so PreInvocation/PreToolUse/PostInvocation hooks must NEVER inject context or rewrite tool calls.
  if (!settings.enabled || settings.antigravityOutputMode === 'cdp_native') {
    if (eventName === 'PreToolUse') {
      process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
    } else {
      process.stdout.write('{}\n');
    }
    return;
  }

  const convId = String(payload.conversationId || 'default').trim() || 'default';
  const hookStateFile = path.join(dataDir, 'antigravity-hook-state.json');

  try {
    if (eventName === 'PreInvocation') {
      const parsed = payload.transcriptPath
        ? parseAntigravityTranscript(payload.transcriptPath)
        : { latestUserStep: null };

      const latestUserStep = parsed.latestUserStep;
      const stepIndex = latestUserStep?.step_index ?? null;
      const hookState = loadHookState(hookStateFile);
      const convState = (hookState.conversations[convId] ||= {});

      if (stepIndex !== null && convState.lastTranslatedUserStep === stepIndex) {
        process.stdout.write('{}\n');
        return;
      }

      const rawUserText =
        typeof latestUserStep?.content === 'string'
          ? latestUserStep.content
          : typeof payload.lastUserInput === 'string'
            ? payload.lastUserInput
            : '';
      const cleanPrompt = extractCleanUserRequest(rawUserText);
      const isInternalReview =
        latestUserStep?.source === 'SYSTEM' ||
        /^\s*\[plan review(?:\s+due)?\]/i.test(cleanPrompt) ||
        isAutonomousOrcaDispatch({ input: [{ role: 'user', content: cleanPrompt }] });
      if (isInternalReview) {
        process.stdout.write('{}\n');
        return;
      }

      if (stepIndex !== null) convState.lastTranslatedUserStep = stepIndex;
      convState.lastUserOriginal = cleanPrompt;
      convState.lastUserTranslated = cleanPrompt;
      saveHookState(hookStateFile, hookState);

      if (!cleanPrompt) {
        process.stdout.write('{}\n');
        return;
      }

      const res = await callBridgeAction(dataDir, 'antigravityTranslateInput', {
        conversationId: convId,
        text: cleanPrompt,
        stepIndex,
        transcriptPath: payload.transcriptPath || '',
        modelName: payload.modelName || ''
      });

      if (res?.translated && typeof res.text === 'string' && res.text.trim()) {
        const freshState = loadHookState(hookStateFile);
        const freshConv = (freshState.conversations[convId] ||= {});
        freshConv.lastUserOriginal = cleanPrompt;
        freshConv.lastUserTranslated = res.text;
        saveHookState(hookStateFile, freshState);

        process.stdout.write(
          JSON.stringify({
            injectSteps: [
              {
                systemMessage: {
                  systemMessage: `[ENGLISH PROMPT SUMMARY]\n${res.text.trim()}`
                }
              }
            ]
          }) + '\n'
        );
        return;
      }

      process.stdout.write('{}\n');
      return;
    }

    if (eventName === 'PreToolUse') {
      const toolName = payload.toolCall?.name || payload.toolName || '';
      const toolArgs = payload.toolCall?.args || payload.toolInput || {};
      if (toolName !== 'ask_question' || !Array.isArray(toolArgs.questions)) {
        process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
        return;
      }

      const res = await callBridgeAction(
        dataDir,
        'antigravityTranslateQuestions',
        { conversationId: convId, questions: toolArgs.questions },
        50000
      );

      if (res?.translated && Array.isArray(res.questions)) {
        process.stdout.write(
          JSON.stringify({
            decision: 'allow',
            overwrite: {
              questions: res.questions
            }
          }) + '\n'
        );
        return;
      }

      process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
      return;
    }

    if (eventName === 'PostInvocation') {
      if (!payload.transcriptPath) {
        process.stdout.write('{}\n');
        return;
      }
      const hookState = loadHookState(hookStateFile);
      const convState = (hookState.conversations[convId] ||= {});
      const parsed = parseAntigravityTranscript(payload.transcriptPath, {
        sincePlannerStep: Number.isInteger(convState.lastUsagePlannerStep) ? convState.lastUsagePlannerStep : -1
      });
      const lastStep = parsed.lastStep;
      if (!lastStep || lastStep.type !== 'PLANNER_RESPONSE') {
        process.stdout.write('{}\n');
        return;
      }
      if (Array.isArray(lastStep.tool_calls) && lastStep.tool_calls.length > 0) {
        process.stdout.write('{}\n');
        return;
      }
      const replyContent = String(lastStep.content || '').trim();
      if (!replyContent) {
        process.stdout.write('{}\n');
        return;
      }

      if (lastStep.step_index !== undefined && convState.lastTranslatedPlannerStep === lastStep.step_index) {
        process.stdout.write('{}\n');
        return;
      }
      if (lastStep.step_index !== undefined) {
        convState.lastTranslatedPlannerStep = lastStep.step_index;
      }
      const nextUsageStep = Math.max(
        Number.isInteger(convState.lastUsagePlannerStep) ? convState.lastUsagePlannerStep : -1,
        Number.isInteger(parsed.maxPlannerStepIndex) ? parsed.maxPlannerStepIndex : -1,
        Number.isInteger(lastStep.step_index) ? lastStep.step_index : -1
      );
      if (nextUsageStep >= 0) {
        convState.lastUsagePlannerStep = nextUsageStep;
      }
      saveHookState(hookStateFile, hookState);

      const rawModelName = String(payload.modelName || '').trim();
      const normalizedModelName =
        !rawModelName || rawModelName === 'auto' || rawModelName === 'inherit'
          ? 'gemini-4-argon'
          : rawModelName;
      const fallbackUserOrig =
        convState.lastUserOriginal || extractCleanUserRequest(String(parsed.latestUserStep?.content || ''));

      await callBridgeAction(
        dataDir,
        'antigravityTranslateOutput',
        {
          conversationId: convId,
          text: replyContent,
          replyText: replyContent,
          stepIndex: lastStep.step_index ?? null,
          userStepIndex: parsed.latestUserStep?.step_index ?? null,
          transcriptPath: payload.transcriptPath || '',
          modelName: normalizedModelName,
          usage: parsed.usage,
          userOriginalText: fallbackUserOrig,
          userTranslatedText: convState.lastUserTranslated || fallbackUserOrig,
          lastUserOriginal: fallbackUserOrig,
          lastUserTranslated: convState.lastUserTranslated || fallbackUserOrig
        },
        110000
      );

      // IMPORTANT: Never emit `injectSteps[].systemMessage.metadata.user_markdown` as a raw string.
      // Antigravity's Go hookcaller panics with `type mismatch: cannot convert string to message`.
      process.stdout.write('{}\n');
      return;
    }

    process.stdout.write('{}\n');
  } catch {
    if (eventName === 'PreToolUse') {
      process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n');
    } else {
      process.stdout.write('{}\n');
    }
  }
}

const hardWatchdog = setTimeout(() => {
  process.exit(0);
}, 115_000);
hardWatchdog.unref?.();

try {
  await run();
} finally {
  clearTimeout(hardWatchdog);
  try { process.stdin.pause(); } catch {}
  try { process.stdin.unref?.(); } catch {}
  process.exitCode = 0;
}
