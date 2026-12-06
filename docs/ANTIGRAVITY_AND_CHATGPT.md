# Using TRA Translator Across Antigravity, ChatGPT/Codex & CLI Agents

TRA Translator (`127.0.0.1:24131`) unifies **Google Antigravity** and HTTP-based AI coding agents (**Codex Desktop & CLI**, **Grok CLI**, **Claude Code**, **Kimi Code**, **OpenCode**) behind one shared translator backend — using either **OmniRoute / OpenAI-compatible** providers OR **Antigravity Direct Cloud Code OAuth** (`gemini-3.5-flash-lite`).

---

## How Clients Connect

```text
+-----------------------------------+     +-----------------------------------------------+
| Google Antigravity IDE / agy      |     | Codex · Grok · Claude Code · Kimi · OpenCode  |
| Hooks (Pre/PostInvocation)        |     | Configured via local loopback base URLs       |
| + Aux-Pane Sidecar (tra_dashboard)|     | -> http://127.0.0.1:24131/{v1,grok,anthropic} |
+-----------------+-----------------+     +-----------------------+-----------------------+
                  |                                               |
                  v                                               v
+-----------------------------------------------------------------------------------------+
|                        TRA Translator Daemon (127.0.0.1:24131)                          |
|  * Input RU -> EN + Stealth Scrubbing + 1:1 Cached EN History Restoration               |
|  * Output EN -> RU (SSE / JSON / Antigravity Live Sidecar Chat) + ask_question UI       |
|  * Fail-closed 502 guard + Token Economics v2 (BPE dialogue compression + Cache hit)    |
+--------------------------+--------------------------------------+-----------------------+
                           | Translation (Flash-Lite)             | Clean 100% EN req
                           v                                      v
+---------------------------------------------+   +---------------------------------------+
| Translator Backend (Either Option)          |   | Target Agent Upstream                 |
| 1. OmniRoute / Custom API (DPAPI encrypted) |   | OpenAI / ChatGPT / Anthropic / xAI    |
| 2. Antigravity Direct (Cloud Code OAuth)    |   | Gemini Cloud Code                     |
+---------------------------------------------+   +---------------------------------------+
```

---

## Setup Workflow (From `<tra-root>`)

### 1. Configure a Translator Provider
- **Option A (OmniRoute / Custom OpenAI / Anthropic):** Open the dashboard (`node src/cli.mjs panel`), add your provider in **API Providers** (e.g., `http://127.0.0.1:20128/v1`), load models, select `antigravity/gemini-3.5-flash-lite`, and turn translation **ON**.
- **Option B (Direct Cloud Code OAuth):** Run `node src/cli.mjs auth`.

### 2. Install Client Integrations
```powershell
# All detected clients + Antigravity plugin + Windows Startup:
node src/cli.mjs install-all

# Or individually:
node src/cli.mjs install-antigravity
node src/cli.mjs install-codex
node src/cli.mjs install-grok
node src/cli.mjs install-claude
node src/cli.mjs install-kimi
node src/cli.mjs install-opencode
node src/cli.mjs install-autostart
```

### 3. Antigravity Output Modes (`translate` vs `native`)
- **`translate` (Default):** Antigravity writes everything (including final replies) in concise English (~1.9x output token savings). `PostInvocation` translates replies `EN → RU` automatically and displays them in **Extensions → TRA Translator → `💬 Живой чат (RU)`**.
- **`native`:** Antigravity thinks and calls tools in English, and writes final replies in Russian directly in the main chat.
- Switch modes at any time from the Live Chat toolbar or Dashboard settings (automatically synced to `AGENTS.md` and `GEMINI.md`). Turning translation **OFF** (`node src/cli.mjs off`) automatically restores native reply rules.

### 4. Status, Testing & Rollback
```powershell
node src/cli.mjs status
npm test

# Pause / resume without uninstalling:
node src/cli.mjs off
node src/cli.mjs on

# Full cleanup & restore original client configs:
.\Rollback.cmd
```
