(() => {
'use strict';

const QUEEN_HUE = 46;
const WORKER_HUE_RING = Object.freeze([
  14,
  152,
  264,
  332,
  196,
  226,
  96,
  28,
  288,
  174,
  350,
  62,
]);

const HV_RING = Object.freeze([
  [0, -1],
  [1, -1],
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
]);

const HV_FEW = Object.freeze({
  1: [0],
  2: [5, 1],
  3: [0, 2, 4],
  4: [5, 1, 4, 2],
  5: [5, 0, 1, 4, 2],
});

const SQRT3_HALF = Math.sqrt(3) / 2;
let clipSeq = 0;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function hashString(str) {
  let h = 7;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h = ((h * 31) + s.charCodeAt(i)) >>> 0;
  }
  return h;
}

function workerHue(name, archetype = 'worker') {
  if (archetype === 'queen' || name === 'coordinator') return QUEEN_HUE;
  return WORKER_HUE_RING[hashString(name) % WORKER_HUE_RING.length];
}

function workerAccentColor(name, archetype = 'worker') {
  const hue = workerHue(name, archetype);
  return `hsl(${hue} 76% 56%)`;
}

function phaseDelayMs(name) {
  return -(hashString(name) % 1500);
}

function renderBrandMark() {
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M12 2 L20.5 7 V17 L12 22 L3.5 17 V7 Z"
          fill="var(--ctx-comb-fill)" stroke="var(--ctx-honey)" stroke-width="1.6" stroke-linejoin="round" />
    <ellipse cx="13.2" cy="8.8" rx="2.1" ry="3.1" transform="rotate(-14 13.2 8.8)"
             fill="var(--ctx-bee-wing)" stroke="var(--ctx-bee-wing-edge)" stroke-width="0.8" />
    <ellipse cx="12" cy="13.4" rx="5.1" ry="3.6" fill="var(--ctx-honey-bright)" stroke="var(--ctx-bee-stripe)" stroke-width="1.15" />
    <path d="M11.4 10.1 V16.7 M14.2 10.5 V16.3" stroke="var(--ctx-bee-stripe)" stroke-width="1.35" stroke-linecap="round" />
    <circle cx="9.2" cy="12.8" r="0.95" fill="var(--ctx-bee-stripe)" />
  </svg>`;
}

function renderHiveIcon() {
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M12 2.6 L15.9 4.9 V9.4 L12 11.7 L8.1 9.4 V4.9 Z"
          fill="var(--ctx-comb-fill)" stroke="var(--ctx-honey)" stroke-width="1.4" stroke-linejoin="round" />
    <path d="M7.6 10.4 L11.5 12.7 V17.2 L7.6 19.5 L3.7 17.2 V12.7 Z"
          fill="var(--ctx-comb-fill)" stroke="var(--ctx-honey)" stroke-width="1.4" stroke-linejoin="round" />
    <path d="M16.4 10.4 L20.3 12.7 V17.2 L16.4 19.5 L12.5 17.2 V12.7 Z"
          fill="var(--ctx-comb-fill)" stroke="var(--ctx-honey)" stroke-width="1.4" stroke-linejoin="round" />
  </svg>`;
}

function renderHexSwatch() {
  return `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
    <path d="M6 1 L10.5 3.6 V8.4 L6 11 L1.5 8.4 V3.6 Z"
          fill="var(--ctx-blk-headroom)" stroke="var(--ctx-honey)" stroke-width="1.25" stroke-linejoin="round" />
  </svg>`;
}

function renderBeeSvg({
  archetype = 'worker',
  name = 'bee',
  state = 'waiting',
  loadTier = 'light',
  accent = '',
  width = 44,
  height = 36,
  showShadow = true,
  phaseMs = null,
} = {}) {
  const type = ['queen', 'worker', 'scout', 'solo'].includes(archetype) ? archetype : 'worker';
  const safeState = ['working', 'waiting', 'done', 'stopped', 'killed', 'error'].includes(state) ? state : 'waiting';
  const safeLoad = ['light', 'normal', 'heavy'].includes(loadTier) ? loadTier : 'light';
  const delay = phaseMs == null ? phaseDelayMs(name) : phaseMs;
  const clipId = `ctx-bclip-${++clipSeq}`;
  const accentColor = type === 'solo' ? 'transparent' : (accent || workerAccentColor(name, type));
  const styleAttr = `--bee-accent:${esc(accentColor)};--bee-phase:${delay}ms`;

  if (type === 'queen') {
    return `<svg class="ctx-bee ctx-bee--queen" data-state="${safeState}" data-load="${safeLoad}" style="${styleAttr}"
      viewBox="0 0 56 46" width="${width}" height="${height}" aria-hidden="true">
      ${showShadow ? '<ellipse class="bee-shadow" cx="28" cy="42.2" rx="11.5" ry="2.4" />' : ''}
      <g class="bee-body-rig">
        <g class="bee-wing bee-wing--back">
          <ellipse cx="35.2" cy="14" rx="5.8" ry="8.2" transform="rotate(24 35.2 14)" />
        </g>
        <path class="bee-outline-fill" d="M43 26.8 L48 27.8 L43 29.4 Z" />
        <g class="bee-pollen">
          <circle class="pollen-ball" cx="33" cy="35.6" r="3.0" />
          <circle class="pollen-ball" cx="28.2" cy="36.1" r="2.2" />
        </g>
        <defs><clipPath id="${clipId}"><ellipse cx="28" cy="27.5" rx="15.6" ry="11.0" /></clipPath></defs>
        <ellipse class="bee-shell" cx="28" cy="27.5" rx="15.6" ry="11.0" />
        <g clip-path="url(#${clipId})">
          <ellipse class="bee-specular" cx="24" cy="20.6" rx="9.8" ry="3.5" />
          <path class="bee-stripe" d="M26.2 15 Q29.4 27.5 26.2 40 L30.6 40 Q33.8 27.5 30.6 15 Z" />
          <path class="bee-stripe" d="M35.0 15.6 Q38.0 27.5 35.0 39.4 L39.0 39.4 Q41.8 27.5 39.0 15.6 Z" />
        </g>
        <ellipse class="bee-stroke" cx="28" cy="27.5" rx="15.6" ry="11.0" fill="none" stroke-width="1.9" />
        <g class="bee-crown">
          <path fill="#F7CE5B" stroke="#9F6308" stroke-width="1.35" stroke-linejoin="round"
                d="M15.2 17.6 L13.8 10.6 L18.6 13.8 L21.6 8.4 L24.6 13.8 L29.4 10.6 L27.8 17.6 Z" />
          <circle cx="13.8" cy="10.2" r="1.3" fill="#FFE9A6" />
          <circle cx="21.6" cy="8.0" r="1.5" fill="#FFE9A6" />
          <circle cx="29.4" cy="10.2" r="1.3" fill="#FFE9A6" />
          <circle cx="21.6" cy="14.7" r="1.65" fill="var(--ctx-queen-gem)" />
        </g>
        <g class="bee-face-awake">
          <circle class="bee-eye" cx="17.5" cy="26.0" r="2.3" />
          <circle class="bee-eye-glint" cx="16.7" cy="25.1" r="0.82" />
        </g>
        <g class="bee-face-rest">
          <path class="bee-eye-closed" d="M15.2 26.2 Q17.5 24.4 19.8 26.2" fill="none" stroke-width="1.7" stroke-linecap="round" />
        </g>
        <ellipse class="bee-blush" cx="15.0" cy="29.2" rx="2.5" ry="1.4" />
        <g class="bee-wing bee-wing--front">
          <ellipse cx="30.2" cy="14.6" rx="6.2" ry="8.8" transform="rotate(-14 30.2 14.6)" />
          <ellipse class="bee-wing-glint" cx="28.6" cy="11.2" rx="1.5" ry="2.9" transform="rotate(-14 28.6 11.2)" />
        </g>
        <path class="bee-sweat" d="M10.8 19.8 C10.8 19.8 8.8 22.6 8.8 23.9 C8.8 25 9.7 25.8 10.8 25.8 C11.9 25.8 12.8 25 12.8 23.9 C12.8 22.6 10.8 19.8 10.8 19.8 Z" />
      </g>
    </svg>`;
  }

  if (type === 'scout') {
    return `<svg class="ctx-bee ctx-bee--scout" data-state="${safeState}" data-load="${safeLoad}" style="${styleAttr}"
      viewBox="0 0 36 30" width="${width}" height="${height}" aria-hidden="true">
      ${showShadow ? '<ellipse class="bee-shadow" cx="18" cy="27.2" rx="7.2" ry="1.6" />' : ''}
      <g class="bee-body-rig">
        <g class="bee-wing bee-wing--back">
          <ellipse cx="22.8" cy="8.5" rx="3.9" ry="5.5" transform="rotate(24 22.8 8.5)" />
        </g>
        <path class="bee-outline-fill" d="M28.2 17.2 L31.6 17.8 L28.2 18.8 Z" />
        <g class="bee-pollen">
          <circle class="pollen-ball" cx="21.4" cy="23.2" r="2.1" />
        </g>
        <defs><clipPath id="${clipId}"><ellipse cx="18" cy="17.6" rx="10.4" ry="7.4" /></clipPath></defs>
        <ellipse class="bee-shell" cx="18" cy="17.6" rx="10.4" ry="7.4" />
        <g clip-path="url(#${clipId})">
          <ellipse class="bee-specular" cx="15.4" cy="13.1" rx="6.4" ry="2.2" />
          <path class="bee-collar" d="M12.6 9.8 Q14.6 17.6 12.6 25.4 L15.2 25.4 Q17.2 17.6 15.2 9.8 Z" />
          <path class="bee-stripe" d="M18.6 9.8 Q20.8 17.6 18.6 25.4 L22.0 25.4 Q24.2 17.6 22.0 9.8 Z" />
        </g>
        <ellipse class="bee-stroke" cx="18" cy="17.6" rx="10.4" ry="7.4" fill="none" stroke-width="1.5" />
        <g class="bee-antennae" fill="none" stroke="var(--ctx-bee-stripe)" stroke-width="1.35" stroke-linecap="round">
          <path d="M10.8 11.4 Q8.4 7.6 6.2 8.2" />
          <circle class="bee-outline-fill" cx="5.9" cy="8.3" r="1.1" stroke="none" />
          <path d="M13.6 10.7 Q12.2 6.8 10.2 6.6" />
          <circle class="bee-outline-fill" cx="9.9" cy="6.6" r="1.1" stroke="none" />
        </g>
        <g class="bee-face-awake">
          <circle class="bee-eye" cx="10.8" cy="16.8" r="1.65" />
          <circle class="bee-eye-glint" cx="10.2" cy="16.2" r="0.6" />
        </g>
        <g class="bee-face-rest">
          <path class="bee-eye-closed" d="M9.3 17.0 Q10.8 15.8 12.3 17.0" fill="none" stroke-width="1.4" stroke-linecap="round" />
        </g>
        <ellipse class="bee-blush" cx="9.1" cy="19.1" rx="1.7" ry="1.0" />
        <g class="bee-wing bee-wing--front">
          <ellipse cx="19.4" cy="8.8" rx="4.2" ry="6.0" transform="rotate(-14 19.4 8.8)" />
          <ellipse class="bee-wing-glint" cx="18.3" cy="6.5" rx="1.0" ry="2.0" transform="rotate(-14 18.3 6.5)" />
        </g>
        <path class="bee-sweat" d="M6.4 12.2 C6.4 12.2 5.0 14.2 5.0 15.1 C5.0 15.8 5.6 16.4 6.4 16.4 C7.2 16.4 7.8 15.8 7.8 15.1 C7.8 14.2 6.4 12.2 6.4 12.2 Z" />
      </g>
    </svg>`;
  }

  return `<svg class="ctx-bee ctx-bee--${type}" data-state="${safeState}" data-load="${safeLoad}" style="${styleAttr}"
    viewBox="0 0 48 40" width="${width}" height="${height}" aria-hidden="true">
    ${showShadow ? '<ellipse class="bee-shadow" cx="24" cy="36.6" rx="10" ry="2.1" />' : ''}
    <g class="bee-body-rig">
      <g class="bee-wing bee-wing--back">
        <ellipse cx="30.5" cy="11" rx="5.2" ry="7.4" transform="rotate(24 30.5 11)" />
      </g>
      <path class="bee-outline-fill" d="M38 23.2 L42.5 24 L38 25.4 Z" />
      <g class="bee-pollen">
        <circle class="pollen-ball" cx="28.5" cy="30.8" r="2.8" />
        <circle class="pollen-ball" cx="24.2" cy="31.2" r="2.1" />
      </g>
      <defs><clipPath id="${clipId}"><ellipse cx="24" cy="23.5" rx="14.5" ry="10.2" /></clipPath></defs>
      <ellipse class="bee-shell" cx="24" cy="23.5" rx="14.5" ry="10.2" />
      <g clip-path="url(#${clipId})">
        <ellipse class="bee-specular" cx="20.5" cy="17.2" rx="9" ry="3.2" />
        ${type === 'worker' ? '<path class="bee-collar" d="M16.5 13.5 Q19 23.5 16.5 33.5 L19.4 33.5 Q21.8 23.5 19.4 13.5 Z" />' : ''}
        <path class="bee-stripe" d="M22.5 12 Q25.5 23.5 22.5 35 L26.5 35 Q29.5 23.5 26.5 12 Z" />
        <path class="bee-stripe" d="M30.5 12.5 Q33.2 23.5 30.5 34.5 L34.2 34.5 Q36.8 23.5 34.2 12.5 Z" />
      </g>
      <ellipse class="bee-stroke" cx="24" cy="23.5" rx="14.5" ry="10.2" fill="none" stroke-width="1.8" />
      <g class="bee-antennae" fill="none" stroke="var(--ctx-bee-stripe)" stroke-width="1.6" stroke-linecap="round">
        <path d="M14.5 15 Q12 10.5 9.2 11" />
        <circle class="bee-outline-fill" cx="8.8" cy="11.1" r="1.4" stroke="none" />
        <path d="M18.2 14.2 Q17 9.6 14.8 9.2" />
        <circle class="bee-outline-fill" cx="14.4" cy="9.2" r="1.4" stroke="none" />
      </g>
      <g class="bee-face-awake">
        <circle class="bee-eye" cx="14.2" cy="22.2" r="2.1" />
        <circle class="bee-eye-glint" cx="13.5" cy="21.4" r="0.75" />
      </g>
      <g class="bee-face-rest">
        <path class="bee-eye-closed" d="M12.2 22.4 Q14.2 20.8 16.2 22.4" fill="none" stroke-width="1.6" stroke-linecap="round" />
      </g>
      <ellipse class="bee-blush" cx="11.8" cy="25.2" rx="2.3" ry="1.3" />
      <g class="bee-wing bee-wing--front">
        <ellipse cx="26" cy="11.5" rx="5.6" ry="8.0" transform="rotate(-14 26 11.5)" />
        <ellipse class="bee-wing-glint" cx="24.6" cy="8.5" rx="1.4" ry="2.6" transform="rotate(-14 24.6 8.5)" />
      </g>
      <path class="bee-sweat" d="M8.5 16.2 C8.5 16.2 6.6 18.8 6.6 20 C6.6 21 7.4 21.8 8.5 21.8 C9.6 21.8 10.4 21 10.4 20 C10.4 18.8 8.5 16.2 8.5 16.2 Z" />
    </g>
  </svg>`;
}

function renderHiveClusterSvg(agents = []) {
  const active = agents.filter((a) => a.status !== 'killed');
  const pool = active.length ? active : agents;
  const queen = pool.find((a) => a.archetype === 'queen') || pool[0];
  const others = pool.filter((a) => a !== queen).slice(0, 2);

  const items = [];
  if (queen) {
    items.push(`<span class="cl-bee cl-0">${renderBeeSvg({
      archetype: queen.archetype,
      name: queen.name,
      state: queen.status,
      loadTier: queen.context?.loadTier || 'light',
      width: 44,
      height: 36,
      showShadow: false,
    })}</span>`);
  }
  others.forEach((a, idx) => {
    items.push(`<span class="cl-bee cl-${idx + 1}">${renderBeeSvg({
      archetype: a.archetype,
      name: a.name,
      state: a.status,
      loadTier: a.context?.loadTier || 'light',
      width: 30,
      height: 25,
      showShadow: false,
    })}</span>`);
  });

  return `<div class="ctx-hive-cluster" aria-hidden="true">${items.join('')}</div>`;
}

function axialSpiral(count) {
  if (count <= 0) return [];
  if (count <= 5) return HV_FEW[count].map((k) => HV_RING[k]);
  const out = [];
  const dirs = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];
  for (let k = 1; out.length < count; k += 1) {
    let q = 0;
    let r = -k;
    for (const [dq, dr] of dirs) {
      for (let j = 0; j < k && out.length < count; j += 1) {
        out.push([q, r]);
        q += dq;
        r += dr;
      }
    }
  }
  return out;
}

function hexPath(x, y, radius, startAngleDeg = 0) {
  let d = '';
  for (let k = 0; k < 6; k += 1) {
    const rad = ((startAngleDeg + 60 * k) * Math.PI) / 180;
    const px = (x + radius * Math.cos(rad)).toFixed(1);
    const py = (y + radius * Math.sin(rad)).toFixed(1);
    d += `${k === 0 ? 'M' : 'L'}${px} ${py}`;
  }
  return `${d}Z`;
}

function ux(q) {
  return 1.5 * q;
}

function uy(q, r) {
  return 2 * SQRT3_HALF * (r + q / 2);
}

function computeHoneycombLayout(agents, containerWidth = 380, zoom = 1) {
  if (!Array.isArray(agents) || agents.length === 0) {
    return { width: containerWidth, height: 100, R: 48, Rfit: 48, zmax: 1, zoom: 1, mode: 'full', nodes: [], tethers: [] };
  }

  const root = agents.find((a) => a.archetype === 'queen')
    || agents.find((a) => !a.parentConversationId)
    || agents[0];

  const scouts = agents.filter((a) => a !== root && (a.archetype === 'scout' || a.role === 'subagent'));
  const primaries = agents.filter((a) => a !== root && !scouts.includes(a));

  const occupied = new Set(['0,0']);
  const slotByConv = new Map();
  const placements = [{ agent: root, q: 0, r: 0, isScout: false }];
  slotByConv.set(root.conversationId, { q: 0, r: 0, agent: root });

  const workerSlots = axialSpiral(primaries.length);
  primaries.forEach((agent, idx) => {
    const [q, r] = workerSlots[idx];
    occupied.add(`${q},${r}`);
    placements.push({ agent, q, r, isScout: false });
    slotByConv.set(agent.conversationId, { q, r, agent });
  });

  const tetherPairs = [];
  for (const scout of scouts) {
    const parent = slotByConv.get(scout.parentConversationId) || slotByConv.get(root.conversationId);
    let chosen = null;
    for (let ring = 1; ring <= 4 && !chosen; ring += 1) {
      const candidates = [];
      const offsets = ring === 1 ? HV_RING : axialSpiral(6 * ring).slice(6 * (ring - 1));
      for (const [dq, dr] of offsets) {
        const cq = parent.q + dq;
        const cr = parent.r + dr;
        const key = `${cq},${cr}`;
        if (occupied.has(key)) continue;
        const distFromOrigin = Math.hypot(ux(cq), uy(cq, cr));
        candidates.push({ q: cq, r: cr, score: distFromOrigin });
      }
      if (candidates.length) {
        candidates.sort((a, b) => b.score - a.score);
        chosen = candidates[0];
      }
    }
    if (!chosen) {
      const fallback = axialSpiral(occupied.size + 1).find(([q, r]) => !occupied.has(`${q},${r}`)) || [1, 1];
      chosen = { q: fallback[0], r: fallback[1] };
    }
    occupied.add(`${chosen.q},${chosen.r}`);
    placements.push({ agent: scout, q: chosen.q, r: chosen.r, isScout: true, parent });
    slotByConv.set(scout.conversationId, { q: chosen.q, r: chosen.r, agent: scout });
    tetherPairs.push({ parentConvId: parent.agent.conversationId, scoutId: scout.id });
  }

  const xs = placements.map((p) => ux(p.q));
  const ys = placements.map((p) => uy(p.q, p.r));
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const spanX = (maxX - minX) + 2.15;
  const spanY = (maxY - minY) + 2.2 * SQRT3_HALF;

  const usableW = Math.max(260, containerWidth - 20);
  const fitUnit = usableW / spanX;
  const gap = fitUnit < 40 ? 4 : 7;
  const Rfit = Math.max(20, Math.min(58, fitUnit - gap / 2));
  const zmax = Math.max(1, 60 / Rfit);
  const clampedZoom = Math.max(1, Math.min(zmax, zoom));
  const R = Math.min(64, Rfit * clampedZoom);
  const G = R + gap / 2;

  const mode = R >= 42 ? 'full' : R >= 30 ? 'mid' : 'compact';
  const canvasW = Math.max(usableW, Math.ceil(spanX * G + 20));
  const canvasH = Math.ceil(spanY * G + 18);
  const ox = canvasW / 2 - ((maxX + minX) / 2) * G;
  const oy = 9 + (1.1 * SQRT3_HALF) * R - minY * G;

  const nodes = placements.map((p) => {
    const x = ox + ux(p.q) * G;
    const y = oy + uy(p.q, p.r) * G;
    const parentAccent = p.isScout && p.parent
      ? workerAccentColor(p.parent.agent.name, p.parent.agent.archetype)
      : '';
    const accent = p.isScout ? parentAccent : workerAccentColor(p.agent.name, p.agent.archetype);
    const r = p.isScout ? Math.max(16, R * 0.72) : R;
    return { agent: p.agent, x, y, r, isScout: p.isScout, accent };
  });

  const nodeByConv = new Map(nodes.map((n) => [n.agent.conversationId, n]));
  const nodeById = new Map(nodes.map((n) => [n.agent.id, n]));

  const tethers = tetherPairs
    .map(({ parentConvId, scoutId }) => {
      const from = nodeByConv.get(parentConvId);
      const to = nodeById.get(scoutId);
      if (!from || !to) return null;
      return { from, to, accent: from.accent };
    })
    .filter(Boolean);

  return { width: canvasW, height: canvasH, R, Rfit, zmax, zoom: clampedZoom, mode, nodes, tethers };
}

function cornerBadgeInfo(agent) {
  const pct = agent.context?.usedPercent ?? 0;
  if (agent.status === 'error') return { cls: 'error', text: '!', label: 'Error' };
  if (agent.status === 'killed') return { cls: 'killed', text: '', label: 'Killed' };
  if (pct >= 80 && agent.status !== 'done') return { cls: 'overload', text: '!', label: 'High context' };
  if (agent.status === 'working') return { cls: 'working', text: '', label: 'Working' };
  if (agent.status === 'done') return { cls: 'done', text: '✓', label: 'Done' };
  if (agent.status === 'stopped') return { cls: 'stopped', text: '', label: 'Stopped' };
  return { cls: 'waiting', text: '', label: 'Waiting' };
}

function clipLabel(text, maxChars) {
  const s = String(text || '');
  return s.length > maxChars ? `${s.slice(0, Math.max(1, maxChars - 1))}…` : s;
}

function renderHoneycombMarkup(layout, selectedAgentId) {
  const { width, height, mode, nodes, tethers } = layout;

  const tetherPaths = tethers.map(({ from, to, accent }) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy) || 1;
    const uxv = dx / len;
    const uyv = dy / len;
    const x1 = from.x + uxv * (from.r * 0.88);
    const y1 = from.y + uyv * (from.r * 0.88);
    const x2 = to.x - uxv * (to.r * 0.92);
    const y2 = to.y - uyv * (to.r * 0.92);
    const mx = (x1 + x2) / 2 - uyv * 10;
    const my = (y1 + y2) / 2 + uxv * 10;
    return `<path class="hex-tether" stroke="${esc(accent)}" d="M${x1.toFixed(1)} ${y1.toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}" />`;
  }).join('');

  const cellPaths = nodes.map((node) => {
    const { agent, x, y, r, isScout } = node;
    const selected = selectedAgentId === agent.id;
    const pct = Math.max(0, Math.min(100, Number(agent.context?.usedPercent || 0)));
    const health = agent.context?.health || 'healthy';
    const isAlert = agent.status === 'error' || health === 'critical';
    const working = agent.status === 'working';
    const killed = agent.status === 'killed';

    const glow = working
      ? `<path class="hex-glow" d="${hexPath(x, y, r + 4.5, 0)}" />`
      : '';
    const baseCls = [
      'hex-base',
      working ? 'working' : '',
      selected ? 'selected' : '',
      killed ? 'killed' : '',
      isScout ? 'scout' : '',
    ].filter(Boolean).join(' ');

    const base = `<path class="${baseCls}" d="${hexPath(x, y, r, 0)}" />`;
    const ring = pct > 0 && !killed
      ? `<path class="hex-usage-ring ${esc(health)}${isAlert ? ' alert' : ''}" pathLength="100" stroke-dasharray="${pct.toFixed(1)} 100" d="${hexPath(x, y, Math.max(8, r - 2.6), -120)}" />`
      : '';
    const sel = selected
      ? `<path class="hex-sel-ring" d="${hexPath(x, y, r + 2.2, 0)}" />`
      : '';
    return `${glow}${base}${ring}${sel}`;
  }).join('');

  const svgHtml = `<svg class="ctx-honeycomb-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">
    ${tetherPaths}
    ${cellPaths}
  </svg>`;

  const nodesHtml = nodes.map((node) => {
    const { agent, x, y, r, isScout, accent } = node;
    const selected = selectedAgentId === agent.id;
    const pct = Math.round(Number(agent.context?.usedPercent || 0));
    const health = agent.context?.health || 'healthy';
    const loadTier = agent.context?.loadTier || 'light';
    const badge = cornerBadgeInfo(agent);

    const boxW = Math.round(r * 1.76);
    const boxH = Math.round(r * 1.58);
    const left = Math.round(x - boxW / 2);
    const top = Math.round(y - boxH / 2);

    let beeW = 42;
    let beeH = 35;
    if (agent.archetype === 'queen') {
      beeW = mode === 'full' ? 50 : mode === 'mid' ? 38 : 26;
      beeH = Math.round(beeW * (46 / 56));
    } else if (isScout) {
      beeW = mode === 'full' ? 30 : mode === 'mid' ? 24 : 18;
      beeH = Math.round(beeW * (30 / 36));
    } else {
      beeW = mode === 'full' ? 40 : mode === 'mid' ? 30 : 22;
      beeH = Math.round(beeW * (40 / 48));
    }

    const showName = mode === 'full' && !isScout;
    const showScoutName = mode === 'full' && isScout && r >= 34;
    const showPct = mode !== 'compact';
    const pctCls = health === 'critical' ? ' critical' : health === 'high' ? ' high' : '';
    const ariaLabel = `${agent.name} (${agent.role}, ${badge.label}, ${pct}% context used)`;

    return `<button type="button"
      class="hex-node${selected ? ' selected' : ''}${agent.status === 'killed' ? ' killed' : ''}"
      data-agent-id="${esc(agent.id)}"
      data-testid="ctx-hex-${esc(agent.id)}"
      aria-pressed="${selected ? 'true' : 'false'}"
      aria-label="${esc(ariaLabel)}"
      style="width:${boxW}px;height:${boxH}px;transform:translate(${left}px,${top}px)">
      ${renderBeeSvg({
        archetype: agent.archetype,
        name: agent.name,
        state: agent.status,
        loadTier,
        accent,
        width: beeW,
        height: beeH,
        showShadow: false,
      })}
      ${(showName || showScoutName) ? `<span class="hex-node-name">${esc(clipLabel(agent.name, isScout ? 10 : 14))}</span>` : ''}
      ${showPct ? `<span class="hex-node-pct${pctCls}">${pct}%</span>` : ''}
      <span class="hex-corner-badge ${badge.cls}" aria-hidden="true">${badge.text}</span>
    </button>`;
  }).join('');

  return { svgHtml, nodesHtml };
}

window.ContextHiveBees = Object.freeze({
  QUEEN_HUE,
  WORKER_HUE_RING,
  esc,
  hashString,
  workerHue,
  workerAccentColor,
  phaseDelayMs,
  renderBrandMark,
  renderHiveIcon,
  renderHexSwatch,
  renderBeeSvg,
  renderHiveClusterSvg,
  computeHoneycombLayout,
  renderHoneycombMarkup,
});
})();
