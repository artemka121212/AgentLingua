<p align="center">
  <img src="assets/hero-banner.jpg" alt="AgentLingua — 母语与 100% 英文上下文桥接器" width="100%" />
</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README.ru.md">Русский</a> | <strong>中文</strong>
</p>

# AgentLingua (`TRA Translator v1.3.0`)

本地回环代理（`127.0.0.1:24131`）与 Antigravity 原生 CDP 桥接工具：在请求发往 AI 编程代理前自动转为 **100% 英文**，并将回复翻译回您的母语。零外部 `npm` 依赖（需 **Node.js 24+**）。

## 支持的客户端

| 客户端 | 接入方式 | 上下文防泄漏保护 |
| :--- | :--- | :--- |
| **Google Antigravity**（IDE / `agy`） | Hooks + 侧边栏（`native`，默认）或零泄漏原地 CDP（`--mode cdp_native`） | 翻译失败时拦截原文发送；`cdp_native` 模式移除所有插件规则与每轮 Hook |
| **OpenAI Codex**（桌面端 / CLI） | `openai_base_url` → `/v1` | Fail-closed `502`、1:1 英文历史还原、流式 SSE、`426` WS 回退 |
| **Grok CLI / xAI** | `cli_chat_proxy_base_url` → `/grok/v1` | Fail-closed `502`、`/v1/responses` 双向翻译 |
| **Anthropic Claude Code** | `ANTHROPIC_BASE_URL` → `/anthropic` | Fail-closed `502`，完整保留思考 `signature` 与 `AskUserQuestion` |
| **Kimi Code** | `base_url` → `/upstream/<host>/...` | Fail-closed `502`，保持 `reasoning_content` 为英文 |
| **OpenCode** | `provider.*.options.baseURL` → `/upstream/...` | Fail-closed `502`，兼容 OpenAI SSE/JSON |

## 核心特性

- **零上下文泄漏与缓存保持：** 历史助手回复按 1:1 精确还原为原始英文（`NativeHistoryIndex` / `translator-state.json`），保住 90–95% 提示词缓存折扣，并将非拉丁语对话 Token 减少约 1.4–2.5 倍。代码块、路径、标识符和工具 JSON 均受掩码保护。
- **全自动故障切换（无需打开面板）：** `RouteHealthManager` 自动解析 `Retry-After` 与 `x-ratelimit-*`，跳过冷却路由并在限流恢复后自动切回主路由。支持 Google AI 多密钥池（`gemini-3.1-flash-lite`）、Groq、OpenAI、Anthropic、OpenRouter、DeepSeek、Numes、本地模型（LM Studio / Ollama）、本地 CLI 及免密钥 Codex Backend（`gpt-6-luna`）。
- **安全与配置保护：** API 密钥落盘加密（Windows DPAPI / POSIX AES-256-GCM），从所有 CLI/面板/MCP 返回中脱敏，且严格绑定源域名。卸载器绝不覆盖无效或非托管配置；`install-all` 遇到冲突自动原子回滚。
- **30 天全局缓存与真实成本统计：** 持久化 LRU 缓存（3,000 条）+ 并发请求去重 + 按实际调用统计翻译 Token（本地缓存命中单独记为 `$0`）。
- **三语控制面板（`EN / RU / ZH`）：** 实时翻译镜像、路由健康度、`🏆 Test & Pick Best` 模型测速推荐，以及可选 Windows 全局快捷键（`Ctrl+Alt+E` / `Ctrl+Alt+R`）。

| 控制面板与 CDP 桥接 | Token 经济统计 | 模型选择 |
| :---: | :---: | :---: |
| ![控制面板](assets/ui-dashboard.png) | ![经济统计](assets/ui-economics.png) | ![模型选择](assets/ui-models.png) |

## 快速开始

```powershell
# 启动守护进程并打开控制面板 (http://127.0.0.1:24131/)
node src/cli.mjs panel

# 以零上下文泄漏 CDP 模式安装 Antigravity（推荐）
node src/cli.mjs install-antigravity --mode cdp_native --configure-shortcuts

# 或一键接入全部已检测客户端 + Windows 开机自启
node src/cli.mjs install-all

# 开启全自动跨供应商切换（无需进入面板手动操作）
node src/cli.mjs auto-fallback on

# 校验与一键还原
npm run check
npm test
node src/cli.mjs uninstall-all   # 或 .\Rollback.cmd
```

## 文档与协议

[AGENT_SETUP.md](AGENT_SETUP.md) | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | [docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md](docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md) | [docs/ANTIGRAVITY_AND_CHATGPT.md](docs/ANTIGRAVITY_AND_CHATGPT.md) | [MIT License](LICENSE)
