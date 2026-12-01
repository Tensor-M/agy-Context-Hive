import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { basename } from 'node:path';
import { canonicalFileUri, isValidConversationId, statOf, transcriptPaths } from './appdata.mjs';
import {
  DEFAULT_COMPACTION_PCT,
  DEFAULT_WARNING_PCT,
  formatCompactTokens,
  healthBandOf,
  loadTierOf,
  resolveModelSpec,
  round1,
} from './models.mjs';

export const QUOTA_RE = /RESOURCE_EXHAUSTED|quota|\b429\b|exhausted your capacity|rate.?limit/i;
const TRUNC_RE = /<truncated (\d+) bytes>/g;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const STEP_ERROR_SETTLE_MS = 60 * 1000;
const ANCHOR_BYTES = 64;
const DEFAULT_BYTES_PER_TOKEN = 3.6;

const BOARD_ACTIVITY = {
  swarm_wait: 'Waiting for posts',
  read_board: 'Reading the board',
  post_message: 'Posting to the board',
};

const FILE_PATH_TOOLS = new Set([
  'read_file',
  'write_file',
  'edit_file',
  'view_file',
  'view_file_outline',
  'replace_file_content',
  'multi_replace_file_content',
  'write_to_file',
]);

export function unquote(v) {
  if (typeof v !== 'string') return v == null ? '' : String(v);
  const s = v.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return String(JSON.parse(s));
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

export function oneLine(s, maxLen = 88) {
  const out = String(s || '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return out.length > maxLen ? `${out.slice(0, maxLen - 1).trimEnd()}…` : out;
}

export function reconstructedLength(str) {
  if (typeof str !== 'string' || !str.length) return 0;
  let bytes = Buffer.byteLength(str, 'utf8');
  TRUNC_RE.lastIndex = 0;
  let m;
  while ((m = TRUNC_RE.exec(str)) !== null) {
    const omitted = Number(m[1]) || 0;
    const markerBytes = Buffer.byteLength(m[0], 'utf8');
    bytes += Math.max(0, omitted - markerBytes);
  }
  return Math.max(0, bytes);
}

export function reconstructedJsonLength(value) {
  if (value == null) return 4;
  if (typeof value === 'string') return reconstructedLength(value) + 2;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).length;
  if (Array.isArray(value)) {
    let total = 2;
    for (let i = 0; i < value.length; i++) {
      if (i > 0) total += 1;
      total += reconstructedJsonLength(value[i]);
    }
    return total;
  }
  if (typeof value === 'object') {
    let total = 2;
    let first = true;
    for (const [k, v] of Object.entries(value)) {
      if (!first) total += 1;
      first = false;
      total += Buffer.byteLength(k, 'utf8') + 3 + reconstructedJsonLength(v);
    }
    return total;
  }
  return 0;
}

export function allocateExact(total, weights) {
  const count = weights.length;
  if (!count) return [];
  const target = Math.max(0, Math.round(Number(total) || 0));
  if (target === 0) return new Array(count).fill(0);

  const safeWeights = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const sumW = safeWeights.reduce((a, b) => a + b, 0);
  if (sumW <= 0) {
    const even = new Array(count).fill(Math.floor(target / count));
    let rem = target - even.reduce((a, b) => a + b, 0);
    for (let i = 0; i < rem; i++) even[i]++;
    return even;
  }

  const raw = safeWeights.map((w) => (target * w) / sumW);
  const out = raw.map((r) => Math.floor(r));
  let remainder = target - out.reduce((a, b) => a + b, 0);

  const order = raw
    .map((r, idx) => ({ idx, frac: r - out[idx], weight: safeWeights[idx] }))
    .sort((a, b) => (b.frac - a.frac) || (b.weight - a.weight) || (a.idx - b.idx));

  for (let i = 0; i < remainder; i++) {
    out[order[i % count].idx]++;
  }
  return out;
}

export function describeToolCall(tc) {
  const name = tc?.name || '';
  if (!name) return '';
  if (BOARD_ACTIVITY[name]) return BOARD_ACTIVITY[name];
  const args = tc.args && typeof tc.args === 'object' ? tc.args : {};
  const summary = unquote(args.toolSummary) || unquote(args.toolAction);
  if (summary) return oneLine(summary, 72);
  const rawPath = unquote(args.Path || args.AbsolutePath || args.TargetFile || args.path);
  if (rawPath) {
    const verb = {
      read_file: 'Read',
      view_file: 'Read',
      write_file: 'Write',
      write_to_file: 'Write',
      edit_file: 'Edit',
      replace_file_content: 'Edit',
      multi_replace_file_content: 'Edit',
    }[name];
    const base = basename(rawPath.replace(/\\/g, '/'));
    if (verb) return `${verb} ${base}`;
    return `${name} ${base}`;
  }
  if ((name === 'code_search' || name === 'grep_search') && args.Query) {
    return oneLine(`Search ${unquote(args.Query)}`, 72);
  }
  if (name === 'search_web' && args.query) {
    return oneLine(`Web ${unquote(args.query)}`, 72);
  }
  if (name === 'swarm' && args.action) {
    const target = unquote(args.name);
    return oneLine(`swarm ${unquote(args.action)}${target ? ` ${target}` : ''}`, 72);
  }
  if (name === 'invoke_subagent') {
    const subName = unquote(args.SubagentName || args.AgentName || args.name || args.Type);
    return oneLine(`Subagent ${subName || 'task'}`, 72);
  }
  return name;
}

export function extractFilePath(tc) {
  const name = tc?.name || '';
  if (!FILE_PATH_TOOLS.has(name)) return null;
  const args = tc?.args && typeof tc.args === 'object' ? tc.args : {};
  const rawPath = unquote(args.Path || args.AbsolutePath || args.TargetFile || args.path);
  if (!rawPath) return null;
  return canonicalFileUri(rawPath);
}

function consumerLabelForTool(tc, stepIndex) {
  const name = tc?.name || 'tool';
  const args = tc?.args && typeof tc.args === 'object' ? tc.args : {};
  const rawPath = unquote(args.Path || args.AbsolutePath || args.TargetFile || args.path);
  if (rawPath) {
    const clean = rawPath.replace(/\\/g, '/');
    const base = basename(clean);
    return {
      label: oneLine(`${name} ${base}`, 56),
      detail: oneLine(clean, 72),
    };
  }
  const summary = unquote(args.toolSummary) || unquote(args.toolAction);
  if (summary) {
    return {
      label: oneLine(`${name}: ${summary}`, 56),
      detail: `step #${stepIndex}`,
    };
  }
  if (name === 'search_web' && args.query) {
    return {
      label: oneLine(`search_web: ${unquote(args.query)}`, 56),
      detail: `step #${stepIndex}`,
    };
  }
  if (name === 'run_command' && args.CommandLine) {
    return {
      label: oneLine(`run_command: ${unquote(args.CommandLine)}`, 56),
      detail: `step #${stepIndex}`,
    };
  }
  if (name === 'swarm' && args.action) {
    return {
      label: oneLine(`swarm ${unquote(args.action)} ${unquote(args.name)}`, 56),
      detail: `step #${stepIndex}`,
    };
  }
  return {
    label: oneLine(name, 56),
    detail: `step #${stepIndex}`,
  };
}

export function extractUserPromptSummary(content) {
  const raw = String(content || '');
  const reqMatch = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const body = reqMatch ? reqMatch[1] : raw;
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('<') && !/^\/\w+\s*$/.test(l));
  return oneLine(lines[0] || body || 'User message', 56);
}

function extractSystemQuotaEvent(content, createdAt) {
  if (typeof content !== 'string' || !content) return null;
  const wrapped = content.match(/<SYSTEM_MESSAGE>\s*([\s\S]*?)\s*<\/SYSTEM_MESSAGE>/i);
  const body = (wrapped ? wrapped[1] : content).trim();
  if (!body) return null;

  if (
    /Your assignment \(recorded on the board/i.test(body) ||
    /(?:^|\n|content=)\s*\[swarm\]/i.test(body) ||
    /content=Task id\s+"[^"]+"\s+finished/i.test(body) ||
    /^Task id\s+"[^"]+"\s+finished/i.test(body)
  ) {
    return null;
  }

  const tagMatch = body.match(/(?:^|\n|content=)\s*(\[quota\][^\n]*)/i);
  if (!tagMatch) return null;
  const msg = oneLine(tagMatch[1], 160);
  return {
    kind: /exhausted|429|RESOURCE_EXHAUSTED/i.test(msg) ? 'exhausted' : 'low_quota',
    message: msg,
    timestamp: String(createdAt || ''),
  };
}

function summarizeSystemMessage(content) {
  const raw = String(content || '');
  if (/\[quota\]/i.test(raw)) return 'Quota notice';
  if (/\[swarm\]/i.test(raw)) return 'Swarm board nudge';
  if (/Your assignment \(recorded on the board/i.test(raw)) return 'Swarm worker brief';
  if (/background task/i.test(raw)) return 'Background task notice';
  const stripped = raw
    .replace(/<\/?SYSTEM_MESSAGE>/gi, '')
    .replace(/^The following is a <SYSTEM_MESSAGE>[^\n]*\n*/i, '')
    .trim();
  return oneLine(stripped || 'System message', 56);
}

function thinkingHeading(thinking) {
  if (typeof thinking !== 'string') return '';
  const hs = [...thinking.matchAll(/(?:^|\n)\s*\*\*([^*\n]{3,96})\*\*\s*(?=\n|$)/g)];
  return hs.length ? oneLine(hs[hs.length - 1][1], 72) : '';
}

function parseJsonPayloadFromGeneric(content) {
  const text = String(content || '');
  const idx = text.indexOf('{');
  if (idx < 0) return null;
  const candidate = text.slice(idx).trim();
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function tryExtractQuotaSnapshotFromFull(fullPath, stepIndex) {
  if (!fullPath || !existsSync(fullPath)) return null;
  try {
    const raw = readFileSync(fullPath, 'utf-8');
    for (const line of raw.split('\n')) {
      if (!line.trim() || !line.includes(`"step_index":${stepIndex}`)) continue;
      const step = JSON.parse(line);
      if (step.step_index !== stepIndex) continue;
      const parsed = parseJsonPayloadFromGeneric(step.content);
      if (parsed && parsed.quotas && typeof parsed.quotas === 'object') {
        return {
          observedAt: step.created_at || '',
          models: Array.isArray(parsed.models) ? parsed.models : [],
          displayNames: parsed.display_names && typeof parsed.display_names === 'object' ? parsed.display_names : {},
          quotas: parsed.quotas,
          quotaNote: typeof parsed.quota_note === 'string' ? parsed.quota_note : null,
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

function extractSubagentInfo(tc, genericContent, stepIndex) {
  const args = tc?.args && typeof tc.args === 'object' ? tc.args : {};
  const rawName = unquote(
    args.SubagentName || args.AgentName || args.name || args.Name || args.Type || args.agent || '',
  );
  const task = oneLine(unquote(args.Task || args.Prompt || args.prompt || args.Instruction || ''), 80);

  const ids = new Set();
  const parsed = parseJsonPayloadFromGeneric(genericContent);
  if (parsed) {
    for (const key of ['conversationId', 'conversation_id', 'subagentConversationId', 'id']) {
      if (typeof parsed[key] === 'string' && isValidConversationId(parsed[key])) {
        ids.add(parsed[key]);
      }
    }
  }
  const text = String(genericContent || '');
  UUID_RE.lastIndex = 0;
  let m;
  while ((m = UUID_RE.exec(text)) !== null) {
    ids.add(m[0].toLowerCase());
  }

  return [...ids].map((conversationId) => ({
    conversationId,
    name: rawName || `scout-${conversationId.slice(0, 6)}`,
    task,
    stepIndex,
  }));
}

function turnEnded(steps) {
  const results = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (!step || typeof step !== 'object') return false;
    if (step.type === 'GENERIC') {
      results.unshift(step);
      continue;
    }
    if (step.type !== 'PLANNER_RESPONSE') return false;
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
    if (calls.length === 0) return results.length === 0;
    const waitIdx = calls.findIndex((c) => c?.name === 'swarm_wait');
    return waitIdx >= 0 && results.length >= calls.length && results[waitIdx].status === 'DONE';
  }
  return false;
}

function finalReplyText(steps) {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (!step || typeof step !== 'object') return null;
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
    return step.type === 'PLANNER_RESPONSE' && calls.length === 0 ? String(step.content || '') : null;
  }
  return null;
}

function extractActivity(steps) {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (!step || typeof step !== 'object') continue;
    if (step.type === 'USER_INPUT') return { activity: '', activityKind: '' };
    if (step.type !== 'PLANNER_RESPONSE') continue;
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
    if (calls.some((tc) => tc?.name === 'swarm_wait')) return { activity: '', activityKind: '' };
    const labeled = calls.filter((tc) => describeToolCall(tc)).pop();
    const label = labeled ? describeToolCall(labeled) : '';
    const heading = thinkingHeading(step.thinking);
    if (label) return { activity: label, activityKind: 'tool' };
    if (heading) return { activity: heading, activityKind: 'thinking' };
  }
  return { activity: '', activityKind: '' };
}

function buildTopConsumers(items, blockTokens, contextWindow) {
  if (!items.length || blockTokens <= 0) return [];
  return [...items]
    .filter((item) => item.tokens > 0)
    .sort((a, b) => (b.tokens - a.tokens) || (b.stepIndex - a.stepIndex))
    .slice(0, 5)
    .map((item) => ({
      id: item.id,
      label: item.label,
      detail: item.detail,
      toolName: item.toolName || null,
      stepIndex: item.stepIndex,
      tokens: item.tokens,
      percentOfBlock: round1((item.tokens / blockTokens) * 100),
      percentOfWindow: contextWindow > 0 ? round1((item.tokens / contextWindow) * 100) : 0,
      fileUri: item.fileUri || null,
    }));
}

export function createEmptyContext(modelId = '', displayNamesMap = null) {
  const model = resolveModelSpec(modelId, displayNamesMap);
  const contextWindow = model.contextWindow;
  return {
    model,
    context: {
      usedTokens: 0,
      lastApiPromptTokens: 0,
      pendingDeltaTokens: 0,
      contextWindow,
      headroomTokens: contextWindow,
      usedPercent: 0,
      headroomPercent: 100,
      health: 'healthy',
      loadTier: 'light',
      compactionThresholdPct: DEFAULT_COMPACTION_PCT,
      warningThresholdPct: DEFAULT_WARNING_PCT,
      compactionCount: 0,
      compactions: [],
      hasEstimates: false,
      accuracyNote: 'No model invocations recorded yet.',
      avgTurnTokens: 0,
      estimatedTurnsRemaining: null,
      lastDeltaTokens: 0,
      cumulative: {
        totalInputTokens: 0,
        totalCacheReadTokens: 0,
        totalOutputTokens: 0,
        cacheHitRatePct: 0,
        invocations: 0,
        totalSteps: 0,
      },
      blocks: {
        system: {
          tokens: 0,
          percent: 0,
          exact: true,
          calibrated: false,
          count: 0,
          meta: '0 items',
          subSplits: [],
          topConsumers: [],
        },
        tools: {
          tokens: 0,
          percent: 0,
          exact: true,
          calibrated: false,
          count: 0,
          meta: '0 calls',
          subSplits: [],
          topConsumers: [],
        },
        user: {
          tokens: 0,
          percent: 0,
          exact: true,
          calibrated: false,
          count: 0,
          meta: '0 messages',
          subSplits: [],
          topConsumers: [],
        },
        agent: {
          tokens: 0,
          percent: 0,
          exact: true,
          calibrated: false,
          count: 0,
          thinkingTokens: 0,
          replyTokens: 0,
          meta: '0 turns',
          subSplits: [],
          topConsumers: [],
        },
        headroom: {
          tokens: contextWindow,
          percent: 100,
          exact: !model.contextWindowEstimated,
          meta: '100% free',
        },
      },
    },
  };
}

export function parseTranscriptLines(rawLines, options = {}) {
  const now = options.now ?? Date.now();
  const mtime = options.mtime ?? 0;
  const fullPath = options.fullPath || null;
  const fallbackModelId = options.modelId || '';
  const displayNamesMap = options.displayNamesMap || null;

  const steps = [];
  for (const item of rawLines || []) {
    if (item && typeof item === 'object') {
      steps.push(item);
      continue;
    }
    if (typeof item !== 'string' || !item.trim()) continue;
    try {
      const parsed = JSON.parse(item);
      if (parsed && typeof parsed === 'object') steps.push(parsed);
    } catch {
    }
  }

  let totalSteps = steps.length;
  const lastStepObj = steps.length ? steps[steps.length - 1] : null;
  if (lastStepObj && Number.isFinite(lastStepObj.step_index) && lastStepObj.step_index >= 0) {
    totalSteps = Math.max(totalSteps, Math.floor(lastStepObj.step_index) + 1);
  }

  const last = lastStepObj
    ? {
        type: String(lastStepObj.type || ''),
        status: String(lastStepObj.status || ''),
        error: typeof lastStepObj.error === 'string' ? oneLine(lastStepObj.error, 240) : '',
        createdAt: String(lastStepObj.created_at || ''),
      }
    : null;

  let failure = null;
  if (last) {
    const modelError = last.type === 'ERROR_MESSAGE';
    const settledToolError = last.status === 'ERROR' && mtime > 0 && now - mtime >= STEP_ERROR_SETTLE_MS;
    if (modelError || settledToolError) {
      const text = last.error || (modelError ? 'model error' : 'step failed');
      failure = { kind: QUOTA_RE.test(text) ? 'quota' : 'error', text };
    }
  }

  const quotaEvents = [];
  const quotaSnapshots = [];
  const subagentInvocations = [];
  const plannerIndices = [];
  let firstUserText = '';
  let latestModelId = fallbackModelId;

  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;

  let activePlanner = null;
  let genericOffset = 0;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const stepIdx = Number.isFinite(step.step_index) ? step.step_index : i;

    if (step.type === 'USER_INPUT' && !firstUserText) {
      firstUserText = extractUserPromptSummary(step.content);
    }

    if (step.type === 'SYSTEM_MESSAGE' && typeof step.content === 'string') {
      const qEv = extractSystemQuotaEvent(step.content, step.created_at);
      if (qEv) quotaEvents.push(qEv);
    }

    if (step.type === 'ERROR_MESSAGE') {
      const errText = oneLine(step.error || step.content || 'Model error', 180);
      if (QUOTA_RE.test(errText)) {
        quotaEvents.push({
          kind: 'exhausted',
          message: errText,
          timestamp: String(step.created_at || ''),
        });
      }
    }

    if (step.type === 'PLANNER_RESPONSE') {
      plannerIndices.push(i);
      activePlanner = step;
      genericOffset = 0;
      if (typeof step.model === 'string' && step.model.trim()) {
        latestModelId = step.model.trim();
      }
      totalInputTokens += Math.max(0, Number(step.input_tokens) || 0);
      totalCacheReadTokens += Math.max(0, Number(step.cache_read_tokens) || 0);
      totalOutputTokens += Math.max(0, Number(step.output_tokens) || 0);
    } else if (step.type === 'GENERIC' && activePlanner) {
      const calls = Array.isArray(activePlanner.tool_calls) ? activePlanner.tool_calls : [];
      const tc = calls[genericOffset] || null;
      genericOffset++;
      if (tc?.name === 'swarm' && unquote(tc.args?.action) === 'models') {
        let snap = null;
        const parsed = parseJsonPayloadFromGeneric(step.content);
        if (parsed && parsed.quotas && typeof parsed.quotas === 'object') {
          snap = {
            observedAt: String(step.created_at || activePlanner.created_at || ''),
            models: Array.isArray(parsed.models) ? parsed.models : [],
            displayNames:
              parsed.display_names && typeof parsed.display_names === 'object' ? parsed.display_names : {},
            quotas: parsed.quotas,
            quotaNote: typeof parsed.quota_note === 'string' ? parsed.quota_note : null,
          };
        } else if (Array.isArray(step.truncated_fields) && step.truncated_fields.includes('content')) {
          snap = tryExtractQuotaSnapshotFromFull(fullPath, stepIdx);
        }
        if (snap) quotaSnapshots.push(snap);
      } else if (tc?.name === 'invoke_subagent') {
        subagentInvocations.push(...extractSubagentInfo(tc, step.content, stepIdx));
      }
    }
  }

  const latestDisplayNames = quotaSnapshots.length
    ? { ...(displayNamesMap || {}), ...quotaSnapshots[quotaSnapshots.length - 1].displayNames }
    : displayNamesMap;
  const modelSpec = resolveModelSpec(latestModelId, latestDisplayNames);
  const contextWindow = modelSpec.contextWindow;

  let basePromptTokens = 0;
  let skillsRulesTokens = 0;
  let systemInjectedTokens = 0;
  let toolSchemasTokens = 0;
  let toolCallsTokens = 0;
  let userTokens = 0;
  let thinkingTokens = 0;
  let replyTokens = 0;

  let systemMsgCount = 0;
  let toolCallCount = 0;
  let userMsgCount = 0;
  let agentTurnCount = 0;

  const consumers = {
    system: [],
    tools: [],
    user: [],
    agent: [],
  };
  const compactions = [];
  const positiveDeltas = [];

  let bytesPerToken = DEFAULT_BYTES_PER_TOKEN;
  let lastApiPromptTokens = 0;
  let lastDeltaTokens = 0;
  let latestCacheHitRatePct = 0;
  let pendingDeltaTokens = 0;

  const addAllocatedItem = (item, tokens) => {
    if (tokens <= 0 && !item.alwaysCount) return;
    if (item.bucket === 'system_injected') {
      systemInjectedTokens += tokens;
      if (item.consumer) consumers.system.push({ ...item.consumer, tokens });
    } else if (item.bucket === 'tool_calls') {
      toolCallsTokens += tokens;
      if (item.consumer) consumers.tools.push({ ...item.consumer, tokens });
    } else if (item.bucket === 'user') {
      userTokens += tokens;
      if (item.consumer) consumers.user.push({ ...item.consumer, tokens });
    } else if (item.bucket === 'thinking') {
      thinkingTokens += tokens;
      if (item.consumer) consumers.agent.push({ ...item.consumer, tokens });
    } else if (item.bucket === 'replies') {
      replyTokens += tokens;
      if (item.consumer) consumers.agent.push({ ...item.consumer, tokens });
    }
  };

  const collectStepsBetween = (startIdx, endIdx, prevPlanner) => {
    const items = [];
    if (prevPlanner) {
      const pStepIdx = Number.isFinite(prevPlanner.step_index) ? prevPlanner.step_index : startIdx - 1;
      const tBytes = reconstructedLength(prevPlanner.thinking);
      const rBytes = reconstructedLength(prevPlanner.content);
      const calls = Array.isArray(prevPlanner.tool_calls) ? prevPlanner.tool_calls : [];
      if (tBytes > 0) {
        items.push({
          bucket: 'thinking',
          bytes: tBytes,
          consumer: {
            id: `step-${pStepIdx}-think`,
            label: thinkingHeading(prevPlanner.thinking) || `Thinking (turn #${agentTurnCount + 1})`,
            detail: `step #${pStepIdx} · reasoning`,
            toolName: null,
            stepIndex: pStepIdx,
            fileUri: null,
          },
        });
      }
      if (rBytes > 0) {
        items.push({
          bucket: 'replies',
          bytes: rBytes,
          consumer: {
            id: `step-${pStepIdx}-reply`,
            label: oneLine(prevPlanner.content, 56),
            detail: `step #${pStepIdx} · reply`,
            toolName: null,
            stepIndex: pStepIdx,
            fileUri: null,
          },
        });
      }
      for (let ci = 0; ci < calls.length; ci++) {
        const tc = calls[ci];
        const tcBytes = reconstructedJsonLength(tc);
        if (tcBytes <= 0) continue;
        const { label, detail } = consumerLabelForTool(tc, pStepIdx);
        items.push({
          bucket: 'tool_calls',
          bytes: tcBytes,
          consumer: {
            id: `step-${pStepIdx}-call-${ci}`,
            label,
            detail: `${detail} · args`,
            toolName: tc?.name || null,
            stepIndex: pStepIdx,
            fileUri: extractFilePath(tc),
          },
        });
      }
    }

    let pairedOffset = 0;
    const prevCalls = Array.isArray(prevPlanner?.tool_calls) ? prevPlanner.tool_calls : [];

    for (let i = startIdx; i < endIdx; i++) {
      const step = steps[i];
      const stepIdx = Number.isFinite(step.step_index) ? step.step_index : i;

      if (step.type === 'USER_INPUT') {
        userMsgCount++;
        const bytes = Math.max(1, reconstructedLength(step.content));
        items.push({
          bucket: 'user',
          bytes,
          consumer: {
            id: `step-${stepIdx}`,
            label: extractUserPromptSummary(step.content),
            detail: `step #${stepIdx}`,
            toolName: null,
            stepIndex: stepIdx,
            fileUri: null,
          },
        });
      } else if (step.type === 'SYSTEM_MESSAGE') {
        systemMsgCount++;
        const bytes = Math.max(1, reconstructedLength(step.content));
        items.push({
          bucket: 'system_injected',
          bytes,
          consumer: {
            id: `step-${stepIdx}`,
            label: summarizeSystemMessage(step.content),
            detail: `step #${stepIdx}`,
            toolName: null,
            stepIndex: stepIdx,
            fileUri: null,
          },
        });
      } else if (step.type === 'GENERIC') {
        const tc = prevCalls[pairedOffset] || null;
        pairedOffset++;
        toolCallCount++;
        const bytes = Math.max(1, reconstructedLength(step.content));
        const { label, detail } = consumerLabelForTool(tc, stepIdx);
        items.push({
          bucket: 'tool_calls',
          bytes,
          consumer: {
            id: `step-${stepIdx}`,
            label,
            detail,
            toolName: tc?.name || null,
            stepIndex: stepIdx,
            fileUri: extractFilePath(tc),
          },
        });
      }
    }
    return items;
  };

  const rescaleHistoryToTarget = (targetPromptTotal) => {
    const currentBase = basePromptTokens + skillsRulesTokens + toolSchemasTokens;
    const baseTarget = Math.min(currentBase, targetPromptTotal);
    if (baseTarget !== currentBase) {
      const [bp, sr, ts] = allocateExact(baseTarget, [basePromptTokens, skillsRulesTokens, toolSchemasTokens]);
      basePromptTokens = bp;
      skillsRulesTokens = sr;
      toolSchemasTokens = ts;
    }
    const nonBaseTarget = Math.max(0, targetPromptTotal - (basePromptTokens + skillsRulesTokens + toolSchemasTokens));
    const nonBaseCurrent = [
      systemInjectedTokens,
      toolCallsTokens,
      userTokens,
      thinkingTokens,
      replyTokens,
    ];
    const nonBaseSum = nonBaseCurrent.reduce((a, b) => a + b, 0);

    if (nonBaseSum > 0) {
      const ratio = nonBaseTarget / nonBaseSum;
      const [si, tc, us, th, rp] = allocateExact(nonBaseTarget, nonBaseCurrent);
      systemInjectedTokens = si;
      toolCallsTokens = tc;
      userTokens = us;
      thinkingTokens = th;
      replyTokens = rp;
      for (const list of Object.values(consumers)) {
        for (const c of list) {
          c.tokens = Math.max(0, Math.round(c.tokens * ratio));
        }
      }
    } else if (nonBaseTarget > 0) {
      systemInjectedTokens += nonBaseTarget;
    }
  };

  if (plannerIndices.length === 0) {
    const preItems = collectStepsBetween(0, steps.length, null);
    for (const item of preItems) {
      const est = Math.max(1, Math.round(item.bytes / bytesPerToken));
      addAllocatedItem(item, est);
      pendingDeltaTokens += est;
    }
  } else {
    const p0Idx = plannerIndices[0];
    const p0 = steps[p0Idx];
    const prompt0 = Math.max(0, (Number(p0.input_tokens) || 0) + (Number(p0.cache_read_tokens) || 0));
    agentTurnCount++;

    const preItems = collectStepsBetween(0, p0Idx, null);
    const preBytes = preItems.reduce((acc, it) => acc + it.bytes, 0);
    const rawPreEst = preBytes > 0 ? Math.max(1, Math.round(preBytes / DEFAULT_BYTES_PER_TOKEN)) : 0;
    const preTokens = Math.min(rawPreEst, prompt0);
    const baseOverhead = Math.max(0, prompt0 - preTokens);

    toolSchemasTokens = Math.round(baseOverhead * 0.34);
    basePromptTokens = Math.round(baseOverhead * 0.46);
    skillsRulesTokens = Math.max(0, baseOverhead - toolSchemasTokens - basePromptTokens);

    if (preItems.length > 0 && preTokens > 0) {
      const allocs = allocateExact(preTokens, preItems.map((it) => it.bytes));
      for (let i = 0; i < preItems.length; i++) {
        addAllocatedItem(preItems[i], allocs[i]);
      }
    }

    lastApiPromptTokens = prompt0;
    lastDeltaTokens = prompt0;
    latestCacheHitRatePct = prompt0 > 0 ? round1(((Number(p0.cache_read_tokens) || 0) / prompt0) * 100) : 0;

    for (let k = 1; k < plannerIndices.length; k++) {
      const prevIdx = plannerIndices[k - 1];
      const currIdx = plannerIndices[k];
      const prevPlanner = steps[prevIdx];
      const currPlanner = steps[currIdx];
      const promptK = Math.max(0, (Number(currPlanner.input_tokens) || 0) + (Number(currPlanner.cache_read_tokens) || 0));
      const currStepIdx = Number.isFinite(currPlanner.step_index) ? currPlanner.step_index : currIdx;
      agentTurnCount++;

      const intervalItems = collectStepsBetween(prevIdx + 1, currIdx, prevPlanner);

      if (promptK < lastApiPromptTokens * 0.85 && lastApiPromptTokens > 0) {
        compactions.push({
          stepIndex: currStepIdx,
          beforeTokens: lastApiPromptTokens,
          afterTokens: promptK,
          timestamp: String(currPlanner.created_at || ''),
        });
        rescaleHistoryToTarget(promptK);
        lastDeltaTokens = promptK - lastApiPromptTokens;
      } else if (promptK < lastApiPromptTokens) {
        rescaleHistoryToTarget(promptK);
        lastDeltaTokens = promptK - lastApiPromptTokens;
      } else {
        const exactDelta = promptK - lastApiPromptTokens;
        if (exactDelta > 0) {
          positiveDeltas.push(exactDelta);
          if (intervalItems.length > 0) {
            const weights = intervalItems.map((it) => Math.max(1, it.bytes));
            const sumW = weights.reduce((a, b) => a + b, 0);
            const allocs = allocateExact(exactDelta, weights);
            for (let i = 0; i < intervalItems.length; i++) {
              addAllocatedItem(intervalItems[i], allocs[i]);
            }
            if (sumW > 100 && exactDelta > 50) {
              const observedRatio = sumW / exactDelta;
              bytesPerToken = Math.max(2.0, Math.min(5.5, 0.7 * bytesPerToken + 0.3 * observedRatio));
            }
          } else {
            systemInjectedTokens += exactDelta;
          }
        }
        lastDeltaTokens = exactDelta;
      }

      lastApiPromptTokens = promptK;
      latestCacheHitRatePct = promptK > 0
        ? round1(((Number(currPlanner.cache_read_tokens) || 0) / promptK) * 100)
        : 0;
    }

    const lastIdx = plannerIndices[plannerIndices.length - 1];
    const lastPlanner = steps[lastIdx];
    const hasTrailing = lastIdx < steps.length - 1;
    if (hasTrailing) {
      const trailingItems = collectStepsBetween(lastIdx + 1, steps.length, lastPlanner);
      for (const item of trailingItems) {
        const est = Math.max(1, Math.round(item.bytes / bytesPerToken));
        addAllocatedItem(item, est);
        pendingDeltaTokens += est;
      }
    }
  }

  const systemTokens = basePromptTokens + skillsRulesTokens + systemInjectedTokens;
  const toolsTokens = toolSchemasTokens + toolCallsTokens;
  const agentTokens = thinkingTokens + replyTokens;
  const usedTokens = systemTokens + toolsTokens + userTokens + agentTokens;
  const headroomTokens = Math.max(0, contextWindow - usedTokens);
  const usedPercent = contextWindow > 0 ? round1((usedTokens / contextWindow) * 100) : 0;
  const headroomPercent = contextWindow > 0 ? round1((headroomTokens / contextWindow) * 100) : 0;

  const avgTurnTokens = positiveDeltas.length > 0
    ? Math.round(positiveDeltas.reduce((a, b) => a + b, 0) / positiveDeltas.length)
    : plannerIndices.length > 0
      ? Math.round(Math.max(0, usedTokens - (basePromptTokens + skillsRulesTokens + toolSchemasTokens)) / plannerIndices.length)
      : 0;

  const estimatedTurnsRemaining = avgTurnTokens > 0 ? Math.floor(headroomTokens / avgTurnTokens) : null;

  const pctOfWin = (t) => (contextWindow > 0 ? round1((t / contextWindow) * 100) : 0);

  const systemSubSplits = [];
  if (basePromptTokens > 0) {
    systemSubSplits.push({ key: 'base_prompt', label: 'Base system prompt', tokens: basePromptTokens, percent: pctOfWin(basePromptTokens) });
  }
  if (skillsRulesTokens > 0) {
    systemSubSplits.push({ key: 'skills_rules', label: 'Rules & skills metadata', tokens: skillsRulesTokens, percent: pctOfWin(skillsRulesTokens) });
  }
  if (systemInjectedTokens > 0) {
    systemSubSplits.push({ key: 'injected', label: 'Injected system messages', tokens: systemInjectedTokens, percent: pctOfWin(systemInjectedTokens) });
  }

  const toolsSubSplits = [];
  if (toolSchemasTokens > 0) {
    toolsSubSplits.push({ key: 'schemas', label: 'Tool declarations / schemas', tokens: toolSchemasTokens, percent: pctOfWin(toolSchemasTokens) });
  }
  if (toolCallsTokens > 0) {
    toolsSubSplits.push({ key: 'calls', label: 'Tool calls & outputs', tokens: toolCallsTokens, percent: pctOfWin(toolCallsTokens) });
  }

  const agentSubSplits = [];
  if (thinkingTokens > 0) {
    agentSubSplits.push({ key: 'thinking', label: 'Thinking / reasoning', tokens: thinkingTokens, percent: pctOfWin(thinkingTokens) });
  }
  if (replyTokens > 0) {
    agentSubSplits.push({ key: 'replies', label: 'Visible replies', tokens: replyTokens, percent: pctOfWin(replyTokens) });
  }

  const systemMetaParts = [];
  if (basePromptTokens > 0) systemMetaParts.push('base + skills');
  if (systemMsgCount > 0) systemMetaParts.push(`${systemMsgCount} ${systemMsgCount === 1 ? 'msg' : 'msgs'}`);

  const toolsMetaParts = [];
  toolsMetaParts.push(`${toolCallCount} ${toolCallCount === 1 ? 'call' : 'calls'}`);
  if (toolSchemasTokens > 0) toolsMetaParts.push('schemas');

  const agentMeta = thinkingTokens > 0
    ? `${agentTurnCount} ${agentTurnCount === 1 ? 'turn' : 'turns'} (${formatCompactTokens(thinkingTokens)} thk)`
    : `${agentTurnCount} ${agentTurnCount === 1 ? 'turn' : 'turns'}`;

  const headroomMeta = estimatedTurnsRemaining != null
    ? `~${estimatedTurnsRemaining} ${estimatedTurnsRemaining === 1 ? 'turn' : 'turns'} left`
    : `${headroomPercent}% free`;

  const hasEstimates = usedTokens > 0;
  const accuracyNote = lastApiPromptTokens > 0
    ? pendingDeltaTokens > 0
      ? `Prompt baseline (${lastApiPromptTokens.toLocaleString()} tok) from API; +${pendingDeltaTokens.toLocaleString()} pending tokens and block splits are estimated.`
      : `Total prompt tokens (${lastApiPromptTokens.toLocaleString()}) from API; block splits are calibrated per turn.`
    : 'Awaiting first model call; tokens estimated from transcript bytes.';

  const idle = steps.length > 0 ? turnEnded(steps) : null;
  const replied = steps.length > 0 ? finalReplyText(steps) !== null : false;
  const { activity, activityKind } = extractActivity(steps);

  return {
    model: modelSpec,
    steps: totalSteps,
    mtime,
    idle,
    replied,
    activity,
    activityKind,
    last,
    failure,
    firstUserText,
    quotaEvents,
    quotaSnapshots,
    subagentInvocations,
    context: {
      usedTokens,
      lastApiPromptTokens,
      pendingDeltaTokens,
      contextWindow,
      headroomTokens,
      usedPercent,
      headroomPercent,
      health: healthBandOf(usedPercent),
      loadTier: loadTierOf(usedPercent),
      compactionThresholdPct: DEFAULT_COMPACTION_PCT,
      warningThresholdPct: DEFAULT_WARNING_PCT,
      compactionCount: compactions.length,
      compactions,
      hasEstimates,
      accuracyNote,
      avgTurnTokens,
      estimatedTurnsRemaining,
      lastDeltaTokens,
      cumulative: {
        totalInputTokens,
        totalCacheReadTokens,
        totalOutputTokens,
        cacheHitRatePct: latestCacheHitRatePct,
        invocations: plannerIndices.length,
        totalSteps,
      },
      blocks: {
        system: {
          tokens: systemTokens,
          percent: pctOfWin(systemTokens),
          exact: systemTokens === 0,
          calibrated: systemTokens > 0,
          count: systemMsgCount + (basePromptTokens > 0 ? 1 : 0),
          meta: systemMetaParts.join(' · ') || '0 items',
          subSplits: systemSubSplits,
          topConsumers: buildTopConsumers(consumers.system, systemTokens, contextWindow),
        },
        tools: {
          tokens: toolsTokens,
          percent: pctOfWin(toolsTokens),
          exact: toolsTokens === 0,
          calibrated: toolsTokens > 0,
          count: toolCallCount,
          meta: toolsMetaParts.join(' · '),
          subSplits: toolsSubSplits,
          topConsumers: buildTopConsumers(consumers.tools, toolsTokens, contextWindow),
        },
        user: {
          tokens: userTokens,
          percent: pctOfWin(userTokens),
          exact: userTokens === 0,
          calibrated: userTokens > 0,
          count: userMsgCount,
          meta: `${userMsgCount} ${userMsgCount === 1 ? 'message' : 'messages'}`,
          subSplits: [],
          topConsumers: buildTopConsumers(consumers.user, userTokens, contextWindow),
        },
        agent: {
          tokens: agentTokens,
          percent: pctOfWin(agentTokens),
          exact: agentTokens === 0,
          calibrated: agentTokens > 0,
          count: agentTurnCount,
          thinkingTokens,
          replyTokens,
          meta: agentMeta,
          subSplits: agentSubSplits,
          topConsumers: buildTopConsumers(consumers.agent, agentTokens, contextWindow),
        },
        headroom: {
          tokens: headroomTokens,
          percent: headroomPercent,
          exact: lastApiPromptTokens > 0 && pendingDeltaTokens === 0 && !modelSpec.contextWindowEstimated,
          meta: headroomMeta,
        },
      },
    },
  };
}

function readExact(fd, length, position) {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const n = readSync(fd, buf, total, length - total, position + total);
    if (n <= 0) return null;
    total += n;
  }
  return buf;
}

function splitCompleteLines(buf) {
  const out = [];
  for (let pos = 0; pos < buf.length;) {
    const nl = buf.indexOf(0x0a, pos);
    const end = nl < 0 ? buf.length : nl;
    if (end > pos) {
      const line = buf.toString('utf-8', pos, end);
      if (line.trim()) out.push(line);
    }
    pos = end + 1;
  }
  return out;
}

function readFullFile(filePath) {
  let fd = -1;
  try {
    fd = openSync(filePath, 'r');
    const fs = fstatSync(fd);
    const buf = readExact(fd, fs.size, 0);
    if (!buf) return null;
    const lastNl = buf.lastIndexOf(0x0a);
    const readOffset = lastNl >= 0 ? lastNl + 1 : 0;
    return {
      size: fs.size,
      mtime: fs.mtimeMs,
      ino: fs.ino,
      readOffset,
      anchor: Buffer.from(buf.subarray(Math.max(0, readOffset - ANCHOR_BYTES), readOffset)),
      headAnchor: Buffer.from(buf.subarray(0, Math.min(ANCHOR_BYTES, readOffset))),
      completeBuf: lastNl >= 0 ? buf.subarray(0, lastNl + 1) : null,
      remBuf: Buffer.from(buf.subarray(lastNl + 1)),
    };
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try { closeSync(fd); } catch {}
    }
  }
}

function readAppendedTail(filePath, hit) {
  let fd = -1;
  try {
    fd = openSync(filePath, 'r');
    const fs = fstatSync(fd);
    if (fs.ino !== hit.ino || fs.size < hit.size || hit.readOffset > fs.size) return null;
    if (hit.headAnchor.length > 0) {
      const head = readExact(fd, hit.headAnchor.length, 0);
      if (!head || !head.equals(hit.headAnchor)) return null;
    }
    if (hit.anchor.length > 0) {
      const tail = readExact(fd, hit.anchor.length, hit.readOffset - hit.anchor.length);
      if (!tail || !tail.equals(hit.anchor)) return null;
    }
    const slice = readExact(fd, fs.size - hit.readOffset, hit.readOffset);
    if (!slice) return null;
    if (hit.rem.length > 0 && (slice.length < hit.rem.length || !slice.subarray(0, hit.rem.length).equals(hit.rem))) {
      return null;
    }
    const lastNl = slice.lastIndexOf(0x0a);
    let readOffset = hit.readOffset;
    let anchor = hit.anchor;
    let headAnchor = hit.headAnchor;
    let completeBuf = null;
    if (lastNl >= 0) {
      const completeLen = lastNl + 1;
      completeBuf = slice.subarray(0, completeLen);
      readOffset = hit.readOffset + completeLen;
      if (completeLen >= ANCHOR_BYTES) {
        anchor = Buffer.from(slice.subarray(completeLen - ANCHOR_BYTES, completeLen));
      } else {
        const keep = Buffer.concat([hit.anchor, slice.subarray(0, completeLen)]);
        anchor = Buffer.from(keep.subarray(Math.max(0, keep.length - ANCHOR_BYTES)));
      }
      if (headAnchor.length < ANCHOR_BYTES) {
        const keep = Buffer.concat([headAnchor, slice.subarray(0, completeLen)]);
        headAnchor = Buffer.from(keep.subarray(0, Math.min(ANCHOR_BYTES, keep.length)));
      }
    }
    return {
      size: fs.size,
      mtime: fs.mtimeMs,
      ino: fs.ino,
      readOffset,
      anchor,
      headAnchor,
      completeBuf,
      remBuf: Buffer.from(slice.subarray(lastNl + 1)),
    };
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try { closeSync(fd); } catch {}
    }
  }
}

const transcriptCache = new Map();

export function clearTranscriptCache() {
  transcriptCache.clear();
}

export function analyzeTranscript(filePath, options = {}) {
  const s = statOf(filePath);
  if (s.size < 0) {
    transcriptCache.delete(filePath);
    return null;
  }

  const optKey = `${options.modelId || ''}`;
  const hit = transcriptCache.get(filePath);
  if (hit && hit.size === s.size && hit.mtime === s.mtime && hit.ino === s.ino && hit.optKey === optKey) {
    transcriptCache.delete(filePath);
    transcriptCache.set(filePath, hit);
    return hit;
  }

  let completeLines = null;
  let chunk = null;
  if (hit && hit.readOffset > 0 && s.size >= hit.size && s.ino === hit.ino) {
    const delta = readAppendedTail(filePath, hit);
    if (delta) {
      chunk = delta;
      const added = delta.completeBuf ? splitCompleteLines(delta.completeBuf) : [];
      completeLines = added.length ? hit.completeLines.concat(added) : hit.completeLines;
    }
  }

  if (!chunk) {
    chunk = readFullFile(filePath);
    if (!chunk) {
      transcriptCache.delete(filePath);
      return null;
    }
    completeLines = chunk.completeBuf ? splitCompleteLines(chunk.completeBuf) : [];
  }

  const remText = chunk.remBuf.toString('utf-8');
  const allLines = remText.trim() ? completeLines.concat([remText]) : completeLines;
  const analysis = parseTranscriptLines(allLines, {
    ...options,
    mtime: chunk.mtime,
  });

  const entry = {
    key: `${chunk.mtime}:${chunk.size}:${chunk.ino}`,
    optKey,
    size: chunk.size,
    mtime: chunk.mtime,
    ino: chunk.ino,
    readOffset: chunk.readOffset,
    anchor: chunk.anchor,
    headAnchor: chunk.headAnchor,
    rem: chunk.remBuf,
    completeLines,
    analysis,
  };

  transcriptCache.delete(filePath);
  transcriptCache.set(filePath, entry);
  if (transcriptCache.size > 256) {
    transcriptCache.delete(transcriptCache.keys().next().value);
  }
  return entry;
}

export function analyzeConversationTranscript(appData, convId, options = {}) {
  if (!appData || !isValidConversationId(convId)) return null;
  const paths = transcriptPaths(appData, convId);
  const compactStat = statOf(paths.compact);
  if (compactStat.size >= 0) {
    return analyzeTranscript(paths.compact, { ...options, fullPath: paths.full });
  }
  const fullStat = statOf(paths.full);
  if (fullStat.size >= 0) {
    return analyzeTranscript(paths.full, { ...options, fullPath: paths.full });
  }
  return null;
}
