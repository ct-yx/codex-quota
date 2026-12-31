#!/usr/bin/env node
import process from "node:process";
import readline from "node:readline/promises";
import { readQuota } from "../src/quota.mjs";
import { runMonitor } from "../src/monitor.mjs";
import { loadState, saveState } from "../src/state.mjs";
import { formatTime, parseDeadline, parseDuration } from "../src/time.mjs";
import { inspectThread } from "../src/sessions.mjs";
import { parseThreadReference } from "../src/threads.mjs";
import { readCodexDraft, requestCodexAccessibility } from "../src/draft.mjs";

function help() {
  console.log(["codex-quota  Codex 额度哨兵", "", "用法：", "  codex-quota start [--until YYYY-MM-DD HH:MM] [--for 6h]", "  codex-quota status [--json]", "  codex-quota add [codex://threads/<UUID>]", "  codex-quota list", "  codex-quota remove <codex://threads/<UUID>>", "  codex-quota doctor [--request-access]", "  codex-quota stop", "  codex-quota resume", "  codex-quota config [--interval 60] [--since 24h]", "", "截止时间按 America/Los_Angeles 解释；不指定时间就持续监控。", "add 只登记线程链接；消息来自 Codex 当前打开会话的未发送输入框。"].join("\n"));
}

function parseArgs(argv) {
  const commands = new Set(["start", "status", "add", "list", "remove", "doctor", "stop", "resume", "config", "help"]);
  const result = { command: argv.find((item) => commands.has(item)) || "status", json: argv.includes("--json"), values: {}, positional: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (commands.has(arg) || arg === "--json") continue;
    if (arg === "--non-interactive") { result.values.nonInteractive = true; continue; }
    if (arg === "--until") { result.values.until = argv[++i]; continue; }
    if (arg === "--for") { result.values.duration = argv[++i]; continue; }
    if (arg === "--since") { result.values.since = argv[++i]; continue; }
    if (arg === "--exclude") { result.values.exclude = argv[++i]; continue; }
    if (arg === "--interval") { result.values.interval = Number(argv[++i]); continue; }
    if (arg === "--request-access") { result.values.requestAccess = true; continue; }
    if (arg === "--help" || arg === "-h") { result.command = "help"; }
    else if (!arg.startsWith("-")) result.positional.push(arg);
  }
  return result;
}

async function prompt(text) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(text);
  rl.close();
  return answer;
}

async function addManualThread(input) {
  const reference = parseThreadReference(input || await prompt("Codex 线程链接："));
  const state = await loadState();
  const info = await inspectThread(reference.threadId);
  const entry = {
    threadId: reference.threadId,
    url: reference.url,
    title: info.title || "<待识别标题>",
    enabled: true,
    lastStatus: info.status || "unknown",
    lastReason: info.reason || null,
    lastCheckedAt: info.updatedAt || null,
    lastDraftStatus: null,
    lastAction: null,
    lastActionAt: null,
    queueDetail: null,
  };
  state.manualThreads = (state.manualThreads || []).filter((item) => item.threadId !== entry.threadId);
  state.manualThreads.push(entry);
  await saveState(state);
  console.log("已加入监测列表：" + entry.url + "  " + entry.title);
}

async function listManualThreads(asJson) {
  const state = await loadState();
  const items = state.manualThreads || [];
  if (asJson) console.log(JSON.stringify(items, null, 2));
  else if (!items.length) console.log("手动监测列表为空。");
  else items.forEach((item, index) => console.log("[" + (index + 1) + "] " + item.title + "  " + item.url + "  状态：" + (item.lastStatus || "未知") + "  草稿：" + (item.lastDraftStatus || "未读取")));
}

async function removeManualThread(input) {
  const reference = parseThreadReference(input || await prompt("要移除的 Codex 线程链接："));
  const state = await loadState();
  const before = (state.manualThreads || []).length;
  state.manualThreads = (state.manualThreads || []).filter((item) => item.threadId !== reference.threadId);
  await saveState(state);
  console.log(state.manualThreads.length < before ? "已移除：" + reference.url : "列表中没有：" + reference.url);
}

async function doctor(requestAccess) {
  const result = requestAccess ? await requestCodexAccessibility() : await readCodexDraft();
  const safeResult = { ...result };
  if (typeof safeResult.text === "string") {
    safeResult.hasDraft = safeResult.text.trim().length > 0;
    safeResult.characterCount = safeResult.text.length;
    delete safeResult.text;
  }
  if (Array.isArray(safeResult.attachments)) {
    safeResult.attachmentNames = safeResult.attachments.map((item) => item.name).filter(Boolean);
    safeResult.attachmentPathsResolved = safeResult.attachments.filter((item) => item.path).length;
    delete safeResult.attachments;
  }
  if (Array.isArray(safeResult.imageAttachments)) {
    safeResult.imageAttachmentCount = safeResult.imageAttachments.length;
    delete safeResult.imageAttachments;
  }
  if (Array.isArray(safeResult.unsupportedAttachments)) {
    safeResult.unsupportedAttachmentCount = safeResult.unsupportedAttachments.length;
    delete safeResult.unsupportedAttachments;
  }
  console.log(JSON.stringify(safeResult, null, 2));
  if (!result.ok && process.platform === "darwin") {
    console.log("请到：系统设置 → 系统与 App 保护覆盖，点 + 添加 " + (result.appPath || "~/.codex-quota/Read Codex Draft.app") + "，选“选取App…”并勾选 ChatGPT，然后重新执行 codex-quota doctor。");
  }
}

async function status(asJson) {
  const state = await loadState();
  const quota = await readQuota();
  const payload = { state, quota };
  if (asJson) console.log(JSON.stringify(payload, null, 2));
  else {
    console.log("╭─ CODEX QUOTA ─────────────────────────────╮");
    console.log("│ 状态       " + (state.running ? "运行中" : (state.paused ? "已暂停" : "已停止")));
    console.log("│ 5 小时剩余 " + (quota.fiveHour?.usedPercent == null ? "未知" : Math.max(0, 100 - quota.fiveHour.usedPercent) + "%"));
    console.log("│ 周额度剩余 " + (quota.weekly?.usedPercent == null ? "未知" : Math.max(0, 100 - quota.weekly.usedPercent) + "%"));
    console.log("│ 重置卡     " + (quota.resetCards == null ? "未知" : quota.resetCards + " 张"));
    console.log("│ 来源       " + quota.source);
    console.log("│ 截止       " + formatTime(state.deadline));
    console.log("│ 停止原因   " + (state.stopReason || "—"));
    console.log("╰───────────────────────────────────────────╯");
  }
}

const args = parseArgs(process.argv.slice(2));
try {
  if (args.command === "help") help();
  else if (args.command === "status") await status(args.json);
  else if (args.command === "add") await addManualThread(args.positional[0]);
  else if (args.command === "list") await listManualThreads(args.json);
  else if (args.command === "remove") await removeManualThread(args.positional[0]);
  else if (args.command === "doctor") await doctor(Boolean(args.values.requestAccess));
  else if (args.command === "stop") {
    const state = await loadState();
    state.stopRequested = true;
    state.stopReason = "收到停止请求";
    await saveState(state);
    console.log("已请求停止当前监控。");
  } else if (args.command === "config") {
    const state = await loadState();
    if (args.values.interval != null) state.config.interval = Math.max(5, args.values.interval);
    if (args.values.since) { parseDuration(args.values.since); state.config.since = args.values.since; }
    await saveState(state);
    console.log(JSON.stringify(state.config, null, 2));
  } else if (args.command === "start" || args.command === "resume") {
    const state = await loadState();
    let deadline = args.command === "resume" ? state.deadline : null;
    if (args.values.until) deadline = parseDeadline(args.values.until);
    if (args.values.duration) deadline = Date.now() + parseDuration(args.values.duration) * 1000;
    const since = args.values.since || state.config.since || "24h";
    const interval = args.values.interval || state.config.interval || 60;
    const excluded = (args.values.exclude || "").split(",").map((item) => item.trim()).filter(Boolean);
    const code = await runMonitor({
      deadline,
      sinceMs: parseDuration(since) * 1000,
      interval,
      excluded,
      nonInteractive: Boolean(args.values.nonInteractive),
      resume: args.command === "resume",
    });
    process.exitCode = code;
  } else help();
} catch (error) {
  console.error("错误：" + error.message);
  process.exitCode = 2;
}
