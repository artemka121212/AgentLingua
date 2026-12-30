'use strict';

const $ = id => document.getElementById(id);
const timers = new Map();
const kinds = {
  omniroute: 'OmniRoute Gateway',
  responses: 'OpenAI Responses',
  chat_completions: 'OpenAI Chat Completions',
  anthropic: 'Anthropic Messages',
  google_ai: 'Google AI (Gemini API)',
  native_cli: 'Native PC CLI',
  antigravity_direct: 'Antigravity Direct (OAuth)'
};

let detectedPresets = null;
let selectedPresetCategory = 'free';
let recommendationResult = null;
let scanningProviders = false;
let recommendingModels = false;
let loadedUiBuildHash = null;

let state = null;
let connectionId = null;
let editing = false;
let saving = 0;
let uiStateApplied = false;
let selectedEconPeriod = 'all';
let currentUiLang = 'ru';
let pending = Promise.resolve();
let reloading = Promise.resolve();
let probeResult = null;
let liveChatEtag = '';
let liveChatSelectedConv = 'auto';
let liveChatLastData = null;
const liveChatShowEnSet = new Set();
let liveChatStickBottom = true;
let liveChatPollBusy = false;

const I18N = {
  en: {
    'page.title': 'TRA Translator v1.0.0 — Control Panel',
    'side.uiLangLabel': 'Interface Language',
    'side.statusLabel': 'Translator Status',
    'side.turnOn': 'Turn ON',
    'side.turnOff': 'Turn OFF',
    'nav.chat': 'Live Chat (RU)',
    'nav.translator': 'Translator (ON/OFF)',
    'nav.economics': 'Token Economics',
    'nav.connections': 'API Providers',
    'nav.models': 'Translator Models',
    'side.refreshStatus': 'Refresh Status',
    'chat.title': 'Live Translated Chat (Antigravity EN → RU)',
    'chat.subtitle': 'The model writes 100% in concise English to save expensive frontier output tokens (~1.9x); Flash-Lite translates every reply in real time.',
    'chat.modeCdpNative': 'Zero-Leak Native Chat (CDP · 0% context leak · inline translation)',
    'chat.modeTranslate': '100% EN → RU in sidecar (Flash-Lite · ~1.9x savings)',
    'chat.modeNative': 'Native RU in main chat (Thinking EN · Reply RU)',
    'dash.autoAttachToggle': 'Auto-attach to Antigravity Desktop windows via CDP (Zero-Leak inline chat translation)',
    'dash.statNativeCdp': 'Antigravity Native Chat (CDP Zero-Leak):',
    'dash.btnNativeAttach': 'Attach Antigravity Chat (CDP)',
    'dash.btnNativeDetach': 'Detach CDP',
    'dash.btnNativeInspect': 'Check CDP',
    'chat.refresh': 'Refresh',
    'chat.jumpBottom': '↓ Latest reply',
    'dash.agyOutputModeLabel': 'Antigravity Reply Mode (Output Token Savings)',
    'dash.title': 'Intermediary Translator (User ↔ Agent)',
    'dash.subtitle': 'Intercepts and translates your prompts into English for the Agent and translates the Agent responses back into your language to save tokens and usage limits.',
    'dash.cardDesc': 'When the translator is ON, prompts across connected clients (Codex, Antigravity, Grok, Claude Code, Kimi, OpenCode) are translated into English before reaching the Agent, and replies are translated back into your language.',
    'econ.title': 'Token Economics & Prompt Caching',
    'econ.subtitle': 'Actual vs. virtual BPE tokenization costs, Prompt Caching efficiency, and net savings in tokens and USD.',
    'conn.title': 'Translator API Providers',
    'conn.subtitle': 'Connect external API servers (OmniRoute, OpenAI, Anthropic, or Antigravity Direct) to power translation while preserving your client models.',
    'models.title': 'Translator Models',
    'models.subtitle': 'Filter, check availability (Online/Offline), and select the model used by the translator.',
    'dash.pluginHeader': 'Multi-Client Interception Bridge & Statistics',
    'dash.statTranslator': 'Translator (User ↔ EN ↔ Agent):',
    'dash.statIntercept': 'Connected Clients / Bridge:',
    'dash.statGateway': 'Local Gateway:',
    'dash.statTranslated': 'Messages Translated:',
    'dash.statEconomics': 'Saved (Token Economics):',
    'dash.btnEnable': 'Turn ON Translator',
    'dash.btnDisable': 'Turn OFF Translator',
    'dash.btnOpenEcon': 'Open Token Economics Dashboard',
    'dash.btnInstall': 'Enable Codex CLI Interception',
    'dash.btnDirect': 'Disable Codex Interception (Direct)',
    'dash.settingsHeader': 'Translator Settings (User → EN → Agent → Your Language)',
    'dash.enableToggle': 'Enable bidirectional User ↔ Agent translation',
    'dash.liveActivity': 'Live Translation Activity:',
    'dash.autoLangToggle': 'Priority #1: Reply in the user prompt language (auto-detect)',
    'dash.showIndicatorsToggle': 'Show translation confirmation badge in chat messages',
    'dash.fallbackLangLabel': 'Priority #2: Fallback reply language (if prompt is in English)',
    'dash.searchLangPlaceholder': 'Search language…',
    'dash.translatorModelLabel': 'Translator Model (from your API provider)',
    'dash.searchModelPlaceholder': 'Search model…',
    'dash.effortLabel': 'Effort (reasoning level)',
    'dash.effortDefault': 'Default (auto)',
    'dash.customPromptLabel': 'Additional Translator Prompt (Custom Instructions)',
    'dash.customPromptPlaceholder': 'e.g., Keep a formal tone, do not translate React component names or domain terms…',
    'dash.btnSaveSettings': 'Save Translator Settings',
    'dash.btnTestTranslation': 'Test Translation',
    'dash.btnTestCodex': 'Test Codex Failover',
    'dash.failoverTitle': 'Failover Chain, 3-Tier Cascade & Live Route Health',
    'dash.btnClearCache': 'Clear 30d Cache',
    'dash.btnResetHealth': 'Reset Cooldowns',
    'dash.enableCascadeLabel': '3-Tier Safety Cascade (Fallback Chain → Google AI Pool → Zero-Key Codex GPT-6 Luna)',
    'dash.autoFallbackLabel': 'Allow Auto-Fallback to Other Configured Providers (opt-in)',
    'dash.allowPaidRoutersLabel': 'Allow Paid Models on OpenRouter / OrcaRouter / Vaaya / Numes (off = Free only)',
    'dash.checkUpdatesLabel': 'Desktop GitHub Update Notifications (native PC popup)',
    'side.checkUpdateTitle': 'Check GitHub for updates',
    'dash.btnAddFallback': '＋ Add Fallback',
    'dash.backupGoogleKeyLabel': 'Backup Google AI Key (Multi-Key Rotation · DPAPI Encrypted)',
    'dash.backupGoogleKeyPlaceholder': 'AIza... (optional 2nd Google AI key for instant 429 rotation)',
    'dash.btnSaveBackupKey': 'Save Key',
    'dash.btnClearBackupKey': 'Clear',
    'dash.hint': 'Markdown tables, code blocks, file paths, URLs, and identifiers are protected with cryptographic markers (`__CT_...__`). Images and file attachments are forwarded directly to the Agent without being sent to the translator.',
    'econ.activeModelLabel': 'Active upstream model (auto-detected)',
    'econ.period.today': 'Today',
    'econ.period.week': 'Week',
    'econ.period.month': 'Month',
    'econ.period.all': 'All Time',
    'econ.autoTariff': 'Auto-tariff by request model (all clients)',
    'econ.kpi.netSaved': 'Real Translator Benefit (Net Saved)',
    'econ.kpi.tokensSpentSaved': 'Tokens Spent & Saved',
    'econ.kpi.totalSpent': 'Actual Cost in Money (Total Spent $)',
    'econ.kpi.cacheDynamics': 'Prompt Cache Dynamics',
    'econ.pcard.today': 'Today',
    'econ.pcard.week': 'Past 7 Days (Week)',
    'econ.pcard.month': 'Past 30 Days (Month)',
    'econ.pcard.tokensSpent': 'Tokens spent (Actual):',
    'econ.pcard.moneySpent': 'Money spent (Actual):',
    'econ.pcard.cacheDyn': 'Cache dynamics (Hit % / $):',
    'econ.pcard.benefit': 'Translator benefit:',
    'econ.spend.title': 'Token Expense Breakdown',
    'econ.spend.subtitle': 'Where your tokens and budget go for the selected period: uncached input, cached reads, cache writes, model output, and translator overhead.',
    'econ.spend.uncached': 'New Input (Uncached)',
    'econ.spend.cached': 'Cached Input (Reads)',
    'econ.spend.write': 'Cache Write',
    'econ.spend.output': 'Model Output (+ Thinking)',
    'econ.spend.translator': 'Translator Overhead',
    'econ.spend.total': 'Total Spend (Selected Period)',
    'econ.trw.title': 'Translator Usage & Spend',
    'econ.trw.spent': 'Translator spent (Selected Period):',
    'econ.trw.tokens': 'Translator tokens (In / Out):',
    'econ.trw.avg': 'Average per translation:',
    'econ.trw.quota': 'Share of $10/mo AI Studio credits:',
    'econ.table.title': 'Unified Unit-Economics & Dynamics Table by Model',
    'econ.table.subtitle': 'Actual token and money spend, prompt cache dynamics, and real translator savings broken down for each model used.',
    'econ.th.model': 'Model & Rate ($/1M)',
    'econ.th.turns': 'Turns',
    'econ.th.actualTokens': 'Tokens Spent (Actual: New / Cache / Out)',
    'econ.th.actualUsd': 'Money Spent (Actual $)',
    'econ.th.cacheDyn': 'Cache Dynamics (Hit % · Saved $)',
    'econ.th.withoutTrans': 'Without Translator (Tokens · $)',
    'econ.th.savedTokens': 'Tokens Saved (Compression)',
    'econ.th.netBenefit': 'Real Translator Benefit ($ & %)',
    'econ.th.totalBenefit': 'Total Benefit (Trans + Cache)',
    'econ.table.empty': 'No data for the selected period.',
    'econ.structure.title': 'Input Token Structure',
    'econ.structure.desc': 'Ratio of cached input tokens (green), new English tokens (blue), and tokens eliminated by translating from your native language to English (gray dashed).',
    'econ.structure.cached': 'Cached Tokens (Cached EN)',
    'econ.structure.uncached': 'New EN Tokens (Uncached EN)',
    'econ.structure.cutoff': 'Cut Off by Translation',
    'econ.chart.title': 'Cumulative Cost Dynamics',
    'econ.chart.virtual': 'Without translation',
    'econ.chart.actual': 'Actual (EN + cache)',
    'econ.blocks.title': 'Separated Scenario Blocks: No Cache vs With Cache · Without Translation vs With Translation',
    'econ.blocks.badge': 'All 4 Scenarios Breakdown',
    'econ.b1.title': '1. Without Translation · No Cache',
    'econ.b1.in': 'All Input (Native, full rate):',
    'econ.b1.cached': 'Cached Input:',
    'econ.b1.out': 'Output (Native):',
    'econ.b1.cacheSaved': 'Cache savings:',
    'econ.b1.trans': 'Translator cost:',
    'econ.b1.total': 'Cost without translation & cache:',
    'econ.b2.title': '2. Without Translation · With Cache',
    'econ.b2.uncached': 'Uncached Input (Native):',
    'econ.b2.cached': 'Cached Input (Native Cached):',
    'econ.b2.out': 'Output (Native):',
    'econ.b2.cacheSaved': 'Cache discount (native):',
    'econ.b2.trans': 'Translator cost:',
    'econ.b2.total': 'Cost without translation (cached):',
    'econ.b3.title': '3. With Translation (EN) · No Cache',
    'econ.b3.in': 'All Input (EN, full rate):',
    'econ.b3.cached': 'Cached Input:',
    'econ.b3.out': 'Output (EN):',
    'econ.b3.trans': 'Translator cost:',
    'econ.b3.savedVsB1': 'Translation-only benefit (vs Block 1):',
    'econ.b3.total': 'Cost with translation (no cache):',
    'econ.b4.title': '4. With Translation (EN) · With Cache (ACTUAL)',
    'econ.b4.badge': 'Actual Spend',
    'econ.b4.uncached': 'Uncached Input (EN):',
    'econ.b4.cached': 'Cached Input (EN Cached):',
    'econ.b4.out': 'Output (EN):',
    'econ.b4.cacheSaved': 'Cache discount (EN Cache Saved):',
    'econ.b4.trans': 'Translator cost:',
    'econ.b4.total': 'Actual cost (EN + Cache):',
    'econ.sum.title': 'Consolidated Summary: Without Translation vs With Translation',
    'econ.sum.badge': 'Consolidated Balance',
    'econ.sum.thMetric': 'Metric / Cost Item',
    'econ.sum.thWithout': 'Total WITHOUT TRANSLATION (Native)',
    'econ.sum.thWith': 'Total WITH TRANSLATION (EN)',
    'econ.sum.thDelta': 'Difference / Net Benefit',
    'econ.sum.r1': '1. Uncached Input Tokens',
    'econ.sum.r2': '2. Cached Input Tokens',
    'econ.sum.r3': '3. Total Input Tokens (Uncached + Cached)',
    'econ.sum.r4': '4. Output Tokens',
    'econ.sum.r5': '5. Total Dialogue Tokens (Input + Output)',
    'econ.sum.r6': '6. Cost WITHOUT Caching (100% full rate)',
    'econ.sum.r7': '7. Savings from Prompt Caching Discount',
    'econ.sum.r8': '8. Translator Overhead Cost',
    'econ.sum.r9': 'FINAL TOTAL WITH CACHE',
    'econ.sum.r10': 'Combined Benefit (Translation + Cache) vs Uncached Native Baseline',
    'econ.rates.title': 'Per-Model Tariff Configuration (Input · Output · Caching per 1M Tokens)',
    'econ.rates.syncLive': 'Sync OpenAI Prices',
    'econ.rates.exportCsv': 'Export CSV',
    'econ.rates.exportJson': 'Export JSON',
    'econ.rates.resetSession': 'Reset Session Stats',
    'econ.rates.desc': 'Select any model (`gpt-6.*`, `claude-*`, `gemini-*`, `grok-*`, `kimi-*`, `deepseek-*`, `glm-*`) or custom preset to configure its input ($/1M), cached input ($/1M or discount %), and output ($/1M) token rates. New rates apply from today without altering historical past days.',
    'econ.rates.modelSelect': 'Model for configuration / calculation',
    'econ.rates.priceIn': 'Input ($ per 1M, P_in)',
    'econ.rates.priceCached': 'Cached Input ($ per 1M, P_cached)',
    'econ.rates.cacheDisc': 'Cache Discount (% off Input)',
    'econ.rates.priceWrite30m': '30m Cache Write ($ per 1M)',
    'econ.rates.priceWrite12h': '12h Cache Write ($ per 1M)',
    'econ.rates.priceOut': 'Output ($ per 1M, P_out)',
    'econ.rates.priceTrans': 'Translator ($ per 1M, C_trans)',
    'econ.rates.saveBtn': 'Save Rate for Selected Model',
    'econ.rates.resetBtn': '↺ Reset Model Rate to Default',
    'econ.rates.thModel': 'Model',
    'econ.rates.thDesc': 'Description / Context',
    'econ.rates.thIn': 'Input ($ / 1M)',
    'econ.rates.thCache': 'Caching ($ / 1M · Discount %)',
    'econ.rates.thOut': 'Output ($ / 1M)',
    'econ.rates.thStatus': 'Tariff Status',
    'econ.rates.thAction': 'Action',
    'econ.turns.title': 'Turn-by-Turn Request Log',
    'econ.turns.thStep': 'Step # · Model · Effort',
    'econ.turns.thIn': 'In (Cached / New EN)',
    'econ.turns.thOut': 'Out (EN / Virtual)',
    'econ.turns.thSavedTok': 'Tokens Saved',
    'econ.turns.thPrice': 'Request Cost ($)',
    'econ.turns.thBenefit': 'Benefit ($)',
    'econ.turns.empty': 'No requests recorded in the current session yet. Send a message to the Agent while the translator is enabled.',
    'conn.addBtn': '＋ Add Translator API Provider',
    'conn.toolbarHint': 'Connect an external API that will perform translation (your existing client & agent models remain untouched)',
    'conn.makePrimary': 'Make Primary',
    'conn.remove': 'Remove',
    'conn.nameLabel': 'Connection Name',
    'conn.namePlaceholder': 'e.g., Translator API Provider',
    'conn.kindLabel': 'Translator API Protocol',
    'conn.urlLabel': 'Translator Server Base URL',
    'conn.keyLabel': 'API Key (encrypted via Windows DPAPI)',
    'conn.refreshBtn': 'Load / Refresh Models',
    'conn.checkBtn': 'Check Model Status (Online/Offline)',
    'conn.includePaidLabel': 'Include paid models when checking / recommending (OpenRouter, OrcaRouter, Vaaya, Numes)',
    'models.searchPlaceholder': 'Search translator models by ID or name…',
    'models.refreshAll': 'Refresh All Catalogs',
    'models.unchecked': 'Unchecked',
    'models.batch10': 'Batch of 10',
    'models.batch20': 'Batch of 20',
    'models.checkAll': 'Check All Models',
    'models.stop': 'Stop',
    'models.enableVisible': 'Enable Visible',
    'models.disableVisible': 'Disable Visible',
    'models.thConn': 'Connection',
    'models.thModel': 'Model (Context · Efforts)',
    'models.thStatus': 'Status',
    'models.thAction': 'Action',
    'models.thEnabled': 'Enabled',
    'footer.text': 'TRA Translator intercepts requests across connected clients without replacing your base model. Turning ON / OFF takes effect immediately.',
    'side.sectionsLabel': 'Sections',
    'side.note': 'Base models across Codex, Antigravity, Grok, Claude, Kimi & OpenCode are preserved. User → EN → Agent → your language. API keys encrypted via Windows DPAPI.',
    'models.online': 'Online',
    'models.offline': 'Offline',
    'models.allConnections': 'All connections',
    'conn.editorTitle': 'Translator Connection',
    'conn.keyPlaceholder': 'Enter API key',
    'conn.protocol.omniroute': 'OmniRoute gateway (/v1/responses)',
    'conn.protocol.responses': 'OpenAI Responses API (/v1/responses)',
    'conn.protocol.chat_completions': 'OpenAI Chat Completions (/v1/chat/completions)',
    'conn.protocol.anthropic': 'Anthropic Messages (/v1/messages)',
    'conn.protocol.google_ai': 'Google AI (Gemini API · generativelanguage.googleapis.com)',
    'conn.protocol.native_cli': 'Native PC CLI (gemini / claude / codex)',
    'conn.protocol.antigravity_direct': 'Antigravity Direct (Cloud Code OAuth)',
    'a11y.period': 'Statistics period',
    'side.openProviders': 'Configure Providers',
    'dash.btnOpenProviders': 'Providers & Best Model',
    'conn.hubTitle': 'Provider Setup Wizard (Cloud API & Native PC CLI)',
    'conn.hubSubtitle': 'Pick a cloud API or a local CLI / runtime on this PC — models and best price/performance choice are detected automatically.',
    'conn.scanBtn': 'Scan Local CLI & Servers',
    'conn.catFree': 'Free Tier Pool ($0)',
    'conn.catApi': 'All Cloud APIs',
    'conn.catLocal': 'Native PC CLI & Local Servers',
    'conn.recommendBtn': 'Test & Pick Best (Price/Quality)',
    'a11y.connectionFilter': 'Connection filter',
    'a11y.batchSize': 'Models per batch',
    'econ.nativeNoCache': 'Native language · No cache',
    'econ.nativeCache': 'Native language · With cache',
    'econ.englishNoCache': 'English · No cache',
    'econ.ratio': 'Compression ratio',
    'econ.zeroTokens': '0 tok. ($0.0000)'
  },
  ru: {
    'page.title': 'TRA Translator v1.0.0 — Панель управления',
    'side.uiLangLabel': 'Язык интерфейса',
    'side.statusLabel': 'Статус переводчика',
    'side.turnOn': 'Включить',
    'side.turnOff': 'Выключить',
    'nav.chat': 'Живой чат (RU)',
    'nav.translator': 'Переводчик',
    'nav.economics': 'Экономика токенов',
    'nav.connections': 'API-провайдеры',
    'nav.models': 'Модели переводчика',
    'side.refreshStatus': 'Обновить статус',
    'chat.title': 'Живой переведённый чат (Antigravity EN → RU)',
    'chat.subtitle': 'Основная модель пишет 100% на сжатом английском (~1.9x экономия дорогих output-токенов), а Flash-Lite мгновенно переводит ответы сюда.',
    'chat.modeCdpNative': 'Zero-Leak Нативный чат (CDP · 0% в контекст · прямо в окне)',
    'chat.modeTranslate': '100% EN → RU в боковой панели (Flash-Lite · Экономия x1.9)',
    'chat.modeNative': 'Прямой RU в основном чате (Мысли EN · Ответ RU)',
    'dash.autoAttachToggle': 'Автоподключение к окнам Antigravity по CDP (перевод прямо в чате без утечек в контекст)',
    'dash.statNativeCdp': 'Нативный чат Antigravity (CDP Zero-Leak):',
    'dash.btnNativeAttach': 'Подключить чат (CDP)',
    'dash.btnNativeDetach': 'Отключить CDP',
    'dash.btnNativeInspect': 'Проверить CDP',
    'chat.refresh': 'Обновить',
    'chat.jumpBottom': '↓ К последнему ответу',
    'dash.agyOutputModeLabel': 'Режим ответов Antigravity (экономия вывода)',
    'dash.title': 'Переводчик между пользователем и агентом',
    'dash.subtitle': 'Перехват и перевод ваших запросов на английский для Агента и перевод ответов Агента обратно на ваш язык для экономии токенов и лимитов.',
    'dash.cardDesc': 'Когда переводчик включён (ВКЛ), запросы от подключённых клиентов (Codex, Antigravity, Grok, Claude Code, Kimi, OpenCode) переводятся на английский перед отправкой Агенту без утечки оригинала, а ответы переводятся обратно на ваш язык.',
    'econ.title': 'Экономика токенов и кэширование запросов',
    'econ.subtitle': 'Фактические и расчётные затраты на токены, эффективность кэширования запросов и чистая экономия в токенах и долларах.',
    'conn.title': 'API-провайдеры переводчика',
    'conn.subtitle': 'Подключите API-провайдеры (OmniRoute, OpenAI, Anthropic или Antigravity Direct), которые будут выполнять перевод без замены основных моделей.',
    'models.title': 'Модели переводчика',
    'models.subtitle': 'Фильтруйте модели, проверяйте их доступность и выбирайте модель для перевода.',
    'dash.pluginHeader': 'Мультиклиентный мост перехвата и статистика',
    'dash.statTranslator': 'Переводчик (Пользователь ↔ EN ↔ Агент):',
    'dash.statIntercept': 'Подключённые клиенты и шлюз:',
    'dash.statGateway': 'Локальный шлюз:',
    'dash.statTranslated': 'Переведено сообщений:',
    'dash.statEconomics': 'Экономия токенов и средств:',
    'dash.btnEnable': 'Включить переводчик',
    'dash.btnDisable': 'Выключить переводчик',
    'dash.btnOpenEcon': 'Открыть экономику токенов',
    'dash.btnInstall': 'Включить перехват (Codex CLI)',
    'dash.btnDirect': 'Прямое соединение Codex (без прокси)',
    'dash.settingsHeader': 'Настройки двустороннего перевода',
    'dash.enableToggle': 'Включить двусторонний перевод сообщений (Пользователь ↔ Агент)',
    'dash.liveActivity': 'Активность переводчика в реальном времени:',
    'dash.autoLangToggle': 'Приоритет №1: Отвечать на языке сообщения пользователя (автоопределение)',
    'dash.showIndicatorsToggle': 'Показывать плашку-подтверждение перевода в сообщениях чата',
    'dash.fallbackLangLabel': 'Приоритет №2: Резервный язык ответа (если запрос на английском)',
    'dash.searchLangPlaceholder': 'Поиск языка…',
    'dash.translatorModelLabel': 'Модель переводчика (из подключённого API-провайдера)',
    'dash.searchModelPlaceholder': 'Поиск модели…',
    'dash.effortLabel': 'Уровень рассуждений переводчика',
    'dash.effortDefault': 'По умолчанию (авто)',
    'dash.customPromptLabel': 'Дополнительные инструкции переводчику',
    'dash.customPromptPlaceholder': 'Например: Сохраняй деловой тон, не переводи названия таблиц БД и термины React-компонентов…',
    'dash.btnSaveSettings': 'Сохранить настройки переводчика',
    'dash.btnTestTranslation': 'Проверить перевод (Тест)',
    'dash.btnTestCodex': 'Тест Codex Failover',
    'dash.failoverTitle': 'Цепочка резерва, 3-уровневый каскад и здоровье маршрутов',
    'dash.btnClearCache': 'Очистить кэш 30д',
    'dash.btnResetHealth': 'Сбросить паузы',
    'dash.enableCascadeLabel': '3-уровневый каскад (Цепочка резерва → Пул Google AI → Codex GPT-6 Luna без ключа)',
    'dash.autoFallbackLabel': 'Авто-переключение на другие добавленные провайдеры (по выбору)',
    'dash.allowPaidRoutersLabel': 'Разрешить платные модели в OpenRouter / OrcaRouter / Vaaya / Numes (выкл = только бесплатные)',
    'dash.checkUpdatesLabel': 'Уведомления об обновлениях с GitHub (всплывающее окно на ПК)',
    'side.checkUpdateTitle': 'Проверить обновления на GitHub',
    'dash.btnAddFallback': '＋ Добавить резерв',
    'dash.backupGoogleKeyLabel': 'Резервный ключ Google AI (мультиключ · шифрование DPAPI)',
    'dash.backupGoogleKeyPlaceholder': 'AIza... (2-й ключ Google AI для мгновенной ротации при 429)',
    'dash.btnSaveBackupKey': 'Сохранить ключ',
    'dash.btnClearBackupKey': 'Удалить',
    'dash.hint': 'Таблицы Markdown, блоки кода, пути к файлам, URL и идентификаторы защищены криптографическими маркерами (`__CT_...__`). Изображения и вложения передаются Агенту напрямую.',
    'econ.activeModelLabel': 'Активная модель агента (автоопределение)',
    'econ.period.today': 'Сегодня',
    'econ.period.week': 'За неделю',
    'econ.period.month': 'За месяц',
    'econ.period.all': 'За всё время',
    'econ.autoTariff': 'Авто-тариф по модели запроса (все клиенты)',
    'econ.kpi.netSaved': 'Чистая выгода от перевода',
    'econ.kpi.tokensSpentSaved': 'Расход и экономия токенов',
    'econ.kpi.totalSpent': 'Фактические расходы',
    'econ.kpi.cacheDynamics': 'Эффективность кэширования запросов',
    'econ.pcard.today': 'Сегодня',
    'econ.pcard.week': 'За неделю (7 дней)',
    'econ.pcard.month': 'За месяц (30 дней)',
    'econ.pcard.tokensSpent': 'Потрачено токенов (Факт):',
    'econ.pcard.moneySpent': 'Потрачено в деньгах (Факт):',
    'econ.pcard.cacheDyn': 'Попадания в кэш (% / экономия $):',
    'econ.pcard.benefit': 'Польза переводчика:',
    'econ.spend.title': 'Расходы по токенам',
    'econ.spend.subtitle': 'Куда именно уходят токены и деньги за выбранный период: новый ввод, чтение кэша, запись кэша, вывод модели и переводчик.',
    'econ.spend.uncached': 'Новый ввод (Uncached)',
    'econ.spend.cached': 'Кэш-ввод (Cached)',
    'econ.spend.write': 'Запись в кэш (Write)',
    'econ.spend.output': 'Вывод модели (Output)',
    'econ.spend.translator': 'Переводчик (Translator)',
    'econ.spend.total': 'Итого расход за период',
    'econ.trw.title': 'Расходы переводчика',
    'econ.trw.spent': 'Потрачено переводчиком за период:',
    'econ.trw.tokens': 'Токены переводчика (Вход / Выход):',
    'econ.trw.avg': 'Среднее на 1 перевод:',
    'econ.trw.quota': 'Доля от $10/мес квоты AI Studio:',
    'econ.table.title': 'Затраты и экономия по моделям',
    'econ.table.subtitle': 'Фактический расход токенов и денег, динамика кэша и реальная экономия от переводчика в разрезе каждой модели.',
    'econ.th.model': 'Модель',
    'econ.th.turns': 'Шаги',
    'econ.th.actualTokens': 'Токены (факт)',
    'econ.th.actualUsd': 'Факт ($)',
    'econ.th.cacheDyn': 'Кэш (%)',
    'econ.th.withoutTrans': 'Без перевода',
    'econ.th.savedTokens': 'Сэкономлено',
    'econ.th.netBenefit': 'Выгода',
    'econ.th.totalBenefit': 'Общая выгода (Перевод + Кэш)',
    'econ.table.empty': 'Нет данных за выбранный период.',
    'econ.structure.title': 'Структура входных токенов',
    'econ.structure.desc': 'Соотношение кэшированных токенов (зелёный), новых английских токенов (синий) и токенов, отсечённых благодаря переводу с родного языка на английский (серый пунктир).',
    'econ.structure.cached': 'Входные токены из кэша (английский)',
    'econ.structure.uncached': 'Новые входные токены (английский)',
    'econ.structure.cutoff': 'Токены, сэкономленные переводом',
    'econ.chart.title': 'Накопительный график расходов',
    'econ.chart.virtual': 'Без перевода',
    'econ.chart.actual': 'Факт (EN + кэш)',
    'econ.blocks.title': 'Сценарии расходов',
    'econ.blocks.badge': '4 сценария',
    'econ.b1.title': '1. Без перевода · Без кэширования',
    'econ.b1.in': 'Весь ввод на родном языке (полный тариф):',
    'econ.b1.cached': 'Входные токены из кэша:',
    'econ.b1.out': 'Ответ на родном языке:',
    'econ.b1.cacheSaved': 'Экономия от кэша:',
    'econ.b1.trans': 'Затраты на переводчик:',
    'econ.b1.total': 'Расход без перевода и без кэша:',
    'econ.b2.title': '2. Без перевода · С кэшированием',
    'econ.b2.uncached': 'Новые входные токены на родном языке:',
    'econ.b2.cached': 'Входные токены из кэша на родном языке:',
    'econ.b2.out': 'Ответ на родном языке:',
    'econ.b2.cacheSaved': 'Скидка кэша (без перевода):',
    'econ.b2.trans': 'Затраты на переводчик:',
    'econ.b2.total': 'Расход без перевода (с кэшем):',
    'econ.b3.title': '3. С переводом (EN) · Без кэширования',
    'econ.b3.in': 'Весь ввод на английском (полный тариф):',
    'econ.b3.cached': 'Входные токены из кэша:',
    'econ.b3.out': 'Ответ на английском:',
    'econ.b3.trans': 'Затраты на переводчик:',
    'econ.b3.savedVsB1': 'Выгода только от перевода (к сценарию 1):',
    'econ.b3.total': 'Расход с переводом (без кэша):',
    'econ.b4.title': '4. С переводом (EN) · С кэшированием (ФАКТ)',
    'econ.b4.badge': 'Реальный расход',
    'econ.b4.uncached': 'Новые входные токены на английском:',
    'econ.b4.cached': 'Входные токены из кэша на английском:',
    'econ.b4.out': 'Ответ на английском:',
    'econ.b4.cacheSaved': 'Экономия на кэшировании:',
    'econ.b4.trans': 'Затраты на переводчик:',
    'econ.b4.total': 'Фактический расход (EN + Кэш):',
    'econ.sum.title': 'Итоговое сравнение: без перевода и с переводом',
    'econ.sum.badge': 'Сводный баланс',
    'econ.sum.thMetric': 'Метрика / Статья расхода',
    'econ.sum.thWithout': 'БЕЗ ПЕРЕВОДА (родной язык)',
    'econ.sum.thWith': 'Итого С ПЕРЕВОДОМ (EN)',
    'econ.sum.thDelta': 'Разница / Чистая выгода',
    'econ.sum.r1': '1. Входные токены без кэша',
    'econ.sum.r2': '2. Входные токены из кэша',
    'econ.sum.r3': '3. Всего входных токенов (новые + кэш)',
    'econ.sum.r4': '4. Токены ответа',
    'econ.sum.r5': '5. Всего токенов диалога (ввод + ответ)',
    'econ.sum.r6': '6. Стоимость БЕЗ кэширования (100% полный тариф)',
    'econ.sum.r7': '7. Экономия за счёт кэширования запросов',
    'econ.sum.r8': '8. Затраты на переводчик',
    'econ.sum.r9': 'ИТОГОВАЯ СТОИМОСТЬ С УЧЁТОМ КЭША',
    'econ.sum.r10': 'Суммарная выгода (Перевод + Кэш) относительно нативного запроса без кэша',
    'econ.rates.title': 'Тарифы моделей: ввод, ответ и кэширование за 1 млн токенов',
    'econ.rates.syncLive': 'Обновить тарифы OpenAI',
    'econ.rates.exportCsv': 'Экспорт CSV',
    'econ.rates.exportJson': 'Экспорт JSON',
    'econ.rates.resetSession': 'Сбросить статистику сессии',
    'econ.rates.desc': 'Выберите любую модель (`gpt-6.*`, `claude-*`, `gemini-*`, `grok-*`, `kimi-*`, `deepseek-*`, `glm-*`) или пользовательский профиль для настройки стоимости входящих ($/1M), кэшированных ($/1M или % скидки) и исходящих ($/1M) токенов. Новые тарифы применяются начиная с сегодняшнего дня.',
    'econ.rates.modelSelect': 'Модель для настройки / расчёта',
    'econ.rates.priceIn': 'Ввод ($ за 1 млн, P_in)',
    'econ.rates.priceCached': 'Ввод из кэша ($ за 1 млн, P_cached)',
    'econ.rates.cacheDisc': 'Скидка за кэширование (% от цены ввода)',
    'econ.rates.priceWrite30m': 'Запись в кэш 30м ($ за 1 млн)',
    'econ.rates.priceWrite12h': 'Запись в кэш 12ч ($ за 1 млн)',
    'econ.rates.priceOut': 'Ответ ($ за 1 млн, P_out)',
    'econ.rates.priceTrans': 'Переводчик ($ за 1 млн, C_trans)',
    'econ.rates.saveBtn': 'Сохранить тариф для выбранной модели',
    'econ.rates.resetBtn': '↺ Сбросить тариф модели по умолчанию',
    'econ.rates.thModel': 'Модель',
    'econ.rates.thDesc': 'Описание / Контекст',
    'econ.rates.thIn': 'Ввод ($ за 1 млн)',
    'econ.rates.thCache': 'Кэш ($ / 1 млн · скидка %)',
    'econ.rates.thOut': 'Ответ ($ за 1 млн)',
    'econ.rates.thStatus': 'Статус тарифа',
    'econ.rates.thAction': 'Действие',
    'econ.turns.title': 'Пошаговый журнал запросов',
    'econ.turns.thStep': 'Шаг · Модель · Уровень рассуждений',
    'econ.turns.thIn': 'Ввод (кэш / новые на английском)',
    'econ.turns.thOut': 'Ответ (английский / расчёт на родном языке)',
    'econ.turns.thSavedTok': 'Сэкономлено токенов',
    'econ.turns.thPrice': 'Цена запроса ($)',
    'econ.turns.thBenefit': 'Выгода ($)',
    'econ.turns.empty': 'Запросов в текущей сессии пока нет. Отправьте сообщение Агенту при включённом переводчике.',
    'conn.addBtn': '＋ Добавить API-провайдер для переводчика',
    'conn.toolbarHint': 'Подключите API-провайдер для перевода сообщений (базовые модели клиентов и агентов сохраняются)',
    'conn.makePrimary': 'Сделать основным',
    'conn.remove': 'Удалить',
    'conn.nameLabel': 'Название подключения',
    'conn.namePlaceholder': 'Например, API-провайдер переводчика',
    'conn.kindLabel': 'Тип API протокола переводчика',
    'conn.urlLabel': 'Базовый URL сервера переводчика',
    'conn.keyLabel': 'API-ключ (шифрование Windows DPAPI)',
    'conn.refreshBtn': 'Загрузить / обновить модели',
    'conn.checkBtn': 'Проверить статус моделей (доступна/недоступна)',
    'conn.includePaidLabel': 'Включать платные модели при проверке и подборе (OpenRouter, OrcaRouter, Vaaya, Numes)',
    'models.searchPlaceholder': 'Найти модель переводчика по ID или названию…',
    'models.refreshAll': 'Обновить все каталоги',
    'models.unchecked': 'Не проверены',
    'models.batch10': 'По 10 моделей',
    'models.batch20': 'По 20 моделей',
    'models.checkAll': 'Проверить все модели',
    'models.stop': 'Остановить',
    'models.enableVisible': 'Включить видимые',
    'models.disableVisible': 'Выключить видимые',
    'models.thConn': 'Подключение',
    'models.thModel': 'Модель (контекст · уровни рассуждений)',
    'models.thStatus': 'Статус',
    'models.thAction': 'Действие',
    'models.thEnabled': 'Доступна',
    'footer.text': 'TRA Translator перехватывает запросы подключённых клиентов без изменения базовой модели. Включение и выключение применяются сразу.',
    'side.sectionsLabel': 'Разделы',
    'side.note': 'Базовые модели в Codex, Antigravity, Grok, Claude, Kimi и OpenCode сохраняются. Пользователь → EN → агент → ваш язык. API-ключи зашифрованы Windows DPAPI.',
    'models.online': 'Доступна',
    'models.offline': 'Недоступна',
    'models.allConnections': 'Все подключения',
    'conn.editorTitle': 'Подключение переводчика',
    'conn.keyPlaceholder': 'Введите API-ключ',
    'conn.protocol.omniroute': 'Шлюз OmniRoute (/v1/responses)',
    'conn.protocol.responses': 'Ответы OpenAI · Responses API (/v1/responses)',
    'conn.protocol.chat_completions': 'Чат OpenAI · Chat Completions (/v1/chat/completions)',
    'conn.protocol.anthropic': 'Сообщения Anthropic · Messages API (/v1/messages)',
    'conn.protocol.google_ai': 'Google AI (Gemini API · generativelanguage.googleapis.com)',
    'conn.protocol.native_cli': 'Нативный CLI на ПК (gemini / claude / codex)',
    'conn.protocol.antigravity_direct': 'Antigravity Direct (Cloud Code OAuth)',
    'a11y.period': 'Период статистики',
    'side.openProviders': 'Настроить провайдеры',
    'dash.btnOpenProviders': 'Провайдеры и подбор модели',
    'conn.hubTitle': 'Мастер подключения провайдеров (API и нативные CLI)',
    'conn.hubSubtitle': 'Выберите облачный API или локальный CLI / сервер на ПК — модели и лучший тариф подберутся автоматически.',
    'conn.scanBtn': 'Сканировать CLI и серверы',
    'conn.catFree': 'Бесплатный пул ($0)',
    'conn.catApi': 'Все облачные API',
    'conn.catLocal': 'Нативные CLI и локальные серверы',
    'conn.recommendBtn': 'Тест и подобрать лучшую (цена/качество)',
    'a11y.connectionFilter': 'Фильтр подключений',
    'a11y.batchSize': 'Моделей в группе проверки',
    'econ.nativeNoCache': 'Родной язык · Без кэша',
    'econ.nativeCache': 'Родной язык · С кэшем',
    'econ.englishNoCache': 'Английский · Без кэша',
    'econ.ratio': 'Коэффициент сжатия',
    'econ.zeroTokens': '0 ток. ($0.0000)'
  },
  zh: {
    'page.title': 'TRA Translator v1.0.0 — 控制面板',
    'side.uiLangLabel': '界面语言',
    'side.statusLabel': '翻译器状态',
    'side.turnOn': '开启',
    'side.turnOff': '关闭',
    'nav.chat': '实时对话译文',
    'nav.translator': '翻译器',
    'nav.economics': '词元成本分析',
    'nav.connections': 'API 提供商',
    'nav.models': '翻译器模型',
    'side.refreshStatus': '刷新状态',
    'chat.title': '实时翻译对话（Antigravity EN → RU/ZH）',
    'chat.subtitle': '主模型全程使用紧凑英文回复以节省约 1.9 倍输出词元，由 Flash-Lite 实时翻译呈现。',
    'chat.modeCdpNative': '零泄露原生聊天拦截 (CDP · 0% 上下文泄露 · 窗口内实时译文)',
    'chat.modeTranslate': '100% 英文生成 + Flash-Lite 实时译文 (~1.9x 节省)',
    'chat.modeNative': '直接在主聊天中使用母语回复',
    'dash.autoAttachToggle': '自动通过 CDP 挂载 Antigravity 桌面窗口（零上下文泄露）',
    'dash.statNativeCdp': 'Antigravity 原生聊天 (CDP 零泄露):',
    'dash.btnNativeAttach': '挂载原生聊天 (CDP)',
    'dash.btnNativeDetach': '断开 CDP',
    'dash.btnNativeInspect': '检测 CDP',
    'chat.refresh': '刷新',
    'chat.jumpBottom': '↓ 跳至最新回复',
    'dash.agyOutputModeLabel': 'Antigravity 回复模式（输出词元节省）',
    'dash.title': '用户与智能体之间的双向翻译',
    'dash.subtitle': '拦截并将您的提示词翻译为英文发送给 智能体，再将 智能体 的回复翻译回您的母语，从而节省词元与配额限制。',
    'dash.cardDesc': '当翻译器开启（ON）时，已连接客户端（Codex、Antigravity、Grok、Claude Code、Kimi、OpenCode）的请求会在发送给智能体前翻译为英文且不泄露原文，回复会翻译回您的语言。',
    'econ.title': '词元成本与提示缓存',
    'econ.subtitle': '比较实际与估算的词元费用，查看提示缓存效率以及词元和美元的净节省。',
    'conn.title': '翻译器 API 提供商',
    'conn.subtitle': '连接用于执行翻译的外部 API（OmniRoute、OpenAI、Anthropic 或 Antigravity Direct），保持客户端原有模型不变。',
    'models.title': '翻译器模型',
    'models.subtitle': '筛选模型、检测在线状态，并选择用于翻译的模型。',
    'dash.pluginHeader': '多客户端拦截网桥与统计',
    'dash.statTranslator': '翻译器 (用户 ↔ EN ↔ 智能体):',
    'dash.statIntercept': '已连接客户端与网桥:',
    'dash.statGateway': '本地网关:',
    'dash.statTranslated': '已翻译消息数:',
    'dash.statEconomics': '词元与费用节省：',
    'dash.btnEnable': '开启翻译器 （开启）',
    'dash.btnDisable': '关闭翻译器 （关闭）',
    'dash.btnOpenEcon': '打开词元成本面板',
    'dash.btnInstall': '启用 Codex CLI 拦截',
    'dash.btnDirect': '关闭 Codex 拦截 (直连)',
    'dash.settingsHeader': '双向翻译设置',
    'dash.enableToggle': '启用双向 用户 ↔ 智能体 实时翻译',
    'dash.liveActivity': '实时翻译动态:',
    'dash.autoLangToggle': '优先级 #1：自动使用用户提问的语言回复（自动检测）',
    'dash.showIndicatorsToggle': '在聊天消息末尾显示翻译确认标识',
    'dash.fallbackLangLabel': '优先级 #2：备用回复语言（当提问为英文时）',
    'dash.searchLangPlaceholder': '搜索语言…',
    'dash.translatorModelLabel': '翻译模型（来自已连接的 API 提供商）',
    'dash.searchModelPlaceholder': '搜索模型…',
    'dash.effortLabel': '翻译模型的推理强度',
    'dash.effortDefault': '默认 (自动)',
    'dash.customPromptLabel': '附加翻译指令',
    'dash.customPromptPlaceholder': '例如：保持专业语气，不要翻译数据库表名或 React 组件术语…',
    'dash.btnSaveSettings': '保存翻译器设置',
    'dash.btnTestTranslation': '测试翻译',
    'dash.btnTestCodex': '测试 Codex 容灾链路',
    'dash.failoverTitle': '容灾回退链路、三级级联与实时健康状态',
    'dash.btnClearCache': '清空 30 天缓存',
    'dash.btnResetHealth': '重置冷却',
    'dash.enableCascadeLabel': '三级容灾级联（备用链 → Google AI 密钥池 → 零密钥 Codex GPT-6 Luna）',
    'dash.autoFallbackLabel': '允许自动回退到其他已配置的提供商（可选开启）',
    'dash.allowPaidRoutersLabel': '允许在 OpenRouter / OrcaRouter / Vaaya / Numes 使用付费模型（关闭 = 仅免费模型）',
    'dash.checkUpdatesLabel': 'GitHub 桌面更新提醒（原生系统弹窗）',
    'side.checkUpdateTitle': '检查 GitHub 更新',
    'dash.btnAddFallback': '＋ 添加备用模型',
    'dash.backupGoogleKeyLabel': '备用 Google AI 密钥（多密钥轮换 · DPAPI 加密）',
    'dash.backupGoogleKeyPlaceholder': 'AIza...（可选第 2 个 Google AI 密钥，用于 429 即时切换）',
    'dash.btnSaveBackupKey': '保存密钥',
    'dash.btnClearBackupKey': '清除',
    'dash.hint': 'Markdown 表格、代码块、文件路径、URL 和标识符均受加密标记 (`__CT_...__`) 保护。图片与附件将直接转发给 智能体。',
    'econ.activeModelLabel': '当前智能体模型（自动检测）',
    'econ.period.today': '今天',
    'econ.period.week': '近 7 天',
    'econ.period.month': '近 30 天',
    'econ.period.all': '全部时间',
    'econ.autoTariff': '按请求模型自动匹配费率（全部客户端）',
    'econ.kpi.netSaved': '翻译净收益',
    'econ.kpi.tokensSpentSaved': '词元消耗与节省',
    'econ.kpi.totalSpent': '实际总费用',
    'econ.kpi.cacheDynamics': '提示缓存效率',
    'econ.pcard.today': '今天',
    'econ.pcard.week': '近 7 天',
    'econ.pcard.month': '近 30 天',
    'econ.pcard.tokensSpent': '实际消耗词元:',
    'econ.pcard.moneySpent': '实际花费金额:',
    'econ.pcard.cacheDyn': '缓存命中与节省:',
    'econ.pcard.benefit': '翻译器净收益:',
    'econ.spend.title': '词元消耗明细',
    'econ.spend.subtitle': '所选时间段内的词元与费用分布：新输入、缓存命中、缓存写入、模型输出及翻译开销。',
    'econ.spend.uncached': '新输入 (Uncached)',
    'econ.spend.cached': '缓存输入 (Cached)',
    'econ.spend.write': '缓存写入 (Write)',
    'econ.spend.output': '模型输出 (Output)',
    'econ.spend.translator': '翻译开销 (Translator)',
    'econ.spend.total': '所选周期总消耗',
    'econ.trw.title': '翻译器自身消耗',
    'econ.trw.spent': '所选周期翻译器花费:',
    'econ.trw.tokens': '翻译器词元 (输入 / 输出):',
    'econ.trw.avg': '单次翻译平均:',
    'econ.trw.quota': '占每月 $10 AI Studio 额度比例:',
    'econ.table.title': '各模型的费用与节省明细',
    'econ.table.subtitle': '各模型实际消耗的词元与金额、缓存命中率及翻译器带来的真实净节省。',
    'econ.th.model': '模型与费率（美元/百万词元）',
    'econ.th.turns': '轮次',
    'econ.th.actualTokens': '实际消耗词元 (新输入 / 缓存 / 输出)',
    'econ.th.actualUsd': '实际花费 ($)',
    'econ.th.cacheDyn': '缓存动态 (命中率 · 节省 $)',
    'econ.th.withoutTrans': '无翻译器虚拟消耗 (词元 · $)',
    'econ.th.savedTokens': '节省词元 (压缩比)',
    'econ.th.netBenefit': '翻译器净收益 ($ 与 %)',
    'econ.th.totalBenefit': '综合总收益 (翻译 + 缓存)',
    'econ.table.empty': '所选时间段内暂无数据。',
    'econ.structure.title': '输入词元构成',
    'econ.structure.desc': '缓存命中的词元（绿色）、新发送的英文词元（蓝色）以及因母语转英文而削减的词元（灰色虚线）比例。',
    'econ.structure.cached': '缓存命中的英文输入词元',
    'econ.structure.uncached': '未缓存的英文输入词元',
    'econ.structure.cutoff': '翻译所节省的词元',
    'econ.chart.title': '累计费用变化',
    'econ.chart.virtual': '无翻译',
    'econ.chart.actual': '实际 (EN + 缓存)',
    'econ.blocks.title': '四种场景：启用或关闭翻译，使用或不使用缓存',
    'econ.blocks.badge': '4 种场景完整明细',
    'econ.b1.title': '1. 无翻译 · 无缓存',
    'econ.b1.in': '全部输入 (母语全价):',
    'econ.b1.cached': '缓存输入：',
    'econ.b1.out': '输出 (母语):',
    'econ.b1.cacheSaved': '缓存节省:',
    'econ.b1.trans': '翻译器开销:',
    'econ.b1.total': '无翻译无缓存总费用:',
    'econ.b2.title': '2. 无翻译 · 有缓存',
    'econ.b2.uncached': '未缓存新输入 (母语):',
    'econ.b2.cached': '母语缓存输入：',
    'econ.b2.out': '输出 (母语):',
    'econ.b2.cacheSaved': '缓存折扣 (无翻译):',
    'econ.b2.trans': '翻译器开销:',
    'econ.b2.total': '无翻译（含缓存）总费用:',
    'econ.b3.title': '3. 有翻译 (EN) · 无缓存',
    'econ.b3.in': '全部输入 (英文全价):',
    'econ.b3.cached': '缓存输入：',
    'econ.b3.out': '输出 (英文):',
    'econ.b3.trans': '翻译器开销:',
    'econ.b3.savedVsB1': '仅翻译带来的节省 (对比场景 1):',
    'econ.b3.total': '有翻译（无缓存）总费用:',
    'econ.b4.title': '4. 有翻译 (EN) · 有缓存（实际支出）',
    'econ.b4.badge': '实际花费',
    'econ.b4.uncached': '未缓存新输入 (EN):',
    'econ.b4.cached': '英文缓存输入：',
    'econ.b4.out': '输出 (EN):',
    'econ.b4.cacheSaved': '缓存费用节省：',
    'econ.b4.trans': '翻译器开销:',
    'econ.b4.total': '实际总花费 (EN + 缓存):',
    'econ.sum.title': '费用汇总对比：关闭翻译与启用翻译',
    'econ.sum.badge': '综合核算表',
    'econ.sum.thMetric': '指标 / 费用项',
    'econ.sum.thWithout': '总计：无翻译 (母语)',
    'econ.sum.thWith': '总计：有翻译 (EN)',
    'econ.sum.thDelta': '差额 / 净收益',
    'econ.sum.r1': '1. 未缓存的输入词元',
    'econ.sum.r2': '2. 缓存命中的输入词元',
    'econ.sum.r3': '3. 输入词元总计（新输入 + 缓存）',
    'econ.sum.r4': '4. 回复输出词元',
    'econ.sum.r5': '5. 对话词元总计（输入 + 输出）',
    'econ.sum.r6': '6. 不使用缓存时的全价费用',
    'econ.sum.r7': '7. 提示缓存折扣节省的费用',
    'econ.sum.r8': '8. 翻译服务费用',
    'econ.sum.r9': '计入缓存后的最终费用',
    'econ.sum.r10': '对比无缓存母语基准的综合总节省（翻译 + 缓存）',
    'econ.rates.title': '各模型费率配置（每百万词元的输入、输出与缓存费用）',
    'econ.rates.syncLive': '同步 OpenAI 价格',
    'econ.rates.exportCsv': '导出 CSV',
    'econ.rates.exportJson': '导出 JSON',
    'econ.rates.resetSession': '重置当前会话统计',
    'econ.rates.desc': '选择任意模型（`gpt-6.*`、`claude-*`、`gemini-*`、`grok-*`、`kimi-*`、`deepseek-*`、`glm-*`）设置其输入 ($/1M)、缓存输入 ($/1M 或折扣 %) 和输出 ($/1M) 单价。修改费率仅从今天起生效，不会改动历史日期的统计。',
    'econ.rates.modelSelect': '选择要配置 / 核算的模型',
    'econ.rates.priceIn': '输入（美元/百万词元，P_in）',
    'econ.rates.priceCached': '缓存输入（美元/百万词元，P_cached）',
    'econ.rates.cacheDisc': '缓存折扣 (% 减免)',
    'econ.rates.priceWrite30m': '30分钟缓存写入（美元/百万词元）',
    'econ.rates.priceWrite12h': '12小时缓存写入（美元/百万词元）',
    'econ.rates.priceOut': '输出（美元/百万词元，P_out）',
    'econ.rates.priceTrans': '翻译服务（美元/百万词元，C_trans）',
    'econ.rates.saveBtn': '保存所选模型费率',
    'econ.rates.resetBtn': '↺ 恢复模型默认费率',
    'econ.rates.thModel': '模型',
    'econ.rates.thDesc': '描述 / 上下文',
    'econ.rates.thIn': '输入（美元/百万词元）',
    'econ.rates.thCache': '缓存（美元/百万词元 · 折扣 %）',
    'econ.rates.thOut': '输出（美元/百万词元）',
    'econ.rates.thStatus': '费率状态',
    'econ.rates.thAction': '操作',
    'econ.turns.title': '逐轮请求日志',
    'econ.turns.thStep': '轮次 · 模型 · 推理强度',
    'econ.turns.thIn': '输入 (缓存 / 新 EN)',
    'econ.turns.thOut': '输出 (EN / 虚拟母语)',
    'econ.turns.thSavedTok': '节省词元',
    'econ.turns.thPrice': '本次请求费用 ($)',
    'econ.turns.thBenefit': '净节省 ($)',
    'econ.turns.empty': '当前会话暂无请求记录。开启翻译器后向 智能体 发送消息即可查看。',
    'conn.addBtn': '＋ 添加翻译器 API 提供商',
    'conn.toolbarHint': '连接负责翻译消息的外部 API（不会替换原有的客户端和智能体模型）',
    'conn.makePrimary': '设为主连接',
    'conn.remove': '删除',
    'conn.nameLabel': '连接名称',
    'conn.namePlaceholder': '例如：翻译 API 提供商',
    'conn.kindLabel': '翻译器 API 协议类型',
    'conn.urlLabel': '翻译服务器的基础 URL',
    'conn.keyLabel': 'API 密钥（使用 Windows DPAPI 加密）',
    'conn.refreshBtn': '加载 / 刷新模型列表',
    'conn.checkBtn': '检测模型在线状态 (在线/离线)',
    'conn.includePaidLabel': '检测和推荐时包含付费模型（OpenRouter、OrcaRouter、Vaaya、Numes）',
    'models.searchPlaceholder': '按 ID 或名称搜索翻译模型…',
    'models.refreshAll': '刷新全部目录',
    'models.unchecked': '未检测',
    'models.batch10': '每批 10 个模型',
    'models.batch20': '每批 20 个模型',
    'models.checkAll': '检测全部模型',
    'models.stop': '停止',
    'models.enableVisible': '启用当前可见',
    'models.disableVisible': '禁用当前可见',
    'models.thConn': '连接',
    'models.thModel': '模型（上下文 · 推理强度）',
    'models.thStatus': '状态',
    'models.thAction': '操作',
    'models.thEnabled': '启用',
    'footer.text': 'TRA Translator 在保留原有客户端模型的同时实时拦截并翻译请求。开启或关闭翻译会立即生效。',
    'side.sectionsLabel': '功能分区',
    'side.note': '保留 Codex、Antigravity、Grok、Claude、Kimi 与 OpenCode 的原有模型。用户 → EN → 智能体 → 您的语言。API 密钥使用 Windows DPAPI 加密。',
    'models.online': '在线',
    'models.offline': '离线',
    'models.allConnections': '全部连接',
    'conn.editorTitle': '翻译服务连接',
    'conn.keyPlaceholder': '输入 API 密钥',
    'conn.protocol.omniroute': 'OmniRoute 网关 (/v1/responses)',
    'conn.protocol.responses': 'OpenAI 响应接口 · Responses API (/v1/responses)',
    'conn.protocol.chat_completions': 'OpenAI 聊天补全 · Chat Completions (/v1/chat/completions)',
    'conn.protocol.anthropic': 'Anthropic 消息接口 · Messages API (/v1/messages)',
    'conn.protocol.google_ai': 'Google AI (Gemini API · generativelanguage.googleapis.com)',
    'conn.protocol.native_cli': '本机原生 CLI (gemini / claude / codex)',
    'conn.protocol.antigravity_direct': 'Antigravity Direct (Cloud Code OAuth)',
    'a11y.period': '统计周期',
    'side.openProviders': '配置提供商',
    'dash.btnOpenProviders': '提供商与智能选模',
    'conn.hubTitle': '提供商配置向导（云端 API 与本机原生 CLI）',
    'conn.hubSubtitle': '选择云端 API 或本机 CLI / 本地服务 — 自动拉取模型并按性价比推荐最佳翻译模型。',
    'conn.scanBtn': '扫描本机 CLI 与服务',
    'conn.catFree': '免费额度池 ($0)',
    'conn.catApi': '全部云端 API',
    'conn.catLocal': '本机原生 CLI 与本地服务',
    'conn.recommendBtn': '实测并推荐最佳性价比模型',
    'a11y.connectionFilter': '筛选连接',
    'a11y.batchSize': '每批检测的模型数',
    'econ.nativeNoCache': '母语 · 无缓存',
    'econ.nativeCache': '母语 · 使用缓存',
    'econ.englishNoCache': '英文 · 无缓存',
    'econ.ratio': '压缩比',
    'econ.zeroTokens': '0词元 ($0.0000)'
  }
};

function tr(key) {
  return I18N[currentUiLang]?.[key] ?? I18N.en[key] ?? key;
}

function L(enText, ruText, zhText) {
  if (currentUiLang === 'ru') return ruText;
  if (currentUiLang === 'zh') return zhText;
  return enText;
}

function uiLocale() {
  return { en: 'en-US', ru: 'ru-RU', zh: 'zh-CN' }[currentUiLang];
}

function kindLabel(kind) {
  const map = {
    omniroute: L('OmniRoute gateway', 'Шлюз OmniRoute', 'OmniRoute 网关'),
    responses: L('OpenAI Responses', 'Ответы OpenAI (Responses)', 'OpenAI 响应 (Responses)'),
    chat_completions: L('OpenAI Chat Completions', 'Чат OpenAI (Chat Completions)', 'OpenAI 聊天补全 (Chat Completions)'),
    anthropic: L('Anthropic Messages', 'Сообщения Anthropic (Messages)', 'Anthropic 消息 (Messages)'),
    google_ai: L('Google AI (Gemini API)', 'Google AI (Gemini API)', 'Google AI (Gemini API)'),
    native_cli: L('Native PC CLI', 'Нативный CLI на ПК', '本机原生 CLI'),
    antigravity_direct: L('Antigravity Direct (OAuth)', 'Antigravity Direct (OAuth)', 'Antigravity Direct (OAuth)')
  };
  return map[kind] || kinds[kind] || kind;
}

// Translate application-owned status text; provider messages and user content stay intact.
function localizeMessage(value) {
  const text = String(value ?? '');
  const messages = [
    ['Request failed', 'Ошибка запроса', '请求失败'],
    ['Unknown error', 'Неизвестная ошибка', '未知错误'],
    ['Loading…', 'Загрузка…', '加载中…'],
    ['Saving…', 'Сохраняю…', '保存中…'],
    ['Saved automatically', 'Сохранено автоматически', '已自动保存'],
    ['Synchronized', 'Синхронизировано', '已同步'],
    ['Not saved', 'Не сохранено', '未保存'],
    ['Connection not found.', 'Подключение не найдено.', '找不到连接。'],
    ['Invalid connection ID.', 'Некорректный ID подключения.', '连接 ID 无效。'],
    ['Enter the server base URL.', 'Укажите Base URL сервера.', '请输入服务器的基础 URL。'],
    ['Cannot load /v1/models. Check the base URL and network.', 'Не удалось подключиться к /v1/models. Проверьте Base URL и сеть.', '无法加载 /v1/models。请检查基础 URL 和网络连接。'],
    ['Cannot reach server /models. Check the server URL, network and TLS.', 'Не удалось подключиться к /models. Проверьте URL сервера, сеть и TLS.', '无法访问服务器的 /models。请检查服务器 URL、网络和 TLS。'],
    ['GET /v1/models did not return { data: [...] }.', 'Запрос GET /v1/models не вернул { data: [...] }.', 'GET /v1/models 未返回 { data: [...] }。'],
    ['This server has no text models eligible for translation.', 'На этом сервере нет текстовых моделей, подходящих для перевода.', '此服务器没有可用于翻译的文本模型。'],
    ['A model check is already running.', 'Проверка уже выполняется.', '模型检测正在进行。'],
    ['Load the model catalog first.', 'Сначала загрузите список моделей.', '请先加载模型列表。'],
    ['Invalid reasoning effort.', 'Некорректный уровень effort.', '推理强度无效。'],
    ['Add and configure a provider on the API Providers tab first.', 'Сначала добавьте и настройте API провайдер для переводчика на вкладке «API Провайдеры».', '请先在“API 提供商”页面添加并配置翻译服务。'],
    ['Load and select a translator model first.', 'Сначала загрузите и выберите модель переводчика.', '请先加载并选择翻译模型。'],
    ['The model is not in the selected connection catalog.', 'Модель не найдена в каталоге выбранного подключения.', '所选连接的目录中没有该模型。'],
    ['Add and configure a translator API provider first.', 'Сначала добавьте и настройте API провайдер для переводчика.', '请先添加并配置翻译 API 提供商。'],
    ['Select a translator model first.', 'Сначала выберите модель переводчика.', '请先选择翻译模型。'],
    ['Specify a model ID to save the rate.', 'Укажите ID модели для сохранения тарифа.', '请指定要保存费率的模型 ID。'],
    ['Specify a model ID to reset the rate.', 'Укажите ID модели для сброса тарифа.', '请指定要重置费率的模型 ID。'],
    ['Streaming response received', 'Получен потоковый ответ', '已收到流式响应'],
    ['Empty response stream', 'Пустой SSE поток', '响应事件流为空'],
    ['Text response received', 'Получен текстовый ответ', '已收到文本响应'],
    ['The API returned no text', 'API не вернул текстовый ответ', 'API 未返回文本'],
    ['Check stopped', 'Проверка остановлена', '检测已停止'],
    ['No response within 30 seconds, or connection error', 'Нет ответа за 30 секунд или ошибка соединения', '30 秒内未收到响应，或连接发生错误'],
    ['Connection removed', 'Подключение удалено', '连接已删除'],
    ['Translator provider', 'Провайдер переводчика', '翻译 API 提供商'],
    ['Translator API', 'API переводчика', '翻译 API'],
    ['Translator API Provider', 'API-провайдер переводчика', '翻译 API 提供商'],
    ['Our latest and most advanced model', 'Наша последняя и самая совершенная модель', '我们最新、最先进的模型'],
    ['Codex Auto Review', 'Автопроверка Codex', 'Codex 自动审查'],
    ['Automatic approval review model for Codex.', 'Модель автоматической проверки разрешений для Codex.', 'Codex 自动审批评估模型。'],
    ['Latest workhorse model for coding and everyday work.', 'Новейшая основная модель для программирования и повседневных задач.', '适用于编程与日常工作的最新主力模型。'],
    ['Latest workhorse model', 'Новейшая основная модель', '最新主力模型'],
    ['Frontier intelligence for the most demanding work.', 'Передовой интеллект для самых сложных задач.', '适用于高难度任务的前沿智能模型。'],
    ['Frontier intelligence', 'Передовой интеллект', '前沿智能模型'],
    ['GPT-6.1 Terra Codex model.', 'Модель Codex GPT-6.1 Terra.', 'GPT-6.1 Terra Codex 模型。'],
    ['Previous generation workhorse model.', 'Основная модель предыдущего поколения.', '上一代主力模型。'],
    ['Fast and affordable agentic coding model.', 'Быстрая и доступная агентная модель для программирования.', '快速且高性价比的智能体编程模型。'],
    ['Fast and affordable model for easier tasks.', 'Быстрая и доступная модель для простых задач.', '适用于轻量任务的快速高性价比模型。'],
    ['Fast and affordable', 'Быстрая и доступная модель', '快速且高性价比'],
    ['Older generation workhorse model.', 'Основная модель прошлого поколения.', '早期版本主力模型。'],
    ['Older balanced model for straightforward work.', 'Сбалансированная модель прошлого поколения для типовых задач.', '适用于常规任务的早期均衡模型。'],
    ['Older fast and efficient model.', 'Быстрая и эффективная модель прошлого поколения.', '早期快速高效模型。'],
    ['Remote servers require HTTPS.', 'Для удалённых серверов требуется HTTPS.', '远程服务器必须使用 HTTPS。'],
    ['Use an HTTP(S) server URL without credentials, query or fragment.', 'Укажите HTTP(S) URL сервера без логина, пароля, параметров и фрагмента.', '请使用不含登录信息、查询参数或片段的 HTTP(S) 服务器 URL。'],
    ['Invalid URL', 'Некорректный URL', 'URL 无效'],
    ['Credential helper failed. Reconfigure for this Windows user.', 'Не удалось прочитать ключ. Настройте подключение заново для текущего пользователя Windows.', '无法读取密钥。请为当前 Windows 用户重新配置连接。'],
    ['Translation returned invalid JSON', 'Переводчик вернул некорректный JSON', '翻译服务返回的 JSON 无效', 'invalid_json'],
    ['Translation damaged a protected code fragment', 'Переводчик изменил защищённый фрагмент кода', '翻译过程中受保护的代码片段被修改', 'literal_integrity'],
    ['Translation contains an unexpected placeholder', 'Перевод содержит неизвестный маркер', '译文包含未知占位符', 'unexpected_literal'],
    ['Translation response has the wrong format', 'Некорректный формат ответа переводчика', '翻译响应格式无效', 'invalid_translation'],
    ['Translation has the wrong number of parts', 'Переводчик вернул неверное число частей', '翻译响应中的分段数量不正确', 'invalid_part_count'],
    ['Translation is empty', 'Перевод пуст', '译文为空', 'empty_translation'],
    ['Translation is in the wrong language', 'Перевод выполнен не на выбранный язык', '译文未使用所选语言', 'wrong_language'],
    ['Translation failed', 'Не удалось выполнить перевод', '翻译失败', 'translation_failed'],
    ['The panel management token is missing or invalid. Reopen the panel.', 'Токен управления панелью отсутствует или недействителен. Откройте панель заново.', '面板管理令牌缺失或无效。请重新打开面板。', 'Missing or invalid management token'],
    ['Custom rate', 'Ручной тариф', '自定义费率', 'Custom (Ручной тариф)']
  ];
  const match = messages.find(row => row.includes(text));
  if (match) return L(...match);
  if (text === 'unknown') return L('Unknown error', 'Неизвестная ошибка', '未知错误');
  const rules = [
    [/^(.+) \(Codex Workhorse\)$/, (_, name) => L(`${name} (Codex Workhorse)`, `${name} (основная модель Codex)`, `${name}（Codex 主力模型）`)],
    [/^(.+) \(Codex Frontier\)$/, (_, name) => L(`${name} (Codex Frontier)`, `${name} (передовая модель Codex)`, `${name}（Codex 前沿模型）`)],
    [/^(.+) \(Codex Fast\)$/, (_, name) => L(`${name} (Codex Fast)`, `${name} (быстрая модель Codex)`, `${name}（Codex 快速模型）`)],
    [/^Перевод запроса пользователя \(User → EN\)…$/, () => L('Translating the user prompt into English…', 'Перевод запроса пользователя на английский…', '正在将用户提示翻译为英文…')],
    [/^Запрос переведён \((.+) · (.+)с\) и отправлен Агенту$/, (_, pair, sec) => L(`Prompt translated (${pair} · ${sec}s) and sent to the Agent`, `Запрос переведён (${pair} · ${sec} с) и отправлен агенту`, `提示已翻译（${pair} · ${sec} 秒）并发送给智能体`)],
    [/^Перевод ответа агента \((.+?)(?: · чанк (.+))?\)…$/, (_, pair, chunk) => L(`Translating the Agent reply (${pair}${chunk ? ' · part ' + chunk : ''})…`, `Перевод ответа агента (${pair}${chunk ? ' · часть ' + chunk : ''})…`, `正在翻译智能体回复（${pair}${chunk ? ' · 分段 ' + chunk : ''}）…`)],
    [/^Ответ переведён \((.+) · (.+)с\)$/, (_, pair, sec) => L(`Reply translated (${pair} · ${sec}s)`, `Ответ переведён (${pair} · ${sec} с)`, `回复已翻译（${pair} · ${sec} 秒）`)],
    [/^Сервер моделей ответил HTTP (\d+)\.$/, (_, code) => L(`Model server returned HTTP ${code}.`, `Сервер моделей ответил HTTP ${code}.`, `模型服务器返回 HTTP ${code}。`)],
    [/^Перевод(?: выполнен| User → EN) \((\d+) мс\): ([\s\S]*)$/, (_, ms, result) => L(`Translation (${ms} ms): ${result}`, `Перевод (${ms} мс): ${result}`, `翻译完成（${ms} 毫秒）：${result}`)],
    [/^translator_http_(\d+)$/, (_, code) => L(`Translator API returned HTTP ${code}`, `API переводчика вернул HTTP ${code}`, `翻译 API 返回 HTTP ${code}`)]
  ];
  for (const [pattern, replacement] of rules) if (pattern.test(text)) return text.replace(pattern, replacement);
  return text;
}

function formatEffortLabel(effort) {
  if (!effort) return '';
  const clean = String(effort).trim().toLowerCase();
  const map = {
    none: L('None', 'Без рассуждений', '无'),
    minimal: L('Minimal', 'Минимальный', '极低'),
    min: L('Minimal', 'Минимальный', '极低'),
    low: L('Low', 'Низкий', '低'),
    medium: L('Medium', 'Средний', '中'),
    standard: L('Standard', 'Стандартный', '标准'),
    high: L('High', 'Высокий', '高'),
    extended: L('Extended', 'Расширенный', '扩展'),
    xhigh: L('Extra High', 'Очень высокий', '超高'),
    max: L('Max', 'Максимальный', '最高'),
    ultra: L('Ultra', 'Ультра', '极限')
  };
  return map[clean] || effort;
}

function formatServiceTierLabel(tier) {
  if (!tier) return '';
  const clean = String(tier).trim().toLowerCase();
  const map = {
    default: L('Default', 'По умолчанию', '默认'),
    standard: L('Standard', 'Стандартный', '标准'),
    priority: L('Priority', 'Приоритетный', '优先'),
    fast: L('Fast', 'Быстрый', '快速'),
    flex: L('Flex', 'Гибкий', '灵活'),
    batch: L('Batch', 'Пакетный', '批处理'),
    ultrafast: L('Ultrafast', 'Сверхбыстрый', '极速'),
    auto: L('Auto', 'Авто', '自动')
  };
  return map[clean] || tier;
}

function formatCacheWindowLabel(win) {
  const clean = String(win || '30m').trim().toLowerCase();
  if (clean === '12h') return L('12h', '12ч', '12小时');
  if (clean === '30m') return L('30m', '30м', '30分钟');
  return win;
}
function applyUiLanguage(lang) {
  currentUiLang = ['en', 'ru', 'zh'].includes(lang) ? lang : 'en';
  document.documentElement.lang = currentUiLang;
  document.title = tr('page.title');
  for (const btn of document.querySelectorAll('[data-ui-lang]')) {
    btn.classList.toggle('active', btn.dataset.uiLang === currentUiLang);
  }
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (key && I18N[currentUiLang]?.[key]) {
      el.textContent = I18N[currentUiLang][key];
    }
  }
  for (const attribute of ['placeholder', 'title', 'aria-label']) {
    for (const el of document.querySelectorAll(`[data-i18n-${attribute}]`)) {
      const key = el.getAttribute(`data-i18n-${attribute}`);
      if (key && I18N[currentUiLang]?.[key]) el.setAttribute(attribute, tr(key));
    }
  }
  const activeNav = document.querySelector('.nav.active');
  if (activeNav?.dataset.tab) {
    activateTab(activeNav.dataset.tab);
  }
  if (state) {
    renderSidebarTranslatorBox();
    renderDashboard();
    renderEconomics();
    renderConnections();
    renderProviderHub();
    renderRecommendationBox();
    renderModels();
    renderJob();
    updateConnectionLabels();
  }
  if (typeof liveChatLastData === 'object' && liveChatLastData) {
    renderLiveChat(liveChatLastData);
  }
  renderProbeResult();
  status(localizeMessage($('save-status').textContent));
}

function element(tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function status(text) {
  $('save-status').textContent = text;
}

function notify(text) {
  $('notice').textContent = text;
  $('notice').classList.remove('hidden');
  setTimeout(() => $('notice').classList.add('hidden'), 6000);
}

function renderProbeResult() {
  if (!probeResult) return;
  $('dash-probe-result').textContent = probeResult.pending
    ? L('Testing translation with the selected model…', 'Проверка перевода с выбранной моделью…', '正在使用所选模型测试翻译…')
    : `${probeResult.success ? '' : ''} ${probeResult.success ? L('Success:', 'Успешно:', '成功：') : L('Error:', 'Ошибка:', '错误：')} ${localizeMessage(probeResult.detail)}`;
}

async function request(action, payload = {}) {
  const transportFetch =
    typeof window !== 'undefined' && typeof window.sidecar?.fetch === 'function'
      ? window.sidecar.fetch.bind(window.sidecar)
      : fetch;
  const doPost = async () => {
    const headers = { 'content-type': 'application/json' };
    if (typeof window !== 'undefined' && window.__CT_ADMIN_TOKEN__) {
      headers['x-codex-translate-token'] = window.__CT_ADMIN_TOKEN__;
    }
    return transportFetch('/api/action', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action, payload })
    });
  };
  let res = await doPost();
  if (res.status === 403 && typeof window !== 'undefined' && !window.sidecar?.fetch) {
    try {
      const jsText = await (await fetch('/renderer.js', { cache: 'no-store' })).text();
      const m = /^window\.__CT_ADMIN_TOKEN__\s*=\s*("[^"]+");/m.exec(jsText);
      if (m) {
        window.__CT_ADMIN_TOKEN__ = JSON.parse(m[1]);
        res = await doPost();
      }
    } catch {}
  }
  const data = await res.json();
  if (!data.ok) throw Error(localizeMessage(data.error || 'Request failed'));
  return data.value;
}

function enqueue(action, payload, after) {
  saving++;
  status(L('Saving…', 'Сохраняю…', '保存中…'));
  const next = pending.then(async () => {
    let ok = false;
    try {
      const value = await request(action, payload);
      await after?.(value);
      ok = true;
      return value;
    } catch (e) {
      status(L('Not saved', 'Не сохранено', '未保存'));
      notify(e.message);
      throw e;
    } finally {
      saving--;
      if (ok) status(timers.size || saving ? L('Saving…', 'Сохраняю…', '保存中…') : L('Saved automatically', 'Сохранено автоматически', '已自动保存'));
    }
  });
  pending = next.catch(() => {});
  return next;
}

function debounce(key, fn) {
  status(L('Saving…', 'Сохраняю…', '保存中…'));
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      fn();
    }, 500)
  );
}

function formatContext(tokens) {
  if (!tokens || tokens <= 0) return L('context unspecified', 'контекст не объявлен', '上下文未声明');
  if (tokens >= 1000000) return `${(tokens / 1000000).toFixed(1)}M ${L('tokens', 'токенов', '词元')}`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K ${L('tokens', 'токенов', '词元')}`;
  return `${tokens} ${L('tokens', 'токенов', '词元')}`;
}

function activateTab(tab) {
  if (!['chat', 'dashboard', 'economics', 'connections', 'models'].includes(tab)) return;
  for (const panel of document.querySelectorAll('.panel')) {
    panel.classList.toggle('hidden', panel.id !== tab);
  }
  for (const nav of document.querySelectorAll('.nav')) {
    nav.classList.toggle('active', nav.dataset.tab === tab);
  }
  $('title').textContent = {
    chat: tr('chat.title'),
    dashboard: tr('dash.title'),
    economics: tr('econ.title'),
    connections: tr('conn.title'),
    models: tr('models.title')
  }[tab];
  $('subtitle').textContent = {
    chat: tr('chat.subtitle'),
    dashboard: tr('dash.subtitle'),
    economics: tr('econ.subtitle'),
    connections: tr('conn.subtitle'),
    models: tr('models.subtitle')
  }[tab];
  if (tab === 'chat') {
    void pollLiveChat(false);
  } else if (tab === 'connections' && !detectedPresets && !scanningProviders) {
    void scanLocalProviders();
  }
}

function currentUiState() {
  const activeNav = document.querySelector('.nav.active');
  return {
    tab: activeNav?.dataset.tab || 'dashboard',
    uiLang: currentUiLang || 'en',
    econPeriod: selectedEconPeriod || 'all',
    connectionId: connectionId || null,
    modelSearch: $('model-search').value,
    modelProvider: $('model-provider').value,
    filterOnline: $('filter-online').checked,
    filterOffline: $('filter-offline').checked,
    filterUnchecked: $('filter-unchecked').checked,
    checkBatch: $('check-batch').value,
    translatorModelSearch: $('translator-model-search')?.value || '',
    translatorLanguageSearch: $('translator-language-search')?.value || ''
  };
}

function persistUiState() {
  if (!uiStateApplied || editing) return null;
  const next = currentUiState();
  if (state) state.uiState = next;
  return request('saveUiState', next).catch(() => {});
}

async function flush() {
  for (const [key, timer] of timers) {
    clearTimeout(timers.delete(key) ? timer : timer);
    if (key === 'connection') saveConnection();
    else if (key === 'translator') saveTranslator();
    else if (key === 'economicsPricing') saveCustomEconomicsPricing();
  }
  await persistUiState();
  await pending;
}

function renderSidebarTranslatorBox() {
  if (!state) return;
  if ($('brand-version')) $('brand-version').textContent = `v${state.version && typeof state.version === 'string' ? state.version : '1.0.0'}`;
  const t = state.translator || {};
  const hasProvider = t.hasProvider === true || !!(state.connections?.length && state.connections.find(c => c.id === (t.connectionId || state.selectedId))?.baseUrl);
  const hasModel = t.hasModel === true || !!(hasProvider && t.model);
  const interceptActive = state.routing?.interceptActive === true;
  const isOn = t.enabled === true && hasProvider && hasModel;
  const isTranslating = isOn && t.status?.state === 'translating';
  const pill = $('translator-pill');
  pill.className = 'route-pill ' + (!isOn ? 'base' : !interceptActive || isTranslating ? 'translating' : 'omni');
  pill.textContent = !isOn
    ? !hasProvider
      ? L('OFF · Add Provider', 'ВЫКЛ · Добавьте провайдер', '已关闭 · 请添加提供商')
      : !hasModel
        ? L('OFF · Select Model', 'ВЫКЛ · Выберите модель', '已关闭 · 请选择模型')
        : L('DISABLED (OFF)', 'Выключен', '已关闭')
    : !interceptActive
      ? L('ON · Enable Interception', 'ВКЛ · Включите перехват', '已开启 · 请启用拦截')
      : isTranslating
        ? `${localizeMessage(t.status?.phase) || L('Translating…', 'Перевод…', '翻译中…')}`
        : `${L('ENABLED (ON)', 'Включён', '已启用')} · ${t.model}`;
  $('btn-translator-on').classList.toggle('active', isOn);
  $('btn-translator-off').classList.toggle('active', !isOn);
  const __sw = $('translator-toggle-switch');
  if (__sw) __sw.checked = isOn;
  const __dot = $('side-status-dot');
  if (__dot) __dot.classList.toggle('on', isOn);
  const __lbl = $('side-status-label');
  if (__lbl) __lbl.textContent = isOn ? L('Active', 'Активен', '运行中') : L('Paused', 'Пауза', '已暂停');
  $('translator-nav-state').textContent = !isOn ? L('OFF', 'ВЫКЛ', '已关闭') : isTranslating ? '' : L('ON', 'ВКЛ', '已开启');
}

function translatorModelOptions(selected) {
  const options = [element('option', L('Select translator model', 'Выберите модель переводчика', '请选择翻译模型'))];
  options[0].value = '';
  const q = ($('translator-model-search')?.value || '').toLowerCase();
  const enabledList = state.models.filter(m => m.enabled);
  const sourceList = enabledList.length ? enabledList : state.models;
  const candidates = sourceList.filter(
    m =>
      (m.connectionName + ' - ' + m.id + ' ' + m.name).toLowerCase().includes(q) ||
      JSON.stringify([m.connectionId, m.id]) === selected
  );
  for (const m of candidates) {
    const o = element('option', `${localizeMessage(m.connectionName)} — ${m.id} (${formatContext(m.context)})`);
    o.value = JSON.stringify([m.connectionId, m.id]);
    options.push(o);
  }
  return options;
}

function fillTranslatorEfforts(selected) {
  const value = $('translator-model').value;
  const pair = value ? JSON.parse(value) : null;
  const m = pair && state.models.find(x => x.connectionId === pair[0] && x.id === pair[1]);
  const values = m?.efforts?.length ? m.efforts : ['none', 'low', 'medium', 'high'];
  $('translator-effort').replaceChildren(element('option', tr('dash.effortDefault')));
  $('translator-effort').firstChild.value = '';
  for (const eff of values) {
    const o = element('option', formatEffortLabel(eff));
    o.value = eff;
    $('translator-effort').append(o);
  }
  if (selected && [...$('translator-effort').options].some(o => o.value === selected)) {
    $('translator-effort').value = selected;
  }
}

function renderTranslatorLanguages(selectedCode) {
  const list = state.languages || [];
  const q = ($('translator-language-search')?.value || '').toLowerCase();
  const sel = $('translator-language');
  const names = new Intl.DisplayNames([uiLocale()], { type: 'language' });
  const displayName = language => names.of(language.code) || language.name;
  sel.replaceChildren();
  for (const l of list.filter(x => (displayName(x) + ' ' + x.name + ' ' + x.code).toLowerCase().includes(q) || x.code === selectedCode)) {
    const o = element('option', `${displayName(l)} [${l.code}]`);
    o.value = l.code;
    sel.append(o);
  }
  if (selectedCode && [...sel.options].some(o => o.value === selectedCode)) {
    sel.value = selectedCode;
  }
}

function formatCooldownShort(ms) {
  const sec = Math.max(1, Math.ceil(Number(ms || 0) / 1000));
  if (sec < 60) return `${sec}${L('s', 'с', '秒')}`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${min}${L('m', 'м', '分')} ${rem}${L('s', 'с', '秒')}` : `${min}${L('m', 'м', '分')}`;
}

function renderFailoverPanel() {
  const listEl = $('failover-route-list');
  const subEl = $('failover-effective-sub');
  const addSel = $('failover-add-select');
  if (!listEl || !state) return;

  const rh = state.routeHealth || { routes: [], effectiveRoute: null };
  const routes = Array.isArray(rh.routes) ? rh.routes : [];
  const fallbacks = Array.isArray(state.translator?.fallbackRoutes) ? state.translator.fallbackRoutes : [];
  const googleStats = new Map(
    (Array.isArray(state.translator?.translatorModelStats) ? state.translator.translatorModelStats : []).map(s => [s.model, s])
  );

  const cachePill = $('failover-cache-pill');
  if (cachePill) {
    const cs = state.translator?.cacheStats || { entries: 0, hits: 0 };
    cachePill.textContent = L(
      `Cache: ${cs.entries || 0} (${cs.hits || 0} hits)`,
      `Кэш: ${cs.entries || 0} (${cs.hits || 0} хит.)`,
      `缓存: ${cs.entries || 0} (${cs.hits || 0} 命中)`
    );
    cachePill.className = `failover-pill ${(cs.hits || 0) > 0 ? 'healthy' : 'ready'}`;
  }

  const tier3Pill = $('failover-tier3-pill');
  if (tier3Pill) {
    const ready = state.translator?.codexBackendReady === true;
    const cascadeOn = state.translator?.enableCascade !== false;
    tier3Pill.textContent = !cascadeOn
      ? L('Tier-3 Luna: OFF', 'Tier-3 Luna: ВЫКЛ', '三级 Luna: 关闭')
      : ready
        ? L('Tier-3 Luna Ready', 'Tier-3 Luna готов', '三级 Luna 就绪')
        : L('○ Tier-3 Luna (no auth)', '○ Tier-3 Luna (нет auth)', '○ 三级 Luna (未登录)');
    tier3Pill.className = `failover-pill ${cascadeOn && ready ? 'healthy' : 'ready'}`;
  }

  const backupStatus = $('failover-backup-key-status');
  if (backupStatus) {
    const has2 = state.translator?.hasCustomApiKey2 === true;
    backupStatus.textContent = has2
      ? L('Encrypted key active', 'Зашифрованный ключ активен', '加密备用密钥已启用')
      : L('Not set', 'Не задан', '未设置');
    backupStatus.className = `failover-pill ${has2 ? 'healthy' : 'ready'}`;
  }

  if (subEl) {
    const eff = rh.effectiveRoute;
    if (eff) {
      const via = eff.priority === 0
        ? L('Primary active', 'Работает основная модель', '主模型活跃')
        : L(`Auto-failover → Fallback #${eff.priority}`, `Авто-резерв → Резерв #${eff.priority}`, `自动回退 → 备用 #${eff.priority}`);
      subEl.textContent = `${via}: ${eff.connectionName} · ${eff.model}`;
    } else {
      subEl.textContent = L('No active translation route configured.', 'Активный маршрут перевода не настроен.', '尚未配置翻译路由。');
    }
  }

  listEl.replaceChildren();
  if (!routes.length) {
    listEl.append(element('div', L('Add a translator provider and model to build a failover chain.', 'Добавьте провайдер и модель переводчика.', '请先添加翻译提供商与模型。'), 'muted'));
  } else {
    routes.forEach((r, idx) => {
      const isPrimary = idx === 0;
      const isCooling = r.status === 'cooldown';
      const row = element('div', null, `failover-row${isPrimary ? ' primary' : ''}${isCooling ? ' cooldown' : ''}`);
      const roleLabel = isPrimary ? L('PRIMARY', 'ОСНОВНОЙ', '主路由') : `#${idx}`;
      row.append(element('span', roleLabel, 'failover-role'));

      const main = element('div', null, 'failover-main');
      main.append(element('strong', r.model || '—'));
      const metaParts = [localizeMessage(r.connectionName || r.connectionId)];
      if (Number.isFinite(r.lastLatencyMs) && r.lastLatencyMs > 0) metaParts.push(`${r.lastLatencyMs} ms`);
      const gStat = googleStats.get(r.model);
      if (gStat?.ewmaMs && gStat.samples >= 2) metaParts.push(`EWMA ${gStat.ewmaMs} ms`);
      if ((r.successCount || 0) > 0 || (r.errorCount || 0) > 0) {
        metaParts.push(`${r.successCount || 0}/${r.errorCount || 0}`);
      }
      if (r.remainingRequests !== null && r.remainingRequests !== undefined && r.limitRequests) {
        metaParts.push(`RPD ${r.remainingRequests}/${r.limitRequests}`);
      }
      if (r.remainingTokens !== null && r.remainingTokens !== undefined && r.limitTokens) {
        metaParts.push(`TPM ${r.remainingTokens}/${r.limitTokens}`);
      }
      if (r.lastErrorReason && isCooling) metaParts.push(r.lastErrorReason);
      main.append(element('span', metaParts.join(' · ')));
      row.append(main);

      let pillText = L('○ Ready', '○ Готов', '○ 就绪');
      let pillClass = 'ready';
      if (isCooling) {
        pillText = `${formatCooldownShort(r.cooldownRemainingMs)}`;
        pillClass = 'cooldown';
      } else if (r.status === 'healthy') {
        pillText = L('● Healthy', '● Активен', '● 健康');
        pillClass = 'healthy';
      }
      row.append(element('span', pillText, `failover-pill ${pillClass}`));

      const actions = element('div', null, 'failover-actions');
      if (!isPrimary) {
        const fbIndex = idx - 1;
        if (fbIndex > 0) {
          const upBtn = element('button', '↑', 'secondary');
          upBtn.type = 'button';
          upBtn.title = L('Move up', 'Выше', '上移');
          upBtn.onclick = () => {
            const next = fallbacks.slice();
            [next[fbIndex - 1], next[fbIndex]] = [next[fbIndex], next[fbIndex - 1]];
            enqueue('saveFallbackRoutes', { fallbackRoutes: next }, () => reload(true));
          };
          actions.append(upBtn);
        }
        if (fbIndex < fallbacks.length - 1) {
          const downBtn = element('button', '↓', 'secondary');
          downBtn.type = 'button';
          downBtn.title = L('Move down', 'Ниже', '下移');
          downBtn.onclick = () => {
            const next = fallbacks.slice();
            [next[fbIndex], next[fbIndex + 1]] = [next[fbIndex + 1], next[fbIndex]];
            enqueue('saveFallbackRoutes', { fallbackRoutes: next }, () => reload(true));
          };
          actions.append(downBtn);
        }
        const delBtn = element('button', '', 'quiet');
        delBtn.type = 'button';
        delBtn.title = L('Remove fallback', 'Удалить резерв', '移除备用');
        delBtn.onclick = () => {
          const next = fallbacks.filter((_, i) => i !== fbIndex);
          enqueue('saveFallbackRoutes', { fallbackRoutes: next }, () => reload(true));
        };
        actions.append(delBtn);
      }
      row.append(actions);
      listEl.append(row);
    });
  }

  if (addSel && document.activeElement !== addSel) {
    const prevVal = addSel.value;
    const used = new Set(routes.map(r => `${r.connectionId}::${r.model}`));
    const opts = [element('option', L('Select backup provider & model…', 'Выберите резервную модель…', '选择备用提供商和模型…'))];
    opts[0].value = '';
    const sourceModels = state.models.filter(m => m.enabled).length ? state.models.filter(m => m.enabled) : state.models;
    for (const m of sourceModels) {
      if (used.has(`${m.connectionId}::${m.id}`)) continue;
      const o = element('option', `${localizeMessage(m.connectionName)} — ${m.id}`);
      o.value = JSON.stringify([m.connectionId, m.id]);
      opts.push(o);
    }
    addSel.replaceChildren(...opts);
    if (prevVal && [...addSel.options].some(o => o.value === prevVal)) addSel.value = prevVal;
  }
}

function renderDashboard() {
  if (!state) return;
  const t = state.translator || {};
  const hasProvider = t.hasProvider === true || !!(state.connections?.length && state.connections.find(c => c.id === (t.connectionId || state.selectedId))?.baseUrl);
  const hasModel = t.hasModel === true || !!(hasProvider && t.model);
  const interceptActive = state.routing?.interceptActive === true;
  const isOn = t.enabled === true && hasProvider && hasModel;
  const wasEditing = editing;
  editing = true;

  $('translator-enabled').checked = isOn;
  $('translator-auto-language').checked = t.autoLanguage !== false;
  if ($('translator-show-indicators')) $('translator-show-indicators').checked = t.showIndicators === true;
  if ($('translator-auto-attach')) $('translator-auto-attach').checked = t.antigravityAutoAttach !== false;
  if ($('translator-enable-cascade')) $('translator-enable-cascade').checked = t.enableCascade !== false;
  if ($('translator-auto-fallback')) $('translator-auto-fallback').checked = t.autoFallback === true;
  if ($('translator-allow-paid-routers')) $('translator-allow-paid-routers').checked = t.allowPaidRouterModels === true;
  if ($('connection-include-paid')) $('connection-include-paid').checked = t.allowPaidRouterModels === true;
  if ($('translator-check-updates')) $('translator-check-updates').checked = t.checkUpdates !== false;
  const agyModeVal = ['cdp_native', 'translate', 'native'].includes(t.antigravityOutputMode) ? t.antigravityOutputMode : 'native';
  if ($('antigravity-output-mode') && document.activeElement !== $('antigravity-output-mode')) {
    $('antigravity-output-mode').value = agyModeVal;
  }
  if ($('live-chat-output-mode') && document.activeElement !== $('live-chat-output-mode')) {
    $('live-chat-output-mode').value = agyModeVal;
  }
  if ($('translator-instructions') && document.activeElement !== $('translator-instructions')) {
    $('translator-instructions').value = t.instructions || '';
  }

  const selectedPair = t.connectionId && t.model ? JSON.stringify([t.connectionId, t.model]) : '';
  if (document.activeElement !== $('translator-model')) {
    $('translator-model').replaceChildren(...translatorModelOptions(selectedPair));
    if (selectedPair && [...$('translator-model').options].some(o => o.value === selectedPair)) {
      $('translator-model').value = selectedPair;
    }
    fillTranslatorEfforts(t.effort || '');
  }
  if (document.activeElement !== $('translator-language')) {
    renderTranslatorLanguages(t.targetLanguage || 'ru');
  }

  const st = t.status || {};
  const badge = $('translator-status-badge');
  if (!hasProvider) {
    badge.textContent = L('Not configured · Add API provider', 'Не настроен · Добавьте API-провайдер', '未配置 · 请添加 API 提供商');
  } else if (!hasModel) {
    badge.textContent = L('Not configured · Select translator model', 'Не настроен · Выберите модель переводчика', '未配置 · 请选择翻译模型');
  } else if (!isOn) {
    badge.textContent = L('Translator DISABLED (OFF)', 'Переводчик Выключен', '翻译器已关闭');
  } else if (!interceptActive) {
    badge.textContent = L('ENABLED · Interception bridge inactive', 'ВКЛЮЧЕН · Мост перехвата отключён', '已开启 · 拦截桥未激活');
  } else if (st.state === 'translating') {
    badge.textContent = `${localizeMessage(st.phase) || L('Translating…', 'Идёт перевод…', '正在翻译…')}`;
  } else if (t.autoLanguage !== false) {
    badge.textContent = L('ENABLED (ON) · Priority #1 (prompt language)', 'Включён · Приоритет №1 (язык запроса)', '已启用 · 优先级 #1（提问语言）');
  } else {
    badge.textContent = `${L('ENABLED (ON) · Priority #2', 'Включён · Приоритет №2', '已启用 · 优先级 #2')} (${t.targetLanguage || 'ru'})`;
  }

  const livePill = $('translator-live-pill');
  if (livePill) {
    if (!hasProvider) {
      livePill.className = 'route-pill base';
      livePill.textContent = L('Not configured: add an API provider on the "API Providers" tab', 'Не настроен: добавьте API-провайдер на вкладке «API-провайдеры»', '未配置：请在“API 提供商”标签页添加提供商');
    } else if (!hasModel) {
      livePill.className = 'route-pill base';
      livePill.textContent = L('Not configured: select a translator model', 'Не настроен: выберите модель переводчика', '未配置：请选择翻译器模型');
    } else if (!isOn) {
      livePill.className = 'route-pill base';
      livePill.textContent = L('Translator is OFF', 'Переводчик выключен', '翻译器已关闭');
    } else if (!interceptActive) {
      livePill.className = 'route-pill translating';
      livePill.textContent = L('Interception bridge is off — click "Install / Enable Interception"', 'Мост перехвата отключён — нажмите «Установить / Включить перехват»', '拦截桥已关闭 — 请点击“安装 / 启用拦截”');
    } else if (st.state === 'translating') {
      livePill.className = 'route-pill translating';
      livePill.textContent = `${localizeMessage(st.phase) || L('Translating message…', 'перевод сообщения…', '正在翻译消息…')}`;
    } else if (st.state === 'error') {
      livePill.className = 'route-pill base';
      livePill.textContent = `${L('Translation error:', 'Ошибка перевода:', '翻译错误:')} ${localizeMessage(st.reason || 'unknown')}`;
    } else if (st.phase) {
      livePill.className = 'route-pill omni';
      livePill.textContent = `${L('Confirmed:', 'Подтверждено:', '已确认:')} ${localizeMessage(st.phase)}`;
    } else {
      livePill.className = 'route-pill omni';
      livePill.textContent = `${L('Ready to translate', 'Готов к переводу', '准备就绪')} (${L('User → EN · Agent', 'Пользователь → EN · Агент', '用户 → 英文 · 智能体')} → ${(t.targetLanguage || 'ru').toUpperCase()})`;
    }
  }

  const recentBox = $('translator-recent-list');
  if (recentBox) {
    recentBox.replaceChildren();
    const recent = Array.isArray(t.recentTranslations) ? t.recentTranslations : [];
    if (!recent.length) {
      recentBox.append(
        element(
          'div',
          L('Translation log is empty — send a message in any connected client (Codex, Antigravity, Grok, Claude Code, Kimi, OpenCode) to see live confirmation (User → EN → Agent → Your Language).', 'Журнал переводов пуст — отправьте сообщение в любом подключённом клиенте (Codex, Antigravity, Grok, Claude Code, Kimi, OpenCode), чтобы увидеть подтверждение перевода в реальном времени.', '翻译日志为空 — 在任意已连接的客户端（Codex、Antigravity、Grok、Claude Code、Kimi、OpenCode）发送一条消息即可查看实时翻译记录。'),
          'muted'
        )
      );
    } else {
      for (const item of recent.slice(0, 20)) {
        const row = element('div', null, 'translator-recent-item');
        const dirLabel =
          item.direction === 'user->agent'
            ? L('User prompt translated & sent to Agent (User → EN)', 'Запрос пользователя переведён и отправлен Агенту (пользователь → EN)', '用户提问已翻译并发送给 智能体 (用户 → EN)')
            : L('Agent response translated for User (Agent → User)', 'Ответ Агента переведён для пользователя (агент → пользователь)', '智能体 回复已翻译为用户语言 (智能体 → 用户)');
        const langPair = `${(item.sourceLanguage || '').toUpperCase()} → ${(item.targetLanguage || '').toUpperCase()}`;
        const sec = ((item.durationMs || 0) / 1000).toFixed(1) + L('s', 'с', '秒');
        const top = element('div', null, 'translator-recent-meta');
        top.append(
          element('strong', `${dirLabel} [${langPair}]`),
          element('span', `${item.model || ''} · ${sec} · ${item.at ? new Date(item.at).toLocaleTimeString(uiLocale()) : ''}`)
        );
        const pairBox = element('div', null, 'translator-recent-pair');
        const origCol = element('div', null, 'translator-recent-col');
        origCol.append(
          element('span', L('Original', 'Оригинал', '原文'), 'translator-recent-label'),
          element('div', item.originalPreview || '', 'translator-recent-text muted')
        );
        const transCol = element('div', null, 'translator-recent-col translated');
        transCol.append(
          element('span', L('Translated', 'Перевод', '译文'), 'translator-recent-label'),
          element('div', item.translatedPreview || '', 'translator-recent-text')
        );
        pairBox.append(origCol, transCol);
        row.append(top, pairBox);
        recentBox.append(row);
      }
    }
  }

  const activeClients = Array.isArray(state.routing?.activeClients) ? state.routing.activeClients : [];
  $('dash-plugin-badge').textContent = interceptActive
    ? activeClients.length
      ? L(
          `Connected (${activeClients.length}): ${activeClients.join(', ')}`,
          `Подключены (${activeClients.length}): ${activeClients.join(', ')}`,
          `已连接 (${activeClients.length}): ${activeClients.join(', ')}`
        )
      : L('Interception active', 'Перехват активен', '拦截已激活')
    : L('Direct connection (no interception)', 'Прямое соединение (без перехвата)', '直连模式（未拦截）');

  $('stat-translator').textContent = isOn
    ? `${L('ON', 'ВКЛ', '已开启')} (${t.model} → ${t.targetLanguage || 'ru'})`
    : !hasProvider
      ? L('OFF (no provider added)', 'ВЫКЛ (провайдер не добавлен)', '已关闭（未添加提供商）')
      : !hasModel
        ? L('OFF (no model selected)', 'ВЫКЛ (модель не выбрана)', '已关闭（未选择模型）')
        : L('OFF', 'ВЫКЛ', '已关闭');
  if ($('stat-native-cdp')) {
    const nc = state.nativeCdp || {};
    if (nc.attached) {
      const ver = nc.appVersion ? `v${nc.appVersion}` : 'Desktop';
      const activeTag = nc.modeActive
        ? L('Active · 0% context leak', 'Активен · 0% утечек в контекст', '已激活 · 0% 上下文泄露')
        : L('Attached (standby)', 'Подключён (ожидание)', '已挂载（待机）');
      $('stat-native-cdp').textContent = `${activeTag} (${ver} · ${nc.pages || 1} win)`;
    } else if (nc.busy) {
      $('stat-native-cdp').textContent = L('Attaching via CDP…', 'Подключение по CDP…', '正在通过 CDP 挂载…');
    } else if (nc.error) {
      $('stat-native-cdp').textContent = `${nc.error}`;
    } else {
      $('stat-native-cdp').textContent = L('Not attached (click Attach CDP)', 'Не подключён (нажмите «Подключить чат»)', '未挂载（点击挂载 CDP）');
    }
  }
  $('stat-intercept').textContent = interceptActive
    ? `${L('Active', 'Активен', '已激活')} (${state.routing?.interceptUrl || L('local gateway', 'локальный шлюз', '本地网关')})`
    : state.routing?.externalBaseUrl
      ? `${L('Inactive (external:', 'Отключён (внешний:', '未激活（外部:')} ${state.routing.externalBaseUrl})`
      : L('Inactive (direct connection)', 'Отключён (прямое соединение)', '未激活（直连）');
  $('stat-gateway-port').textContent = state.gatewayPort ? `127.0.0.1:${state.gatewayPort} (${L('Online', 'Работает', '运行中')})` : L('Not running', 'Не запущен', '未运行');
  const uCount = t.stats?.userTranslatedCount || 0;
  const aCount = t.stats?.agentTranslatedCount || 0;
  $('stat-translated-counts').textContent = L(`${uCount} prompts / ${aCount} replies`, `${uCount} запросов / ${aCount} ответов`, `${uCount} 次提问 / ${aCount} 次回复`);
  const econKpi = state.economics?.kpi;
  if ($('stat-economics-summary')) {
    if (econKpi && econKpi.turnsCount > 0) {
      const sign = econKpi.netSavedUsd >= 0 ? '+' : '';
      $('stat-economics-summary').textContent =
        `${econKpi.tokensSavedTotal.toLocaleString(uiLocale())} ${L('tokens', 'токенов', '词元')} · ${sign}$${econKpi.netSavedUsd.toFixed(4)} (${econKpi.netSavingsPercent.toFixed(1)}%)`;
    } else {
      $('stat-economics-summary').textContent = `0 ${L('tokens', 'токенов', '词元')} · $0.0000`;
    }
  }

  renderFailoverPanel();
  editing = wasEditing;
}

function formatUsd(val, digits = 4) {
  const n = Number(val) || 0;
  const abs = Math.abs(n).toFixed(digits);
  return n < 0 ? `-$${abs}` : `$${abs}`;
}

function formatSignedUsd(val, digits = 4) {
  const n = Number(val) || 0;
  const abs = Math.abs(n).toFixed(digits);
  return n < 0 ? `-$${abs}` : `+$${abs}`;
}

const __traChartState = {
  mode: 'cumulative',
  showActual: true,
  showVirtual: true,
  rawSeries: [],
  buckets: [],
  hoverIdx: -1,
  bound: false,
  resizeObs: null
};

function fmtChartMoney(v, maxVal) {
  const n = Number(v) || 0;
  if (maxVal >= 100) return '$' + n.toFixed(0);
  if (maxVal >= 10) return '$' + n.toFixed(n === 0 ? 0 : 1);
  if (maxVal >= 1) return '$' + n.toFixed(2);
  return '$' + n.toFixed(3);
}

function fmtBucketLabel(tsMs, gran, step) {
  if (!tsMs) return '#' + step;
  const d = new Date(tsMs);
  const loc = uiLocale();
  if (gran === 'hour') {
    return d.toLocaleTimeString(loc, { hour: '2-digit', minute: '2-digit' });
  }
  if (gran === 'day') {
    return d.toLocaleDateString(loc, { month: 'short', day: 'numeric' });
  }
  return d.toLocaleDateString(loc, { month: 'short', day: 'numeric' });
}

function fmtBucketTooltipTime(tsMs, gran, count) {
  if (!tsMs) return L('Request batch', 'Пакет запросов', '请求批次') + ' (' + count + ')';
  const d = new Date(tsMs);
  const loc = uiLocale();
  const base = gran === 'hour'
    ? d.toLocaleString(loc, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(loc, { year: 'numeric', month: 'short', day: 'numeric' });
  return base + ' · ' + count + ' ' + L('turns', 'шаг.', '轮');
}

function buildChartBuckets(series = []) {
  if (!Array.isArray(series) || series.length === 0) return { gran: 'step', buckets: [] };
  const validTs = series.filter(s => s && s.at && !Number.isNaN(Date.parse(s.at)));
  const useTime = validTs.length >= Math.max(2, Math.floor(series.length * 0.6));

  if (!useTime) {
    let prevA = 0, prevV = 0;
    const buckets = series.map((s, idx) => {
      const cumA = Number(s.cumulativeActualUsd || 0);
      const cumV = Number(s.cumulativeVirtualUsd || 0);
      const dA = Math.max(0, cumA - prevA);
      const dV = Math.max(0, cumV - prevV);
      prevA = cumA; prevV = cumV;
      return {
        ts: 0,
        label: '#' + (s.step || idx + 1),
        step: s.step || idx + 1,
        count: 1,
        cumA, cumV, intA: dA, intV: dV
      };
    });
    return { gran: 'step', buckets };
  }

  const times = validTs.map(s => Date.parse(s.at));
  const minT = Math.min(...times);
  const maxT = Math.max(...times);
  const spanHours = Math.max(0.1, (maxT - minT) / 3600000);
  const gran = spanHours <= 60 ? 'hour' : spanHours <= 24 * 60 ? 'day' : 'week';

  const keyOf = ts => {
    const d = new Date(ts);
    if (gran === 'hour') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours());
    if (gran === 'day') return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const day = (d.getUTCDay() + 6) % 7;
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  };

  const map = new Map();
  let prevA = 0, prevV = 0;
  for (let i = 0; i < series.length; i++) {
    const s = series[i];
    const ts = s.at ? Date.parse(s.at) : minT;
    const k = keyOf(Number.isNaN(ts) ? minT : ts);
    const cumA = Number(s.cumulativeActualUsd || 0);
    const cumV = Number(s.cumulativeVirtualUsd || 0);
    const dA = Math.max(0, cumA - prevA);
    const dV = Math.max(0, cumV - prevV);
    prevA = cumA; prevV = cumV;
    if (!map.has(k)) {
      map.set(k, { ts: k, step: s.step || i + 1, count: 0, cumA, cumV, intA: 0, intV: 0 });
    }
    const b = map.get(k);
    b.count += 1;
    b.cumA = cumA;
    b.cumV = cumV;
    b.intA += dA;
    b.intV += dV;
  }

  const buckets = Array.from(map.values()).sort((a, b) => a.ts - b.ts).map(b => ({
    ...b,
    label: fmtBucketLabel(b.ts, gran, b.step)
  }));
  return { gran, buckets };
}

function drawExpenditureChart() {
  const canvas = $('econ-chart-canvas');
  const wrap = $('econ-chart-box');
  if (!canvas || !wrap) return;

  const rect = wrap.getBoundingClientRect();
  const W = Math.max(260, Math.floor(rect.width));
  const H = Math.max(180, Math.floor(rect.height));
  const dpr = Math.min(2, window.devicePixelRatio || 1);

  if (canvas.width !== Math.floor(W * dpr) || canvas.height !== Math.floor(H * dpr)) {
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const padL = 12;
  const padR = 68;
  const padT = 18;
  const padB = 28;
  const plotW = Math.max(60, W - padL - padR);
  const plotH = Math.max(60, H - padT - padB);

  const { gran, buckets } = buildChartBuckets(__traChartState.rawSeries);
  __traChartState.buckets = buckets;
  __traChartState.gran = gran;

  const granEl = $('econ-chart-granularity');
  if (granEl) {
    const gMap = {
      hour: L('Hourly', 'По часам', '按小时'),
      day: L('Daily', 'По дням', '按天'),
      week: L('Weekly', 'По неделям', '按周'),
      step: L('By step', 'По шагам', '按轮次')
    };
    granEl.textContent = gMap[gran] || gran;
  }

  if (!buckets.length) {
    ctx.fillStyle = '#71717a';
    ctx.font = '13px "Inter", "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(L('No expenditure data for the selected period.', 'Нет данных за выбранный период.', '所选周期暂无数据。'), padL + plotW / 2, padT + plotH / 2);
    return;
  }

  const isCum = __traChartState.mode === 'cumulative';
  const isPaper = document.documentElement.dataset.theme === 'paper';
  const colGridBase = isPaper ? '#d5cfc3' : '#323238';
  const colGridDash = isPaper ? '#e0dbd0' : '#232327';
  const colAxisText = isPaper ? '#71717a' : '#71717a';
  const colActual = isPaper ? '#1f8a62' : '#4db88a';
  const colVirtual = isPaper ? '#c44a55' : '#e06c75';
  const colFill = isPaper ? 'rgba(31, 138, 98, 0.13)' : 'rgba(77, 184, 138, 0.11)';
  const colVirtTagBg = isPaper ? '#f3dfe2' : '#3b2024';
  const colVirtTagFg = isPaper ? '#9e303b' : '#f2a2a8';
  const colActTagFg = isPaper ? '#f6f4ef' : '#111113';
  const colCalloutBg = isPaper ? 'rgba(246, 244, 239, 0.94)' : 'rgba(24, 24, 27, 0.92)';
  const colCalloutBorder = isPaper ? 'rgba(31, 138, 98, 0.35)' : 'rgba(77, 184, 138, 0.35)';

  const valsA = buckets.map(b => (isCum ? b.cumA : b.intA));
  const valsV = buckets.map(b => (isCum ? b.cumV : b.intV));
  let maxVal = 0.0001;
  if (__traChartState.showActual) maxVal = Math.max(maxVal, ...valsA);
  if (__traChartState.showVirtual) maxVal = Math.max(maxVal, ...valsV);
  maxVal *= 1.12;

  const xAt = i => (buckets.length <= 1 ? padL + plotW / 2 : padL + (i / (buckets.length - 1)) * plotW);
  const yAt = v => padT + plotH - Math.min(1, Math.max(0, v / maxVal)) * plotH;

  // Horizontal grid lines + right Y-axis labels
  ctx.lineWidth = 1;
  ctx.font = '11px "Inter", "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'left';
  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const ratio = i / ticks;
    const y = Math.round(padT + plotH * (1 - ratio)) + 0.5;
    ctx.beginPath();
    ctx.strokeStyle = i === 0 ? colGridBase : colGridDash;
    if (i > 0) ctx.setLineDash([3, 4]);
    else ctx.setLineDash([]);
    ctx.moveTo(padL, y);
    ctx.lineTo(W - padR, y);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = colAxisText;
    ctx.fillText(fmtChartMoney(maxVal * ratio, maxVal), W - padR + 8, y + 3.5);
  }

  // X-axis labels
  const maxLabels = Math.max(3, Math.floor(plotW / 86));
  const stride = Math.max(1, Math.ceil(buckets.length / maxLabels));
  ctx.fillStyle = colAxisText;
  ctx.font = '11px "Inter", "Segoe UI", system-ui, sans-serif';
  for (let i = 0; i < buckets.length; i++) {
    if (i % stride === 0 || i === buckets.length - 1) {
      const x = isCum ? xAt(i) : padL + ((i + 0.5) / buckets.length) * plotW;
      ctx.textAlign = i === 0 ? 'left' : i === buckets.length - 1 ? 'right' : 'center';
      ctx.fillText(buckets[i].label, x, H - 8);
    }
  }

  if (isCum) {
    // Semi-transparent savings area between Virtual and Actual
    if (__traChartState.showActual && __traChartState.showVirtual && buckets.length > 1) {
      ctx.beginPath();
      buckets.forEach((_, i) => {
        const x = xAt(i), y = yAt(valsV[i]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      for (let i = buckets.length - 1; i >= 0; i--) {
        ctx.lineTo(xAt(i), yAt(valsA[i]));
      }
      ctx.closePath();
      ctx.fillStyle = colFill;
      ctx.fill();
    }

    // Virtual (Without translation) dashed line
    if (__traChartState.showVirtual) {
      ctx.beginPath();
      ctx.strokeStyle = colVirtual;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 4]);
      ctx.lineJoin = 'round';
      buckets.forEach((_, i) => {
        const x = xAt(i), y = yAt(valsV[i]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Actual (EN + cache) solid line
    if (__traChartState.showActual) {
      ctx.beginPath();
      ctx.strokeStyle = colActual;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      buckets.forEach((_, i) => {
        const x = xAt(i), y = yAt(valsA[i]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // Subtle savings gap callout pill near the right side
    if (__traChartState.showActual && __traChartState.showVirtual && buckets.length >= 2) {
      const ci = Math.max(0, Math.min(buckets.length - 1, Math.floor((buckets.length - 1) * 0.78)));
      const gapUsd = valsV[ci] - valsA[ci];
      const gapPct = valsV[ci] > 0 ? (gapUsd / valsV[ci]) * 100 : 0;
      if (gapUsd > 0.01 && Math.abs(yAt(valsA[ci]) - yAt(valsV[ci])) >= 8) {
        const label = '+' + '$' + gapUsd.toFixed(2) + ' (' + gapPct.toFixed(1) + '%)';
        ctx.font = '600 10.5px "Inter", "Segoe UI", system-ui, sans-serif';
        const tw = ctx.measureText(label).width;
        const pw = tw + 14;
        const ph = 20;
        const cx = Math.min(W - padR - pw - 8, Math.max(padL + 8, xAt(ci) - pw / 2));
        const cy = Math.min(padT + plotH - ph - 6, yAt(valsA[ci]) + 12);
        ctx.fillStyle = colCalloutBg;
        ctx.strokeStyle = colCalloutBorder;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(cx, cy, pw, ph, 4) : ctx.rect(cx, cy, pw, ph);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = colActual;
        ctx.textAlign = 'center';
        ctx.fillText(label, cx + pw / 2, cy + 13.5);
      }
    }

    // Right-axis TradingView-style end-value tags
    const lastIdx = buckets.length - 1;
    const drawEndTag = (y, text, bg, fg) => {
      const tagW = padR - 6;
      const tagH = 18;
      const tx = W - padR + 4;
      const ty = Math.min(padT + plotH - tagH / 2, Math.max(padT + tagH / 2, y)) - tagH / 2;
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(tx, ty, tagW, tagH, 3) : ctx.rect(tx, ty, tagW, tagH);
      ctx.fill();
      ctx.fillStyle = fg;
      ctx.font = '600 10.5px "Inter", "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(text, tx + tagW / 2, ty + 12.5);
    };
    const endA = valsA[lastIdx], endV = valsV[lastIdx];
    const yA = yAt(endA), yV = yAt(endV);
    const adjV = Math.abs(yV - yA) < 20 ? yA - 20 : yV;
    if (__traChartState.showVirtual) drawEndTag(adjV, '$' + endV.toFixed(endV >= 10 ? 0 : 2), colVirtTagBg, colVirtTagFg);
    if (__traChartState.showActual) drawEndTag(yA, '$' + endA.toFixed(endA >= 10 ? 0 : 2), colActual, colActTagFg);
  } else {
    // Interval grouped bars
    const slotW = plotW / buckets.length;
    const barGap = 2;
    const both = __traChartState.showActual && __traChartState.showVirtual;
    const barW = Math.max(2, Math.min(26, (slotW * 0.72 - (both ? barGap : 0)) / (both ? 2 : 1)));
    buckets.forEach((_, i) => {
      const cx = padL + (i + 0.5) * slotW;
      if (__traChartState.showVirtual) {
        const y = yAt(valsV[i]);
        const h = Math.max(1, padT + plotH - y);
        const bx = both ? cx - barW - barGap / 2 : cx - barW / 2;
        ctx.fillStyle = 'rgba(224, 108, 117, 0.72)';
        ctx.fillRect(bx, y, barW, h);
      }
      if (__traChartState.showActual) {
        const y = yAt(valsA[i]);
        const h = Math.max(1, padT + plotH - y);
        const bx = both ? cx + barGap / 2 : cx - barW / 2;
        ctx.fillStyle = '#4db88a';
        ctx.fillRect(bx, y, barW, h);
      }
    });
  }

  // Hover Crosshair + Active Point Dots
  const hIdx = __traChartState.hoverIdx;
  if (hIdx >= 0 && hIdx < buckets.length) {
    const hx = isCum ? xAt(hIdx) : padL + ((hIdx + 0.5) / buckets.length) * plotW;
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(237, 237, 239, 0.25)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.moveTo(Math.round(hx) + 0.5, padT);
    ctx.lineTo(Math.round(hx) + 0.5, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    if (isCum) {
      if (__traChartState.showVirtual) {
        ctx.beginPath(); ctx.fillStyle = '#e06c75'; ctx.arc(hx, yAt(valsV[hIdx]), 4, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#111113'; ctx.lineWidth = 1.5; ctx.stroke();
      }
      if (__traChartState.showActual) {
        ctx.beginPath(); ctx.fillStyle = '#4db88a'; ctx.arc(hx, yAt(valsA[hIdx]), 4, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#111113'; ctx.lineWidth = 1.5; ctx.stroke();
      }
    }
  }

  // Summary Footer Variance
  const lastB = buckets[buckets.length - 1];
  const diff = lastB.cumV - lastB.cumA;
  const pct = lastB.cumV > 0 ? (diff / lastB.cumV) * 100 : 0;
  const sRight = $('econ-chart-summary-right');
  if (sRight) {
    sRight.textContent = (diff >= 0 ? '+' : '-') + '$' + Math.abs(diff).toFixed(2) + ' (' + pct.toFixed(1) + '%) ' + L('variance', 'разница', '差异');
    sRight.style.color = diff >= 0 ? 'var(--pos)' : 'var(--neg)';
  }
}

function bindChartInteractions() {
  if (__traChartState.bound) return;
  __traChartState.bound = true;

  const canvas = $('econ-chart-canvas');
  const tip = $('econ-chart-tooltip');
  const wrap = $('econ-chart-box');

  const btnCum = $('chart-mode-cum');
  const btnInt = $('chart-mode-int');
  if (btnCum) btnCum.onclick = () => {
    __traChartState.mode = 'cumulative';
    btnCum.classList.add('active'); btnInt?.classList.remove('active');
    drawExpenditureChart();
  };
  if (btnInt) btnInt.onclick = () => {
    __traChartState.mode = 'interval';
    btnInt.classList.add('active'); btnCum?.classList.remove('active');
    drawExpenditureChart();
  };

  const tVirt = $('chart-toggle-virtual');
  const tAct = $('chart-toggle-actual');
  if (tVirt) tVirt.onclick = () => {
    __traChartState.showVirtual = !__traChartState.showVirtual;
    if (!__traChartState.showVirtual && !__traChartState.showActual) __traChartState.showActual = true;
    tVirt.classList.toggle('off', !__traChartState.showVirtual);
    tAct?.classList.toggle('off', !__traChartState.showActual);
    drawExpenditureChart();
  };
  if (tAct) tAct.onclick = () => {
    __traChartState.showActual = !__traChartState.showActual;
    if (!__traChartState.showVirtual && !__traChartState.showActual) __traChartState.showVirtual = true;
    tAct.classList.toggle('off', !__traChartState.showActual);
    tVirt?.classList.toggle('off', !__traChartState.showVirtual);
    drawExpenditureChart();
  };

  if (canvas && tip && wrap) {
    canvas.addEventListener('mousemove', e => {
      const buckets = __traChartState.buckets;
      if (!buckets.length) { tip.classList.add('hidden'); return; }
      const r = canvas.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const plotW = Math.max(60, r.width - 80);
      const ratio = Math.min(1, Math.max(0, (mx - 12) / plotW));
      const idx = Math.round(ratio * (buckets.length - 1));
      if (idx !== __traChartState.hoverIdx) {
        __traChartState.hoverIdx = idx;
        drawExpenditureChart();
      }
      const b = buckets[idx];
      const isCum = __traChartState.mode === 'cumulative';
      const vA = isCum ? b.cumA : b.intA;
      const vV = isCum ? b.cumV : b.intV;
      const saved = vV - vA;
      const pct = vV > 0 ? (saved / vV) * 100 : 0;

      tip.replaceChildren();
      const tEl = element('div', fmtBucketTooltipTime(b.ts, __traChartState.gran, b.count), 'ct-time');
      const r1 = element('div', '', 'ct-row');
      r1.append(element('span', L('Without translation', 'Без перевода', '无翻译'), 'ct-label'), element('span', '$' + vV.toFixed(4), 'ct-val'));
      const r2 = element('div', '', 'ct-row');
      r2.append(element('span', L('Actual (EN + cache)', 'Факт (EN + кэш)', '实际 (EN + 缓存)'), 'ct-label'), element('span', '$' + vA.toFixed(4), 'ct-val'));
      const r3 = element('div', '', 'ct-row');
      r3.append(element('span', L('Net saved', 'Экономия', '净节省'), 'ct-label'), element('span', (saved >= 0 ? '+$' : '-$') + Math.abs(saved).toFixed(4) + ' (' + pct.toFixed(1) + '%)', 'ct-val ' + (saved >= 0 ? 'pos' : 'neg')));
      tip.append(tEl, r1, r2, r3);
      tip.classList.remove('hidden');

      const tipW = tip.offsetWidth || 200;
      const tx = mx + 14 + tipW > r.width - 10 ? mx - tipW - 14 : mx + 14;
      tip.style.left = Math.max(8, tx) + 'px';
      tip.style.top = '18px';
    });

    canvas.addEventListener('mouseleave', () => {
      __traChartState.hoverIdx = -1;
      tip.classList.add('hidden');
      drawExpenditureChart();
    });
  }

  if (typeof ResizeObserver !== 'undefined' && wrap) {
    __traChartState.resizeObs = new ResizeObserver(() => {
      if (wrap.offsetWidth > 0 && wrap.offsetHeight > 0) drawExpenditureChart();
    });
    __traChartState.resizeObs.observe(wrap);
  }
}

function renderCumulativeChart(series = []) {
  __traChartState.rawSeries = Array.isArray(series) ? series : [];
  bindChartInteractions();
  drawExpenditureChart();
}

function renderEconomics() {
  if (!state?.economics || !$('economics')) return;
  const econ = state.economics;
  const periods = econ.periods || {};
  const periodLabels = {
    today: tr('econ.period.today'),
    week: tr('econ.period.week'),
    month: tr('econ.period.month'),
    all: tr('econ.period.all')
  };
  const activePeriodObj =
    periods[selectedEconPeriod] ||
    periods.all || {
      key: 'all',
      label: periodLabels.all,
      kpi: econ.kpi || {},
      byModel: econ.byModel || [],
      blocks: econ.blocks || {},
      inputStructure: econ.inputStructure || {},
      series: econ.series || [],
      recentTurns: econ.recentTurns || []
    };
  const kpi = activePeriodObj.kpi || econ.kpi || {};
  const allKpi = econ.kpi || {};
  const bar = activePeriodObj.inputStructure || econ.inputStructure || {};
  const pricing = econ.pricing || {};
  const blocks = activePeriodObj.blocks || econ.blocks || {};
  const periodSeries = activePeriodObj.series || econ.series || [];
  const periodTurns = activePeriodObj.recentTurns || econ.recentTurns || [];
  const tokUnit = L('tok.', 'ток.', '词元');

  const navBadge = $('economics-nav-saved');
  if (navBadge) {
    navBadge.textContent =
      allKpi.turnsCount > 0
        ? `${allKpi.netSavedUsd >= 0 ? '+' : ''}${formatUsd(allKpi.netSavedUsd, 3)}`
        : '';
  }

  // Highlight active period button and card
  for (const btn of document.querySelectorAll('[data-econ-period]')) {
    btn.classList.toggle('active', btn.dataset.econPeriod === selectedEconPeriod);
  }
  // Show ONLY the selected period card + Translator Usage Widget side-by-side at top
  const topRow = $('econ-top-row');
  if (topRow) {
    topRow.classList.toggle('all-period', selectedEconPeriod === 'all');
  }
  const pStrip = $('econ-period-cards-grid');
  if (pStrip) {
    pStrip.classList.toggle('hidden', selectedEconPeriod === 'all');
  }
  for (const card of document.querySelectorAll('[data-select-period]')) {
    const isSel = card.dataset.selectPeriod === selectedEconPeriod;
    card.classList.toggle('active-period', isSel);
    card.classList.toggle('hidden', !isSel);
  }
  const trUsage = activePeriodObj.translatorUsage || {};
  if ($('econ-trw-model-meta')) {
    const trModel = trUsage.activeTranslatorModel || state?.translator?.model || '—';
    const trInRate = Number(trUsage.priceInPerMillion ?? 0).toFixed(2);
    const trOutRate = Number(trUsage.priceOutPerMillion ?? 0).toFixed(2);
    $('econ-trw-model-meta').textContent = `${trModel} ($${trInRate} / $${trOutRate} per 1M)`;
  }
  if ($('econ-trw-calls-badge')) {
    const cacheHits = Number(trUsage.cacheHitsCount || 0);
    const cacheSuffix = cacheHits > 0 ? ` · ${cacheHits} ${L('cache ($0)', 'кэш ($0)', '缓存 ($0)')}` : '';
    $('econ-trw-calls-badge').textContent = `${trUsage.callsCount || 0} ${L('translations', 'перев.', '次翻译')}${cacheSuffix}`;
  }
  if ($('econ-trw-cost')) {
    $('econ-trw-cost').textContent = formatUsd(trUsage.costUsd || 0, 5);
  }
  if ($('econ-trw-tokens')) {
    const srcTag =
      trUsage.unknownUsageCallsCount > 0
        ? ` · ${L('partial/unknown', 'часть неизв.', '部分未知')}`
        : trUsage.estimatedUsageCallsCount > 0 && trUsage.apiUsageCallsCount > 0
          ? ` · ${L('API+est.', 'API+оценка', 'API+估算')}`
          : trUsage.estimatedUsageCallsCount > 0
            ? ` · ${L('est.', 'оценка', '估算')}`
            : trUsage.apiUsageCallsCount > 0
              ? ' · API'
              : '';
    $('econ-trw-tokens').textContent =
      `${(trUsage.totalTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${(trUsage.inputTokens || 0).toLocaleString(uiLocale())} / ${(trUsage.outputTokens || 0).toLocaleString(uiLocale())})${srcTag}`;
  }
  if ($('econ-trw-avg')) {
    $('econ-trw-avg').textContent =
      `${formatUsd(trUsage.avgCostPerCallUsd || 0, 5)} · ${(trUsage.avgTokensPerCall || 0).toLocaleString(uiLocale())} ${tokUnit}`;
  }
  if ($('econ-trw-quota')) {
    const costVal = Number(trUsage.costUsd || 0);
    const quotaPct = Math.min(100, (costVal / 10) * 100);
    const leftUsd = Math.max(0, 10 - costVal);
    $('econ-trw-quota').textContent = `${quotaPct.toFixed(3)}% (${L('left', 'остаток', '剩余')} ${formatUsd(leftUsd, 4)})`;
  }
  const activePeriodLabel = periodLabels[selectedEconPeriod] || activePeriodObj.label || periodLabels.all;
  if ($('econ-active-period-badge')) {
    $('econ-active-period-badge').textContent = `${L('Period:', 'Период:', '统计周期:')} ${activePeriodLabel}`;
  }
  if ($('econ-spend-period-badge')) {
    $('econ-spend-period-badge').textContent = `${L('Period:', 'Период:', '统计周期:')} ${activePeriodLabel}`;
  }

  // Active Codex Model Banner
  if ($('econ-active-codex-model')) {
    $('econ-active-codex-model').textContent = econ.activeCodexModel || pricing.presetId || 'gpt-6.1-sol';
  }
  if ($('econ-active-codex-meta')) {
    const effortStr = econ.codexReasoningEffort
      ? ` · ${L('Effort:', 'Усилие:', '推理强度:')} ${formatEffortLabel(econ.codexReasoningEffort)}`
      : '';
    const tierStr = econ.codexServiceTier && econ.codexServiceTier !== 'default' ? ` · ${L('service tier:', 'уровень обслуживания:', '服务等级：')} ${formatServiceTierLabel(econ.codexServiceTier)}` : '';
    $('econ-active-codex-meta').textContent =
      econ.autoDetectModel !== false
        ? `${L('Auto by request model', 'Авто по модели запроса', '按请求模型自动匹配')}${effortStr}${tierStr}`
        : `${L('Manual tariff preset', 'Ручной выбор тарифа', '手动选择费率')} (${pricing.presetId || 'custom'})`;
    $('econ-active-codex-meta').className = 'route-pill ' + (econ.autoDetectModel !== false ? 'omni' : 'base');
  }
  if ($('econ-active-tariff-pill')) {
    const disc = Number(pricing.cacheDiscountPercent ?? 90).toFixed(0);
    const w30 =
      pricing.priceCacheWrite30mPerMillion !== undefined && pricing.priceCacheWrite30mPerMillion !== null
        ? ` · ${formatCacheWindowLabel('30m')}: $${Number(pricing.priceCacheWrite30mPerMillion).toFixed(2)}`
        : '';
    const w12 =
      pricing.priceCacheWrite12hPerMillion !== undefined && pricing.priceCacheWrite12hPerMillion !== null
        ? ` · ${formatCacheWindowLabel('12h')}: $${Number(pricing.priceCacheWrite12hPerMillion).toFixed(2)}`
        : '';
    $('econ-active-tariff-pill').textContent =
      `${L('Input:', 'Вход:', '输入：')} $${Number(pricing.priceInPerMillion ?? 0).toFixed(2)} · ${L('Cache:', 'Кэш:', '缓存：')} $${Number(pricing.priceCachedPerMillion ?? 0).toFixed(3)} (-${disc}%)${w30}${w12} · ${L('Output:', 'Выход:', '输出：')} $${Number(pricing.priceOutPerMillion ?? 0).toFixed(2)} / ${L('1M tokens', '1 млн токенов', '百万词元')}`;
  }
  if ($('econ-sync-status')) {
    if (econ.pricingSyncedAt) {
      const syncTime = new Date(econ.pricingSyncedAt).toLocaleTimeString(uiLocale());
      $('econ-sync-status').textContent = L(
        `OpenAI prices synced (${syncTime} · 4h auto)`,
        `Тарифы OpenAI обновлены (${syncTime} · авто 4ч)`,
        `OpenAI 价格已同步 (${syncTime} · 每 4 小时自动)`
      );
    } else {
      $('econ-sync-status').textContent = L('OpenAI Pricing (4h auto-sync)', 'Тарифы OpenAI (авто-обновление 4ч)', 'OpenAI 价格 (每 4 小时自动同步)');
    }
  }
  if ($('econ-auto-detect-model')) {
    $('econ-auto-detect-model').checked = econ.autoDetectModel !== false;
  }

  // Hero KPI Cards (for active period) — 2-decimal display, full precision on hover
  const savedUsdVal = kpi.netSavedUsd || 0;
  $('econ-kpi-saved-usd').textContent = formatSignedUsd(savedUsdVal, 2);
  $('econ-kpi-saved-usd').title = formatSignedUsd(savedUsdVal, 6);
  const pctSign = (kpi.netSavingsPercent || 0) >= 0 ? '+' : '';
  $('econ-kpi-saved-pct').textContent = `${pctSign}${(kpi.netSavingsPercent || 0).toFixed(1)}%`;
  $('econ-kpi-saved-pct').className = 'route-pill ' + (savedUsdVal >= 0 ? 'omni' : 'base');
  $('econ-kpi-saved-sub').textContent =
    `${L('Without translator:', 'Без переводчика:', '无翻译器:')} ${formatUsd(kpi.virtualTotalUsd, 2)} → ${L('With translator:', 'С переводчиком:', '启用翻译器:')} ${formatUsd(kpi.totalSpentUsd, 2)}`;
  $('econ-kpi-saved-sub').title =
    `${formatUsd(kpi.virtualTotalUsd, 6)} → ${formatUsd(kpi.totalSpentUsd, 6)}`;
  if ($('econ-kpi-nocache-benefit')) {
    const ncSaved = kpi.savedNoCacheUsd || 0;
    $('econ-kpi-nocache-benefit').textContent =
      `${L('Translator benefit without cache:', 'Выгода переводчика без учёта кэша:', '不含缓存的纯翻译收益:')} ${formatSignedUsd(ncSaved, 2)}`;
    $('econ-kpi-nocache-benefit').title = formatSignedUsd(ncSaved, 6);
  }

  const savedTokVal = kpi.tokensSavedTotal || 0;
  $('econ-kpi-saved-tokens').textContent = `${savedTokVal >= 0 ? '+' : ''}${savedTokVal.toLocaleString(uiLocale())} ${tokUnit}`;
  $('econ-kpi-turns-badge').textContent = `${L('Turns:', 'Шагов:', '轮次:')} ${kpi.turnsCount || 0}`;
  const actualTokTotal = kpi.totalActualTokens ?? (kpi.totalActualIn || 0) + (kpi.totalOutEn || 0);
  const virtualTokTotal = kpi.totalVirtualTokens ?? (kpi.totalVirtualIn || 0) + (kpi.totalVirtualOut || 0);
  if ($('econ-kpi-actual-tokens')) {
    $('econ-kpi-actual-tokens').textContent =
      `${L('Actual spent:', 'Потрачено по факту:', '实际消耗:')} ${actualTokTotal.toLocaleString(uiLocale())} ${tokUnit} (${L('without translator:', 'без переводчика:', '无翻译器:')} ${virtualTokTotal.toLocaleString(uiLocale())})`;
  }
  $('econ-kpi-saved-tokens-sub').textContent =
    `${L('Saved: In', 'Сэкономлено: Вход', '已节省：输入')} +${(kpi.inputSavedTokens || 0).toLocaleString(uiLocale())} · ${L('Out', 'Выход', '输出')} +${(kpi.outputSavedTokens || 0).toLocaleString(uiLocale())}`;

  $('econ-kpi-spent').textContent = formatUsd(kpi.totalSpentUsd, 2);
  $('econ-kpi-spent').title = formatUsd(kpi.totalSpentUsd, 6);
  $('econ-kpi-virtual').textContent = `${L('Without plugin:', 'Без плагина:', '无插件:')} ${formatUsd(kpi.virtualTotalUsd, 2)}`;
  $('econ-kpi-virtual').title = formatUsd(kpi.virtualTotalUsd, 6);
  $('econ-kpi-spent-sub').textContent =
    `${L('Model:', 'Модель:', '模型:')} ${formatUsd(kpi.modelSpentUsd, 2)} + ${L('Translator:', 'Переводчик:', '翻译器:')} ${formatUsd(kpi.translatorSpentUsd, 2)}`;
  $('econ-kpi-spent-sub').title =
    `Model: ${formatUsd(kpi.modelSpentUsd, 6)} + Translator: ${formatUsd(kpi.translatorSpentUsd, 6)}`;
  if ($('econ-kpi-raw-baseline-sub')) {
    $('econ-kpi-raw-baseline-sub').textContent =
      `${L('No trans & no cache:', 'Без перевода и кэша:', '无翻译无缓存:')} ${formatUsd(kpi.virtualNoCacheTotalUsd, 2)} (${L('total saved', 'общая выгода', '综合节省')} +${formatUsd(kpi.savedVsRawNoCacheUsd, 2)})`;
  }

  $('econ-kpi-cache-rate').textContent = `${(kpi.cacheHitRatePercent || 0).toFixed(1)}%`;
  $('econ-kpi-cache-usd').textContent = `${L('Cache saved:', 'Экономия на кэше:', '缓存节省：')} +${formatUsd(kpi.cacheSavedUsd, 2)}`;
  $('econ-kpi-cache-usd').title = `+${formatUsd(kpi.cacheSavedUsd, 6)}`;
  $('econ-kpi-cache-sub').textContent =
    `${L('Cached:', 'Из кэша:', '缓存命中:')} ${(kpi.totalInCached || 0).toLocaleString(uiLocale())} / ${(kpi.totalActualIn || 0).toLocaleString(uiLocale())} ${L('input tokens', 'входных токенов', '输入词元')}`;
  if ($('econ-kpi-cache-nat-sub')) {
    $('econ-kpi-cache-nat-sub').textContent =
      `${L('New input:', 'Новый вход:', '新输入:')} ${(kpi.totalInUncached || 0).toLocaleString(uiLocale())} ${tokUnit} · ${L('Out:', 'Выход:', '输出:')} ${(kpi.totalOutEn || 0).toLocaleString(uiLocale())} ${tokUnit}`;
  }

  // Populate Token Expense Breakdown Widget (Selected Period Only)
  const writeCostUsd = Number(kpi.totalCacheWriteCostUsd || 0);
  const uncachedCostUsd = Math.max(0, Number(kpi.actualUncachedCostUsd ?? 0) - writeCostUsd);
  const cachedCostUsd = Number(kpi.actualCachedCostUsd || 0);
  const outCostUsd = Number(kpi.actualOutCostUsd || 0);
  const transCostUsd = Number(kpi.translatorSpentUsd || 0);
  const totalCostForBar = Math.max(1e-9, uncachedCostUsd + cachedCostUsd + writeCostUsd + outCostUsd + transCostUsd);
  const pctShare = val => ((val / totalCostForBar) * 100).toFixed(1);

  const inUncTok = Math.max(0, Number(kpi.totalInUncached || 0) - Number(kpi.totalInCacheWrite || 0));
  const inCacheWriteTok = Number(kpi.totalInCacheWrite || 0);
  const inCachedTok = Number(kpi.totalInCached || 0);
  const outTok = Number(kpi.totalOutEn || 0);
  const transTok = Number(kpi.totalTranslatorTokens || 0);
  const totalAllTok = Number(kpi.totalActualTokens ?? inUncTok + inCacheWriteTok + inCachedTok + outTok) + transTok;

  const fmtCompactTok = n => {
    const v = Math.abs(Number(n) || 0);
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(v >= 10_000_000 ? 1 : 2)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(v >= 100_000 ? 0 : 1)}K`;
    return `${Math.round(v)}`;
  };
  if ($('econ-spend-avg-pill')) {
    const avgUsd = Number(kpi.avgCostPerTurnUsd ?? (kpi.turnsCount > 0 ? (kpi.totalSpentUsd || 0) / kpi.turnsCount : 0));
    const avgTok = Number(kpi.avgTokensPerTurn ?? (kpi.turnsCount > 0 ? Math.round((kpi.totalActualTokens || 0) / kpi.turnsCount) : 0));
    $('econ-spend-avg-pill').textContent =
      `${L('Avg / turn:', 'Среднее / шаг:', '平均 / 轮:')} ${formatUsd(avgUsd, 2)} · ${fmtCompactTok(avgTok)} ${tokUnit}`;
    $('econ-spend-avg-pill').title = `${formatUsd(avgUsd, 6)} · ${avgTok.toLocaleString(uiLocale())} ${tokUnit}`;
  }
  const hasSpend = uncachedCostUsd + cachedCostUsd + writeCostUsd + outCostUsd + transCostUsd > 0;
  if ($('econ-spend-seg-uncached')) $('econ-spend-seg-uncached').style.width = `${hasSpend ? (uncachedCostUsd / totalCostForBar) * 100 : 0}%`;
  if ($('econ-spend-seg-cached')) $('econ-spend-seg-cached').style.width = `${hasSpend ? (cachedCostUsd / totalCostForBar) * 100 : 0}%`;
  if ($('econ-spend-seg-write')) $('econ-spend-seg-write').style.width = `${hasSpend ? (writeCostUsd / totalCostForBar) * 100 : 0}%`;
  if ($('econ-spend-seg-output')) $('econ-spend-seg-output').style.width = `${hasSpend ? (outCostUsd / totalCostForBar) * 100 : 0}%`;
  if ($('econ-spend-seg-translator')) $('econ-spend-seg-translator').style.width = `${hasSpend ? (transCostUsd / totalCostForBar) * 100 : 0}%`;

  const setSpendRow = (id, tok, usd) => {
    const el = $(id);
    if (!el) return;
    const pct = hasSpend ? pctShare(usd) : '0.0';
    el.textContent = `${formatUsd(usd, 2)} · ${fmtCompactTok(tok)} · ${pct}%`;
    el.title = `${tok.toLocaleString(uiLocale())} ${tokUnit} · ${formatUsd(usd, 6)} (${pct}%)`;
  };
  setSpendRow('econ-spend-uncached-val', inUncTok, uncachedCostUsd);
  setSpendRow('econ-spend-cached-val', inCachedTok, cachedCostUsd);
  setSpendRow('econ-spend-write-val', inCacheWriteTok, writeCostUsd);
  setSpendRow('econ-spend-output-val', outTok, outCostUsd);
  setSpendRow('econ-spend-translator-val', transTok, transCostUsd);
  if ($('econ-spend-total-val')) {
    $('econ-spend-total-val').textContent = `${fmtCompactTok(totalAllTok)} ${tokUnit} · ${formatUsd(kpi.totalSpentUsd, 2)}`;
  }

  // Populate active Period Card
  for (const pKey of ['today', 'week', 'month']) {
    const pk = periods[pKey]?.kpi || {};
    const pTurns = pk.turnsCount || 0;
    const pActTok = pk.totalActualTokens ?? (pk.totalActualIn || 0) + (pk.totalOutEn || 0);
    const pSavedTok = pk.tokensSavedTotal || 0;
    const pSavedUsd = pk.netSavedUsd || 0;
    const pSavedPct = pk.netSavingsPercent || 0;
    if ($(`p-${pKey}-turns`)) $(`p-${pKey}-turns`).textContent = `${pTurns} ${L('turns', 'шаг.', '轮')}`;
    if ($(`p-${pKey}-tokens`)) {
      $(`p-${pKey}-tokens`).textContent =
        `${pActTok.toLocaleString(uiLocale())} ${tokUnit} (${L('cache', 'кэш', '缓存')} ${(pk.totalInCached || 0).toLocaleString(uiLocale())} / ${L('new', 'нов.', '新')} ${(pk.totalInUncached || 0).toLocaleString(uiLocale())})`;
    }
    if ($(`p-${pKey}-spent`)) {
      $(`p-${pKey}-spent`).textContent =
        `${formatUsd(pk.totalSpentUsd, 4)} (${L('no trans:', 'без пер.:', '无翻译:')} ${formatUsd(pk.virtualTotalUsd, 4)})`;
    }
    if ($(`p-${pKey}-cache`)) {
      $(`p-${pKey}-cache`).textContent =
        `${(pk.cacheHitRatePercent || 0).toFixed(1)}% · ${L('saved', 'сэкономлено', '节省')} +${formatUsd(pk.cacheSavedUsd, 4)}`;
    }
    if ($(`p-${pKey}-saved`)) {
      $(`p-${pKey}-saved`).textContent =
        `${pSavedTok >= 0 ? '+' : ''}${pSavedTok.toLocaleString(uiLocale())} ${tokUnit} · ${formatSignedUsd(pSavedUsd, 4)} (${pSavedPct >= 0 ? '+' : ''}${pSavedPct.toFixed(1)}%)`;
    }
  }

  // Populate Compact Sortable & Expandable Cost-by-Model Table
  window.__traModelSort ||= { key: 'costActualUsd', dir: 'desc' };
  window.__traModelExpanded ||= new Set();
  const byModelTbody = $('econ-by-model-tbody');
  const byModelTfoot = $('econ-by-model-tfoot');
  const byModelTable = $('econ-by-model-table');

  if (byModelTable && !byModelTable.__sortBound) {
    byModelTable.__sortBound = true;
    for (const th of byModelTable.querySelectorAll('th.sortable')) {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (window.__traModelSort.key === key) {
          window.__traModelSort.dir = window.__traModelSort.dir === 'desc' ? 'asc' : 'desc';
        } else {
          window.__traModelSort.key = key;
          window.__traModelSort.dir = key === 'model' ? 'asc' : 'desc';
        }
        for (const h of byModelTable.querySelectorAll('th.sortable')) {
          h.classList.toggle('sort-active', h === th);
        }
        renderEconomics();
      });
    }
  }

  if (byModelTbody) {
    byModelTbody.replaceChildren();
    if (byModelTfoot) byModelTfoot.replaceChildren();
    const rawRows = [...(activePeriodObj.byModel || [])];
    const sk = window.__traModelSort.key;
    const sd = window.__traModelSort.dir === 'asc' ? 1 : -1;
    rawRows.sort((a, b) => {
      if (sk === 'model') return String(a.model || '').localeCompare(String(b.model || '')) * sd;
      return ((Number(a[sk]) || 0) - (Number(b[sk]) || 0)) * sd;
    });

    if (!rawRows.length) {
      const row = element('tr');
      const td = element('td', tr('econ.table.empty'), 'empty');
      td.colSpan = 6;
      row.append(td);
      byModelTbody.append(row);
    } else {
      for (const m of rawRows) {
        const isExp = window.__traModelExpanded.has(m.model);
        const mainRow = element('tr', '', 'model-main-row' + (isExp ? ' expanded' : ''));
        const pr = m.pricing || {};

        const tdModel = element('td');
        const chev = element('span', '▸', 'expand-chevron');
        const nameEl = element('strong', m.model);
        tdModel.append(chev, nameEl);

        const tdTurns = element('td', String(m.turnsCount || 0), 'num-col');
        const tdCost = element('td', formatUsd(m.costActualUsd, 2), 'num-col');
        tdCost.title = formatUsd(m.costActualUsd, 6);

        const tdCache = element('td', (m.cacheHitRatePercent || 0).toFixed(1) + '%', 'num-col econ-pos');
        tdCache.title = L('Cache saved: ', 'Экономия на кэше: ', '缓存节省: ') + '+' + formatUsd(m.cacheSavedUsd, 4);

        const sTok = m.savedTokens || 0;
        const tdSavedTok = element('td', (sTok >= 0 ? '+' : '') + sTok.toLocaleString(uiLocale()), 'num-col ' + (sTok >= 0 ? 'econ-pos' : 'econ-neg'));

        const sUsd = m.savedUsd || 0;
        const tdBenefit = element('td', formatSignedUsd(sUsd, 2) + ' (' + ((m.savingsPercent || 0)).toFixed(1) + '%)', 'num-col ' + (sUsd >= 0 ? 'econ-pos' : 'econ-neg'));
        tdBenefit.title = formatSignedUsd(sUsd, 6);

        mainRow.append(tdModel, tdTurns, tdCost, tdCache, tdSavedTok, tdBenefit);
        mainRow.addEventListener('click', () => {
          if (window.__traModelExpanded.has(m.model)) window.__traModelExpanded.delete(m.model);
          else window.__traModelExpanded.add(m.model);
          renderEconomics();
        });
        byModelTbody.append(mainRow);

        if (isExp) {
          const detRow = element('tr', '', 'model-detail-row');
          const detTd = element('td');
          detTd.colSpan = 6;
          const grid = element('div', '', 'model-detail-grid');
          const kv = (k, v) => {
            const d = element('div', '', 'md-kv');
            d.append(element('span', k), element('strong', v));
            return d;
          };
          grid.append(
            kv(L('Base Rate ($/1M)', 'Базовый тариф ($/1M)', '基础费率 ($/1M)'), 'In $' + Number(pr.priceInPerMillion ?? 0).toFixed(2) + ' · Cache $' + Number(pr.priceCachedPerMillion ?? 0).toFixed(3) + ' · Out $' + Number(pr.priceOutPerMillion ?? 0).toFixed(2)),
            kv(L('Tokens (New / Cache / Out)', 'Токены (Нов / Кэш / Выход)', '词元 (新 / 缓存 / 输出)'), (m.inUncached || 0).toLocaleString(uiLocale()) + ' / ' + (m.inCached || 0).toLocaleString(uiLocale()) + ' / ' + (m.outEn || 0).toLocaleString(uiLocale())),
            kv(L('Exact Actual Cost', 'Точная стоимость', '精确实际成本'), formatUsd(m.costActualUsd, 6)),
            kv(L('Without Translator (cached)', 'Без переводчика (с кэшем)', '无翻译 (含缓存)'), formatUsd(m.costVirtualUsd, 6)),
            kv(L('Cache Saved', 'Экономия на кэше', '缓存节省'), '+' + formatUsd(m.cacheSavedUsd, 6)),
            kv(L('Benefit (No Cache)', 'Выгода без кэша', '无缓存收益'), formatSignedUsd(m.savedNoCacheUsd, 6)),
            kv(L('Raw Baseline (No Trans/Cache)', 'База без перевода и кэша', '无翻译无缓存基准'), formatUsd(m.costVirtualNoCacheUsd, 6)),
            kv(L('Total Benefit (Trans + Cache)', 'Общая выгода (Перевод + Кэш)', '总收益 (翻译 + 缓存)'), formatSignedUsd(m.totalSavedVsRawNoCacheUsd, 4) + ' (' + (m.totalSavingsVsRawPercent || 0).toFixed(1) + '%)')
          );
          detTd.append(grid);
          detRow.append(detTd);
          byModelTbody.append(detRow);
        }
      }

      if (byModelTfoot) {
        const ftr = element('tr');
        ftr.append(
          element('td', L('Total', 'Итого', '总计') + ' (' + rawRows.length + ')'),
          element('td', String(kpi.turnsCount || 0), 'num-col'),
          element('td', formatUsd(kpi.totalSpentUsd, 2), 'num-col'),
          element('td', (kpi.cacheHitRatePercent || 0).toFixed(1) + '%', 'num-col econ-pos'),
          element('td', '+' + (kpi.tokensSavedTotal || 0).toLocaleString(uiLocale()), 'num-col econ-pos'),
          element('td', formatSignedUsd(kpi.netSavedUsd, 2) + ' (' + (kpi.netSavingsPercent || 0).toFixed(1) + '%)', 'num-col econ-pos')
        );
        byModelTfoot.append(ftr);
      }
    }
  }

  if ($('econ-encoding-badge')) {
    $('econ-encoding-badge').textContent = `${pricing.encoding || 'o200k_base'} · ${localizeMessage(pricing.name) || L('Tariff', 'Тариф', '费率')}`;
  }

  const hasBarTokens =
    (bar.cachedTokens || 0) + (bar.uncachedEnTokens || 0) + (bar.cutOffByTranslationTokens || 0) > 0;
  const pCached = hasBarTokens ? bar.cachedPercent || 0 : 0;
  const pUncached = hasBarTokens ? bar.uncachedEnPercent || 0 : 0;
  const pCutOff = hasBarTokens ? Math.max(0, 100 - pCached - pUncached) : 0;

  $('econ-bar-seg-cached').style.width = `${pCached}%`;
  $('econ-bar-seg-uncached').style.width = `${pUncached}%`;
  $('econ-bar-seg-cutoff').style.width = `${pCutOff}%`;

  $('econ-legend-cached').textContent =
    `${(bar.cachedTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${(bar.cachedPercent || 0).toFixed(1)}%)`;
  $('econ-legend-uncached').textContent =
    `${(bar.uncachedEnTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${(bar.uncachedEnPercent || 0).toFixed(1)}%)`;
  $('econ-legend-cutoff').textContent =
    `${(bar.cutOffByTranslationTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${(bar.cutOffPercent || 0).toFixed(1)}%)`;

  renderCumulativeChart(periodSeries);

  // Populate 4 Separated Scenario Blocks
  const b1 = blocks.withoutTranslationNoCache || {};
  const b2 = blocks.withoutTranslationWithCache || {};
  const b3 = blocks.withTranslationNoCache || {};
  const b4 = blocks.withTranslationWithCache || {};

  if ($('b1-in-tokens')) {
    $('b1-in-tokens').textContent = `${(b1.inputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(b1.inputCostUsd, 4)})`;
    $('b1-out-tokens').textContent = `${(b1.outputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(b1.outputCostUsd, 4)})`;
    $('b1-total-usd').textContent = formatUsd(b1.totalCostUsd, 2);
    $('b1-total-usd').title = formatUsd(b1.totalCostUsd, 6);
  }
  if ($('b2-uncached-tokens')) {
    $('b2-uncached-tokens').textContent = `${(b2.uncachedInputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(b2.uncachedInputCostUsd, 4)})`;
    $('b2-cached-tokens').textContent = `${(b2.cachedInputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(b2.cachedInputCostUsd, 4)})`;
    $('b2-out-tokens').textContent = `${(b2.outputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(b2.outputCostUsd, 4)})`;
    $('b2-cache-saved').textContent = `-$${Math.abs(Number(b2.cacheSavedUsd) || 0).toFixed(2)}`;
    $('b2-cache-saved').title = `-$${Math.abs(Number(b2.cacheSavedUsd) || 0).toFixed(6)}`;
    $('b2-total-usd').textContent = formatUsd(b2.totalCostUsd, 2);
    $('b2-total-usd').title = formatUsd(b2.totalCostUsd, 6);
  }
  if ($('b3-in-tokens')) {
    $('b3-in-tokens').textContent = `${(b3.inputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(b3.inputCostUsd, 4)})`;
    $('b3-out-tokens').textContent = `${(b3.outputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(b3.outputCostUsd, 4)})`;
    $('b3-trans-usd').textContent = formatUsd(b3.translatorCostUsd, 4);
    const s3 = b3.savedVsNativeNoCacheUsd || 0;
    $('b3-saved-vs-b1').textContent = `${formatSignedUsd(s3, 2)} (${(b3.savedVsNativeNoCachePercent || 0).toFixed(1)}%)`;
    $('b3-saved-vs-b1').title = formatSignedUsd(s3, 6);
    $('b3-total-usd').textContent = formatUsd(b3.totalCostUsd, 2);
    $('b3-total-usd').title = formatUsd(b3.totalCostUsd, 6);
  }
  if ($('b4-uncached-tokens')) {
    $('b4-uncached-tokens').textContent = `${(b4.uncachedInputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(b4.uncachedInputCostUsd, 4)})`;
    $('b4-cached-tokens').textContent = `${(b4.cachedInputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(b4.cachedInputCostUsd, 4)})`;
    $('b4-out-tokens').textContent = `${(b4.outputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(b4.outputCostUsd, 4)})`;
    $('b4-cache-saved').textContent = `-$${Math.abs(Number(b4.cacheSavedUsd) || 0).toFixed(2)}`;
    $('b4-trans-usd').textContent = formatUsd(b4.translatorCostUsd, 2);
    $('b4-total-usd').textContent = formatUsd(b4.totalCostUsd, 2);
    $('b4-total-usd').title = formatUsd(b4.totalCostUsd, 6);
  }
  const scSplit = (window.__traScScale || 'split') !== 'global';
  const maxNoCache = Math.max(0.0001, Number(b1.totalCostUsd || 0), Number(b3.totalCostUsd || 0));
  const maxWithCache = Math.max(0.0001, Number(b2.totalCostUsd || 0), Number(b4.totalCostUsd || 0));
  const scMaxAll = Math.max(maxNoCache, maxWithCache);
  const wFor = (val, pairMax) => `${Math.max(2, (Number(val || 0) / (scSplit ? pairMax : scMaxAll)) * 100).toFixed(1)}%`;
  if ($('sc-bar-b1')) $('sc-bar-b1').style.width = wFor(b1.totalCostUsd, maxNoCache);
  if ($('sc-bar-b3')) $('sc-bar-b3').style.width = wFor(b3.totalCostUsd, maxNoCache);
  if ($('sc-bar-b2')) $('sc-bar-b2').style.width = wFor(b2.totalCostUsd, maxWithCache);
  if ($('sc-bar-b4')) $('sc-bar-b4').style.width = wFor(b4.totalCostUsd, maxWithCache);

  // Populate Block 5: Consolidated Final Summary Table
  const cs = blocks.consolidatedSummary || {};
  const csNat = cs.withoutTranslation || {};
  const csEn = cs.withTranslation || {};
  const csDelta = cs.delta || {};
  if ($('sum-nat-uncached')) {
    $('sum-nat-uncached').textContent = `${(csNat.uncachedInputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(csNat.uncachedInputCostUsd, 4)})`;
    $('sum-en-uncached').textContent = `${(csEn.uncachedInputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(csEn.uncachedInputCostUsd, 4)})`;
    $('sum-diff-uncached').textContent =
      `-${(csDelta.uncachedInputTokensSaved || 0).toLocaleString(uiLocale())} ${tokUnit} (${L('saved', 'выгода', '节省')} ${formatUsd(csDelta.uncachedInputCostSavedUsd, 4)})`;

    $('sum-nat-cached').textContent = `${(csNat.cachedInputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(csNat.cachedInputCostUsd, 4)})`;
    $('sum-en-cached').textContent = `${(csEn.cachedInputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(csEn.cachedInputCostUsd, 4)})`;
    $('sum-diff-cached').textContent =
      `-${(csDelta.cachedInputTokensSaved || 0).toLocaleString(uiLocale())} ${tokUnit} (${L('saved', 'выгода', '节省')} ${formatUsd(csDelta.cachedInputCostSavedUsd, 4)})`;

    $('sum-nat-in-total').textContent = `${(csNat.totalInputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(csNat.totalInputCostWithCacheUsd, 4)})`;
    $('sum-en-in-total').textContent = `${(csEn.totalInputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(csEn.totalInputCostWithCacheUsd, 4)})`;
    $('sum-diff-in-total').textContent =
      `-${(csDelta.totalInputTokensSaved || 0).toLocaleString(uiLocale())} ${tokUnit} (${L('saved', 'выгода', '节省')} ${formatUsd(csDelta.totalInputCostSavedUsd, 4)})`;

    $('sum-nat-out').textContent = `${(csNat.outputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(csNat.outputCostUsd, 4)})`;
    $('sum-en-out').textContent = `${(csEn.outputTokens || 0).toLocaleString(uiLocale())} ${tokUnit} (${formatUsd(csEn.outputCostUsd, 4)})`;
    $('sum-diff-out').textContent =
      `-${(csDelta.outputTokensSaved || 0).toLocaleString(uiLocale())} ${tokUnit} (${L('saved', 'выгода', '节省')} ${formatUsd(csDelta.outputCostSavedUsd, 4)})`;

    $('sum-nat-all-tok').textContent = `${(csNat.totalTokens || 0).toLocaleString(uiLocale())} ${tokUnit}`;
    $('sum-en-all-tok').textContent = `${(csEn.totalTokens || 0).toLocaleString(uiLocale())} ${tokUnit}`;
    $('sum-diff-all-tok').textContent = `${L('Saved:', 'Сэкономлено:', '已节省:')} ${(csDelta.totalTokensSaved || 0).toLocaleString(uiLocale())} ${tokUnit}`;

    $('sum-nat-nocache-usd').textContent = formatUsd(csNat.costNoCacheUsd, 4);
    $('sum-en-nocache-usd').textContent = formatUsd(csEn.costNoCacheUsd, 4);
    $('sum-diff-nocache-usd').textContent =
      `${formatSignedUsd(csDelta.translationOnlySavedNoCacheUsd, 4)} (${(csDelta.translationOnlySavedNoCachePercent || 0).toFixed(1)}%)`;

    $('sum-nat-cache-disc').textContent = `-$${Math.abs(Number(csNat.cacheSavingsUsd) || 0).toFixed(4)}`;
    $('sum-en-cache-disc').textContent = `-$${Math.abs(Number(csEn.cacheSavingsUsd) || 0).toFixed(4)}`;
    $('sum-diff-cache-info').textContent = `${L('EN cache saved', 'Экономия на кэше английского ввода', '英文输入的缓存节省')} ${formatUsd(csEn.cacheSavingsUsd, 4)}`;

    $('sum-en-trans-usd').textContent = formatUsd(csEn.translatorCostUsd, 4);
    $('sum-diff-trans-usd').textContent =
      (csEn.translatorCostUsd || 0) > 0 ? `+${formatUsd(csEn.translatorCostUsd, 4)}` : `$0.0000 (${L('free', 'бесплатно', '免费')})`;

    $('sum-nat-final-usd').textContent = formatUsd(csNat.finalTotalCostUsd, 4);
    $('sum-en-final-usd').textContent = formatUsd(csEn.finalTotalCostUsd, 2);
    const netUsd = csDelta.netSavedWithCacheUsd || 0;
    $('sum-diff-final-usd').textContent =
      `${L('Net:', 'Выгода:', '净收益:')} ${formatSignedUsd(netUsd, 2)} (${(csDelta.netSavedWithCachePercent || 0).toFixed(1)}%)`;
    $('sum-diff-final-usd').title = formatSignedUsd(netUsd, 6);

    $('sum-raw-baseline').textContent = `${formatUsd(csNat.costNoCacheUsd, 4)} (${L('without trans & cache', 'без перевода и без кэша', '无翻译无缓存')})`;
    $('sum-raw-actual').textContent = `${formatUsd(csEn.finalTotalCostUsd, 4)} (${L('with trans & cache', 'с переводом и с кэшем', '含翻译与缓存')})`;
    const rawBen = csDelta.totalSavedVsNoCacheBaselineUsd || 0;
    $('sum-raw-total-benefit').textContent =
      `${L('TOTAL SAVINGS:', 'ОБЩАЯ ЭКОНОМИЯ:', '综合总节省:')} ${formatSignedUsd(rawBen, 4)} (${(csDelta.totalSavedVsNoCacheBaselinePercent || 0).toFixed(1)}%)`;
  }

  // Populate Dynamic Codex Model Select & Per-Model Tariff Table
  const modelRates = Array.isArray(econ.modelRates) ? econ.modelRates : [];
  const wasEditing = editing;
  editing = true;
  const sel = $('econ-preset-select');
  if (sel && document.activeElement !== sel) {
    const prevVal = sel.value || pricing.presetId || econ.activeCodexModel || 'gpt-6.1-sol';
    sel.replaceChildren();
    for (const m of modelRates) {
      const isCurrentCodex = m.id === econ.activeCodexModel;
      const disc = Number(m.cacheDiscountPercent ?? 90).toFixed(0);
      const label =
        `${m.id}${isCurrentCodex ? ` [${L('Active', 'Активна', '当前使用')}]` : ''} — ${L('Input', 'Вход', '输入')} $${Number(m.priceInPerMillion).toFixed(2)} / ${L('Cache', 'Кэш', '缓存')} $${Number(m.priceCachedPerMillion).toFixed(3)} (-${disc}%) / ${L('Output', 'Выход', '输出')} $${Number(m.priceOutPerMillion).toFixed(2)}`;
      const opt = element('option', label);
      opt.value = m.id;
      sel.append(opt);
    }
    const customOpt = element('option', L('Custom rate', 'Произвольный тариф', '自定义费率'));
    customOpt.value = 'custom';
    sel.append(customOpt);

    const targetVal = pricing.presetId && [...sel.options].some(o => o.value === pricing.presetId)
      ? pricing.presetId
      : prevVal && [...sel.options].some(o => o.value === prevVal)
        ? prevVal
        : econ.activeCodexModel || modelRates[0]?.id || 'gpt-6.1-sol';
    sel.value = targetVal;
  }
  if (document.activeElement !== $('econ-price-in') && pricing.priceInPerMillion !== undefined) {
    $('econ-price-in').value = pricing.priceInPerMillion;
  }
  if (document.activeElement !== $('econ-price-cached') && pricing.priceCachedPerMillion !== undefined) {
    $('econ-price-cached').value = pricing.priceCachedPerMillion;
  }
  if ($('econ-cache-discount') && document.activeElement !== $('econ-cache-discount') && pricing.cacheDiscountPercent !== undefined) {
    $('econ-cache-discount').value = pricing.cacheDiscountPercent;
  }
  if ($('econ-price-write-30m') && document.activeElement !== $('econ-price-write-30m')) {
    $('econ-price-write-30m').value =
      pricing.priceCacheWrite30mPerMillion !== null && pricing.priceCacheWrite30mPerMillion !== undefined
        ? pricing.priceCacheWrite30mPerMillion
        : Number(((pricing.priceInPerMillion || 0) * 1.25).toFixed(4));
  }
  if ($('econ-price-write-12h') && document.activeElement !== $('econ-price-write-12h')) {
    $('econ-price-write-12h').value =
      pricing.priceCacheWrite12hPerMillion !== null && pricing.priceCacheWrite12hPerMillion !== undefined
        ? pricing.priceCacheWrite12hPerMillion
        : Number(((pricing.priceInPerMillion || 0) * 2.5).toFixed(4));
  }
  if (document.activeElement !== $('econ-price-out') && pricing.priceOutPerMillion !== undefined) {
    $('econ-price-out').value = pricing.priceOutPerMillion;
  }
  if (document.activeElement !== $('econ-price-trans') && pricing.translatorPricePerMillion !== undefined) {
    $('econ-price-trans').value = pricing.translatorPricePerMillion;
  }
  editing = wasEditing;

  // Render Per-Model Tariff Table
  const ratesTbody = $('econ-models-rate-tbody');
  if (ratesTbody) {
    ratesTbody.replaceChildren();
    for (const m of modelRates) {
      const tr = element('tr');
      const isCurrentCodex = m.id === econ.activeCodexModel;
      const tdId = element('td');
      tdId.append(
        element('strong', m.id),
        isCurrentCodex ? element('span', ` ${L('Active', 'Активна', '当前')}`, 'econ-pos') : element('span', '')
      );
      const ctxStr = m.contextWindow ? formatContext(m.contextWindow) : '';
      const tdDesc = element('td', [m.name !== m.id ? localizeMessage(m.name) : '', m.description ? localizeMessage(m.description) : '', ctxStr].filter(Boolean).join(' · ') || L('AI model', 'Модель ИИ', 'AI 模型'));
      const tdIn = element('td', `$${Number(m.priceInPerMillion).toFixed(3)} / ${L('1M tokens', '1 млн токенов', '百万词元')}`);
      const writeMeta =
        m.priceCacheWrite30mPerMillion != null
          ? ` · ${formatCacheWindowLabel('30m')}: $${Number(m.priceCacheWrite30mPerMillion).toFixed(2)} / ${formatCacheWindowLabel('12h')}: $${Number(m.priceCacheWrite12hPerMillion ?? m.priceInPerMillion * 2.5).toFixed(2)}`
          : '';
      const tdCache = element(
        'td',
        `$${Number(m.priceCachedPerMillion).toFixed(4)} / ${L('1M tokens', '1 млн токенов', '百万词元')} (-${Number(m.cacheDiscountPercent ?? 0).toFixed(0)}%)${writeMeta}`
      );
      const tdOut = element('td', `$${Number(m.priceOutPerMillion).toFixed(3)} / ${L('1M tokens', '1 млн токенов', '百万词元')}`);
      const tdStatus = element('td', m.customized ? L('Custom', 'Пользовательский', '自定义') : L('Auto Default', 'Авто-тариф', '自动默认'));
      const tdAction = element('td');
      const editBtn = element('button', L('Configure Rate', 'Настроить тариф', '配置费率'), 'use-model-btn' + (pricing.presetId === m.id ? ' active-model' : ''));
      editBtn.onclick = () => {
        if ($('econ-preset-select')) $('econ-preset-select').value = m.id;
        if ($('econ-price-in')) $('econ-price-in').value = m.priceInPerMillion;
        if ($('econ-price-cached')) $('econ-price-cached').value = m.priceCachedPerMillion;
        if ($('econ-cache-discount')) $('econ-cache-discount').value = m.cacheDiscountPercent;
        if ($('econ-price-write-30m') && m.priceCacheWrite30mPerMillion != null) $('econ-price-write-30m').value = m.priceCacheWrite30mPerMillion;
        if ($('econ-price-write-12h') && m.priceCacheWrite12hPerMillion != null) $('econ-price-write-12h').value = m.priceCacheWrite12hPerMillion;
        if ($('econ-price-out')) $('econ-price-out').value = m.priceOutPerMillion;
        enqueue('saveEconomicsPricing', { presetId: m.id, autoDetectModel: m.id === econ.activeCodexModel }, () => reload(true));
      };
      tdAction.append(editBtn);
      tr.append(tdId, tdDesc, tdIn, tdCache, tdOut, tdStatus, tdAction);
      ratesTbody.append(tr);
    }
  }

  if ($('econ-daily-summary')) {
    $('econ-daily-summary').textContent =
      (kpi.turnsCount || 0) > 0
        ? `${activePeriodLabel}: ${kpi.turnsCount} ${L('turns', 'шаг.', '轮')} · ${L('Spent', 'Расход', '消耗')} ${formatUsd(kpi.totalSpentUsd, 4)} · ${L('Saved', 'Выгода', '节省')} ${formatSignedUsd(kpi.netSavedUsd, 4)} · ${L('Model:', 'Модель:', '模型:')} ${econ.activeCodexModel || pricing.presetId}`
        : `${activePeriodLabel} · ${L('No turns yet', 'Шагов нет', '暂无轮次')}`;
  }

  const tbody = $('econ-turns-tbody');
  if (tbody) {
    tbody.replaceChildren();
    const turns = periodTurns;
    if (!turns.length) {
      const row = element('tr');
      const td = element('td', tr('econ.turns.empty'), 'empty');
      td.colSpan = 7;
      row.append(td);
      tbody.append(row);
    } else {
      for (const t of turns) {
        const tr = element('tr');
        const timeStr = t.at ? new Date(t.at).toLocaleTimeString(uiLocale()) : '';
        const effBadge = t.reasoningEffort ? ` [${formatEffortLabel(t.reasoningEffort)}]` : '';
        const winBadge = t.inCacheWrite > 0 || t.cacheWriteWindow === '12h' ? ` · ${formatCacheWindowLabel(t.cacheWriteWindow || '30m')}` : '';
        const tdStep = element('td', `#${t.step} · ${t.model || 'codex'}${effBadge} (${timeStr})`);
        const tdIn = element(
          'td',
          `${(t.inCached || 0).toLocaleString(uiLocale())} ${L('cache', 'кэш', '缓存')} / ${(t.inUncached || 0).toLocaleString(uiLocale())} ${L('new', 'нов.', '新')}${winBadge} (${L('virt:', 'вирт:', '虚拟:')} ${(t.virtualIn || 0).toLocaleString(uiLocale())})`
        );
        const tdOut = element(
          'td',
          `${(t.outEn || 0).toLocaleString(uiLocale())} EN → ${(t.virtualOut || 0).toLocaleString(uiLocale())} ${L('native', 'родн.', '母语')}`
        );
        const tdRatio = element('td', `${Number(t.kRatio || 1).toFixed(2)}×`);
        const savedTok = t.savedTokens || 0;
        const tdSavedTok = element(
          'td',
          `${savedTok >= 0 ? '+' : ''}${savedTok.toLocaleString(uiLocale())}`,
          savedTok >= 0 ? 'econ-pos' : 'econ-neg'
        );
        const tdPrice = element(
          'td',
          `${formatUsd(t.costActual, 5)} (${L('no plugin:', 'без пл.:', '无插件:')} ${formatUsd(t.costVirtual, 5)})`
        );
        const savedUsd = t.savedUsd || 0;
        const tdBenefit = element(
          'td',
          `${formatSignedUsd(savedUsd, 5)} (${L('cache:', 'кэш:', '缓存:')} ${formatUsd(t.cacheSavedUsd, 5)})`,
          savedUsd >= 0 ? 'econ-pos' : 'econ-neg'
        );
        tr.append(tdStep, tdIn, tdOut, tdRatio, tdSavedTok, tdPrice, tdBenefit);
        tbody.append(tr);
      }
    }
  }
}

function renderConnections() {
  const list = $('connection-list');
  list.replaceChildren();
  for (const c of state.connections) {
    const b = element('button', null, 'item' + (c.id === connectionId ? ' selected' : ''));
    const label = localizeMessage(c.name || c.id) + (c.id === state.selectedId ? ' ' : '');
    b.append(element('strong', label), element('small', `${kindLabel(c.kind)} · ${c.baseUrl || L('URL not set', 'URL не задан', '未设置 URL')}`));
    b.onclick = async () => {
      await flush();
      showConnection(c.id, true);
    };
    list.append(b);
  }
}

function showConnection(id, save = false) {
  const c = state.connections.find(x => x.id === id);
  connectionId = id;
  editing = true;
  $('connection-editor').classList.toggle('hidden', !c);
  if (c) {
    $('connection-title').textContent = localizeMessage(c.name || c.id) + (c.id === state.selectedId ? L(' (Primary)', ' (Основное)', '（主连接）') : '');
    $('connection-name').value = localizeMessage(c.name || '');
    $('connection-kind').value = c.kind || 'omniroute';
    $('connection-url').value = c.baseUrl || '';
    const isBuiltInDirect = c.kind === 'antigravity_direct' || c.id === 'antigravity-direct';
    const isNativeCli = c.kind === 'native_cli';
    $('connection-url').disabled = isBuiltInDirect;
    $('connection-key').disabled = isBuiltInDirect || isNativeCli;
    $('connection-key').value = '';
    $('connection-key').placeholder = isBuiltInDirect
      ? L('OAuth authentication (antigravity-auth.json)', 'OAuth авторизация (antigravity-auth.json)', 'OAuth 授权 (antigravity-auth.json)')
      : isNativeCli
        ? L('Uses local PC CLI session (no API key needed)', 'Используется локальный CLI на ПК (ключ не нужен)', '使用本机 CLI 登录会话（无需密钥）')
        : c.hasKey
          ? L('Key saved (DPAPI) · enter new key to replace', 'Ключ сохранён (DPAPI) · введите новый для замены', '密钥已保存 (DPAPI) · 输入新密钥以替换')
          : L('Enter API key', 'Введите API ключ', '输入 API 密钥');
    $('remove-connection').disabled = state.connections.length <= 1;
    $('make-primary-connection').disabled = c.id === state.selectedId;
    const count = state.models.filter(m => m.connectionId === c.id).length;
    $('connection-hint').textContent = connectionHint(count);
  }
  editing = false;
  renderConnections();
  renderRecommendationBox();
  if (save) persistUiState();
}

async function scanLocalProviders() {
  if (scanningProviders) return;
  scanningProviders = true;
  if ($('btn-scan-providers')) $('btn-scan-providers').disabled = true;
  try {
    const res = await request('detectProviders', {});
    detectedPresets = Array.isArray(res?.presets) ? res.presets : [];
  } catch (err) {
    notify(localizeMessage(err.message));
  } finally {
    scanningProviders = false;
    if ($('btn-scan-providers')) $('btn-scan-providers').disabled = false;
    renderProviderHub();
  }
}

function isPresetAlreadyAdded(p) {
  const conns = Array.isArray(state?.connections) ? state.connections : [];
  if (!conns.length) return false;
  if (p.kind === 'native_cli' || p.kind === 'antigravity_direct' || p.kind === 'codex_backend') {
    const target = String(p.baseUrl || '').toLowerCase();
    return conns.some(c => c.kind === p.kind && (!target || String(c.baseURL || c.baseUrl || '').toLowerCase() === target));
  }
  const raw = String(p.baseUrl || p.urlTemplate || '').replace('{ACCOUNT_ID}', 'acct').toLowerCase();
  if (!raw) return false;
  let host = '';
  try { host = new URL(raw).hostname.toLowerCase(); } catch {}
  if (!host) return false;
  return conns.some(c => {
    const cu = String(c.baseURL || c.baseUrl || '').toLowerCase();
    if (!cu) return false;
    try { return new URL(cu).hostname.toLowerCase() === host; } catch { return cu.includes(host); }
  });
}

function renderProviderHub() {
  const grid = $('provider-preset-grid');
  if (!grid) return;
  for (const tabBtn of document.querySelectorAll('[data-preset-cat]')) {
    tabBtn.classList.toggle('active', tabBtn.dataset.presetCat === selectedPresetCategory);
  }
  const presets = Array.isArray(detectedPresets) ? detectedPresets : [];
  const visible = presets.filter(p => {
    if (selectedPresetCategory === 'free') return p.freeTier === true;
    if (selectedPresetCategory === 'local') return p.category === 'local';
    return p.category === 'api';
  });
  grid.replaceChildren();
  if (!visible.length) {
    grid.append(element('div', scanningProviders ? L('Scanning PC…', 'Сканируем ПК…', '正在扫描…') : L('Click "Scan Local CLI & Servers".', 'Нажмите «Сканировать CLI и серверы».', '请点击扫描本机服务。'), 'muted'));
    return;
  }
  for (const p of visible) {
    const alreadyAdded = isPresetAlreadyAdded(p);
    const card = element(
      'div',
      null,
      'preset-card' + ((p.available && p.category === 'local') || alreadyAdded ? ' available' : '')
    );
    const top = element('div', null, 'preset-card-top');
    const title = element('span', p.name, 'preset-card-name');
    const badgeCls = p.freeTier
      ? 'preset-badge online'
      : p.recommended
        ? 'preset-badge recommended'
        : p.available && p.category === 'local'
          ? 'preset-badge online'
          : 'preset-badge';
    const badgeText = L(p.statusEn || p.statusText, p.statusText || p.statusEn, p.statusZh || p.statusEn || p.statusText);
    top.append(title, element('span', badgeText, badgeCls));

    const desc = element('div', L(p.descEn || p.descRu, p.descRu || p.descEn, p.descZh || p.descEn || p.descRu), 'preset-card-desc');
    const foot = element('div', null, 'preset-card-foot');
    const footLeft = element('div', null, 'preset-foot-left');
    footLeft.append(element('span', kindLabel(p.kind), 'preset-proto'));
    if (p.keyUrl) {
      const link = document.createElement('a');
      link.className = 'preset-key-link';
      link.href = p.keyUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = L('Get Key ↗', 'Ключ ↗', '获取密钥 ↗');
      footLeft.append(link);
    }
    foot.append(footLeft);

    const btnLabel = alreadyAdded
      ? L('✓ Added (+1)', '✓ Есть (+1)', '✓ 已添加 (+1)')
      : L('+ Connect', '+ Подключить', '+ 添加');
    const btn = element('button', btnLabel, 'preset-connect-btn' + (alreadyAdded ? ' added' : ''));
    btn.type = 'button';
    btn.onclick = async () => {
      let accountId = '';
      if (p.requiresAccountId) {
        accountId = window.prompt(
          L(
            `Enter Account ID for ${p.name} (leave empty to fill Base URL manually below):`,
            `Введите Account ID для ${p.name} (или оставьте пустым и укажите Base URL ниже):`,
            `请输入 ${p.name} 的 Account ID（可留空并在下方手动填写 Base URL）：`
          )
        ) || '';
      }
      let apiKey = '';
      if (p.requiresKey) {
        apiKey = window.prompt(
          L(
            `Enter API key for ${p.name} (leave empty to enter in the editor below):`,
            `Введите API-ключ для ${p.name} (или оставьте пустым и введите в поле ниже):`,
            `请输入 ${p.name} 的 API 密钥（可留空并在下方编辑器中填写）：`
          )
        ) || '';
      }
      const hasActivePrimary = Boolean(state?.translator?.connectionId && state?.translator?.model);
      const makePrimary = !hasActivePrimary;
      const created = await enqueue(
        'addPresetConnection',
        { presetId: p.id, accountId: accountId.trim(), apiKey: apiKey.trim(), primary: makePrimary },
        async res => {
          connectionId = res.id;
          await reload(true);
          renderProviderHub();
          if (res.activated && res.modelsCount > 0) {
            notify(L(`Connected & activated ${res.name} (${res.modelsCount} models).`, `Подключён и активирован ${res.name} (моделей: ${res.modelsCount}).`, `已连接并启用 ${res.name}（${res.modelsCount} 个模型）。`));
          } else if (res.activationStatus === 'pending_key') {
            notify(L(`Added ${res.name}. Paste your API key in the editor below and save.`, `Добавлен ${res.name}. Вставьте API-ключ в поле ниже — провайдер уже выбран.`, `已添加 ${res.name}，请在下方粘贴 API 密钥。`));
          } else if (res.activationStatus === 'failed' || res.refreshError) {
            notify(L(`Created ${res.name} (activation failed: ${res.refreshError || 'refresh error'}). Previous route kept active.`, `Создан ${res.name} (активация не выполнена: ${res.refreshError || 'ошибка загрузки'}). Предыдущий маршрут сохранён.`, `已创建 ${res.name}（启用失败，保留原路由）。`));
          } else if (res.activationStatus === 'pending_model') {
            notify(L(`Created ${res.name} (pending model selection). Enter key/URL and click Refresh Models.`, `Создан ${res.name} (ожидает выбора модели). Укажите ключ/URL и нажмите «Загрузить модели».`, `已创建 ${res.name}（等待选择模型），请填写密钥后刷新模型。`));
          } else {
            notify(L(`Added ${res.name} (${res.modelsCount || 0} models). Your current primary route was preserved.`, `Добавлен ${res.name} (моделей: ${res.modelsCount || 0}). Текущий основной маршрут сохранён.`, `已添加 ${res.name}（${res.modelsCount || 0} 个模型），保留当前主力路由。`));
          }
        }
      );
      if (created?.id && $('connection-editor')) {
        showConnection(created.id, false);
        if (created.activationStatus === 'pending_key' && $('connection-key')) {
          $('connection-key').focus();
          $('connection-editor').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    };
    foot.append(btn);
    card.append(top, desc, foot);
    grid.append(card);
  }
}

function renderRecommendationBox() {
  const box = $('connection-recommend-box');
  if (!box) return;
  const rec = recommendationResult && recommendationResult.connectionId === connectionId ? recommendationResult : null;
  if (!rec && !recommendingModels) {
    box.classList.add('hidden');
    box.replaceChildren();
    return;
  }
  box.classList.remove('hidden');
  box.replaceChildren();

  const head = element('div', null, 'recommend-head');
  head.append(
    element('strong', recommendingModels
      ? L('Testing top models (price/quality + live latency probe)…', 'Тестирую лучшие модели (цена/качество + живой замер скорости)…', '正在实测候选模型（性价比 + 实时延迟）…')
      : L(`Recommended Models (tested: ${rec.testedCount})`, `Подбор лучшей модели (протестировано: ${rec.testedCount})`, `推荐模型（已实测: ${rec.testedCount}）`)
    )
  );
  box.append(head);
  if (recommendingModels) return;

  if (rec.best && !rec.best.disqualified) {
    const win = element('div', null, 'recommend-winner');
    const info = element('div', null, 'recommend-row-main');
    info.append(
      element('strong', `${rec.best.id} (${rec.best.score}/100)`),
      element('span', `${L(rec.best.reasonEn, rec.best.reasonRu, rec.best.reasonEn)}${rec.best.latencyMs ? ` · ${rec.best.latencyMs} ms` : ''}`)
    );
    const applyBtn = element('button', L('Apply Best Model', 'Выбрать лучшую', '一键应用最佳模型'), 'primary');
    applyBtn.type = 'button';
    applyBtn.disabled = Boolean(rec.best.disqualified);
    applyBtn.onclick = async () => {
      await enqueue('applyRecommendedModel', { connectionId, model: rec.best.id, makePrimary: true }, async () => {
        await reload(true);
        notify(L(`Applied model: ${rec.best.id}`, `Выбрана модель переводчика: ${rec.best.id}`, `已应用翻译模型：${rec.best.id}`));
      });
    };
    win.append(info, applyBtn);
    box.append(win);
  } else {
    const none = element('div', null, 'recommend-winner');
    none.append(
      element('span', L('No qualifying online models found.', 'Подходящих доступных моделей не найдено.', '未找到可用的推荐模型。'))
    );
    box.append(none);
  }

  const list = element('div', null, 'recommend-list');
  for (const c of rec.candidates || []) {
    const row = element('div', null, 'recommend-row');
    const main = element('div', null, 'recommend-row-main');
    main.append(
      element('strong', c.id),
      element('span', `${L(c.badgeEn, c.badgeRu, c.badgeEn)} · ${L(c.reasonEn, c.reasonRu, c.reasonEn)}`)
    );
    const priceEl = element('span', c.priceLabel, 'recommend-metric');
    const speedEl = element('span', c.latencyMs != null ? `${c.latencyMs} ${L('ms', 'мс', 'ms')}` : `${c.score}/100`, 'recommend-metric');
    const pickBtn = element('button', L('Select', 'Выбрать', '选择'), 'secondary');
    pickBtn.type = 'button';
    pickBtn.disabled = c.disqualified;
    pickBtn.onclick = async () => {
      await enqueue('applyRecommendedModel', { connectionId, model: c.id, makePrimary: true }, async () => {
        await reload(true);
        notify(L(`Selected: ${c.id}`, `Установлена модель: ${c.id}`, `已选择：${c.id}`));
      });
    };
    row.append(main, priceEl, speedEl, pickBtn);
    list.append(row);
  }
  box.append(list);
}

function saveConnection() {
  if (editing || !connectionId) return;
  const id = connectionId;
  const payload = {
    id,
    name: $('connection-name').value,
    kind: $('connection-kind').value,
    baseUrl: $('connection-url').value,
    apiKey: $('connection-key').value
  };
  enqueue('saveConnection', payload, async () => {
    if (connectionId === id && $('connection-key').value === payload.apiKey && document.activeElement !== $('connection-key')) {
      $('connection-key').value = '';
      $('connection-key').placeholder = L('Key saved (DPAPI) · enter new key to replace', 'Ключ сохранён (DPAPI) · введите новый для замены', '密钥已保存（DPAPI）· 输入新密钥以替换');
    }
    await reload();
  });
}

function connectionHint(count) {
  return L(`Models in catalog: ${count}. Select a translator model on the Translator Models or Translator tab.`, `Моделей в каталоге: ${count}. Выберите модель на вкладке «Модели переводчика» или «Переводчик».`, `目录中共有 ${count} 个模型。请在“翻译器模型”或“翻译器”页面选择翻译模型。`);
}

function updateConnectionLabels() {
  const connection = state.connections.find(c => c.id === connectionId);
  if (!connection) return;
  $('connection-title').textContent = localizeMessage(connection.name || connection.id) + (connection.id === state.selectedId ? L(' (Primary)', ' (Основное)', '（主连接）') : '');
  if (['Translator provider', 'Провайдер переводчика', '翻译 API 提供商'].includes($('connection-name').value)) $('connection-name').value = localizeMessage(connection.name);
  $('connection-key').placeholder = connection.hasKey
    ? L('Key saved (DPAPI) · enter new key to replace', 'Ключ сохранён (DPAPI) · введите новый для замены', '密钥已保存（DPAPI）· 输入新密钥以替换')
    : tr('conn.keyPlaceholder');
  if (!state.checkJob) $('connection-hint').textContent = connectionHint(state.models.filter(m => m.connectionId === connection.id).length);
}

function renderJob() {
  const j = state.checkJob;
  const running = j?.running === true;
  $('cancel-check').classList.toggle('hidden', !running);
  $('check-all').disabled = running;
  $('check-connection').disabled = running;
  const progressText = j
    ? `${running ? L('Checking', 'Проверка', '检测中') : j.cancelled ? L('Stopped', 'Остановлено', '已停止') : L('Check complete', 'Проверка завершена', '检测完成')}: ${j.done}/${j.total} · ${tr('models.online')} ${j.online} · ${tr('models.offline')} ${j.offline} · ${L('batch size', 'размер группы', '每批数量')} ${j.batchSize}${j.error ? ' · ' + localizeMessage(j.error) : ''}`
    : '';
  $('check-progress').textContent = progressText;
  if (j && connectionId) {
    const count = state.models.filter(m => m.connectionId === connectionId).length;
    $('connection-hint').textContent = L(`Models in catalog: ${count}. ${progressText}`, `Моделей в каталоге: ${count}. ${progressText}`, `目录中的模型数：${count}。${progressText}`);
  }
}

function getFilteredModels() {
  const filter = $('model-provider').value;
  const query = $('model-search').value.toLowerCase();
  return state.models.filter(
    m =>
      (!filter || m.connectionId === filter) &&
      $('filter-' + m.status).checked &&
      (m.connectionName + ' - ' + m.id + ' ' + m.name).toLowerCase().includes(query)
  );
}

function renderModels() {
  const filter = $('model-provider').value;
  if (document.activeElement !== $('model-provider')) {
    $('model-provider').replaceChildren(element('option', L('All connections', 'Все подключения', '全部连接')));
    $('model-provider').firstChild.value = '';
    for (const c of state.connections) {
      const o = element('option', localizeMessage(c.name || c.id));
      o.value = c.id;
      $('model-provider').append(o);
    }
    $('model-provider').value = filter;
  }

  const models = getFilteredModels();
  const list = $('model-list');
  list.replaceChildren();
  const activeConnId = state.translator?.connectionId || state.selectedId;
  const activeModelId = state.translator?.model || state.activeModel;

  for (const m of models) {
    const row = element('div', null, 'model-row');
    const indicator = element(
      'span',
      { online: tr('models.online'), offline: tr('models.offline'), unchecked: L('Unchecked', 'Не проверена', '未检测') }[m.status] || L('Unchecked', 'Не проверена', '未检测'),
      'status ' + (m.status || 'unchecked')
    );
    indicator.title = (localizeMessage(m.detail) || L('Not checked yet', 'Проверка ещё не выполнялась', '尚未检测')) + (m.checkedAt ? ' · ' + new Date(m.checkedAt).toLocaleString(uiLocale()) : '');

    const nameCell = element('div', null, 'model-name');
    nameCell.append(
      element('span', m.id),
      element('span', `${formatContext(m.context)} · ${L('reasoning:', 'рассуждения:', '推理强度：')} ${(m.efforts || []).map(formatEffortLabel).join(', ') || L('none', 'нет', '无')}`, 'model-meta')
    );

    const isCurrentTranslatorModel = m.connectionId === activeConnId && m.id === activeModelId;
    const useBtn = element(
      'button',
      isCurrentTranslatorModel
        ? L('Selected for Translator', 'Выбрана в переводчик', '已选为翻译模型')
        : L('Select for Translator', 'Выбрать для переводчика', '选为翻译模型'),
      'use-model-btn' + (isCurrentTranslatorModel ? ' active-model' : '')
    );
    useBtn.onclick = () =>
      enqueue('selectTranslatorModel', { connectionId: m.connectionId, model: m.id }, () => reload(true));

    const toggle = element('input');
    toggle.type = 'checkbox';
    toggle.className = 'switch';
    toggle.checked = m.enabled;
    toggle.title = L('Show in translator model selection', 'Показывать в списке моделей переводчика', '在翻译模型选择列表中显示');
    toggle.onchange = () =>
      enqueue('setModelEnabled', { connectionId: m.connectionId, model: m.id, enabled: toggle.checked }, () => reload());

    row.append(element('div', localizeMessage(m.connectionName), 'model-connection'), nameCell, indicator, useBtn, toggle);
    list.append(row);
  }
  const enabledTotal = state.models.filter(m => m.enabled).length;
  $('model-summary').textContent = L(
    `Showing ${models.length} of ${state.models.length} · Enabled for translator selection: ${enabledTotal}`,
    `Показано ${models.length} из ${state.models.length} · Доступно для выбора в переводчике: ${enabledTotal}`,
    `显示 ${models.length} / ${state.models.length} · 可供翻译器选择的模型：${enabledTotal}`
  );
  if (!models.length) {
    list.append(
      element(
        'div',
        L('No models found. Add an API provider on the "API Providers" tab and click "Load / Refresh Models".', 'Нет моделей. Добавьте API-провайдер на вкладке «API-провайдеры» и нажмите «Загрузить / обновить модели».', '暂无模型。请在“API 提供商”标签页添加提供商并点击“加载 / 刷新模型列表”。'),
        'empty'
      )
    );
  }
}

function isSafeHref(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    return ['https:', 'http:', 'file:', 'sidecar:', 'customization:', 'conversation:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

function makeSafeLink(label, href) {
  if (!isSafeHref(href)) return document.createTextNode(label);
  const a = document.createElement('a');
  a.href = href;
  a.textContent = label;
  a.title = href;
  if (/^https?:/i.test(href)) {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
  }
  return a;
}

function appendInlineMarkdown(parent, text) {
  const tokenRe =
    /(`[^`\n]+`|\[[^\]]+\]\((?:[^()\s]+|\([^()\s]+\))+\)|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*|(?:https?:\/\/|file:\/\/|sidecar:\/\/|customization:\/\/|conversation:\/\/)[^\s<>)\]]+)/g;
  let lastIdx = 0;
  let m;
  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > lastIdx) {
      parent.append(document.createTextNode(text.slice(lastIdx, m.index)));
    }
    const tok = m[0];
    if (tok.startsWith('`') && tok.endsWith('`')) {
      parent.append(element('code', tok.slice(1, -1)));
    } else if (tok.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([\s\S]+)\)$/.exec(tok);
      if (linkMatch) {
        parent.append(makeSafeLink(linkMatch[1], linkMatch[2]));
      } else {
        parent.append(document.createTextNode(tok));
      }
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      const strong = document.createElement('strong');
      appendInlineMarkdown(strong, tok.slice(2, -2));
      parent.append(strong);
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      const em = document.createElement('em');
      appendInlineMarkdown(em, tok.slice(1, -1));
      parent.append(em);
    } else {
      parent.append(makeSafeLink(tok, tok));
    }
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < text.length) {
    parent.append(document.createTextNode(text.slice(lastIdx)));
  }
}

function renderSafeMarkdown(mdText) {
  const frag = document.createDocumentFragment();
  const lines = String(mdText || '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code blocks
    const fenceMatch = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const fenceChar = fenceMatch[2][0];
      const fenceLen = fenceMatch[2].length;
      const lang = fenceMatch[3].trim();
      const codeLines = [];
      i++;
      while (i < lines.length) {
        const endMatch = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`).test(lines[i]);
        if (endMatch) {
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      const codeStr = codeLines.join('\n');
      const wrap = element('div', null, 'lc-code-wrap');
      const head = element('div', null, 'lc-code-head');
      head.append(element('span', lang || 'code'));
      const copyBtn = element('button', L('Copy', 'Копировать', '复制'), 'lc-btn');
      copyBtn.type = 'button';
      copyBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(codeStr);
          copyBtn.textContent = L('Copied', 'Скопировано', '已复制');
          setTimeout(() => {
            copyBtn.textContent = L('Copy', 'Копировать', '复制');
          }, 1500);
        } catch {}
      };
      head.append(copyBtn);
      const pre = document.createElement('pre');
      pre.append(element('code', codeStr));
      wrap.append(head, pre);
      frag.append(wrap);
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
      frag.append(document.createElement('hr'));
      i++;
      continue;
    }

    const headMatch = /^(#{1,4})\s+(.*)$/.exec(line);
    if (headMatch) {
      const h = document.createElement(`h${headMatch[1].length}`);
      appendInlineMarkdown(h, headMatch[2].trim());
      frag.append(h);
      i++;
      continue;
    }

    // Markdown table
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|/.test(lines[i + 1])) {
      const splitRow = r =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map(c => c.trim());
      const headers = splitRow(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      const tWrap = element('div', null, 'lc-table-wrap');
      const tbl = document.createElement('table');
      const thead = document.createElement('thead');
      const trHead = document.createElement('tr');
      for (const hText of headers) {
        const th = document.createElement('th');
        appendInlineMarkdown(th, hText);
        trHead.append(th);
      }
      thead.append(trHead);
      tbl.append(thead);
      const tbody = document.createElement('tbody');
      for (const rowCells of bodyRows) {
        const trEl = document.createElement('tr');
        for (let c = 0; c < headers.length; c++) {
          const td = document.createElement('td');
          appendInlineMarkdown(td, rowCells[c] || '');
          trEl.append(td);
        }
        tbody.append(trEl);
      }
      tbl.append(tbody);
      tWrap.append(tbl);
      frag.append(tWrap);
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const bqLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        bqLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      const bq = document.createElement('blockquote');
      appendInlineMarkdown(bq, bqLines.join(' '));
      frag.append(bq);
      continue;
    }

    // Lists (-, *, 1.)
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const listEl = document.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length && /^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i])) {
        const liText = lines[i].replace(/^\s*(?:[-*+]|\d+\.)\s+/, '');
        const li = document.createElement('li');
        appendInlineMarkdown(li, liText);
        listEl.append(li);
        i++;
      }
      frag.append(listEl);
      continue;
    }

    // Paragraph (stop before next block construct)
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(\s*)(`{3,}|~{3,})/.test(lines[i]) &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*(?:---|\*\*\*|___)\s*$/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i]) &&
      !(lines[i].trim().startsWith('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|/.test(lines[i + 1]))
    ) {
      pLines.push(lines[i]);
      i++;
    }
    const p = document.createElement('p');
    appendInlineMarkdown(p, pLines.join('\n'));
    frag.append(p);
  }

  return frag;
}

function renderLiveChat(data) {
  if (!data) return;
  const pill = $('live-chat-status-pill');
  const feed = $('live-chat-feed');
  const modeSel = $('live-chat-output-mode');
  const convSel = $('live-chat-conv-select');
  const jumpBtn = $('live-chat-jump-bottom');
  if (!feed) return;

  const rawMode = data.antigravityOutputMode || 'native';
  const isCdpNative = rawMode === 'cdp_native';
  const isTranslate = rawMode === 'translate';
  if (modeSel && document.activeElement !== modeSel) {
    modeSel.value = ['cdp_native', 'translate', 'native'].includes(rawMode) ? rawMode : 'native';
  }
  if (pill) {
    const busy = data.status?.state === 'translating';
    pill.className = 'route-pill ' + (!data.enabled ? 'base' : busy ? 'translating' : 'omni');
    pill.textContent = !data.enabled
      ? L('OFF · Direct replies', 'ВЫКЛ · Прямые ответы', '已关闭 · 直出回复')
      : busy
        ? `${localizeMessage(data.status?.phase) || L('Translating…', 'Перевод…', '正在翻译…')}`
        : isCdpNative
          ? `CDP Zero-Leak → ${(data.targetLanguage || 'ru').toUpperCase()} (${data.translatorModel || 'flash-lite'})`
          : isTranslate
            ? `EN → ${(data.targetLanguage || 'ru').toUpperCase()} (${data.translatorModel || 'flash-lite'})`
            : L('Native chat mode', 'Прямой RU в чате', '主聊天直出');
  }

  if (convSel && document.activeElement !== convSel) {
    const opts = [element('option', L('Auto (active chat)', 'Авто (текущий чат)', '自动（当前对话）'))];
    opts[0].value = 'auto';
    for (const c of data.conversations || []) {
      const label = `${c.title || c.id.slice(0, 8)}${c.turnsCount ? ` (${c.turnsCount})` : ''}`;
      const o = element('option', label);
      o.value = c.id;
      opts.push(o);
    }
    convSel.replaceChildren(...opts);
    if (liveChatSelectedConv && [...convSel.options].some(o => o.value === liveChatSelectedConv)) {
      convSel.value = liveChatSelectedConv;
    } else {
      convSel.value = 'auto';
    }
  }

  const turns = Array.isArray(data.turns) ? data.turns : [];
  if ($('chat-nav-count')) {
    $('chat-nav-count').textContent = turns.length ? String(turns.length) : '';
  }

  const wasAtBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
  feed.replaceChildren();

  if (!turns.length) {
    const emptyBox = element(
      'div',
      data.conversationId
        ? L(
            `No translated turns yet for chat ${data.conversationId.slice(0, 8)}. Send a prompt in Antigravity to see EN → ${(data.targetLanguage || 'ru').toUpperCase()} output here.`,
            `В чате ${data.conversationId.slice(0, 8)} ещё нет записанных шагов. Отправьте новый запрос в Antigravity — ответ автоматически появится здесь на русском.`,
            `对话 ${data.conversationId.slice(0, 8)} 暂无翻译记录，发送新消息后回复将实时显示在此。`
          )
        : L(
            'Send a prompt in Antigravity while the translator is ON to view the real-time RU translation here.',
            'Отправьте запрос в Antigravity при включённом переводчике — здесь сразу появится русский перевод ответов модели.',
            '在翻译器开启状态下向 Antigravity 发送消息，即可在此查看实时译文。'
          ),
      'empty'
    );
    feed.append(emptyBox);
    if (jumpBtn) jumpBtn.classList.add('hidden');
    return;
  }

  for (const turn of turns) {
    const wrap = element('div', null, 'lc-turn');

    if (turn.userOriginal) {
      const userCard = element('div', null, 'lc-user');
      const uMeta = element('div', null, 'lc-user-meta');
      const dirTxt =
        turn.userTranslated && turn.userTranslated !== turn.userOriginal
          ? `${(turn.sourceLanguage || 'ru').toUpperCase()} → EN`
          : (turn.sourceLanguage || 'en').toUpperCase();
      uMeta.append(
        element('span', `${L('You', 'Вы', '用户')} · ${dirTxt}`),
        element('span', turn.at ? new Date(turn.at).toLocaleTimeString(uiLocale()) : '')
      );
      userCard.append(uMeta, element('div', turn.userOriginal, 'lc-user-text'));
      wrap.append(userCard);
    }

    const hasReply = Boolean(turn.replyEn || turn.replyTranslated);
    const asst = element('div', null, 'lc-assistant' + (turn.state !== 'done' ? ' is-pending' : ''));
    const head = element('div', null, 'lc-head');
    const badges = element('div', null, 'lc-badges');
    badges.append(element('span', `${turn.model || 'Antigravity'}`, 'lc-model-tag'));

    const stPill = element('span', '', 'lc-status-pill');
    if (turn.state === 'waiting_agent') {
      stPill.className = 'lc-status-pill busy';
      stPill.textContent = L('Waiting for agent…', 'Ожидание ответа агента…', '等待智能体回复…');
    } else if (turn.state === 'translating_reply') {
      stPill.className = 'lc-status-pill busy';
      stPill.textContent = L('Translating EN → RU…', 'Перевод EN → RU…', '正在翻译…');
    } else if (turn.state === 'error') {
      stPill.textContent = `${turn.error || 'Error'}`;
    } else if (turn.passthrough && isRussianTextHint(turn.replyTranslated || turn.replyEn)) {
      stPill.className = 'lc-status-pill ok';
      stPill.textContent = L('Direct RU', 'Напрямую RU', '原文回复');
    } else if (turn.replyTranslated && turn.replyTranslated !== turn.replyEn) {
      stPill.className = 'lc-status-pill ok';
      const secStr = turn.replyDurationMs ? ` · ${(turn.replyDurationMs / 1000).toFixed(1)}s` : '';
      stPill.textContent = `EN → ${(turn.targetLanguage || 'ru').toUpperCase()}${secStr}`;
    } else {
      stPill.textContent = L('EN (untranslated)', 'EN (без перевода)', '英文原文');
    }
    badges.append(stPill);

    if (turn.savedOutputTokens > 0) {
      const pct = turn.virtualOutputTokens > 0 ? Math.round((turn.savedOutputTokens / turn.virtualOutputTokens) * 100) : 0;
      badges.append(
        element(
          'span',
          `+${turn.savedOutputTokens.toLocaleString(uiLocale())} ${L('out tok', 'out-ток', '输出词元')}${pct > 0 ? ` (-${pct}%)` : ''}`,
          'lc-savings-pill'
        )
      );
    }

    const actions = element('div', null, 'lc-actions');
    const hasDistinctTranslation = Boolean(turn.replyTranslated && turn.replyEn && turn.replyTranslated !== turn.replyEn);
    const showingEn = liveChatShowEnSet.has(turn.id) || (!turn.replyTranslated && Boolean(turn.replyEn));

    if (hasDistinctTranslation) {
      const toggleLangBtn = element(
        'button',
        showingEn ? L('Show RU', 'Показать RU', '显示译文') : L('EN / RU', 'EN / RU', '原文 / 译文'),
        'lc-btn'
      );
      toggleLangBtn.type = 'button';
      toggleLangBtn.onclick = () => {
        if (liveChatShowEnSet.has(turn.id)) liveChatShowEnSet.delete(turn.id);
        else liveChatShowEnSet.add(turn.id);
        renderLiveChat(liveChatLastData);
      };
      actions.append(toggleLangBtn);
    }

    if (hasReply) {
      const copyBtn = element(
        'button',
        L('Copy', 'Копировать RU', '复制'),
        'lc-btn'
      );
      copyBtn.type = 'button';
      copyBtn.onclick = async () => {
        const txt = (showingEn ? turn.replyEn : turn.replyTranslated) || turn.replyEn || turn.replyTranslated || '';
        try {
          await navigator.clipboard.writeText(txt);
          copyBtn.textContent = L('Copied', 'Скопировано', '已复制');
          setTimeout(() => {
            copyBtn.textContent = L('Copy', 'Копировать RU', '复制');
          }, 1500);
        } catch {}
      };
      actions.append(copyBtn);
    }

    if (turn.replyEn && (!turn.replyTranslated || (turn.backfilled && !turn.passthrough))) {
      const trBtn = element(
        'button',
        turn.replyTranslated ? L('Retranslate', 'Переперевести', '重新翻译') : L('Translate to RU', 'Перевести на RU', '翻译成中文/俄文'),
        'lc-btn primary-inline'
      );
      trBtn.type = 'button';
      trBtn.onclick = () => {
        enqueue(
          'retranslateTurn',
          { conversationId: data.conversationId, turnId: turn.id, replyText: turn.replyEn },
          () => {
            liveChatShowEnSet.delete(turn.id);
            return pollLiveChat(true);
          }
        );
      };
      actions.append(trBtn);
    }

    head.append(badges, actions);
    asst.append(head);

    const bodyMd = element('div', null, 'lc-md');
    const displayText = showingEn ? turn.replyEn : turn.replyTranslated || turn.replyEn || '';
    if (displayText) {
      bodyMd.append(renderSafeMarkdown(displayText));
    } else if (turn.state === 'waiting_agent') {
      bodyMd.append(element('div', L('The model is thinking & calling tools in EN…', 'Модель думает и выполняет шаги на английском…', '模型正在思考并调用工具…'), 'muted'));
    }
    asst.append(bodyMd);
    wrap.append(asst);
    feed.append(wrap);
  }

  if (liveChatStickBottom || wasAtBottom) {
    feed.scrollTop = feed.scrollHeight;
    if (jumpBtn) jumpBtn.classList.add('hidden');
  } else if (jumpBtn) {
    jumpBtn.classList.remove('hidden');
  }
}

function isRussianTextHint(text) {
  return (String(text || '').match(/[а-яё]/gi) || []).length > 24;
}

async function pollLiveChat(force = false) {
  if (liveChatPollBusy && !force) return;
  liveChatPollBusy = true;
  try {
    const hostConv = typeof window !== 'undefined' && window.sidecar?.conversationId ? String(window.sidecar.conversationId) : '';
    const convParam = liveChatSelectedConv === 'auto' ? hostConv : liveChatSelectedConv;
    const etagParam = force ? '' : liveChatEtag;
    const transportFetch =
      typeof window !== 'undefined' && typeof window.sidecar?.fetch === 'function'
        ? window.sidecar.fetch.bind(window.sidecar)
        : fetch;
    const qs = new URLSearchParams();
    if (convParam) qs.set('conversationId', convParam);
    if (etagParam) qs.set('etag', etagParam);

    let payload = null;
    try {
      const res = await transportFetch(`/api/live-chat?${qs.toString()}`, { method: 'GET', cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        if (json?.ok) payload = json.value;
      } else if (res.status === 404) {
        // Fallback for older sidecar host process until Antigravity reloads tra_dashboard
        payload = await request('getLiveChat', { conversationId: convParam, etag: etagParam });
      }
    } catch {
      payload = await request('getLiveChat', { conversationId: convParam, etag: etagParam });
    }

    if (!payload) return;
    if (payload.unchanged) return;
    liveChatEtag = payload.etag || '';
    liveChatLastData = payload;
    renderLiveChat(payload);
  } catch {
    // Ignore transient poll errors
  } finally {
    liveChatPollBusy = false;
  }
}

function saveTranslator(overrideEnabled = undefined, overrideOutputMode = undefined) {
  if (editing) return;
  const value = $('translator-model').value;
  const pair = value ? JSON.parse(value) : null;
  const enabledVal = typeof overrideEnabled === 'boolean' ? overrideEnabled : $('translator-enabled').checked;
  const modeVal =
    overrideOutputMode ||
    $('antigravity-output-mode')?.value ||
    $('live-chat-output-mode')?.value ||
    'translate';
  if ($('antigravity-output-mode')) $('antigravity-output-mode').value = modeVal;
  if ($('live-chat-output-mode')) $('live-chat-output-mode').value = modeVal;
  enqueue(
    'saveTranslator',
    {
      enabled: enabledVal,
      antigravityOutputMode: modeVal,
      antigravityAutoAttach: $('translator-auto-attach') ? $('translator-auto-attach').checked : true,
      enableCascade: $('translator-enable-cascade') ? $('translator-enable-cascade').checked : true,
      autoFallback: $('translator-auto-fallback') ? $('translator-auto-fallback').checked : (state?.translator?.autoFallback === true),
      allowPaidRouterModels: $('translator-allow-paid-routers')
        ? $('translator-allow-paid-routers').checked
        : ($('connection-include-paid') ? $('connection-include-paid').checked : (state?.translator?.allowPaidRouterModels === true)),
      checkUpdates: $('translator-check-updates') ? $('translator-check-updates').checked : (state?.translator?.checkUpdates !== false),
      autoLanguage: $('translator-auto-language').checked,
      showIndicators: $('translator-show-indicators') ? $('translator-show-indicators').checked : false,
      instructions: $('translator-instructions') ? $('translator-instructions').value : '',
      connectionId: pair?.[0] || state?.translator?.connectionId || state?.selectedId || null,
      model: pair?.[1] || state?.translator?.model || '',
      effort: $('translator-effort').value,
      targetLanguage: $('translator-language').value || 'ru'
    },
    () => Promise.all([reload(), pollLiveChat(true)])
  ).catch(() => {
    reload(true);
  });
}

function reload(full = false) {
  const run = reloading.then(async () => {
    const next = await request('snapshot');
    if (next?.uiBuildHash) {
      if (loadedUiBuildHash && loadedUiBuildHash !== next.uiBuildHash) {
        window.location.reload();
        return;
      }
      loadedUiBuildHash = next.uiBuildHash;
    }
    if (!timers.size && !saving && ($('save-status').textContent === 'Загрузка…' || $('save-status').textContent === 'Loading…' || $('save-status').textContent === '加载中…')) {
      status(L('Synchronized', 'Синхронизировано', '已同步'));
    }
    if (!full && JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    if ($('brand-version') && state.version) {
      $('brand-version').textContent = `v${state.version}`;
    }
    if ($('btn-check-update')) {
      const upd = state.updateStatus;
      $('btn-check-update').classList.toggle('accent-btn', Boolean(upd?.available));
      if (upd?.available) {
        const badge = upd.kind === 'commit' ? (upd.latestSha || '').slice(0, 7) : `v${upd.latestVersion}`;
        $('btn-check-update').title = L(
          `Update available (${badge}) — click to notify`,
          `Доступно обновление (${badge}) — нажмите для уведомления`,
          `发现新版本 (${badge}) — 点击查看`
        );
      }
    }
    $('connection-count').textContent = state.connections.length;
    $('model-count').textContent = `${state.models.filter(m => m.enabled).length}/${state.models.length}`;

    if (!uiStateApplied) {
      uiStateApplied = true;
      const u = state.uiState || {};
      const initialLang = ['en', 'ru', 'zh'].includes(u.uiLang) ? u.uiLang : 'ru';
      if (typeof u.filterOnline === 'boolean') $('filter-online').checked = u.filterOnline;
      if (typeof u.filterOffline === 'boolean') $('filter-offline').checked = u.filterOffline;
      if (typeof u.filterUnchecked === 'boolean') $('filter-unchecked').checked = u.filterUnchecked;
      if (u.checkBatch === '10' || u.checkBatch === '20') $('check-batch').value = u.checkBatch;
      if (typeof u.modelSearch === 'string') $('model-search').value = u.modelSearch;
      if (typeof u.translatorModelSearch === 'string') $('translator-model-search').value = u.translatorModelSearch;
      if (typeof u.translatorLanguageSearch === 'string') $('translator-language-search').value = u.translatorLanguageSearch;
      if (u.connectionId && state.connections.some(c => c.id === u.connectionId)) connectionId = u.connectionId;
      if (['today', 'week', 'month', 'all'].includes(u.econPeriod)) selectedEconPeriod = u.econPeriod;
      const urlTab = new URLSearchParams(location.search).get('tab');
      const isSidecarHost = typeof window !== 'undefined' && Boolean(window.sidecar);
      const targetTab = ['chat', 'dashboard', 'economics', 'connections', 'models'].includes(urlTab)
        ? urlTab
        : ['chat', 'dashboard', 'economics', 'connections', 'models'].includes(u.tab)
          ? u.tab
          : isSidecarHost && state?.translator?.antigravityOutputMode !== 'cdp_native'
            ? 'chat'
            : 'dashboard';
      activateTab(targetTab);
      applyUiLanguage(initialLang);
    }

    renderSidebarTranslatorBox();
    renderDashboard();
    renderEconomics();
    renderConnections();
    renderProviderHub();
    renderRecommendationBox();
    renderModels();
    renderJob();
    updateConnectionLabels();
    if (state?.checkJob?.running) {
      setTimeout(() => {
        if (!editing && !saving && !timers.size) reload(false);
      }, 250);
    }
    if ((full || !connectionId || $('connection-editor')?.classList.contains('hidden')) && !timers.size) {
      showConnection(
        (connectionId && state.connections.some(c => c.id === connectionId) ? connectionId : null) ||
          state.selectedId ||
          state.connections[0]?.id,
        false
      );
    }
  });
  reloading = run.catch(() => {});
  return run;
}

for (const langBtn of document.querySelectorAll('[data-ui-lang]')) {
  langBtn.onclick = () => {
    applyUiLanguage(langBtn.dataset.uiLang || 'en');
    persistUiState();
  };
}

for (const b of document.querySelectorAll('[data-tab]')) {
  b.onclick = () => {
    activateTab(b.dataset.tab);
    persistUiState();
  };
}

for (const btn of document.querySelectorAll('[data-econ-period]')) {
  btn.onclick = () => {
    selectedEconPeriod = btn.dataset.econPeriod || 'all';
    renderEconomics();
    persistUiState();
  };
}

for (const card of document.querySelectorAll('[data-select-period]')) {
  card.onclick = () => {
    selectedEconPeriod = card.dataset.selectPeriod || 'all';
    renderEconomics();
    persistUiState();
  };
}

for (const kpiCard of document.querySelectorAll('.econ-kpi-card')) {
  kpiCard.onclick = () => {
    const target = $('econ-by-model-table');
    if (target?.scrollIntoView) target.scrollIntoView({ behavior: 'auto', block: 'nearest' });
  };
}

if ($('econ-active-tariff-pill')) {
  $('econ-active-tariff-pill').style.cursor = 'pointer';
  $('econ-active-tariff-pill').onclick = () => {
    const target = $('econ-preset-select');
    if (target?.scrollIntoView) {
      target.scrollIntoView({ behavior: 'auto', block: 'center' });
      target.focus?.();
    }
  };
}

$('btn-translator-on').onclick = () => {
  $('translator-enabled').checked = true;
  saveTranslator(true);
};

$('btn-translator-off').onclick = () => {
  $('translator-enabled').checked = false;
  saveTranslator(false);
};

$('dash-enable-translator').onclick = () => {
  $('translator-enabled').checked = true;
  saveTranslator(true);
};

$('dash-disable-translator').onclick = () => {
  $('translator-enabled').checked = false;
  saveTranslator(false);
};

if ($('btn-refresh-status')) {
  $('btn-refresh-status').onclick = async ev => {
    await flush();
    const prevHash = loadedUiBuildHash;
    await reload(true);
    if (ev?.shiftKey || (prevHash && state?.uiBuildHash && state.uiBuildHash !== prevHash)) {
      window.location.reload();
      return;
    }
    notify(L('Status synchronized.', 'Статус синхронизирован.', '状态已同步。'));
  };
}

$('dash-apply-translator').onclick = () => {
  saveTranslator();
};

$('dash-test-translator').onclick = async () => {
  const val = $('translator-model').value;
  const pair = val ? JSON.parse(val) : null;
  probeResult = { pending: true };
  renderProbeResult();
  try {
    const res = await enqueue('testTranslator', {
      connectionId: pair?.[0],
      model: pair?.[1],
      effort: $('translator-effort').value
    });
    probeResult = { success: res.status === 'online', detail: res.detail };
    renderProbeResult();
    await reload();
  } catch (err) {
    probeResult = { success: false, detail: err.message };
    renderProbeResult();
  }
};

if ($('dash-test-codex')) {
  $('dash-test-codex').onclick = async () => {
    probeResult = { pending: true };
    renderProbeResult();
    try {
      const res = await enqueue('testCodexPipeline', {});
      const statusParts = [
        res?.liveOk ? L('Live: OK', 'Сеть: OK', '在线: OK') : L('Live: FAIL', 'Сеть: СБОЙ', '在线: 失败'),
        res?.cacheUsed ? L('Cache: HIT', 'Кэш: ХИТ', '缓存: 命中') : L('Cache: bypassed', 'Кэш: обойдён', '缓存: 已绕过'),
        res?.usedFallback ? L('Route: fallback', 'Маршрут: резерв', '路由: 备用') : L('Route: primary', 'Маршрут: основной', '路由: 主路由'),
        res?.codexRouted ? L('Codex: routed', 'Codex: подключён', 'Codex: 已接入') : L('Codex: NOT routed', 'Codex: НЕ подключён', 'Codex: 未接入')
      ];
      probeResult = {
        success: Boolean(res?.ok && res?.liveOk && res?.placeholdersOk),
        detail: `[${statusParts.join(' · ')}] ${res?.detail || res?.error || ''}`.trim()
      };
      renderProbeResult();
      await reload(true);
    } catch (err) {
      probeResult = { success: false, detail: err.message };
      renderProbeResult();
      await reload(true);
    }
  };
}

if ($('dash-reset-health')) {
  $('dash-reset-health').onclick = () => {
    enqueue('resetRouteHealth', {}, async () => {
      await reload(true);
      notify(L('All route cooldowns reset.', 'Паузы всех провайдеров сброшены.', '所有路由冷却已重置。'));
    });
  };
}

if ($('dash-clear-cache')) {
  $('dash-clear-cache').onclick = () => {
    enqueue('clearTranslationCache', {}, async () => {
      await reload(true);
      notify(
        L(
          '30-day global translation cache cleared (conversation & native history are kept separately).',
          'Глобальный 30-дневный кэш переводов очищен (история диалогов и нативная история хранятся отдельно).',
          '已清空 30 天全局翻译缓存（对话与本地历史记录单独保留）。'
        )
      );
    });
  };
}

if ($('translator-enable-cascade')) {
  $('translator-enable-cascade').onchange = () => saveTranslator();
}
if ($('translator-auto-fallback')) {
  $('translator-auto-fallback').onchange = () => saveTranslator();
}
if ($('translator-allow-paid-routers')) {
  $('translator-allow-paid-routers').onchange = () => {
    if ($('connection-include-paid')) $('connection-include-paid').checked = $('translator-allow-paid-routers').checked;
    saveTranslator();
  };
}
if ($('connection-include-paid')) {
  $('connection-include-paid').onchange = () => {
    if ($('translator-allow-paid-routers')) $('translator-allow-paid-routers').checked = $('connection-include-paid').checked;
    saveTranslator();
  };
}
if ($('translator-check-updates')) {
  $('translator-check-updates').onchange = () => saveTranslator();
}
if ($('btn-check-update')) {
  $('btn-check-update').onclick = async () => {
    $('btn-check-update').disabled = true;
    try {
      const res = await request('checkUpdate', { force: true, notify: true, forceNotify: true });
      await reload(true);
      if (res?.available) {
        const target = res.kind === 'commit' ? (res.latestSha || '').slice(0, 7) : `v${res.latestVersion}`;
        notify(L(`Update available: ${target}`, `Доступно обновление: ${target}`, `发现新版本：${target}`));
      } else if (res?.ok) {
        notify(L(`Up to date (v${res.currentVersion})`, `Установлена последняя версия (v${res.currentVersion})`, `已是最新版本 (v${res.currentVersion})`));
      } else {
        notify(L('Could not reach GitHub right now.', 'Не удалось проверить GitHub прямо сейчас.', '暂时无法连接 GitHub。'));
      }
    } catch (err) {
      notify(localizeMessage(err.message));
    } finally {
      $('btn-check-update').disabled = false;
    }
  };
}

if ($('dash-save-backup-key')) {
  $('dash-save-backup-key').onclick = () => {
    const inp = $('failover-backup-key-input');
    const key = String(inp?.value || '').trim();
    if (!key) {
      notify(L('Enter a backup Google AI API key first.', 'Сначала введите резервный ключ Google AI.', '请先输入备用 Google AI 密钥。'));
      return;
    }
    enqueue('saveBackupGoogleKey', { apiKey: key }, async () => {
      if (inp) inp.value = '';
      await reload(true);
      notify(L('Backup Google AI key encrypted and saved.', 'Резервный ключ Google AI зашифрован и сохранён.', '备用 Google AI 密钥已加密保存。'));
    });
  };
}

if ($('dash-clear-backup-key')) {
  $('dash-clear-backup-key').onclick = () => {
    enqueue('clearBackupGoogleKey', {}, async () => {
      const inp = $('failover-backup-key-input');
      if (inp) inp.value = '';
      await reload(true);
      notify(L('Backup Google AI key removed.', 'Резервный ключ Google AI удалён.', '已移除备用 Google AI 密钥。'));
    });
  };
}

if ($('dash-add-fallback')) {
  $('dash-add-fallback').onclick = () => {
    const val = $('failover-add-select')?.value;
    if (!val) return;
    try {
      const [cid, model] = JSON.parse(val);
      const current = Array.isArray(state?.translator?.fallbackRoutes) ? state.translator.fallbackRoutes.slice() : [];
      if (current.some(x => x.connectionId === cid && x.model === model)) return;
      current.push({ connectionId: cid, model, effort: '' });
      enqueue('saveFallbackRoutes', { fallbackRoutes: current }, () => reload(true));
    } catch {}
  };
}

if ($('dash-native-attach')) {
  $('dash-native-attach').onclick = async () => {
    try {
      await enqueue('attachNative', {}, () => reload(true));
      notify(L('Attached to Antigravity native chat via CDP (0% context leak).', 'Подключено к нативному чату Antigravity по CDP (0% утечек в контекст).', '已通过 CDP 挂载到 Antigravity 原生聊天（0% 上下文泄露）。'));
    } catch (err) {
      notify(localizeMessage(err.message));
    }
  };
}

if ($('dash-native-detach')) {
  $('dash-native-detach').onclick = async () => {
    try {
      await enqueue('detachNative', {}, () => reload(true));
      notify(L('Detached from Antigravity native chat.', 'Отключено от нативного чата Antigravity.', '已断开 Antigravity 原生聊天挂载。'));
    } catch (err) {
      notify(localizeMessage(err.message));
    }
  };
}

if ($('dash-native-inspect')) {
  $('dash-native-inspect').onclick = async () => {
    try {
      const res = await request('inspectNative', {});
      const list = Array.isArray(res?.reports) ? res.reports : [];
      const first = list[0];
      notify(
        first
          ? L(
              `CDP compatible: Antigravity v${first.version} (${list.length} window(s), ${first.methods?.length || 0} RPCs).`,
              `CDP совместим: Antigravity v${first.version} (окон: ${list.length}, RPC: ${first.methods?.length || 0}).`,
              `CDP 兼容：Antigravity v${first.version}（窗口数 ${list.length}）。`
            )
          : L('No open Antigravity windows found.', 'Открытые окна Antigravity не найдены.', '未找到打开的 Antigravity 窗口。')
      );
      await reload(true);
    } catch (err) {
      notify(localizeMessage(err.message));
    }
  };
}

$('dash-install-plugin').onclick = () =>
  enqueue('installPlugin', { restartDesktop: false }, async () => {
    await reload(true);
    notify(L('Translation interception enabled for Codex CLI.', 'Перехват переводчика включён для Codex CLI.', '已为 Codex CLI 启用翻译拦截。'));
  });

$('dash-disable-plugin').onclick = () =>
  enqueue('disablePlugin', { uninstallFromCodex: false, restartDesktop: false }, async () => {
    await reload(true);
    notify(L('Codex switched to direct connection.', 'Codex переключён на прямое соединение.', 'Codex 已切换为直连。'));
  });

if ($('dash-open-economics')) {
  $('dash-open-economics').onclick = async () => {
    await flush();
    activateTab('economics');
    persistUiState();
  };
}

for (const navBtn of [$('btn-open-providers'), $('dash-open-providers')]) {
  if (navBtn) {
    navBtn.onclick = async () => {
      await flush();
      activateTab('connections');
      persistUiState();
    };
  }
}

if ($('btn-scan-providers')) {
  $('btn-scan-providers').onclick = () => void scanLocalProviders();
}

for (const tabBtn of document.querySelectorAll('[data-preset-cat]')) {
  tabBtn.onclick = () => {
    selectedPresetCategory = tabBtn.dataset.presetCat || 'api';
    renderProviderHub();
  };
}

if ($('recommend-connection')) {
  $('recommend-connection').onclick = async () => {
    await flush();
    if (!connectionId || recommendingModels) return;
    recommendingModels = true;
    $('recommend-connection').disabled = true;
    renderRecommendationBox();
    try {
      const includePaid = $('connection-include-paid')
        ? $('connection-include-paid').checked
        : ($('translator-allow-paid-routers')?.checked === true);
      const res = await request('recommendModels', { connectionId, refresh: false, liveTest: true, topN: 3, includePaid });
      recommendationResult = res;
      await reload(true);
      if (res?.best?.id) {
        notify(L(`Best model: ${res.best.id} (${res.best.score}/100)`, `Лучшая модель: ${res.best.id} (${res.best.score}/100)`, `最佳推荐：${res.best.id} (${res.best.score}/100)`));
      }
    } catch (err) {
      notify(localizeMessage(err.message));
    } finally {
      recommendingModels = false;
      if ($('recommend-connection')) $('recommend-connection').disabled = false;
      renderRecommendationBox();
    }
  };
}

if ($('econ-preset-select')) {
  $('econ-preset-select').onchange = () => {
    if (editing) return;
    const presetId = $('econ-preset-select').value;
    const isAutoCodex = presetId === state?.economics?.activeCodexModel;
    enqueue('saveEconomicsPricing', { presetId, autoDetectModel: isAutoCodex }, () => reload(true));
  };
}

if ($('econ-auto-detect-model')) {
  $('econ-auto-detect-model').onchange = () => {
    if (editing) return;
    const autoDetectModel = $('econ-auto-detect-model').checked;
    const presetId = autoDetectModel
      ? state?.economics?.activeCodexModel || 'gpt-6.1-sol'
      : $('econ-preset-select')?.value || 'gpt-6.1-sol';
    enqueue('saveEconomicsPricing', { presetId, autoDetectModel }, () => reload(true));
  };
}

function saveCustomEconomicsPricing() {
  if (editing) return;
  const selectedModelId = $('econ-preset-select')?.value || state?.economics?.activeCodexModel || 'gpt-6.1-sol';
  const priceIn = Number($('econ-price-in')?.value || 0);
  const priceCached = Number($('econ-price-cached')?.value || 0);
  const priceWrite30m = $('econ-price-write-30m') ? Number($('econ-price-write-30m').value || 0) : Number((priceIn * 1.25).toFixed(4));
  const priceWrite12h = $('econ-price-write-12h') ? Number($('econ-price-write-12h').value || 0) : Number((priceIn * 2.5).toFixed(4));
  const discountPct =
    priceIn > 0
      ? Number((Math.max(0, (priceIn - priceCached) / priceIn) * 100).toFixed(2))
      : Number($('econ-cache-discount')?.value || 0);

  if (selectedModelId && selectedModelId !== 'custom') {
    enqueue(
      'saveModelRate',
      {
        modelId: selectedModelId,
        priceInPerMillion: priceIn,
        priceCachedPerMillion: priceCached,
        cacheDiscountPercent: discountPct,
        priceCacheWrite30mPerMillion: priceWrite30m,
        priceCacheWrite12hPerMillion: priceWrite12h,
        priceOutPerMillion: Number($('econ-price-out')?.value || 0),
        translatorPricePerMillion: Number($('econ-price-trans')?.value || 0)
      },
      () => reload(true)
    );
    return;
  }

  enqueue(
    'saveEconomicsPricing',
    {
      presetId: 'custom',
      priceInPerMillion: priceIn,
      priceCachedPerMillion: priceCached,
      cacheDiscountPercent: discountPct,
      priceCacheWrite30mPerMillion: priceWrite30m,
      priceCacheWrite12hPerMillion: priceWrite12h,
      priceOutPerMillion: Number($('econ-price-out')?.value || 0),
      translatorPricePerMillion: Number($('econ-price-trans')?.value || 0)
    },
    () => reload(true)
  );
}

if ($('econ-price-in')) {
  $('econ-price-in').oninput = () => {
    const pIn = Number($('econ-price-in').value || 0);
    const disc = Number($('econ-cache-discount')?.value ?? 90);
    if ($('econ-price-cached') && pIn >= 0) {
      $('econ-price-cached').value = Number((pIn * (1 - Math.min(100, Math.max(0, disc)) / 100)).toFixed(4));
    }
    if ($('econ-price-write-30m') && pIn >= 0) {
      $('econ-price-write-30m').value = Number((pIn * 1.25).toFixed(4));
    }
    if ($('econ-price-write-12h') && pIn >= 0) {
      $('econ-price-write-12h').value = Number((pIn * 2.5).toFixed(4));
    }
    debounce('economicsPricing', saveCustomEconomicsPricing);
  };
}

if ($('econ-price-cached')) {
  $('econ-price-cached').oninput = () => {
    const pIn = Number($('econ-price-in')?.value || 0);
    const pCac = Number($('econ-price-cached').value || 0);
    if ($('econ-cache-discount') && pIn > 0) {
      $('econ-cache-discount').value = Number((Math.max(0, (pIn - pCac) / pIn) * 100).toFixed(1));
    }
    debounce('economicsPricing', saveCustomEconomicsPricing);
  };
}

if ($('econ-cache-discount')) {
  $('econ-cache-discount').oninput = () => {
    const pIn = Number($('econ-price-in')?.value || 0);
    const disc = Math.min(100, Math.max(0, Number($('econ-cache-discount').value || 0)));
    if ($('econ-price-cached')) {
      $('econ-price-cached').value = Number((pIn * (1 - disc / 100)).toFixed(4));
    }
    debounce('economicsPricing', saveCustomEconomicsPricing);
  };
}

for (const id of ['econ-price-write-30m', 'econ-price-write-12h', 'econ-price-out', 'econ-price-trans']) {
  if ($(id)) {
    $(id).oninput = () => debounce('economicsPricing', saveCustomEconomicsPricing);
  }
}

if ($('econ-sync-pricing')) {
  $('econ-sync-pricing').onclick = () =>
    enqueue('syncEconomicsPricing', {}, async res => {
      await reload(true);
      notify(
        res?.synced
          ? L(`Synced ${res.modelsCount || 0} models from OpenAI Pricing (4h timer reset).`, `Обновлено тарифов с сайта OpenAI: ${res.modelsCount || 0} (таймер 4ч перезапущен).`, `已从 OpenAI 同步 ${res.modelsCount || 0} 个模型价格（4 小时计时器已重置）。`)
          : L('Could not reach OpenAI Pricing; using saved rates.', 'Сайт тарифов OpenAI недоступен; используются сохранённые тарифы.', '无法连接 OpenAI 价格页面；继续使用已保存的费率。')
      );
    });
}

if ($('econ-save-model-rate')) {
  $('econ-save-model-rate').onclick = () => {
    saveCustomEconomicsPricing();
    notify(L(`Rate saved for model ${$('econ-preset-select')?.value || ''}.`, `Тариф сохранён для модели ${$('econ-preset-select')?.value || ''}.`, `已保存模型 ${$('econ-preset-select')?.value || ''} 的费率。`));
  };
}

if ($('econ-reset-model-rate')) {
  $('econ-reset-model-rate').onclick = () => {
    const modelId = $('econ-preset-select')?.value || state?.economics?.activeCodexModel || 'gpt-6.1-sol';
    if (modelId === 'custom') return;
    enqueue('resetModelRate', { modelId }, async () => {
      await reload(true);
      notify(L(`Default rate restored for ${modelId}.`, `Для модели ${modelId} восстановлен тариф по умолчанию.`, `模型 ${modelId} 的费率已恢复默认值。`));
    });
  };
}

if ($('econ-reset-stats')) {
  $('econ-reset-stats').onclick = () =>
    enqueue('resetEconomicsSession', {}, async () => {
      await reload(true);
      notify(L('Token statistics for this session have been reset.', 'Статистика токенов текущей сессии сброшена.', '本次会话的词元统计已重置。'));
    });
}

async function triggerEconomicsExport(format) {
  try {
    const res = await request('exportEconomics', { format });
    const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
    const blob = new Blob([res.content || ''], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.filename || `tra-translator-economics.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    notify(L(`${format.toUpperCase()} exported: ${a.download}`, `Экспорт ${format.toUpperCase()} выполнен: ${a.download}`, `${format.toUpperCase()} 已导出：${a.download}`));
  } catch (err) {
    notify(`${L('Export failed:', 'Ошибка экспорта:', '导出失败：')} ${localizeMessage(err.message)}`);
  }
}

if ($('econ-export-csv')) {
  $('econ-export-csv').onclick = () => triggerEconomicsExport('csv');
}
if ($('econ-export-json')) {
  $('econ-export-json').onclick = () => triggerEconomicsExport('json');
}

$('add-connection').onclick = async () => {
  await flush();
  await enqueue('createConnection', {}, async value => {
    connectionId = value.id;
    await reload(true);
  });
};

$('make-primary-connection').onclick = () => {
  if (!connectionId) return;
  enqueue('saveConnection', { id: connectionId, primary: true }, () => reload(true));
};

$('remove-connection').onclick = () => {
  if (!connectionId) return;
  enqueue('removeConnection', { id: connectionId }, async () => {
    connectionId = null;
    await reload(true);
  });
};

for (const id of ['connection-name', 'connection-url', 'connection-key']) {
  $(id).oninput = () => debounce('connection', saveConnection);
}
$('connection-kind').onchange = () => {
  const kindVal = $('connection-kind').value;
  if (kindVal === 'google_ai') {
    const cur = $('connection-url').value.trim();
    if (!cur || cur.includes('127.0.0.1:20128') || cur.includes('omniroute') || cur.startsWith('cli://')) {
      $('connection-url').value = 'https://generativelanguage.googleapis.com/v1beta';
    }
  } else if (kindVal === 'native_cli') {
    const cur = $('connection-url').value.trim();
    if (!cur || !cur.startsWith('cli://')) {
      $('connection-url').value = 'cli://gemini';
    }
  }
  saveConnection();
};

$('refresh-connection').onclick = async () => {
  await flush();
  if (!connectionId) return;
  $('connection-hint').textContent = L('Loading the model catalog from the server…', 'Загрузка каталога моделей с сервера…', '正在从服务器加载模型目录…');
  await enqueue('refreshModels', { id: connectionId }, async res => {
    await reload(true);
    notify(L(`Models loaded: ${res.count}`, `Загружено моделей: ${res.count}`, `已加载 ${res.count} 个模型`));
  });
};

$('check-connection').onclick = async () => {
  await flush();
  if (!connectionId) return;
  const batchSize = Number($('check-batch').value) === 20 ? 20 : 10;
  const includePaid = $('connection-include-paid')
    ? $('connection-include-paid').checked
    : ($('translator-allow-paid-routers')?.checked === true);
  await enqueue('checkModels', { connectionId, batchSize, includePaid }, res => {
    if (res?.skippedPaid > 0) {
      notify(
        L(
          `Checking ${res.total} free models (skipped ${res.skippedPaid} paid models to protect balance).`,
          `Проверяю ${res.total} бесплатных моделей (пропущено ${res.skippedPaid} платных для защиты баланса).`,
          `正在检测 ${res.total} 个免费模型（已跳过 ${res.skippedPaid} 个付费模型以保护余额）。`
        )
      );
    }
    return reload();
  });
};

$('refresh-all').onclick = async () => {
  await flush();
  await enqueue('refreshAllModels', {}, () => reload(true));
};

$('check-all').onclick = async () => {
  await flush();
  const batchSize = Number($('check-batch').value) === 20 ? 20 : 10;
  const includePaid = $('translator-allow-paid-routers')?.checked === true;
  await enqueue('checkModels', { connectionId: $('model-provider').value || null, batchSize, includePaid }, res => {
    if (res?.skippedPaid > 0) {
      notify(
        L(
          `Checking ${res.total} free models (skipped ${res.skippedPaid} paid models to protect balance).`,
          `Проверяю ${res.total} бесплатных моделей (пропущено ${res.skippedPaid} платных для защиты баланса).`,
          `正在检测 ${res.total} 个免费模型（已跳过 ${res.skippedPaid} 个付费模型以保护余额）。`
        )
      );
    }
    return reload();
  });
};

$('cancel-check').onclick = () => enqueue('cancelCheck', {}, () => reload());

$('enable-filtered').onclick = () => {
  const items = getFilteredModels().map(m => ({ connectionId: m.connectionId, model: m.id, enabled: true }));
  enqueue('setBulkModelsEnabled', { items, enabled: true }, () => reload());
};

$('disable-filtered').onclick = () => {
  const items = getFilteredModels().map(m => ({ connectionId: m.connectionId, model: m.id, enabled: false }));
  enqueue('setBulkModelsEnabled', { items, enabled: false }, () => reload());
};

for (const id of ['model-search', 'model-provider', 'filter-online', 'filter-offline', 'filter-unchecked', 'check-batch']) {
  $(id).oninput = $(id).onchange = () => {
    renderModels();
    persistUiState();
  };
}

$('translator-enabled').onchange = () => saveTranslator();
$('translator-auto-language').onchange = () => saveTranslator();
if ($('translator-show-indicators')) $('translator-show-indicators').onchange = () => saveTranslator();
if ($('translator-auto-attach')) $('translator-auto-attach').onchange = () => saveTranslator();
if ($('antigravity-output-mode')) $('antigravity-output-mode').onchange = () => saveTranslator(undefined, $('antigravity-output-mode').value);
if ($('live-chat-output-mode')) $('live-chat-output-mode').onchange = () => saveTranslator(undefined, $('live-chat-output-mode').value);
if ($('live-chat-conv-select')) {
  $('live-chat-conv-select').onchange = () => {
    liveChatSelectedConv = $('live-chat-conv-select').value || 'auto';
    liveChatEtag = '';
    liveChatStickBottom = true;
    void pollLiveChat(true);
  };
}
if ($('live-chat-refresh')) {
  $('live-chat-refresh').onclick = () => {
    liveChatEtag = '';
    void pollLiveChat(true);
  };
}
if ($('live-chat-feed')) {
  $('live-chat-feed').onscroll = () => {
    const feed = $('live-chat-feed');
    const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
    liveChatStickBottom = atBottom;
    if ($('live-chat-jump-bottom')) $('live-chat-jump-bottom').classList.toggle('hidden', atBottom);
  };
}
if ($('live-chat-jump-bottom')) {
  $('live-chat-jump-bottom').onclick = () => {
    const feed = $('live-chat-feed');
    if (feed) feed.scrollTop = feed.scrollHeight;
    liveChatStickBottom = true;
    $('live-chat-jump-bottom').classList.add('hidden');
  };
}
if ($('translator-instructions')) $('translator-instructions').oninput = () => debounce('translator', () => saveTranslator());
$('translator-model').onchange = () => {
  fillTranslatorEfforts('');
  saveTranslator();
};
$('translator-effort').onchange = () => saveTranslator();
$('translator-language').onchange = () => saveTranslator();
$('translator-model-search').oninput = () => {
  renderDashboard();
  persistUiState();
};
$('translator-language-search').oninput = () => {
  renderDashboard();
  persistUiState();
};

window.addEventListener('beforeunload', () => {
  flush();
});

reload(true);
void pollLiveChat(true);
setInterval(() => {
  if (!editing && !saving && !timers.size) reload(false);
}, 2500);
setInterval(() => {
  const chatActive = !$('chat')?.classList.contains('hidden');
  if (chatActive && !editing && !saving && !timers.size) {
    void pollLiveChat(false);
  }
}, 1000);

// === UI v2: Collapsible Sidebar, Single Toggle, Theme Skin & Distribution Switcher ===
(function initUiV2Controls() {
  try {
    if (localStorage.getItem('tra_sidebar_collapsed') === '1') {
      document.body.classList.add('sidebar-collapsed');
    }
  } catch {}
  const collapseBtn = $('btn-collapse-sidebar');
  if (collapseBtn) {
    collapseBtn.addEventListener('click', () => {
      const collapsed = document.body.classList.toggle('sidebar-collapsed');
      try { localStorage.setItem('tra_sidebar_collapsed', collapsed ? '1' : '0'); } catch {}
      setTimeout(() => { if (typeof drawExpenditureChart === 'function') drawExpenditureChart(); }, 180);
    });
  }
  const sw = $('translator-toggle-switch');
  if (sw) {
    sw.addEventListener('change', () => {
      const target = sw.checked ? $('btn-translator-on') : $('btn-translator-off');
      if (target) target.click();
    });
  }

  // Theme Skin: Dark (default) / Paper (warm soft light, not pure white)
  const applyTheme = theme => {
    const isPaper = theme === 'paper';
    if (isPaper) document.documentElement.dataset.theme = 'paper';
    else delete document.documentElement.dataset.theme;
    const sun = $('theme-icon-sun');
    const moon = $('theme-icon-moon');
    if (sun) sun.classList.toggle('hidden', isPaper);
    if (moon) moon.classList.toggle('hidden', !isPaper);
    if (typeof drawExpenditureChart === 'function') drawExpenditureChart();
  };
  let savedTheme = 'dark';
  try {
    const qTheme = new URLSearchParams(location.search).get('theme');
    savedTheme = qTheme === 'paper' || qTheme === 'dark' ? qTheme : (localStorage.getItem('tra_theme') || 'dark');
  } catch {}
  applyTheme(savedTheme);
  const themeBtn = $('btn-theme-toggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'paper' ? 'dark' : 'paper';
      try { localStorage.setItem('tra_theme', next); } catch {}
      applyTheme(next);
    });
  }

  // Cost ($) / Tokens distribution switcher
  const tabCost = $('struct-tab-cost');
  const tabTok = $('struct-tab-tokens');
  const paneCost = $('struct-pane-cost');
  const paneTok = $('struct-pane-tokens');
  const cardTitle = $('struct-card-title');
  const setStructTab = which => {
    const isCost = which === 'cost';
    tabCost?.classList.toggle('active', isCost);
    tabTok?.classList.toggle('active', !isCost);
    paneCost?.classList.toggle('hidden', !isCost);
    paneTok?.classList.toggle('hidden', isCost);
    if (cardTitle) {
      cardTitle.textContent = isCost ? tr('econ.spend.title') : tr('econ.structure.title');
    }
  };
  if (tabCost) tabCost.addEventListener('click', () => setStructTab('cost'));
  if (tabTok) tabTok.addEventListener('click', () => setStructTab('tokens'));

  // Scenario bar scale toggle: Split (pair-relative) / Global (all vs uncached baseline)
  const scSplitBtn = $('sc-scale-split');
  const scGlobalBtn = $('sc-scale-global');
  const setScScale = mode => {
    window.__traScScale = mode;
    scSplitBtn?.classList.toggle('active', mode === 'split');
    scGlobalBtn?.classList.toggle('active', mode === 'global');
    if (typeof renderEconomics === 'function') renderEconomics();
  };
  if (scSplitBtn) scSplitBtn.addEventListener('click', () => setScScale('split'));
  if (scGlobalBtn) scGlobalBtn.addEventListener('click', () => setScScale('global'));
})();
