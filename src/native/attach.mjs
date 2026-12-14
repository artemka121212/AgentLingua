import { REQUIRED_METHODS, assertCompatible, bundleInspectExpression, inspectExpression } from './compatibility.mjs';
import { buildBootstrap, loadNativeScriptPair } from './bootstrap.mjs';
import { connectCdp, discoverBrowser, discoverPages, isLoopbackAppPage } from './cdp.mjs';
import { CdpPushBatcher, CdpResponseBatcher } from './push-channel.mjs';

const ATTACH_READY_DEADLINE_MS = 20_000;
const POLL_INTERVAL_MS = 100;
const MAX_BINDING_PAYLOAD = 1_048_576;
const PAYLOAD_ID_PREFIX_LEN = 64;
const HEARTBEAT_INTERVAL_MS = 5_000;

function isCompleteCompatibilityReport(parsed) {
  if (!parsed || typeof parsed !== 'object') return false;
  const methods = Array.isArray(parsed.methods) ? parsed.methods : [];
  const itemFields = Array.isArray(parsed.itemFields) ? parsed.itemFields : [];
  return (
    parsed.decoratorHook === true &&
    REQUIRED_METHODS.every(name => methods.includes(name)) &&
    itemFields.includes('text') &&
    itemFields.includes('item') &&
    parsed.stepCodec === true
  );
}

async function tryBundleFallback(cdp, current) {
  if (isCompleteCompatibilityReport(current)) return current;
  const fbRaw = await cdp
    .call('Runtime.evaluate', { expression: bundleInspectExpression, awaitPromise: true, returnByValue: true })
    .catch(() => null);
  const val = fbRaw?.result?.value;
  return typeof val === 'string' ? JSON.parse(val) : current;
}

export async function inspectCdpPageCompatibility(cdp, page) {
  const evalRes = await cdp.call('Runtime.evaluate', { expression: inspectExpression, returnByValue: true });
  if (!evalRes || evalRes.exceptionDetails || typeof evalRes?.result?.value !== 'string') {
    throw new Error('Cannot inspect the native Antigravity interface.');
  }
  const parsed = await tryBundleFallback(cdp, JSON.parse(evalRes.result.value));
  return { id: page.id ?? '', title: page.title ?? '', url: page.url ?? '', ...assertCompatible(parsed) };
}

function isMatchingContext(params, frameId, origin) {
  const ctx = params?.context;
  if (!ctx || typeof ctx.id !== 'number') return undefined;
  if (!ctx.auxData?.isDefault || ctx.auxData.frameId !== frameId || ctx.origin !== origin) return undefined;
  return ctx.id;
}

async function rejectOversizedBinding(cdp, payload, executionContextId) {
  const idMatch = /"id"\s*:\s*(\d+)/.exec(payload.slice(0, PAYLOAD_ID_PREFIX_LEN));
  if (!idMatch?.[1]) return;
  await cdp
    .call('Runtime.evaluate', {
      expression: `globalThis.__AGT_RESOLVE__?.(${String(Number(idMatch[1]))},null,"Translation payload exceeds 1 MB limit.")`,
      contextId: executionContextId
    })
    .catch(() => undefined);
}

function createHeartbeatEmitter(cdp, reqId, execCtxId, isCurrentCtx) {
  let active = true;
  let lastBeat = 0;
  return {
    onActivity() {
      if (!active || reqId === undefined || !isCurrentCtx(execCtxId)) return;
      const now = Date.now();
      if (now - lastBeat < HEARTBEAT_INTERVAL_MS) return;
      lastBeat = now;
      void cdp
        .call('Runtime.evaluate', {
          expression: `globalThis.__AGT_TOUCH__?.(${JSON.stringify(reqId)})`,
          contextId: execCtxId
        })
        .catch(() => undefined);
    },
    stop() {
      active = false;
    }
  };
}

async function resolveBindingCall(cdp, req, execCtxId, deps) {
  let value;
  let errorMsg;
  const beat = createHeartbeatEmitter(cdp, req.id, execCtxId, deps.isCurrentCtx);
  try {
    if (req.data?.action === 'adapterReady') {
      deps.session.ready = true;
      deps.onUpdate();
      value = true;
    } else {
      value = await deps.handle(req.data, { onActivity: beat.onActivity });
    }
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : 'Bridge handler error';
  } finally {
    beat.stop();
  }
  deps.responseBatcher.enqueue(execCtxId, [req.id, value ?? null, errorMsg ?? null]);
}

function wirePageSessionListeners(cdp, frameId, page, deps) {
  const origin = new URL(page.url ?? '').origin;
  let contextId;
  const isCurrentCtx = id => id === contextId;
  const responseBatcher = new CdpResponseBatcher(cdp, isCurrentCtx);
  const pushBatcher = new CdpPushBatcher(cdp, () => contextId);
  deps.session.push = event => {
    pushBatcher.push(event);
  };
  deps.session.clearQueues = () => {
    responseBatcher.clear();
    pushBatcher.clear();
  };
  const clearContext = () => {
    contextId = undefined;
    deps.session.clearQueues?.();
    if (deps.session.ready) {
      deps.session.ready = false;
      deps.onUpdate();
    }
  };
  cdp.on('Runtime.executionContextCreated', params => {
    const matched = isMatchingContext(params, frameId, origin);
    if (matched !== undefined) contextId = matched;
  });
  cdp.on('Runtime.executionContextDestroyed', event => {
    if (event?.executionContextId === contextId) clearContext();
  });
  cdp.on('Runtime.executionContextsCleared', clearContext);
  cdp.on('Runtime.bindingCalled', event => {
    if (event?.name !== '__AGT_BINDING__') return;
    const evCtxId = event.executionContextId;
    const payload = event.payload;
    if (contextId === undefined || evCtxId !== contextId || typeof payload !== 'string') return;
    if (payload.length > MAX_BINDING_PAYLOAD) {
      void rejectOversizedBinding(cdp, payload, evCtxId);
      return;
    }
    let req;
    try {
      req = JSON.parse(payload);
    } catch {
      return;
    }
    if (!req || typeof req !== 'object') return;
    if (typeof req.id !== 'number' && typeof req.id !== 'string') return;
    if (!req.data || typeof req.data !== 'object') return;
    void resolveBindingCall(cdp, req, evCtxId, { ...deps, isCurrentCtx, responseBatcher });
  });
}

export class NativeAttachment {
  constructor(handle, onStateChange = () => undefined, options = {}) {
    this.handle = handle;
    this.onStateChange = onStateChange;
    this.discover = options.discover ?? discoverPages;
    this.connect = options.connect ?? connectCdp;
    this.browserDiscover =
      options.browserDiscover === undefined && options.discover === undefined ? discoverBrowser : options.browserDiscover;
    this.getTimeoutMs = options.getTimeoutMs;
    this.sessions = new Map();
    this.syncing = null;
    this.browserSession = null;
    this.browserUrl = null;
    this.scriptsPromise = null;
    this.state = { attached: false, pages: 0, appVersion: null, windows: [], error: null };
  }

  async inspectPage(page) {
    if (!page.webSocketDebuggerUrl) throw new Error('Missing debugging socket URL.');
    const cdp = await this.connect(page.webSocketDebuggerUrl);
    try {
      return await inspectCdpPageCompatibility(cdp, page);
    } finally {
      cdp.close();
    }
  }

  async inspect(pages) {
    const targets = pages ?? (await this.discover());
    if (targets.length === 0) throw new Error('Open Antigravity before attaching translation.');
    const reports = [];
    for (const page of targets) reports.push(await this.inspectPage(page));
    const detectedVersion = reports.find(r => r.version && r.version !== 'unknown')?.version ?? this.state.appVersion;
    if (detectedVersion && detectedVersion !== this.state.appVersion) {
      this.state = { ...this.state, appVersion: detectedVersion };
    }
    return reports;
  }

  loadScripts() {
    this.scriptsPromise ??= loadNativeScriptPair();
    return this.scriptsPromise;
  }

  async installAdapterOnPage(cdp, page, session, scripts) {
    const [footers, adapter] = scripts;
    await cdp.call('Page.enable');
    const ft = await cdp.call('Page.getFrameTree');
    const frameId = ft?.frameTree?.frame?.id;
    if (typeof frameId !== 'string' || !frameId) throw new Error('Unable to read main frame ID.');
    wirePageSessionListeners(cdp, frameId, page, {
      session,
      onUpdate: () => {
        this.update();
      },
      handle: this.handle
    });
    await cdp.call('Runtime.enable');
    await cdp.call('Runtime.addBinding', { name: '__AGT_BINDING__' });
    const origin = new URL(page.url ?? '').origin;
    const source = `if (self === top && location.origin === ${JSON.stringify(origin)}) {\n${buildBootstrap(this.getTimeoutMs?.())}\n${footers}\n${adapter}\n}`;
    const script = await cdp.call('Page.addScriptToEvaluateOnNewDocument', { source });
    session.scriptId = typeof script?.identifier === 'string' ? script.identifier : undefined;
    await cdp.call('Page.reload', { ignoreCache: true });
  }

  async attachSinglePage(page, report, footers, adapter) {
    const pageId = page.id ?? '';
    const existing = this.sessions.get(pageId);
    if (existing) return existing;
    if (!page.webSocketDebuggerUrl || !page.url) throw new Error('Invalid Antigravity target metadata.');
    const cdp = await this.connect(page.webSocketDebuggerUrl);
    const session = {
      cdp,
      scriptId: undefined,
      ready: false,
      page: { id: pageId, title: page.title ?? '', url: page.url },
      version: report?.version ?? null
    };
    this.sessions.set(pageId, session);
    cdp.on('close', () => {
      if (this.sessions.get(pageId) === session) {
        this.sessions.delete(pageId);
        this.update();
      }
    });
    try {
      await this.installAdapterOnPage(cdp, page, session, [footers, adapter]);
      return session;
    } catch (err) {
      this.sessions.delete(pageId);
      cdp.close();
      throw err;
    }
  }

  async ensureBrowserTargetWatch() {
    if (!this.browserDiscover) return;
    try {
      const wsUrl = await this.browserDiscover();
      if (!wsUrl || (this.browserSession && this.browserUrl === wsUrl)) return;
      this.closeBrowserWatch();
      const browserCdp = await this.connect(wsUrl);
      this.browserSession = browserCdp;
      this.browserUrl = wsUrl;
      browserCdp.on('close', () => {
        if (this.browserSession === browserCdp) {
          this.browserSession = null;
          this.browserUrl = null;
        }
      });
      const onTargetEvent = info => {
        const target = info?.targetInfo ?? info;
        if (isLoopbackAppPage(target) && target.targetId && !this.sessions.has(target.targetId)) {
          void this.syncPages().catch(() => undefined);
        }
      };
      browserCdp.on('Target.targetCreated', onTargetEvent);
      browserCdp.on('Target.targetInfoChanged', onTargetEvent);
      await browserCdp.call('Target.setDiscoverTargets', { discover: true }).catch(() => undefined);
    } catch {
      /* best-effort watch */
    }
  }

  closeBrowserWatch() {
    if (!this.browserSession) return;
    const current = this.browserSession;
    this.browserSession = null;
    this.browserUrl = null;
    current.close();
  }

  async waitForSessionsReady(newlyOpened) {
    const deadline = Date.now() + ATTACH_READY_DEADLINE_MS;
    while (Date.now() < deadline && newlyOpened.some(s => !s.ready)) {
      await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
    }
  }

  cleanupUnreadySessions(sessions, removeAll) {
    for (const s of sessions) {
      if (!removeAll && s.ready) continue;
      for (const [id, active] of this.sessions.entries()) {
        if (active === s) this.sessions.delete(id);
      }
      s.cdp.close();
    }
  }

  async attach() {
    const pages = await this.discover();
    const reports = await this.inspect(pages);
    const reportById = new Map(reports.map(r => [r.id, r]));
    const [footers, adapter] = await this.loadScripts();
    const newlyOpened = [];
    try {
      for (const page of pages) {
        if (!page.id || this.sessions.has(page.id)) continue;
        newlyOpened.push(await this.attachSinglePage(page, reportById.get(page.id), footers, adapter));
      }
      await this.waitForSessionsReady(newlyOpened);
      this.update();
      if (!this.state.attached || pages.some(page => !this.sessions.get(page.id ?? '')?.ready)) {
        throw new Error('Native client did not confirm interception after reload. Translation remains unavailable.');
      }
      if (this.discover === discoverPages) await this.ensureBrowserTargetWatch();
      return this.state;
    } catch (err) {
      this.cleanupUnreadySessions(newlyOpened, true);
      this.update();
      throw err;
    }
  }

  async syncPages() {
    if (this.syncing) return this.syncing;
    this.syncing = this.runSyncPages().finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  async runSyncPages() {
    const pages = await this.discover();
    const unattached = pages.filter(page => page.id && !this.sessions.has(page.id));
    if (unattached.length === 0) {
      if (this.sessions.size > 0 && this.discover === discoverPages) await this.ensureBrowserTargetWatch();
      return this.state;
    }
    const reports = await this.inspect(unattached);
    const reportById = new Map(reports.map(r => [r.id, r]));
    const [footers, adapter] = await this.loadScripts();
    const newlyOpened = [];
    for (const page of unattached) {
      newlyOpened.push(await this.attachSinglePage(page, reportById.get(page.id ?? ''), footers, adapter));
    }
    await this.waitForSessionsReady(newlyOpened);
    this.cleanupUnreadySessions(newlyOpened, false);
    this.update();
    if (this.discover === discoverPages) await this.ensureBrowserTargetWatch();
    return this.state;
  }

  update() {
    const sessions = [...this.sessions.values()];
    const version =
      sessions.find(s => s.version && s.version !== 'unknown')?.version ?? (sessions.length ? this.state.appVersion : null);
    const windows = sessions.map(s => ({
      id: s.page.id,
      title: s.page.title,
      url: s.page.url,
      version: s.version,
      ready: s.ready
    }));
    this.state = {
      attached: sessions.length > 0 && sessions.every(s => s.ready),
      pages: sessions.length,
      appVersion: version,
      windows,
      error: null
    };
    this.onStateChange(this.state);
  }

  broadcastPush(event) {
    for (const s of this.sessions.values()) {
      if (s.ready) s.push?.(event);
    }
  }

  async detach() {
    this.closeBrowserWatch();
    for (const { cdp, scriptId, clearQueues } of this.sessions.values()) {
      clearQueues?.();
      await cdp.call('Runtime.evaluate', { expression: 'globalThis.AGTranslate?.detach()' }).catch(() => undefined);
      if (scriptId) {
        await cdp.call('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId }).catch(() => undefined);
      }
      cdp.close();
    }
    this.sessions.clear();
    this.update();
    return this.state;
  }
}
