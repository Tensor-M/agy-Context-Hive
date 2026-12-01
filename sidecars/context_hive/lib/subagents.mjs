import { findConversationAppData, isValidConversationId } from './appdata.mjs';

const RPC_TIMEOUT_MS = 1500;
const META_TTL_MS = 5000;
const LIST_TTL_MS = 3000;
const FAILURE_BACKOFF_MS = 5000;
const MAX_SUBAGENTS = 32;

const metaCache = new Map();
const metaInFlight = new Set();
const listCache = new Map();
const listInFlight = new Set();
let lastLsFailureAt = 0;

export function clearSubagentCaches() {
  metaCache.clear();
  metaInFlight.clear();
  listCache.clear();
  listInFlight.clear();
  lastLsFailureAt = 0;
}

export function isLsConfigured(env = process.env) {
  return Boolean(env.ANTIGRAVITY_LS_ADDRESS && env.ANTIGRAVITY_CSRF_TOKEN);
}

export async function callConversationService(method, body, env = process.env, fetchImpl = globalThis.fetch) {
  if (!isLsConfigured(env) || typeof fetchImpl !== 'function') return null;
  const now = Date.now();
  if (lastLsFailureAt && now - lastLsFailureAt < FAILURE_BACKOFF_MS) return null;

  const url = `http://${env.ANTIGRAVITY_LS_ADDRESS}/product.v1.ConversationService/${method}`;
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': env.ANTIGRAVITY_CSRF_TOKEN,
      },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!res.ok) {
      lastLsFailureAt = Date.now();
      return null;
    }
    return await res.json();
  } catch {
    lastLsFailureAt = Date.now();
    return null;
  }
}

function normalizeConversationRecord(conv) {
  if (!conv || typeof conv !== 'object' || !isValidConversationId(conv.id)) return null;
  return {
    conversationId: conv.id,
    title: typeof conv.annotations?.title === 'string' ? conv.annotations.title.trim() : '',
    summary: typeof conv.state?.summary === 'string' ? conv.state.summary.trim() : '',
    runState: typeof conv.state?.runState === 'string' ? conv.state.runState : '',
    updateTime: typeof conv.state?.updateTime === 'string' ? conv.state.updateTime : '',
    parentConversationId:
      typeof conv.metadata?.parentConversationId === 'string' && isValidConversationId(conv.metadata.parentConversationId)
        ? conv.metadata.parentConversationId
        : null,
    rootConversationId:
      typeof conv.metadata?.rootConversationId === 'string' && isValidConversationId(conv.metadata.rootConversationId)
        ? conv.metadata.rootConversationId
        : null,
  };
}

export async function getConversationMetadata(convId, env = process.env, fetchImpl = globalThis.fetch) {
  if (!isValidConversationId(convId) || !isLsConfigured(env)) return null;
  const now = Date.now();
  const cached = metaCache.get(convId);
  if (cached && now - cached.at < META_TTL_MS) return cached.value;

  const res = await callConversationService('GetConversation', { conversationId: convId }, env, fetchImpl);
  const record = normalizeConversationRecord(res?.conversation || res);
  metaCache.set(convId, { at: Date.now(), value: record });
  if (metaCache.size > 256) metaCache.delete(metaCache.keys().next().value);
  return record;
}

export async function listChildConversations(parentConvId, env = process.env, fetchImpl = globalThis.fetch) {
  if (!isValidConversationId(parentConvId) || !isLsConfigured(env)) return [];
  const now = Date.now();
  const cached = listCache.get(parentConvId);
  if (cached && now - cached.at < LIST_TTL_MS) return cached.value;

  const res = await callConversationService(
    'ListConversations',
    { parentConversationId: parentConvId, pageSize: 100, includeArchived: true },
    env,
    fetchImpl,
  );
  const rawList = Array.isArray(res?.conversations) ? res.conversations : [];
  const normalized = rawList.map(normalizeConversationRecord).filter(Boolean);
  listCache.set(parentConvId, { at: Date.now(), value: normalized });
  if (listCache.size > 128) listCache.delete(listCache.keys().next().value);
  return normalized;
}

export async function discoverSubagents({
  parentConvIds = [],
  excludedConvIds = new Set(),
  transcriptAnalyses = new Map(),
  appDataDirs = [],
  analyzeChild = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  const discovered = [];
  const seen = new Set(excludedConvIds);
  const queue = [];

  for (const id of parentConvIds) {
    if (isValidConversationId(id)) {
      seen.add(id);
      queue.push({ parentId: id, depth: 0 });
    }
  }

  while (queue.length > 0 && discovered.length < MAX_SUBAGENTS) {
    const { parentId, depth } = queue.shift();
    const candidates = new Map();

    const rpcChildren = await listChildConversations(parentId, env, fetchImpl);
    for (const child of rpcChildren) {
      if (seen.has(child.conversationId)) continue;
      candidates.set(child.conversationId, {
        conversationId: child.conversationId,
        parentConversationId: parentId,
        name: child.title || child.summary || `scout-${child.conversationId.slice(0, 6)}`,
        title: child.title || child.summary || '',
        runState: child.runState || '',
        source: 'conversation_service',
      });
    }

    const parentAnalysis = transcriptAnalyses.get(parentId);
    const invocations = Array.isArray(parentAnalysis?.subagentInvocations)
      ? parentAnalysis.subagentInvocations
      : [];
    for (const inv of invocations) {
      if (!isValidConversationId(inv.conversationId) || seen.has(inv.conversationId)) continue;
      const existing = candidates.get(inv.conversationId);
      if (existing) {
        if (!existing.title && inv.name) existing.name = inv.name;
      } else {
        candidates.set(inv.conversationId, {
          conversationId: inv.conversationId,
          parentConversationId: parentId,
          name: inv.name || `scout-${inv.conversationId.slice(0, 6)}`,
          title: inv.task || '',
          runState: '',
          source: 'transcript',
        });
      }
    }

    for (const child of candidates.values()) {
      if (discovered.length >= MAX_SUBAGENTS) break;
      seen.add(child.conversationId);
      child.appData = findConversationAppData(child.conversationId, appDataDirs);
      discovered.push(child);

      if (depth < 1 && typeof analyzeChild === 'function' && child.appData) {
        const childEntry = analyzeChild(child.appData, child.conversationId);
        if (childEntry?.analysis) {
          transcriptAnalyses.set(child.conversationId, childEntry.analysis);
          queue.push({ parentId: child.conversationId, depth: depth + 1 });
        }
      }
    }
  }

  return discovered;
}

export function getConversationMetadataSync(convId, env = process.env, fetchImpl = globalThis.fetch) {
  if (!isValidConversationId(convId) || !isLsConfigured(env)) return null;
  const now = Date.now();
  const cached = metaCache.get(convId);
  if (cached && now - cached.at < META_TTL_MS) return cached.value;
  if (!metaInFlight.has(convId)) {
    metaInFlight.add(convId);
    getConversationMetadata(convId, env, fetchImpl)
      .catch(() => null)
      .finally(() => metaInFlight.delete(convId));
  }
  return cached ? cached.value : null;
}

export function listChildConversationsSync(parentConvId, env = process.env, fetchImpl = globalThis.fetch) {
  if (!isValidConversationId(parentConvId) || !isLsConfigured(env)) return [];
  const now = Date.now();
  const cached = listCache.get(parentConvId);
  if (cached && now - cached.at < LIST_TTL_MS) return cached.value;
  if (!listInFlight.has(parentConvId)) {
    listInFlight.add(parentConvId);
    listChildConversations(parentConvId, env, fetchImpl)
      .catch(() => [])
      .finally(() => listInFlight.delete(parentConvId));
  }
  return cached ? cached.value : [];
}

export function discoverSubagentsSync({
  parentConvIds = [],
  excludedConvIds = new Set(),
  transcriptAnalyses = new Map(),
  appDataDirs = [],
  analyzeChild = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  const discovered = [];
  const seen = new Set(excludedConvIds);
  const queue = [];

  for (const id of parentConvIds) {
    if (isValidConversationId(id)) {
      seen.add(id);
      queue.push({ parentId: id, depth: 0 });
    }
  }

  while (queue.length > 0 && discovered.length < MAX_SUBAGENTS) {
    const { parentId, depth } = queue.shift();
    const candidates = new Map();

    const rpcChildren = listChildConversationsSync(parentId, env, fetchImpl);
    for (const child of rpcChildren) {
      if (seen.has(child.conversationId)) continue;
      candidates.set(child.conversationId, {
        conversationId: child.conversationId,
        parentConversationId: parentId,
        name: child.title || child.summary || `scout-${child.conversationId.slice(0, 6)}`,
        title: child.title || child.summary || '',
        runState: child.runState || '',
        source: 'conversation_service',
      });
    }

    const parentAnalysis = transcriptAnalyses.get(parentId);
    const invocations = Array.isArray(parentAnalysis?.subagentInvocations)
      ? parentAnalysis.subagentInvocations
      : [];
    for (const inv of invocations) {
      if (!isValidConversationId(inv.conversationId) || seen.has(inv.conversationId)) continue;
      const existing = candidates.get(inv.conversationId);
      if (existing) {
        if (!existing.title && inv.name) existing.name = inv.name;
      } else {
        candidates.set(inv.conversationId, {
          conversationId: inv.conversationId,
          parentConversationId: parentId,
          name: inv.name || `scout-${inv.conversationId.slice(0, 6)}`,
          title: inv.task || '',
          runState: '',
          source: 'transcript',
        });
      }
    }

    for (const child of candidates.values()) {
      if (discovered.length >= MAX_SUBAGENTS) break;
      seen.add(child.conversationId);
      child.appData = findConversationAppData(child.conversationId, appDataDirs);
      discovered.push(child);

      if (depth < 1 && typeof analyzeChild === 'function' && child.appData) {
        const childEntry = analyzeChild(child.appData, child.conversationId);
        if (childEntry?.analysis) {
          transcriptAnalyses.set(child.conversationId, childEntry.analysis);
          queue.push({ parentId: child.conversationId, depth: depth + 1 });
        }
      }
    }
  }

  return discovered;
}

export function deriveConversationStatus(runState, analysis) {
  if (analysis?.failure) {
    return { status: 'error', statusDetail: analysis.failure.text };
  }
  if (runState === 'RUN_STATE_RUNNING' || runState === 'RUN_STATE_CANCELLING') {
    return {
      status: 'working',
      statusDetail: runState === 'RUN_STATE_CANCELLING' ? 'Cancelling turn' : (analysis?.activity || 'Running'),
    };
  }
  if (typeof analysis?.idle === 'boolean') {
    if (!analysis.idle) {
      return { status: 'working', statusDetail: analysis.activity || 'Mid-turn' };
    }
    if (analysis.replied) {
      return { status: 'done', statusDetail: 'Completed turn' };
    }
    return { status: 'waiting', statusDetail: 'Idle' };
  }
  if (runState === 'RUN_STATE_IDLE') {
    return { status: 'waiting', statusDetail: 'Idle' };
  }
  return { status: 'waiting', statusDetail: 'Ready' };
}
