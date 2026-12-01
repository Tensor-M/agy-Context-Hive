import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { listLocalConversations } from './appdata.mjs';
import { modelFamilyKey, resolveModelSpec } from './models.mjs';
import { analyzeConversationTranscript } from './transcript.mjs';

const RECENT_SCAN_TTL_MS = 15_000;
const STALE_RESET_GRACE_MS = 5 * 60 * 1000;
const SETTINGS_TTL_MS = 30_000;

let recentScanCache = { key: '', at: 0, snapshot: null };
let settingsCache = { at: 0, aiCreditsEnabled: null };

export function clearQuotasCache() {
  recentScanCache = { key: '', at: 0, snapshot: null };
  settingsCache = { at: 0, aiCreditsEnabled: null };
}

function parsePercent(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.min(100, Math.round(raw)));
  }
  if (typeof raw === 'string') {
    const m = raw.match(/(\d+(?:\.\d+)?)/);
    if (m) return Math.max(0, Math.min(100, Math.round(Number(m[1]))));
  }
  return null;
}

function readAiCreditsPreference(now = Date.now(), env = process.env) {
  if (env.CONTEXT_HIVE_APP_DATA_DIR) return null;
  if (settingsCache.at && now - settingsCache.at < SETTINGS_TTL_MS) {
    return settingsCache.aiCreditsEnabled;
  }
  const home = homedir();
  const candidates = [
    join(home, '.gemini', 'antigravity-cli', 'settings.json'),
    join(home, '.gemini', 'config', 'config.json'),
  ];
  let result = null;
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf-8'));
      const val =
        parsed?.useAiCredits ??
        parsed?.useG1Credits ??
        parsed?.userSettings?.useAiCredits ??
        parsed?.userSettings?.useG1Credits;
      if (typeof val === 'boolean') {
        result = val;
        break;
      }
    } catch {
    }
  }
  settingsCache = { at: now, aiCreditsEnabled: result };
  return result;
}

function scanRecentTranscriptsForQuota(appDataDirs, now = Date.now()) {
  const key = appDataDirs.join('\0');
  if (recentScanCache.key === key && now - recentScanCache.at < RECENT_SCAN_TTL_MS) {
    return recentScanCache.snapshot;
  }

  let newest = null;
  let newestMs = -1;
  const recent = listLocalConversations(appDataDirs, 8);
  for (const item of recent) {
    const entry = analyzeConversationTranscript(item.appData, item.conversationId);
    const snaps = entry?.analysis?.quotaSnapshots || [];
    for (const snap of snaps) {
      const ts = Date.parse(snap.observedAt || '') || item.mtime || 0;
      if (ts > newestMs) {
        newestMs = ts;
        newest = { ...snap, observedAt: snap.observedAt || new Date(ts).toISOString() };
      }
    }
  }

  recentScanCache = { key, at: now, snapshot: newest };
  return newest;
}

const FAMILY_LABELS = {
  'gemini-4': 'Gemini 4 Pool',
  'claude-5-5': 'Claude 5.5 Pool (Opus / Sonnet)',
  'gemini-legacy': 'Gemini Pool',
  'claude-legacy': 'Claude Pool',
};

function groupQuotaModels(snapshot, activeModelId) {
  const quotasMap = snapshot?.quotas && typeof snapshot.quotas === 'object' ? snapshot.quotas : {};
  const displayNames = snapshot?.displayNames && typeof snapshot.displayNames === 'object' ? snapshot.displayNames : {};
  const activeLower = String(activeModelId || '').toLowerCase();

  const pools = new Map();
  for (const [modelId, q] of Object.entries(quotasMap)) {
    if (!q || typeof q !== 'object') continue;
    const remainingPercent = parsePercent(q.quota_remaining ?? q.remainingPercent);
    if (remainingPercent === null) continue;
    const resetsAt = typeof q.quota_resets === 'string' && q.quota_resets.trim() ? q.quota_resets.trim() : null;
    const quotaNote = typeof q.quota_note === 'string' && q.quota_note.trim() ? q.quota_note.trim() : null;
    const family = modelFamilyKey(modelId);
    const poolKey = `${family}|${remainingPercent}|${resetsAt || ''}|${quotaNote || ''}`;

    let pool = pools.get(poolKey);
    if (!pool) {
      pool = {
        family,
        remainingPercent,
        resetsAt,
        quotaNote,
        poolModels: [],
        containsActive: false,
      };
      pools.set(poolKey, pool);
    }
    pool.poolModels.push(modelId);
    if (activeLower && modelId.toLowerCase() === activeLower) {
      pool.containsActive = true;
    }
  }

  const rows = [];
  for (const pool of pools.values()) {
    const repId = pool.containsActive ? activeModelId : pool.poolModels[0];
    const spec = resolveModelSpec(repId, displayNames);
    let displayName;
    if (pool.poolModels.length === 1) {
      displayName = spec.displayName;
    } else if (pool.containsActive) {
      const famLabel = FAMILY_LABELS[pool.family];
      displayName = famLabel ? `${spec.displayName} · ${famLabel}` : spec.displayName;
    } else {
      displayName = FAMILY_LABELS[pool.family] || `${spec.displayName} (+${pool.poolModels.length - 1})`;
    }
    rows.push({
      id: repId,
      displayName,
      poolModels: pool.poolModels,
      remainingPercent: pool.remainingPercent,
      resetsAt: pool.resetsAt,
      isActiveModel: pool.containsActive,
      quotaNote: pool.quotaNote,
    });
  }

  rows.sort((a, b) => {
    if (a.isActiveModel !== b.isActiveModel) return a.isActiveModel ? -1 : 1;
    if (a.remainingPercent !== b.remainingPercent) return a.remainingPercent - b.remainingPercent;
    return a.displayName.localeCompare(b.displayName);
  });

  return rows;
}

export function collectQuotas({
  activeModelId = '',
  agentEntries = [],
  appDataDirs = [],
  scanGlobal = true,
  now = Date.now(),
  env = process.env,
}) {
  let newestSnap = null;
  let newestMs = -1;
  const warnings = [];
  const seenWarnings = new Set();

  for (const entry of agentEntries) {
    const analysis = entry?.analysis;
    if (!analysis) continue;
    for (const snap of analysis.quotaSnapshots || []) {
      const ts = Date.parse(snap.observedAt || '') || analysis.mtime || 0;
      if (ts > newestMs) {
        newestMs = ts;
        newestSnap = {
          ...snap,
          observedAt: snap.observedAt || (ts > 0 ? new Date(ts).toISOString() : null),
        };
      }
    }
    for (const ev of analysis.quotaEvents || []) {
      const key = `${entry.agentId}|${ev.kind}|${ev.message}`;
      if (seenWarnings.has(key)) continue;
      seenWarnings.add(key);
      warnings.push({
        agentId: entry.agentId,
        agentName: entry.agentName,
        kind: ev.kind,
        message: ev.message,
        timestamp: ev.timestamp || '',
      });
    }
  }

  if (!newestSnap && scanGlobal && appDataDirs.length > 0) {
    newestSnap = scanRecentTranscriptsForQuota(appDataDirs, now);
  }

  const aiCreditsEnabled = readAiCreditsPreference(now, env);

  if (!newestSnap) {
    return {
      available: false,
      status: 'unavailable',
      source: 'none',
      reason:
        'No quota snapshot yet. Quotas update after a swarm model check or quota event.',
      observedAt: null,
      plan: aiCreditsEnabled === null
        ? null
        : {
            tierName: null,
            aiCreditsEnabled,
            creditsRemaining: null,
            quotaNote: null,
          },
      models: [],
      warnings,
    };
  }

  const models = groupQuotaModels(newestSnap, activeModelId);
  if (!models.length) {
    return {
      available: false,
      status: 'unavailable',
      source: 'none',
      reason: 'Observed quota snapshot contained no model entries.',
      observedAt: newestSnap.observedAt || null,
      plan: null,
      models: [],
      warnings,
    };
  }

  const resetTimes = models
    .map((m) => (m.resetsAt ? Date.parse(m.resetsAt) : NaN))
    .filter((ms) => Number.isFinite(ms));
  const allExpired = resetTimes.length > 0 && resetTimes.every((ms) => ms + STALE_RESET_GRACE_MS < now);

  const note = newestSnap.quotaNote || models.find((m) => m.quotaNote)?.quotaNote || null;
  const plan =
    aiCreditsEnabled !== null || note
      ? {
          tierName: null,
          aiCreditsEnabled,
          creditsRemaining: null,
          quotaNote: note,
        }
      : null;

  return {
    available: true,
    status: allExpired ? 'stale' : 'live',
    source: 'transcript_snapshot',
    reason: allExpired
      ? 'Quota snapshot is older than the last reset window.'
      : '',
    observedAt: newestSnap.observedAt || null,
    plan,
    models,
    warnings,
  };
}
