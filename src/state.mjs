import fs from "node:fs/promises";
import { APP_STATE_DIR, STATE_FILE } from "./paths.mjs";

export const defaultState = () => ({
  running: false,
  paused: false,
  stopRequested: false,
  stopReason: null,
  startedAt: null,
  deadline: null,
  baselineWeekReset: null,
  lastQuota: null,
  trackedSessions: [],
  manualThreads: [],
  excludedSessions: [],
  resumedKeys: [],
  lastError: null,
  config: { interval: 60, since: "24h", timezone: "America/Los_Angeles" },
});

export async function loadState() {
  try {
    const value = JSON.parse(await fs.readFile(STATE_FILE, "utf8"));
    const initial = defaultState();
    return { ...initial, ...value, config: { ...initial.config, ...(value.config || {}) } };
  } catch {
    return defaultState();
  }
}

export async function saveState(state) {
  await fs.mkdir(APP_STATE_DIR, { recursive: true });
  const temp = STATE_FILE + "." + process.pid + ".tmp";
  await fs.writeFile(temp, JSON.stringify(state, null, 2) + "\n", "utf8");
  await fs.rename(temp, STATE_FILE);
}
