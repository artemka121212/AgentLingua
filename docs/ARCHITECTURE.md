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

### B. Google Antigravity (IDE, 2.0, `agy`) — Stealth Plugin + Hooks + Aux-Pane Sidecar
Antigravity runs inference natively via Google rather than through a local `/v1/responses` `base_url`. Integration therefore uses documented customization mechanisms (`plugins/tra-translator/`):

1. **`SessionStart`**: Auto-starts `src/server.mjs` (`127.0.0.1:24131`).
2. **`PreInvocation`**: Reads `transcript.jsonl` (resolving truncated steps from `transcript_full.jsonl`), ignores internal `SYSTEM` / `[plan review]` steps, translates real `USER_INPUT` `RU -> EN` into `turnFeed` + `TokenEconomicsEngine`, and injects `{ injectSteps: [{ systemMessage: { systemMessage: "[ENGLISH PROMPT SUMMARY]\n..." } }] }` so Antigravity sees the clean English prompt.
3. **`PreToolUse` (`ask_question`)**: Translates interactive questions & options into the user's language via `overwrite.questions` (preserving `(Recommended) ` prefixes).
4. **Output Handling (`antigravityOutputMode`: `"native"` default vs. `"translate"`)**:
   - In **`native`** mode (default), managed rules keep `thinking` and tools 100% **English** while directing the final reply to match the user's original `<USER_REQUEST>` language (Russian) directly in the main chat.
   - In **`translate`** mode (max ~1.9x output savings), rules instruct 100% English output too, and `PostInvocation` translates the English `PLANNER_RESPONSE` `EN -> RU` via `gemini-3.5-flash-lite` into the native Sidecar Live Chat (`tra_dashboard`).
   - Multi-chunk translations (`>3200` chars per chunk) execute per-chunk with bounded concurrency (`2`) to avoid JSON truncation on `max_output_tokens`.
   - **Why `PostInvocation` does NOT inject `metadata.user_markdown`:** Upstream Antigravity (`utils.scrubMessage` in Go protobuf unmarshaling) fails with `type mismatch: cannot convert string to message` when `metadata.user_markdown` is a string, causing hook outputs to be dropped.
   - **Native Sidecar Live Chat Mirror (`tra_dashboard`):** Using `sidecar_sdk` (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`), the IDE's **Extensions → TRA Translator** panel opens directly on the **`💬 Живой чат (RU)`** tab, polls `GET /api/live-chat` (with `etag` caching, transcript read-only backfill, and `POST /api/action` fallback), and renders full formatted GFM Markdown in Russian without polluting the LLM's context window!

---

## 4. Direct Antigravity Cloud Code Backend & OmniRoute Support

- `src/core/antigravity-direct.mjs` authenticates independently with Google OAuth2 PKCE (`<tra-root>/.local/antigravity-auth.json`), discovers Cloud Code `projectId` via `/v1internal:loadCodeAssist`, and calls `v1internal:streamGenerateContent?alt=sse` for `gemini-3.5-flash-lite` **without** `thinkingConfig`.
- Alternatively, users can add any OpenAI/OmniRoute/Anthropic provider (`custom-openai`) in the UI, stored encrypted via DPAPI (`Credential.ps1`) or AES-256-GCM.

---

## 5. Honest Token Economics v2 (`src/core/economics.mjs`)

Token savings are calculated strictly on **translatable dialogue tokens** (`dialogueEnTokens`), never multiplying English system prompts, schemas, or codebase tool outputs:

- `K_ratio = tokenize(History_native) / tokenize(History_en)` (applied only to translatable user/assistant prose)
- `Cost_actual = (In_uncached * P_in) + (In_cached * P_cached) + (Out_en * P_out) + Cost_translator`
- `Cost_virtual = (Virtual_uncached * P_in) + (Virtual_cached * P_cached) + (Virtual_out * P_out)`
- `Net_saved = Cost_virtual - Cost_actual`
- Legacy entries in `token-economics.json` are automatically migrated to `formulaVersion: 2` on load.
