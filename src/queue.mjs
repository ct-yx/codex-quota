import { spawn } from "node:child_process";
import { findCodex } from "./quota.mjs";

export const RESUME_MESSAGE = "继续。刚才 5 小时额度用完了，现在额度已刷新，请继续之前的对话。";

export async function queueResume(sessionId, message = RESUME_MESSAGE) {
  const executable = await findCodex();
  if (!executable) return { ok: false, detail: "找不到 codex 可执行文件" };
  return await new Promise((resolve) => {
    const child = spawn(executable, ["queue", "--thread", sessionId, "--message", message, "--resume"], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill(); resolve({ ok: false, detail: "codex queue 超时" }); }, 30000);
    child.on("error", (error) => { clearTimeout(timer); resolve({ ok: false, detail: error.message }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, detail: (stdout || stderr).trim() || (code === 0 ? "已排队" : "codex queue 失败") });
    });
  });
}

export async function resumeWithImages(sessionId, message = RESUME_MESSAGE, imagePaths = []) {
  const executable = await findCodex();
  if (!executable) return { ok: false, detail: "找不到 codex 可执行文件" };
  const args = ["exec", "resume"];
  for (const imagePath of imagePaths) args.push("--image", imagePath);
  args.push(sessionId, message || RESUME_MESSAGE);
  return await new Promise((resolve) => {
    const child = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill(); resolve({ ok: false, detail: "codex exec resume 超时" }); }, 5 * 60 * 1000);
    child.on("error", (error) => { clearTimeout(timer); resolve({ ok: false, detail: error.message }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, detail: (stdout || stderr).trim() || (code === 0 ? "已恢复" : "codex exec resume 失败") });
    });
  });
}
