import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { jsonRead, parseModels, isFreeModelMeta } from './lib.mjs';
import { rateFor } from './pricing.mjs';
import { readAntigravityAuth } from './antigravity-direct.mjs';

export const PROVIDER_PRESETS = [
  // Cloud API Providers
  {
    id: 'google_ai_studio',
    category: 'api',
    name: 'Google AI Studio (Gemini API)',
    kind: 'google_ai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    requiresKey: true,
    recommended: true,
    descRu: 'Прямой быстрый API Gemini (/v1beta). Оптимально для gemini-3.1-flash-lite ($0.25/$1.50 за 1M).',
    descEn: 'Direct fast Gemini API (/v1beta). Ideal for gemini-3.1-flash-lite ($0.25/$1.50 per 1M).',
    keyPlaceholder: 'AIza...'
  },
  {
    id: 'openai',
    category: 'api',
    name: 'OpenAI API',
    kind: 'responses',
    baseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
    descRu: 'Официальный OpenAI Responses API (GPT-6 Luna, GPT-5.4 Mini, GPT-4.1 Mini/Nano).',
    descEn: 'Official OpenAI Responses API (GPT-6 Luna, GPT-5.4 Mini, GPT-4.1 Mini/Nano).',
    keyPlaceholder: 'sk-...'
  },
  {
    id: 'anthropic',
    category: 'api',
    name: 'Anthropic API (Claude)',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    requiresKey: true,
    descRu: 'Прямой Messages API для Claude Haiku 5.5 / 4.5 и Sonnet.',
    descEn: 'Direct Anthropic Messages API for Claude Haiku 5.5 / 4.5 and Sonnet.',
    keyPlaceholder: 'sk-ant-...'
  },
  {
    id: 'openrouter',
    category: 'api',
    name: 'OpenRouter (300+ моделей)',
    kind: 'chat_completions',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresKey: true,
    descRu: 'Единый шлюз к Gemini Flash-Lite, DeepSeek, Claude, Qwen и GPT.',
    descEn: 'Unified gateway to Gemini Flash-Lite, DeepSeek, Claude, Qwen & GPT models.',
    keyPlaceholder: 'sk-or-...'
  },
  {
    id: 'deepseek',
    category: 'api',
    name: 'DeepSeek API',
    kind: 'chat_completions',
    baseUrl: 'https://api.deepseek.com/v1',
    requiresKey: true,
    descRu: 'Очень дешёвые быстрые модели DeepSeek Chat / V4 Flash.',
    descEn: 'Ultra-low-cost DeepSeek Chat / V4 Flash models.',
    keyPlaceholder: 'sk-...'
  },
  {
    id: 'xai',
    category: 'api',
    name: 'xAI (Grok API)',
    kind: 'chat_completions',
    baseUrl: 'https://api.x.ai/v1',
    requiresKey: true,
    descRu: 'Официальный OpenAI-совместимый API xAI для моделей Grok.',
    descEn: 'Official OpenAI-compatible xAI API for Grok models.',
    keyPlaceholder: 'xai-...'
  },
  {
    id: 'groq',
    category: 'api',
    name: 'Groq Cloud API',
    kind: 'chat_completions',
    baseUrl: 'https://api.groq.com/openai/v1',
    requiresKey: true,
    descRu: 'Сверхбыстрый инференс открытых моделей с авто-ротацией (Qwen 3.8 27B, GPT-OSS 120B/20B; на Free Tier 100 RPD / 8k TPM — отлично работает в связке с Google AI).',
    descEn: 'Ultra-fast open-model inference with auto-rotation (Qwen 3.8 27B, GPT-OSS 120B/20B; Free Tier has 100 RPD / 8k TPM — pairs best with Google AI failover).',
    keyPlaceholder: 'gsk_...',
    curatedModels: [
      { id: 'qwen/qwen3.8-27b', name: 'Qwen 3.8 27B (Groq)', context: 131072, owned_by: 'groq' },
      { id: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B (Groq)', context: 131072, owned_by: 'groq' },
      { id: 'openai/gpt-oss-20b', name: 'GPT-OSS 20B (Groq)', context: 131072, owned_by: 'groq' }
    ]
  },
  {
    id: 'numes',
    category: 'api',
    name: 'Numes AI',
    kind: 'chat_completions',
    baseUrl: 'https://api.numes.ai/api/v1',
    requiresKey: true,
    descRu: 'OpenAI-совместимый шлюз Numes AI (включая бесплатный DeepSeek).',
    descEn: 'OpenAI-compatible Numes AI gateway (including free DeepSeek).',
    keyPlaceholder: 'sk-...'
  },
  {
    id: 'custom_openai',
    category: 'api',
    name: 'Свой OpenAI-совместимый API',
    kind: 'chat_completions',
    baseUrl: '',
    requiresKey: false,
    descRu: 'Любой кастомный сервер (/v1/chat/completions или /v1/responses).',
    descEn: 'Any custom OpenAI-compatible endpoint (/v1/chat/completions or /v1/responses).',
    keyPlaceholder: 'API key (опционально)'
  },

  // Native PC CLIs & Local Runtimes
  {
    id: 'cli_gemini',
    category: 'local',
    name: 'Gemini CLI (Нативный на ПК)',
    kind: 'native_cli',
    baseUrl: 'cli://gemini',
    cliName: 'gemini',
    requiresKey: false,
    descRu: 'Запуск через установленный Gemini CLI без API-ключа (подписка/квота CLI).',
    descEn: 'Run via locally installed Gemini CLI with no API key required.',
    curatedModels: [
      { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite (CLI)', context: 1048576, owned_by: 'google-cli' },
      { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash Lite (CLI)', context: 1048576, owned_by: 'google-cli' },
      { id: 'gemini-3-flash', name: 'Gemini 3 Flash (CLI)', context: 1048576, owned_by: 'google-cli' },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash (CLI)', context: 1048576, owned_by: 'google-cli' }
    ]
  },
  {
    id: 'cli_claude',
    category: 'local',
    name: 'Claude Code CLI (Нативный на ПК)',
    kind: 'native_cli',
    baseUrl: 'cli://claude',
    cliName: 'claude',
    requiresKey: false,
    descRu: 'Запуск через установленный `claude -p` на ПК без передачи ключа.',
    descEn: 'Run via locally installed `claude -p` CLI without a separate API key.',
    curatedModels: [
      { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5 (CLI)', context: 200000, owned_by: 'anthropic-cli' },
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5 (CLI)', context: 200000, owned_by: 'anthropic-cli' },
      { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5 (CLI)', context: 200000, owned_by: 'anthropic-cli' },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5 (CLI)', context: 200000, owned_by: 'anthropic-cli' }
    ]
  },
  {
    id: 'cli_codex',
    category: 'local',
    name: 'Codex CLI (Нативный на ПК)',
    kind: 'native_cli',
    baseUrl: 'cli://codex',
    cliName: 'codex',
    requiresKey: false,
    descRu: 'Запуск через локальный `codex exec` с авторизацией Codex.',
    descEn: 'Run via local `codex exec` using your signed-in Codex session.',
    curatedModels: [
      { id: 'gpt-6-luna', name: 'GPT-6 Luna (Codex CLI)', context: 400000, owned_by: 'openai-cli' },
      { id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini (Codex CLI)', context: 400000, owned_by: 'openai-cli' },
      { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol (Codex CLI)', context: 400000, owned_by: 'openai-cli' }
    ]
  },
  {
    id: 'codex_backend',
    category: 'local',
    name: 'Codex Backend (GPT-6 Luna · Zero Key)',
    kind: 'codex_backend',
    baseUrl: 'https://chatgpt.com/backend-api/codex/responses',
    requiresKey: false,
    descRu: 'Прямой вызов Codex Backend (`gpt-6-luna`) через `~/.codex/auth.json` без API-ключа (также финальная Tier-3 страховка каскада).',
    descEn: 'Direct Codex Backend (`gpt-6-luna`) via `~/.codex/auth.json` with zero API key (also serves as Tier-3 cascade safety net).',
    curatedModels: [
      { id: 'gpt-6-luna', name: 'GPT-6 Luna (Codex Backend)', context: 400000, owned_by: 'openai-codex' },
      { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna (Codex Backend)', context: 400000, owned_by: 'openai-codex' }
    ]
  },
  {
    id: 'antigravity_direct',
    category: 'local',
    name: 'Antigravity Direct (Cloud Code OAuth)',
    kind: 'antigravity_direct',
    baseUrl: 'cloudcode://antigravity-direct',
    requiresKey: false,
    descRu: 'Встроенный Google Cloud Code OAuth (без внешнего API-ключа).',
    descEn: 'Built-in Google Cloud Code OAuth transport (zero API key needed).'
  },
  {
    id: 'lm_studio',
    category: 'local',
    name: 'LM Studio (Локальный :1234)',
    kind: 'chat_completions',
    baseUrl: 'http://127.0.0.1:1234/v1',
    probeUrl: 'http://127.0.0.1:1234/v1/models',
    cliName: 'lms',
    requiresKey: false,
    descRu: 'Бесплатный локальный сервер моделей OpenAI-совместимый (127.0.0.1:1234).',
    descEn: 'Free local OpenAI-compatible model server (127.0.0.1:1234).'
  },
  {
    id: 'ollama',
    category: 'local',
    name: 'Ollama (Локальный :11434)',
    kind: 'chat_completions',
    baseUrl: 'http://127.0.0.1:11434/v1',
    probeUrl: 'http://127.0.0.1:11434/v1/models',
    cliName: 'ollama',
    requiresKey: false,
    descRu: 'Локальные модели через Ollama OpenAI API (127.0.0.1:11434).',
    descEn: 'Local open-weight models via Ollama OpenAI API (127.0.0.1:11434).'
  },
  {
    id: 'omniroute',
    category: 'local',
    name: 'OmniRoute Gateway (Локальный :20128)',
    kind: 'omniroute',
    baseUrl: 'http://127.0.0.1:20128/v1',
    probeUrl: 'http://127.0.0.1:20128/v1/models',
    requiresKey: false,
    descRu: 'Локальный роутер OmniRoute (/v1/responses) на порту 20128.',
    descEn: 'Local OmniRoute gateway (/v1/responses) on port 20128.'
  }
];

export function getProviderPreset(presetId) {
  return PROVIDER_PRESETS.find(p => p.id === presetId) || null;
}

export function resolveCliBinary(cliName, execFileSyncImpl = execFileSync) {
  const clean = String(cliName || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,32}$/.test(clean)) return null;
  const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const out = execFileSyncImpl(cmd, [clean], {
      encoding: 'utf8',
      timeout: 1500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const candidates = String(out || '')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);
    if (!candidates.length) return null;
    if (process.platform === 'win32') {
      return (
        candidates.find(p => /\.exe$/i.test(p) && fs.existsSync(p)) ||
        candidates.find(p => /\.(cmd|bat)$/i.test(p) && fs.existsSync(p)) ||
        candidates.find(p => fs.existsSync(p)) ||
        candidates[0]
      );
    }
    return candidates[0];
  } catch {
    return null;
  }
}

export function buildNativeCliModelList(cliBaseUrl = '') {
  const cliName = String(cliBaseUrl || '').replace(/^cli:\/\//i, '').trim().toLowerCase();
  const preset = PROVIDER_PRESETS.find(p => p.kind === 'native_cli' && p.cliName === cliName) ||
    PROVIDER_PRESETS.find(p => p.id === 'cli_gemini');
  return parseModels({ data: preset?.curatedModels || [] });
}

async function probeLocalEndpoint(probeUrl, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(probeUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(700),
      redirect: 'error'
    });
    if (!res.ok) return { reachable: false, count: 0 };
    const body = await res.json().catch(() => null);
    const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
    return { reachable: true, count: list.length };
  } catch {
    return { reachable: false, count: 0 };
  }
}

export async function detectLocalProviders({
  dataDir = '',
  codexHome = path.join(os.homedir(), '.codex'),
  fetchImpl = fetch,
  execFileSyncImpl = execFileSync
} = {}) {
  const auth = dataDir ? readAntigravityAuth(dataDir) : null;
  const agyAuthed = Boolean(auth?.refreshToken || auth?.accessToken);
  const codexAuth = jsonRead(path.join(codexHome, 'auth.json'), null);
  const codexAuthed = Boolean(codexAuth?.tokens?.access_token || codexAuth?.OPENAI_API_KEY);

  const probeResults = await Promise.all(
    PROVIDER_PRESETS.map(async preset => {
      if (preset.category === 'api') {
        return {
          ...preset,
          available: true,
          statusText: preset.recommended ? 'Рекомендуется' : 'Облачный API',
          statusEn: preset.recommended ? 'Recommended' : 'Cloud API',
          detectedPath: null,
          detectedModelCount: null
        };
      }

      if (preset.kind === 'native_cli') {
        const binPath = resolveCliBinary(preset.cliName, execFileSyncImpl);
        return {
          ...preset,
          available: Boolean(binPath),
          statusText: binPath ? 'CLI найден на ПК' : 'Не найден в PATH',
          statusEn: binPath ? 'CLI installed' : 'Not found in PATH',
          detectedPath: binPath,
          detectedModelCount: preset.curatedModels?.length || 0
        };
      }

      if (preset.kind === 'codex_backend') {
        return {
          ...preset,
          available: codexAuthed,
          statusText: codexAuthed ? 'Авторизация Codex найдена' : 'Нет ~/.codex/auth.json',
          statusEn: codexAuthed ? 'Codex auth detected' : 'No ~/.codex/auth.json',
          detectedPath: codexAuthed ? path.join(codexHome, 'auth.json') : null,
          detectedModelCount: preset.curatedModels?.length || 2
        };
      }

      if (preset.kind === 'antigravity_direct') {
        return {
          ...preset,
          available: agyAuthed,
          statusText: agyAuthed ? `OAuth (${auth?.email || 'активен'})` : 'Нужен OAuth вход',
          statusEn: agyAuthed ? `OAuth (${auth?.email || 'active'})` : 'OAuth required',
          detectedPath: null,
          detectedModelCount: null
        };
      }

      const binPath = preset.cliName ? resolveCliBinary(preset.cliName, execFileSyncImpl) : null;
      const probe = preset.probeUrl ? await probeLocalEndpoint(preset.probeUrl, fetchImpl) : { reachable: false, count: 0 };
      const available = probe.reachable;
      return {
        ...preset,
        available,
        statusText: probe.reachable
          ? `Порт открыт (${probe.count} мод.)`
          : binPath
            ? 'CLI есть, сервер выкл.'
            : 'Сервер не запущен',
        statusEn: probe.reachable
          ? `Running (${probe.count} models)`
          : binPath
            ? 'CLI installed, server stopped'
            : 'Not running',
        detectedPath: binPath,
        detectedModelCount: probe.reachable ? probe.count : 0
      };
    })
  );

  return probeResults;
}

const FALLBACK_PRICING_HINTS = [
  [/gemini-3\.1-flash-lite/i, 0.25, 1.5],
  [/gemini-2\.5-flash-lite/i, 0.1, 0.4],
  [/gemini-2\.0-flash-lite/i, 0.075, 0.3],
  [/gemini-2\.5-flash(?!-lite)/i, 0.3, 2.5],
  [/gemini-2\.5-pro/i, 1.25, 10],
  [/gpt-4\.1-nano/i, 0.1, 0.4],
  [/gpt-4\.1-mini|gpt-4o-mini|gpt-5-mini|gpt-5-nano/i, 0.25, 1.2],
  [/gpt-4\.1(?!-)|gpt-4o(?!-)|gpt-5(?!-mini|-nano)/i, 2.5, 10],
  [/claude-3\.5-haiku|claude-haiku-3/i, 0.8, 4],
  [/deepseek-chat|deepseek-v3|deepseek-v4-flash/i, 0.2, 0.7],
  [/deepseek-reasoner|deepseek-r1/i, 0.55, 2.19],
  [/grok-3-mini|grok-4-fast/i, 0.3, 0.5],
  [/llama-3\.[13]-8b|llama-4-scout|gemma-3|qwen-?2\.5-7b|qwen-?3-8b/i, 0.08, 0.25]
];

export function resolveModelCostProfile(modelId, { kind = '', baseUrl = '', modelMeta = null } = {}) {
  const id = String(modelId || '').trim();
  const isLocalHost = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i.test(String(baseUrl || ''));
  const isZeroMarginal =
    kind === 'native_cli' ||
    kind === 'antigravity_direct' ||
    (isLocalHost && kind !== 'omniroute' && !/:20128\b/.test(String(baseUrl || '')));

  if (isZeroMarginal) {
    return { input: 0, output: 0, blended: 0, source: 'local_or_included', priceKnown: true };
  }
  if (isFreeModelMeta(modelMeta || id)) {
    return { input: 0, output: 0, blended: 0, source: 'free_tier', priceKnown: true };
  }

  const catalogRate = rateFor(id);
  if (catalogRate) {
    const input = Number(catalogRate.input) || 0;
    const output = Number(catalogRate.output) || 0;
    return {
      input,
      output,
      blended: input * 0.45 + output * 0.55,
      source: 'pricing_catalog',
      priceKnown: true
    };
  }

  for (const [re, inp, out] of FALLBACK_PRICING_HINTS) {
    if (re.test(id)) {
      return {
        input: inp,
        output: out,
        blended: inp * 0.45 + out * 0.55,
        source: 'heuristic',
        priceKnown: true
      };
    }
  }

  return { input: null, output: null, blended: null, source: 'unknown', priceKnown: false };
}

function scoreTranslationFitness(modelId, kind = '') {
  const id = String(modelId || '').toLowerCase();
  let score = 26;

  // Sweet-spot fast, high-accuracy JSON translation models
  if (/3\.1-flash-lite/.test(id)) score = 45;
  else if (/3\.5-flash-lite|gpt-6-luna|claude-haiku-5-5|deepseek-flash/.test(id)) score = 43;
  else if (/2\.5-flash-lite|4\.1-mini|4o-mini|5\.4-mini|claude-haiku-4-5|haiku/.test(id)) score = 41;
  else if (/gemini-3-flash|gemini-3\.8-flash|gemini-2\.5-flash(?!-lite)/.test(id)) score = 39;
  else if (/gpt-4\.1-nano|2\.0-flash-lite|glm-flash|minimax-m3\.1-flash|swe-1-7-lightning/.test(id)) score = 37;
  else if (/flash|mini|lite|nano|fast|haiku|chat/i.test(id)) score = 36;
  else if (/sonnet|sol\b|terra|pro\b|gemini-4-hydrogen/i.test(id)) score = 31;
  else if (/qwen|llama|mistral|gemma/i.test(id)) {
    score = /(?:^|[-_/:])(?:0\.5b|1b|1\.5b|2b|3b)\b/i.test(id) ? 20 : /(?:27b|32b|70b|72b|120b)/i.test(id) ? 35 : 30;
  }

  // Heavy flagship / reasoning-first models are slow & overkill for translation
  if (/(?:opus|astra|carbon|argon|reasoning|deep-?think|-r1\b|\bo1\b|\bo3\b)/i.test(id)) {
    score -= 10;
  }
  if (/latest$/i.test(id)) score -= 1;
  if (/exp|experimental|alpha|001$/i.test(id)) score -= 2;

  if (kind === 'native_cli' && /flash-lite|haiku|luna|mini/i.test(id)) {
    score += 1;
  }

  return Math.max(5, Math.min(45, score));
}

function scorePriceEfficiency(costProfile, modelId) {
  if (costProfile.priceKnown) {
    if (costProfile.blended === 0) return 40;
    const b = costProfile.blended;
    if (b <= 0.45) return 40;
    if (b <= 1.0) return 38;
    if (b <= 1.5) return 34;
    if (b <= 2.5) return 28;
    if (b <= 5.0) return 20;
    if (b <= 10.0) return 11;
    return 4;
  }

  const id = String(modelId || '').toLowerCase();
  if (/flash-lite|nano|luna|free|:free$/i.test(id)) return 36;
  if (/flash|mini|haiku|chat/i.test(id)) return 30;
  if (/opus|astra|carbon|argon|pro/i.test(id)) return 10;
  return 20;
}

function scoreLiveResult(live) {
  if (!live) return 0;
  if (live.status === 'offline') return -100;
  let bonus = 4;
  const ms = Number(live.latencyMs);
  if (Number.isFinite(ms) && ms > 0) {
    if (ms <= 1200) bonus += 8;
    else if (ms <= 2500) bonus += 6;
    else if (ms <= 4500) bonus += 4;
    else if (ms <= 8000) bonus += 2;
  }
  if (live.placeholdersOk === true) bonus += 4;
  else if (live.placeholdersOk === false) bonus -= 18;
  return bonus;
}

export function recommendBestModels(models = [], { kind = '', baseUrl = '', liveResults = {} } = {}) {
  const list = Array.isArray(models) ? models : [];
  const candidates = [];

  for (const raw of list) {
    const id = typeof raw === 'string' ? raw : raw?.id;
    if (!id) continue;
    const eligible = raw?.eligible !== false && !/(?:^|\/|-)(?:tts|image|imagen|veo|lyria|embedding|embed|aqa|nano-banana)(?:$|-)/i.test(id);
    if (!eligible) continue;

    const live = liveResults?.[id] || null;
    const offline = live?.status === 'offline';
    const cost = resolveModelCostProfile(id, { kind, baseUrl, modelMeta: typeof raw === 'object' ? raw : null });
    const fitness = scoreTranslationFitness(id, kind);
    const efficiency = scorePriceEfficiency(cost, id);
    const liveBonus = scoreLiveResult(live);
    const totalScore = offline ? 0 : Math.max(1, Math.min(100, fitness + efficiency + liveBonus));

    const priceLabel = cost.priceKnown
      ? cost.blended === 0
        ? '$0 (локально / подписка)'
        : `$${cost.input} / $${cost.output} за 1M`
      : 'Тариф н/д';

    let reasonRu = 'Хороший баланс цены и скорости';
    let reasonEn = 'Good price/speed balance';
    let badgeRu = 'Подходит';
    let badgeEn = 'Good fit';

    if (offline) {
      reasonRu = live?.error || 'Не прошла онлайн-проверку';
      reasonEn = live?.error || 'Failed live probe';
      badgeRu = 'Недоступна';
      badgeEn = 'Offline';
    } else if (live?.placeholdersOk === false) {
      reasonRu = 'Повредила технические плейсхолдеры при тесте';
      reasonEn = 'Corrupted technical placeholders during probe';
      badgeRu = 'Риск разметки';
      badgeEn = 'Format risk';
    } else if (fitness >= 43 && efficiency >= 36) {
      reasonRu = `Идеальна для перевода: высокая точность JSON + ${priceLabel}`;
      reasonEn = `Ideal for translation: high JSON fidelity + ${priceLabel}`;
      badgeRu = 'ТОП цена/качество';
      badgeEn = 'Best value';
    } else if (efficiency >= 38) {
      reasonRu = `Максимальная экономия (${priceLabel})`;
      reasonEn = `Maximum cost efficiency (${priceLabel})`;
      badgeRu = 'Ультра-дешевая';
      badgeEn = 'Ultra-cheap';
    } else if (efficiency <= 12) {
      reasonRu = `Избыточно дорога для перевода (${priceLabel})`;
      reasonEn = `Overkill/expensive for translation (${priceLabel})`;
      badgeRu = 'Дорогая';
      badgeEn = 'Expensive';
    }

    candidates.push({
      id,
      name: raw?.name || id,
      score: totalScore,
      disqualified: offline,
      fitnessScore: fitness,
      efficiencyScore: efficiency,
      liveBonus,
      inputPrice: cost.input,
      outputPrice: cost.output,
      blendedCostPer1M: cost.blended,
      priceLabel,
      status: live?.status || raw?.status || 'unchecked',
      latencyMs: Number.isFinite(Number(live?.latencyMs)) ? Number(live.latencyMs) : null,
      placeholdersOk: live?.placeholdersOk ?? null,
      detail: live?.detail || null,
      reasonRu,
      reasonEn,
      badgeRu,
      badgeEn
    });
  }

  candidates.sort((a, b) => {
    if (a.disqualified !== b.disqualified) return a.disqualified ? 1 : -1;
    if (b.score !== a.score) return b.score - a.score;
    return a.id.localeCompare(b.id);
  });

  const best = candidates.find(c => !c.disqualified) || null;
  return { best, candidates };
}
