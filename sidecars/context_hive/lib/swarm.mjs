import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isValidConversationId, readCached, safeReaddir, statOf, swarmDir } from './appdata.mjs';

const ROLE_WORKER_RE = /^(?:narrator|monitor)(?:-\d+)?$/i;
const DONE_POST_RE = /^(?:@[\p{L}\p{Nd}_-]+\s+)*\[done\](?:\s|$|[.,:;!?)])/iu;
const ROSTER_SCAN_TTL_MS = 3000;

let swarmDirCache = { key: '', builtAt: 0, list: [] };

export function clearSwarmCache() {
  swarmDirCache = { key: '', builtAt: 0, list: [] };
}

export function parseRoster(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return null;
    const members = parsed.members && typeof parsed.members === 'object' ? parsed.members : {};
    return {
      title: typeof parsed.title === 'string' ? parsed.title : '',
      members,
    };
  } catch {
    return null;
  }
}

export function roleOf(name, member) {
  const r = typeof member?.role === 'string' ? member.role.trim().toLowerCase() : '';
  if (r && r !== 'worker') return r;
  const match = /^(narrator|monitor)(?:-\d+)?$/i.exec(String(name || ''));
  return match ? match[1].toLowerCase() : (r || 'worker');
}

export function isRoleWorker(name, member) {
  const r = roleOf(name, member);
  return Boolean((r && r !== 'worker' && r !== 'coordinator') || ROLE_WORKER_RE.test(String(name || '')));
}

function memberNamed(roster, convId) {
  if (!roster?.members) return null;
  for (const [name, m] of Object.entries(roster.members)) {
    if (m && typeof m === 'object' && m.conversation_id === convId) return name;
  }
  return null;
}

function scanLocalSwarmDirs(appDataDirs, now = Date.now()) {
  const cacheKey = appDataDirs.join('\0');
  if (swarmDirCache.key === cacheKey && now - swarmDirCache.builtAt < ROSTER_SCAN_TTL_MS) {
    return swarmDirCache.list;
  }
  const seen = new Set();
  const list = [];
  for (const appData of appDataDirs) {
    for (const id of safeReaddir(join(appData, 'brain'))) {
      if (!isValidConversationId(id) || seen.has(id)) continue;
      if (existsSync(join(swarmDir(appData, id), 'members.json'))) {
        seen.add(id);
        list.push({ appData, id });
      }
    }
  }
  swarmDirCache = { key: cacheKey, builtAt: now, list };
  return list;
}

export function locateSwarm(convId, appDataDirs, now = Date.now()) {
  if (!isValidConversationId(convId)) return null;

  for (const appData of appDataDirs) {
    const membersPath = join(swarmDir(appData, convId), 'members.json');
    if (existsSync(membersPath)) {
      const roster = parseRoster(readCached(membersPath).text || '');
      if (roster) {
        return { appData, swarmId: convId, memberName: memberNamed(roster, convId) || 'coordinator' };
      }
    }
  }

  for (const { appData, id } of scanLocalSwarmDirs(appDataDirs, now)) {
    const membersPath = join(swarmDir(appData, id), 'members.json');
    const roster = parseRoster(readCached(membersPath).text || '');
    const memberName = memberNamed(roster, convId);
    if (memberName) {
      return { appData, swarmId: id, memberName };
    }
  }
  return null;
}

function boardTimeToIso(rawTime) {
  if (typeof rawTime !== 'string' || !rawTime.trim()) return '';
  const ms = Date.parse(rawTime.includes('T') ? rawTime : rawTime.replace(' ', 'T'));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

const NAME_RUNE_RE = /[\p{L}\p{Nd}_-]/u;

function mentionsToken(lowerText, lowerToken) {
  if (!lowerToken) return false;
  for (let i = lowerText.indexOf('@'); i >= 0; i = lowerText.indexOf('@', i + 1)) {
    if (i > 0) {
      const before = [...lowerText.slice(Math.max(0, i - 2), i)].pop();
      if (before && NAME_RUNE_RE.test(before)) continue;
    }
    if (!lowerText.startsWith(lowerToken, i + 1)) continue;
    const j = i + 1 + lowerToken.length;
    if (j >= lowerText.length) return true;
    if (!NAME_RUNE_RE.test(String.fromCodePoint(lowerText.codePointAt(j)))) return true;
  }
  return false;
}

function messageMentionsMember(lowerText, memberName) {
  const lower = String(memberName || '').toLowerCase();
  if (!lower) return false;
  if (mentionsToken(lowerText, lower) || mentionsToken(lowerText, 'all')) return true;
  const grp = lower.match(/^(.+)-\d+$/);
  return grp ? mentionsToken(lowerText, grp[1]) : false;
}

export function readSwarmData(appData, swarmId) {
  const dir = swarmDir(appData, swarmId);
  const membersPath = join(dir, 'members.json');
  const boardPath = join(dir, 'board.jsonl');

  const membersFile = readCached(membersPath);
  const boardFile = readCached(boardPath);
  const roster = parseRoster(membersFile.text || '') || { title: '', members: {} };
  const rosterNames = Object.keys(roster.members || {});

  const messages = [];
  if (boardFile.text) {
    for (const line of boardFile.text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg && typeof msg === 'object') messages.push(msg);
      } catch {
      }
    }
  }

  let head = 0;
  let lastPostTime = '';
  const postStatsByAgent = new Map();
  const ensureStats = (name) => {
    let st = postStatsByAgent.get(name);
    if (!st) {
      st = { posts: 0, lastPostSeq: 0, lastPostTime: '', lastPostText: '', lastMentionedSeq: 0 };
      postStatsByAgent.set(name, st);
    }
    return st;
  };

  for (const msg of messages) {
    const seq = Number(msg.seq) || 0;
    if (seq > head) head = seq;
    if (msg.control && typeof msg.control === 'object') continue;
    const agent = String(msg.agent || '');
    const text = String(msg.text || '');
    const timeIso = boardTimeToIso(msg.time);
    if (timeIso) lastPostTime = timeIso;
    if (agent) {
      const prev = ensureStats(agent);
      prev.posts += 1;
      prev.lastPostSeq = seq;
      prev.lastPostTime = timeIso || prev.lastPostTime;
      prev.lastPostText = text;
    }
    if (text && rosterNames.length) {
      const lowerText = text.toLowerCase();
      for (const name of rosterNames) {
        if (name === agent) continue;
        if (messageMentionsMember(lowerText, name)) {
          const st = ensureStats(name);
          if (seq > st.lastMentionedSeq) st.lastMentionedSeq = seq;
        }
      }
    }
  }

  if (head === 0 && messages.length > 0) head = messages.length;

  return {
    swarmId,
    dir,
    roster,
    head,
    totalMessages: messages.length,
    lastPostTime,
    postStatsByAgent,
    membersStat: statOf(membersPath),
    boardStat: statOf(boardPath),
  };
}

export function deriveSwarmMemberStatus(member, analysis, postStats) {
  const phase = typeof member?.phase === 'string' ? member.phase.toUpperCase() : '';
  const desired = typeof member?.desired_state === 'string' ? member.desired_state.toUpperCase() : '';

  if (member?.killed || desired === 'KILLED' || phase === 'KILLED') {
    return { status: 'killed', statusDetail: 'Removed from swarm' };
  }
  if (analysis?.failure) {
    return { status: 'error', statusDetail: analysis.failure.text };
  }
  if (phase === 'STOPPED') {
    return { status: 'stopped', statusDetail: 'Not loaded; @mention to resume' };
  }
  if (typeof analysis?.idle === 'boolean') {
    if (analysis.idle) {
      const lastMentionedSeq = Number(postStats?.lastMentionedSeq) || 0;
      const lastSeq = postStats?.lastPostSeq || 0;
      const lastText = String(postStats?.lastPostText || '').trim();
      if (lastText && DONE_POST_RE.test(lastText) && lastSeq >= lastMentionedSeq) {
        return { status: 'done', statusDetail: 'Reported [done] on board' };
      }
      const wakeDetail =
        member?.wake_mode === 'anything' ? 'Waiting for any board post' : 'Waiting for @mentions';
      return { status: 'waiting', statusDetail: wakeDetail };
    }
    return { status: 'working', statusDetail: analysis.activity || 'Mid-turn' };
  }

  if (member?.wake_mode === 'mentions' || member?.wake_mode === 'anything') {
    return {
      status: 'waiting',
      statusDetail: member.wake_mode === 'anything' ? 'Waiting for any board post' : 'Waiting for @mentions',
    };
  }
  return { status: 'working', statusDetail: 'Starting turn' };
}
