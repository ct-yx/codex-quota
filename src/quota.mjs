import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import readline from "node:readline";
import path from "node:path";
import { CODEX_HOME, SESSION_ROOT } from "./paths.mjs";

const knownCodex = [
  "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
  "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
  "/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex",
];

export async function findCodex() {
  for (const candidate of ["codex", ...knownCodex]) {
    if (candidate === "codex") {
      try {
        const result = await new Promise((resolve) => {
          const child = spawn("sh", ["-lc", "command -v codex"], { stdio: ["ignore", "pipe", "ignore"] });
          let text = "";
          child.stdout.on("data", (chunk) => { text += chunk; });
          child.on("close", (code) => resolve(code === 0 ? text.trim() : ""));
          child.on("error", () => resolve(""));
        });
        if (result) return result;
      } catch {}
    } else {
      try { await fs.access(candidate); return candidate; } catch {}
    }
  }
  return null;
}

function first(object, keys) {
  for (const key of keys) if (object && Object.hasOwn(object, key)) return object[key];
  return null;
}

function parseWindow(value) {
  if (!value || typeof value !== "object") return null;
  const minutes = first(value, ["windowDurationMins", "window_minutes", "windowMinutes"]);
  const used = first(value, ["usedPercent", "used_percent"]);
  const reset = first(value, ["resetsAt", "resets_at"]);
  if (minutes == null && used == null && reset == null) return null;
  return {
    minutes: minutes == null ? null : Number(minutes),
    usedPercent: used == null ? null : Number(used),
    remainingPercent: used == null ? null : Math.max(0, 100 - Number(used)),
    resetsAt: reset == null ? null : Number(reset) * (Number(reset) < 10000000000 ? 1000 : 1),
  };
}

function collectWindows(value, output = []) {
  if (Array.isArray(value)) {
    for (const child of value) collectWindows(child, output);
  } else if (value && typeof value === "object") {
    const parsed = parseWindow(value);
    if (parsed) output.push(parsed);
    for (const child of Object.values(value)) collectWindows(child, output);
  }
  return output;
}

function parseResponse(response, source) {
  const windows = collectWindows(response);
  const fiveHour = windows.find((item) => item.minutes === 300) || null;
  const weekly = windows.find((item) => item.minutes === 10080) || null;
  let resetCards = null;
  const visit = (value) => {
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
    } else if (value && typeof value === "object") {
      if (Number.isFinite(value.availableCount)) resetCards = Number(value.availableCount);
      if (Array.isArray(value.rateLimitResetCredits)) resetCards = value.rateLimitResetCredits.length;
      for (const child of Object.values(value)) visit(child);
    }
  };
  visit(response);
  return { fiveHour, weekly, resetCards, source, fetchedAt: Date.now(), error: null };
}

function request(child, id, method, params, timeoutMs = 8000, notification = false) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("app-server 请求超时：" + method)), timeoutMs);
    const onLine = (line) => {
      let payload;
      try { payload = JSON.parse(line); } catch { return; }
      if (!notification && payload.id === id) {
        clearTimeout(timer);
        child.stdout?.off("data", onData);
        if (payload.error) reject(new Error(JSON.stringify(payload.error)));
        else resolve(payload.result ?? payload);
      }
    };
    let pending = "";
    const onData = (chunk) => {
      pending += chunk.toString();
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || "";
      for (const line of lines) if (line.trim()) onLine(line.trim());
    };
    child.stdout?.on("data", onData);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id }), method, params }) + "\n");
    child.stdin.flush?.();
    if (notification) { clearTimeout(timer); resolve(null); }
  });
}

export async function readFromAppServer(executable) {
  const child = spawn(executable, ["app-server", "--listen", "stdio://"], { stdio: ["pipe", "pipe", "pipe"] });
  try {
    await request(child, 1, "initialize", { clientInfo: { name: "codex-quota", version: "0.1.0" } });
    await request(child, 0, "initialized", {}, 1000, true);
    const result = await request(child, 2, "account/rateLimits/read", {});
    return parseResponse(result, "app-server");
  } finally {
    child.kill();
  }
}

async function recentFiles() {
  const output = [];
  const now = new Date();
  for (let offset = 0; offset < 3; offset += 1) {
    const date = new Date(now.getTime() - offset * 86400000);
    const directory = path.join(SESSION_ROOT, String(date.getUTCFullYear()), String(date.getUTCMonth() + 1).padStart(2, "0"), String(date.getUTCDate()).padStart(2, "0"));
    let entries = [];
    try { entries = await fs.readdir(directory); } catch { continue; }
    for (const name of entries) if (name.startsWith("rollout-") && name.endsWith(".jsonl")) output.push(path.join(directory, name));
  }
  const stats = await Promise.all(output.map(async (file) => ({ file, stat: await fs.stat(file).catch(() => null) })));
  return stats.filter((item) => item.stat).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs).slice(0, 80).map((item) => item.file);
}

async function readTail(file, maxBytes = 65536) {
  let handle;
  try {
    handle = await fs.open(file, "r");
    const stat = await handle.stat();
    const size = Math.min(stat.size, maxBytes);
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, stat.size - size);
    return buffer.toString("utf8");
  } catch { return ""; }
  finally { await handle?.close().catch(() => {}); }
}

export async function readLocalSnapshot() {
  let latest = null;
  for (const file of await recentFiles()) {
    for (const line of (await readTail(file)).split(/\r?\n/)) {
      let item;
      try { item = JSON.parse(line); } catch { continue; }
      const payload = item.payload || {};
      if (payload.type !== "token_count" || !payload.rate_limits) continue;
      const stamp = Date.parse(item.timestamp || "") || 0;
      if (!latest || stamp >= latest.stamp) latest = { stamp, value: payload.rate_limits };
    }
  }
  if (!latest) return { fiveHour: null, weekly: null, resetCards: null, source: "unknown", fetchedAt: Date.now(), error: "没有找到本地 rate_limits 快照" };
  return parseResponse(latest.value, "local-snapshot");
}

export async function readQuota() {
  const executable = await findCodex();
  if (executable) {
    try {
      const snapshot = await readFromAppServer(executable);
      if (snapshot.fiveHour && snapshot.weekly) return snapshot;
    } catch (error) {
      const fallback = await readLocalSnapshot();
      fallback.error = "app-server 不可用，已回退本地快照：" + error.message;
      return fallback;
    }
  }
  return readLocalSnapshot();
}
