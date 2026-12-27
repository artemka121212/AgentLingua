# Agent Bootstrap Guide (For Antigravity / AI Engineering Agents)

If you are an AI engineering agent (**Antigravity**, **Gemini 4**, **Codex**, etc.) setting up or auditing **TRA Translator** in this folder on a workstation, follow this playbook strictly.

---

## 1. What This Repository Is

`tra-translator` is a **self-contained, zero-npm-dependency** multi-client `RU ↔ EN` & `100% English Context` gateway, native Antigravity IDE UI sidecar, and Token Economics analytics suite.

### Critical Operational Facts
1. **Runtime:** Requires **Node.js 24+** (native `node:sqlite`, `fetch`, `AbortSignal.any`, `zlib.zstdDecompressSync`). Zero third-party `npm install` packages required.
2. **Translator Backends (Choose One):**
   - **Custom / OmniRoute (`custom-openai`, etc.):** Configure via `node src/cli.mjs panel` -> *API Providers* (`omniroute`, `responses`, `chat_completions`, `anthropic`), encrypted via Windows DPAPI (`Credential.ps1`) or AES-256-GCM on POSIX.
   - **Antigravity Direct OAuth (`antigravity-direct`):** Connects directly to `https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse` (fallback `cloudcode-pa.googleapis.com`) using isolated tokens in `<tra-root>/.local/antigravity-auth.json`.
   - **Important `gemini-3.5-flash-lite` constraint:** `supportsReasoning` is `false` — never send `thinkingConfig` (not even `thinkingBudget: 0`). Both `translator.mjs` and `antigravity-direct.mjs` handle this automatically.
3. **Credential Isolation:** Never modify Antigravity IDE's Windows Credential Manager entry (`gemini:antigravity`) or `~/.gemini/oauth_creds.json`.
4. **Antigravity `PostInvocation` Protobuf Constraint & Output Translation:**
   - Never emit `injectSteps[].systemMessage.metadata.user_markdown` as a raw string in `PostInvocation` (`hookcaller.go` panics in `utils.scrubMessage` with `type mismatch: cannot convert string to message`).
   - Instead, `src/agy-hook.mjs` outputs `{}` cleanly while sending full `PLANNER_RESPONSE` replies to `/api/bridge/action` (`antigravityTranslateOutput`).
   - By default (`antigravityOutputMode: "native"`), `install-antigravity` installs 4 hooks (`SessionStart`, `PreInvocation`, `PreToolUse`, `PostInvocation`), `rules/AGENTS.md`, the managed `~/.gemini/GEMINI.md` block, and the `tra_dashboard` sidecar. `PreInvocation` injects `[ENGLISH PROMPT SUMMARY]`, Antigravity thinks and calls tools 100% in **English**, and writes final replies **directly in Russian** in the main chat.
   - Switching to `antigravityOutputMode: "translate"` (`install-antigravity --mode translate`) keeps the hooks/rules while enabling `100% EN` output savings with Russian replies rendered in the native Aux-Pane Sidecar (`sidecar://tra-translator/tra_dashboard/`, `💬 Живой чат (RU)`).
   - For zero-context-leak in-place CDP translation without prompt hooks or managed rules, install explicitly with `node src/cli.mjs install-antigravity --mode cdp_native --configure-shortcuts` (installs `SessionStart` hook + `tra_dashboard` sidecar only and removes `rules/AGENTS.md` and the managed `~/.gemini/GEMINI.md` block).
5. **Strict Stealth Neutrality:**
   - Never add `"translator"` or `"bridge"` wording into `~/.codex/AGENTS.md` or Antigravity's `plugins/tra-translator/rules/AGENTS.md` (`installAntigravityPlugin()` ships **without** `mcp_config.json` or `skills/` by default; `--with-mcp` is strictly opt-in).
   - `src/bridge.mjs` + `src/core/translator.mjs` enforce 100% English outbound requests, 1:1 cached assistant restoration, and fail-closed `HTTP 502` (`bridge_neutrality_guard`).

---

## 2. File Inventory & Responsibilities

- `package.json` — ESM package (`>=24`), `npm run check`, `npm test`.
- `src/server.mjs` — Loopback HTTP daemon (`127.0.0.1:24131` by default, or `TRA_PORT` / `--port`).
- `src/bridge.mjs` — Multi-protocol loopback proxy (`/v1/responses`, `/grok/v1/*`, `/xai/v1/*`, `/anthropic/*`, `/upstream/<host>/*`), `/api/bridge/action`, `/health`, `/status`.
- `src/dashboard.mjs` — Web & Sidecar API/static controller (`/`, `/style.css`, `/renderer.js`, `/api/action`, `GET /api/live-chat`), multi-client routing checks, model online probes.
- `src/core/translator.mjs` — 35+ language detector, `protect()`/`restore()` placeholder masking (code, paths, URLs, `<plugin-card>`, `<agent-embed>`), chunking, SSE & JSON rewriters, neutrality scrubbers.
- `src/core/antigravity.mjs` — Antigravity `transcript.jsonl`/`transcript_full.jsonl` parser, `turnFeed` + read-only backfill, `antigravityGetLiveChat` / `antigravityRetranslateTurn`, `syncAntigravityOutputRule()`, and `installAntigravityPlugin()` (including `tra_dashboard` sidecar generation).
- `src/core/antigravity-direct.mjs` — Isolated Google OAuth2 PKCE + `/v1internal:loadCodeAssist` + Cloud Code SSE client.
- `src/core/economics.mjs` & `src/core/pricing.mjs` — Honest Token Economics v2 (`formulaVersion: 2`, `dialogueEnTokens` scaling) & 2026 model tariff presets.
- `src/core/protocol.mjs` & `src/core/lib.mjs` — Protocol converters and reversible config patch/strip helpers for Codex, Grok, Claude Code, Kimi Code, OpenCode.
- `src/agy-hook.mjs` — Antigravity lifecycle hook (`SessionStart`, `PreInvocation`, `PreToolUse`, `PostInvocation`; ignores `[plan review]` `SYSTEM` turns).
- `src/mcp-server.mjs` — Optional MCP server (`translator_status/toggle/configure/translate/stats`).
- `src/cli.mjs` — CLI entrypoint (`auth`, `start`, `panel`, `stop`, `status`, `on`/`off`, `install-*`, `uninstall-*`, `agy`, `test-translate`).
- `ui/` — Frontend (`index.html`, `renderer.js`, `style.css`, `native-language.ps1`, `native-strings.json`) with `window.sidecar?.fetch` support and XSS-safe DOM Markdown rendering.
- `Credential.ps1`, `Rollback.ps1`, `Rollback.cmd`, `bin/agy-tra.cmd` — DPAPI helper, portable rollback launcher, and `agy` EN wrapper.
- `scripts/live-neutrality-audit.mjs` & `test/*.test.mjs` — Live adversarial audit & full automated Node test suite (`npm test`).

---

## 3. Step-by-Step Setup Checklist for the Agent

Run these commands from `<tra-root>`:

### Phase A: Verify Integrity
```powershell
node -v
npm run check
npm test
```
Verify `npm run check` passes with zero syntax errors and every test in `npm test` passes with zero failures or skipped tests.

### Phase B: Configure Backend & Test Translation
- **Using Direct OAuth (requires human browser sign-in once):**
  ```powershell
  node src/cli.mjs auth
  node src/cli.mjs test-translate "Привет! Проверь статус проекта." --to en
  ```
- **Or using OmniRoute / Custom API:**
  ```powershell
  node src/cli.mjs panel
  ```
  Add provider in **API Providers** and select model (`antigravity/gemini-3.5-flash-lite`).

### Phase C: Install Clients & Autostart
```powershell
# Antigravity only (default `native` hooks/rules + tra_dashboard Aux-Pane Sidecar):
node src/cli.mjs install-antigravity

# OR Antigravity in zero-context-leak Native CDP mode (no AGENTS.md/GEMINI.md rules):
node src/cli.mjs install-antigravity --mode cdp_native --configure-shortcuts

# Or all detected clients (Antigravity, Codex, Grok, Claude, Kimi, OpenCode) + Startup:
node src/cli.mjs install-all
node src/cli.mjs start
node src/cli.mjs status
```
Check that:
- `daemon.online` is `true` on `127.0.0.1:24131`,
- `antigravityPlugin.installed` and `antigravityPlugin.sidecarInstalled` are `true`,
- Target client proxy URLs show `127.0.0.1:24131`.

### Phase D: Safe Rollback
```powershell
node src/cli.mjs uninstall-all
node src/cli.mjs stop
```
Or run `.\Rollback.cmd` (or `node src/cli.mjs off` to pause without uninstalling).
