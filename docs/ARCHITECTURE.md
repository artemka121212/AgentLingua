# Architecture & Working Principle

## 1. Core Idea: 100% English Context + Prompt Cache Preservation

Frontier models (GPT-6.2/6.1, Gemini 4, Claude) tokenize English roughly **1.8–2.0x more compactly** than Russian/Cyrillic in BPE (`o200k_base`) and reason more reliably in English. Asking the main model to "translate internally" wastes frontier output tokens or breaks Prompt Caching with bilingual prefixes.

TRA Translator solves this in two layers:

1. **Cheap, Fast Translator Model (`gemini-3.5-flash-lite`):**
   - Standard API-equivalent rate: **$0.30 / 1M input**, **$2.50 / 1M output** (`supportsReasoning: false`, zero thinking-token overhead, ~1–2.5s latency).
   - Paying fractions of a cent on Flash-Lite saves 10–40x more on frontier input/output tokens and keeps conversation prefixes 100% English for **90–95% Prompt Cache discounts**.
2. **Strict Context Neutrality & Stealth Scrubbing:**
   - The main frontier LLM never sees Russian prose, bridge markers, or translator tool leakage.
   - `translateRequestInput()` and peer protocol rewriters (`src/core/translator.mjs`) strip bridge footers, restore prior assistant turns **1:1 to their exact cached English text** (`translator-state.json`) for byte-identical Prompt Cache prefixes, and enforce a **fail-closed `HTTP 502` guard** (`bridge_neutrality_guard`) whenever translation fails on outbound non-English prose.

---

## 2. Structural Protection (`protect()` / `restore()`)

Before sending text to the translator model, `protect()` (`src/core/translator.mjs`) locks non-prose literals inside immutable salted placeholders (`__CT_<12-hex>_<index>__`):

- Fenced code blocks (`` ```...``` `` and `~~~...~~~`) — with optional comment-only translation when converting `-> en`
- Indented code blocks and CLI shell command lines
- Markdown table alignment separators (`| :--- | :---: |`)
- LaTeX math (`\[...\]`, `$$...$$`, `\(...\)`)
- Inline backticks (`` `...` ``)
- Special tags: `<oai-mem-citation>`, `<heartbeat>`, `<codex_automation_message>`, `<plugin-card>`, and `<agent-embed>`
- URLs & special URIs (`https://`, `file://`, `customization://`, `sidecar://`, `conversation://`, `plugin://`), file paths, emails, and machine identifiers (`snake_case`, multi-hyphen kebab-case, `--flags`)

`restore(..., true)` validates **1:1 placeholder integrity** (every placeholder present once, zero fabricated markers) and script verification (`hasTargetLanguage()`), retrying automatically on transient errors.

---

## 3. Client Architectures: Multi-Client HTTP Proxy vs. Google Antigravity

### A. HTTP-Proxied Clients (`src/bridge.mjs`)
- **ChatGPT / Codex Desktop & CLI (`0.180+`, `/v1/responses`):**
  - Full input translation (`RU → EN`), **surgical line-level system-context sanitization** (preserves 99%+ of English `AGENTS.md` / `<skills_instructions>` byte-for-byte for 95% OpenAI Prompt Cache hits), and 1:1 cached EN assistant restoration.
  - **Progressive pipelined SSE reply translation:** translates completed top-level paragraphs in parallel while upstream OpenAI is still streaming, emits incremental `output_text.delta` events with continuous 4s keepalives, suppresses footer badges on intermediate `phase: "commentary"` bubbles, and caches the full combined EN ↔ Native pair for Turn 2 Prompt Cache restoration.
  - **Shared Quota-Aware Failover (`src/core/route-health.mjs`):** inspects HTTP `Retry-After`, Groq/OpenAI `x-ratelimit-reset-*` / `x-ratelimit-remaining-*`, and RPD/TPM error bodies to place exhausted routes into automatic cooldown and switch immediately (`0 ms` retry penalty) to the next healthy backup provider across `fallbackRoutes`.
  - Localizes `request_user_input` questions, preserves Orca Swarm dispatches, and returns `426 Upgrade Required` on WebSocket upgrade probes for instant HTTP SSE fallback.
- **Grok CLI (`/grok/v1` + `/xai/v1`):** Rewrites `/models` `base_url`, handles both array and string `body.input`.
- **Anthropic Claude Code (`/anthropic/v1/messages`):** Preserves thinking blocks + cryptographic `signature` deltas, translates `text` and `AskUserQuestion` payloads.
- **Kimi Code & OpenCode (`/upstream/<host>/...`):** Proxies OpenAI-compatible Chat Completions streams while keeping reasoning blocks untouched.

### B. Google Antigravity (IDE, 2.0, `agy`) — Hooks (`native`, default) & Native CDP (`cdp_native`)
Antigravity runs inference natively via Google rather than through a local `/v1/responses` `base_url`. Integration supports three modes via `install-antigravity --mode <native|translate|cdp_native>` (`plugins/tra-translator/` + `src/native/`):

1. **Hook + Sidecar Modes (`antigravityOutputMode`: `"native"` default, or `"translate"`)**:
   - Files written: `plugins/tra-translator/plugin.json`, `hooks.json` (`SessionStart`, `PreInvocation`, `PreToolUse`, `PostInvocation`), `rules/AGENTS.md`, managed `~/.gemini/GEMINI.md` block, and `sidecars/tra_dashboard/*`.
   - `PreInvocation` injects `[ENGLISH PROMPT SUMMARY]`, `PreToolUse` localizes `ask_question`, and in `"translate"` mode `tra_dashboard` (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`) mirrors `PLANNER_RESPONSE` in the target language without polluting the LLM's context window.
2. **Native CDP Mode (`antigravityOutputMode`: `"cdp_native"`, opt-in via `--mode cdp_native`)**:
   - Files written: `plugins/tra-translator/plugin.json`, `hooks.json` (`SessionStart` only), and `sidecars/tra_dashboard/*` (`rules/AGENTS.md` and the managed `~/.gemini/GEMINI.md` block are removed for zero context leak).
   - On `SessionStart`, `src/agy-hook.mjs` starts `src/server.mjs` (`127.0.0.1:24131`) and triggers `nativeReconcile` (`antigravityAutoAttach: true`).
   - `src/native/cdp.mjs` reads `DevToolsActivePort` (Antigravity launched with `--remote-debugging-port=0`), and `src/native/attach.mjs` verifies runtime compatibility (`__JETSKI_LS_CLIENT_DECORATOR__`, `sendUserCascadeMessage`, `streamAgentStateUpdates`, `StepSchema` codec), injects `bootstrap.mjs` + `footers.js` + `adapter.js`, and binds `__AGT_BINDING__` so only text crosses between the renderer and Node.
   - **In-place translation:** `adapter.js` intercepts outgoing `sendUserCascadeMessage` (`Native → EN`) while displaying your original native text from `NativeHistoryIndex`, and translates incoming `plannerResponse`, `notifyUser`, and `askQuestion` steps (`EN → Native`) in-place via `handleDisplayBatch` + `__AGT_PUSH__` (`CdpPushBatcher`), guarded by `TranslatorCircuitBreaker` and `FailureCooldownCache`.

---

## 4. Quota-Aware Failover Cascade, 30-Day Cache & Backends

- **Unified Multi-Tier Failover (`src/core/route-health.mjs`, `src/core/translator.mjs`, `src/bridge.mjs`):**
  1. **Primary + Pool Rotation:** Header-aware `RouteHealthManager` tracks `Retry-After`, Groq/OpenAI `x-ratelimit-*`, proactive 0-remaining cooldowns, Google `retryDelay`, EWMA latency demotion, and slow-model filtering across multi-key Google AI (`apiKeys`) and fast Groq pools (`qwen/qwen3.8-27b`, `openai/gpt-oss-120b`, `openai/gpt-oss-20b`).
  2. **Explicit `fallbackRoutes` (+ opt-in `autoFallback`):** User-ordered multi-provider chain configured directly in the Dashboard UI (`0 ms` skip over cooling routes; automatic addition of extra saved providers is opt-in via `autoFallback: true`).
  3. **Tier-2 Google AI Pool Cascade:** Automatic fallback to any healthy Google AI keys (DPAPI/AES encrypted or env) when the primary provider suffers rate limits or outages.
  4. **Tier-3 Codex Backend (`gpt-6-luna`, Zero Key):** Final safety net via `chatgpt.com/backend-api/codex/responses` using `~/.codex/auth.json` (`effort: "none"`, escalating to `"low"` on validation retry).
- **Debounced 30-Day Persistent Global Cache & In-Flight Deduplication:** `translation-cache.json` stores up to 3,000 validated LRU entries (`<= 24 KB` each) with debounced burst flushes (`0 ms` / `0 tokens` on repeated prose), while `inFlightTranslations` deduplicates concurrent identical calls.
- **Direct Antigravity Cloud Code OAuth & Encrypted Custom Endpoints:** `src/core/antigravity-direct.mjs` authenticates via Google OAuth2 PKCE, and provider/backup keys are stored encrypted via Windows DPAPI (`Credential.ps1`) or AES-256-GCM.
- **`/raw/*` Bypass & Smart `codex_exec` Guard:** Prefixing any proxy route with `/raw` (e.g., `/raw/v1/responses`), passing `x-agentlingua-bypass: 1`, `originator: orca_*`, or pure-English headless `codex exec` runs forwards verbatim without translation, while human non-English `codex exec` prompts still translate cleanly.

---

## 5. Honest Token Economics v2 (`src/core/economics.mjs`)

Token savings are calculated strictly on **translatable dialogue tokens** (`dialogueEnTokens`), never multiplying English system prompts, schemas, or codebase tool outputs:

- `K_ratio = tokenize(History_native) / tokenize(History_en)` (applied only to translatable user/assistant prose)
- `Cost_actual = (In_uncached * P_in) + (In_cached * P_cached) + (Out_en * P_out) + Cost_translator`
- `Cost_virtual = (Virtual_uncached * P_in) + (Virtual_cached * P_cached) + (Virtual_out * P_out)`
- `Net_saved = Cost_virtual - Cost_actual`
- Legacy entries in `token-economics.json` are automatically migrated to `formulaVersion: 2` on load.
