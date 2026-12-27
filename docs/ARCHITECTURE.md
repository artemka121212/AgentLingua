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
- **ChatGPT / Codex Desktop & CLI (`/v1/responses`):** Full input translation, cached EN assistant restoration, SSE/JSON reply translation, `request_user_input` question localization, and Orca Swarm dispatch preservation.
- **Grok CLI (`/grok/v1` + `/xai/v1`):** Rewrites `/models` `base_url`, handles both array and string `body.input`.
- **Anthropic Claude Code (`/anthropic/v1/messages`):** Preserves thinking blocks + cryptographic `signature` deltas, translates `text` and `AskUserQuestion` payloads.
- **Kimi Code & OpenCode (`/upstream/<host>/...`):** Proxies OpenAI-compatible Chat Completions streams while keeping reasoning blocks untouched.

### B. Google Antigravity (IDE, 2.0, `agy`) — Native CDP (`cdp_native`) + Hooks
Antigravity runs inference natively via Google rather than through a local `/v1/responses` `base_url`. Integration uses two complementary mechanisms (`plugins/tra-translator/` + `src/native/`):

1. **Native CDP Mode (`antigravityOutputMode`: `"cdp_native"`, default)**:
   - On `SessionStart`, `src/agy-hook.mjs` starts `src/server.mjs` (`127.0.0.1:24131`) and triggers `nativeReconcile` (`antigravityAutoAttach: true`).
   - `src/native/cdp.mjs` reads `DevToolsActivePort` (Antigravity launched with `--remote-debugging-port=0`), and `src/native/attach.mjs` verifies runtime compatibility (`__JETSKI_LS_CLIENT_DECORATOR__`, `sendUserCascadeMessage`, `streamAgentStateUpdates`, `StepSchema` codec), injects `bootstrap.mjs` + `footers.js` + `adapter.js`, and binds `__AGT_BINDING__` so only text crosses between the renderer and Node.
   - **In-place translation:** `adapter.js` intercepts outgoing `sendUserCascadeMessage` (`Native → EN` via `gemini-3.1-flash-lite`) while displaying your original native text from `NativeHistoryIndex`, and translates incoming `plannerResponse`, `notifyUser`, and `askQuestion` steps (`EN → Native`) in-place via `handleDisplayBatch` + `__AGT_PUSH__` (`CdpPushBatcher`), guarded by `TranslatorCircuitBreaker` and `FailureCooldownCache`.
2. **Legacy Hook + Sidecar Modes (`"native"` / `"translate"`)**:
   - `PreInvocation` injects `[ENGLISH PROMPT SUMMARY]`, `PreToolUse` localizes `ask_question`, and `tra_dashboard` (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`) optionally mirrors `PLANNER_RESPONSE` in Russian (`"translate"` mode) without polluting the LLM's context window.

---

## 4. 3-Tier Reliability Cascade, 30-Day Cache & Backends

- **3-Tier Failover Cascade (`src/core/translator.mjs`, `src/bridge.mjs`):**
  1. **Tier 1 (Primary Provider + Pool Rotation):** Groq rotates fast models (`openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b`); Google AI rotates fast non-thinking Gemini models across all configured API keys with EWMA latency demotion and per-`(key, model)` HTTP 429/5xx cooldowns.
  2. **Tier 2 (Google AI Free-Key Pool):** Automatic fallback to any saved non-cooled Google AI keys (`providerKeys`, `customApiKey2`, `GEMINI_API_KEY`) if the primary provider suffers rate limits or outages.
  3. **Tier 3 (Codex Backend `gpt-6-luna`):** Final zero-key safety net via `chatgpt.com/backend-api/codex/responses` using `~/.codex/auth.json` (`effort: "none"`).
- **30-Day Persistent Global Cache & In-Flight Deduplication:** `translation-cache.json` stores up to 3,000 LRU entries across all threads (0 ms / 0 tokens on repeated prose), while `inFlightTranslations` deduplicates concurrent identical requests.
- **Direct Antigravity Cloud Code OAuth & Custom Endpoints:** `src/core/antigravity-direct.mjs` authenticates independently with Google OAuth2 PKCE (`<tra-root>/.local/antigravity-auth.json`), and any OpenAI/OmniRoute/Anthropic provider can be stored encrypted via DPAPI (`Credential.ps1`) or AES-256-GCM.
- **`/raw/*` Bypass:** Prefixing any proxy route with `/raw` (e.g., `/raw/v1/responses`) or sending `x-agentlingua-bypass: 1` forwards requests verbatim without translation.

---

## 5. Honest Token Economics v2 (`src/core/economics.mjs`)

Token savings are calculated strictly on **translatable dialogue tokens** (`dialogueEnTokens`), never multiplying English system prompts, schemas, or codebase tool outputs:

- `K_ratio = tokenize(History_native) / tokenize(History_en)` (applied only to translatable user/assistant prose)
- `Cost_actual = (In_uncached * P_in) + (In_cached * P_cached) + (Out_en * P_out) + Cost_translator`
- `Cost_virtual = (Virtual_uncached * P_in) + (Virtual_cached * P_cached) + (Virtual_out * P_out)`
- `Net_saved = Cost_virtual - Cost_actual`
- Legacy entries in `token-economics.json` are automatically migrated to `formulaVersion: 2` on load.
