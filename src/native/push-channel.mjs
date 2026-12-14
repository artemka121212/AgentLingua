const PUSH_COALESCE_MS = 10;
const MAX_PUSH_BATCH = 50;

export class CdpResponseBatcher {
  constructor(cdp, isCurrentCtx) {
    this.cdp = cdp;
    this.isCurrentCtx = isCurrentCtx;
    this.queued = [];
    this.scheduled = false;
  }

  enqueue(ctxId, tuple) {
    if (!this.isCurrentCtx(ctxId)) return;
    this.queued.push({ ctxId, tuple });
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.flush();
    });
  }

  clear() {
    this.queued.length = 0;
    this.scheduled = false;
  }

  sendGroup(ctxId, items) {
    if (items.length === 1 && items[0]) {
      const [id, value, error] = items[0];
      void this.cdp
        .call('Runtime.evaluate', {
          expression: `globalThis.__AGT_RESOLVE__?.(${JSON.stringify(id)},${JSON.stringify(value)},${JSON.stringify(error)})`,
          contextId: ctxId
        })
        .catch(() => undefined);
      return;
    }
    void this.cdp
      .call('Runtime.evaluate', {
        expression: `globalThis.__AGT_RESOLVE_BATCH__?.(${JSON.stringify(items)})`,
        contextId: ctxId
      })
      .catch(() => undefined);
  }

  flush() {
    this.scheduled = false;
    if (this.queued.length === 0) return;
    const byCtx = new Map();
    for (const item of this.queued.splice(0, this.queued.length)) {
      if (!this.isCurrentCtx(item.ctxId)) continue;
      let list = byCtx.get(item.ctxId);
      if (!list) {
        list = [];
        byCtx.set(item.ctxId, list);
      }
      list.push(item.tuple);
    }
    for (const [ctxId, items] of byCtx) this.sendGroup(ctxId, items);
  }
}

export class CdpPushBatcher {
  constructor(cdp, getContextId) {
    this.cdp = cdp;
    this.getContextId = getContextId;
    this.events = [];
    this.timer = null;
  }

  push(event) {
    if (this.getContextId() === undefined) return;
    this.events.push(event);
    if (event?.type === 'settings' || this.events.length >= MAX_PUSH_BATCH) {
      this.flush();
      return;
    }
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, PUSH_COALESCE_MS);
    this.timer.unref();
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const ctxId = this.getContextId();
    if (ctxId === undefined || this.events.length === 0) {
      this.events.length = 0;
      return;
    }
    const batch = this.events.splice(0, this.events.length);
    void this.cdp
      .call('Runtime.evaluate', {
        expression: `globalThis.__AGT_PUSH__?.(${JSON.stringify(batch)})`,
        contextId: ctxId
      })
      .catch(() => undefined);
  }

  clear() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.events.length = 0;
  }
}
