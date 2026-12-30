<p align="center">
  <img src="assets/hero-banner.jpg" alt="AgentLingua — Native Language to 100% English Context Bridge" width="100%" />
</p>

<p align="center">
  <strong>English</strong> | <a href="README.ru.md">Русский</a> | <a href="README.zh.md">中文</a>
</p>

# AgentLingua (`v1.3.2`)

**Write and read in your native language while AI coding agents think in 100% English — without breaking prompt caching.** A naive translation proxy mutates conversation history and kills the 90% cached-input discount (making 10-turn sessions **18–52% more expensive** in our benchmark). AgentLingua restores every prior reply to its exact byte-identical original English so prompt caching stays intact, while cutting BPE token usage and keeping code/paths untouched. Runs 100% locally with zero `npm` dependencies (**Node.js 24+**).

## Reproducible Benchmark (Real Tokenizers, Live Runs)

Measured on **32 live translations** (16 RU/ZH prompts + 16 EN agent replies, 50% prose / 50% code-mixed) using official `tiktoken` (`cl100k_base`, `o200k_base`) and Google Gemini `:countTokens` — **82/82 (`100%`) protected code/path literals preserved**, **$0.00** translator spend on free routes.

| Language & Tokenizer | User Prompts *(Native → EN)* | Agent Replies *(Native → EN)* | 10-Turn Session: Naive *(broken cache)* | 10-Turn Session: AgentLingua *(Free tr.)* | 10-Turn Session: AgentLingua *(Paid Flash-Lite)* |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`RU` · `cl100k_base`** *(100k BPE · Claude/GPT-4 class)* | 1,008 → 562 (**1.79×**, -44.2%) | 1,689 → 746 (**2.26×**, -55.8%) | -3.2% *(cache loss wipes savings)* | **-38.0%** | **-27.7% to -34.9%** |
| **`RU` · `o200k_base`** *(200k BPE · GPT-5/6 / Codex)* | 700 → 567 (**1.23×**, -19.0%) | 1,106 → 753 (**1.47×**, -31.9%) | **+27.8% worse** | **-18.2%** | **-7.5% to -15.0%** |
| **`RU` · Gemini `:countTokens`** *(256k SP)* | 746 → 614 (**1.21×**, -17.7%) | 1,141 → 818 (**1.39×**, -28.3%) | **+32.4% worse** | **-16.5%** | **-5.5% to -13.2%** |
| **`ZH` · `cl100k_base`** *(100k BPE · Claude/GPT-4 class)* | 893 → 602 (**1.48×**, -32.6%) | 1,250 → 746 (**1.68×**, -40.3%) | **+18.1% worse** | **-25.0%** | **-14.3% to -21.8%** |
| **`ZH` · `o200k_base`** *(200k BPE · GPT-5/6 / Codex)* | 691 → 605 (**1.14×**, -12.4%) | 965 → 753 (**1.28×**, -22.0%) | **+39.0% worse** | **-11.8%** | **-0.8% to -8.5%** |
| **`ZH` · Gemini `:countTokens`** *(256k SP)* | 642 → 655 (**0.98×**, +2.0%) | 916 → 818 (**1.12×**, -10.7%) | **+52.0% worse** | **-4.9%** | +6.5% to -1.5% *(use free tr.)* |

*10-turn session ranges show mid-tier (`$3/$15`) to flagship (`$10/$50`) frontier pricing with 90% cached-input discount and a 3,000-token English system prefix. Full methodology, prose vs. code-mixed splits, caveats, and raw JSON live in [docs/BENCHMARK.md](docs/BENCHMARK.md) (`node scripts/benchmark-tokens.mjs --offline` or `--live`).*

## Why Use It

- **Prompt-cache preservation + 30-day local cache:** Restores previous replies verbatim in original English so 90% cached-input discounts survive across long threads, and caches repeated translations locally for 30 days (`$0`, `<10 ms`).
- **Fail-closed & untouched code:** Code blocks, file paths, links, identifiers, and tool payloads are masked before translation and verified on restore; if translation fails, outbound requests are blocked so native text never leaks into the model context.
- **Built-in Free Tier Provider Pool & billing guard:** One-click presets with direct key links for 8 free-tier providers (**Google AI Studio**, **Groq**, **OrcaRouter**, **Vaaya AI**, **OpenRouter `:free`**, **Cloudflare Workers AI**, **Cohere Trial**, **Numes**) plus local Ollama/LM Studio and zero-key Codex — and multi-model routers skip paid models by default unless you opt in.
- **Private, update-aware & reversible:** Runs locally (`127.0.0.1`), encrypts API keys on disk (DPAPI / AES-256-GCM), includes native PC GitHub update notifications (`node src/cli.mjs update`), and rolls back every config with one command.

## Works With & Tested Versions

- **AI Agents & Models:** **OpenAI Codex** (tested on `0.167+` Desktop & CLI), **Anthropic Claude Code**, **Google Antigravity** (CDP tested on `2.43.1`, plus `agy` CLI), **Grok CLI**, **Kimi Code**, **OpenCode**, and any OpenAI- or Anthropic-compatible API.
- **How It Works:** Runs locally on your PC, intercepts each prompt before it reaches the model, translates it into clean English (leaving code untouched), and translates replies back into your language — transparently through a local proxy or directly inside the chat UI.
- Technical integration details and per-client flags live in [AGENT_SETUP.md](AGENT_SETUP.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

| Control Panel | Token & Cost Savings | Fast Model Picker |
| :---: | :---: | :---: |
| ![Control Panel](assets/ui-dashboard.png) | ![Token & Cost Savings](assets/ui-economics.png) | ![Fast Model Picker](assets/ui-models.png) |

## Quick Start

```powershell
# 1. Start and open the control panel (http://127.0.0.1:24131/)
node src/cli.mjs panel

# 2. Connect all detected agents + Windows autostart
node src/cli.mjs install-all
# Or connect Antigravity in zero-leak in-place mode:
node src/cli.mjs install-antigravity --mode cdp_native --configure-shortcuts

# 3. Optional: enable hands-free automatic switching across all configured providers
node src/cli.mjs auto-fallback on

# 4. Full rollback at any time
node src/cli.mjs uninstall-all   # or .\Rollback.cmd
```

## Docs & License

[docs/BENCHMARK.md](docs/BENCHMARK.md) | [AGENT_SETUP.md](AGENT_SETUP.md) | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | [docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md](docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md) | [docs/ANTIGRAVITY_AND_CHATGPT.md](docs/ANTIGRAVITY_AND_CHATGPT.md) | [MIT License](LICENSE)
