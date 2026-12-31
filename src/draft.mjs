import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(ROOT, "native", "macos", "read_codex_draft.swift");
const INFO = path.join(ROOT, "native", "macos", "Info.plist");
const APP_DIR = path.join(os.homedir(), ".codex-quota", "Read Codex Draft.app");
const APP_CONTENTS = path.join(APP_DIR, "Contents");
const HELPER = path.join(APP_CONTENTS, "MacOS", "read-codex-draft");

async function ensureHelper() {
  if (process.platform !== "darwin") return null;
  try {
    const [sourceStat, infoStat, helperStat, signatureStat] = await Promise.all([fs.stat(SOURCE), fs.stat(INFO), fs.stat(HELPER), fs.stat(path.join(APP_CONTENTS, "_CodeSignature", "CodeResources"))]);
    if (signatureStat.isFile() && helperStat.mtimeMs >= sourceStat.mtimeMs && helperStat.mtimeMs >= infoStat.mtimeMs) return HELPER;
  } catch {}
  await fs.mkdir(path.dirname(HELPER), { recursive: true });
  await fs.copyFile(INFO, path.join(APP_CONTENTS, "Info.plist"));
  await new Promise((resolve, reject) => {
    const child = spawn("swiftc", ["-O", SOURCE, "-o", HELPER, "-framework", "ApplicationServices", "-framework", "AppKit"], { stdio: ["ignore", "pipe", "pipe"] });
    let error = "";
    child.stderr.on("data", (chunk) => { error += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(error.trim() || "swiftc 编译草稿读取适配器失败")));
  });
  await new Promise((resolve, reject) => {
    const child = spawn("codesign", ["--force", "--sign", "-", APP_DIR], { stdio: ["ignore", "pipe", "pipe"] });
    let error = "";
    child.stderr.on("data", (chunk) => { error += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(error.trim() || "codesign 签名 Read Codex Draft.app 失败")));
  });
  return HELPER;
}

async function runHelper(extraArgs = []) {
  const stamp = process.pid + "-" + Date.now();
  const outPath = path.join(os.tmpdir(), "codex-quota-draft-" + stamp + ".json");
  const errPath = path.join(os.tmpdir(), "codex-quota-draft-" + stamp + ".err");
  const args = ["-n", "-g", "-a", APP_DIR, "-o", outPath, "--stderr", errPath];
  if (extraArgs.length) args.push("--args", ...extraArgs);
  await new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/open", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(stderr.trim() || "无法启动 Read Codex Draft.app")));
  });
  let stdout = "";
  let stderr = "";
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      stdout = await fs.readFile(outPath, "utf8");
      if (stdout.trim()) break;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  try { stderr = await fs.readFile(errPath, "utf8"); } catch {}
  await Promise.all([fs.rm(outPath, { force: true }), fs.rm(errPath, { force: true })]);
  if (!stdout.trim()) throw new Error(stderr.trim() || "草稿读取适配器没有返回结果");
  try { return JSON.parse(stdout); }
  catch { throw new Error("草稿读取适配器返回了无效结果"); }
}

export async function readCodexDraft(expectedTitle, options = {}) {
  if (process.platform !== "darwin") return { ok: false, supported: false, detail: "当前平台暂未提供 Codex 输入框读取适配器" };
  try {
    const helper = await ensureHelper();
    const result = await runHelper(options.requestAccess ? ["--request-access"] : []);
    if (!result.ok) return { ok: false, supported: true, detail: result.error || "无法读取 Codex 输入框", appPath: APP_DIR, axTrusted: Boolean(result.axTrusted), axError: result.axError || null };
    const actualTitle = String(result.title || "").trim();
    const expected = String(expectedTitle || "").trim();
    if (expected && actualTitle !== expected) {
      return { ok: false, supported: true, mismatch: true, title: actualTitle, detail: "当前打开的 Codex 会话不是登记的会话" };
    }
    const text = typeof result.text === "string" ? result.text.trim() : "";
    if (result.attachmentsKnown !== true) return { ok: false, supported: true, attachmentsUnknown: true, title: actualTitle, detail: "无法确认 Codex 输入框中的附件结构" };
    const attachments = Array.isArray(result.attachments) ? result.attachments.filter((item) => item && item.name).map((item) => ({ name: String(item.name) })) : [];
    return { ok: true, supported: true, title: actualTitle, text, focused: Boolean(result.focused), attachments, hasAttachments: attachments.length > 0 };
  } catch (error) {
    return { ok: false, supported: true, detail: error.message };
  }
}

export async function sendCodexDraft(expectedTitle) {
  if (process.platform !== "darwin") return { ok: false, supported: false, detail: "当前平台暂未提供 Codex 输入框适配器" };
  try {
    await ensureHelper();
    const title = String(expectedTitle || "").trim();
    if (!title) return { ok: false, supported: true, detail: "缺少要发送的会话标题" };
    const result = await runHelper(["--send", "--expect-title", title]);
    if (!result.ok) return { ok: false, supported: true, detail: result.error || "点击发送失败", axTrusted: Boolean(result.axTrusted), axError: result.axError || null };
    return { ok: true, supported: true, detail: "已点击 Codex 发送按钮", title: result.title || title };
  } catch (error) {
    return { ok: false, supported: true, detail: error.message };
  }
}

export async function requestCodexAccessibility() {
  if (process.platform !== "darwin") return { ok: false, supported: false, detail: "当前平台暂未提供 Codex 输入框读取适配器" };
  try {
    const helper = await ensureHelper();
    const result = await runHelper(["--request-access"]);
    return { ok: Boolean(result.ok), supported: true, detail: result.error || (result.ok ? "权限已开启" : "请在系统设置 → 系统与 App 保护覆盖 中添加 Read Codex Draft.app，并允许它控制 ChatGPT"), appPath: APP_DIR, axTrusted: Boolean(result.axTrusted), axError: result.axError || null };
  } catch (error) {
    return { ok: false, supported: true, detail: error.message };
  }
}
