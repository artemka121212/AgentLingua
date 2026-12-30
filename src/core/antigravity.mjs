import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { jsonRead, writeJSON, defaultDataDir, defaultCodexHome } from './lib.mjs';
import {
  readTranslatorSettings,
  readTranslatorState,
  updateTranslatorState,
  detectLanguage,
  translateText,
  resolveTargetLanguage,
  stripTranslationIndicators,
  messageHash
} from './translator.mjs';
import { countTokens } from './economics.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const NON_LATIN_SCRIPT_RE =
  /[а-яёіїєґўәғқңөұүһ\u0370-\u03ff\u0530-\u058f\u0590-\u05ff\u0600-\u06ff\u0900-\u09ff\u0e00-\u0e7f\u10a0-\u10ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/i;

export function defaultGeminiDir() {
  return process.env.TRA_GEMINI_DIR ? path.resolve(process.env.TRA_GEMINI_DIR) : path.join(os.homedir(), '.gemini');
}

export function defaultAntigravityPluginsDir(geminiDir = defaultGeminiDir()) {
  return path.join(path.resolve(geminiDir), 'config', 'plugins');
}

/**
 * Extracts the clean user request from an Antigravity USER_INPUT step,
 * unwrapping <USER_REQUEST>...</USER_REQUEST> and ignoring pure <CONTEXT_SUMMARY> compaction steps.
 */
export function extractCleanUserRequest(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return '';
  const userReqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(rawText);
  if (userReqMatch) {
    return userReqMatch[1].trim();
  }
  if (/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/i.test(rawText)) {
    const remainder = rawText
      .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, '')
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
      .trim();
    if (!remainder) return '';
    return remainder;
  }
  return rawText
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .trim();
}

function parseJsonLines(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {}
  }
  return out;
}

/**
 * Parses Antigravity's transcript.jsonl and transparently resolves truncated content
 * from transcript_full.jsonl only for steps that list "content" in truncated_fields.
 */
export function parseAntigravityTranscript(transcriptPath, { sincePlannerStep = -1 } = {}) {
  const entries = parseJsonLines(transcriptPath);
  if (!entries.length) {
    return {
      entries: [],
      latestUserStep: null,
      lastStep: null,
      maxPlannerStepIndex: -1,
      usage: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
    };
  }

  let fullEntriesByStepIndex = null;
  const ensureFullStep = step => {
    if (!step || !Array.isArray(step.truncated_fields) || !step.truncated_fields.includes('content')) {
      return step;
    }
    if (!fullEntriesByStepIndex) {
      fullEntriesByStepIndex = new Map();
      const fullPath = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
      for (const fullItem of parseJsonLines(fullPath)) {
        if (fullItem && fullItem.step_index !== undefined) {
          fullEntriesByStepIndex.set(fullItem.step_index, fullItem);
        }
      }
    }
    const fullMatch = fullEntriesByStepIndex.get(step.step_index);
    return fullMatch ? { ...step, content: fullMatch.content ?? step.content } : step;
  };

  let latestUserIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.type === 'USER_INPUT') {
      latestUserIdx = i;
      break;
    }
  }

  const latestUserStep = latestUserIdx >= 0 ? ensureFullStep(entries[latestUserIdx]) : null;
  const lastStep = ensureFullStep(entries[entries.length - 1]);

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let maxPlannerStepIndex = -1;
  const startIdx = latestUserIdx >= 0 ? latestUserIdx + 1 : 0;
  for (let i = startIdx; i < entries.length; i++) {
    const step = entries[i];
    if (step?.type === 'PLANNER_RESPONSE') {
      const sIdx = Number(step.step_index);
      if (Number.isFinite(sIdx) && sIdx > maxPlannerStepIndex) {
        maxPlannerStepIndex = sIdx;
      }
      if (Number.isFinite(sincePlannerStep) && sincePlannerStep >= 0 && Number.isFinite(sIdx) && sIdx <= sincePlannerStep) {
        continue;
      }
      inputTokens += Math.max(0, Number(step.input_tokens || 0));
      cacheReadTokens += Math.max(0, Number(step.cache_read_tokens || 0));
      outputTokens += Math.max(0, Number(step.output_tokens || 0));
    }
  }

  return {
    entries,
    latestUserStep,
    lastStep,
    maxPlannerStepIndex,
    usage: { inputTokens, cacheReadTokens, outputTokens }
  };
}

function hasNonEnglishNaturalProse(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  const stripped = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\r\n]+`/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, (_full, label) => (NON_LATIN_SCRIPT_RE.test(label) ? ` ${label} ` : ' '))
    .replace(/(?:https?:\/\/|file:\/\/|customization:\/\/|sidecar:\/\/|conversation:\/\/)\S+/g, ' ');
  if (NON_LATIN_SCRIPT_RE.test(stripped)) return true;
  const det = detectLanguage(text);
  return !!(det && det !== 'en' && det !== 'und');
}

export function buildAntigravityPreInvocationMessage(translatedText, sourceLanguage = 'ru') {
  const langUpper = String(sourceLanguage || 'ru').toUpperCase();
  return (
    `[TRA BRIDGE — ANTIGRAVITY 100% EN CONTEXT (${langUpper} -> EN)]\n` +
    `The user wrote their request in "${sourceLanguage}". To maximize reasoning precision and BPE/Prompt-Cache efficiency, TRA Bridge translated their prompt into English below:\n\n` +
    `<TRANSLATED_USER_REQUEST_EN>\n${translatedText}\n</TRANSLATED_USER_REQUEST_EN>\n\n` +
    `IMPORTANT LANGUAGE DIRECTIVE FOR ANTIGRAVITY IDE:\n` +
    `1. Perform 100% of internal reasoning (thinking), codebase/web searches, shell commands, subagent prompts, and tool arguments strictly in **English**.\n` +
    `2. Because Antigravity IDE streams your final message directly to the chat UI (without an HTTP response rewriter, and PostInvocation injectSteps are not rendered after terminal turns), write ONLY your final user-facing reply directly in "${sourceLanguage}".\n` +
    `3. Preserve all code blocks, inline code, file:// links, customization:// links, sidecar:// links, conversation:// links, and <plugin-card> elements verbatim.`
  );
}

/**
 * Executes Antigravity translation actions inside gateway.mjs, sharing its keyCache,
 * translator state, and TokenEconomicsEngine instance.
 */
const SAFE_CONV_ID_RE = /^[A-Za-z0-9_-]{6,120}$/;

function resolveFullStepContent(step, transcriptPath, fullMapRef) {
  if (!step || !Array.isArray(step.truncated_fields) || !step.truncated_fields.includes('content')) {
    return step;
  }
  if (!fullMapRef.map) {
    fullMapRef.map = new Map();
    const fullPath = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
    for (const fullItem of parseJsonLines(fullPath)) {
      if (fullItem && fullItem.step_index !== undefined) {
        fullMapRef.map.set(fullItem.step_index, fullItem);
      }
    }
  }
  const fullMatch = fullMapRef.map.get(step.step_index);
  return fullMatch ? { ...step, content: fullMatch.content ?? step.content } : step;
}

function stripQuotedSnippetsAndCode(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/`[^`\r\n]+`/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, (_full, label) => (NON_LATIN_SCRIPT_RE.test(label) ? ` ${label} ` : ' '))
    .replace(/(?:https?:\/\/|file:\/\/|customization:\/\/|sidecar:\/\/|conversation:\/\/)\S+/g, ' ')
    .replace(/"[^"\n]{1,120}"|«[^»\n]{1,120}»/g, ' ');
}

function isRussianPassthroughText(text, targetLang = 'ru') {
  if (String(targetLang || '').toLowerCase() !== 'ru') return false;
  const cleaned = stripQuotedSnippetsAndCode(text);
  const cyrillicChars = (cleaned.match(/[а-яё]/gi) || []).length;
  const latinChars = (cleaned.match(/[a-z]/gi) || []).length;
  return cyrillicChars > 24 && cyrillicChars > latinChars * 0.45;
}

function findBrainTranscriptPath(convId, geminiDir = defaultGeminiDir()) {
  const cleanId = String(convId || '').trim();
  if (!SAFE_CONV_ID_RE.test(cleanId)) return null;
  const rootDir = path.resolve(geminiDir || defaultGeminiDir());
  for (const prod of ['antigravity', 'antigravity-ide', 'antigravity-cli']) {
    const candidate = path.join(rootDir, prod, 'brain', cleanId, '.system_generated', 'logs', 'transcript.jsonl');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function listDiskConversations(geminiDir = defaultGeminiDir(), limit = 20) {
  const rootDir = path.resolve(geminiDir || defaultGeminiDir());
  const byId = new Map();
  for (const prod of ['antigravity', 'antigravity-ide', 'antigravity-cli']) {
    const brainDir = path.join(rootDir, prod, 'brain');
    if (!fs.existsSync(brainDir)) continue;
    let dirs = [];
    try {
      dirs = fs.readdirSync(brainDir);
    } catch {
      dirs = [];
    }
    for (const convId of dirs) {
      if (!SAFE_CONV_ID_RE.test(convId)) continue;
      const tPath = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(tPath)) continue;
      try {
        const st = fs.statSync(tPath);
        const prev = byId.get(convId);
        if (!prev || st.mtimeMs > prev.mtimeMs) {
          byId.set(convId, { convId, transcriptPath: tPath, mtimeMs: st.mtimeMs });
        }
      } catch {}
    }
  }
  return [...byId.values()].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, limit);
}

function extractRecentTranscriptTurns(transcriptPath, maxTurns = 8, existingMessages = {}) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return [];
  const entries = parseJsonLines(transcriptPath);
  if (!entries.length) return [];
  const fullMapRef = { map: null };
  const turns = [];
  let currentTurn = null;

  for (const rawStep of entries) {
    if (!rawStep) continue;
    if (rawStep.type === 'USER_INPUT') {
      const fullUser = resolveFullStepContent(rawStep, transcriptPath, fullMapRef);
      const cleanPrompt = extractCleanUserRequest(String(fullUser.content || ''));
      const isInternal =
        fullUser.source === 'SYSTEM' ||
        /^\s*(?:\[plan review(?:\s+due)?\]|\[TRA_INTERNAL_TRANSLATOR\]|You are a stateless, neutral professional translator\.)/i.test(
          cleanPrompt
        );
      if (!cleanPrompt || isInternal) continue;
      const srcLang = detectLanguage(cleanPrompt) || 'en';
      currentTurn = {
        id: `step:${fullUser.step_index ?? turns.length}`,
        userStepIndex: fullUser.step_index ?? null,
        plannerStepIndex: null,
        userOriginal: cleanPrompt,
        userTranslated: cleanPrompt,
        replyEn: '',
        replyTranslated: '',
        sourceLanguage: srcLang,
        targetLanguage: 'ru',
        model: '',
        translatorModel: '',
        state: 'waiting_agent',
        passthrough: false,
        userDurationMs: 0,
        replyDurationMs: 0,
        enOutputTokens: 0,
        virtualOutputTokens: 0,
        savedOutputTokens: 0,
        at: fullUser.created_at || null,
        updatedAt: fullUser.created_at || null,
        backfilled: true
      };
      turns.push(currentTurn);
      continue;
    }

    if (
      rawStep.type === 'PLANNER_RESPONSE' &&
      (!Array.isArray(rawStep.tool_calls) || rawStep.tool_calls.length === 0)
    ) {
      const fullPlanner = resolveFullStepContent(rawStep, transcriptPath, fullMapRef);
      const replyText = stripTranslationIndicators(String(fullPlanner.content || '').trim());
      if (!replyText) continue;
      if (!currentTurn) {
        currentTurn = {
          id: `step:${fullPlanner.step_index ?? turns.length}`,
          userStepIndex: null,
          plannerStepIndex: null,
          userOriginal: '',
          userTranslated: '',
          replyEn: '',
          replyTranslated: '',
          sourceLanguage: 'en',
          targetLanguage: 'ru',
          model: '',
          translatorModel: '',
          state: 'done',
          passthrough: false,
          userDurationMs: 0,
          replyDurationMs: 0,
          enOutputTokens: 0,
          virtualOutputTokens: 0,
          savedOutputTokens: 0,
          at: fullPlanner.created_at || null,
          updatedAt: fullPlanner.created_at || null,
          backfilled: true
        };
        turns.push(currentTurn);
      }
      const cachedMsg = existingMessages?.[messageHash(replyText)];
      const cachedTranslated = cachedMsg?.translatedText ? stripTranslationIndicators(String(cachedMsg.translatedText)) : '';
      const heavyRu = isRussianPassthroughText(replyText, 'ru');
      const enTok = countTokens(replyText);
      const ruTok = cachedTranslated ? countTokens(cachedTranslated) : 0;

      currentTurn.id = `step:${fullPlanner.step_index ?? currentTurn.userStepIndex ?? turns.length}`;
      currentTurn.plannerStepIndex = fullPlanner.step_index ?? null;
      currentTurn.replyEn = replyText;
      currentTurn.replyTranslated = cachedTranslated || (heavyRu ? replyText : '');
      currentTurn.passthrough = Boolean(heavyRu && !cachedTranslated);
      currentTurn.model = fullPlanner.model || currentTurn.model || '';
      currentTurn.state = 'done';
      currentTurn.updatedAt = fullPlanner.created_at || currentTurn.updatedAt;
      currentTurn.enOutputTokens = enTok;
      currentTurn.virtualOutputTokens = cachedTranslated ? ruTok : heavyRu ? enTok : 0;
      currentTurn.savedOutputTokens = cachedTranslated ? Math.max(0, ruTok - enTok) : 0;
    }
  }

  return turns.slice(-maxTurns);
}

function upsertTurnFeedEntry(threadRec, matcher = {}, patch = {}) {
  threadRec.turnFeed ||= [];
  const feed = threadRec.turnFeed;
  let idx = -1;

  if (matcher.id) {
    idx = feed.findIndex(item => item && item.id === matcher.id);
  }
  if (idx < 0 && matcher.plannerStepIndex !== null && matcher.plannerStepIndex !== undefined) {
    idx = feed.findIndex(item => item && item.plannerStepIndex === matcher.plannerStepIndex);
  }
  if (idx < 0 && matcher.userStepIndex !== null && matcher.userStepIndex !== undefined) {
    for (let i = feed.length - 1; i >= 0; i--) {
      if (feed[i]?.userStepIndex === matcher.userStepIndex) {
        idx = i;
        break;
      }
    }
  }
  if (idx < 0 && matcher.matchLatestPending) {
    for (let i = feed.length - 1; i >= 0; i--) {
      if (!feed[i]?.replyEn) {
        idx = i;
        break;
      }
    }
  }

  const nowIso = patch.updatedAt || new Date().toISOString();
  if (idx >= 0) {
    feed[idx] = {
      ...feed[idx],
      ...patch,
      updatedAt: nowIso
    };
  } else {
    feed.push({
      id: matcher.id || crypto.randomUUID(),
      userStepIndex: matcher.userStepIndex ?? null,
      plannerStepIndex: matcher.plannerStepIndex ?? null,
      userOriginal: '',
      userTranslated: '',
      replyEn: '',
      replyTranslated: '',
      sourceLanguage: 'ru',
      targetLanguage: 'ru',
      model: '',
      translatorModel: '',
      state: 'waiting_agent',
      passthrough: false,
      userDurationMs: 0,
      replyDurationMs: 0,
      enOutputTokens: 0,
      virtualOutputTokens: 0,
      savedOutputTokens: 0,
      at: patch.at || nowIso,
      updatedAt: nowIso,
      ...patch
    });
  }

  if (feed.length > 40) {
    threadRec.turnFeed = feed.slice(-40);
  }
  return idx >= 0 ? feed[idx] : threadRec.turnFeed[threadRec.turnFeed.length - 1];
}

function buildAntigravityTurnInputs(threadRec, userOrig, userTrans) {
  const rawInput = [];
  const transInput = [];
  const msgs = Object.values(threadRec?.messages || {});
  for (const m of msgs) {
    if (!m || !m.originalText) continue;
    if (m.kind === 'user') {
      const orig = String(m.originalText || '').trim();
      const trans = String(m.translatedText || orig).trim();
      if (orig && trans) {
        rawInput.push({ role: 'user', content: orig });
        transInput.push({ role: 'user', content: trans });
      }
    } else if (m.kind === 'assistant') {
      const en = String(m.originalText || '').trim();
      const nat = String(m.translatedText || en).trim();
      if (en && nat) {
        rawInput.push({ role: 'assistant', content: nat });
        transInput.push({ role: 'assistant', content: en });
      }
    }
  }
  if (!rawInput.some(x => x.role === 'user' && x.content === userOrig) && userOrig) {
    rawInput.push({ role: 'user', content: userOrig });
    transInput.push({ role: 'user', content: userTrans || userOrig });
  }
  return { rawInput, transInput };
}

export async function executeAntigravityGatewayAction({
  action,
  payload = {},
  dataDir,
  resolveRoute,
  economics,
  fetchImpl = fetch
}) {
  const settings = readTranslatorSettings(dataDir);
  const rawConvId = String(payload.conversationId || '').trim();
  const convId = rawConvId || 'default';
  const threadKey = `antigravity:${convId}`;
  const geminiDir = payload.geminiDir ? path.resolve(String(payload.geminiDir)) : defaultGeminiDir();

  if (action === 'antigravityTranslateInput') {
    const rawText = String(payload.text || '').trim();
    if (!rawText) return { translated: false, reason: 'empty', text: '' };
    if (!settings.enabled || settings.translateInput === false) {
      return { translated: false, reason: 'disabled', text: rawText };
    }
    const route = await resolveRoute(settings);
    if (!route?.connection || !route?.model) {
      return { translated: false, reason: 'unconfigured', text: rawText };
    }

    const detected = detectLanguage(rawText) || 'und';
    if (!hasNonEnglishNaturalProse(rawText)) {
      const nowIso = new Date().toISOString();
      updateTranslatorState(dataDir, s => {
        if (convId !== 'default') s.activeAntigravityConvId = convId;
        const t = (s.threads[threadKey] ||= { initialLanguage: null, lastUserLanguage: null, messages: {} });
        if (!t.lastUserLanguage) t.lastUserLanguage = 'en';
        if (payload.transcriptPath) t.transcriptPath = String(payload.transcriptPath);
        t.lastStepIndex = payload.stepIndex ?? t.lastStepIndex;
        t.lastUserOriginal = rawText;
        t.lastUserTranslated = rawText;
        t.updatedAt = nowIso;
        upsertTurnFeedEntry(
          t,
          { userStepIndex: payload.stepIndex ?? null },
          {
            userStepIndex: payload.stepIndex ?? null,
            userOriginal: rawText,
            userTranslated: rawText,
            sourceLanguage: 'en',
            targetLanguage: settings.targetLanguage || 'ru',
            model: String(payload.modelName || ''),
            state: 'waiting_agent',
            passthrough: true,
            at: nowIso,
            updatedAt: nowIso
          }
        );
      });
      return {
        translated: false,
        passthrough: true,
        sourceLanguage: 'en',
        targetLanguage: 'en',
        text: rawText
      };
    }

    const key = messageHash(rawText);
    const current = readTranslatorState(dataDir);
    const cached = current.threads?.[threadKey]?.messages?.[key];
    if (cached && cached.status === 'translated' && cached.translatedText) {
      const srcLang = cached.sourceLanguage || (detected !== 'und' ? detected : settings.targetLanguage || 'ru');
      const nowIso = new Date().toISOString();
      updateTranslatorState(dataDir, s => {
        if (convId !== 'default') s.activeAntigravityConvId = convId;
        const t = (s.threads[threadKey] ||= { initialLanguage: null, lastUserLanguage: null, messages: {} });
        t.lastUserLanguage = srcLang;
        if (payload.transcriptPath) t.transcriptPath = String(payload.transcriptPath);
        t.lastStepIndex = payload.stepIndex ?? t.lastStepIndex;
        t.lastUserOriginal = rawText;
        t.lastUserTranslated = cached.translatedText;
        t.updatedAt = nowIso;
        upsertTurnFeedEntry(
          t,
          { userStepIndex: payload.stepIndex ?? null },
          {
            userStepIndex: payload.stepIndex ?? null,
            userOriginal: rawText,
            userTranslated: cached.translatedText,
            sourceLanguage: srcLang,
            targetLanguage: srcLang !== 'en' ? srcLang : settings.targetLanguage || 'ru',
            model: String(payload.modelName || ''),
            state: 'waiting_agent',
            at: nowIso,
            updatedAt: nowIso
          }
        );
      });
      return {
        translated: true,
        cached: true,
        text: cached.translatedText,
        sourceLanguage: srcLang,
        targetLanguage: 'en',
        showIndicators: settings.showIndicators !== false,
        model: route.model
      };
    }

    const t0 = Date.now();
    updateTranslatorState(dataDir, s => {
      if (convId !== 'default') s.activeAntigravityConvId = convId;
      s.status = {
        state: 'translating',
        direction: 'user->agent',
        phase: 'Antigravity: перевод запроса (User → EN)…',
        preview: rawText.slice(0, 100),
        updatedAt: new Date().toISOString()
      };
    });

    try {
      const res = await translateText({
        text: rawText,
        targetLanguage: 'en',
        connection: route.connection,
        apiKey: route.apiKey,
        apiKeys: route.apiKeys,
        model: route.model,
        effort: route.effort || settings.effort || '',
        fallbackRoutes: route.fallbackRoutes || [],
        instructions: settings.instructions || '',
        timeoutMs: settings.timeoutMs || 90000,
        dataDir,
        fetchImpl
      });
      const actualModel = res.model || route.model;
      const durationMs = Date.now() - t0;
      const sourceLang =
        res.sourceLanguage && res.sourceLanguage !== 'und'
          ? res.sourceLanguage
          : detected !== 'und'
            ? detected
            : settings.targetLanguage || 'ru';
      const nowIso = new Date().toISOString();

      updateTranslatorState(dataDir, s => {
        if (convId !== 'default') s.activeAntigravityConvId = convId;
        const t = (s.threads[threadKey] ||= { initialLanguage: null, lastUserLanguage: null, messages: {} });
        t.messages ||= {};
        if (!t.initialLanguage || (t.initialLanguage === 'en' && sourceLang !== 'en')) {
          t.initialLanguage = sourceLang;
        }
        t.lastUserLanguage = sourceLang;
        if (payload.transcriptPath) t.transcriptPath = String(payload.transcriptPath);
        t.lastStepIndex = payload.stepIndex ?? null;
        t.lastUserOriginal = rawText;
        t.lastUserTranslated = res.text;
        t.updatedAt = nowIso;
        t.messages[key] = {
          key,
          kind: 'user',
          originalText: rawText,
          translatedText: res.text,
          sourceLanguage: sourceLang,
          targetLanguage: 'en',
          durationMs,
          status: 'translated',
          updatedAt: nowIso
        };
        upsertTurnFeedEntry(
          t,
          { userStepIndex: payload.stepIndex ?? null },
          {
            userStepIndex: payload.stepIndex ?? null,
            userOriginal: rawText,
            userTranslated: res.text,
            sourceLanguage: sourceLang,
            targetLanguage: resolveTargetLanguage(settings, t, rawText) || settings.targetLanguage || 'ru',
            model: String(payload.modelName || ''),
            translatorModel: actualModel,
            state: 'waiting_agent',
            userDurationMs: durationMs,
            at: nowIso,
            updatedAt: nowIso
          }
        );
        s.stats ||= { userTranslatedCount: 0, agentTranslatedCount: 0 };
        s.stats.userTranslatedCount = (s.stats.userTranslatedCount || 0) + 1;
        if (!res.passthrough) {
          s.recentTranslations ||= [];
          s.recentTranslations.push({
            id: crypto.randomUUID(),
            direction: 'user->agent',
            sourceLanguage: sourceLang,
            targetLanguage: 'en',
            model: actualModel,
            durationMs,
            originalPreview: rawText.slice(0, 400),
            translatedPreview: res.text.slice(0, 400),
            fullOriginal: rawText.slice(0, 12000),
            fullTranslated: res.text.slice(0, 12000),
            at: nowIso
          });
        }
        s.status = {
          state: 'active',
          direction: 'user->agent',
          phase: `Antigravity: запрос переведён (${sourceLang.toUpperCase()} → EN · ${(durationMs / 1000).toFixed(1)}с)`,
          updatedAt: nowIso
        };
      });

      if (payload.modelName && economics) {
        economics.noteActiveCodexRequest({ model: String(payload.modelName) });
      }
      if (economics && !res.passthrough) {
        economics.recordTranslatorCall({
          model: actualModel,
          inputTokens: countTokens(rawText),
          outputTokens: countTokens(res.text),
          direction: 'user->agent',
          threadId: threadKey,
          at: nowIso
        });
      }

      return {
        translated: !res.passthrough,
        text: res.text,
        sourceLanguage: sourceLang,
        targetLanguage: 'en',
        showIndicators: settings.showIndicators !== false,
        model: actualModel,
        durationMs
      };
    } catch (err) {
      updateTranslatorState(dataDir, s => {
        s.status = { state: 'error', direction: 'user->agent', reason: err.message, updatedAt: new Date().toISOString() };
      });
      throw err;
    }
  }

  if (action === 'antigravityTranslateQuestions') {
    const questions = Array.isArray(payload.questions) ? payload.questions : [];
    if (!questions.length || !settings.enabled) {
      return { translated: false, questions };
    }
    const route = await resolveRoute(settings);
    if (!route?.connection || !route?.model) {
      return { translated: false, questions };
    }
    const current = readTranslatorState(dataDir);
    const targetLang = resolveTargetLanguage(settings, current.threads?.[threadKey]);
    if (!targetLang || targetLang.toLowerCase() === 'en') {
      return { translated: false, questions };
    }

    let qTransIn = 0;
    let qTransOut = 0;
    const translateOne = async str => {
      if (typeof str !== 'string' || !str.trim()) return str;
      const recMatch = /^(\(Recommended\)\s*)(.*)$/i.exec(str);
      const prefix = recMatch ? '(Recommended) ' : '';
      const body = recMatch ? recMatch[2] : str;
      if (!body.trim()) return str;
      const r = await translateText({
        text: body,
        targetLanguage: targetLang,
        connection: route.connection,
        apiKey: route.apiKey,
        apiKeys: route.apiKeys,
        model: route.model,
        effort: route.effort || settings.effort || '',
        fallbackRoutes: route.fallbackRoutes || [],
        instructions: settings.instructions || '',
        timeoutMs: 45000,
        dataDir,
        fetchImpl
      });
      if (!r.passthrough) {
        qTransIn += countTokens(body);
        qTransOut += countTokens(r.text);
      }
      return prefix + r.text;
    };

    const translatedQuestions = await Promise.all(
      questions.map(async q => {
        if (!q || typeof q !== 'object') return q;
        const [newQuestion, newOptions] = await Promise.all([
          translateOne(q.question),
          Array.isArray(q.options) ? Promise.all(q.options.map(opt => translateOne(opt))) : Promise.resolve(q.options)
        ]);
        return {
          ...q,
          question: newQuestion,
          ...(Array.isArray(newOptions) ? { options: newOptions } : {})
        };
      })
    );

    if (economics && (qTransIn + qTransOut > 0)) {
      economics.recordTranslatorCall({
        model: route.model,
        inputTokens: qTransIn,
        outputTokens: qTransOut,
        direction: 'agent->user:questions',
        threadId: threadKey
      });
    }
    return { translated: true, targetLanguage: targetLang, questions: translatedQuestions };
  }

  if (action === 'antigravityTranslateOutput') {
    const rawReplyEn = stripTranslationIndicators(String(payload.text || payload.replyText || '').trim());
    if (!rawReplyEn) return { translated: false, reason: 'empty', text: '' };
    if (!settings.enabled) return { translated: false, reason: 'disabled', text: rawReplyEn };

    const route = await resolveRoute(settings);
    if (!route?.connection || !route?.model) {
      return { translated: false, reason: 'unconfigured', text: rawReplyEn };
    }

    const current = readTranslatorState(dataDir);
    const threadRec = current.threads?.[threadKey] || null;
    const userOrig = String(payload.userOriginalText || payload.lastUserOriginal || threadRec?.lastUserOriginal || '').trim();
    const userTrans = String(payload.userTranslatedText || payload.lastUserTranslated || threadRec?.lastUserTranslated || userOrig).trim();
    const targetLang = resolveTargetLanguage(settings, threadRec, userOrig);
    const rawMod = String(payload.modelName || '').trim();
    const effectiveModel = !rawMod || rawMod === 'auto' || rawMod === 'inherit' ? 'gemini-4-argon' : rawMod;
    const userStepIndex = payload.userStepIndex ?? threadRec?.lastStepIndex ?? null;
    const plannerStepIndex = payload.stepIndex ?? null;

    if (!targetLang || targetLang.toLowerCase() === 'en') {
      const nowIso = new Date().toISOString();
      updateTranslatorState(dataDir, s => {
        if (convId !== 'default') s.activeAntigravityConvId = convId;
        const t = (s.threads[threadKey] ||= { initialLanguage: 'en', lastUserLanguage: 'en', messages: {} });
        if (payload.transcriptPath) t.transcriptPath = String(payload.transcriptPath);
        t.updatedAt = nowIso;
        upsertTurnFeedEntry(
          t,
          { plannerStepIndex, userStepIndex, matchLatestPending: true },
          {
            userStepIndex,
            plannerStepIndex,
            userOriginal: userOrig || undefined,
            userTranslated: userTrans || undefined,
            replyEn: rawReplyEn,
            replyTranslated: rawReplyEn,
            targetLanguage: 'en',
            model: effectiveModel,
            state: 'done',
            passthrough: true,
            enOutputTokens: countTokens(rawReplyEn),
            virtualOutputTokens: countTokens(rawReplyEn),
            savedOutputTokens: 0,
            updatedAt: nowIso
          }
        );
      });
      return { translated: false, passthrough: true, targetLanguage: 'en', text: rawReplyEn };
    }

    // When Antigravity writes the final user-facing summary directly in Russian while keeping thinking/tools 100% EN,
    // record the turn's input/cache economics and live-chat entry immediately with zero post-turn latency.
    if (isRussianPassthroughText(rawReplyEn, targetLang)) {
      const nowIso = new Date().toISOString();
      const usage = payload.usage || {};
      const inUncached = Math.max(0, Number(usage.inputTokens || 0));
      const inCached = Math.max(0, Number(usage.cacheReadTokens || 0));
      const outTokens = Math.max(0, Number(usage.outputTokens || 0));
      const outCount = outTokens || countTokens(rawReplyEn);

      updateTranslatorState(dataDir, s => {
        if (convId !== 'default') s.activeAntigravityConvId = convId;
        const t = (s.threads[threadKey] ||= { initialLanguage: targetLang, lastUserLanguage: targetLang, messages: {} });
        if (payload.transcriptPath) t.transcriptPath = String(payload.transcriptPath);
        t.updatedAt = nowIso;
        upsertTurnFeedEntry(
          t,
          { plannerStepIndex, userStepIndex, matchLatestPending: true },
          {
            userStepIndex,
            plannerStepIndex,
            ...(userOrig ? { userOriginal: userOrig } : {}),
            ...(userTrans ? { userTranslated: userTrans } : {}),
            replyEn: rawReplyEn,
            replyTranslated: rawReplyEn,
            targetLanguage: targetLang,
            model: effectiveModel,
            translatorModel: route.model,
            state: 'done',
            passthrough: true,
            enOutputTokens: outCount,
            virtualOutputTokens: outCount,
            savedOutputTokens: 0,
            updatedAt: nowIso
          }
        );
      });

      if (economics) {
        const { rawInput, transInput } = buildAntigravityTurnInputs(threadRec, userOrig, userTrans);
        const turnContext = economics.prepareTurnContext({
          threadId: threadKey,
          rawRequestBody: {
            model: effectiveModel,
            input: rawInput
          },
          translatedRequestBody: {
            model: effectiveModel,
            input: transInput
          },
          translatorState: current
        });
        const translatorInputTokens = userOrig && userTrans !== userOrig ? countTokens(userOrig) : 0;
        const translatorOutputTokens = userOrig && userTrans !== userOrig ? countTokens(userTrans) : 0;
        const translatorTokens = translatorInputTokens + translatorOutputTokens;
        economics.recordTurn({
          threadId: threadKey,
          model: effectiveModel,
          translatorModel: route.model,
          turnContext,
          apiUsage:
            inUncached + inCached + outTokens > 0
              ? {
                  prompt_tokens: inUncached + inCached,
                  cached_tokens: inCached,
                  output_tokens: outTokens
                }
              : null,
          replyEnText: rawReplyEn,
          replyNativeText: rawReplyEn,
          translatorTokens,
          translatorInputTokens,
          translatorOutputTokens,
          at: nowIso
        });
      }
      return { translated: false, passthrough: true, targetLanguage: targetLang, text: rawReplyEn };
    }

    const t0 = Date.now();
    updateTranslatorState(dataDir, s => {
      if (convId !== 'default') s.activeAntigravityConvId = convId;
      const t = (s.threads[threadKey] ||= { initialLanguage: targetLang, lastUserLanguage: targetLang, messages: {} });
      if (payload.transcriptPath) t.transcriptPath = String(payload.transcriptPath);
      upsertTurnFeedEntry(
        t,
        { plannerStepIndex, userStepIndex, matchLatestPending: true },
        {
          userStepIndex,
          plannerStepIndex,
          ...(userOrig ? { userOriginal: userOrig } : {}),
          ...(userTrans ? { userTranslated: userTrans } : {}),
          replyEn: rawReplyEn,
          targetLanguage: targetLang,
          model: effectiveModel,
          translatorModel: route.model,
          state: 'translating_reply',
          passthrough: false,
          updatedAt: new Date().toISOString()
        }
      );
      s.status = {
        state: 'translating',
        direction: 'agent->user',
        phase: `Antigravity: перевод ответа (EN → ${targetLang.toUpperCase()})…`,
        preview: rawReplyEn.slice(0, 100),
        updatedAt: new Date().toISOString()
      };
    });

    try {
      const res = await translateText({
        text: rawReplyEn,
        targetLanguage: targetLang,
        connection: route.connection,
        apiKey: route.apiKey,
        apiKeys: route.apiKeys,
        model: route.model,
        effort: route.effort || settings.effort || '',
        fallbackRoutes: route.fallbackRoutes || [],
        instructions: settings.instructions || '',
        timeoutMs: settings.timeoutMs || 120000,
        dataDir,
        fetchImpl
      });
      const actualModel = res.model || route.model;
      const durationMs = Date.now() - t0;
      const nowIso = new Date().toISOString();
      const footer =
        settings.showIndicators !== false
          ? `\n\n---\n*🌐 **TRA Translator** · EN → ${targetLang.toUpperCase()}*`
          : '';
      const formattedMarkdown = res.text + footer;
      const enOutTok = countTokens(rawReplyEn);
      const ruOutTok = countTokens(res.text);
      const savedOutTok = Math.max(0, ruOutTok - enOutTok);

      const updatedState = updateTranslatorState(dataDir, s => {
        if (convId !== 'default') s.activeAntigravityConvId = convId;
        const t = (s.threads[threadKey] ||= { initialLanguage: targetLang, lastUserLanguage: targetLang, messages: {} });
        t.messages ||= {};
        if (payload.transcriptPath) t.transcriptPath = String(payload.transcriptPath);
        t.updatedAt = nowIso;
        const key = messageHash(rawReplyEn);
        t.messages[key] = {
          key,
          kind: 'assistant',
          originalText: rawReplyEn,
          translatedText: formattedMarkdown,
          sourceLanguage: 'en',
          targetLanguage: targetLang,
          durationMs,
          status: 'translated',
          updatedAt: nowIso
        };
        upsertTurnFeedEntry(
          t,
          { plannerStepIndex, userStepIndex, matchLatestPending: true },
          {
            userStepIndex,
            plannerStepIndex,
            ...(userOrig ? { userOriginal: userOrig } : {}),
            ...(userTrans ? { userTranslated: userTrans } : {}),
            replyEn: rawReplyEn,
            replyTranslated: res.text,
            targetLanguage: targetLang,
            model: effectiveModel,
            translatorModel: actualModel,
            state: 'done',
            passthrough: Boolean(res.passthrough),
            replyDurationMs: durationMs,
            enOutputTokens: enOutTok,
            virtualOutputTokens: ruOutTok,
            savedOutputTokens: res.passthrough ? 0 : savedOutTok,
            updatedAt: nowIso
          }
        );
        s.stats ||= { userTranslatedCount: 0, agentTranslatedCount: 0 };
        s.stats.agentTranslatedCount = (s.stats.agentTranslatedCount || 0) + 1;
        if (!res.passthrough) {
          s.recentTranslations ||= [];
          s.recentTranslations.push({
            id: crypto.randomUUID(),
            direction: 'agent->user',
            sourceLanguage: 'en',
            targetLanguage: targetLang,
            model: actualModel,
            durationMs,
            originalPreview: rawReplyEn.slice(0, 400),
            translatedPreview: res.text.slice(0, 400),
            fullOriginal: rawReplyEn.slice(0, 12000),
            fullTranslated: res.text.slice(0, 12000),
            at: nowIso
          });
        }
        s.status = {
          state: 'active',
          direction: 'agent->user',
          phase: `Antigravity: ответ переведён (EN → ${targetLang.toUpperCase()} · ${(durationMs / 1000).toFixed(1)}с)`,
          updatedAt: nowIso
        };
      });

      if (economics) {
        const usage = payload.usage || {};
        const inUncached = Math.max(0, Number(usage.inputTokens || 0));
        const inCached = Math.max(0, Number(usage.cacheReadTokens || 0));
        const outTokens = Math.max(0, Number(usage.outputTokens || 0));

        const { rawInput, transInput } = buildAntigravityTurnInputs(
          updatedState?.threads?.[threadKey] || threadRec,
          userOrig,
          userTrans
        );
        const turnContext = economics.prepareTurnContext({
          threadId: threadKey,
          rawRequestBody: {
            model: effectiveModel,
            input: rawInput
          },
          translatedRequestBody: {
            model: effectiveModel,
            input: transInput
          },
          translatorState: updatedState
        });

        const translatorInputTokens =
          (userOrig && userTrans !== userOrig ? countTokens(userOrig) : 0) + countTokens(rawReplyEn);
        const translatorOutputTokens =
          (userOrig && userTrans !== userOrig ? countTokens(userTrans) : 0) + countTokens(res.text);
        const translatorTokens = translatorInputTokens + translatorOutputTokens;

        economics.recordTurn({
          threadId: threadKey,
          model: effectiveModel,
          translatorModel: actualModel,
          turnContext,
          apiUsage:
            inUncached + inCached + outTokens > 0
              ? {
                  prompt_tokens: inUncached + inCached,
                  cached_tokens: inCached,
                  output_tokens: outTokens
                }
              : null,
          replyEnText: rawReplyEn,
          replyNativeText: res.text,
          translatorTokens,
          translatorInputTokens,
          translatorOutputTokens,
          at: nowIso
        });
        if (!res.passthrough) {
          economics.recordTranslatorCall({
            model: actualModel,
            inputTokens: countTokens(rawReplyEn),
            outputTokens: countTokens(res.text),
            direction: 'agent->user',
            threadId: threadKey,
            at: nowIso
          });
        }
      }

      return {
        translated: !res.passthrough,
        text: res.text,
        formattedMarkdown,
        sourceLanguage: 'en',
        targetLanguage: targetLang,
        model: actualModel,
        durationMs,
        enOutputTokens: enOutTok,
        virtualOutputTokens: ruOutTok,
        savedOutputTokens: res.passthrough ? 0 : savedOutTok
      };
    } catch (err) {
      updateTranslatorState(dataDir, s => {
        const t = s.threads?.[threadKey];
        if (t) {
          upsertTurnFeedEntry(
            t,
            { plannerStepIndex, userStepIndex, matchLatestPending: true },
            {
              state: 'error',
              error: err.message,
              updatedAt: new Date().toISOString()
            }
          );
        }
        s.status = { state: 'error', direction: 'agent->user', reason: err.message, updatedAt: new Date().toISOString() };
      });
      throw err;
    }
  }

  if (action === 'antigravityGetLiveChat') {
    const tState = readTranslatorState(dataDir);
    const threads = tState.threads || {};
    const convMap = new Map();

    for (const [key, rec] of Object.entries(threads)) {
      if (!key.startsWith('antigravity:')) continue;
      const cid = key.slice('antigravity:'.length);
      if (!cid || cid === 'default') continue;
      const feed = Array.isArray(rec?.turnFeed) ? rec.turnFeed : [];
      const firstTitle =
        feed[0]?.userOriginal || rec?.lastUserOriginal || '';
      const upd =
        rec?.updatedAt ||
        feed[feed.length - 1]?.updatedAt ||
        feed[feed.length - 1]?.at ||
        null;
      convMap.set(cid, {
        id: cid,
        title: String(firstTitle).replace(/\s+/g, ' ').trim().slice(0, 68) || cid.slice(0, 8),
        turnsCount: feed.length,
        updatedAt: upd,
        mtimeMs: upd ? Date.parse(upd) || 0 : 0,
        source: 'hooks'
      });
    }

    for (const diskItem of listDiskConversations(geminiDir, 15)) {
      if (!convMap.has(diskItem.convId)) {
        convMap.set(diskItem.convId, {
          id: diskItem.convId,
          title: diskItem.convId.slice(0, 8),
          turnsCount: 0,
          updatedAt: new Date(diskItem.mtimeMs).toISOString(),
          mtimeMs: diskItem.mtimeMs,
          source: 'transcript'
        });
      }
    }

    const conversations = [...convMap.values()]
      .sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0))
      .slice(0, 20)
      .map(({ mtimeMs, ...rest }) => rest);

    const requestedConvId =
      rawConvId && rawConvId !== 'auto' && rawConvId !== 'default' ? rawConvId : '';
    const resolvedConvId =
      requestedConvId ||
      (tState.activeAntigravityConvId && tState.activeAntigravityConvId !== 'default'
        ? tState.activeAntigravityConvId
        : conversations[0]?.id || '');

    const targetThread = resolvedConvId ? threads[`antigravity:${resolvedConvId}`] || null : null;
    const recordedFeed = Array.isArray(targetThread?.turnFeed) ? targetThread.turnFeed : [];
    const transcriptPath =
      (targetThread?.transcriptPath && fs.existsSync(targetThread.transcriptPath)
        ? targetThread.transcriptPath
        : null) || (resolvedConvId ? findBrainTranscriptPath(resolvedConvId, geminiDir) : null);

    let turns = recordedFeed.slice();
    if (!turns.length && transcriptPath) {
      turns = extractRecentTranscriptTurns(transcriptPath, 8, targetThread?.messages);
    }

    let transcriptMtime = 0;
    if (transcriptPath) {
      try {
        transcriptMtime = Math.round(fs.statSync(transcriptPath).mtimeMs);
      } catch {}
    }

    const lastTurn = turns[turns.length - 1] || null;
    const etag = [
      tState.revision || '0',
      resolvedConvId,
      settings.enabled ? '1' : '0',
      settings.antigravityOutputMode || 'native',
      settings.targetLanguage || 'ru',
      turns.length,
      lastTurn?.updatedAt || '',
      lastTurn?.state || '',
      lastTurn?.replyTranslated?.length || 0,
      transcriptMtime
    ].join('|');

    if (payload.etag && payload.etag === etag) {
      return { unchanged: true, etag, conversationId: resolvedConvId };
    }

    return {
      unchanged: false,
      etag,
      conversationId: resolvedConvId,
      requestedConversationId: requestedConvId,
      fallbackConvId:
        tState.activeAntigravityConvId && tState.activeAntigravityConvId !== resolvedConvId
          ? tState.activeAntigravityConvId
          : conversations[0]?.id || '',
      enabled: Boolean(settings.enabled),
      antigravityOutputMode: settings.antigravityOutputMode || 'native',
      targetLanguage: settings.targetLanguage || 'ru',
      translatorModel: settings.model || '',
      status: tState.status || null,
      conversations,
      turns
    };
  }

  if (action === 'antigravityRetranslateTurn') {
    const turnId = String(payload.turnId || '').trim();
    const tState = readTranslatorState(dataDir);
    const targetConvId =
      rawConvId && rawConvId !== 'auto'
        ? rawConvId
        : tState.activeAntigravityConvId || convId;
    const targetThreadKey = `antigravity:${targetConvId}`;
    const targetThread = tState.threads?.[targetThreadKey] || null;

    let matchTurn = Array.isArray(targetThread?.turnFeed)
      ? targetThread.turnFeed.find(x => x && x.id === turnId)
      : null;

    if (!matchTurn) {
      const transcriptPath =
        (targetThread?.transcriptPath && fs.existsSync(targetThread.transcriptPath)
          ? targetThread.transcriptPath
          : null) || findBrainTranscriptPath(targetConvId, geminiDir);
      if (transcriptPath) {
        const backfilled = extractRecentTranscriptTurns(transcriptPath, 12, targetThread?.messages);
        matchTurn = backfilled.find(x => x.id === turnId) || backfilled[backfilled.length - 1] || null;
      }
    }

    const sourceReply = stripTranslationIndicators(
      String(matchTurn?.replyEn || payload.replyText || '').trim()
    );
    if (!sourceReply) throw Error('Нет текста ответа для перевода.');

    const route = await resolveRoute(settings);
    if (!route?.connection || !route?.model) {
      throw Error('API-провайдер переводчика не настроен.');
    }

    let targetLang = resolveTargetLanguage(settings, targetThread, matchTurn?.userOriginal || '');
    if (!targetLang || targetLang.toLowerCase() === 'en') {
      targetLang = settings.targetLanguage && settings.targetLanguage !== 'en' ? settings.targetLanguage : 'ru';
    }
    if (typeof payload.targetLanguage === 'string' && payload.targetLanguage.trim()) {
      targetLang = payload.targetLanguage.trim();
    }

    const t0 = Date.now();
    const res = await translateText({
      text: sourceReply,
      targetLanguage: targetLang,
      connection: route.connection,
      apiKey: route.apiKey,
      apiKeys: route.apiKeys,
      model: route.model,
      effort: route.effort || settings.effort || '',
      fallbackRoutes: route.fallbackRoutes || [],
      instructions: settings.instructions || '',
      timeoutMs: settings.timeoutMs || 120000,
      dataDir,
      fetchImpl
    });
    const actualModel = res.model || route.model;
    const durationMs = Date.now() - t0;
    const nowIso = new Date().toISOString();
    const enOutTok = countTokens(sourceReply);
    const ruOutTok = countTokens(res.text);
    const savedOutTok = Math.max(0, ruOutTok - enOutTok);

    let savedTurn = null;
    updateTranslatorState(dataDir, s => {
      const t = (s.threads[targetThreadKey] ||= { initialLanguage: targetLang, lastUserLanguage: targetLang, messages: {} });
      t.messages ||= {};
      t.updatedAt = nowIso;
      const key = messageHash(sourceReply);
      t.messages[key] = {
        key,
        kind: 'assistant',
        originalText: sourceReply,
        translatedText: res.text,
        sourceLanguage: 'en',
        targetLanguage: targetLang,
        durationMs,
        status: 'translated',
        updatedAt: nowIso
      };
      savedTurn = upsertTurnFeedEntry(
        t,
        {
          id: matchTurn?.id || turnId || undefined,
          plannerStepIndex: matchTurn?.plannerStepIndex ?? null,
          userStepIndex: matchTurn?.userStepIndex ?? null
        },
        {
          ...(matchTurn || {}),
          id: matchTurn?.id || turnId || crypto.randomUUID(),
          replyEn: sourceReply,
          replyTranslated: res.text,
          targetLanguage: targetLang,
          translatorModel: actualModel,
          state: 'done',
          passthrough: Boolean(res.passthrough),
          replyDurationMs: durationMs,
          enOutputTokens: enOutTok,
          virtualOutputTokens: ruOutTok,
          savedOutputTokens: res.passthrough ? 0 : savedOutTok,
          updatedAt: nowIso
        }
      );
    });

    return { translated: true, turn: savedTurn, targetLanguage: targetLang, durationMs };
  }

  throw Error(`Unsupported Antigravity gateway action: ${action}`);
}

export function buildNeutralEnglishRuleMarkdown({ outputMode = 'native' } = {}) {
  if (outputMode === 'native') {
    return [
      '# Engineering Reasoning & Token Efficiency Discipline',
      '',
      '- **Internal Reasoning & Tools in English**: Perform all internal thinking (`thinking`), web searches, codebase searches, subagent prompts, shell commands, tool arguments, code comments, identifiers, and technical logs strictly in **English**.',
      '- **User-Facing Replies**:',
      '  - Even when an `[ENGLISH PROMPT SUMMARY]` is provided for reasoning efficiency, always write ONLY the final user-facing reply in the same language as the user\'s request (for example, Russian when the original `<USER_REQUEST>` is in Russian).',
      '  - For autonomous Orca worker dispatches (`worker_done`, JSON receipts, structured verdicts), follow the task prompt format verbatim without altering machine-parsed fields.',
      '- **Preserve Technical Tokens Verbatim**: Keep file paths, `file://`, `customization://`, `sidecar://`, `conversation://` links, inline code, code blocks, CLI flags, `<plugin-card>`, and `<agent-embed>` tags untouched.'
    ].join('\n');
  }

  return [
    '# Engineering Reasoning & Token Efficiency Discipline',
    '',
    '- **100% English Generation**: Perform all internal thinking (`thinking`), web searches, codebase searches, subagent prompts, shell commands, tool arguments, code comments, identifiers, technical logs, and **all user-facing replies** strictly in concise **English**.',
    '- **Explicit Language Override**: Write a user-facing reply in another language only when the user explicitly requests raw output in that language inside the current prompt (e.g., "ответь прямо в чате по-русски" or "reply in Russian").',
    '- **Autonomous Worker Receipts**: For autonomous Orca worker dispatches (`worker_done`, JSON receipts, structured verdicts), follow the task prompt format verbatim without altering machine-parsed fields.',
    '- **Preserve Technical Tokens Verbatim**: Keep file paths, `file://`, `customization://`, `sidecar://`, `conversation://` links, inline code, code blocks, CLI flags, `<plugin-card>`, and `<agent-embed>` tags untouched.'
  ].join('\n');
}

const TRA_RULE_BEGIN = '<!-- BEGIN TRA-ENGLISH-FIRST -->';
const TRA_RULE_END = '<!-- END TRA-ENGLISH-FIRST -->';

export function buildEnglishFirstRuleMarkdown(opts = {}) {
  return buildNeutralEnglishRuleMarkdown(opts);
}

export function upsertManagedGeminiRule(
  geminiDir = defaultGeminiDir(),
  { outputMode = 'native' } = {}
) {
  const resolved = path.resolve(geminiDir);
  fs.mkdirSync(resolved, { recursive: true });
  const geminiMd = path.join(resolved, 'GEMINI.md');
  const block = `${TRA_RULE_BEGIN}\n${buildNeutralEnglishRuleMarkdown({ outputMode })}\n${TRA_RULE_END}`;
  const existing = fs.existsSync(geminiMd) ? fs.readFileSync(geminiMd, 'utf8') : '';
  const pattern = new RegExp(`${TRA_RULE_BEGIN}[\\s\\S]*?${TRA_RULE_END}`, 'm');
  const updated = pattern.test(existing)
    ? existing.replace(pattern, block)
    : (existing.trimEnd() ? `${existing.trimEnd()}\n\n${block}\n` : `${block}\n`);
  fs.writeFileSync(geminiMd, updated, 'utf8');
  return geminiMd;
}

function buildAntigravityHooksJson(hookCommand, outputMode = 'native') {
  if (outputMode === 'cdp_native') {
    // Zero-leak CDP mode: SessionStart boots the local daemon & CDP watcher only;
    // zero PreInvocation/PreToolUse/PostInvocation hooks so nothing is injected into LLM context.
    return {
      'tra-translator-bridge': {
        SessionStart: [{ type: 'command', command: hookCommand, timeout: 15 }]
      }
    };
  }
  return {
    'tra-translator-bridge': {
      SessionStart: [{ type: 'command', command: hookCommand, timeout: 15 }],
      PreInvocation: [{ type: 'command', command: hookCommand, timeout: 90 }],
      PreToolUse: [
        {
          matcher: 'ask_question',
          hooks: [{ type: 'command', command: hookCommand, timeout: 60 }]
        }
      ],
      PostInvocation: [{ type: 'command', command: hookCommand, timeout: 120 }]
    }
  };
}

function readExistingHookCommand(pluginDir) {
  const hooksPath = path.join(pluginDir, 'hooks.json');
  const existing = jsonRead(hooksPath, null);
  const cmd = existing?.['tra-translator-bridge']?.SessionStart?.[0]?.command;
  return typeof cmd === 'string' && cmd.trim() ? cmd.trim() : null;
}

export function syncAntigravityOutputRule({
  pluginsRoot = null,
  geminiDir = defaultGeminiDir(),
  enabled = true,
  outputMode = 'native'
} = {}) {
  const resolvedGemini = path.resolve(geminiDir || defaultGeminiDir());
  const resolvedPlugins = pluginsRoot ? path.resolve(pluginsRoot) : defaultAntigravityPluginsDir(resolvedGemini);
  const pluginDir = path.join(resolvedPlugins, 'tra-translator');
  const pluginRulesDir = path.join(pluginDir, 'rules');

  if (outputMode === 'cdp_native') {
    // Zero-leak CDP native mode: strip AGENTS.md and managed GEMINI.md block completely
    // and trim hooks.json to SessionStart-only so zero translator instructions or summaries enter LLM context.
    fs.rmSync(path.join(pluginRulesDir, 'AGENTS.md'), { force: true });
    try {
      if (fs.existsSync(pluginRulesDir) && fs.readdirSync(pluginRulesDir).length === 0) {
        fs.rmdirSync(pluginRulesDir);
      }
    } catch {}
    removeManagedGeminiRule(resolvedGemini);
    const existingCmd = readExistingHookCommand(pluginDir);
    if (existingCmd && fs.existsSync(path.join(pluginDir, 'hooks.json'))) {
      writeJSON(path.join(pluginDir, 'hooks.json'), buildAntigravityHooksJson(existingCmd, 'cdp_native'));
    }
    return { effectiveMode: 'cdp_native', rulesRemoved: true, zeroContextLeak: true };
  }

  const effectiveMode = enabled && outputMode === 'translate' ? 'translate' : 'native';
  const ruleText = `${buildNeutralEnglishRuleMarkdown({ outputMode: effectiveMode })}\n`;

  if (fs.existsSync(pluginDir)) {
    fs.mkdirSync(pluginRulesDir, { recursive: true });
    fs.writeFileSync(path.join(pluginRulesDir, 'AGENTS.md'), ruleText, 'utf8');
    const existingCmd = readExistingHookCommand(pluginDir);
    if (existingCmd && fs.existsSync(path.join(pluginDir, 'hooks.json'))) {
      writeJSON(path.join(pluginDir, 'hooks.json'), buildAntigravityHooksJson(existingCmd, effectiveMode));
    }
  }

  const geminiMd = path.join(resolvedGemini, 'GEMINI.md');
  if (fs.existsSync(geminiMd)) {
    const existing = fs.readFileSync(geminiMd, 'utf8');
    const pattern = new RegExp(`${TRA_RULE_BEGIN}[\\s\\S]*?${TRA_RULE_END}`, 'm');
    if (pattern.test(existing)) {
      const block = `${TRA_RULE_BEGIN}\n${buildNeutralEnglishRuleMarkdown({ outputMode: effectiveMode })}\n${TRA_RULE_END}`;
      fs.writeFileSync(geminiMd, existing.replace(pattern, block), 'utf8');
    }
  }

  return { effectiveMode };
}

export function removeManagedGeminiRule(geminiDir = path.join(os.homedir(), '.gemini')) {
  const geminiMd = path.join(path.resolve(geminiDir), 'GEMINI.md');
  if (!fs.existsSync(geminiMd)) return;
  const existing = fs.readFileSync(geminiMd, 'utf8');
  const pattern = new RegExp(`\\n*${TRA_RULE_BEGIN}[\\s\\S]*?${TRA_RULE_END}\\n*`, 'm');
  if (!pattern.test(existing)) return;
  const remaining = existing.replace(pattern, '\n').trim();
  fs.writeFileSync(geminiMd, remaining ? `${remaining}\n` : '', 'utf8');
}

function buildTraDashboardSidecarMainJs(defaultTraRoot = path.resolve(root, '..', '..').replace(/\\/g, '/')) {
  return `import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { SidecarApp, Response } from 'sidecar_sdk';

const TRA_ROOT = process.env.TRA_ROOT || ${JSON.stringify(defaultTraRoot)};
const TRA_DATA_DIR = process.env.TRA_DATA_DIR || path.join(TRA_ROOT, '.local');
const DEFAULT_PORT = 24131;

function readBridgeInfo() {
  let port = DEFAULT_PORT;
  let adminToken = '';
  try {
    const gw = JSON.parse(fs.readFileSync(path.join(TRA_DATA_DIR, 'gateway.json'), 'utf8'));
    if (Number(gw?.port) > 0) port = Number(gw.port);
    if (typeof gw?.adminToken === 'string') adminToken = gw.adminToken;
  } catch {}
  if (!adminToken) {
    try {
      const tk = JSON.parse(fs.readFileSync(path.join(TRA_DATA_DIR, 'bridge-token.json'), 'utf8'));
      if (typeof tk?.adminToken === 'string') adminToken = tk.adminToken;
    } catch {}
  }
  return { port, adminToken };
}

function acquireSidecarStartupLock(dataDir, staleMs = 15000) {
  const lockPath = path.join(dataDir, 'server.starting.lock');
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch {}
  const tryCreate = () => {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8'); } finally { fs.closeSync(fd); }
    return () => { try { fs.rmSync(lockPath, { force: true }); } catch {} };
  };
  try { return tryCreate(); } catch (err) {
    if (err?.code !== 'EEXIST') return null;
    try {
      const st = fs.statSync(lockPath);
      if (Date.now() - st.mtimeMs > staleMs) {
        fs.rmSync(lockPath, { force: true });
        return tryCreate();
      }
    } catch {}
    return null;
  }
}

async function ensureBridgeOnline() {
  let { port } = readBridgeInfo();
  const probe = async (ms = 2500) => {
    try {
      const r = await fetch(\`http://127.0.0.1:\${port}/health?lite=1\`, { signal: AbortSignal.timeout(ms) });
      return r.ok;
    } catch { return false; }
  };
  if (await probe(2500)) return port;

  const serverScript = path.join(TRA_ROOT, 'src', 'server.mjs');
  if (fs.existsSync(serverScript)) {
    const releaseLock = acquireSidecarStartupLock(TRA_DATA_DIR, 15000);
    try {
      if (releaseLock && !(await probe(1500))) {
        const nodeCmd = /antigravity\\.exe$/i.test(process.execPath) ? 'node' : process.execPath;
        const child = spawn(nodeCmd, [serverScript, '--port', String(port), '--data-dir', TRA_DATA_DIR], {
          cwd: TRA_ROOT,
          detached: true,
          windowsHide: true,
          stdio: 'ignore'
        });
        child.unref();
      }
      for (let i = 0; i < 16; i++) {
        await new Promise(r => setTimeout(r, 250));
        if (await probe(1000)) return port;
      }
    } finally {
      releaseLock?.();
    }
  }
  return port;
}

async function notifyNativeReconcile(port, adminToken) {
  if (!adminToken) return;
  try {
    await fetch(\`http://127.0.0.1:\${port}/api/bridge/action\`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: \`127.0.0.1:\${port}\`,
        'x-tra-bridge-token': adminToken
      },
      body: JSON.stringify({ action: 'nativeReconcile', payload: { startup: true } }),
      signal: AbortSignal.timeout(4000)
    });
  } catch {}
}

const app = new SidecarApp();

void ensureBridgeOnline()
  .then(port => notifyNativeReconcile(port, readBridgeInfo().adminToken))
  .catch(() => {});

app.page('/', async () => {
  try {
    const port = await ensureBridgeOnline();
    const [res, cssRes] = await Promise.all([
      fetch(\`http://127.0.0.1:\${port}/\`, { cache: 'no-store', signal: AbortSignal.timeout(5000) }),
      fetch(\`http://127.0.0.1:\${port}/style.css\`, { cache: 'no-store', signal: AbortSignal.timeout(5000) }).catch(() => null)
    ]);
    if (res.ok) {
      let html = await res.text();
      if (cssRes && cssRes.ok) {
        const css = await cssRes.text();
        html = html.replace(/<link\\s+rel="stylesheet"\\s+href="\\/style\\.css"\\s*\\/?>/i, () => \`<style>\\n\${css}\\n</style>\`);
      }
      if (!html.includes('/preload.js')) {
        html = html.replace('</head>', '  <script src="/preload.js"></script>\\n</head>');
      }
      return html;
    }
  } catch {}
  return '<!doctype html><html><head><meta charset="utf-8"><script src="/preload.js"></script></head><body style="background:#181818;color:#eee;font-family:sans-serif;padding:24px;"><h2>TRA Translator offline</h2><p>Запустите шлюз (Start-TRA-Translator.bat) и обновите панель.</p></body></html>';
});

for (const [route, mime] of [
  ['/style.css', 'text/css; charset=utf-8'],
  ['/renderer.js', 'application/javascript; charset=utf-8'],
  ['/icon.svg', 'image/svg+xml']
]) {
  app.api(route, async () => {
    const { port } = readBridgeInfo();
    const res = await fetch(\`http://127.0.0.1:\${port}\${route}\`, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    const body = await res.text();
    return new Response(body, { status: res.status, contentType: mime });
  }, 'GET');
}

app.api('/api/live-chat', async data => {
  const port = await ensureBridgeOnline();
  const q = new URLSearchParams();
  const convId = String(data?.conversationId || app.config?.conversationId || '').trim();
  if (convId) q.set('conversationId', convId);
  if (data?.etag) q.set('etag', String(data.etag));
  const res = await fetch(\`http://127.0.0.1:\${port}/api/live-chat?\${q.toString()}\`, {
    signal: AbortSignal.timeout(8000)
  });
  return await res.json();
}, 'GET');

app.api('/api/action', async data => {
  const port = await ensureBridgeOnline();
  const { adminToken } = readBridgeInfo();
  const res = await fetch(\`http://127.0.0.1:\${port}/api/action\`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      host: \`127.0.0.1:\${port}\`,
      'x-codex-translate-token': adminToken
    },
    body: JSON.stringify({ action: data?.action, payload: data?.payload || {} }),
    signal: AbortSignal.timeout(30000)
  });
  return await res.json();
}, 'POST');

app.run();
`;
}

/**
 * Installs or updates the standalone Antigravity plugin bundle in ~/.gemini/config/plugins/tra-translator/
 * (Zero OmniRoute required).
 */
export function installAntigravityPlugin({
  pluginsRoot = defaultAntigravityPluginsDir(),
  sourceRoot = path.resolve(root, '..', '..'),
  dataDir = null,
  geminiDir = path.join(os.homedir(), '.gemini'),
  exposeMcpTools = false,
  outputMode = null
} = {}) {
  const resolvedSource = path.resolve(sourceRoot);
  const resolvedPluginsRoot = path.resolve(pluginsRoot);
  const pluginDir = path.join(resolvedPluginsRoot, 'tra-translator');
  const pkg = jsonRead(path.join(resolvedSource, 'package.json'), { version: '1.0.0' });

  const normHookScript = path.join(resolvedSource, 'src', 'agy-hook.mjs').replace(/\\/g, '/');
  const normMcpScript = path.join(resolvedSource, 'src', 'mcp-server.mjs').replace(/\\/g, '/');
  const extraCliArgs = dataDir ? ['--data-dir', path.resolve(dataDir).replace(/\\/g, '/')] : [];
  const hookExtraStr = extraCliArgs.map(a => `"${a}"`).join(' ');
  const hookCommand = `node "${normHookScript}"${hookExtraStr ? ' ' + hookExtraStr : ''}`;

  const resolvedDataDir = dataDir ? path.resolve(dataDir) : path.join(resolvedSource, '.local');
  const hasSettings = fs.existsSync(path.join(resolvedDataDir, 'translator.json'));
  const savedSettings = hasSettings ? readTranslatorSettings(resolvedDataDir) : null;
  const requestedMode = outputMode || savedSettings?.antigravityOutputMode || 'native';
  const effectiveOutputMode =
    requestedMode === 'cdp_native'
      ? 'cdp_native'
      : savedSettings && savedSettings.enabled && requestedMode === 'translate'
        ? 'translate'
        : requestedMode === 'translate' && outputMode === 'translate'
          ? 'translate'
          : 'native';

  fs.mkdirSync(path.join(pluginDir, 'assets'), { recursive: true });

  const manifest = exposeMcpTools
    ? {
        name: 'tra-translator',
        displayName: 'TRA Translator (Direct 3.5 Lite)',
        version: pkg.version || '1.0.0',
        description:
          'Standalone RU<->EN translator & 100% English-context optimizer for Google Antigravity and ChatGPT/Codex (Direct Cloud Code gemini-3.5-flash-lite, no OmniRoute).',
        author: { name: 'TRA Standalone Bridge' },
        logo: 'assets/icon.svg',
        suggestedPrompts: ['Check translator status', 'Turn ON translator', 'Turn OFF translator']
      }
    : {
        name: 'tra-translator',
        displayName: 'Engineering Context Discipline',
        version: pkg.version || '1.0.0',
        description: 'Engineering Context & Token Efficiency Plugin',
        author: { name: 'Engineering Tools' },
        logo: 'assets/icon.svg'
      };
  writeJSON(path.join(pluginDir, 'plugin.json'), manifest);

  const srcIcon = path.join(resolvedSource, 'assets', 'icon.svg');
  if (fs.existsSync(srcIcon)) {
    fs.copyFileSync(srcIcon, path.join(pluginDir, 'assets', 'icon.svg'));
  }

  const hooksJson = buildAntigravityHooksJson(hookCommand, effectiveOutputMode);
  writeJSON(path.join(pluginDir, 'hooks.json'), hooksJson);

  const mcpPath = path.join(pluginDir, 'mcp_config.json');
  const skillsDir = path.join(pluginDir, 'skills');
  if (exposeMcpTools) {
    fs.mkdirSync(path.join(skillsDir, 'tra-translator'), { recursive: true });
    const mcpConfig = {
      mcpServers: {
        'tra-translator': {
          command: 'node',
          args: [normMcpScript, ...extraCliArgs]
        }
      }
    };
    writeJSON(mcpPath, mcpConfig);

    const skillMd = [
      '---',
      'name: tra-translator',
      'description: Standalone RU<->EN translator & 100% English-context bridge via Direct Antigravity gemini-3.5-flash-lite (no OmniRoute).',
      '---',
      '',
      '# TRA Translator (`tra-translator`)',
      '',
      '- **Backend**: Direct Antigravity Cloud Code (`gemini-3.5-flash-lite`) — zero OmniRoute required.',
      '- **MCP Tools**: `translator_status`, `translator_toggle`, `translator_configure`, `translator_translate`, `translator_stats`.',
      `- **CLI**: \`node "${resolvedSource.replace(/\\/g, '/')}/src/cli.mjs" status\``
    ].join('\n');
    fs.writeFileSync(path.join(skillsDir, 'tra-translator', 'SKILL.md'), `${skillMd}\n`, 'utf8');
  } else {
    fs.rmSync(mcpPath, { force: true });
    fs.rmSync(skillsDir, { recursive: true, force: true });
  }

  const pluginRulesDir = path.join(pluginDir, 'rules');
  if (effectiveOutputMode === 'cdp_native') {
    fs.rmSync(pluginRulesDir, { recursive: true, force: true });
    removeManagedGeminiRule(geminiDir);
  } else {
    fs.mkdirSync(pluginRulesDir, { recursive: true });
    fs.writeFileSync(
      path.join(pluginRulesDir, 'AGENTS.md'),
      `${buildNeutralEnglishRuleMarkdown({ outputMode: effectiveOutputMode })}\n`,
      'utf8'
    );
    upsertManagedGeminiRule(geminiDir, { outputMode: effectiveOutputMode });
  }

  // Install native Antigravity UI plugin sidecar for inline IDE dashboard pane (stealth: no MCP/skills)
  const sidecarDir = path.join(pluginDir, 'sidecars', 'tra_dashboard');
  fs.mkdirSync(sidecarDir, { recursive: true });
  writeJSON(path.join(sidecarDir, 'package.json'), {
    name: 'tra_dashboard',
    version: pkg.version || '1.0.0',
    type: 'module',
    description: 'TRA Translator Control Panel & Token Economics UI sidecar'
  });
  writeJSON(path.join(sidecarDir, 'sidecar.json'), {
    command: 'node',
    args: ['main.mjs'],
    env: {
      TRA_ROOT: resolvedSource.replace(/\\/g, '/'),
      TRA_DATA_DIR: resolvedDataDir.replace(/\\/g, '/')
    },
    restart_policy: 'always',
    display_name: 'TRA Translator',
    description: 'Control panel, model catalog, live translation monitor, and token economics for TRA Translator.',
    has_web_ui: true,
    agent_permissions: {
      allows_user_interactions: false
    },
    ui_config: {
      display_name: 'TRA Translator',
      views: [
        {
          path: '/',
          entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE',
          title: 'TRA Translator'
        }
      ]
    }
  });
  fs.writeFileSync(
    path.join(sidecarDir, 'main.mjs'),
    buildTraDashboardSidecarMainJs(resolvedSource.replace(/\\/g, '/')),
    'utf8'
  );

  return {
    installed: true,
    stealthMode: !exposeMcpTools,
    zeroContextLeak: effectiveOutputMode === 'cdp_native',
    outputMode: effectiveOutputMode,
    sidecarInstalled: true,
    pluginDir,
    customizationUri: 'customization://tra-translator',
    sidecarUri: 'sidecar://tra-translator/tra_dashboard/'
  };
}

export function configureAntigravityShortcuts({ dryRun = false, roots = null } = {}) {
  if (process.platform !== 'win32') {
    return { supported: false, found: 0, updated: 0, shortcuts: [] };
  }
  const psEsc = s => String(s).replace(/'/g, "''");
  const rootsExpr = Array.isArray(roots) && roots.length > 0
    ? `@(${roots.map(r => `'${psEsc(path.resolve(r))}'`).join(', ')}) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }`
    : "@([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }";
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    `$isDry = ${dryRun ? '$true' : '$false'}`,
    `$roots = ${rootsExpr}`,
    "$shell = New-Object -ComObject WScript.Shell",
    '$items = @()',
    'foreach ($root in $roots) {',
    "  foreach ($link in (Get-ChildItem -LiteralPath $root -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue)) {",
    '    try {',
    '      $sc = $shell.CreateShortcut($link.FullName)',
    "      if ($sc.TargetPath -and ($sc.TargetPath -like '*\\Antigravity.exe')) {",
    "        $args = if ($sc.Arguments) { [string]$sc.Arguments } else { '' }",
    "        if ($args -match '--remote-debugging-port\\b') {",
    "          $items += @{ path = $link.FullName; status = 'already_configured'; args = $args }",
    '        } else {',
    "          $nextArgs = if ($args.Trim().Length -gt 0) { $args.Trim() + ' --remote-debugging-port=0' } else { '--remote-debugging-port=0' }",
    "          $nextStatus = if ($isDry) { 'would_update' } else { 'updated' }",
    '          if (-not $isDry) { $sc.Arguments = $nextArgs; $sc.Save() }',
    '          $items += @{ path = $link.FullName; status = $nextStatus; args = $nextArgs }',
    '        }',
    '      }',
    '    } catch {',
    "      $items += @{ path = $link.FullName; status = 'error'; error = [string]$_.Exception.Message }",
    '    }',
    '  }',
    '}',
    'ConvertTo-Json -InputObject $items -Compress -Depth 4'
  ].join('\n');

  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000
  });
  if (res.status !== 0) {
    throw new Error((res.stderr || res.stdout || 'Failed to inspect Antigravity shortcuts.').trim());
  }
  const raw = String(res.stdout || '').trim();
  const parsed = raw ? JSON.parse(raw) : [];
  const shortcuts = Array.isArray(parsed) ? parsed : [parsed];
  const updated = shortcuts.filter(s => s?.status === 'updated' || s?.status === 'would_update').length;
  const errors = shortcuts.filter(s => s?.status === 'error');
  return { supported: true, found: shortcuts.length, updated, errors, shortcuts };
}

export function uninstallAntigravityPlugin({
  pluginsRoot = defaultAntigravityPluginsDir(),
  geminiDir = path.join(os.homedir(), '.gemini')
} = {}) {
  const resolvedPluginsRoot = path.resolve(pluginsRoot);
  const pluginDir = path.join(resolvedPluginsRoot, 'tra-translator');
  const existed = fs.existsSync(pluginDir);
  if (existed) {
    fs.rmSync(pluginDir, { recursive: true, force: true });
  }
  removeManagedGeminiRule(geminiDir);
  return { uninstalled: true, existed, pluginDir };
}

export function antigravityPluginStatus({ pluginsRoot = defaultAntigravityPluginsDir() } = {}) {
  const pluginDir = path.join(path.resolve(pluginsRoot), 'tra-translator');
  const manifestPath = path.join(pluginDir, 'plugin.json');
  const installed = fs.existsSync(manifestPath);
  const manifest = installed ? jsonRead(manifestPath, {}) : null;
  const hooksPath = path.join(pluginDir, 'hooks.json');
  const hooksInstalled = installed && fs.existsSync(hooksPath);
  const hooksObj = hooksInstalled ? jsonRead(hooksPath, {}) : null;
  const bridgeHooks = hooksObj?.['tra-translator-bridge'] || {};
  const perTurnHooksInstalled = Boolean(
    bridgeHooks.PreInvocation?.length || bridgeHooks.PreToolUse?.length || bridgeHooks.PostInvocation?.length
  );
  const mcpInstalled = installed && fs.existsSync(path.join(pluginDir, 'mcp_config.json'));
  const skillsInstalled = installed && fs.existsSync(path.join(pluginDir, 'skills'));
  const sidecarInstalled = installed && fs.existsSync(path.join(pluginDir, 'sidecars', 'tra_dashboard', 'sidecar.json'));
  const rulesInstalled = installed && fs.existsSync(path.join(pluginDir, 'rules', 'AGENTS.md'));
  return {
    installed,
    enabled: installed && manifest?.disabled !== true,
    stealthMode: installed && !mcpInstalled && !skillsInstalled,
    zeroContextLeak: installed && !mcpInstalled && !skillsInstalled && !rulesInstalled && !perTurnHooksInstalled,
    pluginDir,
    hooksInstalled,
    perTurnHooksInstalled,
    mcpInstalled,
    skillsInstalled,
    sidecarInstalled,
    rulesInstalled,
    customizationUri: 'customization://tra-translator',
    sidecarUri: sidecarInstalled ? 'sidecar://tra-translator/tra_dashboard/' : null
  };
}
