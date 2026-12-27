<p align="center">
  <img src="assets/hero-banner.jpg" alt="AgentLingua — Native Language to 100% English Context Bridge" width="100%" />
</p>

# AgentLingua (`TRA Translator v1.1.0`)

**Bidirectional Native Language ↔ `100% English Context` Proxy, 3-Tier Failover Cascade, 30-Day Global Cache, Provider/CLI Wizard, Price/Quality Model Recommender, and Token Economics Suite for AI Coding Agents.**

AgentLingua keeps frontier coding models thinking, calling tools, and caching conversation prefixes in pure **English** (cutting Cyrillic/non-Latin dialogue BPE tokens by **~1.4x–2.5x** while keeping prompt cache hit rates high), while translating prompts, interactive questions, and responses seamlessly via **Groq fast rotation**, **Google AI multi-key pool (`gemini-3.1-flash-lite`)**, **Codex Backend (`gpt-6-luna`, zero key)**, **Native PC CLIs**, or any connected API provider.

---

## Visual Overview

<p align="center">
  <img src="assets/architecture-infographic.jpg" alt="100% English Context + 95% Prompt Cache Preservation" width="100%" />
</p>

### Control Panel Screenshots

| Translator & CDP Native Bridge | Token Economics & Cache Analytics | Model Catalog & Picker |
| :---: | :---: | :---: |
| ![Translator Dashboard](assets/ui-dashboard.png) | ![Token Economics](assets/ui-economics.png) | ![Translator Models](assets/ui-models.png) |

---

## Key Capabilities

### 1. Six Supported Clients (`127.0.0.1:24131`)
| Client | Integration Method | Input (`Native → EN`) | Output (`EN → Native`) | Neutrality / Fail-Closed Guard |
| :--- | :--- | :--- | :--- | :--- |
| **Google Antigravity** (IDE, 2.0, `agy`) | **Native CDP (`cdp_native`, default)** via `DevToolsActivePort` + `Runtime.addBinding`, or Hooks + Sidecar (`tra_dashboard`) | Renderer intercepts `sendUserCascadeMessage` (`Native → EN`) & restores user bubble to native text | Translates `plannerResponse`, `notifyUser`, `askQuestion` in-place in the native chat UI (`EN → Native`) | `NativeHistoryIndex` 1:1 EN restore, `TranslatorCircuitBreaker`, & dynamic `AGENTS.md` / `GEMINI.md` |
| **OpenAI ChatGPT / Codex** (Desktop & CLI `0.167+`) | `openai_base_url = http://127.0.0.1:24131/v1` | Rewrites `/v1/responses` + 1:1 EN history restore | Rewrites SSE streams & JSON replies + `426 Upgrade Required` WebSocket SSE fallback | Fail-closed `502` guard |
| **Grok CLI / xAI** | `cli_chat_proxy_base_url` → `/grok/v1` | Translates `Responses` (string & array `input`) | Rewrites `/grok/v1/models` + SSE/JSON replies | Fail-closed `502` guard |
| **Anthropic Claude Code** | `ANTHROPIC_BASE_URL` → `/anthropic` | Translates `/v1/messages` + `AskUserQuestion` | Preserves thinking `signature`, streams native SSE/JSON | Fail-closed `502` guard |
| **Kimi Code** | `base_url` → `/upstream/<host>/...` | Translates `/v1/chat/completions` | Streams translated `delta.content` while keeping `reasoning_content` EN | Fail-closed `502` guard |
| **OpenCode** | `provider.*.options.baseURL` → `/upstream/...` | Translates OpenAI-compatible payloads | Rewrites SSE/JSON replies | Fail-closed `502` guard |

---

### 2. Provider Setup Wizard, 3-Tier Reliability Cascade & Model Recommender
- **Cloud API Presets (`🌐 Облачные API` / `Cloud APIs`):**
  - **Groq Cloud (`groq`):** Ultra-fast open-model rotation (`openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`) with automatic failover.
  - **Google AI Studio (`google_ai`):** Direct Gemini API `/v1beta` with **dual/multi-key rotation**, EWMA latency tracking, per-`(key, model)` HTTP 429/5xx cooldowns, slow/thinking-model filtering, and `/v1beta/models?pageSize=100` catalog discovery.
  - **OpenAI (`responses`)**, **Anthropic (`anthropic`)**, **OpenRouter**, **DeepSeek**, **xAI**, and **Custom OpenAI-Compatible** endpoints.
- **Native PC CLIs, Codex Backend & Local Servers (`🖥 Нативные CLI и локальные серверы`):**
  - **Codex Backend (`codex_backend`):** Direct `gpt-6-luna` / `gpt-5.6-luna` via `~/.codex/auth.json` with zero API key needed.
  - Auto-scans installed binaries (`gemini`, `claude`, `codex`, `lms`, `ollama`) and probes local ports (`LM Studio :1234`, `Ollama :11434`, `OmniRoute :20128`, `Antigravity Direct OAuth`).
  - `native_cli` mode pipes translation prompts via `stdin` with proxy env vars stripped and `TRA_DISABLE_HOOK=1` to prevent recursive loopback calls.
- **3-Tier Reliability Cascade & 30-Day Global Cache:**
  - Automatically fails over **Tier 1 (Primary + pool rotation) → Tier 2 (Google AI fallback keys) → Tier 3 (Codex `gpt-6-luna`)** so transient rate limits never break a session, with per-provider key retention (`providerKeys`).
  - **30-day persistent LRU cache (`translation-cache.json`, up to 3,000 entries)** + **in-flight request deduplication** eliminate duplicate translation latency & tokens across threads (`node src/cli.mjs clear-cache`).
  - **`/raw/*` Bypass & Autonomous Agent Guard:** Requests to `/raw/...`, headers (`x-agentlingua-bypass: 1`, `originator: orca_*`), or Orca worker dispatches pass through untranslated with zero overhead.
- **Smart Price/Quality Recommender (`🏆 Test & Pick Best`):**
  - Scores eligible models using 2026 tariffs + translation-fitness weights (preferring `gemini-3.1-flash-lite`, `gpt-6-luna`, `claude-haiku-5-5`, etc. over expensive flagship reasoning models).
  - Runs live translation probes with latency measurement (`ms`) and verbatim code/identifier preservation checks, disqualifying offline models and letting you apply the winner in one click.

---

### 3. Potential Economic Impact
- **1.4x–2.5x Dialogue Token Compression:** Non-Latin / Cyrillic prose consumes roughly **1.4x–2.5x** more BPE tokens (`o200k_base` / `cl100k_base`) than equivalent English. Keeping the model's context 100% English cuts dialogue input/output tokens proportionally.
- **90%–95% Prompt Cache Discounts Preserved:** Prior assistant turns are restored **1:1** to their exact cached English text (`NativeHistoryIndex` / `translator-state.json`), preventing bilingual prefix invalidation so cached reads stay at **5%–10%** of uncached input rates (e.g., `$0.10/1M` vs `$2.00/1M` on `gpt-6.2-sol`, `$0.40/1M` vs `$8.00/1M` on `gpt-6.2-astra`, `$0.15/1M` vs `$3.00/1M` on `gemini-4-neon`, `$0.20/1M` vs `$4.00/1M` on `claude-opus-5-5`).
- **10x–40x Cost Asymmetry:** Offloading translation to `gemini-3.1-flash-lite` (`$0.25/1M` in, `$1.50/1M` out) or `gemini-3.5-flash-lite` (`$0.30/1M` in, `$2.50/1M` out) with `effort: "none"` costs **10x–40x less** per token than frontier coding models (`$10–$50/1M` out).
- **Honest Accounting (`formulaVersion: 2`):** Net savings (`Cost_virtual - Cost_actual`) are computed strictly on translatable dialogue tokens—never inflating numbers with English system prompts, tool schemas, or codebase outputs.

---

### 4. Control Panel UI & Token Economics (`formulaVersion: 2`)
- **Trilingual Web & Sidecar UI (`English / Русский / 中文`):** Zero-cache static delivery (`Cache-Control: no-store`), `uiBuildHash` auto-reload inside Electron sidecar WebView, collision-free `--tra-*` CSS variables.
- **Dedicated Cost & Quota Analytics:**
  - **Translator Spend Widget:** Exact token usage, cost, average per translation, and share of a \$10/mo quota (`recordTranslatorCall`).
  - **Token Spend Breakdown:** Uncached Input, Cached Read, Cache Write, Model Output, and Translator overhead for the selected period (`Today`, `Week`, `Month`, `All Time`).
  - **Accurate 2026 Tariffs & Accounting:** `lastUsagePlannerStep` deduplication (no repeated `PLANNER_RESPONSE` double-counting), `toolsTokens` factored into non-translated context, CSV/JSON export, and 5,000-turn retention.
- **Reliability & Security:**
  - API keys encrypted on disk with **Windows DPAPI** (`Credential.ps1`) or AES-256-GCM on POSIX (`0600`).
  - `pruneTranslatorState` bounds state growth, `atomicWrite` includes Windows `EPERM`/`EBUSY` fallback, and `isAutonomousOrcaDispatch` protects `VERDICT:` / `DECISION:` / `Blocked:` lines for autonomous worker flows.

---

## Project Structure

| Path | Role |
| :--- | :--- |
| `src/server.mjs`, `src/bridge.mjs` | Loopback HTTP proxy (`127.0.0.1:24131`), `/api/bridge/action`, WebSocket `426` fast-reject, multi-protocol translation & `502` guard |
| `src/dashboard.mjs`, `Credential.ps1` | Dashboard controller, `/api/action`, `uiBuildHash`, DPAPI/POSIX key codec, preset onboarding & `recommendModels` |
| `src/core/providers.mjs` | Cloud API & Native CLI preset catalog, PC scanner (`detectLocalProviders`), price/quality ranking engine (`recommendBestModels`) |
| `src/core/translator.mjs` | 35+ language detector, `__CT_<hex>_<id>__` masking, 3-tier cascade, Groq & Google AI multi-key/EWMA rotation, `codex_backend`, 30-day LRU cache + in-flight dedup, `pruneTranslatorState`, Orca dispatch guard |
| `src/native/*` | Native CDP (`cdp_native`) bridge: `DevToolsActivePort` discovery, `Runtime.addBinding` IPC, in-place renderer adapter, `NativeHistoryIndex`, priority queue & circuit breaker |
| `src/core/antigravity.mjs`, `src/agy-hook.mjs` | Antigravity plugin installer, `SessionStart` daemon/CDP reconcile, `tra_dashboard` sidecar & transcript hooks |
| `src/core/antigravity-direct.mjs` | Isolated Google Cloud Code PKCE OAuth + SSE client |
| `src/core/economics.mjs`, `src/core/pricing.mjs` | Honest Token Economics v2 engine, `recordTranslatorCall`, and 2026 model pricing table |
| `src/core/protocol.mjs`, `src/core/lib.mjs` | Protocol converters (`responses` / `chat` / `anthropic`), `normalizeURL`, `atomicWrite`, reversible config patch/strip helpers |
| `src/mcp-server.mjs`, `src/cli.mjs` | Optional MCP server (`--with-mcp`), CLI daemon lifecycle & per-client installers |
| `scripts/TranslateHotkey.ps1` | Optional Windows system-tray global hotkey helper (`Ctrl+Alt+E` Native→EN in-place, `Ctrl+Alt+R` EN→Native popup) |
| `ui/index.html`, `ui/renderer.js`, `ui/style.css` | Trilingual Web & Sidecar UI (Live Chat Mirror, Translator, Token Economics, Provider Setup Wizard, Models) |
| `test/*.test.mjs`, `scripts/live-neutrality-audit.mjs` | Automated Node test suite (**28 tests**) + live neutrality probe |

---

## Quick Start

**Prerequisite:** **Node.js 24+** (`node -v` — zero external `npm` dependencies required).

```powershell
# 1. Start the control panel (http://127.0.0.1:24131/)
node src/cli.mjs panel

# 2. Install across Antigravity (stealth mode + sidecar) or all 6 clients + Windows startup
node src/cli.mjs install-antigravity
# OR:
node src/cli.mjs install-all

# 3. Run syntax checks and all 28 automated tests
npm run check
npm test
```

1. Open **Providers & Best Model** (`⚙ Настроить провайдеры`) in the panel.
2. Pick **Google AI Studio (`google_ai`)**, **Native PC CLI** (`gemini` / `claude` / `codex`), or another API preset and enter your key (stored encrypted locally via DPAPI).
3. Click **`🏆 Test & Pick Best (Price/Quality)`** to benchmark candidates and apply the optimal model (e.g., `gemini-3.1-flash-lite`).

---

## Documentation & Rollback

- **[AGENT_SETUP.md](AGENT_SETUP.md)** — Agent bootstrap & migration guide.
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** — Multi-client stealth proxy, `__CT_...__` protection, Sidecar Live Chat, and Token Economics formulas.
- **[docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md](docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md)** — Running directly without OmniRoute.
- **[docs/ANTIGRAVITY_AND_CHATGPT.md](docs/ANTIGRAVITY_AND_CHATGPT.md)** — Combining Antigravity IDE and Codex / CLI clients via `:24131`.
- **Full Windows Rollback:** `.\Rollback.cmd` or `node src/cli.mjs uninstall-all`.

## License

Released under the [MIT License](LICENSE).
