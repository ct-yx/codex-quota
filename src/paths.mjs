import os from "node:os";
import path from "node:path";

export const CODEX_HOME = path.join(os.homedir(), ".codex");
export const APP_STATE_DIR = path.join(os.homedir(), ".codex-quota");
export const STATE_FILE = path.join(APP_STATE_DIR, "state.json");
export const SESSION_INDEX = path.join(CODEX_HOME, "session_index.jsonl");
export const SESSION_ROOT = path.join(CODEX_HOME, "sessions");
