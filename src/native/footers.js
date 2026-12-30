// Match a display receipt, pending banner, or retry control to the native message by conversation and step timestamp.
// Keep receipt labels and overlays purely in the DOM so authoritative text and copy/quote payloads stay untouched.
(() => {
  'use strict';
  const explicitStepSelector = '[data-testid="user-input-step"], [data-testid="planner-response-text"], [data-testid="progress-update-response-text"]';
  const selector = `${explicitStepSelector}, [data-markdown-root]`;
  const attribute = 'data-agt-translation';
  const pendingAttr = 'data-agt-pending-bar';
  const retryBarAttr = 'data-agt-retry-bar';
  const overrideViewAttr = 'data-agt-translated-view';
  const overrideBarAttr = 'data-agt-override-bar';
  const hiddenOrigAttr = 'data-agt-hidden-original';
  const failureBannerSuffix = '\n\n> TRA Translator: reply translation failed; original shown. Check the control panel.';
  const labels = new Map();
  const pendingMap = new Map();
  const failures = new Map();
  const overrides = new Map();
  const nativeApplied = new Map();
  const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });
  const metaCache = new WeakMap();
  const LINK_SCHEMES_RE = /^(?:https?:|file:|conversation:|customization:|sidecar:|plugin:)/i;
  const LOCAL_PATH_RE = /^(?:[A-Za-z]:[\\/]|\/(?!\/))/;
  let observer, style, frame, scheduled = false, visibilityHandler;

  function key(id, kind, stamp) {
    return id && kind && stamp?.seconds !== undefined ? JSON.stringify([id, kind, String(stamp.seconds), stamp.nanos || 0]) : null;
  }

  function trimFailureBanner(text) {
    return typeof text === 'string' && text.endsWith(failureBannerSuffix)
      ? text.slice(0, text.length - failureBannerSuffix.length)
      : (typeof text === 'string' ? text : '');
  }

  function textFallbackKey(id, kind, text) {
    const clean = trimFailureBanner(text).trim().slice(0, 120);
    return id && kind && clean ? JSON.stringify([id, kind, 'txt', clean]) : null;
  }

  function stepIdentityPair(step, id, originalText) {
    const stepCase = step?.step?.case || step?.case;
    const identity = key(id, stepCase, step?.metadata?.createdAt);
    const altIdentity = textFallbackKey(id, stepCase, originalText);
    const primaryKey = identity || altIdentity;
    return {
      primaryKey,
      altIdentity: identity && altIdentity && identity !== altIdentity ? altIdentity : null
    };
  }

  function textPrefixOf(text) {
    return trimFailureBanner(text).trim().slice(0, 120);
  }

  function renderedMeta(element) {
    const testid = element.dataset?.testid;
    const isMarkdownRoot = !testid && ('markdownRoot' in (element.dataset || {}) || element.getAttribute?.('data-markdown-root') !== null);
    if (isMarkdownRoot && element.parentElement?.closest?.(explicitStepSelector)) return null;
    const currentPrefix = textPrefixOf(element.textContent || '');
    const cached = metaCache.get(element);
    if (cached && cached.identity && cached.prefix === currentPrefix) return cached.meta;
    const expectedKind = testid === 'user-input-step'
      ? 'userInput'
      : (testid === 'planner-response-text' || testid === 'progress-update-response-text')
        ? 'plannerResponse'
        : null;
    const fiberProperty = Object.keys(element).find(name => name.startsWith('__reactFiber$'));
    let id, stamp, fallbackStamp, matchedKind = expectedKind;
    for (let node = element[fiberProperty]; node && !(id && stamp && matchedKind); node = node.return) {
      const props = node.memoizedProps;
      id ||= props?.cascadeId || props?.conversationId;
      const step = props?.step;
      const stepCase = step?.step?.case || step?.case;
      const candidate = props?.metadata?.createdAt || step?.metadata?.createdAt;
      if (expectedKind) {
        if (stepCase === expectedKind || (expectedKind === 'userInput' && (Array.isArray(props?.items) || Array.isArray(step?.items)))) {
          stamp ||= candidate;
        } else if (expectedKind === 'userInput' && candidate) {
          fallbackStamp ||= candidate;
        }
      } else if (stepCase === 'plannerResponse' || stepCase === 'notifyUser') {
        matchedKind ||= stepCase;
        stamp ||= candidate;
      }
    }
    const meta = {
      identity: key(id, matchedKind, stamp || fallbackStamp),
      textIdentity: textFallbackKey(id, matchedKind, element.textContent || '')
    };
    if (meta.identity) metaCache.set(element, { identity: meta.identity, prefix: currentPrefix, meta });
    return meta;
  }

  function ensureStyleAndObserver() {
    if (observer || typeof document === 'undefined' || !document.head || !document.documentElement) return;
    if (typeof document.createElement === 'function') {
      style = document.createElement('style');
      style.textContent =
        `[${attribute}]::after{content:attr(${attribute});display:block;width:100%;font:inherit;font-size:.75rem;opacity:.65;margin-top:.35rem;user-select:none;pointer-events:none}` +
        `[${hiddenOrigAttr}="1"]{display:none!important}` +
        `[${pendingAttr}="1"]{display:inline-flex;align-items:center;gap:6px;margin-top:6px;padding:3px 9px;border:1px solid rgba(128,128,128,.22);border-radius:6px;font:inherit;font-size:.74rem;opacity:.75;user-select:none}` +
        `[${retryBarAttr}="1"],[${overrideBarAttr}="1"]{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;padding:6px 10px;border:1px solid rgba(128,128,128,.28);border-radius:6px;font:inherit;font-size:.78rem;user-select:none}` +
        `[${retryBarAttr}="1"] button,[${overrideBarAttr}="1"] button{font:inherit;font-size:.75rem;padding:3px 9px;border-radius:5px;border:1px solid rgba(128,128,128,.4);background:rgba(128,128,128,.14);color:inherit;cursor:pointer}` +
        `[${retryBarAttr}="1"] button:disabled{opacity:.55;cursor:progress}` +
        `[${overrideViewAttr}="1"]{white-space:normal;word-break:break-word;line-height:1.55}` +
        `[${overrideViewAttr}="1"] h1{font-size:1.35em;font-weight:700;margin:.75em 0 .35em}` +
        `[${overrideViewAttr}="1"] h2{font-size:1.2em;font-weight:700;margin:.7em 0 .3em}` +
        `[${overrideViewAttr}="1"] h3{font-size:1.08em;font-weight:600;margin:.6em 0 .25em}` +
        `[${overrideViewAttr}="1"] h4{font-size:1em;font-weight:600;margin:.5em 0 .2em}` +
        `[${overrideViewAttr}="1"] hr{border:0;border-top:1px solid rgba(128,128,128,.3);margin:.8em 0}` +
        `[${overrideViewAttr}="1"] p{margin:.45em 0}[${overrideViewAttr}="1"] pre{padding:8px 10px;border-radius:6px;background:rgba(128,128,128,.12);overflow-x:auto}` +
        `[${overrideViewAttr}="1"] code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:.9em;padding:1px 4px;border-radius:4px;background:rgba(128,128,128,.16)}` +
        `[${overrideViewAttr}="1"] pre code{padding:0;background:none}` +
        `[${overrideViewAttr}="1"] blockquote{margin:.5em 0;padding-left:10px;border-left:2px solid rgba(128,128,128,.45);opacity:.9}` +
        `[${overrideViewAttr}="1"] ul{list-style-type:disc;margin:.4em 0;padding-left:1.5em}` +
        `[${overrideViewAttr}="1"] ol{list-style-type:decimal;margin:.4em 0;padding-left:1.5em}` +
        `[${overrideViewAttr}="1"] li{margin:.2em 0}` +
        `[${overrideViewAttr}="1"] table{border-collapse:collapse;margin:.6em 0;width:100%;font-size:.92em}` +
        `[${overrideViewAttr}="1"] th,[${overrideViewAttr}="1"] td{border:1px solid rgba(128,128,128,.3);padding:4px 8px;text-align:left}` +
        `[${overrideViewAttr}="1"] th{font-weight:600;background:rgba(128,128,128,.1)}` +
        `[${overrideViewAttr}="1"] a{color:var(--color-link,#6a9fcb);text-decoration:underline;text-underline-offset:2px;cursor:pointer}` +
        `[${overrideViewAttr}="1"] a:hover{opacity:.88}` +
        `[${overrideViewAttr}="1"] a[data-agt-link-kind="file"]{text-decoration:none;font-weight:500;padding:1px 5px;border-radius:5px;background:rgba(106,159,203,.12)}` +
        `[${overrideViewAttr}="1"] a[data-agt-link-kind="file"]:hover{background:rgba(106,159,203,.24);text-decoration:underline}`;
      document.head.append(style);
    }
    if (typeof MutationObserver === 'function') {
      observer = new MutationObserver(schedule);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
    if (typeof document.addEventListener === 'function' && !visibilityHandler) {
      visibilityHandler = () => { if (!document.hidden) schedule(); };
      document.addEventListener('visibilitychange', visibilityHandler);
    }
  }

  function toLinkHref(rawDest) {
    let dest = String(rawDest || '').trim();
    if (dest.startsWith('<') && dest.endsWith('>')) dest = dest.slice(1, -1).trim();
    if (!dest) return null;
    if (LINK_SCHEMES_RE.test(dest)) return dest;
    if (LOCAL_PATH_RE.test(dest)) {
      const normalized = dest.replace(/\\/g, '/');
      return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
    }
    return null;
  }

  function normalizeUriForMatch(rawUri) {
    const raw = String(rawUri || '').trim();
    if (!raw) return '';
    let decoded = raw;
    try { decoded = decodeURI(raw); } catch {}
    decoded = decoded.replace(/^file:\/\/\/([A-Za-z])%3A\//i, (_m, d) => `file:///${d.toLowerCase()}:/`);
    decoded = decoded.replace(/^file:\/\/\/([A-Za-z]):\//i, (_m, d) => `file:///${d.toLowerCase()}:/`);
    decoded = decoded.replace(/\\/g, '/');
    return decoded.replace(/\/+$/, '');
  }

  function getMarkdownFiberProps(el) {
    if (!el) return null;
    const fiberKey = Object.keys(el).find(name => name.startsWith('__reactFiber$'));
    if (!fiberKey) return null;
    for (let node = el[fiberKey], depth = 0; node && depth < 24; node = node.return, depth++) {
      const props = node.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      if (
        typeof props.openUri === 'function' ||
        typeof props.onConversationLinkClick === 'function' ||
        typeof props.onCustomizationLinkClick === 'function' ||
        typeof props.onSidecarLinkClick === 'function'
      ) {
        return props;
      }
    }
    return null;
  }

  function findNativeLinkElement(origEl, href) {
    if (!origEl || typeof origEl.querySelectorAll !== 'function') return null;
    const targetNorm = normalizeUriForMatch(href);
    if (!targetNorm) return null;
    const targetNoHash = targetNorm.split('#')[0];
    let fallbackNoHash = null;
    for (const node of origEl.querySelectorAll('[data-uri], a[href]')) {
      const raw = node.getAttribute?.('data-uri') || node.getAttribute?.('href') || '';
      if (!raw) continue;
      const norm = normalizeUriForMatch(raw);
      if (norm === targetNorm) return node;
      if (!fallbackNoHash && norm.split('#')[0] === targetNoHash) fallbackNoHash = node;
    }
    return fallbackNoHash;
  }

  function invokeNativeElement(node, ev, isAux) {
    if (!node || node.disabled) return false;
    const propsKey = Object.keys(node).find(name => name.startsWith('__reactProps$'));
    const props = propsKey ? node[propsKey] : null;
    if (typeof MouseEvent === 'function' && typeof node.dispatchEvent === 'function') {
      const hasHandler = isAux
        ? typeof props?.onAuxClick === 'function'
        : typeof props?.onClick === 'function';
      if (hasHandler) {
        node.dispatchEvent(new MouseEvent(isAux ? 'auxclick' : 'click', {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: isAux ? 1 : (ev?.button || 0),
          ctrlKey: Boolean(ev?.ctrlKey),
          metaKey: Boolean(ev?.metaKey),
          shiftKey: Boolean(ev?.shiftKey),
          altKey: Boolean(ev?.altKey)
        }));
        return true;
      }
    }
    if (isAux) {
      if (typeof props?.onAuxClick === 'function') {
        props.onAuxClick(ev);
        return true;
      }
      return false;
    }
    if (typeof props?.onClick === 'function') {
      props.onClick(ev);
      return true;
    }
    return false;
  }

  function activateNativeLink(origEl, href, ev, isAux = false) {
    const nativeNode = findNativeLinkElement(origEl, href);
    if (nativeNode && invokeNativeElement(nativeNode, ev, isAux)) {
      return true;
    }
    const mdProps = getMarkdownFiberProps(origEl);
    if (mdProps) {
      const canonicalHref = nativeNode?.getAttribute?.('data-uri') || href;
      const lower = canonicalHref.toLowerCase();
      if (lower.startsWith('sidecar://') && typeof mdProps.onSidecarLinkClick === 'function') {
        const target = canonicalHref.slice('sidecar://'.length).replace(/^\/+/, '');
        mdProps.onSidecarLinkClick(target, { autoStart: true });
        return true;
      }
      if (lower.startsWith('conversation://') && typeof mdProps.onConversationLinkClick === 'function') {
        const convId = canonicalHref.slice('conversation://'.length).replace(/^\/+|\/+$/g, '');
        if (convId) {
          mdProps.onConversationLinkClick(convId);
          return true;
        }
      }
      if (lower.startsWith('customization://') && typeof mdProps.onCustomizationLinkClick === 'function') {
        const custId = canonicalHref.slice('customization://'.length).replace(/^\/+|\/+$/g, '');
        if (custId) {
          mdProps.onCustomizationLinkClick(custId);
          return true;
        }
      }
      if (typeof mdProps.openUri === 'function') {
        mdProps.openUri(canonicalHref, ev);
        return true;
      }
    }
    return false;
  }

  function fallbackLinkLabel(href) {
    const clean = String(href || '').split('#')[0].split('?')[0].replace(/\/+$/, '');
    const seg = clean.split('/').pop();
    if (!seg) return href;
    try { return decodeURIComponent(seg); } catch { return seg; }
  }

  function createInteractiveLink(href, labelText, isImage, origEl, depth, rawLabel = false) {
    const link = document.createElement('a');
    const isFileOrApp = !/^https?:/i.test(href);
    link.setAttribute?.('href', href);
    link.setAttribute?.('data-uri', href);
    if (isFileOrApp) {
      link.setAttribute?.('data-agt-link-kind', 'file');
    } else {
      link.setAttribute?.('target', '_blank');
      link.setAttribute?.('rel', 'noopener noreferrer');
    }
    const nativeMatch = findNativeLinkElement(origEl, href);
    const nativeTitle = nativeMatch?.getAttribute?.('title');
    if (nativeTitle) link.setAttribute?.('title', nativeTitle);
    else if (isFileOrApp) link.setAttribute?.('title', href.replace(/^file:\/\/\//i, ''));

    const onActivate = (ev, isAux) => {
      if (ev?.defaultPrevented) return;
      if (isAux && ev?.button !== 1) return;
      const handled = activateNativeLink(origEl, href, ev, isAux);
      if (handled || isFileOrApp) {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
      }
    };
    link.addEventListener?.('click', ev => onActivate(ev, false));
    link.addEventListener?.('auxclick', ev => onActivate(ev, true));

    const effectiveLabel = labelText && labelText.trim() ? labelText : fallbackLinkLabel(href);
    if (rawLabel) {
      link.append?.(document.createTextNode(effectiveLabel));
    } else {
      appendInlineNodes(link, effectiveLabel, depth + 1, origEl);
    }
    return link;
  }

  function appendInlineNodes(parent, line, depth = 0, origEl = null) {
    if (depth > 4) {
      parent.append?.(document.createTextNode(line));
      return;
    }
    const tokenRe = /`([^`]+)`|(!?)\[([^\]]*)\]\((<[^>\r\n]+>|(?:[^()\s]+|\([^()\s]*\))+)(?:\s+"[^"]*")?\)|<((?:https?:|file:|conversation:|customization:|sidecar:|plugin:)[^>\r\n]+)>|\*\*\*([^\s*](?:[^*]*[^\s*])?)\*\*\*|\*\*((?:`[^`]+`|[^*]+|\*(?!\*)|\*(?=\*\*(?!\*)))+?)\*\*(?!\*)|~~([^~]+)~~|\*([^\s*](?:[^*]*[^\s*])?)\*|(?<![\p{L}\p{N}_])_([^\s_](?:[^_]*[^\s_])?)_(?![\p{L}\p{N}_])/gu;
    let last = 0, m;
    while ((m = tokenRe.exec(line)) !== null) {
      if (m.index > last) parent.append?.(document.createTextNode(line.slice(last, m.index)));
      if (m[1] !== undefined) {
        const code = document.createElement('code');
        code.textContent = m[1];
        parent.append?.(code);
      } else if (m[3] !== undefined && m[4] !== undefined) {
        const href = toLinkHref(m[4]);
        if (href) {
          parent.append?.(createInteractiveLink(href, m[3], m[2] === '!', origEl, depth));
        } else {
          parent.append?.(document.createTextNode(m[0]));
        }
      } else if (m[5] !== undefined) {
        const href = toLinkHref(m[5]);
        if (href) {
          parent.append?.(createInteractiveLink(href, m[5], false, origEl, depth, true));
        } else {
          parent.append?.(document.createTextNode(m[0]));
        }
      } else if (m[6] !== undefined) {
        const strong = document.createElement('strong');
        const em = document.createElement('em');
        appendInlineNodes(em, m[6], depth + 1, origEl);
        strong.append?.(em);
        parent.append?.(strong);
      } else if (m[7] !== undefined) {
        const strong = document.createElement('strong');
        appendInlineNodes(strong, m[7], depth + 1, origEl);
        parent.append?.(strong);
      } else if (m[8] !== undefined) {
        const strike = document.createElement('s');
        appendInlineNodes(strike, m[8], depth + 1, origEl);
        parent.append?.(strike);
      } else if (m[9] !== undefined || m[10] !== undefined) {
        const em = document.createElement('em');
        appendInlineNodes(em, m[9] !== undefined ? m[9] : m[10], depth + 1, origEl);
        parent.append?.(em);
      }
      last = tokenRe.lastIndex;
    }
    if (last < line.length) parent.append?.(document.createTextNode(line.slice(last)));
  }

  function isTableSeparatorLine(line) {
    return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line) ||
      /^\s*\|\s*:?-{3,}:?\s*\|\s*$/.test(line);
  }

  function splitTableRow(row) {
    let trimmed = row.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
    return trimmed.split(/(?<!\\)\|/).map(cell => cell.trim());
  }

  function renderSafeMarkdown(container, text, origEl = null) {
    const lines = String(text || '').split(/\r?\n/);
    let fenceChar = '', fenceBuf = [], listEl = null, listTag = '';
    const flushList = () => { listEl = null; listTag = ''; };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fenceMatch = /^\s*(```+|~~~+)/.exec(line);
      if (fenceMatch && (!fenceChar || fenceMatch[1][0] === fenceChar)) {
        flushList();
        if (!fenceChar) { fenceChar = fenceMatch[1][0]; fenceBuf = []; continue; }
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = fenceBuf.join('\n');
        pre.append?.(code);
        container.append?.(pre);
        fenceChar = '';
        continue;
      }
      if (fenceChar) { fenceBuf.push(line); continue; }
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
        flushList();
        container.append?.(document.createElement('hr'));
        continue;
      }
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        flushList();
        const h = document.createElement(`h${Math.min(4, heading[1].length)}`);
        appendInlineNodes(h, heading[2], 0, origEl);
        container.append?.(h);
        continue;
      }
      const listMatch = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/.exec(line);
      if (listMatch) {
        const nextTag = /^\s*\d+\./.test(line) ? 'ol' : 'ul';
        if (!listEl || listTag !== nextTag) {
          listTag = nextTag;
          listEl = document.createElement(nextTag);
          container.append?.(listEl);
        }
        const li = document.createElement('li');
        appendInlineNodes(li, listMatch[1], 0, origEl);
        listEl.append?.(li);
        continue;
      }
      flushList();
      if (line.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
        const table = document.createElement('table');
        const thead = document.createElement('thead');
        const headTr = document.createElement('tr');
        for (const hCell of splitTableRow(line)) {
          const th = document.createElement('th');
          appendInlineNodes(th, hCell, 0, origEl);
          headTr.append?.(th);
        }
        thead.append?.(headTr);
        table.append?.(thead);
        const tbody = document.createElement('tbody');
        i += 1;
        while (i + 1 < lines.length) {
          const rowLine = lines[i + 1];
          if (!rowLine.trim() || !rowLine.includes('|') || /^\s*(?:```+|~~~+|#{1,6}\s|---+|\*\*\*+|___+)/.test(rowLine)) break;
          i += 1;
          const tr = document.createElement('tr');
          for (const dCell of splitTableRow(rowLine)) {
            const td = document.createElement('td');
            appendInlineNodes(td, dCell, 0, origEl);
            tr.append?.(td);
          }
          tbody.append?.(tr);
        }
        table.append?.(tbody);
        container.append?.(table);
        continue;
      }
      if (!line.trim()) continue;
      if (line.trimStart().startsWith('>')) {
        const bq = document.createElement('blockquote');
        appendInlineNodes(bq, line.replace(/^\s*>\s?/, ''), 0, origEl);
        container.append?.(bq);
      } else {
        const p = document.createElement('p');
        appendInlineNodes(p, line, 0, origEl);
        container.append?.(p);
      }
    }
    if (fenceChar && fenceBuf.length) {
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = fenceBuf.join('\n');
      pre.append?.(code);
      container.append?.(pre);
    }
  }

  function insertAfterElement(anchor, node) {
    if (!anchor || !node) return false;
    if (typeof anchor.after === 'function') { anchor.after(node); return true; }
    if (typeof anchor.insertAdjacentElement === 'function') { anchor.insertAdjacentElement('afterend', node); return true; }
    if (anchor.parentElement && typeof anchor.parentElement.insertBefore === 'function') {
      anchor.parentElement.insertBefore(node, anchor.nextSibling || null);
      return true;
    }
    return false;
  }

  function findNextSiblingAttr(el, attrName) {
    let cur = el?.nextElementSibling;
    while (cur) {
      if (cur.getAttribute?.(attrName) === '1') return cur;
      if (!cur.getAttribute?.(retryBarAttr) && !cur.getAttribute?.(pendingAttr) && !cur.getAttribute?.(overrideViewAttr) && !cur.getAttribute?.(overrideBarAttr)) break;
      cur = cur.nextElementSibling;
    }
    return null;
  }

  function removeElementControls(el) {
    el.removeAttribute?.(hiddenOrigAttr);
    for (const attr of [pendingAttr, retryBarAttr, overrideViewAttr, overrideBarAttr]) {
      findNextSiblingAttr(el, attr)?.remove?.();
    }
  }

  function mountPendingBar(el) {
    if (typeof document?.createElement !== 'function') return;
    if (findNextSiblingAttr(el, pendingAttr)) return;
    const bar = document.createElement('div');
    bar.setAttribute?.(pendingAttr, '1');
    bar.setAttribute?.('contenteditable', 'false');
    bar.textContent = 'Translating…';
    insertAfterElement(el, bar);
  }

  function mountOverride(el, identity, entry) {
    const raw = el.textContent || '';
    const hasBanner = raw.endsWith(failureBannerSuffix);
    const nativeText = trimFailureBanner(raw).trim();
    if (!hasBanner && nativeText && nativeText === entry.translatedText.trim()) {
      overrides.delete(identity);
      removeElementControls(el);
      return;
    }
    let view = findNextSiblingAttr(el, overrideViewAttr);
    let bar = findNextSiblingAttr(el, overrideBarAttr);
    if (view && entry.renderedText !== entry.translatedText) {
      view.replaceChildren?.();
      if (typeof view.replaceChildren !== 'function') view.textContent = '';
      renderSafeMarkdown(view, entry.translatedText, el);
      entry.renderedText = entry.translatedText;
    }
    if (!view && typeof document?.createElement === 'function') {
      view = document.createElement('div');
      view.setAttribute?.(overrideViewAttr, '1');
      renderSafeMarkdown(view, entry.translatedText, el);
      entry.renderedText = entry.translatedText;
      if (!insertAfterElement(el, view)) return;
    }
    if (!bar && typeof document?.createElement === 'function') {
      bar = document.createElement('div');
      bar.setAttribute?.(overrideBarAttr, '1');
      bar.setAttribute?.('contenteditable', 'false');
      const status = document.createElement('span');
      status.textContent = entry.showOriginal ? 'Original shown' : 'Translated';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.textContent = entry.showOriginal ? 'Show translation' : 'Show original';
      toggle.addEventListener?.('click', ev => {
        ev?.stopPropagation?.();
        entry.showOriginal = !entry.showOriginal;
        schedule();
      });
      bar.append?.(status, toggle);
      insertAfterElement(view || el, bar);
    }
    if (entry.showOriginal) {
      el.removeAttribute?.(hiddenOrigAttr);
      if (view) view.style.display = 'none';
    } else {
      el.setAttribute?.(hiddenOrigAttr, '1');
      if (view) view.style.display = '';
    }
    if (bar) {
      const span = bar.querySelector?.('span');
      const btn = bar.querySelector?.('button');
      if (span) span.textContent = entry.showOriginal ? 'Original shown' : 'Translated';
      if (btn) btn.textContent = entry.showOriginal ? 'Show translation' : 'Show original';
    }
  }

  function mountRetryBar(el, identity, failure) {
    if (typeof document?.createElement !== 'function') return;
    let bar = findNextSiblingAttr(el, retryBarAttr);
    if (!bar) {
      bar = document.createElement('div');
      bar.setAttribute?.(retryBarAttr, '1');
      bar.setAttribute?.('contenteditable', 'false');
      const status = document.createElement('span');
      status.textContent = failure.partial ? 'Some sections could not be translated.' : 'Translation failed.';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute?.('data-agt-retry-btn', '1');
      btn.textContent = 'Retry translation';
      btn.addEventListener?.('click', async ev => {
        ev?.stopPropagation?.();
        if (btn.disabled) return;
        btn.disabled = true;
        btn.textContent = 'Translating…';
        status.textContent = 'Retrying translation…';
        try {
          const retryResult = await failure.retry();
          failures.delete(identity);
          if (failure.altIdentity) failures.delete(failure.altIdentity);
          if (retryResult && typeof retryResult === 'object' && retryResult.appliedNatively) {
            overrides.delete(identity);
            if (failure.altIdentity) overrides.delete(failure.altIdentity);
            bar.remove?.();
            schedule();
            return;
          }
          const translatedText = typeof retryResult === 'string' ? retryResult : (retryResult?.text || '');
          const entry = { translatedText, originalText: failure.originalText, showOriginal: false };
          overrides.set(identity, entry);
          if (failure.altIdentity) overrides.set(failure.altIdentity, entry);
          if (overrides.size > 200) overrides.delete(overrides.keys().next().value);
          bar.remove?.();
          schedule();
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'Retry translation';
          status.textContent = err?.message ? `Retry failed: ${err.message}` : 'Retry failed.';
        }
      });
      bar.append?.(status, btn);
      const anchor = findNextSiblingAttr(el, overrideBarAttr) || findNextSiblingAttr(el, overrideViewAttr) || el;
      insertAfterElement(anchor, bar);
    }
  }

  function resolveMatchingEntry(meta, map) {
    if (!meta) return null;
    if (meta.identity && map.has(meta.identity)) return { key: meta.identity, entry: map.get(meta.identity) };
    if (meta.textIdentity && map.has(meta.textIdentity)) return { key: meta.textIdentity, entry: map.get(meta.textIdentity) };
    return null;
  }

  function refresh() {
    frame = undefined;
    if (typeof document !== 'undefined' && document.hidden === true) return;
    if (typeof document?.querySelectorAll !== 'function') return;
    const elements = [...document.querySelectorAll(selector)];
    const targetByIdentity = new Map();
    const elementIdentity = new Map();
    const metas = new Map();
    for (const element of elements) {
      const meta = renderedMeta(element);
      metas.set(element, meta);
      const idMatch = meta?.identity && labels.has(meta.identity) ? meta.identity : null;
      if (idMatch) {
        elementIdentity.set(element, idMatch);
        targetByIdentity.set(idMatch, element);
      }
    }
    for (const element of elements) {
      const identity = elementIdentity.get(element);
      const label = identity && targetByIdentity.get(identity) === element ? labels.get(identity) : null;
      if (label) {
        if (element.getAttribute(attribute) !== label) element.setAttribute(attribute, label);
      } else {
        element.removeAttribute(attribute);
      }
      const meta = metas.get(element);
      const overrideHit = resolveMatchingEntry(meta, overrides);
      const pendingHit = resolveMatchingEntry(meta, pendingMap);
      const failureHit = resolveMatchingEntry(meta, failures);
      if (overrideHit) {
        mountOverride(element, overrideHit.key, overrideHit.entry);
      } else {
        element.removeAttribute?.(hiddenOrigAttr);
        findNextSiblingAttr(element, overrideViewAttr)?.remove?.();
        findNextSiblingAttr(element, overrideBarAttr)?.remove?.();
      }
      if (pendingHit && !overrideHit) mountPendingBar(element);
      else findNextSiblingAttr(element, pendingAttr)?.remove?.();
      if (failureHit && (!overrideHit || failureHit.entry.partial)) {
        mountRetryBar(element, failureHit.key, failureHit.entry);
      } else {
        findNextSiblingAttr(element, retryBarAttr)?.remove?.();
      }
    }
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    if (typeof requestAnimationFrame === 'function') {
      frame = requestAnimationFrame(() => {
        scheduled = false;
        frame = undefined;
        refresh();
      });
    } else {
      scheduled = false;
      refresh();
    }
  }

  globalThis.AGTranslateFooters = {
    stepKey(step, id, originalText) {
      return stepIdentityPair(step, id, originalText).primaryKey;
    },
    note(step, id, receipt) {
      const identity = key(id, step.step?.case, step.metadata?.createdAt);
      if (!identity || !/^[a-z]{2,3}$/.test(receipt.from) || !/^[a-z]{2,3}$/.test(receipt.to) || receipt.from === receipt.to) return;
      labels.set(identity, `Translated · ${languageNames.of(receipt.from)} → ${languageNames.of(receipt.to)}`);
      if (labels.size > 500) labels.delete(labels.keys().next().value);
      ensureStyleAndObserver();
      schedule();
    },
    notePending(step, id, info) {
      const { primaryKey, altIdentity } = stepIdentityPair(step, id, info?.originalText);
      if (!primaryKey || typeof info?.awaitTranslation !== 'function') return;
      if (pendingMap.has(primaryKey) || overrides.has(primaryKey)) return;
      const pendingEntry = { originalText: info.originalText || '', altIdentity };
      pendingMap.set(primaryKey, pendingEntry);
      if (altIdentity) pendingMap.set(altIdentity, pendingEntry);
      if (pendingMap.size > 200) pendingMap.delete(pendingMap.keys().next().value);
      ensureStyleAndObserver();
      schedule();
      Promise.resolve()
        .then(() => info.awaitTranslation())
        .then(res => {
          pendingMap.delete(primaryKey);
          if (altIdentity) pendingMap.delete(altIdentity);
          if (!res?.appliedNatively && res?.text && res.text !== info.originalText) {
            const ov = { translatedText: res.text, originalText: info.originalText || '', showOriginal: false };
            overrides.set(primaryKey, ov);
            if (altIdentity) overrides.set(altIdentity, ov);
            if (overrides.size > 200) overrides.delete(overrides.keys().next().value);
          }
          if (res?.partialFallback && typeof info.retry === 'function') {
            globalThis.AGTranslateFooters?.noteFailure?.(step, id, {
              originalText: info.originalText || '',
              reason: 'Partial reply translation failed',
              partial: true,
              retry: info.retry
            });
          } else {
            schedule();
          }
        })
        .catch(err => {
          pendingMap.delete(primaryKey);
          if (altIdentity) pendingMap.delete(altIdentity);
          if (typeof info.retry === 'function') {
            globalThis.AGTranslateFooters?.noteFailure?.(step, id, {
              originalText: info.originalText || '',
              reason: err?.message || 'Translation failed',
              partial: false,
              retry: info.retry
            });
          } else {
            schedule();
          }
        });
    },
    notePendingPush(step, id, info) {
      const { primaryKey, altIdentity } = stepIdentityPair(step, id, info?.originalText);
      if (!primaryKey || overrides.has(primaryKey)) return;
      const orig = info?.originalText || '';
      if (nativeApplied.get(primaryKey) === orig || (altIdentity && nativeApplied.get(altIdentity) === orig)) return;
      const existing = pendingMap.get(primaryKey);
      if (existing && existing.originalText === orig) return;
      if (existing?.altIdentity && existing.altIdentity !== altIdentity) pendingMap.delete(existing.altIdentity);
      const pendingEntry = {
        originalText: info?.originalText || '',
        altIdentity,
        step,
        id,
        showIndicators: Boolean(info?.showIndicators),
        retry: info?.retry
      };
      pendingMap.set(primaryKey, pendingEntry);
      if (altIdentity) pendingMap.set(altIdentity, pendingEntry);
      if (pendingMap.size > 200) pendingMap.delete(pendingMap.keys().next().value);
      ensureStyleAndObserver();
      schedule();
    },
    applyPushResult(ev) {
      if (!ev || ev.type !== 'translationResult') return;
      const candidateKey = ev.stepKey
        || textFallbackKey(ev.conversationId, 'plannerResponse', ev.originalText)
        || textFallbackKey(ev.conversationId, 'notifyUser', ev.originalText);
      if (!candidateKey) return;
      const entry = pendingMap.get(candidateKey);
      if (!entry && typeof ev.stepKey === 'string' && ev.stepKey.startsWith('agt:s:')) return;
      if (entry && ev.originalText !== undefined && ev.originalText !== entry.originalText) return;
      const id = entry?.id || ev.conversationId;
      const originalText = entry?.originalText ?? ev.originalText ?? '';
      const altIdentity = entry?.altIdentity || textFallbackKey(id, 'plannerResponse', originalText);
      if (
        !entry &&
        ((nativeApplied.has(candidateKey) && (ev.originalText === undefined || nativeApplied.get(candidateKey) === originalText)) ||
          (altIdentity && nativeApplied.has(altIdentity) && (ev.originalText === undefined || nativeApplied.get(altIdentity) === originalText)))
      ) {
        return;
      }
      pendingMap.delete(candidateKey);
      if (altIdentity) pendingMap.delete(altIdentity);
      if (ev.error) {
        if (typeof entry?.retry === 'function') {
          globalThis.AGTranslateFooters?.noteFailure?.(entry.step, id, {
            originalText, reason: ev.error, partial: false, retry: entry.retry
          });
        } else {
          schedule();
        }
        return;
      }
      if (ev.text && ev.text !== originalText) {
        const ov = { translatedText: ev.text, originalText, showOriginal: false };
        overrides.set(candidateKey, ov);
        if (altIdentity && altIdentity !== candidateKey) overrides.set(altIdentity, ov);
        if (overrides.size > 200) overrides.delete(overrides.keys().next().value);
        if (entry?.showIndicators && ev.receipt && entry.step) {
          globalThis.AGTranslateFooters?.note?.(entry.step, id, ev.receipt);
        }
      }
      if (ev.partialFallback && typeof entry?.retry === 'function') {
        globalThis.AGTranslateFooters?.noteFailure?.(entry.step, id, {
          originalText, reason: ev.reason || 'Partial reply translation failed', partial: true, retry: entry.retry
        });
      } else {
        schedule();
      }
    },
    noteFailure(step, id, info) {
      const { primaryKey, altIdentity } = stepIdentityPair(step, id, info?.originalText);
      if (!primaryKey || typeof info?.retry !== 'function') return;
      const entry = {
        originalText: info.originalText || '',
        reason: info.reason || 'Translation failed',
        partial: Boolean(info.partial),
        retry: info.retry,
        altIdentity
      };
      failures.set(primaryKey, entry);
      if (altIdentity) failures.set(altIdentity, entry);
      if (failures.size > 200) failures.delete(failures.keys().next().value);
      ensureStyleAndObserver();
      schedule();
    },
    clearFailure(step, id) {
      const stepCase = step?.step?.case || step?.case;
      const identity = key(id, stepCase, step?.metadata?.createdAt);
      if (identity) {
        const f = failures.get(identity);
        if (f?.altIdentity) failures.delete(f.altIdentity);
        failures.delete(identity);
        const p = pendingMap.get(identity);
        if (p?.altIdentity) pendingMap.delete(p.altIdentity);
        pendingMap.delete(identity);
      }
      schedule();
    },
    markNativeApplied(info) {
      const { stepKey, conversationId, step, originalText, receipt, showIndicators } = info || {};
      const pair = step ? stepIdentityPair(step, conversationId, originalText) : { primaryKey: stepKey, altIdentity: null };
      const keys = new Set([stepKey, pair.primaryKey, pair.altIdentity].filter(Boolean));
      for (const k of keys) {
        nativeApplied.set(k, originalText ?? '');
        if (nativeApplied.size > 500) nativeApplied.delete(nativeApplied.keys().next().value);
        const p = pendingMap.get(k);
        if (p?.altIdentity) pendingMap.delete(p.altIdentity);
        pendingMap.delete(k);
        const f = failures.get(k);
        if (f?.altIdentity) failures.delete(f.altIdentity);
        failures.delete(k);
        const ov = overrides.get(k);
        if (ov?.altIdentity) overrides.delete(ov.altIdentity);
        overrides.delete(k);
      }
      if (showIndicators && receipt && step) {
        globalThis.AGTranslateFooters?.note?.(step, conversationId, receipt);
      }
      schedule();
    },
    clear() {
      if (frame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      scheduled = false;
      observer?.disconnect();
      if (visibilityHandler && typeof document?.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', visibilityHandler);
      }
      style?.remove();
      labels.clear();
      pendingMap.clear();
      failures.clear();
      overrides.clear();
      nativeApplied.clear();
      if (typeof document?.querySelectorAll === 'function') {
        for (const node of document.querySelectorAll(`[${pendingAttr}="1"],[${retryBarAttr}="1"],[${overrideViewAttr}="1"],[${overrideBarAttr}="1"]`)) node.remove?.();
        for (const el of document.querySelectorAll(`[${hiddenOrigAttr}="1"]`)) el.removeAttribute?.(hiddenOrigAttr);
      }
      refresh();
      observer = style = frame = visibilityHandler = undefined;
    }
  };
})();
