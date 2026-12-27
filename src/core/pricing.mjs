// Public standard API-equivalent rates, USD / million tokens. Verified 2026-12-04.
const openai = 'https://developers.openai.com/api/docs/pricing';
const google = 'https://ai.google.dev/gemini-api/docs/pricing';
const claude = 'https://platform.claude.com/docs/en/about-claude/pricing';
const xai = 'https://docs.x.ai/developers/pricing';
const deepseekUrl = 'https://api-docs.deepseek.com/quick_start/pricing/';
const kimiUrl = 'https://platform.kimi.ai/docs/pricing/chat';

export const prices = [
  { id: 'gpt-6.3-astra', provider: 'OpenAI', name: 'GPT-6.3 Astra', input: 8, output: 40, cached: 0.4, write: 10, source: openai, longThreshold: 272000, longExclusive: true, long: { input: 16, output: 60, cached: 0.8, write: 20 } },
  { id: 'gpt-6.2-astra', provider: 'OpenAI', name: 'GPT-6.2 Astra', input: 8, output: 40, cached: 0.4, write: 10, source: openai, longThreshold: 272000, longExclusive: true, long: { input: 16, output: 60, cached: 0.8, write: 20 } },
  { id: 'gpt-6.2-sol', provider: 'OpenAI', name: 'GPT-6.2 Sol', input: 2, output: 10, cached: 0.1, write: 2.5, source: openai, longThreshold: 272000, longExclusive: true, long: { input: 4, output: 15, cached: 0.2, write: 5 } },
  { id: 'gpt-6-astra', provider: 'OpenAI', name: 'GPT-6 Astra', input: 10, output: 50, cached: 1, write: 12.5, source: openai, longThreshold: 272000, longExclusive: true, long: { input: 20, output: 75, cached: 2, write: 25 } },
  { id: 'gpt-6.1-sol', provider: 'OpenAI', name: 'GPT-6.1 Sol', input: 2, output: 10, cached: 0.1, write: 2.5, source: openai, longThreshold: 272000, longExclusive: true, long: { input: 4, output: 15, cached: 0.2, write: 5 } },
  { id: 'gpt-6.1-terra', provider: 'OpenAI', name: 'GPT-6.1 Terra', input: 1, output: 5, cached: 0.05, write: 1.25, source: openai, longThreshold: 272000, longExclusive: true, long: { input: 2, output: 7.5, cached: 0.1, write: 2.5 } },
  { id: 'gpt-6-luna', provider: 'OpenAI', name: 'GPT-6 Luna', input: 0.1, output: 0.5, cached: 0.01, write: 0.125, source: openai, longThreshold: 272000, longExclusive: true, long: { input: 0.2, output: 0.75, cached: 0.02, write: 0.25 } },
  { id: 'gpt-5.6-sol', provider: 'OpenAI', name: 'GPT-5.6 Sol', input: 1.5, output: 6, cached: 0.15, write: 1.875, source: openai },
  { id: 'gpt-5.6-terra', provider: 'OpenAI', name: 'GPT-5.6 Terra', input: 1.25, output: 5, cached: 0.125, write: 1.56, source: openai },
  { id: 'gpt-5.6-luna', provider: 'OpenAI', name: 'GPT-5.6 Luna', input: 0.6, output: 2.4, cached: 0.06, write: 0.25, source: openai },
  { id: 'gpt-5.4-mini', provider: 'OpenAI', name: 'GPT-5.4 Mini', input: 0.75, output: 4.5, cached: 0.075, write: 0.75, source: openai },
  { id: 'gpt-oss-120b', provider: 'OpenAI OSS', name: 'GPT-OSS 120B', input: 0.15, output: 0.6, cached: 0.03, write: 0.15, source: openai },
  { id: 'qwen3.8-27b', provider: 'Alibaba / Groq', name: 'Qwen 3.8 27B', input: 0.1, output: 0.3, cached: 0.02, write: 0.1, source: 'https://groq.com/pricing' },
  { id: 'gemini-4-neon', provider: 'Google', name: 'Gemini 4 Neon', input: 3, output: 15, cached: 0.15, write: 3, source: google },
  { id: 'gemini-4-argon', provider: 'Google', name: 'Gemini 4 Argon', input: 4, output: 20, cached: 0.2, write: 4, source: google },
  { id: 'gemini-4-carbon', provider: 'Google', name: 'Gemini 4 Carbon', input: 4, output: 20, cached: 0.2, write: 4, source: google },
  { id: 'gemini-4-hydrogen', provider: 'Google', name: 'Gemini 4 Hydrogen', input: 1.5, output: 7.5, cached: 0.075, write: 1.5, source: google },
  { id: 'gemini-3.8-flash', provider: 'Google', name: 'Gemini 3.8 Flash', input: 0.75, output: 3.75, cached: 0.075, write: 0.75, source: google, promotionEnd: '2027-01-01', future: { input: 1.5, output: 7.5, cached: 0.15, write: 1.5 } },
  { id: 'gemini-3-flash', provider: 'Google', name: 'Gemini 3 Flash', input: 0.5, output: 3, cached: 0.05, write: 0.5, source: google },
  { id: 'gemini-3.5-flash-lite', provider: 'Google', name: 'Gemini 3.5 Flash-Lite', input: 0.3, output: 2.5, cached: 0.03, write: 0.3, source: google },
  { id: 'gemini-3.1-pro', provider: 'Google', name: 'Gemini 3.1 Pro', input: 1.25, output: 10, cached: 0.125, write: 1.25, source: google, longThreshold: 200000, longExclusive: true, long: { input: 2.5, output: 15, cached: 0.25, write: 2.5 } },
  { id: 'gemini-3.1-flash-lite', provider: 'Google', name: 'Gemini 3.1 Flash Lite', input: 0.25, output: 1.5, cached: 0.025, write: 0.25, source: google },
  { id: 'claude-opus-5-5', provider: 'Anthropic', name: 'Claude Opus 5.5', input: 4, output: 20, cached: 0.2, write: 5, source: claude },
  { id: 'claude-sonnet-5-5', provider: 'Anthropic', name: 'Claude Sonnet 5.5', input: 2, output: 10, cached: 0.1, write: 2.5, source: claude },
  { id: 'claude-fable-5-1', provider: 'Anthropic', name: 'Claude Fable 5.1', input: 3, output: 15, cached: 0.15, write: 3.75, source: claude },
  { id: 'claude-haiku-5-5', provider: 'Anthropic', name: 'Claude Haiku 5.5', input: 0.1, output: 0.5, cached: 0.01, write: 0.125, source: claude, longThreshold: 100000, longExclusive: true, long: { input: 0.5, output: 2.5, cached: 0.05, write: 0.625 } },
  { id: 'claude-haiku-4-5', provider: 'Anthropic', name: 'Claude Haiku 4.5', input: 1, output: 5, cached: 0.1, write: 1.25, source: claude },
  { id: 'grok-4.7', provider: 'xAI', name: 'Grok 4.7', input: 2, output: 6, cached: 0.5, write: 2, source: xai, longThreshold: 200000, long: { input: 4, output: 12, cached: 1, write: 4 } },
  { id: 'kimi-k3.1-pro', provider: 'Moonshot', name: 'Kimi K3.1 Pro', input: 2, output: 10, cached: 0.2, write: 2, source: kimiUrl },
  { id: 'deepseek-flash', provider: 'DeepSeek', name: 'DeepSeek V4.1 Flash', input: 0.15, output: 0.6, cached: 0.003, write: 0.15, source: deepseekUrl, maxMultiplier: 2, note: 'Off-peak / peak: диапазон ×1–2; точное время и праздники не восстановлены.' },
  { id: 'deepseek-pro', provider: 'DeepSeek', name: 'DeepSeek V4 Pro', input: 0.55, output: 2.19, cached: 0.07, write: 0.55, source: deepseekUrl },
  { id: 'mimo-v2.6-flash', provider: 'Xiaomi', name: 'MiMo V2.6 Flash', input: 0.1, output: 0.3, cached: 0.01, write: 0.1, source: 'https://openrouter.ai/models' },
  { id: 'glm-5', provider: 'Z.ai', name: 'GLM-5 / 5.3', input: 0.5, output: 2, cached: 0.05, write: 0.5, source: 'https://open.bigmodel.cn/pricing' },
  { id: 'glm-flash', provider: 'Z.ai', name: 'GLM Flash', input: 0.1, output: 0.4, cached: 0.01, write: 0.1, source: 'https://open.bigmodel.cn/pricing' },
  { id: 'minimax-m3', provider: 'MiniMax', name: 'MiniMax M3', input: 0.4, output: 1.6, cached: 0.04, write: 0.4, source: 'https://openrouter.ai/models' },
  { id: 'minimax-m3.1-flash', provider: 'MiniMax', name: 'MiniMax M3.1 Flash', input: 0.15, output: 0.6, cached: 0.015, write: 0.15, source: 'https://openrouter.ai/models' },
  { id: 'swe-1-7', provider: 'SWE / Windsurf', name: 'SWE-1.7', input: 1.5, output: 6, cached: 0.15, write: 1.5, source: 'https://openrouter.ai/models' },
  { id: 'swe-1-7-lightning', provider: 'SWE / Windsurf', name: 'SWE-1.7 Lightning', input: 0.25, output: 1.0, cached: 0.025, write: 0.25, source: 'https://openrouter.ai/models' },
  { id: 'nemotron-3-ultra', provider: 'NVIDIA', name: 'Nemotron-3 Ultra', input: 0.6, output: 2.4, cached: 0.06, write: 0.6, source: 'https://openrouter.ai/models' }
];

// Optional runtime overrides loaded/updated from .local/bridge/custom-tariffs.json
let customRateOverrides = {};
export function setCustomRateOverrides(map = {}) {
  customRateOverrides = map && typeof map === 'object' ? { ...map } : {};
}
export function getCustomRateOverrides() {
  return { ...customRateOverrides };
}

const KNOWN_PRICE_IDS = new Set(prices.map(p => p.id.toLowerCase()));

export function canonicalModel(model) {
  if (typeof model !== 'string') return 'unknown';
  let bare = model.replace(/\s*\((?:cascade|fallback|cache)\)\s*$/i, '').trim().split('/').at(-1);
  if (!bare) return 'unknown';
  const exactMap = {
    gemini: 'gemini-3.8-flash',
    'gemini-pro-orchestrator': 'gemini-4-carbon',
    'gemini-pro-orchestrator-argon': 'gemini-4-argon',
    'gemini-pro-orchestrator-neon': 'gemini-4-neon',
    'gpt-6-3-astra': 'gpt-6.3-astra',
    'gpt-6-2-sol': 'gpt-6.2-sol',
    'gpt-6-2-astra': 'gpt-6.2-astra',
    'gpt-6.1': 'gpt-6.1-sol',
    'gpt-6-sol': 'gpt-6.1-sol',
    'gpt5.6-sol': 'gpt-5.6-sol',
    'gpt5.6-terra': 'gpt-5.6-terra',
    'gpt5.6-luna': 'gpt-5.6-luna',
    'sonnet5': 'claude-sonnet-5-5',
    'opus4.8': 'claude-opus-5-5',
    'opus4.7': 'claude-opus-5-5',
    'opus4.6': 'claude-opus-5-5',
    'opus4.5': 'claude-opus-5-5',
    'k3.1-pro': 'kimi-k3.1-pro',
    'kimi-for-coding': 'kimi-k3.1-pro',
    'kimi-k2.5': 'kimi-k3.1-pro',
    'kimi-k2.6': 'kimi-k3.1-pro',
    'kimi-k2.7': 'kimi-k3.1-pro',
    'kimi-k2.7-code': 'kimi-k3.1-pro',
    'kimi-k2-7': 'kimi-k3.1-pro',
    'kimi-k3': 'kimi-k3.1-pro',
    'deepseek-v4.1-flash': 'deepseek-flash',
    'deepseek-v4-flash': 'deepseek-flash',
    'deepseek-chat': 'deepseek-flash',
    'deepseek-reasoner': 'deepseek-flash',
    'deepseek-v4-pro': 'deepseek-pro',
    'gemini-3-1-pro': 'gemini-3.1-pro',
    'gemini-pro-agent': 'gemini-3.1-pro',
    'gemini-3-7-flash': 'gemini-3.8-flash',
    'gemini-3-6-flash': 'gemini-3.8-flash',
    'gemini-3.6-flash': 'gemini-3.8-flash',
    'gemini-3-1-flash-lite': 'gemini-3.1-flash-lite',
    'gemini-flash-lite-latest': 'gemini-3.1-flash-lite',
    'gemini-flash-latest': 'gemini-3.8-flash',
    'claude-haiku-5': 'claude-haiku-5-5',
    'grok-4-6': 'grok-4.7',
    'grok-4.6': 'grok-4.7',
    'gpt-5-6-sol': 'gpt-5.6-sol',
    'gpt-5-6-terra': 'gpt-5.6-terra',
    'gpt-5-6-luna': 'gpt-5.6-luna',
    'gpt-oss-20b': 'gpt-oss-120b',
    'qwen3.8-27b': 'qwen3.8-27b',
    'qwen-3.8-27b': 'qwen3.8-27b',
    'claude-opus-5': 'claude-opus-5-5',
    'claude-opus-4-8': 'claude-opus-5-5',
    'claude-sonnet-5': 'claude-sonnet-5-5',
    'claude-sonnet-4-6': 'claude-sonnet-5-5',
    'sonnet4.5': 'claude-sonnet-5-5',
    'sonnet4.6': 'claude-sonnet-5-5',
    'haiku4.5': 'claude-haiku-4-5',
    'glm-5.1': 'glm-5',
    'glm-5.2': 'glm-5',
    'glm-5-3': 'glm-5',
    'glm-5.3': 'glm-5',
    'glm-5-3-flash': 'glm-flash',
    'glm-5.3-flash': 'glm-flash',
    'glm-4.7-flash': 'glm-flash',
    'gemini-4-hydrogen-sonar': 'gemini-4-hydrogen',
    'deepseek-v4-flash-0731': 'deepseek-flash',
    'deepseek-v4-pro-0813': 'deepseek-pro',
    'minimax-m3': 'minimax-m3',
    'minimax-m3.1-flash': 'minimax-m3.1-flash',
    'nemotron-3': 'nemotron-3-ultra',
    'nemotron-3-ultra': 'nemotron-3-ultra',
    'nemotron-3-120b-a12b': 'nemotron-3-ultra',
    'inkling': 'swe-1-7-lightning'
  };
  // Strip effort/tier/date suffixes iteratively, preserving exact catalog IDs and aliases
  let prev = '';
  while (bare !== prev) {
    const low = bare.toLowerCase();
    if (KNOWN_PRICE_IDS.has(low)) return low;
    if (exactMap[low]) return exactMap[low];
    prev = bare;
    bare = bare.replace(/-(max|xhigh|high|medium|low|none|minimal|free|preview|build|tiered|fast|priority|thinking|ultra|1m|500k|\d{4})$/i, '');
  }
  const lower = bare.toLowerCase();
  if (KNOWN_PRICE_IDS.has(lower)) return lower;
  if (exactMap[lower]) return exactMap[lower];
  if (/^kimi-k[23]/i.test(lower)) return 'kimi-k3.1-pro';
  if (/^glm-.*flash/i.test(lower)) return 'glm-flash';
  if (/^glm-/i.test(lower)) return 'glm-5';
  if (/^minimax-.*flash/i.test(lower)) return 'minimax-m3.1-flash';
  if (/^minimax-/i.test(lower)) return 'minimax-m3';
  return bare;
}

export function formatModelVariantName(model) {
  if (typeof model !== 'string' || !model.trim()) return 'Unknown';
  const tail = model.split('/').at(-1);
  const tierMatch = /-(xhigh|high|medium|low|free)$/i.exec(tail);
  const base = prices.find(p => p.id === canonicalModel(model))?.name || tail;
  return tierMatch ? `${base} · ${tierMatch[1].toLowerCase()}` : base;
}

const number = x => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);

export function codexUsage(usage) {
  return {
    input: number(usage.input_tokens),
    cached: number(usage.cached_input_tokens),
    write: number(usage.cache_write_input_tokens),
    output: number(usage.output_tokens),
    reasoning: number(usage.reasoning_output_tokens),
    includesCache: true
  };
}

export function openCodeUsage(usage) {
  return {
    input: number(usage.tokens?.input),
    cached: number(usage.tokens?.cache?.read),
    write: number(usage.tokens?.cache?.write),
    output: number(usage.tokens?.output) + number(usage.tokens?.reasoning),
    reasoning: number(usage.tokens?.reasoning),
    includesCache: false
  };
}

export function rateFor(model, date = new Date().toISOString(), promptTokens = 0) {
  const canon = canonicalModel(model);
  const base = prices.find(p => p.id === canon);
  const custom = customRateOverrides[canon] || customRateOverrides[model];
  if (!base && !custom) return null;
  let rate = { ...(base || { id: canon, provider: 'Custom', name: model, input: 2, output: 10, cached: 0.2, write: 2 }), ...(custom || {}) };
  if (!custom && base?.future && String(date).slice(0, 10) >= base.promotionEnd) {
    rate = { ...rate, ...base.future };
  }
  if (!custom && base?.long && (base.longExclusive ? promptTokens > base.longThreshold : promptTokens >= base.longThreshold)) {
    rate = { ...rate, ...base.long };
  }
  const cacheDiscountPct = rate.input > 0 ? Math.max(0, Math.round(((rate.input - rate.cached) / rate.input) * 100)) : 0;
  return { ...rate, cacheDiscountPct, customized: Boolean(custom) };
}

export function estimate(model, usage, date) {
  const input = usage.includesCache ? Math.max(0, usage.input - usage.cached - usage.write) : usage.input;
  const totalInput = input + usage.cached + usage.write;
  const rate = rateFor(model, date, totalInput);
  if (!rate) return null;
  const amount = (input * rate.input + usage.cached * rate.cached + usage.write * rate.write + usage.output * rate.output) / 1e6;
  return { min: amount, max: amount * (rate.maxMultiplier || 1), input: totalInput, cached: usage.cached, output: usage.output, reasoning: usage.reasoning };
}

export function addCharge(ledger, model, usage, date) {
  const id = canonicalModel(model);
  const row = (ledger[id] ??= { model: id, input: 0, cached: 0, output: 0, min: 0, max: 0, calls: 0, pricedCalls: 0 });
  const cost = estimate(model, usage, date);
  row.input += usage.includesCache ? usage.input : usage.input + usage.cached + usage.write;
  row.cached += usage.cached;
  row.output += usage.output;
  row.calls++;
  if (cost) {
    row.min += cost.min;
    row.max += cost.max;
    row.pricedCalls++;
  }
  return ledger;
}

export function mergeLedgers(...ledgers) {
  const out = {};
  for (const ledger of ledgers) {
    for (const [id, row] of Object.entries(ledger || {})) {
      const target = (out[id] ??= { model: id, input: 0, cached: 0, output: 0, min: 0, max: 0, calls: 0, pricedCalls: 0 });
      for (const k of ['input', 'cached', 'output', 'min', 'max', 'calls', 'pricedCalls']) target[k] += row[k] || 0;
    }
  }
  return out;
}
