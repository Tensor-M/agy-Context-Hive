(() => {
'use strict';

window.__ctxHiveBooted = true;

const Bees = window.ContextHiveBees;
if (!Bees) {
  const el = document.getElementById('app');
  if (el) {
    el.innerHTML = '<div class="ctx-error-banner hard" role="alert" data-testid="ctx-error-banner"><span class="ctx-error-banner-text">Bee renderer failed to load.</span><button type="button" class="ctx-link-btn primary" onclick="location.reload()">Reload</button></div>';
  }
  return;
}

const {
  computeHoneycombLayout,
  esc,
  renderBeeSvg,
  renderBrandMark,
  renderHexSwatch,
  renderHiveClusterSvg,
  renderHiveIcon,
  renderHoneycombMarkup,
  workerAccentColor,
} = Bees;

const POLL_WORKING_MS = 1500;
const POLL_IDLE_MS = 3000;
const POLL_HIDDEN_MS = 60000;
const FETCH_TIMEOUT_MS = 8000;
const COUNTDOWN_TICK_MS = 30000;
const DELTA_FLASH_MS = 2300;
const COMPACTION_NOTE_THRESHOLD_PCT = 75;
const CRITICAL_ANNOUNCE_PCT = 93;
const ZOOM_STEP = 1.45;
const ZOOM_MIN_BEES = 10;

const BLOCK_ORDER = Object.freeze([
  { key: 'system', label: 'System', expandable: true },
  { key: 'tools', label: 'Tools', expandable: true },
  { key: 'user', label: 'User', expandable: true },
  { key: 'agent', label: 'Agent', expandable: true },
  { key: 'headroom', label: 'Headroom', expandable: false },
]);

const HEALTH_LABEL = Object.freeze({
  healthy: 'Healthy',
  caution: 'Filling',
  high: 'Compacting soon',
  critical: 'Near limit',
});

const ROLE_LABEL = Object.freeze({
  coordinator: 'Queen',
  worker: 'Worker',
  subagent: 'Scout',
  narrator: 'Narrator',
  monitor: 'Monitor',
  solo: 'Solo',
});

const STATUS_LABEL = Object.freeze({
  working: 'Working',
  waiting: 'Waiting',
  done: 'Done',
  stopped: 'Stopped',
  killed: 'Killed',
  error: 'Error',
});

const ICONS = Object.freeze({
  refresh: '<svg class="ctx-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.2 8a5.2 5.2 0 1 1-1.35-3.5M13.2 2.8v2.7h-2.7"/></svg>',
  open: '<svg class="ctx-icon sm" viewBox="0 0 16 16" aria-hidden="true"><path d="M7 3.5H4.5a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V9"/><path d="M9.5 3.5h3v3M12.5 3.5 7.5 8.5"/></svg>',
  chevron: '<svg class="ctx-chev" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.2 2.5 7.8 6 4.2 9.5"/></svg>',
  caret: '<svg class="ctx-scope-caret" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.8 4.4 6 7.6 9.2 4.4"/></svg>',
  check: '<svg class="ctx-popover-check" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.8 7.3 5.7 10.2 11.4 4.2"/></svg>',
  zoomIn: '<svg class="ctx-icon sm" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h9M8 3.5v9"/></svg>',
  zoomOut: '<svg class="ctx-icon sm" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h9"/></svg>',
  zoomFit: '<svg class="ctx-icon sm" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3"/></svg>',
  alert: '<svg class="ctx-icon sm" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 14 13H2L8 2.5Z"/><path d="M8 6.5v3M8 11.2h.01"/></svg>',
});

const urlParams = new URLSearchParams(window.location.search);

const store = {
  conversationId: '',
  pickedConversationId: '',
  fixture: urlParams.get('fixture') || '',
  etag: '',
  snapshot: null,
  conversations: [],
  connState: 'loading',
  lastOkAt: 0,
  errorMessage: '',
  isRefreshing: false,

  selectedAgentId: null,
  scopeMenuOpen: false,
  hiveViewMode: 'hive',
  hiveZoom: 1,
  expandedBlocks: new Set(),
  hoveredBlock: null,
  hoveredAgentId: null,

  lastUsedByKey: new Map(),
  deltaFlash: null,
  announcedCritical: new Set(),

  pollTimer: null,
  inFlight: false,
  lastHoneycombWidth: 380,
  lastLayout: null,
};

const appEl = document.getElementById('app');
const toastEl = document.getElementById('ctx-toast');
const srLiveEl = document.getElementById('ctx-sr-live');
let toastTimer = null;
let brandLogoFailed = false;

function detectLuminanceTheme() {
  const forced = urlParams.get('theme');
  if (forced === 'dark' || forced === 'light') return forced;

  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;color:var(--background, transparent)';
  document.documentElement.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  probe.remove();

  const rootBgVar = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
  const mcpBgVar = getComputedStyle(document.documentElement).getPropertyValue('--color-background-primary').trim();
  if (!rootBgVar && !mcpBgVar) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  const nums = (computed.match(/[\d.]+/g) || []).map(Number);
  if (nums.length < 3) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  const scale = computed.startsWith('color(') ? 1 : 255;
  const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum < 0.5 ? 'dark' : 'light';
}

function syncTheme() {
  const next = detectLuminanceTheme();
  if (document.documentElement.dataset.theme !== next) {
    document.documentElement.dataset.theme = next;
  }
}

syncTheme();
new MutationObserver(syncTheme).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['style', 'class'],
});
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncTheme);

function fmtTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(num >= 10_000_000 ? 1 : 2)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(num >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(num));
}

function fmtExact(n) {
  return Math.round(Number(n) || 0).toLocaleString();
}

function fmtPct(p) {
  const val = Number(p) || 0;
  if (val === 0) return '0%';
  if (val < 0.1) return '<0.1%';
  if (val >= 10 && Math.abs(val - Math.round(val)) < 0.05) return `${Math.round(val)}%`;
  return `${val.toFixed(1)}%`;
}

function fmtCountdown(isoStr) {
  if (!isoStr) return '';
  const targetMs = Date.parse(isoStr);
  if (!Number.isFinite(targetMs)) return '';
  const diffSec = Math.round((targetMs - Date.now()) / 1000);
  if (diffSec <= 0) return 'Resetting...';
  if (diffSec < 60) return '<1m';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 48) return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

function fmtAgo(ts) {
  const ms = typeof ts === 'number' ? ts : Date.parse(ts || '');
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 15) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

function showToast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
}

function announceSr(message) {
  if (!srLiveEl) return;
  srLiveEl.textContent = '';
  requestAnimationFrame(() => {
    srLiveEl.textContent = message;
  });
}

function canToggleConversation() {
  return typeof window.sidecar?.ui?.toggleConversation === 'function';
}

function canToggleAuxPane() {
  return typeof window.sidecar?.ui?.toggleAuxPane === 'function';
}

function openConversation(convId) {
  if (!convId) return;
  if (canToggleConversation()) {
    window.sidecar.ui.toggleConversation(convId);
  } else {
    showToast('Open chat is available inside Antigravity.');
  }
}

function openWorkspaceFile(fileUri) {
  if (!fileUri || !String(fileUri).startsWith('file://')) return;
  if (canToggleAuxPane()) {
    window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: fileUri });
  } else {
    showToast('Opening files is available inside Antigravity.');
  }
}

function activeConversationId() {
  return window.sidecar?.conversationId || urlParams.get('conversationId') || store.pickedConversationId || '';
}

async function apiGetJson(path) {
  const fetchFn = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : window.fetch.bind(window);
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Request timed out')), FETCH_TIMEOUT_MS);
  });

  try {
    const res = await Promise.race([fetchFn(path, { method: 'GET' }), timeoutPromise]);
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'error'}`);
    return await Promise.race([res.json(), timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

function resolveSelectedTarget(snap) {
  if (!snap || !Array.isArray(snap.agents) || snap.agents.length === 0) return null;
  const hasHive = snap.mode === 'swarm' || snap.mode === 'subagents';

  if (!hasHive) {
    return { type: 'agent', agent: snap.agents[0] };
  }

  let sel = store.selectedAgentId;
  if (!sel) sel = snap.defaultSelectedAgentId || 'hive';
  if (sel === 'hive') return { type: 'hive', hive: snap.hive };

  const found = snap.agents.find((a) => a.id === sel);
  if (found) return { type: 'agent', agent: found };
  store.selectedAgentId = 'hive';
  return { type: 'hive', hive: snap.hive };
}

function trackDeltasAndAlerts(snap) {
  if (!snap || !Array.isArray(snap.agents)) return;
  const now = Date.now();
  const target = resolveSelectedTarget(snap);
  const activeKey = target?.type === 'hive' ? 'hive' : target?.agent?.id;

  if (snap.hive) {
    const prevHive = store.lastUsedByKey.get('hive');
    const curHive = snap.hive.totalUsedTokens || 0;
    if (prevHive != null && curHive > prevHive && activeKey === 'hive') {
      store.deltaFlash = { key: 'hive', delta: curHive - prevHive, expiresAt: now + DELTA_FLASH_MS };
    }
    store.lastUsedByKey.set('hive', curHive);
  }

  for (const agent of snap.agents) {
    const cur = agent.context?.usedTokens || 0;
    const prev = store.lastUsedByKey.get(agent.id);
    if (prev != null && cur > prev && activeKey === agent.id) {
      store.deltaFlash = { key: agent.id, delta: cur - prev, expiresAt: now + DELTA_FLASH_MS };
    }
    store.lastUsedByKey.set(agent.id, cur);

    const pct = agent.context?.usedPercent || 0;
    if (pct >= CRITICAL_ANNOUNCE_PCT && !store.announcedCritical.has(agent.id)) {
      store.announcedCritical.add(agent.id);
      announceSr(`${agent.name} context reached ${fmtPct(pct)}, near limit.`);
    }
  }
}

function renderScopePopover(snap, target) {
  if (!store.scopeMenuOpen || !snap || !snap.hive) return '';
  const selectedId = target?.type === 'agent' ? target.agent.id : 'hive';
  const activeCount = snap.hive.counts?.activeTotal ?? snap.agents.length;
  const hiveTitle = snap.title && snap.title !== 'Context Hive' && snap.title !== 'Context'
    ? `<div class="ctx-popover-title" title="${esc(snap.title)}">${esc(snap.title)}</div>`
    : '';

  const hiveRow = `<li class="ctx-popover-item divider-after${selectedId === 'hive' ? ' active' : ''}">
    <button type="button" class="ctx-popover-btn" role="option"
      aria-selected="${selectedId === 'hive' ? 'true' : 'false'}"
      data-pick-scope="hive" data-testid="ctx-scope-option-hive">
      <span class="ctx-popover-avatar">${renderHiveIcon()}</span>
      <span class="ctx-popover-info">
        <span class="ctx-popover-name">Whole Hive</span>
        <span class="ctx-popover-sub">${activeCount} active · ${fmtTokens(snap.hive.totalUsedTokens)} total</span>
      </span>
      ${selectedId === 'hive' ? ICONS.check : ''}
    </button>
  </li>`;

  const agentRows = snap.agents.map((agent) => {
    const isSel = selectedId === agent.id;
    const pct = Math.min(100, Math.max(0, Number(agent.context?.usedPercent || 0)));
    const health = agent.context?.health || 'healthy';
    const pctCls = health === 'critical' ? ' critical' : health === 'high' ? ' high' : '';
    const dotCls = agent.archetype === 'queen' ? 'queen' : agent.status;
    const roleStatus = `${ROLE_LABEL[agent.role] || agent.role} · ${STATUS_LABEL[agent.status] || agent.status}`;
    const accent = workerAccentColor(agent.name, agent.archetype);

    return `<li class="ctx-popover-item${isSel ? ' active' : ''}${agent.status === 'killed' ? ' killed' : ''}">
      <button type="button" class="ctx-popover-btn" role="option"
        aria-selected="${isSel ? 'true' : 'false'}"
        data-pick-scope="${esc(agent.id)}" data-testid="ctx-scope-option-${esc(agent.id)}">
        <span class="ctx-popover-avatar">${renderBeeSvg({
          archetype: agent.archetype,
          name: agent.name,
          state: agent.status,
          loadTier: agent.context?.loadTier || 'light',
          accent,
          width: 28,
          height: 23,
          showShadow: false,
        })}</span>
        <span class="ctx-popover-info">
          <span class="ctx-popover-name-row">
            <span class="ctx-dot ${esc(dotCls)}" aria-hidden="true"></span>
            <span class="ctx-popover-name">${esc(agent.name)}</span>
          </span>
          <span class="ctx-popover-sub">${esc(roleStatus)}</span>
        </span>
        <span class="ctx-popover-meter">
          <span class="ctx-popover-pct${pctCls}">${Math.round(pct)}%</span>
          <span class="ctx-mini-track" aria-hidden="true">
            <span class="ctx-mini-fill ${esc(health)}" style="width:${pct.toFixed(1)}%"></span>
          </span>
        </span>
      </button>
      ${!agent.isCurrentPane && agent.conversationId ? `<button type="button" class="ctx-icon-btn sm" data-open-conv="${esc(agent.conversationId)}" title="Open ${esc(agent.name)} chat" aria-label="Open ${esc(agent.name)} chat">${ICONS.open}</button>` : ''}
    </li>`;
  }).join('');

  return `<div class="ctx-scope-popover" role="listbox" aria-label="Choose context scope" data-testid="ctx-scope-popover">
    ${hiveTitle}
    <ul class="ctx-popover-list">
      ${hiveRow}
      ${agentRows}
    </ul>
  </div>`;
}

function renderHeader(snap) {
  const hasHive = Boolean(snap && (snap.mode === 'swarm' || snap.mode === 'subagents') && snap.hive);
  const target = resolveSelectedTarget(snap);
  const brandHtml = brandLogoFailed
    ? renderBrandMark()
    : '<img class="ctx-brand-logo" src="/logo.png" width="22" height="22" alt="" aria-hidden="true" data-brand-logo>';

  let switcherHtml = '<span class="ctx-header-spacer"></span>';
  if (hasHive && target) {
    const activeCount = snap.hive.counts?.activeTotal ?? snap.agents.length;
    let triggerInner = '';
    if (target.type === 'hive') {
      triggerInner = `<span class="ctx-scope-trigger-text">
        <span class="ctx-scope-trigger-label">Whole Hive</span>
        <span class="ctx-scope-trigger-meta">${activeCount}</span>
      </span>`;
    } else {
      const a = target.agent;
      const pct = Math.round(a.context?.usedPercent || 0);
      const health = a.context?.health || 'healthy';
      const metaCls = health === 'critical' ? ' critical' : health === 'high' ? ' high' : '';
      const dotCls = a.archetype === 'queen' ? 'queen' : a.status;
      triggerInner = `<span class="ctx-dot ${esc(dotCls)}" aria-hidden="true"></span>
      <span class="ctx-scope-trigger-text">
        <span class="ctx-scope-trigger-label">${esc(a.name)}</span>
        <span class="ctx-scope-trigger-meta${metaCls}">${pct}%</span>
      </span>`;
    }

    switcherHtml = `<span class="ctx-crumb-sep" aria-hidden="true">/</span>
      <div class="ctx-scope-wrap">
        <button type="button" class="ctx-scope-trigger"
          data-action="toggle-scope" data-testid="ctx-scope-trigger"
          aria-haspopup="listbox" aria-expanded="${store.scopeMenuOpen ? 'true' : 'false'}"
          title="Switch inspected agent">
          ${triggerInner}
          ${ICONS.caret}
        </button>
      </div>`;
  }

  return `<header class="ctx-header" data-testid="ctx-header">
    <div class="ctx-header-row">
      <div class="ctx-brand">
        <span class="ctx-brand-mark">${brandHtml}</span>
        <h1 class="ctx-title" data-testid="ctx-title">Context</h1>
      </div>
      ${switcherHtml}
      <button type="button" class="ctx-icon-btn${store.isRefreshing ? ' spinning' : ''}"
        data-action="refresh" data-testid="ctx-refresh-btn"
        title="Refresh" aria-label="Refresh">
        ${ICONS.refresh}
      </button>
    </div>
  </header>
  ${hasHive ? renderScopePopover(snap, target) : ''}`;
}

function renderDisconnectedBanner() {
  if (store.connState !== 'stale' && store.connState !== 'error') return '';
  const hard = store.connState === 'error' && !store.snapshot;
  const age = store.lastOkAt ? ` (snapshot from ${fmtAgo(store.lastOkAt)})` : '';
  const text = hard
    ? `Unable to reach Context backend${store.errorMessage ? ` (${store.errorMessage})` : ''}`
    : `Connection interrupted${age}`;
  return `<div class="ctx-error-banner${hard ? ' hard' : ''}" role="alert" data-testid="ctx-error-banner">
    ${ICONS.alert}
    <span class="ctx-error-banner-text">${esc(text)}</span>
    <button type="button" class="ctx-link-btn primary" data-action="refresh">Retry</button>
  </div>`;
}

function renderBeehiveStage(snap, target) {
  if (!snap || (snap.mode !== 'swarm' && snap.mode !== 'subagents') || !snap.hive) return '';
  const counts = snap.hive.counts || {};
  const heading = snap.mode === 'swarm' ? 'Swarm hive' : 'Active agents';
  const summaryParts = [];
  if (counts.working > 0) summaryParts.push(`${counts.working} working`);
  if (counts.waiting > 0) summaryParts.push(`${counts.waiting} waiting`);
  if (counts.done > 0) summaryParts.push(`${counts.done} done`);
  if (counts.error > 0) summaryParts.push(`${counts.error} error`);
  const summaryText = summaryParts.join(' · ') || `${snap.agents.length} total`;

  const selectedId = target?.type === 'agent' ? target.agent.id : 'hive';
  const isHiveView = store.hiveViewMode !== 'list';

  let bodyHtml = '';
  let zoomControlsHtml = '';

  if (isHiveView) {
    const layout = computeHoneycombLayout(snap.agents, store.lastHoneycombWidth, store.hiveZoom);
    store.lastLayout = layout;
    const { svgHtml, nodesHtml } = renderHoneycombMarkup(layout, selectedId);
    const showZoom = snap.agents.length > ZOOM_MIN_BEES || layout.mode === 'compact';
    const zoomed = layout.zoom > 1.01;

    if (showZoom) {
      zoomControlsHtml = `<div class="ctx-hive-zoom" role="group" aria-label="Honeycomb zoom">
        <button type="button" class="ctx-icon-btn sm" data-zoom="out" ${zoomed ? '' : 'disabled'} title="Zoom out" aria-label="Zoom out">${ICONS.zoomOut}</button>
        <button type="button" class="ctx-icon-btn sm" data-zoom="in" ${layout.zoom >= layout.zmax - 0.01 ? 'disabled' : ''} title="Zoom in" aria-label="Zoom in">${ICONS.zoomIn}</button>
        <button type="button" class="ctx-icon-btn sm" data-zoom="fit" ${zoomed ? '' : 'disabled'} title="Fit hive" aria-label="Fit hive">${ICONS.zoomFit}</button>
      </div>`;
    }

    bodyHtml = `<div class="ctx-honeycomb-wrap${zoomed ? ' zoomed' : ''}" data-testid="ctx-honeycomb">
      <div class="ctx-honeycomb-stage" style="width:${layout.width}px;height:${layout.height}px">
        ${svgHtml}
        <div class="ctx-honeycomb-bees">${nodesHtml}</div>
      </div>
      <div id="ctx-bee-peek" class="ctx-bee-peek hidden" role="tooltip"></div>
    </div>`;
  } else {
    const rows = snap.agents.map((agent) => {
      const isSel = selectedId === agent.id;
      const pct = Math.min(100, Math.max(0, Number(agent.context?.usedPercent || 0)));
      const health = agent.context?.health || 'healthy';
      const subParts = [ROLE_LABEL[agent.role] || agent.role, agent.model?.displayName || ''];
      if (agent.activity) subParts.push(agent.activity);
      const accent = workerAccentColor(agent.name, agent.archetype);

      return `<li class="ctx-bee-list-row${isSel ? ' selected' : ''}${agent.status === 'killed' ? ' killed' : ''}">
        <button type="button" class="ctx-bee-list-btn" data-select-agent="${esc(agent.id)}" data-testid="ctx-hex-${esc(agent.id)}" aria-pressed="${isSel ? 'true' : 'false'}">
          ${renderBeeSvg({
            archetype: agent.archetype,
            name: agent.name,
            state: agent.status,
            loadTier: agent.context?.loadTier || 'light',
            accent,
            width: 30,
            height: 25,
            showShadow: false,
          })}
          <span class="ctx-bee-list-info">
            <span class="ctx-bee-list-top">
              <span class="ctx-dot ${esc(agent.archetype === 'queen' ? 'queen' : agent.status)}" aria-hidden="true"></span>
              <span class="ctx-bee-list-name">${esc(agent.name)}</span>
            </span>
            <span class="ctx-bee-list-sub">${esc(subParts.filter(Boolean).join(' · '))}</span>
          </span>
          <span class="ctx-bee-list-meter">
            <span class="ctx-bee-list-pct">${fmtPct(pct)}</span>
            <span class="ctx-mini-track" aria-hidden="true">
              <span class="ctx-mini-fill ${esc(health)}" style="width:${pct.toFixed(1)}%"></span>
            </span>
          </span>
        </button>
        ${!agent.isCurrentPane && agent.conversationId ? `<button type="button" class="ctx-icon-btn sm" data-open-conv="${esc(agent.conversationId)}" title="Open ${esc(agent.name)} chat" aria-label="Open ${esc(agent.name)} chat">${ICONS.open}</button>` : ''}
      </li>`;
    }).join('');
    bodyHtml = `<ul class="ctx-bee-list" data-testid="ctx-bee-list">${rows}</ul>`;
  }

  let footerStrip = '';
  if (target?.type === 'agent') {
    const a = target.agent;
    const modelShort = a.model?.displayName || a.model?.id || '';
    const pct = Math.round(a.context?.usedPercent || 0);
    footerStrip = `<div class="ctx-inspected-strip" data-testid="ctx-inspected-strip">
      <span class="ctx-inspected-label" title="Inspecting ${esc(a.name)} (${pct}% used${modelShort ? `, ${modelShort}` : ''})">Inspecting <strong>${esc(a.name)}</strong>${modelShort ? ` · ${esc(modelShort)}` : ''}</span>
      <button type="button" class="ctx-link-btn" data-select-agent="hive">Whole Hive</button>
      ${!a.isCurrentPane && a.conversationId ? `<button type="button" class="ctx-link-btn primary" data-open-conv="${esc(a.conversationId)}">Open chat ${ICONS.open}</button>` : ''}
    </div>`;
  }

  return `<section class="ctx-section ctx-beehive-card" data-testid="ctx-beehive-card" aria-label="${esc(heading)}">
    <div class="ctx-stage-bar">
      <div class="ctx-section-head-left">
        <h2 class="ctx-section-title">${esc(heading)}</h2>
        <span class="ctx-inline-meta">${esc(summaryText)}</span>
      </div>
      <div class="ctx-hive-toolbar">
        ${zoomControlsHtml}
        <div class="ctx-mode-tabs" role="group" aria-label="Hive layout">
          <button type="button" data-hive-mode="hive" class="ctx-mode-tab${isHiveView ? ' on' : ''}" aria-pressed="${isHiveView ? 'true' : 'false'}">Hive</button>
          <button type="button" data-hive-mode="list" class="ctx-mode-tab${!isHiveView ? ' on' : ''}" aria-pressed="${!isHiveView ? 'true' : 'false'}">List</button>
        </div>
      </div>
    </div>
    ${bodyHtml}
    ${footerStrip}
  </section>`;
}

function renderStackedBar(blocks, opts = {}) {
  if (!blocks) return '';
  const { showTicks = true, warnPct = 80, compactPct = 90, totalCapacity = 1, isAggregate = false } = opts;

  const sysTok = blocks.system?.tokens || 0;
  const toolTok = blocks.tools?.tokens || 0;
  const userTok = blocks.user?.tokens || 0;
  const agentTotal = blocks.agent?.tokens || 0;
  const thinkTok = Math.min(agentTotal, blocks.agent?.thinkingTokens || 0);
  const replyTok = Math.max(0, agentTotal - thinkTok);
  const headroomTok = isAggregate ? 0 : (blocks.headroom?.tokens || 0);

  const denom = isAggregate
    ? Math.max(1, sysTok + toolTok + userTok + agentTotal)
    : Math.max(1, totalCapacity || (sysTok + toolTok + userTok + agentTotal + headroomTok));

  const segments = [
    { block: 'system', cls: 'system', label: 'System', tokens: sysTok },
    { block: 'tools', cls: 'tools', label: 'Tools', tokens: toolTok },
    { block: 'user', cls: 'user', label: 'User', tokens: userTok },
    { block: 'agent', cls: 'thinking', label: 'Agent thinking', tokens: thinkTok },
    { block: 'agent', cls: 'agent', label: 'Agent replies', tokens: replyTok },
    { block: 'headroom', cls: 'headroom', label: 'Headroom', tokens: headroomTok },
  ].filter((s) => s.tokens > 0);

  if (segments.length === 0) {
    segments.push({ block: 'headroom', cls: 'headroom', label: 'Headroom', tokens: denom });
  }

  const segHtml = segments.map((seg) => {
    const widthPct = (seg.tokens / denom) * 100;
    const tip = `${seg.label}: ${fmtExact(seg.tokens)} tokens (${fmtPct(widthPct)})`;
    return `<button type="button" class="ctx-bar-seg ${seg.cls}"
      style="flex:${seg.tokens} 1 0%"
      data-bar-block="${seg.block}"
      title="${esc(tip)}"
      aria-label="${esc(tip)}"></button>`;
  }).join('');

  const ticksHtml = showTicks
    ? `<span class="ctx-bar-tick warn" style="left:${warnPct}%" title="Warning threshold (${warnPct}%)"></span>
       <span class="ctx-bar-tick compact" style="left:${compactPct}%" title="Auto-compaction threshold (~${compactPct}%)"></span>`
    : '';

  const footLeft = isAggregate ? 'Combined active bees' : '0%';
  const footRight = showTicks
    ? `<span class="ctx-bar-ticks-legend"><span>${warnPct}% warn</span><span>${compactPct}% compact</span></span>`
    : `<span class="ctx-mono">${fmtTokens(denom)} total</span>`;

  return `<div class="ctx-bar-section">
    <div class="ctx-bar-wrap" data-testid="ctx-stacked-bar" role="group" aria-label="Context usage distribution">
      ${segHtml}
      ${ticksHtml}
    </div>
    <div class="ctx-bar-foot">
      <span>${footLeft}</span>
      ${footRight}
    </div>
  </div>`;
}

function renderHeadroomHero(snap, target) {
  if (!target) return '';

  const now = Date.now();
  const flash = store.deltaFlash && store.deltaFlash.expiresAt > now ? store.deltaFlash : null;

  if (target.type === 'hive') {
    const hive = target.hive;
    const activeTotal = hive.counts?.activeTotal ?? snap.agents.length;
    const tightest = hive.tightestAgent;
    const health = tightest?.health || 'healthy';
    const deltaChip = flash && flash.key === 'hive'
      ? `<span class="ctx-delta-flash">+${fmtTokens(flash.delta)}</span>`
      : '';

    const tightestRow = tightest
      ? `<button type="button" class="ctx-tightest-row ${esc(tightest.health)}" data-select-agent="${esc(tightest.id)}">
          <span class="ctx-tightest-text">Lowest headroom · <strong>${esc(tightest.name)}</strong> · ${fmtTokens(tightest.headroomTokens)} free (${fmtPct(tightest.headroomPercent)})</span>
          ${ICONS.chevron}
        </button>`
      : '';

    return `<section class="ctx-section ctx-headroom-card" data-testid="ctx-headroom-card" aria-label="Whole Hive context summary">
      <div class="ctx-hero-meta">
        <div class="ctx-hero-meta-left">
          <h2 class="ctx-section-title">Whole Hive usage</h2>
          <span class="ctx-inline-meta">${activeTotal} ${activeTotal === 1 ? 'bee' : 'bees'}</span>
        </div>
        <span class="ctx-health-status ${esc(health)}">${esc(HEALTH_LABEL[health] || health)}</span>
      </div>

      <div class="ctx-hero-grid">
        <div class="ctx-kpi-col" data-testid="ctx-headroom-kpi">
          <div class="ctx-kpi-line">
            <span class="ctx-kpi-value ctx-tabular">${fmtTokens(hive.totalUsedTokens)}</span>
            <span class="ctx-kpi-unit">tokens across hive</span>
            ${deltaChip}
          </div>
          <div class="ctx-kpi-ratio ctx-tabular">
            <span><strong>${fmtTokens(hive.totalHeadroomTokens)}</strong> combined free</span>
            <span>${fmtPct(hive.avgUsedPercent)} avg fill</span>
          </div>
        </div>
        <div class="ctx-hero-bee-free${(hive.counts?.working || 0) > 0 ? ' working' : ''} ${esc(health)}">
          ${renderHiveClusterSvg(snap.agents)}
        </div>
      </div>

      ${renderStackedBar(hive.blocks, {
        showTicks: false,
        totalCapacity: hive.totalUsedTokens,
        isAggregate: true,
      })}
      ${tightestRow}
    </section>`;
  }

  const agent = target.agent;
  const ctx = agent.context;
  const health = ctx.health || 'healthy';
  const heading = snap.mode === 'solo' ? 'Headroom remaining' : `${agent.name} headroom`;
  const modelName = agent.model?.displayName || agent.model?.id || 'Unknown model';
  const estMark = ctx.hasEstimates
    ? `<span class="ctx-est-mark" title="${esc(ctx.accuracyNote || 'Block sizes scaled to exact API totals')}">~est</span>`
    : '';
  const deltaChip = flash && flash.key === agent.id
    ? `<span class="ctx-delta-flash">+${fmtTokens(flash.delta)}</span>`
    : '';

  const extraStats = [];
  if (ctx.cumulative?.cacheHitRatePct > 0) extraStats.push(`${fmtPct(ctx.cumulative.cacheHitRatePct)} cache`);
  if (ctx.avgTurnTokens > 0) extraStats.push(`~${fmtTokens(ctx.avgTurnTokens)}/turn`);
  if (ctx.compactionCount > 0) extraStats.push(`${ctx.compactionCount} ${ctx.compactionCount === 1 ? 'compaction' : 'compactions'}`);

  const compactionWarning = ctx.usedPercent >= COMPACTION_NOTE_THRESHOLD_PCT
    ? `<div class="ctx-kpi-note${health === 'critical' ? ' critical' : ''}">
        ${health === 'critical'
          ? `Near window limit, auto-compact around ${ctx.compactionThresholdPct}%.`
          : `Auto-compact around ${ctx.compactionThresholdPct}%.`}
      </div>`
    : '';

  const beeHtml = renderBeeSvg({
    archetype: agent.archetype,
    name: agent.name,
    state: agent.status,
    loadTier: ctx.loadTier || 'light',
    accent: workerAccentColor(agent.name, agent.archetype),
    width: agent.archetype === 'queen' ? 60 : 56,
    height: agent.archetype === 'queen' ? 49 : 46,
    showShadow: true,
  });

  return `<section class="ctx-section ctx-headroom-card" data-testid="ctx-headroom-card" aria-label="${esc(heading)}">
    <div class="ctx-hero-meta">
      <div class="ctx-hero-meta-left">
        <h2 class="ctx-section-title">${esc(heading)}</h2>
        <span class="ctx-inline-meta" title="${esc(agent.model?.id || modelName)}">${esc(modelName)} · ${fmtTokens(ctx.contextWindow)}</span>
        ${estMark}
      </div>
      <span class="ctx-health-status ${esc(health)}">${esc(HEALTH_LABEL[health] || health)}</span>
    </div>

    <div class="ctx-hero-grid">
      <div class="ctx-kpi-col" data-testid="ctx-headroom-kpi">
        <div class="ctx-kpi-line">
          <span class="ctx-kpi-value ctx-tabular">${fmtTokens(ctx.headroomTokens)}</span>
          <span class="ctx-kpi-unit">free (${fmtPct(ctx.headroomPercent)})</span>
          ${deltaChip}
        </div>
        <div class="ctx-kpi-ratio ctx-tabular">
          <span><strong>${fmtTokens(ctx.usedTokens)}</strong> / ${fmtTokens(ctx.contextWindow)} used (${fmtPct(ctx.usedPercent)})</span>
          ${extraStats.map((s) => `<span>${esc(s)}</span>`).join('')}
        </div>
        ${compactionWarning}
      </div>
      <div class="ctx-hero-bee-free${agent.status === 'working' ? ' working' : ''} ${esc(health)}" title="${esc(STATUS_LABEL[agent.status] || agent.status)}${agent.activity ? ` · ${agent.activity}` : ''}">
        ${beeHtml}
      </div>
    </div>

    ${renderStackedBar(ctx.blocks, {
      showTicks: true,
      warnPct: ctx.warningThresholdPct || 80,
      compactPct: ctx.compactionThresholdPct || 90,
      totalCapacity: ctx.contextWindow,
      isAggregate: false,
    })}
  </section>`;
}

function renderBreakdownLedger(snap, target) {
  if (!target) return '';
  const isHive = target.type === 'hive';
  const blocks = isHive ? target.hive.blocks : target.agent.context.blocks;
  if (!blocks) return '';

  const totalUsed = isHive ? target.hive.totalUsedTokens : target.agent.context.usedTokens;
  const heading = isHive
    ? 'Usage breakdown'
    : snap.mode === 'solo'
      ? 'Usage breakdown'
      : `Usage breakdown · ${target.agent.name}`;

  const rowsHtml = BLOCK_ORDER.map(({ key, label, expandable }) => {
    const entry = blocks[key];
    if (!entry) return '';

    const isOpen = expandable && store.expandedBlocks.has(key);
    const hasDetails = expandable && (
      (Array.isArray(entry.subSplits) && entry.subSplits.length > 0)
      || (Array.isArray(entry.topConsumers) && entry.topConsumers.length > 0)
    );
    const canExpand = expandable && (hasDetails || (entry.tokens || 0) > 0);
    const swatchHtml = key === 'headroom'
      ? `<span class="ctx-swatch headroom">${renderHexSwatch()}</span>`
      : `<span class="ctx-swatch ${key}" aria-hidden="true"></span>`;

    const metaText = entry.meta || (entry.count ? `${entry.count} items` : '');

    let drawerHtml = '';
    if (isOpen) {
      const subSplits = Array.isArray(entry.subSplits) ? entry.subSplits.filter((s) => (s.tokens || 0) > 0) : [];
      const consumers = Array.isArray(entry.topConsumers) ? entry.topConsumers.slice(0, 5) : [];

      const splitsHtml = subSplits.length
        ? `<div class="ctx-subsplits">${subSplits.map((s) => `<div class="ctx-subsplit-row">
            <span class="ctx-subsplit-label"><span class="ctx-subsplit-dot" aria-hidden="true"></span><span>${esc(s.label)}</span></span>
            <span class="ctx-subsplit-val">${fmtTokens(s.tokens)} · ${fmtPct(s.percent)}</span>
          </div>`).join('')}</div>`
        : '';

      const consumersHtml = consumers.length
        ? `<div class="ctx-consumers-hdr">Top consumers</div>
           <ul class="ctx-consumers">${consumers.map((c) => {
             const barW = Math.max(4, Math.min(100, Number(c.percentOfBlock || 0)));
             const openBtn = c.fileUri
               ? `<button type="button" class="ctx-icon-btn sm" data-open-file="${esc(c.fileUri)}" title="Open file in side pane" aria-label="Open ${esc(c.label)}">${ICONS.open}</button>`
               : '';
             return `<li class="ctx-consumer-row">
               <div class="ctx-consumer-main">
                 <div class="ctx-consumer-top">
                   <span class="ctx-consumer-label" title="${esc(c.label)}">${esc(c.label)}</span>
                   ${c.detail ? `<span class="ctx-consumer-detail">${esc(c.detail)}</span>` : ''}
                 </div>
                 <span class="ctx-consumer-bar" aria-hidden="true"><i style="width:${barW.toFixed(1)}%"></i></span>
               </div>
               <div class="ctx-consumer-right">
                 <span class="ctx-consumer-tok" title="${fmtExact(c.tokens)} tokens">${fmtTokens(c.tokens)}</span>
                 ${openBtn}
               </div>
             </li>`;
           }).join('')}</ul>`
        : (!subSplits.length ? '<p class="ctx-drawer-empty">No individual heavy items recorded yet.</p>' : '');

      drawerHtml = `<div class="ctx-drawer" data-testid="ctx-consumers-${key}">
        ${splitsHtml}
        ${consumersHtml}
      </div>`;
    }

    const rowTag = canExpand
      ? `<button type="button" class="ctx-block-row" data-toggle-block="${key}" aria-expanded="${isOpen ? 'true' : 'false'}">`
      : '<div class="ctx-block-row static">';
    const rowClose = canExpand ? '</button>' : '</div>';

    return `<div class="ctx-block-item${isOpen ? ' open' : ''}" data-block="${key}" data-testid="ctx-block-${key}">
      ${rowTag}
        ${swatchHtml}
        <span class="ctx-block-label-col">
          <span class="ctx-block-name">${esc(label)}</span>
          ${metaText ? `<span class="ctx-block-meta">${esc(metaText)}</span>` : ''}
        </span>
        <span class="ctx-block-tok" title="${fmtExact(entry.tokens)} tokens">${fmtTokens(entry.tokens)}</span>
        <span class="ctx-block-pct">${fmtPct(entry.percent)}</span>
        <span>${canExpand ? ICONS.chevron : ''}</span>
      ${rowClose}
      ${drawerHtml}
    </div>`;
  }).join('');

  return `<section class="ctx-section ctx-breakdown-card" data-testid="ctx-breakdown-card" aria-label="${esc(heading)}">
    <div class="ctx-section-head">
      <h2 class="ctx-section-title">${esc(heading)}</h2>
      <span class="ctx-inline-meta ctx-num">${fmtTokens(totalUsed)} used</span>
    </div>
    <div class="ctx-blocks-list">${rowsHtml}</div>
  </section>`;
}

function renderQuotasBand(snap) {
  const quotas = snap?.quotas;
  if (!quotas) return '';

  const planParts = [];
  if (quotas.plan?.tierName) planParts.push(quotas.plan.tierName);
  if (Number.isFinite(quotas.plan?.creditsRemaining)) {
    planParts.push(`${fmtExact(quotas.plan.creditsRemaining)} cr`);
  } else if (quotas.plan?.aiCreditsEnabled) {
    planParts.push('AI Credits');
  }
  const planMeta = planParts.length
    ? `<span class="ctx-quota-plan">${esc(planParts.join(' · '))}</span>`
    : '';

  const warnings = Array.isArray(quotas.warnings) ? quotas.warnings : [];
  const warningsHtml = warnings.length
    ? `<div class="ctx-quota-warnings">${warnings.map((w) => `<div class="ctx-quota-warn${w.kind === 'exhausted' ? ' exhausted' : ''}">
        ${ICONS.alert}
        <span><strong>${esc(w.agentName)}</strong>: ${esc(w.message)}</span>
      </div>`).join('')}</div>`
    : '';

  let bodyHtml = '';
  if (quotas.available && Array.isArray(quotas.models) && quotas.models.length > 0) {
    const hasActiveModel = quotas.models.some((m) => m.isActiveModel);
    const rows = quotas.models.map((m) => {
      const pct = Math.max(0, Math.min(100, Math.round(Number(m.remainingPercent) || 0)));
      const level = pct < 20 ? ' low' : pct <= 50 ? ' warn' : '';
      const rowStateCls = m.isActiveModel ? ' active' : (hasActiveModel ? ' inactive' : '');
      const countdown = fmtCountdown(m.resetsAt);
      const poolTip = Array.isArray(m.poolModels) && m.poolModels.length > 1
        ? `Shared pool: ${m.poolModels.join(', ')}`
        : m.id;

      return `<div class="ctx-quota-row${rowStateCls}" data-testid="ctx-quota-${esc(m.id)}" title="${esc(poolTip)}">
        <div class="ctx-quota-top">
          <span class="ctx-quota-name">${esc(m.displayName || m.id)}</span>
          <span class="ctx-quota-nums">
            <span class="ctx-quota-pct${level}">${pct}%</span>
            ${countdown ? `<span data-resets-at="${esc(m.resetsAt)}">· ${esc(countdown)}</span>` : ''}
          </span>
        </div>
        <div class="ctx-quota-track" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(m.displayName || m.id)} quota remaining">
          <div class="ctx-quota-fill${level}" style="width:${pct}%"></div>
        </div>
      </div>`;
    }).join('');

    const observedText = quotas.observedAt ? `Snapshot ${fmtAgo(quotas.observedAt)}` : '';
    const staleNote = quotas.status === 'stale' ? 'Stale snapshot' : '';
    const footRight = quotas.plan?.quotaNote || staleNote;

    bodyHtml = `<div class="ctx-quota-list">${rows}</div>
      ${(observedText || footRight) ? `<div class="ctx-quota-foot">
        <span data-observed-at="${esc(quotas.observedAt || '')}">${esc(observedText)}</span>
        <span>${esc(footRight)}</span>
      </div>` : ''}`;
  } else {
    bodyHtml = `<div class="ctx-quota-unavail">
      <span title="${esc(quotas.reason || 'Quota data unavailable')}">Model quotas unavailable</span>
      <button type="button" class="ctx-link-btn primary" data-action="refresh">Retry</button>
    </div>`;
  }

  return `<section class="ctx-section ctx-quotas-card" data-testid="ctx-quotas-card" aria-label="Model quotas">
    <div class="ctx-section-head">
      <h2 class="ctx-section-title">Model quotas</h2>
      ${planMeta}
    </div>
    ${warningsHtml}
    ${bodyHtml}
  </section>`;
}

function renderEmptyView(snap) {
  const pickerHtml = store.conversations.length > 0
    ? `<div class="ctx-conv-picker">
        <h3 class="ctx-section-title">Recent conversations</h3>
        <ul class="ctx-conv-picker-list">${store.conversations.map((c) => `<li>
          <button type="button" class="ctx-conv-item" data-pick-conv="${esc(c.conversationId)}">
            <span class="ctx-conv-item-title">${esc(c.title || c.conversationId.slice(0, 8))}</span>
            <span class="ctx-conv-item-meta">${c.hasSwarm ? 'Swarm · ' : ''}${fmtTokens(c.usedTokens || 0)}</span>
          </button>
        </li>`).join('')}</ul>
      </div>`
    : '';

  return `${renderHeader(snap)}
  ${renderDisconnectedBanner()}
  <main class="ctx-empty" data-testid="ctx-main">
    ${renderBeeSvg({ archetype: 'solo', name: 'solo', state: 'waiting', loadTier: 'light', width: 64, height: 54 })}
    <h2 class="ctx-empty-title">No active conversation</h2>
    <p class="ctx-empty-body">Open Context in a conversation pane to inspect headroom, usage blocks, and swarm bees.</p>
    ${pickerHtml}
  </main>`;
}

function render() {
  const snap = store.snapshot;
  if (!snap) {
    if (store.connState === 'error') {
      appEl.classList.remove('has-hive');
      appEl.innerHTML = `${renderHeader(null)}${renderDisconnectedBanner()}`;
    }
    return;
  }

  if (snap.mode === 'empty' || !Array.isArray(snap.agents) || snap.agents.length === 0) {
    store.scopeMenuOpen = false;
    appEl.classList.remove('has-hive');
    appEl.innerHTML = renderEmptyView(snap);
    return;
  }

  const hasHive = snap.mode === 'swarm' || snap.mode === 'subagents';
  if (!hasHive) store.scopeMenuOpen = false;
  appEl.classList.toggle('has-hive', hasHive);

  const target = resolveSelectedTarget(snap);
  const hoverAttr = store.hoveredBlock ? ` data-hover-block="${esc(store.hoveredBlock)}"` : '';

  if (hasHive) {
    appEl.innerHTML = `${renderHeader(snap)}
      ${renderDisconnectedBanner()}
      <main class="ctx-main ctx-scope-detail" data-testid="ctx-main"${hoverAttr}>
        <div class="ctx-col-left">
          ${renderBeehiveStage(snap, target)}
          ${renderQuotasBand(snap)}
        </div>
        <div class="ctx-col-right">
          ${renderHeadroomHero(snap, target)}
          ${renderBreakdownLedger(snap, target)}
        </div>
      </main>`;
  } else {
    appEl.innerHTML = `${renderHeader(snap)}
      ${renderDisconnectedBanner()}
      <main class="ctx-main ctx-scope-detail" data-testid="ctx-main"${hoverAttr}>
        ${renderHeadroomHero(snap, target)}
        ${renderBreakdownLedger(snap, target)}
        ${renderQuotasBand(snap)}
      </main>`;
  }

  measureHoneycombWidth();
  if (store.hoveredAgentId) updatePeekTooltip(store.hoveredAgentId);
}

function applyHoverBlock(blockKey) {
  store.hoveredBlock = blockKey || null;
  const detail = appEl.querySelector('.ctx-scope-detail');
  if (!detail) return;
  if (store.hoveredBlock) detail.setAttribute('data-hover-block', store.hoveredBlock);
  else detail.removeAttribute('data-hover-block');
}

function updatePeekTooltip(agentId) {
  store.hoveredAgentId = agentId || null;
  const peek = document.getElementById('ctx-bee-peek');
  const wrap = appEl.querySelector('.ctx-honeycomb-wrap');
  if (!peek || !wrap) return;

  if (!agentId || !store.snapshot || store.scopeMenuOpen) {
    peek.classList.add('hidden');
    return;
  }

  const agent = store.snapshot.agents.find((a) => a.id === agentId);
  const btn = wrap.querySelector(`.hex-node[data-agent-id="${CSS.escape(agentId)}"]`);
  if (!agent || !btn) {
    peek.classList.add('hidden');
    return;
  }

  const role = ROLE_LABEL[agent.role] || agent.role;
  const status = STATUS_LABEL[agent.status] || agent.status;
  const ctx = agent.context;
  const actHtml = agent.activity
    ? `<div class="ctx-bee-peek-act${agent.activityKind === 'thinking' ? ' thinking' : ''}">${esc(agent.activity)}</div>`
    : '';

  peek.innerHTML = `<div class="ctx-bee-peek-head">
      <span class="ctx-bee-peek-name">${esc(agent.name)}</span>
      <span class="ctx-bee-peek-role">${esc(role)} · ${esc(status)}</span>
    </div>
    <div class="ctx-bee-peek-meta">${esc(agent.model?.displayName || agent.model?.id || '')}</div>
    <div class="ctx-bee-peek-ctx">${fmtTokens(ctx.usedTokens)} / ${fmtTokens(ctx.contextWindow)} · ${fmtTokens(ctx.headroomTokens)} free (${fmtPct(ctx.headroomPercent)})</div>
    ${actHtml}`;

  peek.classList.remove('hidden');

  const wrapRect = wrap.getBoundingClientRect();
  const btnRect = btn.getBoundingClientRect();
  const peekW = peek.offsetWidth || 226;
  const peekH = peek.offsetHeight || 78;

  let left = (btnRect.left - wrapRect.left) + (btnRect.width / 2) - (peekW / 2);
  left = Math.max(8, Math.min(wrapRect.width - peekW - 8, left));

  let top = (btnRect.top - wrapRect.top) - peekH - 6;
  if (top < 6) top = (btnRect.bottom - wrapRect.top) + 6;
  if (top + peekH > wrapRect.height - 6) top = Math.max(6, wrapRect.height - peekH - 6);

  peek.style.left = `${Math.round(left)}px`;
  peek.style.top = `${Math.round(top)}px`;
}

function measureHoneycombWidth() {
  const wrap = appEl.querySelector('.ctx-honeycomb-wrap');
  if (!wrap) return;
  const w = Math.floor(wrap.clientWidth);
  if (w >= 160 && Math.abs(w - store.lastHoneycombWidth) > 12) {
    store.lastHoneycombWidth = w;
    if (store.snapshot && store.hiveViewMode === 'hive') {
      const target = resolveSelectedTarget(store.snapshot);
      const stage = appEl.querySelector('.ctx-beehive-card');
      if (stage) stage.outerHTML = renderBeehiveStage(store.snapshot, target);
    }
  }
}

function closeScopeMenu({ restoreFocus = false } = {}) {
  if (!store.scopeMenuOpen) return;
  store.scopeMenuOpen = false;
  render();
  if (restoreFocus) {
    const trigger = appEl.querySelector('[data-testid="ctx-scope-trigger"]');
    if (trigger) trigger.focus();
  }
}

function isPaneHidden() {
  return document.hidden || window.innerWidth === 0 || window.innerHeight === 0;
}

function nextPollDelay() {
  if (isPaneHidden()) return POLL_HIDDEN_MS;
  const agents = store.snapshot?.agents || [];
  const anyWorking = agents.some((a) => a.status === 'working');
  return anyWorking ? POLL_WORKING_MS : POLL_IDLE_MS;
}

function scheduleNextPoll() {
  clearTimeout(store.pollTimer);
  store.pollTimer = setTimeout(() => poll({ force: false }), nextPollDelay());
}

async function fetchRecentConversationsIfNeeded() {
  if (store.fixture) return;
  try {
    const data = await apiGetJson('/api/conversations?limit=12');
    store.conversations = Array.isArray(data?.conversations) ? data.conversations : [];
  } catch {
    store.conversations = [];
  }
}

async function poll({ force = false } = {}) {
  if (store.inFlight) return;
  store.inFlight = true;
  if (force) {
    store.isRefreshing = true;
    const btn = appEl.querySelector('[data-testid="ctx-refresh-btn"]');
    if (btn) btn.classList.add('spinning');
  }

  try {
    const conv = activeConversationId();
    if (conv !== store.conversationId) {
      store.conversationId = conv;
      store.etag = '';
      store.selectedAgentId = null;
      store.scopeMenuOpen = false;
      store.hiveZoom = 1;
      store.lastUsedByKey.clear();
      store.announcedCritical.clear();
    }

    const q = new URLSearchParams();
    if (conv) q.set('conversationId', conv);
    if (store.fixture) q.set('fixture', store.fixture);
    if (!force && store.etag) q.set('etag', store.etag);
    if (force) q.set('force', '1');

    const data = await apiGetJson(`/api/context?${q.toString()}`);
    if (!data || typeof data !== 'object') {
      throw new Error('Empty response from backend');
    }

    store.lastOkAt = Date.now();
    store.errorMessage = '';
    store.connState = 'live';

    if (data.unchanged) {
      if (!store.snapshot) {
        store.etag = '';
        throw new Error('Initial snapshot unavailable');
      }
      const errBanner = appEl.querySelector('[data-testid="ctx-error-banner"]');
      if (errBanner) errBanner.remove();
    } else {
      store.etag = data.etag || '';
      store.snapshot = data;
      trackDeltasAndAlerts(data);
      if (data.mode === 'empty') {
        await fetchRecentConversationsIfNeeded();
      }
      render();
    }
  } catch (err) {
    store.errorMessage = err?.message || 'Network error';
    store.connState = store.snapshot ? 'stale' : 'error';
    render();
  } finally {
    store.inFlight = false;
    store.isRefreshing = false;
    const btn = appEl.querySelector('[data-testid="ctx-refresh-btn"]');
    if (btn) btn.classList.remove('spinning');
    scheduleNextPoll();
  }
}

setInterval(() => {
  appEl.querySelectorAll('[data-resets-at]').forEach((el) => {
    const cd = fmtCountdown(el.dataset.resetsAt);
    if (cd) el.textContent = `· ${cd}`;
  });
  appEl.querySelectorAll('[data-observed-at]').forEach((el) => {
    const ago = fmtAgo(el.dataset.observedAt);
    if (ago) el.textContent = `Snapshot ${ago}`;
  });
}, COUNTDOWN_TICK_MS);

appEl.addEventListener('click', (e) => {
  const scopeTrigger = e.target.closest('[data-action="toggle-scope"]');
  if (scopeTrigger) {
    e.stopPropagation();
    store.scopeMenuOpen = !store.scopeMenuOpen;
    store.hoveredAgentId = null;
    render();
    if (store.scopeMenuOpen) {
      const activeOpt = appEl.querySelector('.ctx-scope-popover .ctx-popover-item.active .ctx-popover-btn')
        || appEl.querySelector('.ctx-scope-popover .ctx-popover-btn');
      if (activeOpt) activeOpt.focus();
    }
    return;
  }

  const pickScope = e.target.closest('[data-pick-scope]');
  if (pickScope) {
    store.selectedAgentId = pickScope.dataset.pickScope;
    store.scopeMenuOpen = false;
    store.hoveredAgentId = null;
    render();
    const trigger = appEl.querySelector('[data-testid="ctx-scope-trigger"]');
    if (trigger) trigger.focus();
    return;
  }

  const refreshBtn = e.target.closest('[data-action="refresh"]');
  if (refreshBtn) {
    poll({ force: true });
    return;
  }

  const pickConv = e.target.closest('[data-pick-conv]');
  if (pickConv) {
    store.pickedConversationId = pickConv.dataset.pickConv;
    store.etag = '';
    poll({ force: true });
    return;
  }

  const openConvBtn = e.target.closest('[data-open-conv]');
  if (openConvBtn) {
    e.stopPropagation();
    store.scopeMenuOpen = false;
    openConversation(openConvBtn.dataset.openConv);
    return;
  }

  const openFileBtn = e.target.closest('[data-open-file]');
  if (openFileBtn) {
    e.stopPropagation();
    openWorkspaceFile(openFileBtn.dataset.openFile);
    return;
  }

  const zoomBtn = e.target.closest('[data-zoom]');
  if (zoomBtn) {
    const action = zoomBtn.dataset.zoom;
    const zmax = store.lastLayout?.zmax || 1;
    if (action === 'fit') store.hiveZoom = 1;
    else if (action === 'in') store.hiveZoom = Math.min(zmax, store.hiveZoom * ZOOM_STEP);
    else if (action === 'out') store.hiveZoom = Math.max(1, store.hiveZoom / ZOOM_STEP);
    render();
    return;
  }

  const hiveModeBtn = e.target.closest('[data-hive-mode]');
  if (hiveModeBtn) {
    const mode = hiveModeBtn.dataset.hiveMode;
    if (mode && mode !== store.hiveViewMode) {
      store.hiveViewMode = mode;
      store.hoveredAgentId = null;
      render();
    }
    return;
  }

  const hexNode = e.target.closest('.hex-node[data-agent-id]');
  if (hexNode) {
    const id = hexNode.dataset.agentId;
    const curTarget = resolveSelectedTarget(store.snapshot);
    const curId = curTarget?.type === 'agent' ? curTarget.agent.id : 'hive';
    store.selectedAgentId = curId === id ? 'hive' : id;
    store.scopeMenuOpen = false;
    store.hoveredAgentId = null;
    render();
    return;
  }

  const selBtn = e.target.closest('[data-select-agent]');
  if (selBtn) {
    store.selectedAgentId = selBtn.dataset.selectAgent;
    store.scopeMenuOpen = false;
    store.hoveredAgentId = null;
    render();
    return;
  }

  const barSeg = e.target.closest('[data-bar-block]');
  if (barSeg) {
    const key = barSeg.dataset.barBlock;
    if (key && key !== 'headroom') {
      if (store.expandedBlocks.has(key)) store.expandedBlocks.delete(key);
      else store.expandedBlocks.add(key);
      render();
      const row = appEl.querySelector(`[data-testid="ctx-block-${CSS.escape(key)}"]`);
      if (row) row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    return;
  }

  const toggleBlockBtn = e.target.closest('[data-toggle-block]');
  if (toggleBlockBtn) {
    const key = toggleBlockBtn.dataset.toggleBlock;
    if (store.expandedBlocks.has(key)) store.expandedBlocks.delete(key);
    else store.expandedBlocks.add(key);
    render();
  }
});

document.addEventListener('click', (e) => {
  if (!store.scopeMenuOpen) return;
  if (e.target.closest('.ctx-scope-popover') || e.target.closest('[data-action="toggle-scope"]')) return;
  closeScopeMenu({ restoreFocus: false });
});

appEl.addEventListener('pointerover', (e) => {
  const hexNode = e.target.closest('.hex-node[data-agent-id]');
  if (hexNode) {
    if (store.hoveredAgentId !== hexNode.dataset.agentId) {
      updatePeekTooltip(hexNode.dataset.agentId);
    }
    return;
  }

  const barSeg = e.target.closest('[data-bar-block]');
  if (barSeg) {
    applyHoverBlock(barSeg.dataset.barBlock);
    return;
  }

  const blockItem = e.target.closest('.ctx-block-item[data-block]');
  if (blockItem) {
    applyHoverBlock(blockItem.dataset.block);
  }
});

appEl.addEventListener('pointerout', (e) => {
  if (e.target.closest('.hex-node[data-agent-id]') && !e.relatedTarget?.closest?.('.hex-node[data-agent-id]')) {
    updatePeekTooltip(null);
  }
  if (
    (e.target.closest('[data-bar-block]') || e.target.closest('.ctx-block-item[data-block]'))
    && !e.relatedTarget?.closest?.('[data-bar-block], .ctx-block-item[data-block]')
  ) {
    applyHoverBlock(null);
  }
});

appEl.addEventListener('focusin', (e) => {
  const hexNode = e.target.closest('.hex-node[data-agent-id]');
  if (hexNode) updatePeekTooltip(hexNode.dataset.agentId);

  const barSeg = e.target.closest('[data-bar-block]');
  if (barSeg) applyHoverBlock(barSeg.dataset.barBlock);

  const blockItem = e.target.closest('.ctx-block-item[data-block]');
  if (blockItem) applyHoverBlock(blockItem.dataset.block);
});

appEl.addEventListener('focusout', (e) => {
  if (e.target.closest('.hex-node[data-agent-id]') && !e.relatedTarget?.closest?.('.hex-node[data-agent-id]')) {
    updatePeekTooltip(null);
  }
  if (
    (e.target.closest('[data-bar-block]') || e.target.closest('.ctx-block-item[data-block]'))
    && !e.relatedTarget?.closest?.('[data-bar-block], .ctx-block-item[data-block]')
  ) {
    applyHoverBlock(null);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if (store.scopeMenuOpen) {
    closeScopeMenu({ restoreFocus: true });
    return;
  }
  if (store.hoveredAgentId) {
    updatePeekTooltip(null);
    return;
  }
  const snap = store.snapshot;
  if (snap && (snap.mode === 'swarm' || snap.mode === 'subagents')) {
    const curTarget = resolveSelectedTarget(snap);
    if (curTarget?.type === 'agent') {
      store.selectedAgentId = 'hive';
      render();
    }
  }
});

appEl.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    const popBtn = e.target.closest('.ctx-popover-btn');
    if (popBtn && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const opts = [...appEl.querySelectorAll('.ctx-scope-popover .ctx-popover-btn')];
      const idx = opts.indexOf(popBtn);
      if (idx >= 0) {
        e.preventDefault();
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        opts[(idx + dir + opts.length) % opts.length].focus();
      }
      return;
    }

    const hexNode = e.target.closest('.hex-node');
    if (hexNode) {
      const nodes = [...appEl.querySelectorAll('.hex-node')];
      const idx = nodes.indexOf(hexNode);
      if (idx >= 0) {
        e.preventDefault();
        const dir = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
        nodes[(idx + dir + nodes.length) % nodes.length].focus();
      }
    }
  }
});

document.addEventListener('visibilitychange', () => {
  if (!isPaneHidden()) poll({ force: false });
});

let resizeQueued = false;
let wasZeroWidth = window.innerWidth === 0;
function onPaneResize() {
  if (resizeQueued) return;
  resizeQueued = true;
  requestAnimationFrame(() => {
    resizeQueued = false;
    measureHoneycombWidth();
    const nowVisible = !isPaneHidden();
    if (wasZeroWidth && nowVisible) {
      wasZeroWidth = false;
      poll({ force: false });
    } else if (!nowVisible) {
      wasZeroWidth = true;
    }
  });
}

window.addEventListener('resize', onPaneResize);
if (typeof ResizeObserver === 'function' && appEl) {
  new ResizeObserver(onPaneResize).observe(appEl);
}

appEl.addEventListener('error', (e) => {
  const img = e.target;
  if (img && img.matches && img.matches('img[data-brand-logo]')) {
    brandLogoFailed = true;
    const holder = img.closest('.ctx-brand-mark');
    if (holder) holder.innerHTML = renderBrandMark();
  }
}, true);

poll({ force: true });
})();
