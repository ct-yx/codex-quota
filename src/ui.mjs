import { formatTime } from "./time.mjs";

const INNER_WIDTH = Math.max(64, Math.min(110, (process.stdout.columns || 120) - 4));

function charWidth(character) {
  const code = character.codePointAt(0);
  return code >= 0x1100 && (
    code <= 0x115f || code === 0x2329 || code === 0x232a ||
    (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1f300 && code <= 0x1faff)
  ) ? 2 : 1;
}

function displayWidth(value) {
  let width = 0;
  for (const character of String(value)) width += charWidth(character);
  return width;
}

function fit(value, width) {
  let output = "";
  let used = 0;
  for (const character of String(value)) {
    const current = charWidth(character);
    if (used + current > width) break;
    output += character;
    used += current;
  }
  return output;
}

function pad(value, width) {
  const text = fit(value, width);
  return text + " ".repeat(Math.max(0, width - displayWidth(text)));
}

function bar(value, width = 20) {
  if (value == null || Number.isNaN(value)) return "?".repeat(width);
  const filled = Math.max(0, Math.min(width, Math.round(width * value / 100)));
  return "█".repeat(filled) + "·".repeat(width - filled);
}

function remaining(value) { return value == null ? null : Math.max(0, 100 - Number(value)); }
function percent(value) { return value == null ? "未知" : Number(value).toFixed(1) + "%"; }
function manualStatus(value) {
  return ({ completed: "正常结束", usageLimited: "额度中断", failed: "额度失败", cancelled: "已取消", unknown: "待识别" })[value] || value || "待检查";
}
function row(value = "") { return "│" + pad(value, INNER_WIDTH) + "│"; }
function divider() { return "├" + "─".repeat(INNER_WIDTH) + "┤"; }

export function dashboard(state, quota, message = "", input = null) {
  const five = quota?.fiveHour;
  const weekly = quota?.weekly;
  const lines = [
    "╭" + "─".repeat(INNER_WIDTH) + "╮",
    row("CODEX QUOTA  /  额度哨兵"),
    row("实时监控 · 证据不足时自动续跑会停在安全状态"),
    row("状态       " + (state.running ? "运行中" : (state.paused ? "已暂停" : "已停止")) + "    来源   " + (quota?.source || "unknown")),
    divider(),
    row("5 小时     " + bar(remaining(five?.usedPercent)) + "  剩余 " + percent(remaining(five?.usedPercent)) + "  重置 " + formatTime(five?.resetsAt)),
    row("周额度     " + bar(remaining(weekly?.usedPercent)) + "  剩余 " + percent(remaining(weekly?.usedPercent)) + "  重置 " + formatTime(weekly?.resetsAt)),
    row("重置卡     " + (quota?.resetCards == null ? "未知" : quota.resetCards + " 张") + "    自动消费：关闭    截止 " + formatTime(state.deadline)),
    divider(),
    row("被额度打断的会话"),
  ];
  const sessions = state.trackedSessions || [];
  if (!sessions.length) lines.push(row("  暂无候选会话"));
  for (const [index, item] of sessions.slice(0, 6).entries()) {
    const status = item.resumed ? "已排队" : "待续跑";
    lines.push(row(String(index + 1).padStart(2, " ") + ". " + item.title + "  " + status + "  " + item.sessionId));
  }
  const manual = state.manualThreads || [];
  if (manual.length) {
    lines.push(divider());
    lines.push(row("手动监测会话"));
    for (const [index, item] of manual.slice(0, 6).entries()) {
      const number = String(index + 1).padStart(2, " ");
      const detail = item.lastAction || manualStatus(item.lastStatus);
      lines.push(row(number + ". " + (item.title || "<待识别标题>")));
      lines.push(row("    " + (item.url || ("codex://threads/" + item.threadId))));
      lines.push(row("    历史状态：" + detail + "    草稿：" + (item.lastDraftStatus || "未读取")));
    }
  }
  lines.push(divider());
  if (input?.active) {
    const prompt = input.kind === "remove" ? "移除会话（输入编号或线程链接）：" : "添加线程链接：";
    lines.push(row(prompt + input.value + "▌"));
  } else lines.push(row(message || state.stopReason || "按 A 添加 · D 移除 · Ctrl+C 停止 · 另一个终端可执行 codex-quota stop"));
  lines.push("╰" + "─".repeat(INNER_WIDTH) + "╯");
  process.stdout.write("\x1b[2J\x1b[H\x1b[?25l" + lines.join("\n") + "\n");
}

export function clearDashboard() { process.stdout.write("\x1b[?25h\n"); }
