# Installing & Using TRA Translator in Antigravity WITHOUT OmniRoute

You can run TRA Translator in Google Antigravity with **zero OmniRoute** in two ways:
- **Mode 1 (Full Translator with `gemini-3.5-flash-lite`):** Uses `<tra-root>`'s isolated Google Cloud Code OAuth client (`src/core/antigravity-direct.mjs`) to power `PreInvocation`, `ask_question` translation, `PostInvocation` EN→RU reply translation into the Aux-Pane Sidecar, and optional CLI proxies (`Codex`, `Grok`, `Claude`, `Kimi`, `OpenCode`).
- **Mode 2 (Pure Rules-Only Mode — Zero Daemon, Zero Hooks):** Uses only `GEMINI.md` / `rules/AGENTS.md` inside Antigravity with no background Node process and no API calls.

---

## Mode 1: Full Standalone Install for Antigravity (No OmniRoute)

### Prerequisites
- Node.js 24+ (`node -v`). No `npm install` needed.
- OmniRoute does **not** need to be installed or running.

### Step 1: Authenticate Antigravity Direct OAuth
Run from `<tra-root>`:
```powershell
node src/cli.mjs auth
```
This:
1. Opens Google OAuth2 PKCE in your browser.
2. Discovers your Cloud Code `projectId` via `/v1internal:loadCodeAssist`.
3. Saves tokens to `<tra-root>/.local/antigravity-auth.json` (isolated from `gemini:antigravity` in Windows Credential Manager so Antigravity IDE stays signed in).
4. Configures `<tra-root>/.local/translator.json` to `"connectionId": "antigravity-direct"` and `"model": "gemini-3.5-flash-lite"`.

### Step 2: Verify Direct `gemini-3.5-flash-lite` Translation
```powershell
node src/cli.mjs test-translate "Проверь состояние системы и покажи логи" --to en
```

### Step 3: Install the Antigravity Plugin (`tra-translator`)
```powershell
node src/cli.mjs install-antigravity
# Optional: pass --with-mcp to expose translator_* MCP tools in chat
```
This installs `<gemini-dir>/config/plugins/tra-translator/` in **Stealth Mode** by default (`plugin.json`, `hooks.json`, `rules/AGENTS.md`, `sidecars/tra_dashboard/`) and updates `<gemini-dir>/GEMINI.md`.

### Step 4: Start Daemon & Open Native IDE Live Chat
```powershell
node src/cli.mjs start
node src/cli.mjs status
```
In Antigravity IDE, open **Extensions → TRA Translator** (or click the `sidecar://tra-translator/tra_dashboard/` pill) to view **`💬 Живой чат (RU)`**, where every concise English model reply is rendered in formatted Russian Markdown alongside output-token savings and a 1-click toggle between `⚡ 100% EN → RU` and `📝 Прямой RU`.

### Uninstall / Rollback
```powershell
node src/cli.mjs stop
node src/cli.mjs uninstall-antigravity
```
This removes `~/.gemini/config/plugins/tra-translator/` and the managed `TRA-ENGLISH-FIRST` section from `~/.gemini/GEMINI.md`.

---

## Mode 2: Pure Rules-Only Mode (Zero Scripts, Zero Daemon)

If you want 100% English internal reasoning and tool calls without any background server, ensure `~/.gemini/GEMINI.md` specifies English internal reasoning/tools with final user-facing replies in the user's language:
- **Pros:** Zero moving parts, zero hooks, zero latency.
- **Cons:** User prompts remain in Russian, `ask_question` UI is untranslated, output tokens stay in Russian (~1.9x larger), and CLI clients (`Codex`, `Claude`, `Grok`, `Kimi`, `OpenCode`) are not translated.
