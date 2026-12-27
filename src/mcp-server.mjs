import path from 'node:path';
import readline from 'node:readline';
import { createTranslatorBridge, defaultBridgeDataDir } from './bridge.mjs';
import { sanitizePublicTranslatorSettings } from './core/translator.mjs';

function parseCliDataDir(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data-dir' && argv[i + 1]) return path.resolve(argv[i + 1]);
  }
  return defaultBridgeDataDir();
}

const bridge = createTranslatorBridge({ bridgeDir: parseCliDataDir(process.argv.slice(2)) });

const TOOLS = [
  {
    name: 'translator_status',
    description: 'Check TRA Translator status, active model (default: gemini-3.5-flash-lite via Antigravity Direct), and translation statistics.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'translator_toggle',
    description: 'Enable or disable the bidirectional RU<->EN translator.',
    inputSchema: {
      type: 'object',
      properties: { enabled: { type: 'boolean', description: 'True to enable, false to disable.' } },
      required: ['enabled'],
      additionalProperties: false
    }
  },
  {
    name: 'translator_configure',
    description: 'Configure translator model, targetLanguage, or showIndicators.',
    inputSchema: {
      type: 'object',
      properties: {
        model: { type: 'string' },
        targetLanguage: { type: 'string' },
        showIndicators: { type: 'boolean' },
        connectionId: { type: 'string', enum: ['antigravity-direct', 'custom-openai'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'translator_translate',
    description: 'Translate text using the configured Antigravity Direct gemini-3.5-flash-lite backend while preserving code blocks, paths, and identifiers.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        targetLanguage: { type: 'string', default: 'en' }
      },
      required: ['text'],
      additionalProperties: false
    }
  },
  {
    name: 'translator_stats',
    description: 'Return token economics & BPE savings summary recorded by the translator.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  }
];

async function handleCall(name, args = {}) {
  if (name === 'translator_status') return await bridge.dispatchAction('status', {});
  if (name === 'translator_toggle') return sanitizePublicTranslatorSettings(await bridge.dispatchAction('toggle', { enabled: Boolean(args.enabled) }));
  if (name === 'translator_configure') return sanitizePublicTranslatorSettings(await bridge.dispatchAction('configure', args));
  if (name === 'translator_translate') {
    return await bridge.dispatchAction('translateText', {
      text: String(args.text || ''),
      targetLanguage: String(args.targetLanguage || 'en')
    });
  }
  if (name === 'translator_stats') return await bridge.dispatchAction('stats', {});
  throw new Error(`Unknown tool: ${name}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('close', () => {
  try { bridge.close?.(); } catch {}
});
rl.on('line', async line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (msg.id === undefined || msg.id === null) return;

  const reply = result => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
  const fail = (code, message) =>
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code, message } }) + '\n');

  try {
    if (msg.method === 'initialize') {
      reply({
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'tra-translator', version: '1.3.0' }
      });
      return;
    }
    if (msg.method === 'tools/list') {
      reply({ tools: TOOLS });
      return;
    }
    if (msg.method === 'tools/call') {
      const data = await handleCall(msg.params?.name, msg.params?.arguments || {});
      reply({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
      return;
    }
    reply({});
  } catch (err) {
    fail(-32000, err.message);
  }
});
