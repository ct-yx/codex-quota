import readline from "node:readline/promises";
import { emitKeypressEvents } from "node:readline";
import process from "node:process";
import { inspectThread, scanCandidates } from "./sessions.mjs";
import { readQuota } from "./quota.mjs";
import { queueResume, resumeWithImages, RESUME_MESSAGE } from "./queue.mjs";
import { readCodexDraft } from "./draft.mjs";
import { parseThreadReference } from "./threads.mjs";
import { loadState, saveState } from "./state.mjs";
import { dashboard, clearDashboard } from "./ui.mjs";

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function chooseExclusions(candidates, nonInteractive) {
  if (!candidates.length || nonInteractive || !process.stdin.isTTY) return [];
  console.log("检测到以下可能被 5 小时额度打断的会话：");
  candidates.forEach((item, index) => console.log("[" + (index + 1) + "] " + item.title + "  (" + item.sessionId + ")"));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question("输入要排除的编号（逗号分隔）；直接回车表示不排除：");
  rl.close();
  const excluded = [];
  for (const token of answer.split(",")) {
    const index = Number(token.trim()) - 1;
    if (Number.isInteger(index) && candidates[index]) excluded.push(candidates[index].sessionId);
  }
  return excluded;
}

function candidateKey(item, reset) { return item.sessionId + ":" + String(reset || ""); }

function draftStatus(draft) {
  if (draft.attachmentsUnknown) return "无法确认附件结构，未自动发送";
  if (!draft.ok) return draft.mismatch ? "当前未打开该会话" : (draft.detail || "无法读取");
  if (draft.hasAttachments) {
    const names = (draft.attachments || []).map((item) => item.name).join("、");
    if (draft.unresolvedAttachments) return "含附件：" + (names || "未命名附件") + "，引用未解析，未自动发送";
    if (draft.unsupportedAttachments?.length) return "含附件：" + (names || "未命名附件") + "，官方恢复不支持此类附件，未自动发送";
    return "含图片附件：" + (names || "未命名附件") + "，等待图片恢复";
  }
  return draft.text ? "已读取" : "输入框为空";
}

async function updateDraftStatus(thread) {
  if (thread.lastStatus !== "completed") return;
  const draft = await readCodexDraft(thread.title);
  thread.lastDraftStatus = draftStatus(draft);
}

async function processManualThreads(state, resetAt) {
  const details = [];
  for (const thread of state.manualThreads || []) {
    if (thread.enabled === false) continue;
    const inspected = await inspectThread(thread.threadId);
    thread.title = inspected.title || thread.title || "<待识别标题>";
    thread.lastStatus = inspected.status;
    thread.lastReason = inspected.reason;
    thread.lastCheckedAt = Date.now();
    const key = "manual:" + thread.threadId + ":" + String(resetAt || "") + ":" + inspected.status;
    if (state.resumedKeys.includes(key)) continue;
    let message = null;
    let imagePaths = [];
    if (inspected.status === "usageLimited" || inspected.status === "failed") {
      message = RESUME_MESSAGE;
    } else if (inspected.status === "completed") {
      const draft = await readCodexDraft(thread.title);
      thread.lastDraftStatus = draftStatus(draft);
      if (draft.ok && draft.hasAttachments) {
        if (draft.unresolvedAttachments || draft.unsupportedAttachments?.length || !draft.imageAttachments?.length) {
          details.push(thread.title + "：含附件，未自动发送");
          continue;
        }
        imagePaths = draft.imageAttachments.map((item) => item.path);
      }
      if (draft.ok && draft.text) message = draft.text;
      if (draft.ok && draft.hasAttachments && !message) message = "继续处理刚才的内容。";
    }
    if (!message) continue;
    const result = imagePaths.length ? await resumeWithImages(thread.threadId, message, imagePaths) : await queueResume(thread.threadId, message);
    thread.lastAction = imagePaths.length ? "Codex 图片草稿" : (message === RESUME_MESSAGE ? "额度提示" : "Codex 草稿");
    thread.queueDetail = result.detail;
    thread.lastActionAt = Date.now();
    state.resumedKeys.push(key);
    details.push(thread.title + "：" + (result.ok ? "已发送" : result.detail));
  }
  return details;
}

async function addManualThread(state, input) {
  const reference = parseThreadReference(input);
  const inspected = await inspectThread(reference.threadId);
  const entry = {
    threadId: reference.threadId,
    url: reference.url,
    title: inspected.title || "<待识别标题>",
    enabled: true,
    lastStatus: inspected.status || "unknown",
    lastReason: inspected.reason || null,
    lastCheckedAt: inspected.updatedAt || Date.now(),
    lastDraftStatus: null,
    lastAction: null,
    lastActionAt: null,
    queueDetail: null,
  };
  await updateDraftStatus(entry);
  state.manualThreads = (state.manualThreads || []).filter((item) => item.threadId !== entry.threadId);
  state.manualThreads.push(entry);
  await saveState(state);
  return entry;
}

async function removeManualThread(state, input) {
  const value = String(input || "").trim();
  const items = state.manualThreads || [];
  const index = Number(value) - 1;
  let targetIndex = Number.isInteger(index) && index >= 0 && index < items.length ? index : -1;
  if (targetIndex < 0) {
    const reference = parseThreadReference(value);
    targetIndex = items.findIndex((item) => item.threadId === reference.threadId);
  }
  if (targetIndex < 0) throw new Error("找不到要移除的手动监测会话");
  const [removed] = items.splice(targetIndex, 1);
  state.manualThreads = items;
  await saveState(state);
  return removed;
}

function attachDashboardKeyboard({ state, render, submit, stop }) {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") return () => {};
  emitKeypressEvents(process.stdin);
  const input = { active: false, kind: "add", value: "" };
  let busy = false;
  const onKeypress = async (text, key = {}) => {
    if (busy) return;
    if (!input.active) {
      if (key.ctrl && key.name === "c") { stop(); return; }
      if (key.name === "a" || text === "a") {
        input.active = true;
        input.kind = "add";
        input.value = "";
        render(input);
      } else if (key.name === "d" || text === "d") {
        input.active = true;
        input.kind = "remove";
        input.value = "";
        render(input);
      }
      return;
    }
    if (key.name === "escape") {
      input.active = false;
      input.value = "";
      render(input);
      return;
    }
    if (key.ctrl && key.name === "c") { input.active = false; stop(); return; }
    if (key.name === "backspace") {
      input.value = Array.from(input.value).slice(0, -1).join("");
    } else if (key.name === "return" || key.name === "enter") {
      const value = input.value.trim();
      if (!value) return;
      busy = true;
      try {
        const kind = input.kind;
        const entry = await submit(kind, value);
        input.active = false;
        input.value = "";
        render(input, (kind === "remove" ? "已移除：" : "已加入：") + entry.title);
      } catch (error) {
        render(input, "添加失败：" + error.message);
      } finally {
        busy = false;
      }
      return;
    } else if (text && !key.ctrl && !key.meta) {
      input.value += text;
    }
    render(input);
  };
  process.stdin.on("keypress", onKeypress);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return () => {
    process.stdin.off("keypress", onKeypress);
    process.stdin.setRawMode(false);
  };
}

export async function runMonitor(options = {}) {
  let state = await loadState();
  state.running = true;
  state.paused = false;
  state.stopRequested = false;
  state.stopReason = null;
  state.startedAt = options.resume ? (state.startedAt || Date.now()) : Date.now();
  state.deadline = options.resume ? (options.deadline ?? state.deadline) : (options.deadline ?? null);
  state.config.interval = options.interval || state.config.interval || 60;
  await saveState(state);

  let quota = await readQuota();
  if (!quota.fiveHour || !quota.weekly) {
    state.running = false;
    state.paused = true;
    state.stopReason = "额度状态未知：无法安全自动续跑";
    state.lastError = quota.error;
    state.lastQuota = quota;
    await saveState(state);
    console.error("额度状态未知，已停止自动续跑。" + (quota.error ? " " + quota.error : ""));
    return 2;
  }

  if (!options.resume || state.baselineWeekReset == null) state.baselineWeekReset = quota.weekly.resetsAt;
  const sinceMs = options.sinceMs || 86400000;
  let excluded = options.resume ? [...state.excludedSessions] : [];
  excluded.push(...(options.excluded || []));
  excluded = [...new Set(excluded)];
  state.excludedSessions = excluded;
  let candidates = [];
  if (quota.fiveHour.usedPercent >= 100) {
    candidates = (await scanCandidates(sinceMs)).filter((item) => !excluded.includes(item.sessionId));
    if (!options.resume) {
      excluded.push(...await chooseExclusions(candidates, options.nonInteractive));
      state.excludedSessions = [...new Set(excluded)];
      candidates = candidates.filter((item) => !state.excludedSessions.includes(item.sessionId));
    }
    state.trackedSessions = candidates;
  } else if (!options.resume) {
    // 新一轮启动时，如果 5 小时额度仍有剩余，清掉旧周期的候选。
    state.trackedSessions = [];
  }
  for (const thread of state.manualThreads || []) await updateDraftStatus(thread);
  await saveState(state);

  let previous = quota;
  let message = quota.error || "";
  const useDashboard = options.dashboard !== false && Boolean(process.stdout.isTTY);
  const input = { active: false, value: "" };
  const renderDashboard = (overrideMessage = message) => {
    if (useDashboard) dashboard(state, quota, overrideMessage, input);
  };
  let keyboardCleanup = () => {};
  if (useDashboard) {
    message = "监控已启动，等待 5 小时额度刷新";
    renderDashboard();
    keyboardCleanup = attachDashboardKeyboard({
      state,
      render: (currentInput, overrideMessage) => {
        input.active = currentInput.active;
        input.value = currentInput.value;
        renderDashboard(overrideMessage || message);
      },
      submit: (kind, value) => kind === "remove" ? removeManualThread(state, value) : addManualThread(state, value),
      stop: () => { state.stopRequested = true; },
    });
  }
  const onSignal = () => { state.stopRequested = true; };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    while (true) {
      const external = await loadState();
      state.stopRequested = external.stopRequested;
      if (state.stopRequested) { state.stopReason = "用户手动停止"; break; }
      if (state.deadline && Date.now() >= state.deadline) { state.stopReason = "截止时间已到"; break; }

      quota = await readQuota();
      if (!quota.fiveHour || !quota.weekly) {
        state.paused = true;
        state.stopReason = "额度状态未知：已停止自动续跑";
        state.lastError = quota.error;
        break;
      }
      if (quota.weekly.usedPercent >= 100) { state.stopReason = "周额度已用完"; break; }
      if (state.baselineWeekReset && quota.weekly.resetsAt && quota.weekly.resetsAt !== state.baselineWeekReset) {
        state.stopReason = "周额度已被官方刷新";
        break;
      }

      const wasExhausted = previous.fiveHour && previous.fiveHour.usedPercent >= 100;
      const isExhausted = quota.fiveHour.usedPercent >= 100;
      if (isExhausted && !wasExhausted) {
        candidates = (await scanCandidates(sinceMs)).filter((item) => !state.excludedSessions.includes(item.sessionId));
        state.trackedSessions = candidates;
        message = "检测到 " + candidates.length + " 个候选会话，等待额度刷新";
      }
      const refreshed = wasExhausted && !isExhausted;
      if (refreshed) {
        for (const item of state.trackedSessions) {
          const key = candidateKey(item, previous.fiveHour.resetsAt);
          if (item.resumed || state.resumedKeys.includes(key)) continue;
          const result = await queueResume(item.sessionId);
          item.resumed = result.ok;
          item.queueDetail = result.detail;
          state.resumedKeys.push(key);
        }
        const manualDetails = await processManualThreads(state, previous.fiveHour.resetsAt);
        message = "5 小时额度已刷新，已处理候选会话" + (manualDetails.length ? "；" + manualDetails.join("；") : "");
      }
      state.lastQuota = quota;
      state.running = true;
      await saveState(state);
      renderDashboard();
      previous = quota;
      await sleep(Math.max(5, Number(state.config.interval)) * 1000);
    }
  } finally {
    state.running = false;
    state.stopRequested = false;
    await saveState(state);
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    keyboardCleanup();
    if (useDashboard) clearDashboard();
  }
  return 0;
}
