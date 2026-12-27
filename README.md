<p align="center">
  <img src="assets/hero-banner.jpg" alt="AgentLingua — Native Language to 100% English Context Bridge" width="100%" />
</p>

<p align="center">
  <strong>English</strong> | <a href="README.ru.md">Русский</a> | <a href="README.zh.md">中文</a>
</p>

# AgentLingua (`TRA Translator v1.3.0`)

Local loopback proxy (`127.0.0.1:24131`) and Antigravity CDP bridge that translates your prompts into **100% English** before they reach AI coding agents and translates replies back to your native language — with zero external `npm` dependencies (**Node.js 24+**).

## Supported Clients

| Client | Integration | Context Protection |
| :--- | :--- | :--- |
| **Google Antigravity** (IDE / `agy`) | Hooks + Sidecar (`native`, default) or zero-leak in-place CDP (`--mode cdp_native`) | Blocks raw native submission on failure; `cdp_native` strips all plugin rules and per-turn hooks |
| **OpenAI Codex** (Desktop / CLI) | `openai_base_url` → `/v1` | Fail-closed `502`, 1:1 EN history restore, progressive SSE, `426` WS fallback |
| **Grok CLI / xAI** | `cli_chat_proxy_base_url` → `/grok/v1` | Fail-closed `502`, `/v1/responses` translation |
| **Anthropic Claude Code** | `ANTHROPIC_BASE_URL` → `/anthropic` | Fail-closed `502`, preserves thinking `signature` & `AskUserQuestion` |
| **Kimi Code** | `base_url` → `/upstream/<host>/...` | Fail-closed `502`, keeps `reasoning_content` in English |
| **OpenCode** | `provider.*.options.baseURL` → `/upstream/...` | Fail-closed `502`, OpenAI-compatible SSE/JSON |

## Core Features

- **Zero-Leak English Context & Cache Preservation:** Restores prior assistant turns 1:1 to exact English (`NativeHistoryIndex` / `translator-state.json`) to preserve 90–95% prompt cache discounts and cut non-Latin dialogue tokens by ~1.4x–2.5x. Code blocks, paths, identifiers, and tool JSON are masked and untouched.
- **Automatic Hands-Free Failover:** Quota-aware `RouteHealthManager` parses `Retry-After` and `x-ratelimit-*`, skips cooling routes automatically, and returns to primary once cooldown expires. Supports multi-key Google AI (`gemini-3.1-flash-lite`), Groq, OpenAI, Anthropic, OpenRouter, DeepSeek, Numes, local servers (LM Studio / Ollama), Native PC CLIs, and zero-key Codex Backend (`gpt-6-luna`).
- **Security & Config Safety:** API keys are encrypted at rest (Windows DPAPI / POSIX AES-256-GCM), redacted from all CLI/Dashboard/MCP outputs, and scoped to their connection origin. Uninstallers never overwrite invalid or unmanaged configs; `install-all` validates and rolls back atomically.
- **30-Day Global Cache & Honest Token Economics:** Persistent LRU cache (3,000 entries) + in-flight deduplication + per-attempt transport-boundary spend accounting (cache hits tracked separately at `$0`).
- **Trilingual Control Panel (`EN / RU / ZH`):** Live chat mirror, failover health, `🏆 Test & Pick Best` model recommender, and optional Windows hotkeys (`Ctrl+Alt+E` / `Ctrl+Alt+R`).

| Dashboard & CDP Bridge | Token Economics | Model Picker |
| :---: | :---: | :---: |
| ![Dashboard](assets/ui-dashboard.png) | ![Economics](assets/ui-economics.png) | ![Models](assets/ui-models.png) |

## Quick Start

```powershell
# Start daemon & open Dashboard (http://127.0.0.1:24131/)
node src/cli.mjs panel

# Install Antigravity in zero-context-leak CDP mode (recommended)
node src/cli.mjs install-antigravity --mode cdp_native --configure-shortcuts

# Or install across all detected clients + Windows autostart
node src/cli.mjs install-all

# Optional: hands-free failover across all configured providers (no Dashboard needed)
node src/cli.mjs auto-fallback on

# Verify & rollback
npm run check
npm test
node src/cli.mjs uninstall-all   # or .\Rollback.cmd
```

## Docs & License

[AGENT_SETUP.md](AGENT_SETUP.md) | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | [docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md](docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md) | [docs/ANTIGRAVITY_AND_CHATGPT.md](docs/ANTIGRAVITY_AND_CHATGPT.md) | [MIT License](LICENSE)
