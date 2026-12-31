import fs from "node:fs/promises";
import path from "node:path";
import { CODEX_HOME, SESSION_INDEX, SESSION_ROOT } from "./paths.mjs";

const markers = ["usagelimit", "usage_limit", "rate limit", "rate_limit", "quota"];
const MAX_INDEX_CANDIDATES = 300;
const MAX_FALLBACK_FILES = 80;
const MAX_TAIL_BYTES = 65536;

function timestamp(value) {
  if (typeof value === "number") return value > 10000000000 ? value : value * 1000;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function safeRolloutPath(value) {
  if (!value) return null;
  const raw = String(value).replace(/^~\//, process.env.HOME || "");
  const resolved = path.resolve(path.isAbsolute(raw) ? raw : path.join(CODEX_HOME, raw));
  const root = path.resolve(SESSION_ROOT) + path.sep;
  return resolved.startsWith(root) && resolved.endsWith(".jsonl") ? resolved : null;
}

async function indexSessions() {
  const result = [];
  let text;
  try { text = await fs.readFile(SESSION_INDEX, "utf8"); } catch { return result; }
  for (const line of text.split(/\r?\n/).slice(-MAX_INDEX_CANDIDATES)) {
    try {
      const item = JSON.parse(line);
      const id = item.id || item.thread_id;
      if (id) result.push({ id: String(id), item });
    } catch {}
  }
  return result;
}

async function readTail(file) {
  let handle;
  try {
    handle = await fs.open(file, "r");
    const stat = await handle.stat();
    const size = Math.min(stat.size, MAX_TAIL_BYTES);
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, stat.size - size);
    return buffer.toString("utf8");
  } catch {
    return "";
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function readHead(file) {
  let handle;
  try {
    handle = await fs.open(file, "r");
    const stat = await handle.stat();
    const size = Math.min(stat.size, MAX_TAIL_BYTES);
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, 0);
    return buffer.toString("utf8");
  } catch {
    return "";
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function recentFallbackFiles() {
  const output = [];
  const now = new Date();
  for (let offset = 0; offset < 3; offset += 1) {
    const date = new Date(now.getTime() - offset * 86400000);
    const dir = path.join(SESSION_ROOT, String(date.getUTCFullYear()), String(date.getUTCMonth() + 1).padStart(2, "0"), String(date.getUTCDate()).padStart(2, "0"));
    let entries = [];
    try { entries = await fs.readdir(dir); } catch { continue; }
    for (const name of entries) if (name.startsWith("rollout-") && name.endsWith(".jsonl")) output.push(path.join(dir, name));
  }
  const withStats = await Promise.all(output.map(async (file) => ({ file, stat: await fs.stat(file).catch(() => null) })));
  return withStats.filter((item) => item.stat).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs).slice(0, MAX_FALLBACK_FILES).map((item) => item.file);
}

function classify(text) {
  let result = { status: "unknown", reason: "没有明确的结构化终态" };
  for (const line of text.split(/\r?\n/)) {
    let item;
    try { item = JSON.parse(line); } catch { continue; }
    const payload = item?.payload || {};
    const type = String(payload.type || "").toLowerCase();
    const status = String(payload.status || "").toLowerCase();
    const reason = String(payload.reason || "").toLowerCase();
    if (["task_complete", "turn_complete", "completed"].includes(type) || ["completed", "success"].includes(status)) {
      result = { status: "completed", reason: "对话正常结束" };
      continue;
    }
    if (type.includes("cancel") || type.includes("abort") || status.includes("cancel") || reason.includes("user")) {
      result = { status: "cancelled", reason: "用户取消或中止" };
      continue;
    }
    const details = JSON.stringify({ type, status, error: payload.error, message: payload.message, reason: payload.reason, code: payload.code, rateLimitReachedType: payload.rate_limits?.rate_limit_reached_type });
    const lower = details.toLowerCase();
    const explicitLimit = lower.includes("usagelimitexceeded") || lower.includes("usagelimitexeeded") || lower.includes("usagelimited") || lower.includes("usage_limit_reached") || lower.includes("rate_limit_reached") || (payload.rate_limits?.rate_limit_reached_type != null);
    if (explicitLimit) result = { status: "usageLimited", reason: "结构化事件明确指向额度限制" };
    else if ((type.includes("failed") || type.includes("error") || status.includes("failed") || status.includes("error")) && markers.some((marker) => lower.includes(marker))) result = { status: "failed", reason: "结构化失败事件指向额度限制" };
  }
  return result;
}

function metadataTitle(metadata) {
  return metadata?.thread_name || metadata?.title || "<无标题>";
}

function sessionMetaMatches(text, threadId) {
  for (const line of text.split(/\r?\n/)) {
    let item;
    try { item = JSON.parse(line); } catch { continue; }
    const payload = item?.payload || {};
    const eventType = item?.type || payload.type;
    if (eventType !== "session_meta") continue;
    const values = [payload.session_id, payload.parent_thread_id, payload.id, item.thread_id].filter(Boolean).map(String);
    if (values.includes(threadId)) return { item, payload };
  }
  return null;
}

function idFromFile(file) {
  const match = path.basename(file).match(/[0-9a-f]{8}-[0-9a-f-]{27,}/i);
  return match ? match[0] : path.basename(file, ".jsonl");
}

export async function scanCandidates(sinceMs = 86400000) {
  const cutoff = Date.now() - sinceMs;
  const indexed = await indexSessions();
  const byId = new Map(indexed.map((entry) => [entry.id, entry.item]));
  const usable = indexed.filter(({ item }) => (timestamp(item.updated_at) || 0) >= cutoff).sort((a, b) => (timestamp(b.item.updated_at) || 0) - (timestamp(a.item.updated_at) || 0));
  const files = [];
  for (const entry of usable.slice(0, MAX_INDEX_CANDIDATES)) {
    const file = safeRolloutPath(entry.item.rollout_path);
    if (file) files.push({ file, id: entry.id, metadata: entry.item });
  }
  if (!files.length) {
    for (const file of await recentFallbackFiles()) {
      const id = idFromFile(file);
      files.push({ file, id, metadata: byId.get(id) || {} });
    }
  }
  const candidates = new Map();
  for (const entry of files.slice(0, MAX_INDEX_CANDIDATES)) {
    const text = await readTail(entry.file);
    const result = classify(text);
    if (!result || !["usageLimited", "failed"].includes(result.status)) continue;
    candidates.set(entry.id, {
      sessionId: entry.id,
      title: metadataTitle(entry.metadata),
      updatedAt: timestamp(entry.metadata.updated_at) || Date.now(),
      status: result.status,
      reason: result.reason,
      resumed: false,
    });
  }
  return [...candidates.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

function dayDirectory(date) {
  return path.join(SESSION_ROOT, String(date.getUTCFullYear()), String(date.getUTCMonth() + 1).padStart(2, "0"), String(date.getUTCDate()).padStart(2, "0"));
}

async function directRolloutFiles(threadId, indexedMatch) {
  const stamp = timestamp(indexedMatch?.item?.updated_at);
  const base = new Date(stamp || Date.now());
  const directories = new Set();
  for (let offset = -1; offset <= 1; offset += 1) directories.add(dayDirectory(new Date(base.getTime() + offset * 86400000)));
  const found = [];
  for (const dir of directories) {
    let entries = [];
    try { entries = await fs.readdir(dir); } catch { continue; }
    for (const name of entries) {
      if (!name.startsWith("rollout-") || !name.endsWith(".jsonl") || !name.includes(threadId)) continue;
      const file = path.join(dir, name);
      const head = await readHead(file);
      if (!sessionMetaMatches(head, threadId)) continue;
      const stat = await fs.stat(file).catch(() => null);
      found.push({ file, metadata: indexedMatch?.item || {}, updatedAt: stat?.mtimeMs || 0 });
    }
  }
  return found;
}

export async function findThreadInfo(threadId) {
  const indexed = await indexSessions();
  const indexedMatch = [...indexed].reverse().find((entry) => entry.id === threadId);
  const files = [];
  if (indexedMatch) {
    const indexedPath = safeRolloutPath(indexedMatch.item.rollout_path);
    if (indexedPath) files.push({ file: indexedPath, metadata: indexedMatch.item, updatedAt: timestamp(indexedMatch.item.updated_at) || 0 });
  }
  files.push(...await directRolloutFiles(threadId, indexedMatch));
  if (!files.length) {
    for (const file of await recentFallbackFiles()) {
      const head = await readHead(file);
      const match = sessionMetaMatches(head, threadId);
      if (match) {
        const childId = match.payload.id || match.payload.session_id || threadId;
        const metadata = indexed.find((entry) => entry.id === String(childId))?.item || {};
        const stat = await fs.stat(file).catch(() => null);
        files.push({ file, metadata, updatedAt: stat?.mtimeMs || 0 });
      }
    }
  }
  files.sort((a, b) => b.updatedAt - a.updatedAt);
  const found = files[0];
  if (!found) return { threadId, title: null, file: null, updatedAt: null };
  return { threadId, title: metadataTitle(found.metadata), file: found.file, updatedAt: found.updatedAt };
}

export async function inspectThread(threadId) {
  const info = await findThreadInfo(threadId);
  if (!info.file) return { ...info, status: "unknown", reason: "没有找到对应的最近会话日志" };
  const result = classify(await readTail(info.file));
  return { ...info, status: result.status, reason: result.reason };
}
