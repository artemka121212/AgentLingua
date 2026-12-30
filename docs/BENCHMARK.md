# AgentLingua Token & Cost Benchmark (v1.3.2)

This benchmark measures **exact before/after token counts**, **code-literal integrity**, **translator overhead**, and **10-turn prompt-cache session economics** across Russian (`RU`) and Chinese (`ZH`) coding workflows using **three real provider tokenizers** — zero synthetic character-division estimates.

Every prompt, raw translation, latency, and token count is open and reproducible:

- **Open corpus:** [`benchmarks/prompts.json`](../benchmarks/prompts.json)
- **Raw live outputs:** [`benchmarks/results-v1.3.2.json`](../benchmarks/results-v1.3.2.json)
- **Reproducible runner:** [`scripts/benchmark-tokens.mjs`](../scripts/benchmark-tokens.mjs)

---

## 1. Methodology

1. **Balanced Corpus (32 live translations, 50% prose / 50% code-mixed):**
   - **8 Russian user prompts** (`4` prose-focused engineering prompts + `4` code-mixed prompts containing JS, SQL, CLI commands, stack errors, and `file:///` links with spaces/parentheses).
   - **8 Chinese user prompts** (`4` prose-focused + `4` code-mixed with the same protected code/path literals).
   - **8 English AI coding agent replies** (`4` prose-focused + `4` code-mixed with fenced JS/PowerShell/SQL blocks), translated live to both **Russian** and **Chinese** (`16` reply translations) to measure **output-token inflation** when an agent writes natively vs. writing English and displaying translated output.
2. **Real Live Execution:**
   - Every prompt and reply was translated live through AgentLingua `v1.3.2`'s real daemon (`POST /api/bridge/action` -> `translateText`) using **$0 free models** (`openai/gpt-oss-20b`, `deepseek/deepseek-v4.1-flash-1214-free`, `nvidia/nemotron-3-ultra-550b-a55b:free`, `particle-ai/particle-1:free`).
   - Every code-mixed item defines explicit `protectedLiterals` (file paths, SQL, function calls, CLI flags, `file:///` URLs); the runner automatically verifies verbatim preservation on every output.
3. **Three Official Tokenizers (exact token counts, zero approximations):**
   - **`cl100k_base`** (OpenAI `tiktoken` 100k BPE — representative of GPT-4 / Claude-class 100k vocabularies).
   - **`o200k_base`** (OpenAI `tiktoken` 200k BPE — GPT-4o, GPT-5, GPT-6, Codex).
   - **`gemini_count_tokens`** (Google's official `gemini-3.1-flash-lite:countTokens` API — 256k SentencePiece vocabulary).
4. **10-Turn Multi-Turn Session Model (Prompt Cache vs. Naive Translation):**
   - Simulates a realistic 10-turn coding conversation (`10` user turns + `10` agent replies, preceded by a `3,000`-token English system/repo instruction prefix) using the measured mean tokens per turn across all 8 user prompts and all 8 agent replies (`50%` prose / `50%` code-mixed).
   - Compares **3 architectures** on two frontier pricing tiers (with standard 90% cached-input discount):
     - **Mid-tier frontier (`$3 / $15` per 1M, cached input `$0.30`)** — Claude Sonnet / GPT-6.2 Sol class.
     - **Flagship frontier (`$10 / $50` per 1M, cached input `$1.00`)** — Claude Opus / GPT-6 Astra class.
   - Compares **$0 free translators** (OpenRouter `:free`, OrcaRouter `-free`, Groq, Google AI free tier) AND **paid translator** (`gemini-3.1-flash-lite` at `$0.25 / $1.50` per 1M, including ~220 system-prompt tokens per translation call × 20 calls).

---

## 2. Live Execution Quality & Integrity

| Metric | Measured Result |
| :--- | :--- |
| Live translations completed | **32 / 32** (`16` user prompts + `16` agent replies) |
| Protected code / path / flag literals preserved verbatim | **82 / 82 (`100.0%`)** |
| Median translation latency | **2.99 s** (`0.86–2.07 s` on Groq / OrcaRouter; `2.07–8.77 s` on OpenRouter free) |
| Live translator spend during benchmark | **$0.00** (100% free tier models) |

---

## 3. Exact Token Ratios Before vs. After Translation

### Russian (`RU` ↔ `EN`)

| Tokenizer | Slice | Native `RU` | Translated `EN` | Native / EN Ratio | Token Reduction |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **`cl100k_base`** *(100k BPE)* | User prompts — Prose (`n=4`) | 494 | 209 | **2.37×** | **-57.7%** |
| **`cl100k_base`** *(100k BPE)* | User prompts — Code-mixed (`n=4`) | 514 | 353 | **1.48×** | **-32.4%** |
| **`cl100k_base`** *(100k BPE)* | **User prompts — All (`n=8`)** | **1,008** | **562** | **1.79×** | **-44.2%** |
| **`cl100k_base`** *(100k BPE)* | Agent replies — Prose (`n=4`) | 991 | 338 | **2.93×** | **-65.9%** |
| **`cl100k_base`** *(100k BPE)* | Agent replies — Code-mixed (`n=4`) | 698 | 408 | **1.70×** | **-41.1%** |
| **`cl100k_base`** *(100k BPE)* | **Agent replies — All (`n=8`)** | **1,689** | **746** | **2.26×** | **-55.8%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | User prompts — Prose (`n=4`) | 296 | 211 | **1.40×** | **-28.7%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | User prompts — Code-mixed (`n=4`) | 404 | 356 | **1.14×** | **-12.6%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | **User prompts — All (`n=8`)** | **700** | **567** | **1.23×** | **-19.0%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | Agent replies — Prose (`n=4`) | 576 | 341 | **1.69×** | **-40.8%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | Agent replies — Code-mixed (`n=4`) | 530 | 412 | **1.28×** | **-22.1%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | **Agent replies — All (`n=8`)** | **1,106** | **753** | **1.47×** | **-31.9%** |
| **Gemini `:countTokens`** *(256k SP)* | **User prompts — All (`n=8`)** | **746** | **614** | **1.21×** | **-17.7%** |
| **Gemini `:countTokens`** *(256k SP)* | **Agent replies — All (`n=8`)** | **1,141** | **818** | **1.39×** | **-28.3%** |

### Chinese (`ZH` ↔ `EN`)

| Tokenizer | Slice | Native `ZH` | Translated `EN` | Native / EN Ratio | Token Reduction |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **`cl100k_base`** *(100k BPE)* | User prompts — Prose (`n=4`) | 396 | 224 | **1.77×** | **-43.4%** |
| **`cl100k_base`** *(100k BPE)* | User prompts — Code-mixed (`n=4`) | 497 | 378 | **1.31×** | **-23.4%** |
| **`cl100k_base`** *(100k BPE)* | **User prompts — All (`n=8`)** | **893** | **602** | **1.48×** | **-32.6%** |
| **`cl100k_base`** *(100k BPE)* | Agent replies — Prose (`n=4`) | 674 | 338 | **1.99×** | **-49.6%** |
| **`cl100k_base`** *(100k BPE)* | Agent replies — Code-mixed (`n=4`) | 576 | 408 | **1.41×** | **-29.2%** |
| **`cl100k_base`** *(100k BPE)* | **Agent replies — All (`n=8`)** | **1,250** | **746** | **1.68×** | **-40.3%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | User prompts — Prose (`n=4`) | 279 | 226 | **1.23×** | **-19.0%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | User prompts — Code-mixed (`n=4`) | 412 | 379 | **1.09×** | **-7.9%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | **User prompts — All (`n=8`)** | **691** | **605** | **1.14×** | **-12.4%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | Agent replies — Prose (`n=4`) | 471 | 341 | **1.38×** | **-27.6%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | Agent replies — Code-mixed (`n=4`) | 494 | 412 | **1.20×** | **-16.5%** |
| **`o200k_base`** *(200k BPE · Codex/GPT-5/6)* | **Agent replies — All (`n=8`)** | **965** | **753** | **1.28×** | **-22.0%** |
| **Gemini `:countTokens`** *(256k SP)* | **User prompts — All (`n=8`)** | **642** | **655** | **0.98×** | **+2.0%** *(no user-side saving)* |
| **Gemini `:countTokens`** *(256k SP)* | **Agent replies — All (`n=8`)** | **916** | **818** | **1.12×** | **-10.7%** |

---

## 4. 10-Turn Coding Session Cost & Why Prompt-Cache Preservation Matters

Each row models a 10-turn mixed session (`50%` prose turns + `50%` code-mixed turns, `3,000`-token English system/repo prefix, 90% cached-input discount):

| Language & Tokenizer | Main Model Tier | Native (No Translator) | Naive Translator *(breaks cache)* | AgentLingua *(Free translator)* | AgentLingua *(Paid Flash-Lite)* |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **`RU` · `cl100k_base`** | Mid-tier (`$3 / $15`) | $0.0571 | $0.0553 (`-3.2%`) | **$0.0354 (`-38.0%`)** | **$0.0413 (`-27.7%`)** |
| **`RU` · `cl100k_base`** | Flagship (`$10 / $50`) | $0.1903 | $0.1842 (`-3.2%`) | **$0.1180 (`-38.0%`)** | **$0.1239 (`-34.9%`)** |
| **`RU` · `o200k_base`** | Mid-tier (`$3 / $15`) | $0.0435 | $0.0556 (**`+27.8%` worse**) | **$0.0356 (`-18.2%`)** | **$0.0403 (`-7.5%`)** |
| **`RU` · `o200k_base`** | Flagship (`$10 / $50`) | $0.1450 | $0.1854 (**`+27.8%` worse**) | **$0.1186 (`-18.2%`)** | **$0.1233 (`-15.0%`)** |
| **`RU` · Gemini `:countTokens`** | Mid-tier (`$3 / $15`) | $0.0445 | $0.0589 (**`+32.4%` worse**) | **$0.0372 (`-16.5%`)** | **$0.0420 (`-5.5%`)** |
| **`RU` · Gemini `:countTokens`** | Flagship (`$10 / $50`) | $0.1483 | $0.1963 (**`+32.4%` worse**) | **$0.1239 (`-16.5%`)** | **$0.1287 (`-13.2%`)** |
| **`ZH` · `cl100k_base`** | Mid-tier (`$3 / $15`) | $0.0475 | $0.0561 (**`+18.1%` worse**) | **$0.0356 (`-25.0%`)** | **$0.0407 (`-14.3%`)** |
| **`ZH` · `cl100k_base`** | Flagship (`$10 / $50`) | $0.1583 | $0.1870 (**`+18.1%` worse**) | **$0.1187 (`-25.0%`)** | **$0.1238 (`-21.8%`)** |
| **`ZH` · `o200k_base`** | Mid-tier (`$3 / $15`) | $0.0406 | $0.0564 (**`+39.0%` worse**) | **$0.0358 (`-11.8%`)** | **$0.0403 (`-0.8%`)** |
| **`ZH` · `o200k_base`** | Flagship (`$10 / $50`) | $0.1353 | $0.1880 (**`+39.0%` worse**) | **$0.1193 (`-11.8%`)** | **$0.1238 (`-8.5%`)** |
| **`ZH` · Gemini `:countTokens`** | Mid-tier (`$3 / $15`) | $0.0393 | $0.0598 (**`+52.0%` worse**) | **$0.0374 (`-4.9%`)** | $0.0419 (`+6.5%` net cost) |
| **`ZH` · Gemini `:countTokens`** | Flagship (`$10 / $50`) | $0.1310 | $0.1992 (**`+52.0%` worse**) | **$0.1246 (`-4.9%`)** | **$0.1291 (`-1.5%`)** |

**Key takeaway:** On modern 200k/256k tokenizers, a **naive translator that breaks prompt caching makes every 10-turn session 18%–52% MORE expensive than not translating at all**. Restoring exact byte-identical original English history is what turns translation into real net savings (**16.5%–38.0% on Russian** and **11.8%–25.0% on Chinese** on BPE models with free translators).

---

## 5. Honest Limitations & When Savings Are Smaller

- **Code-heavy turns shrink less:** Protected code blocks, file paths, and identifiers are passed verbatim and do not compress. In our corpus, Russian prose replies shrink by **-40.8% to -65.9%**, while code-mixed replies shrink by **-22.1% to -41.1%**.
- **Chinese on Gemini 256k SentencePiece:** Gemini's 256k vocabulary tokenizes Chinese almost as densely as English (`0.98×` on user prompts, `1.12×` on replies). For Chinese on Gemini specifically, AgentLingua saves ~**4.9%** with a free translator and is **not cost-positive** if you pay for a translator on a mid-tier model (`+6.5%`).
- **Paid translators vs. cheap main models:** If your main coding model already costs `< $1/1M`, paying `$0.25/$1.50` for translation eats the margin — use a `$0` free-tier route (Google AI free tier, Groq, OrcaRouter `-free`, OpenRouter `:free`, or local Ollama/LM Studio).
- **Latency trade-off:** Translation adds ~`0.9–3.0 s` per turn (mitigated by the 30-day local cache on repeated prompts/messages).

---

## 6. Reproduce This Benchmark Yourself

```powershell
# Recompute every table from the saved raw JSON (zero API keys, < 1 second)
node scripts/benchmark-tokens.mjs --offline

# Re-run all 32 live translations through your local AgentLingua daemon
node scripts/benchmark-tokens.mjs --live
```
