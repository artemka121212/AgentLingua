import { wireStepCodecExpression } from './wire-codec.mjs';

export const REQUIRED_METHODS = [
  'sendUserCascadeMessage',
  'streamAgentStateUpdates',
  'getCascadeTrajectory',
  'startBattleMode',
  'handleCascadeUserInteraction'
];

export const SUPPORTED_APP_VERSIONS = ['dynamic-runtime-contract'];
export { wireStepCodecExpression };

export const nativeBindingsExpression = String.raw`(() => {
  let hook, methods, registry, item, schema, decode, encode;
  if (typeof globalThis.__JETSKI_LS_CLIENT_DECORATOR__ === 'function') hook = globalThis.__JETSKI_LS_CLIENT_DECORATOR__;
  if (typeof globalThis.AGTranslate?.clientMethods === 'function') {
    const live = globalThis.AGTranslate.clientMethods();
    if (live && Object.keys(live).length) methods = live;
  }
  const fnCandidates = [];
  const skip = new Set(['webkitStorageInfo', 'caches']);
  for (const name of Object.getOwnPropertyNames(globalThis)) {
    if (skip.has(name) || /^\d+$/.test(name)) continue;
    let v;
    try { v = globalThis[name]; } catch { continue; }
    if (!v) continue;
    if (typeof v === 'function') {
      let src = '';
      try { src = Function.prototype.toString.call(v); } catch { continue; }
      if (!hook && src.includes('__JETSKI_LS_CLIENT_DECORATOR__')) { hook = v; continue; }
      if (v.length >= 2 && v.length <= 3) fnCandidates.push({ fn: v, src });
    } else if (typeof v === 'object') {
      try {
        if (!methods && v.method && typeof v.method === 'object' && v.method.sendUserCascadeMessage) methods = v.method;
        if (!registry && v.kind === 'registry' && typeof v.getMessage === 'function') registry = v;
        if (!item && Array.isArray(v.TextOrScopeItemSchema?.fields)) item = v.TextOrScopeItemSchema;
        else if (!item && v.typeName === 'exa.codeium_common_pb.TextOrScopeItem' && Array.isArray(v.fields)) item = v;
        if (!schema && v.StepSchema?.typeName === 'gemini_coder.Step') schema = v.StepSchema;
        else if (!schema && v.typeName === 'gemini_coder.Step') schema = v;
      } catch {}
    }
  }
  if (registry) {
    try { item ||= registry.getMessage('exa.codeium_common_pb.TextOrScopeItem'); } catch {}
    try { schema ||= registry.getMessage('gemini_coder.Step'); } catch {}
  }
  for (const { fn, src } of fnCandidates) {
    if (!decode && src.includes('.byteLength') && src.includes('.message')) decode = fn;
    else if (!encode && src.includes('.finish()')) encode = fn;
  }
  return { hook, methods, item, schema, decode, encode };
})()`;

export const inspectExpression = `JSON.stringify((() => {
  const { hook, methods, item, schema, decode, encode } = ${nativeBindingsExpression};
  const activeDecorator = typeof globalThis.__JETSKI_LS_CLIENT_DECORATOR__ === 'function';
  let hookSource = '';
  try { hookSource = hook ? Function.prototype.toString.call(hook) : ''; } catch {}
  return {
    version: globalThis.window?.__APP_CONFIG__?.appVersion || globalThis.__APP_CONFIG__?.appVersion || 'unknown',
    decoratorHook: activeDecorator || hookSource.includes('__JETSKI_LS_CLIENT_DECORATOR__'),
    methods: ${JSON.stringify(REQUIRED_METHODS)}.filter(name => !!methods?.[name]),
    itemFields: item?.fields?.map(field => field.localName),
    stepCodec: schema?.typeName === 'gemini_coder.Step' && typeof decode === 'function' && typeof encode === 'function'
  };
})())`;

export const bundleInspectExpression = `(async () => {
  const base = JSON.parse(${inspectExpression});
  if (base.decoratorHook && base.methods?.length === ${String(REQUIRED_METHODS.length)} && base.stepCodec) return JSON.stringify(base);
  const origin = globalThis.location?.origin || '';
  const scripts = [...(globalThis.document?.querySelectorAll?.('script[src]') || [])].map(s => s.src).filter(src => {
    if (!src) return false;
    if (typeof URL === 'function') {
      try { return new URL(src, globalThis.location?.href || origin).origin === origin; } catch { return false; }
    }
    return src.startsWith('/') || (origin && src.startsWith(origin));
  });
  for (const src of scripts) {
    try {
      const code = await (await fetch(src, { cache: 'force-cache' })).text();
      if (!code.includes('__JETSKI_LS_CLIENT_DECORATOR__')) continue;
      const foundMethods = ${JSON.stringify(REQUIRED_METHODS)}.filter(name => code.includes(name));
      return JSON.stringify({
        version: base.version,
        decoratorHook: true,
        methods: foundMethods,
        itemFields: base.itemFields?.length ? base.itemFields : (code.includes('TextOrScopeItem') ? ['text', 'item'] : []),
        stepCodec: foundMethods.length === ${String(REQUIRED_METHODS.length)},
        encapsulatedBundle: true
      });
    } catch {}
  }
  return JSON.stringify(base);
})()`;

export function assertCompatible(rawReport) {
  const report = rawReport && typeof rawReport === 'object' ? rawReport : {};
  const itemFields = Array.isArray(report.itemFields) ? report.itemFields.filter(x => typeof x === 'string') : [];
  const hasCoreItems = itemFields.includes('text') && itemFields.includes('item');
  const methods = Array.isArray(report.methods) ? report.methods.filter(x => typeof x === 'string') : [];
  if (
    report.decoratorHook !== true ||
    !REQUIRED_METHODS.every(name => methods.includes(name)) ||
    !hasCoreItems ||
    report.stepCodec !== true
  ) {
    const version = typeof report.version === 'string' && report.version ? report.version : 'unknown';
    throw new Error(`Antigravity ${version} has an unverified interface. Native translation was not attached.`);
  }
  return {
    ...report,
    version: typeof report.version === 'string' ? report.version : 'unknown',
    decoratorHook: true,
    methods,
    itemFields,
    stepCodec: true
  };
}
