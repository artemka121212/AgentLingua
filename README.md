<p align="center">
  <img src="assets/hero-banner.jpg" alt="AgentLingua — Native Language to 100% English Context Bridge" width="100%" />
</p>

<p align="center">
  <strong>English</strong> | <a href="README.ru.md">Русский</a> | <a href="README.zh.md">中文</a>
</p>

# AgentLingua (`TRA Translator v1.3.0`)

Write and read in your native language while **any AI coding agent or model** thinks and works in **100% English** — using fewer tokens, stretching subscription limits, cutting API bills, and keeping prompt cache discounts intact. Runs locally with zero `npm` dependencies (**Node.js 24+**).

## Why Use It

- **Save tokens & money on subscriptions and APIs:** Russian, Chinese, and other non-Latin languages burn **1.4x–2.5x more tokens** than English. AgentLingua translates your dialogue through ultra-cheap or free fast models (Google AI `gemini-3.1-flash-lite`, Groq, local Ollama/LM Studio, or zero-key Codex), so your main model spends far fewer tokens — making subscription quotas last longer and cutting API costs.
- **Keeps prompt cache discounts (90–95%) + 30-day local cache:** AI providers discount repeated conversation context by up to 90–95% only when the prefix stays identical. AgentLingua restores previous replies to their exact original English so your cache never breaks, and saves translations locally for 30 days so repeated text translates instantly for `$0`.
- **Better quality & untouched code:** Frontier coding models reason better in English. Code blocks, file paths, identifiers, and tool calls are protected and never altered; if translation fails, your original message is blocked from leaking to the model.
- **Automatic failover (no dashboard needed):** If a translation provider hits rate limits or goes down, AgentLingua automatically switches to your backup keys/providers and switches back once limits recover.
- **Private & reversible:** Runs 100% locally (`127.0.0.1`), encrypts API keys on disk, shows real savings vs. translation spend in a trilingual panel (`EN / RU / ZH`), and restores every config with one command.

## Works With

- **AI Agents & Models:** **OpenAI Codex** (Desktop & CLI), **Anthropic Claude Code**, **Google Antigravity** (IDE & `agy`), **Grok CLI**, **Kimi Code**, **OpenCode**, and any OpenAI- or Anthropic-compatible API.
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

[AGENT_SETUP.md](AGENT_SETUP.md) | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | [docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md](docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md) | [docs/ANTIGRAVITY_AND_CHATGPT.md](docs/ANTIGRAVITY_AND_CHATGPT.md) | [MIT License](LICENSE)
