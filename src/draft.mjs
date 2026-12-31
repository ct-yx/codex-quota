import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(ROOT, "native", "macos", "read_codex_draft.swift");
const CACHE_DIR = path.join(os.homedir(), ".codex-quota", "bin");
const HELPER = path.join(CACHE_DIR, "read-codex-draft");

async function ensureHelper() {
  if (process.platform !== "darwin") return null;
  try { await fs.access(HELPER); return HELPER; } catch {}
  await fs.mkdir(CACHE_DIR, { recursive: true });
  await new Promise((resolve, reject) => {
    const child = spawn("swiftc", ["-O", SOURCE, "-o", HELPER, "-framework", "ApplicationServices", "-framework", "AppKit"], { stdio: ["ignore", "pipe", "pipe"] });
    let error = "";
    child.stderr.on("data", (chunk) => { error += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(error.trim() || "swiftc 编译草稿读取适配器失败")));
  });
  return HELPER;
}

function runHelper(helper, requestAccess = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(helper, requestAccess ? ["--request-access"] : [], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(stderr.trim() || "草稿读取适配器退出失败"));
      else {
        try { resolve(JSON.parse(stdout)); }
        catch { reject(new Error("草稿读取适配器返回了无效结果")); }
      }
    });
  });
}

export async function readCodexDraft(expectedTitle, options = {}) {
  if (process.platform !== "darwin") return { ok: false, supported: false, detail: "当前平台暂未提供 Codex 输入框读取适配器" };
  try {
    const helper = await ensureHelper();
    const result = await runHelper(helper, Boolean(options.requestAccess));
    if (!result.ok) return { ok: false, supported: true, detail: result.error || "无法读取 Codex 输入框" };
    const actualTitle = String(result.title || "").trim();
    const expected = String(expectedTitle || "").trim();
    if (expected && actualTitle !== expected) {
      return { ok: false, supported: true, mismatch: true, title: actualTitle, detail: "当前打开的 Codex 会话不是登记的会话" };
    }
    const text = typeof result.text === "string" ? result.text.trim() : "";
    return { ok: true, supported: true, title: actualTitle, text, focused: Boolean(result.focused) };
  } catch (error) {
    return { ok: false, supported: true, detail: error.message };
  }
}

export async function requestCodexAccessibility() {
  if (process.platform !== "darwin") return { ok: false, supported: false, detail: "当前平台暂未提供 Codex 输入框读取适配器" };
  try {
    const helper = await ensureHelper();
    const result = await runHelper(helper, true);
    return { ok: Boolean(result.ok), supported: true, detail: result.error || (result.ok ? "权限已开启" : "请在系统设置中允许辅助功能权限") };
  } catch (error) {
    return { ok: false, supported: true, detail: error.message };
  }
}
