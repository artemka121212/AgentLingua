<p align="center">
  <img src="assets/hero-banner.jpg" alt="AgentLingua — 母语与 100% 英文上下文桥接器" width="100%" />
</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README.ru.md">Русский</a> | <strong>中文</strong>
</p>

# AgentLingua (`TRA Translator v1.3.0`)

用母语提问与阅读，同时让**所有 AI 编程代理与大模型**全程在 **100% 英文上下文**中思考和工作——大幅减少 Token 消耗、拉长订阅额度、降低 API 费用，并完整保住提示词缓存折扣。纯本地运行，零外部 `npm` 依赖（需 **Node.js 24+**）。

## 为什么使用它

- **省 Token、省订阅额度、省 API 费用：** 中文、俄文等非拉丁语比英文多消耗约 **1.4–2.5 倍 Token**。AgentLingua 使用极低价或免费的高速模型（Google AI `gemini-3.1-flash-lite`、Groq、本地 Ollama/LM Studio 或免密钥 Codex）负责翻译，让昂贵的主模型只处理精简英文——订阅额度更耐用，API 账单更低。
- **保住 90–95% 提示词缓存折扣 + 30 天本地缓存：** 只有历史上下文前缀完全一致，大模型厂商才会给予 90–95% 的缓存读取折扣。AgentLingua 按 1:1 精确还原历史英文回复避免缓存失效，同时本地缓存翻译结果 30 天，重复内容 `$0` 秒级返回。
- **代码零改动、原文零泄漏：** 英文上下文能提升模型推理质量；代码块、路径、变量名和工具调用全程受保护不被修改。翻译失败时自动拦截发送，避免母语原文进入模型上下文。
- **全自动故障切换（无需打开面板）：** 翻译渠道触发限流或异常时，自动切到备用密钥或其他已配置服务商，限流恢复后自动切回主路由。
- **隐私安全、一键还原：** 100% 本地运行（`127.0.0.1`），API 密钥本地加密存储，三语面板（`EN / RU / ZH`）直观展示真实节省与翻译开销，支持一条命令完整还原所有配置。

## 支持主流 AI 代理与所有模型

| 客户端 | 翻译范围 | 安装命令 |
| :--- | :--- | :--- |
| **OpenAI Codex**（桌面端与 CLI） | 提示词与流式回复（GPT / Codex 系列） | `node src/cli.mjs install-codex` |
| **Anthropic Claude Code** | 提示词、回复与交互式提问（Claude 系列） | `node src/cli.mjs install-claude` |
| **Google Antigravity**（IDE 与 `agy`） | Hooks + 侧边栏（`native`，默认）或零泄漏原地翻译（`--mode cdp_native`） | `node src/cli.mjs install-antigravity --mode cdp_native` |
| **Grok CLI / xAI** | 提示词与回复（Grok 系列） | `node src/cli.mjs install-grok` |
| **Kimi Code** | 提示词与回复，推理过程保持英文 | `node src/cli.mjs install-kimi` |
| **OpenCode 与自定义 API** | 任意 OpenAI / Anthropic 兼容模型接口 | `node src/cli.mjs install-opencode` |

| 控制面板 | Token 与费用节省统计 | 高速模型推荐 |
| :---: | :---: | :---: |
| ![控制面板](assets/ui-dashboard.png) | ![Token 与费用节省统计](assets/ui-economics.png) | ![高速模型推荐](assets/ui-models.png) |

## 快速开始

```powershell
# 1. 启动并打开控制面板 (http://127.0.0.1:24131/)
node src/cli.mjs panel

# 2. 一键接入全部已检测客户端 + Windows 开机自启
node src/cli.mjs install-all
# 或以零泄漏原地翻译模式接入 Antigravity：
node src/cli.mjs install-antigravity --mode cdp_native --configure-shortcuts

# 3. 开启跨服务商全自动切换（无需手动进入面板）
node src/cli.mjs auto-fallback on

# 4. 随时一键完整还原
node src/cli.mjs uninstall-all   # 或 .\Rollback.cmd
```

## 文档与协议

[AGENT_SETUP.md](AGENT_SETUP.md) | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | [docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md](docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md) | [docs/ANTIGRAVITY_AND_CHATGPT.md](docs/ANTIGRAVITY_AND_CHATGPT.md) | [MIT License](LICENSE)
