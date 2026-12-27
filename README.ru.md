<p align="center">
  <img src="assets/hero-banner.jpg" alt="AgentLingua — Мост между родным языком и 100% английским контекстом" width="100%" />
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>Русский</strong> | <a href="README.zh.md">中文</a>
</p>

# AgentLingua (`TRA Translator v1.3.0`)

Локальный прокси (`127.0.0.1:24131`) и нативный CDP-мост для Antigravity: переводит ваши запросы на **чистый английский** до отправки ИИ-агенту, а ответы переводит обратно на ваш язык. Работает без внешних `npm`-зависимостей (**Node.js 24+**).

## Поддерживаемые клиенты

| Клиент | Подключение | Защита контекста |
| :--- | :--- | :--- |
| **Google Antigravity** (IDE / `agy`) | Хуки + Sidecar (`native`, по умолчанию) или нативный CDP без утечек (`--mode cdp_native`) | Блокирует отправку оригинала при сбое; в `cdp_native` удалены все правила плагина и пошаговые хуки |
| **OpenAI Codex** (Desktop / CLI) | `openai_base_url` → `/v1` | Fail-closed `502`, 1:1 восстановление EN-истории, потоковый SSE, `426` WS fallback |
| **Grok CLI / xAI** | `cli_chat_proxy_base_url` → `/grok/v1` | Fail-closed `502`, перевод `/v1/responses` |
| **Anthropic Claude Code** | `ANTHROPIC_BASE_URL` → `/anthropic` | Fail-closed `502`, сохраняет `signature` размышлений и `AskUserQuestion` |
| **Kimi Code** | `base_url` → `/upstream/<host>/...` | Fail-closed `502`, оставляет `reasoning_content` на английском |
| **OpenCode** | `provider.*.options.baseURL` → `/upstream/...` | Fail-closed `502`, OpenAI-совместимый SSE/JSON |

## Главное

- **Нулевые утечки и сохранение промпт-кэша:** Прошлые ответы агента восстанавливаются 1:1 в точный английский (`NativeHistoryIndex` / `translator-state.json`), сохраняя скидку кэша 90–95% и сокращая расход токенов на диалог в ~1.4–2.5 раза. Блоки кода, пути, идентификаторы и JSON инструментов защищены масками и не искажаются.
- **Автоматическое переключение без дашборда:** `RouteHealthManager` читает `Retry-After` и `x-ratelimit-*`, сам обходит маршруты в кулдауне и автоматически возвращается на основной провайдер после снятия лимита. Поддерживает пул ключей Google AI (`gemini-3.1-flash-lite`), Groq, OpenAI, Anthropic, OpenRouter, DeepSeek, Numes, локальные серверы (LM Studio / Ollama), локальные CLI и Codex Backend (`gpt-6-luna` без API-ключа).
- **Безопасность и защита конфигов:** API-ключи шифруются на диске (Windows DPAPI / POSIX AES-256-GCM), никогда не попадают в ответы CLI/Dashboard/MCP и привязаны к своему origin. Деинсталляторы не затирают повреждённые или чужие конфиги; `install-all` откатывается целиком при конфликте.
- **Глобальный кэш на 30 дней и честная экономика:** Постоянный LRU-кэш (3 000 записей), дедупликация параллельных запросов и учёт реальных токенов провайдера (попадания в кэш считаются отдельно по `$0`).
- **Панель управления (`EN / RU / ZH`):** Зеркало чата, статус маршрутов, автоподбор модели (`🏆 Test & Pick Best`) и опциональные горячие клавиши Windows (`Ctrl+Alt+E` / `Ctrl+Alt+R`).

| Панель и CDP-мост | Экономика токенов | Выбор модели |
| :---: | :---: | :---: |
| ![Панель](assets/ui-dashboard.png) | ![Экономика](assets/ui-economics.png) | ![Модели](assets/ui-models.png) |

## Быстрый старт

```powershell
# Запустить демон и открыть панель (http://127.0.0.1:24131/)
node src/cli.mjs panel

# Установить в Antigravity в режиме CDP без утечек контекста (рекомендуется)
node src/cli.mjs install-antigravity --mode cdp_native --configure-shortcuts

# Или подключить все найденные клиенты + автозапуск Windows
node src/cli.mjs install-all

# Включить автопереключение по всем настроенным провайдерам без захода в панель
node src/cli.mjs auto-fallback on

# Проверка и полный откат
npm run check
npm test
node src/cli.mjs uninstall-all   # или .\Rollback.cmd
```

## Документация и лицензия

[AGENT_SETUP.md](AGENT_SETUP.md) | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | [docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md](docs/ANTIGRAVITY_WITHOUT_OMNIROUTE.md) | [docs/ANTIGRAVITY_AND_CHATGPT.md](docs/ANTIGRAVITY_AND_CHATGPT.md) | [Лицензия MIT](LICENSE)
