export const CTX_THRESH_CAUTION = 65;
export const CTX_THRESH_HIGH = 80;
export const CTX_THRESH_CRIT = 93;
export const DEFAULT_WARNING_PCT = 80;
export const DEFAULT_COMPACTION_PCT = 90;

const EXACT_MODELS = {
  'claude-opus-5-5-high': { displayName: 'Claude Opus 5.5 (High)', contextWindow: 1_000_000 },
  'claude-opus-5-5-medium': { displayName: 'Claude Opus 5.5 (Medium)', contextWindow: 1_000_000 },
  'claude-opus-5-5-low': { displayName: 'Claude Opus 5.5 (Low)', contextWindow: 1_000_000 },
  'claude-sonnet-5-5-high': { displayName: 'Claude Sonnet 5.5 (High)', contextWindow: 1_000_000 },
  'claude-sonnet-5-5-medium': { displayName: 'Claude Sonnet 5.5 (Medium)', contextWindow: 1_000_000 },
  'claude-sonnet-5-5-low': { displayName: 'Claude Sonnet 5.5 (Low)', contextWindow: 1_000_000 },
  'gemini-4-carbon-high': { displayName: 'Gemini 4 Carbon (High)', contextWindow: 1_000_000 },
  'gemini-4-carbon-medium': { displayName: 'Gemini 4 Carbon (Medium)', contextWindow: 1_000_000 },
  'gemini-4-carbon-low': { displayName: 'Gemini 4 Carbon (Low)', contextWindow: 1_000_000 },
  'gemini-4-hydrogen-xhigh': { displayName: 'Gemini 4 Hydrogen (XHigh)', contextWindow: 1_000_000 },
  'gemini-4-hydrogen-high': { displayName: 'Gemini 4 Hydrogen (High)', contextWindow: 1_000_000 },
  'gemini-4-hydrogen-medium': { displayName: 'Gemini 4 Hydrogen (Medium)', contextWindow: 1_000_000 },
  'gemini-4-hydrogen-low': { displayName: 'Gemini 4 Hydrogen (Low)', contextWindow: 1_000_000 },
  'gemini-4-neon-xhigh': { displayName: 'Gemini 4 Neon (XHigh)', contextWindow: 1_000_000 },
  'gemini-4-neon-high': { displayName: 'Gemini 4 Neon (High)', contextWindow: 1_000_000 },
  'gemini-4-neon-medium': { displayName: 'Gemini 4 Neon (Medium)', contextWindow: 1_000_000 },
  'gemini-4-neon-low': { displayName: 'Gemini 4 Neon (Low)', contextWindow: 1_000_000 },
  'gemini-pro-orchestrator': { displayName: 'Orchestrator (Carbon)', contextWindow: 1_000_000 },
  'gemini-pro-orchestrator-argon': { displayName: 'Orchestrator (Argon)', contextWindow: 1_000_000 },
  'gemini-pro-orchestrator-neon': { displayName: 'Orchestrator (Neon)', contextWindow: 1_000_000 },
};

const LEVEL_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
};

function humanizeModelId(rawId) {
  const parts = String(rawId || '').trim().split(/[-_]+/).filter(Boolean);
  if (!parts.length) return 'Unknown model';
  const last = parts[parts.length - 1].toLowerCase();
  let suffix = '';
  if (LEVEL_LABELS[last] && parts.length > 2) {
    suffix = ` (${LEVEL_LABELS[last]})`;
    parts.pop();
  }
  const base = parts
    .map((p) => (/^\d+$/.test(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)))
    .join(' ')
    .replace(/\b(\d+)\s+(\d+)\b/g, '$1.$2');
  return `${base}${suffix}`;
}

export function resolveModelSpec(modelId, displayNamesMap = null) {
  const raw = typeof modelId === 'string' ? modelId.trim() : '';
  if (!raw) {
    return {
      id: 'unknown',
      displayName: 'Unknown model',
      contextWindow: 1_000_000,
      contextWindowEstimated: true,
    };
  }

  const lower = raw.toLowerCase();
  const overrideName = displayNamesMap && typeof displayNamesMap[raw] === 'string'
    ? displayNamesMap[raw]
    : null;

  if (Object.hasOwn(EXACT_MODELS, lower)) {
    const spec = EXACT_MODELS[lower];
    return {
      id: raw,
      displayName: overrideName || spec.displayName,
      contextWindow: spec.contextWindow,
      contextWindowEstimated: false,
    };
  }

  if (/^gemini-(?:4|3|2\.5|pro-orchestrator)/.test(lower)) {
    return {
      id: raw,
      displayName: overrideName || humanizeModelId(raw),
      contextWindow: 1_000_000,
      contextWindowEstimated: false,
    };
  }

  if (/^claude-(?:opus|sonnet)-5(?:[-.]5)?/.test(lower)) {
    return {
      id: raw,
      displayName: overrideName || humanizeModelId(raw),
      contextWindow: 1_000_000,
      contextWindowEstimated: false,
    };
  }

  if (/^claude-(?:3|sonnet-4|opus-4|haiku-4)/.test(lower)) {
    const is1m = /(?:^|[-_])1m(?:$|[-_])/.test(lower);
    return {
      id: raw,
      displayName: overrideName || humanizeModelId(raw),
      contextWindow: is1m ? 1_000_000 : 200_000,
      contextWindowEstimated: false,
    };
  }

  return {
    id: raw,
    displayName: overrideName || humanizeModelId(raw),
    contextWindow: 1_000_000,
    contextWindowEstimated: true,
  };
}

export function healthBandOf(usedPercent) {
  const pct = Number(usedPercent) || 0;
  if (pct >= CTX_THRESH_CRIT) return 'critical';
  if (pct >= CTX_THRESH_HIGH) return 'high';
  if (pct >= CTX_THRESH_CAUTION) return 'caution';
  return 'healthy';
}

export function loadTierOf(usedPercent) {
  const pct = Number(usedPercent) || 0;
  if (pct >= CTX_THRESH_HIGH) return 'heavy';
  if (pct >= 40) return 'normal';
  return 'light';
}

export function round1(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

export function formatCompactTokens(tokens) {
  const n = Math.max(0, Math.round(Number(tokens) || 0));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function modelFamilyKey(modelId) {
  const lower = String(modelId || '').toLowerCase();
  if (lower.startsWith('gemini-4-') || lower.startsWith('gemini-pro-orchestrator')) return 'gemini-4';
  if (lower.startsWith('claude-opus-5-5') || lower.startsWith('claude-sonnet-5-5')) return 'claude-5-5';
  if (lower.startsWith('gemini-2.5') || lower.startsWith('gemini-3')) return 'gemini-legacy';
  if (lower.startsWith('claude-')) return 'claude-legacy';
  return lower || 'other';
}
