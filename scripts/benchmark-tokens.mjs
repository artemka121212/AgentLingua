#!/usr/bin/env node
/**
 * Reproducible Token & Cost Benchmark for AgentLingua.
 *
 * Modes:
 *   node scripts/benchmark-tokens.mjs --live [--out benchmarks/results-v1.3.2.json]
 *     Translates every RU/ZH user prompt (-> EN) and EN agent reply (-> RU, -> ZH)
 *     through AgentLingua's real translation pipeline (via the running local daemon
 *     or direct translator), verifies 100% protected-literal preservation, counts
 *     tokens with official BPE tokenizers (tiktoken o200k_base & cl100k_base +
 *     optional Gemini countTokens API), and computes multi-turn session costs.
 *
 *   node scripts/benchmark-tokens.mjs --offline [--in benchmarks/results-v1.3.2.json]
 *     Recomputes all summary tables and multi-turn session cost models directly from
 *     saved raw benchmark outputs without making any API calls (zero keys needed).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { countTokens as heuristicCountTokens } from '../src/core/economics.mjs';
import { readTranslatorSettings } from '../src/core/translator.mjs';
import { jsonRead } from '../src/core/lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const traRoot = path.resolve(__dirname, '..');
const defaultPromptsPath = path.join(traRoot, 'benchmarks', 'prompts.json');
const defaultResultsPath = path.join(traRoot, 'benchmarks', 'results-v1.3.2.json');

function parseArgs(argv) {
  const flags = { mode: 'offline', inFile: defaultResultsPath, outFile: defaultResultsPath, dataDir: path.join(traRoot, '.local'), port: 24131, geminiCount: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--live') flags.mode = 'live';
    else if (a === '--offline') flags.mode = 'offline';
    else if (a === '--no-gemini-count') flags.geminiCount = false;
    else if (a === '--in' && argv[i + 1]) flags.inFile = path.resolve(argv[++i]);
    else if (a === '--out' && argv[i + 1]) flags.outFile = path.resolve(argv[++i]);
    else if (a === '--data-dir' && argv[i + 1]) flags.dataDir = path.resolve(argv[++i]);
    else if (a === '--port' && argv[i + 1]) flags.port = Number(argv[++i]);
  }
  return flags;
}

function countWithTiktokenBatch(texts) {
  const pyCode = `
import json, sys, tiktoken
from tiktoken.load import load_tiktoken_bpe

texts = json.loads(sys.stdin.read())
cl100k = tiktoken.get_encoding("cl100k_base")
o200k = None
try:
    o200k = tiktoken.get_encoding("o200k_base")
except Exception:
    try:
        ranks = load_tiktoken_bpe("https://openaipublic.blob.core.windows.net/encodings/o200k_base.tiktoken")
        pat = "|".join([
            r"[^\\r\\n\\p{L}\\p{N}]?[\\p{Lu}\\p{Lt}\\p{Lm}\\p{Lo}\\p{M}]*[\\p{Ll}\\p{Lm}\\p{Lo}\\p{M}]+(?i:'s|'t|'re|'ve|'m|'ll|'d)?",
            r"[^\\r\\n\\p{L}\\p{N}]?[\\p{Lu}\\p{Lt}\\p{Lm}\\p{Lo}\\p{M}]+[\\p{Ll}\\p{Lm}\\p{Lo}\\p{M}]*(?i:'s|'t|'re|'ve|'m|'ll|'d)?",
            r"\\p{N}{1,3}",
            r" ?[^\\s\\p{L}\\p{N}]+[\\r\\n/]*",
            r"\\s*[\\r\\n]+",
            r"\\s+(?!\\S)",
            r"\\s+"
        ])
        o200k = tiktoken.Encoding(
            name="o200k_base",
            pat_str=pat,
            mergeable_ranks=ranks,
            special_tokens={"<|endoftext|>": 199999, "<|endofprompt|>": 200018},
        )
    except Exception:
        o200k = None

out = {
    "cl100k_base": [len(cl100k.encode(t, disallowed_special=())) for t in texts],
    "o200k_base": [len(o200k.encode(t, disallowed_special=())) for t in texts] if o200k else None,
}
print(json.dumps(out))
`;
  const candidates = process.platform === 'win32' ? [['py', ['-3', '-c', pyCode]]] : [['python3', ['-c', pyCode]], ['python', ['-c', pyCode]]];
  for (const [bin, args] of candidates) {
    try {
      const raw = execFileSync(bin, args, {
        input: JSON.stringify(texts),
        encoding: 'utf8',
        timeout: 45_000,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
      const parsed = JSON.parse(raw.trim());
      if (Array.isArray(parsed.cl100k_base)) return parsed;
    } catch {}
  }
  return null;
}

async function resolveGoogleApiKey(dataDir) {
  try {
    const { createDashboardController } = await import('../src/dashboard.mjs');
    const st = jsonRead(path.join(dataDir, 'state.json'), {});
    const settings = readTranslatorSettings(dataDir);
    const googleConn = Object.values(st.connections || {}).find(c => c?.kind === 'google_ai');
    if (!googleConn) return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
    const dash = createDashboardController({
      dataDir,
      codexHome: path.join(process.env.USERPROFILE || process.env.HOME || '', '.codex'),
      traRoot,
      adminToken: 'bench',
      autoSyncPricing: false
    });
    const k = dash.resolveConnectionSecret(googleConn, settings);
    return k || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
  } catch {
    return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
  }
}

async function countWithGeminiApiBatch(texts, apiKey) {
  if (!apiKey) return null;
  const counts = [];
  for (const text of texts) {
    try {
      const res = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:countTokens',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({ contents: [{ parts: [{ text }] }] }),
          signal: AbortSignal.timeout(10_000)
        }
      );
      if (!res.ok) return null;
      const body = await res.json();
      if (!Number.isFinite(body?.totalTokens)) return null;
      counts.push(Number(body.totalTokens));
    } catch {
      return null;
    }
  }
  return counts;
}

async function translateLiveViaDaemon({ text, targetLanguage, port, token }) {
  const t0 = Date.now();
  const res = await fetch(`http://127.0.0.1:${port}/api/bridge/action`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-tra-bridge-token': token
    },
    body: JSON.stringify({
      action: 'translateText',
      payload: { text, targetLanguage }
    }),
    signal: AbortSignal.timeout(45_000)
  });
  const json = await res.json();
  if (!res.ok || !json?.ok || !json?.value?.text) {
    throw new Error(json?.error || `HTTP ${res.status}`);
  }
  return {
    text: String(json.value.text),
    model: String(json.value.model || 'unknown'),
    connectionId: String(json.value.connectionId || ''),
    ms: Date.now() - t0,
    usage: json.value.usage || null
  };
}

function checkProtectedLiterals(translated, protectedLiterals = []) {
  const missing = [];
  for (const lit of protectedLiterals || []) {
    if (!String(translated || '').includes(lit)) missing.push(lit);
  }
  return { ok: missing.length === 0, total: (protectedLiterals || []).length, missing };
}

function summarizeGroup(items, tokKey) {
  const nativeSum = items.reduce((n, x) => n + (x.tokens?.[tokKey]?.native || 0), 0);
  const enSum = items.reduce((n, x) => n + (x.tokens?.[tokKey]?.en || 0), 0);
  const ratio = enSum > 0 ? nativeSum / enSum : 1;
  const savedPct = nativeSum > 0 ? ((nativeSum - enSum) / nativeSum) * 100 : 0;
  return {
    count: items.length,
    nativeTokens: nativeSum,
    enTokens: enSum,
    ratio: Number(ratio.toFixed(2)),
    savedPct: Number(savedPct.toFixed(1))
  };
}

/**
 * Simulates a 10-turn coding session (10 user turns + 10 assistant replies,
 * preceded by a 3,000-token English system + repo instructions prefix) using
 * the exact measured average tokens per user turn and assistant turn.
 *
 * Compares 3 architectures:
 *   1. native: Native RU/ZH dialogue (90% prompt cache on repeated prefix)
 *   2. naiveTranslator: Translates each turn, but mutates/re-translates prior
 *      history so only the 3,000-token static system prompt stays cached (history misses cache)
 *   3. agentLingua: Restores exact byte-identical original EN history on every turn
 *      so BOTH system prompt AND prior dialogue history get the 90% cache discount
 */
function simulateTenTurnSession({ avgUserNative, avgUserEn, avgReplyNative, avgReplyEn, systemPrefixTokens = 3000, turns = 10, rates, translatorRates }) {
  // Helper: sum over t = 0..turns-1
  // Turn t sends: systemPrefix + sum_{k=0..t-1}(user_k + reply_k) [prior history] + user_t [new uncached input]
  // Model outputs: reply_t
  const priorHistoryUnits = (turns * (turns - 1)) / 2; // 0 + 1 + ... + 9 = 45 turn-pairs re-sent across 10 turns

  const calc = ({ userTok, replyTok, historyCached }) => {
    const cachedSystem = systemPrefixTokens * (turns - 1); // turn 0 uncached, turns 1..9 cached
    const uncachedSystem = systemPrefixTokens;
    const historyTotal = priorHistoryUnits * (userTok + replyTok);
    const cachedInput = cachedSystem + (historyCached ? historyTotal : 0);
    const uncachedInput = uncachedSystem + turns * userTok + (historyCached ? 0 : historyTotal);
    const output = turns * replyTok;
    const totalRawTokens = cachedInput + uncachedInput + output;

    const mainCostUsd =
      (uncachedInput / 1e6) * rates.input +
      (cachedInput / 1e6) * rates.cachedInput +
      (output / 1e6) * rates.output;

    // Effective "weighted quota units" normalized to input-token weight (output costs output/input x, cached costs cached/input x)
    const weightedUnits =
      uncachedInput +
      cachedInput * (rates.cachedInput / rates.input) +
      output * (rates.output / rates.input);

    return {
      uncachedInput: Math.round(uncachedInput),
      cachedInput: Math.round(cachedInput),
      output: Math.round(output),
      totalRawTokens: Math.round(totalRawTokens),
      weightedUnits: Math.round(weightedUnits),
      mainCostUsd
    };
  };

  const native = calc({ userTok: avgUserNative, replyTok: avgReplyNative, historyCached: true });
  const naive = calc({ userTok: avgUserEn, replyTok: avgReplyEn, historyCached: false });
  const agentLingua = calc({ userTok: avgUserEn, replyTok: avgReplyEn, historyCached: true });

  // Translator processes each new user prompt once (native -> EN) and each new agent reply once (EN -> native)
  // Plus ~220 system prompt tokens per translation call (20 calls total for 10 turns)
  const translatorInputTokens = turns * (avgUserNative + avgReplyEn + 2 * 220);
  const translatorOutputTokens = turns * (avgUserEn + avgReplyNative);
  const paidTranslatorCostUsd =
    (translatorInputTokens / 1e6) * translatorRates.input +
    (translatorOutputTokens / 1e6) * translatorRates.output;

  const netFreeUsd = agentLingua.mainCostUsd;
  const netPaidTranslatorUsd = agentLingua.mainCostUsd + paidTranslatorCostUsd;

  const pct = (a, b) => (a > 0 ? Number((((a - b) / a) * 100).toFixed(1)) : 0);

  return {
    turns,
    systemPrefixTokens,
    native: { ...native, totalCostUsd: Number(native.mainCostUsd.toFixed(4)) },
    naiveTranslator: {
      ...naive,
      totalCostFreeTranslatorUsd: Number(naive.mainCostUsd.toFixed(4)),
      savingsVsNativePct: pct(native.mainCostUsd, naive.mainCostUsd)
    },
    agentLingua: {
      ...agentLingua,
      translatorTokens: { input: Math.round(translatorInputTokens), output: Math.round(translatorOutputTokens) },
      paidTranslatorCostUsd: Number(paidTranslatorCostUsd.toFixed(5)),
      totalCostFreeTranslatorUsd: Number(netFreeUsd.toFixed(4)),
      totalCostPaidTranslatorUsd: Number(netPaidTranslatorUsd.toFixed(4)),
      savingsFreeUsd: Number((native.mainCostUsd - netFreeUsd).toFixed(4)),
      savingsFreePct: pct(native.mainCostUsd, netFreeUsd),
      savingsPaidTranslatorUsd: Number((native.mainCostUsd - netPaidTranslatorUsd).toFixed(4)),
      savingsPaidTranslatorPct: pct(native.mainCostUsd, netPaidTranslatorUsd),
      rawTokenReductionPct: pct(native.totalRawTokens, agentLingua.totalRawTokens),
      outputTokenReductionPct: pct(native.output, agentLingua.output)
    }
  };
}

function buildReport(raw) {
  const tokenizers = ['cl100k_base', 'o200k_base', 'gemini_count_tokens'].filter(k =>
    raw.userPrompts.every(x => Number.isFinite(x.tokens?.[k]?.native))
  );

  const summary = {};
  for (const tok of tokenizers) {
    const ruUserAll = raw.userPrompts.filter(x => x.lang === 'ru');
    const ruUserProse = ruUserAll.filter(x => x.category === 'prose');
    const ruUserCode = ruUserAll.filter(x => x.category === 'code_mixed');

    const zhUserAll = raw.userPrompts.filter(x => x.lang === 'zh');
    const zhUserProse = zhUserAll.filter(x => x.category === 'prose');
    const zhUserCode = zhUserAll.filter(x => x.category === 'code_mixed');

    const ruReplyAll = raw.agentReplies.filter(x => x.lang === 'ru');
    const ruReplyProse = ruReplyAll.filter(x => x.category === 'prose');
    const ruReplyCode = ruReplyAll.filter(x => x.category === 'code_mixed');

    const zhReplyAll = raw.agentReplies.filter(x => x.lang === 'zh');
    const zhReplyProse = zhReplyAll.filter(x => x.category === 'prose');
    const zhReplyCode = zhReplyAll.filter(x => x.category === 'code_mixed');

    const tiers = [
      { id: 'sonnet_sol', label: 'Mid-tier Frontier ($3/$15, cached $0.30)', input: 3, cachedInput: 0.3, output: 15 },
      { id: 'opus_astra', label: 'Flagship Frontier ($10/$50, cached $1.00)', input: 10, cachedInput: 1.0, output: 50 }
    ];
    const paidTranslator = { model: 'gemini-3.1-flash-lite', input: 0.25, output: 1.5 };

    const buildSessions = (userItems, replyItems) => {
      const avgUserNative = userItems.reduce((n, x) => n + x.tokens[tok].native, 0) / userItems.length;
      const avgUserEn = userItems.reduce((n, x) => n + x.tokens[tok].en, 0) / userItems.length;
      const avgReplyNative = replyItems.reduce((n, x) => n + x.tokens[tok].native, 0) / replyItems.length;
      const avgReplyEn = replyItems.reduce((n, x) => n + x.tokens[tok].en, 0) / replyItems.length;
      const out = {};
      for (const tier of tiers) {
        out[tier.id] = {
          label: tier.label,
          ...simulateTenTurnSession({
            avgUserNative,
            avgUserEn,
            avgReplyNative,
            avgReplyEn,
            rates: tier,
            translatorRates: paidTranslator
          })
        };
      }
      return out;
    };

    summary[tok] = {
      ru: {
        userAll: summarizeGroup(ruUserAll, tok),
        userProse: summarizeGroup(ruUserProse, tok),
        userCodeMixed: summarizeGroup(ruUserCode, tok),
        replyAll: summarizeGroup(ruReplyAll, tok),
        replyProse: summarizeGroup(ruReplyProse, tok),
        replyCodeMixed: summarizeGroup(ruReplyCode, tok),
        combinedAll: summarizeGroup([...ruUserAll, ...ruReplyAll], tok),
        sessions10Turn: buildSessions(ruUserAll, ruReplyAll)
      },
      zh: {
        userAll: summarizeGroup(zhUserAll, tok),
        userProse: summarizeGroup(zhUserProse, tok),
        userCodeMixed: summarizeGroup(zhUserCode, tok),
        replyAll: summarizeGroup(zhReplyAll, tok),
        replyProse: summarizeGroup(zhReplyProse, tok),
        replyCodeMixed: summarizeGroup(zhReplyCode, tok),
        combinedAll: summarizeGroup([...zhUserAll, ...zhReplyAll], tok),
        sessions10Turn: buildSessions(zhUserAll, zhReplyAll)
      }
    };
  }

  const allTranslated = [...raw.userPrompts, ...raw.agentReplies];
  const literalTotal = allTranslated.reduce((n, x) => n + (x.literalCheck?.total || 0), 0);
  const literalPassed = allTranslated.reduce((n, x) => n + ((x.literalCheck?.total || 0) - (x.literalCheck?.missing?.length || 0)), 0);
  const latencies = allTranslated.map(x => x.ms).filter(n => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  const medianMs = latencies.length ? latencies[Math.floor(latencies.length / 2)] : null;
  const modelsUsed = [...new Set(allTranslated.map(x => x.model).filter(Boolean))];

  return {
    ...raw,
    meta: {
      ...(raw.meta || {}),
      tokenizers,
      modelsUsed,
      medianLatencyMs: medianMs,
      protectedLiterals: { passed: literalPassed, total: literalTotal, passRatePct: literalTotal ? Number(((literalPassed / literalTotal) * 100).toFixed(1)) : 100 }
    },
    summary
  };
}

function fmtDeltaPct(savedPct) {
  if (savedPct >= 0) return `-${savedPct}%`;
  return `+${Math.abs(savedPct)}%`;
}

function printMarkdownSummary(report) {
  console.log(`\n=== AgentLingua Token & Cost Benchmark (v${report.meta?.version || '1.3.2'}) ===`);
  console.log(`Models used: ${(report.meta?.modelsUsed || []).join(', ')} | Median latency: ${report.meta?.medianLatencyMs} ms`);
  console.log(`Protected literals preserved: ${report.meta?.protectedLiterals?.passed}/${report.meta?.protectedLiterals?.total} (${report.meta?.protectedLiterals?.passRatePct}%)\n`);

  for (const tok of report.meta.tokenizers) {
    const s = report.summary[tok];
    console.log(`--- Tokenizer: ${tok} ---`);
    for (const lang of ['ru', 'zh']) {
      const L = s[lang];
      console.log(
        `  ${lang.toUpperCase()} User Prompts  (all=${L.userAll.nativeTokens}->${L.userAll.enTokens}, ${L.userAll.ratio}x, ${fmtDeltaPct(L.userAll.savedPct)} | prose: ${L.userProse.ratio}x / ${fmtDeltaPct(L.userProse.savedPct)} | code-mixed: ${L.userCodeMixed.ratio}x / ${fmtDeltaPct(L.userCodeMixed.savedPct)})`
      );
      console.log(
        `  ${lang.toUpperCase()} Agent Replies (all=${L.replyAll.nativeTokens}->${L.replyAll.enTokens}, ${L.replyAll.ratio}x, ${fmtDeltaPct(L.replyAll.savedPct)} | prose: ${L.replyProse.ratio}x / ${fmtDeltaPct(L.replyProse.savedPct)} | code-mixed: ${L.replyCodeMixed.ratio}x / ${fmtDeltaPct(L.replyCodeMixed.savedPct)})`
      );
      const mid = L.sessions10Turn.sonnet_sol;
      const flag = L.sessions10Turn.opus_astra;
      console.log(
        `  ${lang.toUpperCase()} 10-Turn Session ($3/$15): Native $${mid.native.totalCostUsd} | Naive (no cache) $${mid.naiveTranslator.totalCostFreeTranslatorUsd} (${fmtDeltaPct(mid.naiveTranslator.savingsVsNativePct)}) | AgentLingua (free tr.) $${mid.agentLingua.totalCostFreeTranslatorUsd} (${fmtDeltaPct(mid.agentLingua.savingsFreePct)}) | AgentLingua (paid Flash-Lite tr.) $${mid.agentLingua.totalCostPaidTranslatorUsd} (${fmtDeltaPct(mid.agentLingua.savingsPaidTranslatorPct)})`
      );
      console.log(
        `  ${lang.toUpperCase()} 10-Turn Session ($10/$50): Native $${flag.native.totalCostUsd} | Naive $${flag.naiveTranslator.totalCostFreeTranslatorUsd} (${fmtDeltaPct(flag.naiveTranslator.savingsVsNativePct)}) | AgentLingua (free tr.) $${flag.agentLingua.totalCostFreeTranslatorUsd} (${fmtDeltaPct(flag.agentLingua.savingsFreePct)}) | AgentLingua (paid Flash-Lite tr.) $${flag.agentLingua.totalCostPaidTranslatorUsd} (${fmtDeltaPct(flag.agentLingua.savingsPaidTranslatorPct)})`
      );
    }
    console.log('');
  }
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.mode === 'offline') {
    if (!fs.existsSync(flags.inFile)) {
      throw new Error(`Results file not found: ${flags.inFile}. Run with --live first.`);
    }
    const saved = JSON.parse(fs.readFileSync(flags.inFile, 'utf8'));
    const report = buildReport(saved);
    printMarkdownSummary(report);
    return;
  }

  const corpus = JSON.parse(fs.readFileSync(defaultPromptsPath, 'utf8'));
  const gw = jsonRead(path.join(flags.dataDir, 'gateway.json'), null);
  const token = gw?.adminToken || jsonRead(path.join(flags.dataDir, 'bridge-token.json'), null)?.adminToken || '';
  const port = Number(gw?.port || flags.port);
  if (!token) throw new Error(`Bridge token not found in ${flags.dataDir}. Start AgentLingua daemon first.`);

  console.log(`Running live benchmark via http://127.0.0.1:${port} (${corpus.userPrompts.length} user prompts + ${corpus.agentReplies.length * 2} reply translations)...`);

  const userRows = [];
  for (const item of corpus.userPrompts) {
    const tr = await translateLiveViaDaemon({ text: item.text, targetLanguage: 'en', port, token });
    const literalCheck = checkProtectedLiterals(tr.text, item.protectedLiterals);
    console.log(`  [user ${item.id}] ${tr.ms}ms via ${tr.model} | literals=${literalCheck.ok ? 'OK' : 'MISS:' + literalCheck.missing.join(',')}`);
    userRows.push({
      id: item.id,
      lang: item.lang,
      category: item.category,
      nativeText: item.text,
      enText: tr.text,
      model: tr.model,
      ms: tr.ms,
      usage: tr.usage,
      literalCheck
    });
  }

  const replyRows = [];
  for (const lang of ['ru', 'zh']) {
    for (const item of corpus.agentReplies) {
      const tr = await translateLiveViaDaemon({ text: item.text, targetLanguage: lang, port, token });
      const literalCheck = checkProtectedLiterals(tr.text, item.protectedLiterals);
      console.log(`  [reply ${item.id}->${lang}] ${tr.ms}ms via ${tr.model} | literals=${literalCheck.ok ? 'OK' : 'MISS:' + literalCheck.missing.join(',')}`);
      replyRows.push({
        id: `${item.id}-${lang}`,
        baseId: item.id,
        lang,
        category: item.category,
        enText: item.text,
        nativeText: tr.text,
        model: tr.model,
        ms: tr.ms,
        usage: tr.usage,
        literalCheck
      });
    }
  }

  // Batch-tokenize every native + English text with official tokenizers
  const allRows = [...userRows, ...replyRows];
  const flatTexts = [];
  for (const r of allRows) {
    flatTexts.push(r.nativeText, r.enText);
  }

  console.log(`Tokenizing ${flatTexts.length} text spans with official BPE tokenizers...`);
  const tiktokenRes = countWithTiktokenBatch(flatTexts);
  const gKey = flags.geminiCount ? await resolveGoogleApiKey(flags.dataDir) : '';
  const geminiCounts = gKey ? await countWithGeminiApiBatch(flatTexts, gKey) : null;

  for (let i = 0; i < allRows.length; i++) {
    const ni = i * 2;
    const ei = i * 2 + 1;
    const tokens = {
      heuristic: {
        native: heuristicCountTokens(flatTexts[ni]),
        en: heuristicCountTokens(flatTexts[ei])
      }
    };
    if (tiktokenRes?.cl100k_base) {
      tokens.cl100k_base = { native: tiktokenRes.cl100k_base[ni], en: tiktokenRes.cl100k_base[ei] };
    }
    if (tiktokenRes?.o200k_base) {
      tokens.o200k_base = { native: tiktokenRes.o200k_base[ni], en: tiktokenRes.o200k_base[ei] };
    }
    if (geminiCounts) {
      tokens.gemini_count_tokens = { native: geminiCounts[ni], en: geminiCounts[ei] };
    }
    allRows[i].tokens = tokens;
  }

  const rawResult = {
    meta: {
      version: corpus.version || '1.3.2',
      generatedAt: new Date().toISOString(),
      corpusFile: 'benchmarks/prompts.json',
      promptCount: userRows.length,
      replyTranslationCount: replyRows.length,
      hasTiktokenCl100k: Boolean(tiktokenRes?.cl100k_base),
      hasTiktokenO200k: Boolean(tiktokenRes?.o200k_base),
      hasGeminiCountTokens: Boolean(geminiCounts)
    },
    userPrompts: userRows,
    agentReplies: replyRows
  };

  const report = buildReport(rawResult);
  fs.mkdirSync(path.dirname(flags.outFile), { recursive: true });
  fs.writeFileSync(flags.outFile, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`\nSaved raw benchmark results to ${flags.outFile}`);
  printMarkdownSummary(report);
}

await main();
