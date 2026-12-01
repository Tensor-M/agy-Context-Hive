import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ID_RE = /^[0-9a-f-]{8,64}$/i;

const PREFERRED_PRODUCTS = ['antigravity', 'antigravity-ide', 'antigravity-cli'];
const WIN_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/i;

export function isValidConversationId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

export function safeReaddir(dirPath) {
  try {
    return readdirSync(dirPath);
  } catch {
    return [];
  }
}

export function statOf(filePath) {
  try {
    const s = statSync(filePath);
    return { mtime: s.mtimeMs, size: s.size, ino: s.ino };
  } catch {
    return { mtime: 0, size: -1, ino: 0 };
  }
}

export function findAppDataDirs(env = process.env) {
  const override = env.CONTEXT_HIVE_APP_DATA_DIR;
  if (override) {
    return existsSync(join(override, 'brain')) ? [override] : [];
  }

  const execDataDir = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (execDataDir) {
    for (let d = execDataDir; d !== dirname(d); d = dirname(d)) {
      if (basename(d) !== 'sidecar_data') continue;
      const appData = dirname(d);
      return existsSync(join(appData, 'brain')) ? [appData] : [];
    }
    return [];
  }

  const explicit = env.ANTIGRAVITY_APP_DATA_DIR;
  if (explicit && existsSync(join(explicit, 'brain'))) {
    return [explicit];
  }

  const root = join(homedir(), '.gemini');
  const entries = safeReaddir(root);
  const ordered = [
    ...PREFERRED_PRODUCTS.filter((p) => entries.includes(p)),
    ...entries.filter((e) => !PREFERRED_PRODUCTS.includes(e)).sort(),
  ];
  return ordered
    .map((name) => join(root, name))
    .filter((dir) => existsSync(join(dir, 'brain')));
}

export const brainDir = (appData, convId) => join(appData, 'brain', convId);

export const swarmDir = (appData, convId) =>
  join(appData, 'brain', convId, '.system_generated', 'swarm');

export function transcriptPaths(appData, convId) {
  const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs');
  return {
    compact: join(logsDir, 'transcript.jsonl'),
    full: join(logsDir, 'transcript_full.jsonl'),
  };
}

export function findConversationAppData(convId, appDataDirs = findAppDataDirs()) {
  if (!isValidConversationId(convId)) return null;
  for (const appData of appDataDirs) {
    if (existsSync(brainDir(appData, convId))) return appData;
  }
  return null;
}

const fileCache = new Map();

export function readCached(filePath, maxBytes = Infinity) {
  const s = statOf(filePath);
  if (s.size < 0) {
    fileCache.delete(filePath);
    return { text: null, ...s };
  }
  if (s.size > maxBytes) {
    fileCache.delete(filePath);
    return { text: null, tooLarge: true, ...s };
  }
  const key = `${s.mtime}:${s.size}:${s.ino}`;
  const hit = fileCache.get(filePath);
  if (hit && hit.key === key) {
    fileCache.delete(filePath);
    fileCache.set(filePath, hit);
    return { text: hit.text, ...s };
  }
  let text = null;
  try {
    text = readFileSync(filePath, 'utf-8');
  } catch {
    return { text: null, ...s };
  }
  fileCache.delete(filePath);
  fileCache.set(filePath, { key, text });
  if (fileCache.size > 512) {
    fileCache.delete(fileCache.keys().next().value);
  }
  return { text, ...s };
}

export function clearFileCache() {
  fileCache.clear();
}

export function canonicalFileUri(rawTarget) {
  if (typeof rawTarget !== 'string') return null;
  let target = rawTarget.trim();
  if ((target.startsWith('"') && target.endsWith('"')) || (target.startsWith("'") && target.endsWith("'"))) {
    target = target.slice(1, -1).trim();
  }
  if (!target || target.length > 4096) return null;
  if (target.includes('\0') || target.includes('%') || ENCODED_TRAVERSAL_RE.test(target)) return null;
  const segments = target.split(/[\\/]/);
  if (segments.some((seg) => seg === '..')) return null;
  if (!isAbsolute(target) && !WIN_DRIVE_RE.test(target)) return null;

  try {
    const real = realpathSync(target);
    if (!statSync(real).isFile()) return null;
    return pathToFileURL(real).href;
  } catch {
    return null;
  }
}

export function listLocalConversations(appDataDirs = findAppDataDirs(), limit = 20) {
  const capped = Math.max(1, Math.min(50, Number(limit) || 20));
  const seen = new Set();
  const entries = [];

  for (const appData of appDataDirs) {
    const root = join(appData, 'brain');
    for (const id of safeReaddir(root)) {
      if (!isValidConversationId(id) || seen.has(id)) continue;
      seen.add(id);
      const tp = transcriptPaths(appData, id);
      const compactStat = statOf(tp.compact);
      const fullStat = compactStat.size < 0 ? statOf(tp.full) : { mtime: 0, size: -1 };
      const swarmStat = statOf(join(swarmDir(appData, id), 'members.json'));
      const mtime = Math.max(compactStat.mtime, fullStat.mtime, swarmStat.mtime);
      if (mtime <= 0) continue;
      entries.push({
        appData,
        conversationId: id,
        hasSwarm: swarmStat.size >= 0,
        mtime,
      });
    }
  }

  entries.sort((a, b) => b.mtime - a.mtime);
  return entries.slice(0, capped);
}
