const PACIFIC = "America/Los_Angeles";

export function parseDuration(value) {
  const match = String(value).trim().match(/^(\d+(?:\.\d+)?)([smhd])$/i);
  if (!match) throw new Error("时长格式应为 30m、6h 或 2d");
  const amount = Number(match[1]);
  return amount * ({ s: 1, m: 60, h: 3600, d: 86400 }[match[2].toLowerCase()]);
}

function zonedEpoch(year, month, day, hour, minute, second = 0) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PACIFIC,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(new Date(guess));
  const get = (name) => Number(parts.find((part) => part.type === name)?.value);
  const displayed = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return guess - (displayed - guess);
}

export function parseDeadline(value) {
  const match = String(value).trim().match(/^(\d{4})[-/]\d{2}[-/]\d{2}\s+(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) throw new Error("截止时间应为 YYYY-MM-DD HH:MM");
  const [year, month, day] = value.slice(0, 10).split(/[-/]/).map(Number);
  const epoch = zonedEpoch(year, month, day, Number(match[2]), Number(match[3]), Number(match[4] || 0));
  if (epoch <= Date.now()) throw new Error("截止时间必须在未来");
  return epoch;
}

export function formatTime(epoch) {
  if (!epoch) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: PACIFIC, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(new Date(epoch));
}
