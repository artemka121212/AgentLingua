/* Runs in Antigravity's renderer. Only text crosses the companion binding. */
(() => {
  'use strict';
  if (globalThis.AGTranslate?.active?.()) return;
  const wrapped = new WeakMap();
  const chatStreams = new Set([
    'streamAgentStateUpdates', 'streamUserTrajectoryReactiveUpdates', 'streamCascadeReactiveUpdates', 'streamCascadePanelReactiveUpdates'
  ]);
  const chatCalls = new Set([
    'sendUserCascadeMessage', 'startBattleMode', 'detectBattleModeAutoTrigger', 'handleCascadeUserInteraction',
    'getInputCompletion', 'sendAgentMessage', 'getCascadeTrajectory', 'getCascadeTrajectorySteps', 'getTrajectoryTurns',
    'requestAgentStatePageUpdate', 'startCascade', 'forkConversation', 'createMagicProject', 'generateEnvironmentName',
    'createWorktree', 'createCitcWorkspace', 'createAgentRemoteSession', 'appendAgentRemoteSessionMessage', 'loadTrajectory',
    'createTrigger', 'updateTrigger', 'putNativeMemory'
  ]);
  const blockedCalls = new Set([
    'sendStepsToBackground', 'replayGroundTruthTrajectory', 'loadSharedTrajectory',
    'startNarration', 'sendNarrationTurn', 'sendAudioChunk', 'sendActionToChatPanel',
    'streamAudioTranscription', 'getModelResponse', 'streamModelResponse'
  ]);
  const streamingBlockedCalls = new Set([
    'startNarration', 'sendAudioChunk', 'streamAudioTranscription', 'streamModelResponse'
  ]);
  const lifecycleCalls = new Set([
    'startCascade', 'forkConversation', 'createMagicProject', 'generateEnvironmentName',
    'createWorktree', 'createCitcWorkspace', 'createAgentRemoteSession', 'appendAgentRemoteSessionMessage',
    'createTrigger', 'updateTrigger', 'putNativeMemory'
  ]);
  let clients = 0;
  let detached = false;
  const observedMethods = {};
  const pendingInputs = [];
  const reportedGenIds = new Set();
  let lastModelsSig = '';
  let lastActiveSig = '';
  let activeTimer = null;
  let modelObserver = null;
  let cachedSettings = null;
  let settingsEpoch = 0;
  let activeConvId = '';
  let anyCache = new WeakMap();
  let visibilityListener = null;
  let popstateListener = null;
  let nextStreamId = 1;
  const activeStreams = new Set();
  const AGENT_UPDATE_OMIT_KEYS = new Set([
    'mainTrajectoryUpdate', 'subtrajectoryUpdates', 'turnsUpdate', 'compactionInfo',
    'creditUsageSummary', 'executorMetadata', 'artifactSnapshotsUpdate', 'trajectoryFileDiffsUpdate',
    'backgroundTasksUpdate', 'pendingAgentMessagesUpdate', 'costSummary', 'accumulatedSectionsUpdate',
    'contextWindowUsage'
  ]);
  const TRAJ_UPDATE_OMIT_KEYS = new Set([
    'stepsUpdate', 'generatorMetadatasUpdate', 'executorMetadatasUpdate', 'battleModeInfosUpdate',
    'lastStepError', 'metadata', 'trajectoryType', 'parentReferences'
  ]);
  const SKIP_WALK_KEYS = new Set([
    'generatorMetadata', 'generatorMetadatasUpdate', 'costSummary', 'usage', 'media',
    'toolCalls', 'toolCall', 'toolOutput', 'fileDiff', 'diff', 'cascadeConfig', 'plannerConfig',
    'metadata', 'createdAt', 'userStatus', 'clientModelConfigs'
  ]);
  const BATCH_SLICE_LIMIT = 400;
  const isAsyncGenerator = fn => Object.prototype.toString.call(fn) === '[object AsyncGeneratorFunction]';
  const conversationKey = req => req?.cascadeId || req?.conversationId;

  function resolveSliceBounds(pageBounds, totalLength) {
    if (!pageBounds) return { startIndex: 0, endIndexExclusive: totalLength };
    let start = Number(pageBounds.startIndex || 0);
    if (start < 0) start = totalLength + start;
    start = Math.max(0, Math.min(totalLength, start));
    let end = totalLength;
    if (pageBounds.endIndexExclusive !== undefined) {
      end = Number(pageBounds.endIndexExclusive);
      if (end < 0) end = totalLength + end;
      end = Math.max(start, Math.min(totalLength, end));
    }
    return { startIndex: start, endIndexExclusive: end };
  }

  function cloneShell(obj, omitKeys) {
    const out = {};
    if (!obj || typeof obj !== 'object') return out;
    for (const [k, v] of Object.entries(obj)) {
      if (omitKeys.has(k)) continue;
      if (v !== null && typeof v === 'object') {
        try { out[k] = structuredClone(v); } catch { out[k] = v; }
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  function readStepField(stepNode, fieldPath) {
    if (!stepNode?.step || !fieldPath) return undefined;
    const val = stepNode.step.value;
    if (!val) return undefined;
    if (fieldPath.type === 'plannerResponse') return val[fieldPath.prop];
    if (fieldPath.type === 'notifyUser') return val.notificationContent;
    const q = val.questions?.[fieldPath.qIdx];
    if (!q) return undefined;
    if (fieldPath.type === 'askQuestion.question') return q.question;
    if (fieldPath.type === 'askQuestion.option') return q.options?.[fieldPath.oIdx]?.[fieldPath.prop];
    if (fieldPath.type === 'askQuestion.writeIn') return q.writeInResponse;
    return undefined;
  }

  function writeStepField(stepNode, fieldPath, nextVal) {
    if (!stepNode?.step?.value || !fieldPath) return;
    const val = stepNode.step.value;
    if (fieldPath.type === 'plannerResponse') { val[fieldPath.prop] = nextVal; return; }
    if (fieldPath.type === 'notifyUser') { val.notificationContent = nextVal; return; }
    const q = val.questions?.[fieldPath.qIdx];
    if (!q) return;
    if (fieldPath.type === 'askQuestion.question') { q.question = nextVal; return; }
    if (fieldPath.type === 'askQuestion.option') {
      const opt = q.options?.[fieldPath.oIdx];
      if (opt) opt[fieldPath.prop] = nextVal;
      return;
    }
    if (fieldPath.type === 'askQuestion.writeIn') q.writeInResponse = nextVal;
  }

  function fieldPathId(fieldPath) {
    if (fieldPath.type === 'plannerResponse') return `pr:${fieldPath.prop}`;
    if (fieldPath.type === 'notifyUser') return 'nu';
    if (fieldPath.type === 'askQuestion.question') return `aq:${fieldPath.qIdx}:q`;
    if (fieldPath.type === 'askQuestion.option') return `aq:${fieldPath.qIdx}:o:${fieldPath.oIdx}:${fieldPath.prop}`;
    return `aq:${fieldPath.qIdx}:w`;
  }

  function makeStreamFieldKey(streamCtx, subKey, stepIndex, fieldId) {
    let subNum = streamCtx.subIdToNum.get(subKey);
    if (subNum === undefined) {
      subNum = streamCtx.subIdToNum.size;
      streamCtx.subIdToNum.set(subKey, subNum);
    }
    return `agt:s:${streamCtx.streamId}:${subNum}:${stepIndex}:${fieldId}`;
  }

  function recordTrajectoryMeta(streamCtx, subKey, subId, trajUpdate) {
    if (!trajUpdate || typeof trajUpdate !== 'object') return;
    let trajMeta = streamCtx.trajs.get(subKey);
    if (!trajMeta) {
      if (!streamCtx.subIdToNum.has(subKey)) streamCtx.subIdToNum.set(subKey, streamCtx.subIdToNum.size);
      trajMeta = {
        subKey,
        subId,
        lastTrajShell: {},
        stepsUpdateTypeName: '',
        totalLength: undefined,
        pageBounds: undefined,
        stepsByIndex: new Map(),
        appliedByIndex: new Map()
      };
      streamCtx.trajs.set(subKey, trajMeta);
    }
    trajMeta.lastTrajShell = cloneShell(trajUpdate, TRAJ_UPDATE_OMIT_KEYS);
    const su = trajUpdate.stepsUpdate;
    if (!su || typeof su !== 'object') return;
    trajMeta.stepsUpdateTypeName = su.$typeName || trajMeta.stepsUpdateTypeName;
    if (typeof su.totalLength === 'number') trajMeta.totalLength = su.totalLength;
    if (su.pageBounds !== undefined) {
      trajMeta.pageBounds = structuredClone(su.pageBounds);
    } else if (
      typeof trajMeta.totalLength === 'number' &&
      Array.isArray(su.steps) &&
      su.steps.length === trajMeta.totalLength
    ) {
      trajMeta.pageBounds = undefined;
    }
    if (Array.isArray(su.steps) && Array.isArray(su.indices)) {
      for (let i = 0; i < su.steps.length; i++) {
        const idx = su.indices[i];
        if (typeof idx === 'number' && idx >= 0 && su.steps[i] !== undefined) {
          trajMeta.stepsByIndex.set(idx, su.steps[i]);
        }
      }
    }
    if (typeof trajMeta.totalLength === 'number') {
      const bounds = resolveSliceBounds(trajMeta.pageBounds, trajMeta.totalLength);
      for (const idx of trajMeta.stepsByIndex.keys()) {
        if (idx < bounds.startIndex || idx >= bounds.endIndexExclusive) trajMeta.stepsByIndex.delete(idx);
      }
      for (const idx of trajMeta.appliedByIndex.keys()) {
        if (idx < bounds.startIndex || idx >= bounds.endIndexExclusive) trajMeta.appliedByIndex.delete(idx);
      }
    }
  }

  function recordStreamMeta(streamCtx, event) {
    if (!streamCtx || streamCtx.closed || !event || typeof event !== 'object') return;
    const up = event.update;
    if (!up || typeof up !== 'object') return;
    streamCtx.eventTypeName = event.$typeName || streamCtx.eventTypeName;
    streamCtx.convId = up.conversationId || streamCtx.convId;
    const shell = cloneShell(up, AGENT_UPDATE_OMIT_KEYS);
    if (!shell.stepHooks || typeof shell.stepHooks !== 'object') shell.stepHooks = {};
    streamCtx.lastUpdateShell = shell;
    if (up.mainTrajectoryUpdate) recordTrajectoryMeta(streamCtx, '__main__', null, up.mainTrajectoryUpdate);
    if (up.subtrajectoryUpdates && typeof up.subtrajectoryUpdates === 'object') {
      for (const [subId, subUp] of Object.entries(up.subtrajectoryUpdates)) {
        recordTrajectoryMeta(streamCtx, `sub:${subId}`, subId, subUp);
      }
    }
  }

  function recordAppliedTranslation(streamCtx, streamLoc, originalText, translatedText) {
    if (!streamCtx || !streamLoc || streamLoc.stepIndex === undefined) return;
    const trajMeta = streamCtx.trajs.get(streamLoc.subKey);
    if (!trajMeta) return;
    let appliedMap = trajMeta.appliedByIndex.get(streamLoc.stepIndex);
    if (!appliedMap) {
      appliedMap = new Map();
      trajMeta.appliedByIndex.set(streamLoc.stepIndex, appliedMap);
    }
    appliedMap.set(streamLoc.fieldId, { fieldPath: streamLoc.fieldPath, originalText, translatedText });
  }

  function emitNativeStepUpdate(streamCtx, loc, originalText, translatedText) {
    if (!streamCtx || streamCtx.closed || !streamCtx.lastUpdateShell || !loc) return false;
    const trajMeta = streamCtx.trajs.get(loc.subKey);
    if (!trajMeta || typeof trajMeta.totalLength !== 'number') return false;
    const bounds = resolveSliceBounds(trajMeta.pageBounds, trajMeta.totalLength);
    if (loc.stepIndex < bounds.startIndex || loc.stepIndex >= bounds.endIndexExclusive) return false;
    const rawStep = trajMeta.stepsByIndex.get(loc.stepIndex);
    if (!rawStep || typeof rawStep !== 'object') return false;
    const isAny = rawStep.$typeName === 'google.protobuf.Any' && /\/gemini_coder\.Step$/.test(rawStep.typeUrl || '');
    const codec = isAny ? globalThis.AGTranslateStepCodec : null;
    if (isAny && !codec) return false;
    const stepObj = isAny ? codec.decode(rawStep.value) : structuredClone(rawStep);
    if (readStepField(stepObj, loc.fieldPath) !== originalText) return false;
    recordAppliedTranslation(streamCtx, loc, originalText, translatedText);
    const appliedMap = trajMeta.appliedByIndex.get(loc.stepIndex);
    if (appliedMap) {
      for (const entry of appliedMap.values()) {
        if (readStepField(stepObj, entry.fieldPath) === entry.originalText) {
          writeStepField(stepObj, entry.fieldPath, entry.translatedText);
        }
      }
    }
    const stepForEmit = isAny ? { ...cloneShell(rawStep, new Set(['value'])), value: codec.encode(stepObj) } : stepObj;
    const syntheticStepsUpdate = {
      ...(trajMeta.stepsUpdateTypeName ? { $typeName: trajMeta.stepsUpdateTypeName } : {}),
      indices: [loc.stepIndex],
      steps: [stepForEmit],
      totalLength: trajMeta.totalLength,
      ...(trajMeta.pageBounds !== undefined ? { pageBounds: structuredClone(trajMeta.pageBounds) } : {})
    };
    const syntheticTrajUpdate = {
      ...cloneShell(trajMeta.lastTrajShell, TRAJ_UPDATE_OMIT_KEYS),
      parentReferences: [],
      stepsUpdate: syntheticStepsUpdate
    };
    const syntheticUpdate = {
      ...cloneShell(streamCtx.lastUpdateShell, AGENT_UPDATE_OMIT_KEYS),
      stepHooks: streamCtx.lastUpdateShell.stepHooks ? structuredClone(streamCtx.lastUpdateShell.stepHooks) : {}
    };
    if (trajMeta.subId === null) syntheticUpdate.mainTrajectoryUpdate = syntheticTrajUpdate;
    else syntheticUpdate.subtrajectoryUpdates = { [trajMeta.subId]: syntheticTrajUpdate };
    const syntheticEvent = {
      ...(streamCtx.eventTypeName ? { $typeName: streamCtx.eventTypeName } : {}),
      update: syntheticUpdate
    };
    return streamCtx.enqueueSynthetic(syntheticEvent);
  }

  function findLiveStreamTarget(convId, originalText, preferredFieldPath = null) {
    if (!originalText || typeof originalText !== 'string') return null;
    for (const streamCtx of activeStreams) {
      if (streamCtx.closed || !streamCtx.lastUpdateShell) continue;
      if (convId && streamCtx.convId && streamCtx.convId !== convId) continue;
      for (const [subKey, trajMeta] of streamCtx.trajs.entries()) {
        if (typeof trajMeta.totalLength !== 'number') continue;
        const bounds = resolveSliceBounds(trajMeta.pageBounds, trajMeta.totalLength);
        for (const [stepIndex, rawStep] of trajMeta.stepsByIndex.entries()) {
          if (stepIndex < bounds.startIndex || stepIndex >= bounds.endIndexExclusive) continue;
          if (!rawStep || typeof rawStep !== 'object') continue;
          const isAny = rawStep.$typeName === 'google.protobuf.Any' && /\/gemini_coder\.Step$/.test(rawStep.typeUrl || '');
          const codec = isAny ? globalThis.AGTranslateStepCodec : null;
          if (isAny && !codec) continue;
          let stepObj;
          try { stepObj = isAny ? codec.decode(rawStep.value) : rawStep; } catch { continue; }
          const candidates = preferredFieldPath
            ? [preferredFieldPath]
            : [
                { type: 'plannerResponse', prop: 'modifiedResponse' },
                { type: 'plannerResponse', prop: 'response' },
                { type: 'notifyUser' }
              ];
          for (const fp of candidates) {
            if (readStepField(stepObj, fp) === originalText) {
              const fieldId = fieldPathId(fp);
              const appliedEntry = trajMeta.appliedByIndex.get(stepIndex)?.get(fieldId);
              if (appliedEntry && appliedEntry.originalText === originalText) {
                return { alreadyApplied: true, streamCtx, stepObj };
              }
              return {
                alreadyApplied: false,
                streamCtx,
                loc: { subKey, stepIndex, fieldPath: fp, fieldId },
                stepObj
              };
            }
          }
        }
      }
    }
    return null;
  }

  function makeNativeRetry(streamCtx, streamLoc, stepNode, id, rawText, agentMeta, showIndicators) {
    const footers = globalThis.AGTranslateFooters;
    return async () => {
      const translated = await text(
        rawText,
        'output',
        id,
        undefined,
        true,
        receipt => { if (showIndicators) note(stepNode, id, receipt); },
        agentMeta,
        true
      );
      let applied = false;
      if (translated !== rawText) {
        if (streamCtx && streamLoc && emitNativeStepUpdate(streamCtx, streamLoc, rawText, translated)) {
          applied = true;
        } else {
          const liveHit = findLiveStreamTarget(id, rawText, streamLoc?.fieldPath || null);
          if (liveHit && !liveHit.alreadyApplied && emitNativeStepUpdate(liveHit.streamCtx, liveHit.loc, rawText, translated)) {
            applied = true;
          }
        }
      }
      if (applied) {
        footers?.markNativeApplied?.({
          stepKey: footers?.stepKey?.(stepNode, id, rawText),
          conversationId: id,
          step: stepNode,
          originalText: rawText,
          showIndicators
        });
        return { appliedNatively: true, text: translated };
      }
      return translated;
    };
  }

  function handleNativeTranslationPush(ev) {
    if (!ev || ev.type !== 'translationResult' || !ev.stepKey) return false;
    let handled = false;
    const footers = globalThis.AGTranslateFooters;
    for (const streamCtx of activeStreams) {
      if (streamCtx.closed) continue;
      const pending = streamCtx.pendingByKey.get(ev.stepKey);
      if (!pending) continue;
      if (ev.originalText !== undefined && ev.originalText !== pending.originalText) {
        handled = true;
        continue;
      }
      streamCtx.pendingByKey.delete(ev.stepKey);
      if (ev.error) {
        if (!pending.isPrimary) handled = true;
        continue;
      }
      const changed = typeof ev.text === 'string' && ev.text !== pending.originalText;
      const emitted = changed ? emitNativeStepUpdate(streamCtx, pending.loc, pending.originalText, ev.text) : false;
      if (!changed || emitted) {
        handled = true;
        if (pending.isPrimary) {
          const cid = pending.convId || ev.conversationId;
          footers?.markNativeApplied?.({
            stepKey: ev.stepKey,
            conversationId: cid,
            step: pending.stepNode,
            originalText: pending.originalText,
            receipt: ev.receipt,
            showIndicators: pending.showIndicators
          });
          if (ev.partialFallback && typeof pending.retry === 'function') {
            footers?.noteFailure?.(pending.stepNode, cid, {
              originalText: pending.originalText,
              reason: ev.reason || 'Partial reply translation failed',
              partial: true,
              retry: pending.retry
            });
          }
        }
      }
    }
    if (!handled && !ev.error && typeof ev.originalText === 'string' && ev.originalText) {
      const liveHit = findLiveStreamTarget(ev.conversationId, ev.originalText);
      if (liveHit?.alreadyApplied) {
        return true;
      }
      if (liveHit && typeof ev.text === 'string' && ev.text !== ev.originalText) {
        if (emitNativeStepUpdate(liveHit.streamCtx, liveHit.loc, ev.originalText, ev.text)) {
          handled = true;
          footers?.markNativeApplied?.({
            stepKey: ev.stepKey,
            conversationId: ev.conversationId || liveHit.streamCtx.convId,
            step: liveHit.stepObj,
            originalText: ev.originalText,
            receipt: ev.receipt,
            showIndicators: cachedSettings?.showIndicators === true
          });
        }
      }
    }
    return handled;
  }

  const isPlaceholderModel = name => {
    if (!name) return true;
    const lower = name.toLowerCase();
    return lower === 'no model selected' ||
      lower.startsWith('loading models') ||
      /\bmodels?\s+selected$/i.test(lower) ||
      /^select(\s+a)?\s+model$/i.test(lower);
  };

  function cleanContextWindow(val) {
    const s = typeof val === 'string' ? val.trim() : '';
    return s && s.toLowerCase() !== 'default' ? s : '';
  }

  function normalizeEffort(val) {
    if (typeof val !== 'string') return '';
    const raw = val.trim();
    if (!raw || /unspecified|none|default|off/i.test(raw)) return '';
    const specific = raw.match(/(?:^|[\s_-])(extra[\s_-]*high|x[\s_-]*high|xhigh|extra|minimal|low|medium|high|max)(?:$|[\s_-])/i);
    if (specific) {
      const tok = specific[1].toLowerCase().replace(/[\s_-]+/g, '');
      if (tok === 'extra' || tok === 'extrahigh' || tok === 'xhigh') return 'xhigh';
      return tok;
    }
    return /(?:^|[\s_-])thinking(?:$|[\s_-])/i.test(raw) ? 'thinking' : '';
  }

  function parseEffortAndContext(rawText, attrContext) {
    let cleaned = String(rawText || '').replace(/\s+/g, ' ').trim();
    cleaned = cleaned.replace(/^Select model,\s*current:\s*/i, '').trim();
    let parsedCtx = '';
    const dotMatch = cleaned.match(/^(.*?)\s*·\s*([^·]+)$/);
    if (dotMatch) {
      cleaned = dotMatch[1].trim();
      parsedCtx = dotMatch[2].trim();
    }
    const contextWindow = cleanContextWindow(attrContext) || cleanContextWindow(parsedCtx);
    const parenMatch = cleaned.match(/\(\s*(extra[\s_-]*high|x[\s_-]*high|xhigh|extra|minimal|low|medium|high|max|thinking)(?:\s+thinking)?\s*\)/i);
    const tailMatch = parenMatch ? null : cleaned.match(/(?:^|[\s\-_/])(extra[\s_-]*high|x[\s_-]*high|xhigh|extra|minimal|low|medium|high|max|thinking)(?:\s+thinking)?$/i);
    const effort = normalizeEffort(parenMatch?.[1] || tailMatch?.[1] || '');
    return { model: cleaned, effort, contextWindow };
  }

  function readTriggerMeta() {
    const el = globalThis.document?.querySelector?.('[data-testid="model-selector-trigger"]');
    if (!el) return { model: '', effort: '', contextWindow: '' };
    const attrCtx = typeof el.getAttribute === 'function' ? el.getAttribute('data-context-window') : '';
    const aria = typeof el.getAttribute === 'function' ? (el.getAttribute('aria-label') || '') : '';
    const txt = typeof el.textContent === 'string' ? el.textContent : '';
    const hasCurrentAria = /^Select model,\s*current:/i.test(aria.trim());
    const primary = hasCurrentAria ? aria : (txt.trim() ? txt : aria);
    const fallback = hasCurrentAria ? txt : aria;
    let parsed = parseEffortAndContext(primary, attrCtx);
    if (isPlaceholderModel(parsed.model) && fallback) {
      parsed = parseEffortAndContext(fallback, attrCtx);
    }
    if (isPlaceholderModel(parsed.model)) return { model: '', effort: '', contextWindow: '' };
    return parsed;
  }

  function extractGeneratorCalls(payload, fallbackModel) {
    const rawList = [];
    if (Array.isArray(payload?.generatorMetadata)) rawList.push(...payload.generatorMetadata);
    if (Array.isArray(payload?.trajectory?.generatorMetadata)) rawList.push(...payload.trajectory.generatorMetadata);
    const mainGm = payload?.update?.mainTrajectoryUpdate?.generatorMetadatasUpdate?.generatorMetadatas;
    if (Array.isArray(mainGm)) rawList.push(...mainGm);
    const subUpdates = payload?.update?.subtrajectoryUpdates;
    if (subUpdates && typeof subUpdates === 'object') {
      for (const sub of Object.values(subUpdates)) {
        const subGm = sub?.generatorMetadatasUpdate?.generatorMetadatas;
        if (Array.isArray(subGm)) rawList.push(...subGm);
      }
    }
    const extracted = [];
    for (const entry of rawList) {
      const gm = entry?.metadata?.value || entry?.chatModel;
      const u = gm?.usage;
      if (!u) continue;
      const callId = u.messageId || u.responseId || '';
      if (!callId || reportedGenIds.has(callId)) continue;
      const inTok = Number(u.inputTokens || 0);
      const outTok = Number(u.outputTokens || 0);
      const cacheRead = Number(u.cacheReadTokens || 0);
      const cacheWrite = Number(u.cacheWriteTokens || 0);
      if (!inTok && !outTok && !cacheRead && !cacheWrite) continue;
      reportedGenIds.add(callId);
      if (reportedGenIds.size > 2000) reportedGenIds.delete(reportedGenIds.values().next().value);
      const genModel = gm.modelDisplayName || gm.responseModel || entry.plannerConfig?.modelName || fallbackModel || '';
      const genEffort = normalizeEffort(entry.plannerConfig?.thinkingLevel ?? entry.plannerConfig?.reasoningEffort ?? entry.plannerConfig?.effort)
        || parseEffortAndContext(gm.modelDisplayName || genModel).effort
        || '';
      extracted.push({
        callId,
        executionId: entry.executionId || '',
        model: genModel,
        responseModel: gm.responseModel || '',
        ...(genEffort ? { effort: genEffort } : {}),
        serviceTier: u.serviceTier || 'standard',
        inputTokens: inTok,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        outputTokens: outTok,
        thinkingOutputTokens: Number(u.thinkingOutputTokens || 0),
        responseOutputTokens: Number(u.responseOutputTokens || 0)
      });
    }
    return extracted;
  }

  function detectAgentMeta(req) {
    const planner = req?.cascadeConfig?.plannerConfig;
    const explicitRaw = typeof planner?.modelName === 'string' ? planner.modelName.trim() : '';
    const explicitParsed = explicitRaw && !isPlaceholderModel(explicitRaw)
      ? parseEffortAndContext(explicitRaw)
      : { model: '', effort: '', contextWindow: '' };
    const explicitEffort = normalizeEffort(
      planner?.thinkingLevel ?? planner?.reasoningEffort ?? planner?.effort ??
      req?.cascadeConfig?.thinkingLevel ?? req?.cascadeConfig?.reasoningEffort ?? req?.cascadeConfig?.effort
    );
    const explicitCtx = cleanContextWindow(planner?.contextWindow ?? req?.cascadeConfig?.contextWindow);
    const trigger = readTriggerMeta();
    return {
      model: explicitParsed.model || trigger.model || '',
      effort: explicitEffort || explicitParsed.effort || trigger.effort || '',
      contextWindow: explicitCtx || explicitParsed.contextWindow || trigger.contextWindow || ''
    };
  }

  const detectAgentModel = req => detectAgentMeta(req).model || undefined;
  const isProseTextBlock = item =>
    item?.chunk?.case === 'item' &&
    item.chunk.value?.scopeItem?.case === 'textBlock' &&
    item.chunk.value.scopeItem.value?.identifier?.case !== 'fileLineRange' &&
    typeof item.chunk.value.scopeItem.value?.content === 'string';

  const bridge = async data => {
    if (typeof globalThis.AGTranslateBridge !== 'function') throw Error('TRA Translator companion is disconnected. Submission blocked.');
    return globalThis.AGTranslateBridge(data);
  };
  const requestTranslate = async (
    value,
    direction,
    conversationId,
    signal,
    { trackLanguage = true, onReceipt, agentMeta, forceRetry = false, nonBlocking = false } = {}
  ) => {
    if (typeof value !== 'string' || !value.trim()) return { text: value, partialFallback: false, pending: false };
    if (signal?.aborted) throw Error('Translation cancelled.');
    const meta = typeof agentMeta === 'string' ? { model: agentMeta, effort: '', contextWindow: '' } : (agentMeta || {});
    const agentModel = meta.model || undefined;
    const payload = { action: 'translate', text: value, direction, conversationId, trackLanguage, receipt: Boolean(onReceipt || nonBlocking) };
    if (agentModel) payload.agentModel = agentModel;
    if (typeof meta.effort === 'string' && meta.effort) payload.agentEffort = meta.effort;
    if (typeof meta.contextWindow === 'string' && meta.contextWindow) payload.contextWindow = meta.contextWindow;
    if (forceRetry) payload.forceRetry = true;
    if (nonBlocking) payload.nonBlocking = true;
    const result = await bridge(payload);
    if (signal?.aborted) throw Error('Translation cancelled.');
    const translated = typeof result === 'string' ? result : result?.text;
    if (typeof translated !== 'string' || !translated.trim()) throw Error('Translator returned an empty response. Submission blocked.');
    if (direction === 'input') {
      const proseOnly = translated
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`[^`\r\n]+`/g, ' ')
        .replace(/<(?:[A-Za-z]:[\\/]|\/)[^>\n]+>/g, ' ')
        .replace(/(?:https?|file|plugin|codex-free|customization|sidecar|conversation):\/\/[^\s<>"'`)\]]+/gi, ' ')
        .replace(/\b[A-Za-z]:[\\/][^\s<>"'`)\]]+|(?<![A-Za-z0-9_:])(?:~\/|\/(?:Users|home|tmp|var|opt|etc|usr|mnt|Volumes|private|root|srv|Library|Applications|System)\/)[^\s<>"'`)\]]+/g, ' ');
      if (/[а-яёіїєґўәғқңөұүһ\u0370-\u03ff\u0530-\u058f\u0590-\u05ff\u0600-\u06ff\u0900-\u09ff\u0e00-\u0e7f\u10a0-\u10ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/i.test(proseOnly)) {
        throw Error('Translator returned non-English prose. Submission blocked; draft retained for retry.');
      }
    }
    if (result?.receipt && translated !== value) onReceipt?.(result.receipt);
    return { text: translated, partialFallback: Boolean(result?.partialFallback), pending: Boolean(result?.pending) };
  };
  const text = async (value, direction, conversationId, signal, trackLanguage = true, onReceipt, agentMeta, forceRetry = false) =>
    (await requestTranslate(value, direction, conversationId, signal, { trackLanguage, onReceipt, agentMeta, forceRetry })).text;
  const reportOutputError = error => { void bridge({ action: 'outputError', error: error.message }).catch(() => {}); };
  async function output(
    value,
    id,
    signal,
    { trackLanguage = true, onReceipt, annotateFailure = true, agentModel, agentMeta, onFailure, onSuccess, onPending, nonBlocking = false } = {}
  ) {
    try {
      const res = await requestTranslate(value, 'output', id, signal, { trackLanguage, onReceipt, agentMeta: agentMeta || agentModel, nonBlocking });
      if (res.pending) {
        onPending?.();
        return value;
      }
      if (res.partialFallback) {
        onFailure?.('Partial reply translation failed', true);
      } else {
        onSuccess?.();
      }
      return res.text;
    } catch (error) {
      if (signal?.aborted) throw error;
      reportOutputError(error);
      onFailure?.(error?.message || 'Translation failed', false);
      return annotateFailure ? value + '\n\n> TRA Translator: reply translation failed; original shown. Check the control panel.' : value;
    }
  }

  function reportNativeModels(rawConfigs) {
    try {
      const models = rawConfigs
        .filter(c => c && !c.disabled)
        .slice(0, 100)
        .map(c => ({
          label: String(c.label || '').trim().slice(0, 120),
          modelId: String(c.modelId || (c.modelOrAlias?.choice?.case === 'model' ? c.modelOrAlias.choice.value : c.modelOrAlias?.choice?.value) || c.label || '').trim().slice(0, 120),
          description: String(c.tagDescription || c.tagTitle || '').trim().slice(0, 240),
          contextWindows: Array.isArray(c.contextWindowOptions) ? c.contextWindowOptions.map(o => String(o?.name || '').trim()).filter(Boolean).slice(0, 8) : []
        }))
        .filter(m => m.label || m.modelId);
      if (!models.length) return;
      const sig = JSON.stringify(models);
      if (sig === lastModelsSig) return;
      lastModelsSig = sig;
      void bridge({ action: 'nativeModels', models }).catch(() => {});
    } catch {}
  }

  function applyPushedSettings(next) {
    if (!next || typeof next !== 'object') return;
    const prevEnabled = cachedSettings?.enabled;
    const prevIndicators = cachedSettings?.showIndicators;
    cachedSettings = {
      enabled: Boolean(next.enabled),
      showIndicators: Boolean(next.showIndicators),
      timeoutMs: next.timeoutMs,
      batchDisplay: Boolean(next.batchDisplay),
      pushSettings: Boolean(next.pushSettings)
    };
    if (typeof next.timeoutMs === 'number') globalThis.__AGT_SET_TIMEOUT__?.(next.timeoutMs);
    if (prevEnabled !== cachedSettings.enabled || prevIndicators !== cachedSettings.showIndicators) {
      settingsEpoch++;
      anyCache = new WeakMap();
      if (prevEnabled === true && cachedSettings.enabled === false) {
        pendingInputs.length = 0;
        globalThis.AGTranslateFooters?.clear?.();
      }
    }
  }

  async function getSettings() {
    if (detached) return null;
    if (cachedSettings?.pushSettings) return cachedSettings;
    const s = await bridge({ action: 'settings' });
    if (typeof s?.timeoutMs === 'number') globalThis.__AGT_SET_TIMEOUT__?.(s.timeoutMs);
    if (s?.pushSettings) applyPushedSettings(s);
    return s;
  }

  function readUrlConversationId() {
    try {
      const pathname = globalThis.location?.pathname || '';
      const match = /\/c\/([a-zA-Z0-9_-]+)/.exec(pathname);
      return match ? match[1] : '';
    } catch { return ''; }
  }

  function syncActiveConversation(fallbackId) {
    if (detached) return;
    const nextId = (readUrlConversationId() || fallbackId || '').trim();
    if (!nextId || nextId === activeConvId) return;
    activeConvId = nextId;
    if (cachedSettings?.batchDisplay) {
      void bridge({ action: 'activeConversation', conversationId: activeConvId }).catch(() => {});
    }
  }

  function syncActiveModel() {
    if (detached) return;
    if (globalThis.document?.hidden === true) return;
    try {
      const { model, effort, contextWindow } = readTriggerMeta();
      if (!model || isPlaceholderModel(model)) return;
      const sig = JSON.stringify([model, effort, contextWindow]);
      if (sig === lastActiveSig) return;
      lastActiveSig = sig;
      void bridge({ action: 'activeModel', model, effort, contextWindow }).catch(() => {});
    } catch {}
  }

  function scheduleActiveModelSync() {
    if (detached) return;
    if (activeTimer) clearTimeout(activeTimer);
    activeTimer = setTimeout(() => {
      activeTimer = null;
      syncActiveModel();
    }, 300);
  }

  const itemTexts = items => (items || []).filter(item => item.chunk?.case === 'text').map(item => item.chunk.value);
  const note = (value, id, receipt) => globalThis.AGTranslateFooters?.note(value, id, receipt);
  const removePending = submission => {
    const index = pendingInputs.indexOf(submission);
    if (index >= 0) pendingInputs.splice(index, 1);
  };
  async function translateArgumentValues(argValues, id, signal, agentMeta, trackLanguage) {
    if (!argValues || typeof argValues !== 'object') return;
    for (const [k, v] of Object.entries(argValues)) {
      if (typeof v === 'string' && v.trim()) {
        argValues[k] = await text(v, 'input', id, signal, trackLanguage, undefined, agentMeta);
      }
    }
  }
  async function translateItems(items, id, signal, { receipts, agentMeta, trackLanguage = true } = {}) {
    for (const item of items) {
      if (item.chunk?.case === 'text') {
        item.chunk.value = await text(item.chunk.value, 'input', id, signal, trackLanguage, receipts && (receipt => receipts.push(receipt)), agentMeta);
      } else if (isProseTextBlock(item)) {
        const tb = item.chunk.value.scopeItem.value;
        tb.content = await text(tb.content, 'input', id, signal, false, undefined, agentMeta);
      } else if (item.chunk?.case === 'item' && item.chunk.value?.scopeItem?.case === 'slashCommand') {
        await translateArgumentValues(item.chunk.value.scopeItem.value?.argumentValues, id, signal, agentMeta, trackLanguage);
      } else if (item.chunk?.case === 'item' && item.chunk.value?.scopeItem?.case === 'mcpPrompt') {
        const mp = item.chunk.value.scopeItem.value;
        await translateArgumentValues(mp?.argumentValues, id, signal, agentMeta, false);
        for (const msg of mp?.messages || []) {
          if (typeof msg?.content === 'string' && msg.content.trim()) {
            msg.content = await text(msg.content, 'input', id, signal, false, undefined, agentMeta);
          } else if (typeof msg?.content?.text === 'string' && msg.content.text.trim()) {
            msg.content.text = await text(msg.content.text, 'input', id, signal, false, undefined, agentMeta);
          }
        }
      } else if (item.chunk?.case !== 'item' && (typeof item.chunk?.value === 'string' || !item.chunk?.case)) {
        throw Error('Unsupported Antigravity message item. Submission blocked.');
      }
    }
  }
  async function translateComments(next, id, signal, agentMeta) {
    for (const comment of next.artifactComments || []) {
      if (typeof comment?.comment !== 'string') throw Error('Unsupported comment schema. Submission blocked.');
      comment.comment = await text(comment.comment, 'input', id, signal, true, undefined, agentMeta);
    }
    for (const [key, nestedKey] of [['fileDiffComments', 'diffCommentInfos'], ['fileComments', 'fileCommentInfos']]) {
      for (const entry of next[key] || []) {
        if (Array.isArray(entry?.[nestedKey])) {
          for (const info of entry[nestedKey]) {
            if (typeof info?.comment !== 'string') throw Error('Unsupported comment schema. Submission blocked.');
            info.comment = await text(info.comment, 'input', id, signal, true, undefined, agentMeta);
          }
        } else if (typeof entry?.comment === 'string') {
          entry.comment = await text(entry.comment, 'input', id, signal, true, undefined, agentMeta);
        } else {
          throw Error('Unsupported comment schema. Submission blocked.');
        }
      }
    }
  }
  async function message(request, signal, receipts) {
    const next = structuredClone(request);
    const id = conversationKey(next);
    const agentMeta = detectAgentMeta(next);
    const hasItems = Array.isArray(next.items);
    const hasMessageText = typeof next.messageText === 'string';
    if (!id || (!hasItems && !hasMessageText)) throw Error('Unsupported Antigravity message schema. Submission blocked.');
    if (hasItems) await translateItems(next.items, id, signal, { receipts, agentMeta, trackLanguage: true });
    if (hasMessageText && next.messageText.trim()) {
      next.messageText = await text(next.messageText, 'input', id, signal, true, receipts && (receipt => receipts.push(receipt)), agentMeta);
    }
    await translateComments(next, id, signal, agentMeta);
    if (next.additionalSteps?.length || next.plannerResponse) throw Error('Injected/replayed steps are not supported while translation is enabled.');
    return next;
  }

  async function question(entry, direction, id, signal, agentMeta) {
    const translate = (value, trackLanguage) => direction === 'output'
      ? output(value, id, signal, { trackLanguage, annotateFailure: false, agentMeta })
      : text(value, 'input', id, signal, trackLanguage, undefined, agentMeta);
    const tasks = [];
    if (typeof entry.question === 'string') {
      tasks.push(translate(entry.question, false).then(v => { entry.question = v; }));
    }
    for (const option of entry.options || []) {
      for (const key of ['text', 'label', 'description']) {
        if (typeof option[key] === 'string') {
          tasks.push(translate(option[key], false).then(v => { option[key] = v; }));
        }
      }
    }
    if (typeof entry.writeInResponse === 'string') {
      tasks.push(translate(entry.writeInResponse, true).then(v => { entry.writeInResponse = v; }));
    }
    if (tasks.length) await Promise.all(tasks);
  }

  const INTERACTION_PROSE_KEY_RE = /(?:comment|reason|feedback|instructions?|message|note|text|prompt|reply|answer|resolution|body|description|content|title|summary|memory)$/i;
  const ADAPTER_NON_LATIN_RE = /[а-яёіїєґўәғқңөұүһ\u0370-\u03ff\u0530-\u058f\u0590-\u05ff\u0600-\u06ff\u0900-\u09ff\u0e00-\u0e7f\u10a0-\u10ff\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/i;
  async function translateInteractionProseFields(node, id, signal, agentMeta, { trackLanguage = true, depth = 0 } = {}) {
    if (!node || typeof node !== 'object' || node instanceof Uint8Array || depth > 8) return;
    if (Array.isArray(node)) {
      for (const el of node) await translateInteractionProseFields(el, id, signal, agentMeta, { trackLanguage, depth: depth + 1 });
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === 'updateMask') continue;
      if (k === 'items' && Array.isArray(v) && v.some(it => it && typeof it === 'object' && it.chunk)) {
        await translateItems(v, id, signal, { agentMeta, trackLanguage });
      } else if (typeof v === 'string' && v.trim() && INTERACTION_PROSE_KEY_RE.test(k) && ADAPTER_NON_LATIN_RE.test(v)) {
        node[k] = await text(v, 'input', id, signal, trackLanguage, undefined, agentMeta);
      } else if (v && typeof v === 'object') {
        await translateInteractionProseFields(v, id, signal, agentMeta, { trackLanguage, depth: depth + 1 });
      }
    }
  }

  async function outgoing(method, req, signal, receipts) {
    if (blockedCalls.has(method)) throw Error(`TRA Translator cannot guarantee text interception for ${method}. Turn translation off to use this action.`);
    if (method === 'sendUserCascadeMessage') return message(req, signal, receipts);
    if (method === 'startCascade' && !req?.items?.length && !req?.initialPrompt && !req?.title) return req;
    if (method === 'forkConversation' && !req?.items?.length) return req;
    if ((method === 'createMagicProject' || method === 'generateEnvironmentName' || method === 'createWorktree' || method === 'createCitcWorkspace') && !req?.items?.length) return req;
    const next = structuredClone(req);
    const agentMeta = detectAgentMeta(next);
    if (method === 'startBattleMode') {
      const battleId = conversationKey(next) || next.sourceConversationId || 'default';
      if (next.request) next.request = await message(next.request, signal);
      if (next.requests) next.requests = await Promise.all(next.requests.map(r => message(r, signal)));
      if (Array.isArray(next.items) && next.items.length > 0) await translateItems(next.items, battleId, signal, { agentMeta, trackLanguage: true });
      for (const arm of next.arms || []) {
        if (Array.isArray(arm?.items)) await translateItems(arm.items, battleId, signal, { agentMeta, trackLanguage: true });
        if (typeof arm?.messageText === 'string' && arm.messageText.trim()) {
          arm.messageText = await text(arm.messageText, 'input', battleId, signal, true, undefined, agentMeta);
        }
      }
    } else if (method === 'detectBattleModeAutoTrigger' && next.userMessage) next.userMessage = await message(next.userMessage, signal);
    else if (method === 'handleCascadeUserInteraction') {
      const cid = conversationKey(next);
      const value = next.interaction?.interaction;
      if (value?.case === 'askQuestion') for (const entry of value.value.responses || []) await question(entry, 'input', cid, signal, agentMeta);
      else if (value?.case === 'permission' && typeof value.value?.userDenyInstruction === 'string' && value.value.userDenyInstruction.trim()) {
        value.value.userDenyInstruction = await text(value.value.userDenyInstruction, 'input', cid, signal, true, undefined, agentMeta);
      } else if (value?.case === 'taskResolution' && typeof value.value?.resolution === 'string' && value.value.resolution.trim()) {
        value.value.resolution = await text(value.value.resolution, 'input', cid, signal, true, undefined, agentMeta);
      } else if (value?.value && typeof value.value === 'object') {
        await translateInteractionProseFields(value.value, cid, signal, agentMeta);
      }
      // Exact permission/tool enums and IDs remain untouched while any user-authored non-Latin prose fields are translated.
    } else if (method === 'startCascade') {
      const cid = conversationKey(next) || next.projectId || 'default';
      if (Array.isArray(next.items) && next.items.length > 0) await translateItems(next.items, cid, signal, { agentMeta, trackLanguage: true });
      if (typeof next.initialPrompt === 'string' && next.initialPrompt.trim()) next.initialPrompt = await text(next.initialPrompt, 'input', cid, signal, true, undefined, agentMeta);
      if (typeof next.title === 'string' && next.title.trim()) next.title = await text(next.title, 'input', cid, signal, false, undefined, agentMeta);
    } else if (method === 'forkConversation') {
      const cid = conversationKey(next) || next.sourceConversationId || next.sourceCascadeId || 'default';
      if (Array.isArray(next.items) && next.items.length > 0) await translateItems(next.items, cid, signal, { agentMeta, trackLanguage: true });
    } else if (method === 'createMagicProject' || method === 'generateEnvironmentName' || method === 'createWorktree' || method === 'createCitcWorkspace') {
      const cid = conversationKey(next) || next.projectId || 'default';
      if (Array.isArray(next.items) && next.items.length > 0) await translateItems(next.items, cid, signal, { agentMeta, trackLanguage: false });
    } else if (method === 'createAgentRemoteSession') {
      const cid = next.sessionId || next.agentId || 'default';
      if (typeof next.initialMessageBody === 'string' && next.initialMessageBody.trim()) next.initialMessageBody = await text(next.initialMessageBody, 'input', cid, signal, true, undefined, agentMeta);
      if (typeof next.title === 'string' && next.title.trim()) next.title = await text(next.title, 'input', cid, signal, false, undefined, agentMeta);
    } else if (method === 'appendAgentRemoteSessionMessage') {
      const cid = next.sessionId || next.authorConversationId || next.agentId || 'default';
      if (typeof next.body === 'string' && next.body.trim()) next.body = await text(next.body, 'input', cid, signal, true, undefined, agentMeta);
    } else if (method === 'handleStreamingCommand') {
      const cid = conversationKey(next) || 'default';
      if (typeof next.commandText === 'string' && next.commandText.trim()) next.commandText = await text(next.commandText, 'input', cid, signal, false, undefined, agentMeta);
    } else if (method === 'getInputCompletion') {
      next.content = await text(next.content, 'input', conversationKey(next), signal, true, undefined, agentMeta);
      next.cursor = next.content.length;
    } else if (method === 'sendAgentMessage') {
      next.content = await text(next.content, 'input', next.senderId || next.recipient, signal, true, undefined, agentMeta);
      if (next.displayTitle) next.displayTitle = await text(next.displayTitle, 'input', next.senderId || next.recipient, signal, true, undefined, agentMeta);
    } else if (method === 'createTrigger' || method === 'updateTrigger') {
      const cid = next.trigger?.triggerId || next.projectId || 'trigger';
      if (next.trigger && typeof next.trigger === 'object') {
        await translateInteractionProseFields(next.trigger, cid, signal, agentMeta, { trackLanguage: false });
      }
    } else if (method === 'putNativeMemory') {
      const cid = conversationKey(next) || next.memoryId || 'memory';
      await translateInteractionProseFields(next, cid, signal, agentMeta, { trackLanguage: false });
    }
    return next;
  }

  function childWalkLoc(copy, key, streamCtx, streamLoc) {
    if (!streamCtx) return undefined;
    if (key === 'mainTrajectoryUpdate') return { subKey: '__main__' };
    if (key === 'steps' && streamLoc?.subKey && Array.isArray(copy.indices)) return streamLoc;
    return streamLoc;
  }

  async function display(value, id, signal, settings = {}, agentMeta, streamCtx, streamLoc) {
    if (!value || typeof value !== 'object' || value instanceof Uint8Array) return;
    if (value.$typeName === 'google.protobuf.Any' && /\/gemini_coder\.Step$/.test(value.typeUrl || '')) {
      const codec = globalThis.AGTranslateStepCodec;
      if (!codec) throw Error('Step decoder is unavailable.');
      const step = codec.decode(value.value);
      await display(step, id, signal, settings, agentMeta, streamCtx, streamLoc);
      value.value = codec.encode(step);
      return;
    }
    if (value.step && typeof value.step.case === 'string') {
      const step = value.step;
      const footers = globalThis.AGTranslateFooters;
      const useNonBlocking = typeof footers?.notePending === 'function';
      const buildLoc = fieldPath => (
        streamCtx && streamLoc && streamLoc.stepIndex !== undefined
          ? { subKey: streamLoc.subKey, stepIndex: streamLoc.stepIndex, fieldPath, fieldId: fieldPathId(fieldPath) }
          : null
      );
      const makeRetry = (rawText, fieldPath) =>
        makeNativeRetry(streamCtx, buildLoc(fieldPath), value, id, rawText, agentMeta, settings.showIndicators === true);
      const makePending = (rawText, fieldPath) => () => footers?.notePending?.(value, id, {
        originalText: rawText,
        awaitTranslation: async () => {
          const res = await requestTranslate(rawText, 'output', id, undefined, {
            trackLanguage: true,
            onReceipt: settings.showIndicators === true ? receipt => note(value, id, receipt) : undefined,
            agentMeta
          });
          const loc = buildLoc(fieldPath);
          if (streamCtx && loc && res?.text && res.text !== rawText && emitNativeStepUpdate(streamCtx, loc, rawText, res.text)) {
            return { ...res, appliedNatively: true };
          }
          return res;
        },
        retry: makeRetry(rawText, fieldPath)
      });
      if (step.case === 'plannerResponse') {
        const indicatorKey = step.value.modifiedResponse ? 'modifiedResponse' : 'response';
        const tasks = [];
        for (const key of ['response', 'modifiedResponse']) {
          if (typeof step.value[key] === 'string' && step.value[key]) {
            if ([1, 2, 8, 11].includes(value.status)) {
              step.value[key] = '';
              continue;
            }
            const rawVal = step.value[key];
            const isPrimary = key === indicatorKey;
            const fieldPath = { type: 'plannerResponse', prop: key };
            const onReceipt = isPrimary && settings.showIndicators === true ? receipt => note(value, id, receipt) : undefined;
            const onFailure = isPrimary
              ? (reason, partial) => footers?.noteFailure?.(value, id, {
                  originalText: rawVal, reason, partial, retry: makeRetry(rawVal, fieldPath)
                })
              : undefined;
            const onSuccess = isPrimary ? () => footers?.clearFailure?.(value, id) : undefined;
            const onPending = isPrimary && useNonBlocking ? makePending(rawVal, fieldPath) : undefined;
            tasks.push(output(rawVal, id, signal, { onReceipt, agentMeta, onFailure, onSuccess, onPending, nonBlocking: useNonBlocking }).then(res => {
              step.value[key] = res;
              if (res !== rawVal) recordAppliedTranslation(streamCtx, buildLoc(fieldPath), rawVal, res);
            }));
          }
        }
        if (tasks.length) await Promise.all(tasks);
      } else if (step.case === 'notifyUser') {
        const rawContent = step.value.notificationContent;
        const fieldPath = { type: 'notifyUser' };
        const onReceipt = settings.showIndicators === true ? receipt => note(value, id, receipt) : undefined;
        const onFailure = typeof rawContent === 'string' && rawContent.trim()
          ? (reason, partial) => footers?.noteFailure?.(value, id, {
              originalText: rawContent, reason, partial, retry: makeRetry(rawContent, fieldPath)
            })
          : undefined;
        const onSuccess = () => footers?.clearFailure?.(value, id);
        const onPending = useNonBlocking && typeof rawContent === 'string' && rawContent.trim() ? makePending(rawContent, fieldPath) : undefined;
        const translated = await output(rawContent, id, signal, { onReceipt, agentMeta, onFailure, onSuccess, onPending, nonBlocking: useNonBlocking });
        step.value.notificationContent = translated;
        if (translated !== rawContent) recordAppliedTranslation(streamCtx, buildLoc(fieldPath), rawContent, translated);
      } else if (step.case === 'askQuestion') {
        const qs = step.value.questions || [];
        if (qs.length) await Promise.all(qs.map(entry => question(entry, 'output', id, signal, agentMeta)));
      } else if (step.case === 'userInput') {
        const created = value.metadata?.createdAt;
        if (settings.showIndicators && created && pendingInputs.length) {
          const time = Number(created.seconds) * 1000 + (created.nanos || 0) / 1e6;
          const texts = JSON.stringify(itemTexts(step.value.items || []));
          const matches = pendingInputs.filter(p => p.id === id && p.texts === texts && time >= p.started && time - p.started < 600000);
          if (matches.length >= 1) {
            removePending(matches[0]);
            note(value, id, matches[0].receipt);
          }
        }
        const itemTasks = [];
        for (const item of step.value.items || []) {
          if (item.chunk?.case === 'text') {
            itemTasks.push(bridge({ action: 'displayUser', text: item.chunk.value, conversationId: id }).then(v => { item.chunk.value = v; }));
          } else if (isProseTextBlock(item)) {
            const tb = item.chunk.value.scopeItem.value;
            itemTasks.push(bridge({ action: 'displayUser', text: tb.content, conversationId: id }).then(v => { tb.content = v; }));
          }
        }
        if (itemTasks.length) await Promise.all(itemTasks);
      }
      // Tool arguments, tool output, reasoning signatures and permission state stay untouched.
      return;
    }
    const childTasks = [];
    for (const [key, child] of Object.entries(value)) {
      if (streamCtx && key === 'subtrajectoryUpdates' && child && typeof child === 'object') {
        for (const [subId, subVal] of Object.entries(child)) {
          if (subVal && typeof subVal === 'object') {
            childTasks.push(display(subVal, id, signal, settings, agentMeta, streamCtx, { subKey: `sub:${subId}` }));
          }
        }
        continue;
      }
      const nextLoc = childWalkLoc(value, key, streamCtx, streamLoc);
      if (Array.isArray(child)) {
        const isIndexedSteps = Boolean(streamCtx && key === 'steps' && nextLoc?.subKey && Array.isArray(value.indices));
        for (let i = 0; i < child.length; i++) {
          const item = child[i];
          if (item && typeof item === 'object') {
            const itemLoc = isIndexedSteps && typeof value.indices[i] === 'number'
              ? { subKey: nextLoc.subKey, stepIndex: value.indices[i] }
              : nextLoc;
            childTasks.push(display(item, id, signal, settings, agentMeta, streamCtx, itemLoc));
          }
        }
      } else if (child && typeof child === 'object') {
        childTasks.push(display(child, id, signal, settings, agentMeta, streamCtx, nextLoc));
      }
    }
    if (childTasks.length) await Promise.all(childTasks);
  }

  async function displayCopy(value, id, signal, settings, agentMeta, streamCtx) {
    try {
      if (settings?.batchDisplay === true) {
        return await displayBatchCopy(value, id, signal, settings, agentMeta, streamCtx);
      }
      const copy = structuredClone(value);
      await display(copy, id, signal, settings, agentMeta, streamCtx, undefined);
      return copy;
    } catch (error) {
      if (signal?.aborted) throw error;
      reportOutputError(error);
      return value;
    }
  }

  function matchPendingInputReceipt(value, id, settings) {
    const created = value.metadata?.createdAt;
    if (!settings?.showIndicators || !created || !pendingInputs.length) return;
    const time = Number(created.seconds) * 1000 + (created.nanos || 0) / 1e6;
    const texts = JSON.stringify(itemTexts(value.step?.value?.items || []));
    const matches = pendingInputs.filter(p => p.id === id && p.texts === texts && time >= p.started && time - p.started < 600000);
    if (matches.length >= 1) {
      removePending(matches[0]);
      note(value, id, matches[0].receipt);
    }
  }

  function collectBatchFromStep(node, id, settings, targets, anyRecord, streamCtx, streamLoc) {
    const step = node.step;
    const footers = globalThis.AGTranslateFooters;
    const hasStreamLoc = Boolean(streamCtx && streamLoc && streamLoc.stepIndex !== undefined);
    const addOut = (rawText, trackLanguage, isPrimary, fieldPath, apply) => {
      if (typeof rawText !== 'string' || !rawText) return;
      const fieldId = fieldPathId(fieldPath);
      const footerKey = isPrimary ? footers?.stepKey?.(node, id, rawText) : null;
      const fallbackStreamKey = hasStreamLoc ? makeStreamFieldKey(streamCtx, streamLoc.subKey, streamLoc.stepIndex, fieldId) : undefined;
      const stepKey = isPrimary
        ? ((footerKey && footerKey.length <= 200) ? footerKey : fallbackStreamKey)
        : fallbackStreamKey;
      const loc = hasStreamLoc ? { subKey: streamLoc.subKey, stepIndex: streamLoc.stepIndex, fieldPath, fieldId } : null;
      const idx = targets.length;
      targets.push({ kind: 'output', text: rawText, trackLanguage, isPrimary, stepNode: node, stepKey, streamLoc: loc, apply });
      anyRecord?.indices.push(idx);
    };
    if (step.case === 'plannerResponse') {
      const indicatorKey = step.value.modifiedResponse ? 'modifiedResponse' : 'response';
      for (const key of ['response', 'modifiedResponse']) {
        if (typeof step.value[key] === 'string' && step.value[key]) {
          if ([1, 2, 8, 11].includes(node.status)) { step.value[key] = ''; continue; }
          addOut(step.value[key], true, key === indicatorKey, { type: 'plannerResponse', prop: key }, res => { step.value[key] = res; });
        }
      }
    } else if (step.case === 'notifyUser') {
      addOut(step.value.notificationContent, true, true, { type: 'notifyUser' }, res => { step.value.notificationContent = res; });
    } else if (step.case === 'askQuestion') {
      const qs = step.value.questions || [];
      for (let qIdx = 0; qIdx < qs.length; qIdx++) {
        const entry = qs[qIdx];
        if (typeof entry.question === 'string') {
          addOut(entry.question, false, false, { type: 'askQuestion.question', qIdx }, v => { entry.question = v; });
        }
        const opts = entry.options || [];
        for (let oIdx = 0; oIdx < opts.length; oIdx++) {
          const option = opts[oIdx];
          for (const key of ['text', 'label', 'description']) {
            if (typeof option[key] === 'string') {
              addOut(option[key], false, false, { type: 'askQuestion.option', qIdx, oIdx, prop: key }, v => { option[key] = v; });
            }
          }
        }
        if (typeof entry.writeInResponse === 'string') {
          addOut(entry.writeInResponse, true, false, { type: 'askQuestion.writeIn', qIdx }, v => { entry.writeInResponse = v; });
        }
      }
    } else if (step.case === 'userInput') {
      matchPendingInputReceipt(node, id, settings);
      for (const item of step.value.items || []) {
        if (item.chunk?.case === 'text') {
          const idx = targets.length;
          targets.push({ kind: 'user', text: item.chunk.value, apply: v => { item.chunk.value = v; } });
          anyRecord?.indices.push(idx);
        } else if (isProseTextBlock(item)) {
          const tb = item.chunk.value.scopeItem.value;
          const idx = targets.length;
          targets.push({ kind: 'user', text: tb.content, apply: v => { tb.content = v; } });
          anyRecord?.indices.push(idx);
        }
      }
    }
  }

  function collectBatchTargets(orig, copy, id, settings, targets, decodedAnys, anyRecord, streamCtx, streamLoc) {
    if (!copy || typeof copy !== 'object' || copy instanceof Uint8Array) return;
    if (copy.$typeName === 'google.protobuf.Any' && /\/gemini_coder\.Step$/.test(copy.typeUrl || '')) {
      const origBytes = orig?.value;
      const cachedAny = origBytes instanceof Uint8Array ? anyCache.get(origBytes) : undefined;
      if (cachedAny && cachedAny.epoch === settingsEpoch && !cachedAny.hasPending) {
        copy.value = cachedAny.encoded;
        return;
      }
      const codec = globalThis.AGTranslateStepCodec;
      if (!codec) throw Error('Step decoder is unavailable.');
      const step = codec.decode(copy.value);
      const nextAny = { origBytes, anyNode: copy, step, codec, indices: [] };
      decodedAnys.push(nextAny);
      collectBatchTargets(step, step, id, settings, targets, decodedAnys, nextAny, streamCtx, streamLoc);
      return;
    }
    if (copy.step && typeof copy.step.case === 'string') {
      collectBatchFromStep(copy, id, settings, targets, anyRecord, streamCtx, streamLoc);
      return;
    }
    for (const key of Object.keys(copy)) {
      if (SKIP_WALK_KEYS.has(key)) continue;
      const childCopy = copy[key];
      const childOrig = orig && typeof orig === 'object' ? orig[key] : undefined;
      if (streamCtx && key === 'subtrajectoryUpdates' && childCopy && typeof childCopy === 'object') {
        for (const [subId, subVal] of Object.entries(childCopy)) {
          if (subVal && typeof subVal === 'object') {
            collectBatchTargets(
              childOrig && typeof childOrig === 'object' ? childOrig[subId] : undefined,
              subVal, id, settings, targets, decodedAnys, anyRecord, streamCtx, { subKey: `sub:${subId}` }
            );
          }
        }
        continue;
      }
      const nextLoc = childWalkLoc(copy, key, streamCtx, streamLoc);
      if (Array.isArray(childCopy)) {
        const isIndexedSteps = Boolean(streamCtx && key === 'steps' && nextLoc?.subKey && Array.isArray(copy.indices));
        for (let i = 0; i < childCopy.length; i++) {
          const itemCopy = childCopy[i];
          if (itemCopy && typeof itemCopy === 'object') {
            const itemLoc = isIndexedSteps && typeof copy.indices[i] === 'number'
              ? { subKey: nextLoc.subKey, stepIndex: copy.indices[i] }
              : nextLoc;
            collectBatchTargets(
              Array.isArray(childOrig) ? childOrig[i] : undefined,
              itemCopy, id, settings, targets, decodedAnys, anyRecord, streamCtx, itemLoc
            );
          }
        }
      } else if (childCopy && typeof childCopy === 'object') {
        collectBatchTargets(childOrig, childCopy, id, settings, targets, decodedAnys, anyRecord, streamCtx, nextLoc);
      }
    }
  }

  async function displayBatchCopy(value, id, signal, settings, agentMeta, streamCtx) {
    const copy = structuredClone(value);
    const targets = [];
    const decodedAnys = [];
    collectBatchTargets(value, copy, id, settings, targets, decodedAnys, undefined, streamCtx, undefined);
    if (targets.length === 0) return copy;
    if (signal?.aborted) throw Error('Translation cancelled.');
    const activeConversationId = readUrlConversationId() || activeConvId || id || '';
    const results = new Array(targets.length);
    for (let offset = 0; offset < targets.length; offset += BATCH_SLICE_LIMIT) {
      const slice = targets.slice(offset, offset + BATCH_SLICE_LIMIT).map((t, j) => ({
        id: String(offset + j),
        kind: t.kind,
        text: t.text,
        conversationId: id,
        ...(t.trackLanguage !== undefined ? { trackLanguage: t.trackLanguage } : {}),
        ...(t.kind === 'output' && agentMeta?.model ? { agentModel: agentMeta.model } : {}),
        ...(t.kind === 'output' && agentMeta?.effort ? { agentEffort: agentMeta.effort } : {}),
        ...(t.stepKey ? { stepKey: t.stepKey } : {})
      }));
      const res = await bridge({ action: 'resolveDisplayBatch', activeConversationId, items: slice });
      if (signal?.aborted) throw Error('Translation cancelled.');
      for (const r of res?.results || []) {
        const idx = Number(r.id);
        if (Number.isInteger(idx) && idx >= 0 && idx < targets.length) results[idx] = r;
      }
    }
    const footers = globalThis.AGTranslateFooters;
    const targetStates = targets.map((t, i) => {
      const r = results[i];
      if (!r) return { mutated: false, pending: false };
      const retry = makeNativeRetry(streamCtx, t.streamLoc, t.stepNode, id, t.text, agentMeta, settings.showIndicators === true);
      if (r.status === 'hit' && typeof r.text === 'string') {
        const mutated = r.text !== t.text;
        t.apply(r.text);
        if (mutated) recordAppliedTranslation(streamCtx, t.streamLoc, t.text, r.text);
        if (t.isPrimary) {
          footers?.clearFailure?.(t.stepNode, id);
          if (settings.showIndicators === true && r.receipt && mutated) note(t.stepNode, id, r.receipt);
        }
        return { mutated, pending: false };
      }
      if (r.status === 'pending') {
        if (streamCtx && !streamCtx.closed && t.streamLoc && t.stepKey) {
          streamCtx.pendingByKey.set(t.stepKey, {
            loc: t.streamLoc,
            originalText: t.text,
            stepNode: t.stepNode,
            convId: id,
            isPrimary: t.isPrimary,
            showIndicators: settings.showIndicators === true,
            retry
          });
          if (streamCtx.pendingByKey.size > 500) streamCtx.pendingByKey.delete(streamCtx.pendingByKey.keys().next().value);
        }
        if (t.isPrimary && typeof footers?.notePendingPush === 'function') {
          footers.notePendingPush(t.stepNode, id, {
            stepKey: t.stepKey,
            originalText: t.text,
            showIndicators: settings.showIndicators === true,
            retry
          });
        }
        return { mutated: false, pending: true };
      }
      if (r.status === 'failed') {
        if (t.isPrimary) {
          footers?.noteFailure?.(t.stepNode, id, {
            originalText: t.text,
            reason: r.reason || 'Translation failed',
            partial: Boolean(r.partial),
            retry
          });
        }
        return { mutated: false, pending: true };
      }
      if (t.isPrimary && t.kind === 'output') footers?.clearFailure?.(t.stepNode, id);
      return { mutated: false, pending: false };
    });
    for (const anyRec of decodedAnys) {
      let mutated = false;
      let hasPending = false;
      for (const idx of anyRec.indices) {
        if (targetStates[idx]?.mutated) mutated = true;
        if (targetStates[idx]?.pending) hasPending = true;
      }
      if (mutated) anyRec.anyNode.value = anyRec.codec.encode(anyRec.step);
      if (!hasPending && anyRec.origBytes instanceof Uint8Array) {
        anyCache.set(anyRec.origBytes, { epoch: settingsEpoch, encoded: anyRec.anyNode.value, hasPending: false });
      }
    }
    return copy;
  }

  function wrapClient(client) {
    if (wrapped.has(client)) return wrapped.get(client);
    const proxy = {};
    for (const [name, fn] of Object.entries(client)) {
      if (typeof fn !== 'function') { proxy[name] = fn; continue; }
      observedMethods[name] = true;
      if (blockedCalls.has(name) && (streamingBlockedCalls.has(name) || isAsyncGenerator(fn))) {
        proxy[name] = async function* (req, options) {
          const settings = detached ? null : await getSettings();
          if (settings?.enabled) await outgoing(name, req, options?.signal);
          yield* fn.call(client, req, options);
        };
      } else if (name === 'handleStreamingCommand') {
        proxy[name] = async function* (req, options) {
          const settings = detached ? null : await getSettings();
          const next = settings?.enabled && typeof req?.commandText === 'string' && req.commandText.trim()
            ? await outgoing(name, req, options?.signal)
            : req;
          yield* fn.call(client, next, options);
        };
      } else if (chatStreams.has(name)) {
        const processStreamEvent = async (event, req, options, streamCtx) => {
          const settings = detached ? null : await getSettings().catch(error => { reportOutputError(error); return null; });
          if (!settings?.enabled) return event;
          const convId = conversationKey(req) || event.update?.conversationId;
          syncActiveConversation();
          const agentMeta = detectAgentMeta(req);
          const agentModel = agentMeta.model || undefined;
          if (event.update?.costSummary) {
            void bridge({
              action: 'usage',
              conversationId: event.update.conversationId || convId,
              model: agentModel,
              ...(agentMeta.effort ? { effort: agentMeta.effort } : {}),
              ...(agentMeta.contextWindow ? { contextWindow: agentMeta.contextWindow } : {}),
              summary: JSON.parse(JSON.stringify(event.update.costSummary, (_k, v) => typeof v === 'bigint' ? v.toString() : v))
            }).catch(reportOutputError);
          }
          const genCalls = extractGeneratorCalls(event, agentModel);
          if (genCalls.length) {
            void bridge({ action: 'generatorUsage', conversationId: convId, calls: genCalls }).catch(reportOutputError);
          }
          return displayCopy(event, convId, options?.signal, settings, agentMeta, streamCtx);
        };
        proxy[name] = async function* (req, options) {
          const iter = fn.call(client, req, options)[Symbol.asyncIterator]();
          const queue = [];
          let producerDone = false;
          let producerError = null;
          let closed = false;
          let producerWake = null;
          let consumerWake = null;
          const wakeProducer = () => { const w = producerWake; producerWake = null; w?.(); };
          const wakeConsumer = () => { const w = consumerWake; consumerWake = null; w?.(); };
          const streamCtx = {
            streamId: nextStreamId++,
            convId: conversationKey(req) || '',
            closed: false,
            eventTypeName: '',
            lastUpdateShell: null,
            trajs: new Map(),
            subIdToNum: new Map([['__main__', 0]]),
            pendingByKey: new Map(),
            enqueueSynthetic(event) {
              if (streamCtx.closed || closed || producerDone) return false;
              queue.push(Promise.resolve(event));
              wakeConsumer();
              return true;
            }
          };
          const closeStream = () => {
            if (streamCtx.closed) return;
            streamCtx.closed = true;
            activeStreams.delete(streamCtx);
            streamCtx.pendingByKey.clear();
            streamCtx.trajs.clear();
          };
          activeStreams.add(streamCtx);
          const producer = (async () => {
            try {
              while (!closed) {
                while (!closed && queue.length >= 32) await new Promise(r => { producerWake = r; });
                if (closed) break;
                const step = await iter.next();
                if (step.done) break;
                recordStreamMeta(streamCtx, step.value);
                const task = processStreamEvent(step.value, req, options, streamCtx);
                void task.catch(() => {});
                queue.push(task);
                wakeConsumer();
              }
            } catch (err) {
              producerError = err;
            } finally {
              producerDone = true;
              closeStream();
              wakeConsumer();
            }
          })();
          try {
            while (!producerDone || queue.length > 0) {
              if (queue.length === 0) {
                await new Promise(r => { consumerWake = r; });
                continue;
              }
              const nextTask = queue.shift();
              wakeProducer();
              yield await nextTask;
            }
            if (producerError) throw producerError;
          } finally {
            closed = true;
            closeStream();
            wakeProducer();
            wakeConsumer();
            if (!producerDone) void iter.return?.().catch(() => {});
          }
        };
      } else if (chatCalls.has(name) || blockedCalls.has(name)) {
        proxy[name] = async (req, options) => {
          if (detached) return fn.call(client, req, options);
          const settings = await getSettings();
          if (!settings?.enabled) return fn.call(client, req, options);
          const id = conversationKey(req);
          if (name === 'sendUserCascadeMessage' || name.startsWith('getCascadeTrajectory') || name === 'getTrajectoryTurns') {
            syncActiveConversation(id);
          }
          const receipts = name === 'sendUserCascadeMessage' && settings.showIndicators ? [] : null;
          const next = await outgoing(name, req, options?.signal, receipts);
          const agentMeta = detectAgentMeta(req);
          const agentModel = agentMeta.model || undefined;
          let submission;
          if (receipts?.length && receipts.every(r => r.from === receipts[0].from && r.to === receipts[0].to)) {
            submission = { id, texts: JSON.stringify(itemTexts(next.items)), started: Date.now(), receipt: receipts[0] };
            pendingInputs.push(submission);
            if (pendingInputs.length > 50) pendingInputs.shift();
          }
          try {
            const result = await fn.call(client, next, options);
            if (lifecycleCalls.has(name)) return result;
            const genCalls = extractGeneratorCalls(result, agentModel);
            if (genCalls.length) {
              void bridge({ action: 'generatorUsage', conversationId: id, calls: genCalls }).catch(reportOutputError);
            }
            return displayCopy(result, id, options?.signal, settings, agentMeta);
          } catch (error) {
            if (submission) removePending(submission);
            throw error;
          }
        };
      } else if (name === 'getUserStatus') {
        proxy[name] = async (req, options) => {
          const res = await fn.call(client, req, options);
          const rawConfigs = res?.userStatus?.cascadeModelConfigData?.clientModelConfigs;
          if (!detached && Array.isArray(rawConfigs) && rawConfigs.length > 0) {
            reportNativeModels(rawConfigs);
          }
          return res;
        };
      } else proxy[name] = fn.bind(client);
    }
    wrapped.set(client, proxy);
    clients++;
    bridge({ action: 'adapterReady', clients, methods: Object.keys(observedMethods) }).catch(() => {});
    return proxy;
  }
  if (globalThis.document?.querySelector && globalThis.document?.documentElement && typeof globalThis.MutationObserver === 'function') {
    try {
      syncActiveModel();
      modelObserver = new globalThis.MutationObserver(() => scheduleActiveModelSync());
      modelObserver.observe(globalThis.document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['aria-label', 'data-context-window']
      });
    } catch {}
  }
  if (typeof globalThis.document?.addEventListener === 'function') {
    visibilityListener = () => {
      if (globalThis.document?.hidden) return;
      syncActiveConversation();
      scheduleActiveModelSync();
    };
    globalThis.document.addEventListener('visibilitychange', visibilityListener);
  }
  if (typeof globalThis.addEventListener === 'function') {
    popstateListener = () => syncActiveConversation();
    globalThis.addEventListener('popstate', popstateListener);
  }
  const previousOnPush = globalThis.__AGT_ON_PUSH__;
  const onPush = ev => {
    if (detached) return;
    if (ev?.type === 'settings') applyPushedSettings(ev);
    else if (ev?.type === 'translationResult' && !handleNativeTranslationPush(ev)) {
      globalThis.AGTranslateFooters?.applyPushResult?.(ev);
    }
    previousOnPush?.(ev);
  };
  globalThis.__AGT_ON_PUSH__ = onPush;
  const previous = globalThis.__JETSKI_LS_CLIENT_DECORATOR__;
  const decorator = client => wrapClient(previous ? previous(client) : client);
  globalThis.__JETSKI_LS_CLIENT_DECORATOR__ = decorator;
  globalThis.AGTranslate = {
    wrapClient,
    clientMethods: () => ({ ...observedMethods }),
    detach() {
      detached = true;
      cachedSettings = null;
      anyCache = new WeakMap();
      if (activeTimer) { clearTimeout(activeTimer); activeTimer = null; }
      if (modelObserver) { try { modelObserver.disconnect(); } catch {} modelObserver = null; }
      if (visibilityListener && typeof globalThis.document?.removeEventListener === 'function') {
        globalThis.document.removeEventListener('visibilitychange', visibilityListener);
        visibilityListener = null;
      }
      if (popstateListener && typeof globalThis.removeEventListener === 'function') {
        globalThis.removeEventListener('popstate', popstateListener);
        popstateListener = null;
      }
      if (globalThis.__AGT_ON_PUSH__ === onPush) {
        if (previousOnPush) globalThis.__AGT_ON_PUSH__ = previousOnPush;
        else delete globalThis.__AGT_ON_PUSH__;
      }
      pendingInputs.length = 0;
      for (const streamCtx of activeStreams) {
        streamCtx.closed = true;
        streamCtx.pendingByKey.clear();
        streamCtx.trajs.clear();
      }
      activeStreams.clear();
      globalThis.AGTranslateFooters?.clear();
      if (globalThis.__JETSKI_LS_CLIENT_DECORATOR__ === decorator) globalThis.__JETSKI_LS_CLIENT_DECORATOR__ = previous;
      delete globalThis.AGTranslate;
    },
    active: () => !detached,
    clients: () => clients
  };
})();
