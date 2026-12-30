<p align="center">
  <img src="assets/hero-banner.jpg" alt="AgentLingua — 母语与 100% 英文上下文桥接器" width="100%" />
</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README.ru.md">Русский</a> | <strong>中文</strong>
</p>

# AgentLingua (`v1.3.2`)

**用母语提问与阅读，同时让 AI 编程代理全程在 100% 英文上下文中工作——且不破坏提示词缓存。** 朴素的翻译代理会改写历史对话、击穿 90% 缓存折扣（实测 10 轮对话反而**贵 18%–52%**）。AgentLingua 按 1:1 精确还原每轮历史英文回复，保住缓存折扣并降低 Token 消耗，同时保证代码和路径零改动。纯本地运行，零外部 `npm` 依赖（需 **Node.js 24+**）。

## 可复现基准测试（官方真实分词器）

基于 **32 次实时翻译**（16 条中/俄提示词 + 16 条代理回复，50% 纯文本 / 50% 代码混合），使用官方 `tiktoken`（`cl100k_base`、`o200k_base`）与 Google Gemini `:countTokens` 实测：**82/82（`100%`）受保护代码与路径字面量零丢失**，免费翻译路线成本 **$0.00**。

| 语言与分词器 | 用户提示词 *(母语 → EN)* | 代理回复 *(母语 → EN)* | 10 轮对话：朴素翻译 *(缓存失效)* | 10 轮对话：AgentLingua *(免费翻译)* | 10 轮对话：AgentLingua *(付费 Flash-Lite)* |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`RU` · `cl100k_base`** *(100k BPE · Claude/GPT-4 级)* | 1,008 → 562 (**1.79×**, -44.2%) | 1,689 → 746 (**2.26×**, -55.8%) | -3.2% *(缓存失效抵消节省)* | **-38.0%** | **-27.7% 至 -34.9%** |
| **`RU` · `o200k_base`** *(200k BPE · GPT-5/6 / Codex)* | 700 → 567 (**1.23×**, -19.0%) | 1,106 → 753 (**1.47×**, -31.9%) | **+27.8% 更贵** | **-18.2%** | **-7.5% 至 -15.0%** |
| **`RU` · Gemini `:countTokens`** *(256k SP)* | 746 → 614 (**1.21×**, -17.7%) | 1,141 → 818 (**1.39×**, -28.3%) | **+32.4% 更贵** | **-16.5%** | **-5.5% 至 -13.2%** |
| **`ZH` · `cl100k_base`** *(100k BPE · Claude/GPT-4 级)* | 893 → 602 (**1.48×**, -32.6%) | 1,250 → 746 (**1.68×**, -40.3%) | **+18.1% 更贵** | **-25.0%** | **-14.3% 至 -21.8%** |
| **`ZH` · `o200k_base`** *(200k BPE · GPT-5/6 / Codex)* | 691 → 605 (**1.14×**, -12.4%) | 965 → 753 (**1.28×**, -22.0%) | **+39.0% 更贵** | **-11.8%** | **-0.8% 至 -8.5%** |
| **`ZH` · Gemini `:countTokens`** *(256k SP)* | 642 → 655 (**0.98×**, +2.0%) | 916 → 818 (**1.12×**, -10.7%) | **+52.0% 更贵** | **-4.9%** | +6.5% 至 -1.5% *(建议用免费翻译)* |

*10 轮会话区间覆盖中档（`$3/$15`）与旗舰（`$10/$50`）定价、90% 缓存输入折扣及 3,000 Token 英文系统前缀。完整方法论、纯文本/代码拆分、局限说明与原始 JSON 见 [docs/BENCHMARK.md](docs/BENCHMARK.md)（可运行 `node scripts/benchmark-tokens.mjs --offline` 或 `--live` 复现）。*

## 为什么使用它

- **保住 90% 提示词缓存 + 30 天本地缓存：** 按字节精确还原历史英文回复防止缓存失效，同时本地缓存翻译结果 30 天，重复内容 `$0`、`<10 ms` 返回。
- **失败拦截、代码零改动：** 代码块、路径、链接、变量名与工具调用翻译前自动掩码保护并校验还原；翻译失败时自动拦截发送，避免母语原文泄漏进模型上下文。
- **内置免费服务商池与余额保护：** 一键预设并附直达申请链接，涵盖 8 大免费服务商（**Google AI Studio**、**Groq**、**OrcaRouter**、**Vaaya AI**、**OpenRouter `:free`**、**Cloudflare Workers AI**、**Cohere Trial**、**Numes**）及本地 Ollama/LM Studio 与免密钥 Codex，多模型路由默认仅使用免费模型。
- **隐私安全、桌面更新提醒、一键还原：** 100% 本地运行（`127.0.0.1`），API 密钥本地加密存储（DPAPI / AES-256-GCM），内置原生桌面 GitHub 更新弹窗（`node src/cli.mjs update`），支持一条命令完整还原所有配置。

## 支持范围与已测版本

- **支持的代理与模型：** **OpenAI Codex**（已测 `0.167+` 桌面端与 CLI）、**Anthropic Claude Code**、**Google Antigravity**（CDP 已测 `2.43.1`，含 `agy` CLI）、**Grok CLI**、**Kimi Code**、**OpenCode**，以及任意 OpenAI / Anthropic 兼容 API。
- **工作方式：** 在本机后台运行，在消息发往模型前拦截并翻译为精简英文（代码原样保留），再将模型回复翻译回您的母语——通过本地代理或直接在 IDE 聊天界面中无感完成。
- 各客户端的详细接入参数与技术细节见 [AGENT_SETUP.md](AGENT_SETUP.md) 与 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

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

[docs/BENCHMARK.md](docs/BENCHMARK.md) | [AGENT_SETUP.md](AGENT_SETUP.md) | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | [docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md](docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md) | [docs/ANTIGRAVITY_AND_CHATGPT.md](docs/ANTIGRAVITY_AND_CHATGPT.md) | [MIT License](LICENSE)
