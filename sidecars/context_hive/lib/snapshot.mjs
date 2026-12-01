import { createHash } from 'node:crypto';
import {
  findAppDataDirs,
  findConversationAppData,
  isValidConversationId,
  listLocalConversations,
} from './appdata.mjs';
import { formatCompactTokens, round1 } from './models.mjs';
import { collectQuotas } from './quotas.mjs';
import {
  deriveConversationStatus,
  discoverSubagents,
  discoverSubagentsSync,
  getConversationMetadata,
  getConversationMetadataSync,
} from './subagents.mjs';
import {
  deriveSwarmMemberStatus,
  isRoleWorker,
  locateSwarm,
  readSwarmData,
  roleOf,
} from './swarm.mjs';
import { analyzeConversationTranscript, createEmptyContext } from './transcript.mjs';

const STATUS_RANK = {
  working: 0,
  error: 1,
  waiting: 2,
  done: 3,
  stopped: 4,
  killed: 5,
};

export function buildEmptySnapshot(reason = 'Open Context Hive inside a conversation to inspect live context usage.', now = Date.now()) {
  return {
    unchanged: false,
    conversationId: null,
    mode: 'empty',
    etag: 'empty',
    timestamp: new Date(now).toISOString(),
    title: 'Context Hive',
    defaultSelectedAgentId: null,
    hive: null,
    agents: [],
    quotas: {
      available: false,
      status: 'unavailable',
      source: 'none',
      reason,
      observedAt: null,
      plan: null,
      models: [],
      warnings: [],
    },
  };
}

function collectAggregateConsumers(activeAgents, blockKey, blockTokens, totalCap) {
  const combined = [];
  for (const agent of activeAgents) {
    const items = agent.context?.blocks?.[blockKey]?.topConsumers || [];
    for (const item of items) {
      combined.push({
        ...item,
        id: `${agent.id}:${item.id}`,
        label: `@${agent.name} · ${item.label}`,
      });
    }
  }
  return combined
    .filter((i) => i.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 5)
    .map((i) => ({
      ...i,
      percentOfBlock: blockTokens > 0 ? round1((i.tokens / blockTokens) * 100) : 0,
      percentOfWindow: totalCap > 0 ? round1((i.tokens / totalCap) * 100) : 0,
    }));
}

export function aggregateHive({ id, kind, title, agents, board = null }) {
  const active = agents.filter((a) => a.status !== 'killed');
  const counts = {
    total: agents.length,
    activeTotal: active.length,
    working: 0,
    waiting: 0,
    done: 0,
    stopped: 0,
    killed: 0,
    error: 0,
    subagents: 0,
  };

  for (const a of agents) {
    if (Object.hasOwn(counts, a.status)) counts[a.status]++;
    if (a.role === 'subagent') counts.subagents++;
  }

  let totalUsedTokens = 0;
  let totalContextCapacity = 0;
  let sysTokens = 0;
  let toolsTokens = 0;
  let userTokens = 0;
  let agentTokens = 0;
  let thinkingTokens = 0;
  let replyTokens = 0;
  let sysCount = 0;
  let toolsCount = 0;
  let userCount = 0;
  let agentCount = 0;
  let basePrompt = 0;
  let skillsRules = 0;
  let sysInjected = 0;
  let toolSchemas = 0;
  let toolCalls = 0;

  let tightestAgent = null;

  for (const a of active) {
    const c = a.context;
    totalUsedTokens += c.usedTokens;
    totalContextCapacity += c.contextWindow;
    sysTokens += c.blocks.system.tokens;
    toolsTokens += c.blocks.tools.tokens;
    userTokens += c.blocks.user.tokens;
    agentTokens += c.blocks.agent.tokens;
    thinkingTokens += c.blocks.agent.thinkingTokens;
    replyTokens += c.blocks.agent.replyTokens;
    sysCount += c.blocks.system.count;
    toolsCount += c.blocks.tools.count;
    userCount += c.blocks.user.count;
    agentCount += c.blocks.agent.count;

    for (const s of c.blocks.system.subSplits) {
      if (s.key === 'base_prompt') basePrompt += s.tokens;
      else if (s.key === 'skills_rules') skillsRules += s.tokens;
      else if (s.key === 'injected') sysInjected += s.tokens;
    }
    for (const s of c.blocks.tools.subSplits) {
      if (s.key === 'schemas') toolSchemas += s.tokens;
      else if (s.key === 'calls') toolCalls += s.tokens;
    }

    if (
      !tightestAgent ||
      c.headroomPercent < tightestAgent.headroomPercent ||
      (c.headroomPercent === tightestAgent.headroomPercent && c.usedTokens > tightestAgent.usedTokens)
    ) {
      tightestAgent = {
        id: a.id,
        name: a.name,
        archetype: a.archetype,
        usedTokens: c.usedTokens,
        contextWindow: c.contextWindow,
        headroomTokens: c.headroomTokens,
        usedPercent: c.usedPercent,
        headroomPercent: c.headroomPercent,
        health: c.health,
      };
    }
  }

  const totalHeadroomTokens = Math.max(0, totalContextCapacity - totalUsedTokens);
  const pct = (t) => (totalContextCapacity > 0 ? round1((t / totalContextCapacity) * 100) : 0);

  const sysSplits = [];
  if (basePrompt > 0) sysSplits.push({ key: 'base_prompt', label: 'Base system prompts', tokens: basePrompt, percent: pct(basePrompt) });
  if (skillsRules > 0) sysSplits.push({ key: 'skills_rules', label: 'Rules & skills metadata', tokens: skillsRules, percent: pct(skillsRules) });
  if (sysInjected > 0) sysSplits.push({ key: 'injected', label: 'Injected system messages', tokens: sysInjected, percent: pct(sysInjected) });

  const toolsSplits = [];
  if (toolSchemas > 0) toolsSplits.push({ key: 'schemas', label: 'Tool declarations / schemas', tokens: toolSchemas, percent: pct(toolSchemas) });
  if (toolCalls > 0) toolsSplits.push({ key: 'calls', label: 'Tool calls & outputs', tokens: toolCalls, percent: pct(toolCalls) });

  const agentSplits = [];
  if (thinkingTokens > 0) agentSplits.push({ key: 'thinking', label: 'Thinking / reasoning', tokens: thinkingTokens, percent: pct(thinkingTokens) });
  if (replyTokens > 0) agentSplits.push({ key: 'replies', label: 'Visible replies', tokens: replyTokens, percent: pct(replyTokens) });

  return {
    id,
    kind,
    title,
    counts,
    totalUsedTokens,
    totalContextCapacity,
    totalHeadroomTokens,
    avgUsedPercent: pct(totalUsedTokens),
    tightestAgent,
    blocks: {
      system: {
        tokens: sysTokens,
        percent: pct(sysTokens),
        exact: sysTokens === 0,
        calibrated: sysTokens > 0,
        count: sysCount,
        meta: `${active.length} ${active.length === 1 ? 'bee' : 'bees'} · base + briefs`,
        subSplits: sysSplits,
        topConsumers: collectAggregateConsumers(active, 'system', sysTokens, totalContextCapacity),
      },
      tools: {
        tokens: toolsTokens,
        percent: pct(toolsTokens),
        exact: toolsTokens === 0,
        calibrated: toolsTokens > 0,
        count: toolsCount,
        meta: `${toolsCount} ${toolsCount === 1 ? 'call' : 'calls'} · schemas`,
        subSplits: toolsSplits,
        topConsumers: collectAggregateConsumers(active, 'tools', toolsTokens, totalContextCapacity),
      },
      user: {
        tokens: userTokens,
        percent: pct(userTokens),
        exact: userTokens === 0,
        calibrated: userTokens > 0,
        count: userCount,
        meta: `${userCount} ${userCount === 1 ? 'message' : 'messages'}`,
        subSplits: [],
        topConsumers: collectAggregateConsumers(active, 'user', userTokens, totalContextCapacity),
      },
      agent: {
        tokens: agentTokens,
        percent: pct(agentTokens),
        exact: agentTokens === 0,
        calibrated: agentTokens > 0,
        count: agentCount,
        thinkingTokens,
        replyTokens,
        meta:
          thinkingTokens > 0
            ? `${agentCount} turns (${formatCompactTokens(thinkingTokens)} thk)`
            : `${agentCount} ${agentCount === 1 ? 'turn' : 'turns'}`,
        subSplits: agentSplits,
        topConsumers: collectAggregateConsumers(active, 'agent', agentTokens, totalContextCapacity),
      },
      headroom: {
        tokens: totalHeadroomTokens,
        percent: pct(totalHeadroomTokens),
        exact: false,
        meta: `${active.length} active ${active.length === 1 ? 'window' : 'windows'}`,
      },
    },
    board,
  };
}

function sortAgents(agents) {
  return [...agents].sort((a, b) => {
    const aQueen = a.archetype === 'queen' || a.role === 'coordinator' ? 0 : 1;
    const bQueen = b.archetype === 'queen' || b.role === 'coordinator' ? 0 : 1;
    if (aQueen !== bQueen) return aQueen - bQueen;

    const aStatus = STATUS_RANK[a.status] ?? 9;
    const bStatus = STATUS_RANK[b.status] ?? 9;
    if (aStatus !== bStatus) return aStatus - bStatus;

    const aRoleW = a.roleWorker ? 1 : 0;
    const bRoleW = b.roleWorker ? 1 : 0;
    if (aRoleW !== bRoleW) return aRoleW - bRoleW;

    const aScout = a.role === 'subagent' ? 1 : 0;
    const bScout = b.role === 'subagent' ? 1 : 0;
    if (aScout !== bScout) return aScout - bScout;

    return a.name.localeCompare(b.name);
  });
}

function makeUniqueAgentId(baseId, usedIds) {
  const clean = String(baseId || 'agent').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 40) || 'agent';
  if (!usedIds.has(clean)) {
    usedIds.add(clean);
    return clean;
  }
  let n = 2;
  while (usedIds.has(`${clean}-${n}`)) n++;
  const finalId = `${clean}-${n}`;
  usedIds.add(finalId);
  return finalId;
}

export function buildContextSnapshotSync({
  conversationId = '',
  etag = '',
  force = false,
  fixture = '',
  allowFixtures = false,
  getFixture = null,
  appDataDirs = null,
  env = process.env,
  now = Date.now(),
  fetchImpl = globalThis.fetch,
} = {}) {
  if (fixture && allowFixtures && typeof getFixture === 'function') {
    const cleanFix = String(fixture).trim().toLowerCase();
    const snap = getFixture(cleanFix, now);
    if (!snap) {
      return {
        status: 400,
        body: {
          error: 'unknown_fixture',
          message: `Unknown fixture "${fixture}".`,
        },
      };
    }
    if (!force && etag && etag === snap.etag) {
      return {
        status: 200,
        body: { unchanged: true, conversationId: snap.conversationId, etag: snap.etag },
      };
    }
    return { status: 200, body: snap };
  }

  const rawConv = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (!rawConv) {
    const empty = buildEmptySnapshot(undefined, now);
    if (!force && etag && etag === empty.etag) {
      return { status: 200, body: { unchanged: true, conversationId: null, etag: empty.etag } };
    }
    return { status: 200, body: empty };
  }

  if (!isValidConversationId(rawConv)) {
    return {
      status: 400,
      body: {
        error: 'invalid_conversation_id',
        message: 'Invalid conversationId format.',
      },
    };
  }

  const dirs = Array.isArray(appDataDirs) ? appDataDirs : findAppDataDirs(env);
  const swarmLoc = locateSwarm(rawConv, dirs, now);
  const transcriptAnalyses = new Map();
  const transcriptKeys = [];
  const quotaAgentEntries = [];
  const usedIds = new Set();

  let agents = [];
  let mode = 'solo';
  let title = '';
  let rootId = rawConv;
  let boardSummary = null;
  let swarmKeyPart = 'noswarm';
  let activeModelId = '';

  const analyzeHelper = (appData, convId, modelHint = '') => {
    const entry = analyzeConversationTranscript(appData, convId, { modelId: modelHint, now });
    if (entry?.analysis) {
      transcriptAnalyses.set(convId, entry.analysis);
    }
    return entry;
  };

  if (swarmLoc) {
    mode = 'swarm';
    rootId = swarmLoc.swarmId;
    const sw = readSwarmData(swarmLoc.appData, swarmLoc.swarmId);
    swarmKeyPart = `${sw.swarmId}:${sw.membersStat.mtime}:${sw.membersStat.size}:${sw.boardStat.mtime}:${sw.boardStat.size}`;
    title = sw.roster.title || '';

    const swarmConvIds = new Set();
    const memberEntries = Object.entries(sw.roster.members || {}).filter(
      ([, m]) => m && typeof m === 'object',
    );

    for (const [name, m] of memberEntries) {
      const mConvId = typeof m.conversation_id === 'string' ? m.conversation_id : '';
      if (isValidConversationId(mConvId)) swarmConvIds.add(mConvId);
      const mAppData = (mConvId && findConversationAppData(mConvId, dirs)) || swarmLoc.appData;
      const modelHint = m.model || m.applied_model || m.desired_model || '';
      const trEntry = mConvId ? analyzeHelper(mAppData, mConvId, modelHint) : null;
      const analysis = trEntry?.analysis || null;
      if (trEntry) transcriptKeys.push(`${mConvId}:${trEntry.key}`);

      const role = roleOf(name, m);
      const roleWorker = isRoleWorker(name, m);
      const archetype = role === 'coordinator' ? 'queen' : 'worker';
      const postStats = sw.postStatsByAgent.get(name) || { posts: 0, lastPostSeq: 0, lastPostTime: '', lastPostText: '', lastMentionedSeq: 0 };
      const lastRead = Number(m.last_read_seq) || 0;
      const unread = Math.max(0, sw.head - lastRead);
      const { status, statusDetail } = deriveSwarmMemberStatus(m, analysis, postStats);

      const fallback = createEmptyContext(modelHint);
      const modelObj = analysis?.model || fallback.model;
      const contextObj = analysis?.context || fallback.context;
      const agentId = makeUniqueAgentId(name, usedIds);
      const isCurrentPane = mConvId === rawConv;
      if (isCurrentPane && modelObj.id !== 'unknown') activeModelId = modelObj.id;

      agents.push({
        id: agentId,
        name,
        conversationId: mConvId,
        parentConversationId: null,
        role,
        archetype,
        roleWorker,
        isCurrentPane,
        status,
        statusDetail,
        activity: status === 'working' ? (analysis?.activity || '') : '',
        activityKind: status === 'working' ? (analysis?.activityKind || '') : '',
        model: modelObj,
        context: contextObj,
        boardStats: {
          posts: postStats.posts,
          unread,
          lastPostSeq: postStats.lastPostSeq,
          lastPostTime: postStats.lastPostTime,
        },
        transcriptMtime: analysis?.mtime || 0,
      });

      if (analysis) {
        quotaAgentEntries.push({ agentId, agentName: name, analysis });
      }
    }

    if (!title) {
      const coordMeta = getConversationMetadataSync(swarmLoc.swarmId, env, fetchImpl);
      const coordAnalysis = transcriptAnalyses.get(swarmLoc.swarmId);
      title = coordMeta?.title || coordMeta?.summary || coordAnalysis?.firstUserText || 'Active Swarm';
    }

    boardSummary = {
      head: sw.head,
      totalMessages: sw.totalMessages,
      lastPostTime: sw.lastPostTime,
    };

    const subagents = discoverSubagentsSync({
      parentConvIds: [...swarmConvIds],
      excludedConvIds: swarmConvIds,
      transcriptAnalyses,
      appDataDirs: dirs,
      analyzeChild: (ad, cid) => analyzeHelper(ad, cid),
      env,
      fetchImpl,
    });

    for (const sub of subagents) {
      const trEntry = sub.appData ? analyzeHelper(sub.appData, sub.conversationId) : null;
      const analysis = trEntry?.analysis || null;
      if (trEntry) transcriptKeys.push(`${sub.conversationId}:${trEntry.key}`);
      const { status, statusDetail } = deriveConversationStatus(sub.runState, analysis);
      const fallback = createEmptyContext('');
      const agentId = makeUniqueAgentId(sub.name || `scout-${sub.conversationId.slice(0, 6)}`, usedIds);

      agents.push({
        id: agentId,
        name: sub.name || `scout-${sub.conversationId.slice(0, 6)}`,
        conversationId: sub.conversationId,
        parentConversationId: sub.parentConversationId,
        role: 'subagent',
        archetype: 'scout',
        roleWorker: false,
        isCurrentPane: sub.conversationId === rawConv,
        status,
        statusDetail,
        activity: status === 'working' ? (analysis?.activity || '') : '',
        activityKind: status === 'working' ? (analysis?.activityKind || '') : '',
        model: analysis?.model || fallback.model,
        context: analysis?.context || fallback.context,
        boardStats: null,
        transcriptMtime: analysis?.mtime || 0,
      });

      if (analysis) {
        quotaAgentEntries.push({ agentId, agentName: sub.name, analysis });
      }
    }
  } else {
    const convAppData = findConversationAppData(rawConv, dirs);
    const primaryEntry = convAppData ? analyzeHelper(convAppData, rawConv) : null;
    const primaryAnalysis = primaryEntry?.analysis || null;
    if (primaryEntry) transcriptKeys.push(`${rawConv}:${primaryEntry.key}`);

    const meta = getConversationMetadataSync(rawConv, env, fetchImpl);
    title = meta?.title || meta?.summary || primaryAnalysis?.firstUserText || 'Current Conversation';

    const subagents = discoverSubagentsSync({
      parentConvIds: [rawConv],
      excludedConvIds: new Set([rawConv]),
      transcriptAnalyses,
      appDataDirs: dirs,
      analyzeChild: (ad, cid) => analyzeHelper(ad, cid),
      env,
      fetchImpl,
    });

    mode = subagents.length > 0 ? 'subagents' : 'solo';

    const { status: pStatus, statusDetail: pDetail } = deriveConversationStatus(meta?.runState || '', primaryAnalysis);
    const fallback = createEmptyContext('');
    const pModel = primaryAnalysis?.model || fallback.model;
    const pContext = primaryAnalysis?.context || fallback.context;
    activeModelId = pModel.id !== 'unknown' ? pModel.id : '';

    const primaryId = makeUniqueAgentId(mode === 'subagents' ? 'parent' : 'solo', usedIds);
    agents.push({
      id: primaryId,
      name: title,
      conversationId: rawConv,
      parentConversationId: meta?.parentConversationId || null,
      role: mode === 'subagents' ? 'coordinator' : 'solo',
      archetype: mode === 'subagents' ? 'queen' : 'solo',
      roleWorker: false,
      isCurrentPane: true,
      status: pStatus,
      statusDetail: pDetail,
      activity: pStatus === 'working' ? (primaryAnalysis?.activity || '') : '',
      activityKind: pStatus === 'working' ? (primaryAnalysis?.activityKind || '') : '',
      model: pModel,
      context: pContext,
      boardStats: null,
      transcriptMtime: primaryAnalysis?.mtime || 0,
    });

    if (primaryAnalysis) {
      quotaAgentEntries.push({ agentId: primaryId, agentName: title, analysis: primaryAnalysis });
    }

    for (const sub of subagents) {
      const trEntry = sub.appData ? analyzeHelper(sub.appData, sub.conversationId) : null;
      const analysis = trEntry?.analysis || null;
      if (trEntry) transcriptKeys.push(`${sub.conversationId}:${trEntry.key}`);
      const { status, statusDetail } = deriveConversationStatus(sub.runState, analysis);
      const subFallback = createEmptyContext('');
      const subId = makeUniqueAgentId(sub.name || `scout-${sub.conversationId.slice(0, 6)}`, usedIds);

      agents.push({
        id: subId,
        name: sub.name || `scout-${sub.conversationId.slice(0, 6)}`,
        conversationId: sub.conversationId,
        parentConversationId: sub.parentConversationId,
        role: 'subagent',
        archetype: 'scout',
        roleWorker: false,
        isCurrentPane: false,
        status,
        statusDetail,
        activity: status === 'working' ? (analysis?.activity || '') : '',
        activityKind: status === 'working' ? (analysis?.activityKind || '') : '',
        model: analysis?.model || subFallback.model,
        context: analysis?.context || subFallback.context,
        boardStats: null,
        transcriptMtime: analysis?.mtime || 0,
      });

      if (analysis) {
        quotaAgentEntries.push({ agentId: subId, agentName: sub.name, analysis });
      }
    }
  }

  agents = sortAgents(agents);
  if (!activeModelId && agents.length > 0 && agents[0].model.id !== 'unknown') {
    activeModelId = agents[0].model.id;
  }

  const quotas = collectQuotas({
    activeModelId,
    agentEntries: quotaAgentEntries,
    appDataDirs: dirs,
    scanGlobal: !env.CONTEXT_HIVE_DISABLE_GLOBAL_QUOTA_SCAN,
    now,
    env,
  });

  const digestInput = [
    rawConv,
    mode,
    title,
    swarmKeyPart,
    transcriptKeys.sort().join(','),
    agents.map((a) => `${a.id}:${a.status}:${a.context.usedTokens}`).join(','),
    quotas.status,
    quotas.observedAt || '',
    quotas.warnings.length,
  ].join('|');

  const computedEtag = `v1|${rawConv.slice(0, 8)}|${mode}|${createHash('sha256').update(digestInput).digest('hex').slice(0, 16)}`;
  if (!force && etag && etag === computedEtag) {
    return {
      status: 200,
      body: { unchanged: true, conversationId: rawConv, etag: computedEtag },
    };
  }

  const hive =
    mode === 'swarm' || mode === 'subagents'
      ? aggregateHive({ id: rootId, kind: mode, title, agents, board: boardSummary })
      : null;

  return {
    status: 200,
    body: {
      unchanged: false,
      conversationId: rawConv,
      etag: computedEtag,
      timestamp: new Date(now).toISOString(),
      mode,
      title,
      defaultSelectedAgentId: hive ? 'hive' : (agents[0]?.id || null),
      hive,
      agents,
      quotas,
    },
  };
}

export function buildConversationsListSync({
  limit = 20,
  appDataDirs = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const dirs = Array.isArray(appDataDirs) ? appDataDirs : findAppDataDirs(env);
  const raw = listLocalConversations(dirs, limit);
  const out = [];

  for (const item of raw) {
    const trEntry = analyzeConversationTranscript(item.appData, item.conversationId);
    const analysis = trEntry?.analysis || null;
    let title = '';
    if (item.hasSwarm) {
      const sw = readSwarmData(item.appData, item.conversationId);
      title = sw.roster.title || '';
    }
    if (!title) {
      const meta = getConversationMetadataSync(item.conversationId, env, fetchImpl);
      title = meta?.title || meta?.summary || analysis?.firstUserText || `Conversation ${item.conversationId.slice(0, 8)}`;
    }
    out.push({
      conversationId: item.conversationId,
      title,
      hasSwarm: item.hasSwarm,
      usedTokens: analysis?.context?.usedTokens || 0,
      model: analysis?.model?.id || 'unknown',
      updatedAt: item.mtime > 0 ? new Date(item.mtime).toISOString() : '',
    });
  }

  return { conversations: out };
}

export async function buildContextSnapshot({
  conversationId = '',
  etag = '',
  force = false,
  fixture = '',
  allowFixtures = false,
  getFixture = null,
  appDataDirs = null,
  env = process.env,
  now = Date.now(),
  fetchImpl = globalThis.fetch,
} = {}) {
  if (fixture && allowFixtures && typeof getFixture === 'function') {
    const cleanFix = String(fixture).trim().toLowerCase();
    const snap = getFixture(cleanFix, now);
    if (!snap) {
      return {
        status: 400,
        body: {
          error: 'unknown_fixture',
          message: `Unknown fixture "${fixture}".`,
        },
      };
    }
    if (!force && etag && etag === snap.etag) {
      return {
        status: 200,
        body: { unchanged: true, conversationId: snap.conversationId, etag: snap.etag },
      };
    }
    return { status: 200, body: snap };
  }

  const rawConv = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (!rawConv) {
    const empty = buildEmptySnapshot(undefined, now);
    if (!force && etag && etag === empty.etag) {
      return { status: 200, body: { unchanged: true, conversationId: null, etag: empty.etag } };
    }
    return { status: 200, body: empty };
  }

  if (!isValidConversationId(rawConv)) {
    return {
      status: 400,
      body: {
        error: 'invalid_conversation_id',
        message: 'Invalid conversationId format.',
      },
    };
  }

  const dirs = Array.isArray(appDataDirs) ? appDataDirs : findAppDataDirs(env);
  const swarmLoc = locateSwarm(rawConv, dirs, now);
  const transcriptAnalyses = new Map();
  const transcriptKeys = [];
  const quotaAgentEntries = [];
  const usedIds = new Set();

  let agents = [];
  let mode = 'solo';
  let title = '';
  let rootId = rawConv;
  let boardSummary = null;
  let swarmKeyPart = 'noswarm';
  let activeModelId = '';

  const analyzeHelper = (appData, convId, modelHint = '') => {
    const entry = analyzeConversationTranscript(appData, convId, { modelId: modelHint, now });
    if (entry?.analysis) {
      transcriptAnalyses.set(convId, entry.analysis);
    }
    return entry;
  };

  if (swarmLoc) {
    mode = 'swarm';
    rootId = swarmLoc.swarmId;
    const sw = readSwarmData(swarmLoc.appData, swarmLoc.swarmId);
    swarmKeyPart = `${sw.swarmId}:${sw.membersStat.mtime}:${sw.membersStat.size}:${sw.boardStat.mtime}:${sw.boardStat.size}`;
    title = sw.roster.title || '';

    const swarmConvIds = new Set();
    const memberEntries = Object.entries(sw.roster.members || {}).filter(
      ([, m]) => m && typeof m === 'object',
    );

    for (const [name, m] of memberEntries) {
      const mConvId = typeof m.conversation_id === 'string' ? m.conversation_id : '';
      if (isValidConversationId(mConvId)) swarmConvIds.add(mConvId);
      const mAppData = (mConvId && findConversationAppData(mConvId, dirs)) || swarmLoc.appData;
      const modelHint = m.model || m.applied_model || m.desired_model || '';
      const trEntry = mConvId ? analyzeHelper(mAppData, mConvId, modelHint) : null;
      const analysis = trEntry?.analysis || null;
      if (trEntry) transcriptKeys.push(`${mConvId}:${trEntry.key}`);

      const role = roleOf(name, m);
      const roleWorker = isRoleWorker(name, m);
      const archetype = role === 'coordinator' ? 'queen' : 'worker';
      const postStats = sw.postStatsByAgent.get(name) || { posts: 0, lastPostSeq: 0, lastPostTime: '', lastPostText: '' };
      const lastRead = Number(m.last_read_seq) || 0;
      const unread = Math.max(0, sw.head - lastRead);
      const { status, statusDetail } = deriveSwarmMemberStatus(m, analysis, postStats);

      const fallback = createEmptyContext(modelHint);
      const modelObj = analysis?.model || fallback.model;
      const contextObj = analysis?.context || fallback.context;
      const agentId = makeUniqueAgentId(name, usedIds);
      const isCurrentPane = mConvId === rawConv;
      if (isCurrentPane && modelObj.id !== 'unknown') activeModelId = modelObj.id;

      agents.push({
        id: agentId,
        name,
        conversationId: mConvId,
        parentConversationId: null,
        role,
        archetype,
        roleWorker,
        isCurrentPane,
        status,
        statusDetail,
        activity: status === 'working' ? (analysis?.activity || '') : '',
        activityKind: status === 'working' ? (analysis?.activityKind || '') : '',
        model: modelObj,
        context: contextObj,
        boardStats: {
          posts: postStats.posts,
          unread,
          lastPostSeq: postStats.lastPostSeq,
          lastPostTime: postStats.lastPostTime,
        },
        transcriptMtime: analysis?.mtime || 0,
      });

      if (analysis) {
        quotaAgentEntries.push({ agentId, agentName: name, analysis });
      }
    }

    if (!title) {
      const coordMeta = await getConversationMetadata(swarmLoc.swarmId, env, fetchImpl);
      const coordAnalysis = transcriptAnalyses.get(swarmLoc.swarmId);
      title = coordMeta?.title || coordMeta?.summary || coordAnalysis?.firstUserText || 'Active Swarm';
    }

    boardSummary = {
      head: sw.head,
      totalMessages: sw.totalMessages,
      lastPostTime: sw.lastPostTime,
    };

    const subagents = await discoverSubagents({
      parentConvIds: [...swarmConvIds],
      excludedConvIds: swarmConvIds,
      transcriptAnalyses,
      appDataDirs: dirs,
      analyzeChild: (ad, cid) => analyzeHelper(ad, cid),
      env,
      fetchImpl,
    });

    for (const sub of subagents) {
      const trEntry = sub.appData ? analyzeHelper(sub.appData, sub.conversationId) : null;
      const analysis = trEntry?.analysis || null;
      if (trEntry) transcriptKeys.push(`${sub.conversationId}:${trEntry.key}`);
      const { status, statusDetail } = deriveConversationStatus(sub.runState, analysis);
      const fallback = createEmptyContext('');
      const agentId = makeUniqueAgentId(sub.name || `scout-${sub.conversationId.slice(0, 6)}`, usedIds);

      agents.push({
        id: agentId,
        name: sub.name || `scout-${sub.conversationId.slice(0, 6)}`,
        conversationId: sub.conversationId,
        parentConversationId: sub.parentConversationId,
        role: 'subagent',
        archetype: 'scout',
        roleWorker: false,
        isCurrentPane: sub.conversationId === rawConv,
        status,
        statusDetail,
        activity: status === 'working' ? (analysis?.activity || '') : '',
        activityKind: status === 'working' ? (analysis?.activityKind || '') : '',
        model: analysis?.model || fallback.model,
        context: analysis?.context || fallback.context,
        boardStats: null,
        transcriptMtime: analysis?.mtime || 0,
      });

      if (analysis) {
        quotaAgentEntries.push({ agentId, agentName: sub.name, analysis });
      }
    }
  } else {
    const convAppData = findConversationAppData(rawConv, dirs);
    const primaryEntry = convAppData ? analyzeHelper(convAppData, rawConv) : null;
    const primaryAnalysis = primaryEntry?.analysis || null;
    if (primaryEntry) transcriptKeys.push(`${rawConv}:${primaryEntry.key}`);

    const meta = await getConversationMetadata(rawConv, env, fetchImpl);
    title = meta?.title || meta?.summary || primaryAnalysis?.firstUserText || 'Current Conversation';

    const subagents = await discoverSubagents({
      parentConvIds: [rawConv],
      excludedConvIds: new Set([rawConv]),
      transcriptAnalyses,
      appDataDirs: dirs,
      analyzeChild: (ad, cid) => analyzeHelper(ad, cid),
      env,
      fetchImpl,
    });

    mode = subagents.length > 0 ? 'subagents' : 'solo';

    const { status: pStatus, statusDetail: pDetail } = deriveConversationStatus(meta?.runState || '', primaryAnalysis);
    const fallback = createEmptyContext('');
    const pModel = primaryAnalysis?.model || fallback.model;
    const pContext = primaryAnalysis?.context || fallback.context;
    activeModelId = pModel.id !== 'unknown' ? pModel.id : '';

    const primaryId = makeUniqueAgentId(mode === 'subagents' ? 'parent' : 'solo', usedIds);
    agents.push({
      id: primaryId,
      name: title,
      conversationId: rawConv,
      parentConversationId: meta?.parentConversationId || null,
      role: mode === 'subagents' ? 'coordinator' : 'solo',
      archetype: mode === 'subagents' ? 'queen' : 'solo',
      roleWorker: false,
      isCurrentPane: true,
      status: pStatus,
      statusDetail: pDetail,
      activity: pStatus === 'working' ? (primaryAnalysis?.activity || '') : '',
      activityKind: pStatus === 'working' ? (primaryAnalysis?.activityKind || '') : '',
      model: pModel,
      context: pContext,
      boardStats: null,
      transcriptMtime: primaryAnalysis?.mtime || 0,
    });

    if (primaryAnalysis) {
      quotaAgentEntries.push({ agentId: primaryId, agentName: title, analysis: primaryAnalysis });
    }

    for (const sub of subagents) {
      const trEntry = sub.appData ? analyzeHelper(sub.appData, sub.conversationId) : null;
      const analysis = trEntry?.analysis || null;
      if (trEntry) transcriptKeys.push(`${sub.conversationId}:${trEntry.key}`);
      const { status, statusDetail } = deriveConversationStatus(sub.runState, analysis);
      const subFallback = createEmptyContext('');
      const subId = makeUniqueAgentId(sub.name || `scout-${sub.conversationId.slice(0, 6)}`, usedIds);

      agents.push({
        id: subId,
        name: sub.name || `scout-${sub.conversationId.slice(0, 6)}`,
        conversationId: sub.conversationId,
        parentConversationId: sub.parentConversationId,
        role: 'subagent',
        archetype: 'scout',
        roleWorker: false,
        isCurrentPane: false,
        status,
        statusDetail,
        activity: status === 'working' ? (analysis?.activity || '') : '',
        activityKind: status === 'working' ? (analysis?.activityKind || '') : '',
        model: analysis?.model || subFallback.model,
        context: analysis?.context || subFallback.context,
        boardStats: null,
        transcriptMtime: analysis?.mtime || 0,
      });

      if (analysis) {
        quotaAgentEntries.push({ agentId: subId, agentName: sub.name, analysis });
      }
    }
  }

  agents = sortAgents(agents);
  if (!activeModelId && agents.length > 0 && agents[0].model.id !== 'unknown') {
    activeModelId = agents[0].model.id;
  }

  const quotas = collectQuotas({
    activeModelId,
    agentEntries: quotaAgentEntries,
    appDataDirs: dirs,
    scanGlobal: !env.CONTEXT_HIVE_DISABLE_GLOBAL_QUOTA_SCAN,
    now,
    env,
  });

  const digestInput = [
    rawConv,
    mode,
    title,
    swarmKeyPart,
    transcriptKeys.sort().join(','),
    agents.map((a) => `${a.id}:${a.status}:${a.context.usedTokens}`).join(','),
    quotas.status,
    quotas.observedAt || '',
    quotas.warnings.length,
  ].join('|');

  const computedEtag = `v1|${rawConv.slice(0, 8)}|${mode}|${createHash('sha256').update(digestInput).digest('hex').slice(0, 16)}`;
  if (!force && etag && etag === computedEtag) {
    return {
      status: 200,
      body: { unchanged: true, conversationId: rawConv, etag: computedEtag },
    };
  }

  const hive =
    mode === 'swarm' || mode === 'subagents'
      ? aggregateHive({ id: rootId, kind: mode, title, agents, board: boardSummary })
      : null;

  return {
    status: 200,
    body: {
      unchanged: false,
      conversationId: rawConv,
      etag: computedEtag,
      timestamp: new Date(now).toISOString(),
      mode,
      title,
      defaultSelectedAgentId: hive ? 'hive' : (agents[0]?.id || null),
      hive,
      agents,
      quotas,
    },
  };
}

export async function buildConversationsList({
  limit = 20,
  appDataDirs = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const dirs = Array.isArray(appDataDirs) ? appDataDirs : findAppDataDirs(env);
  const raw = listLocalConversations(dirs, limit);
  const out = [];

  for (const item of raw) {
    const trEntry = analyzeConversationTranscript(item.appData, item.conversationId);
    const analysis = trEntry?.analysis || null;
    let title = '';
    if (item.hasSwarm) {
      const sw = readSwarmData(item.appData, item.conversationId);
      title = sw.roster.title || '';
    }
    if (!title) {
      const meta = await getConversationMetadata(item.conversationId, env, fetchImpl);
      title = meta?.title || meta?.summary || analysis?.firstUserText || `Conversation ${item.conversationId.slice(0, 8)}`;
    }
    out.push({
      conversationId: item.conversationId,
      title,
      hasSwarm: item.hasSwarm,
      usedTokens: analysis?.context?.usedTokens || 0,
      model: analysis?.model?.id || 'unknown',
      updatedAt: item.mtime > 0 ? new Date(item.mtime).toISOString() : '',
    });
  }

  return { conversations: out };
}
