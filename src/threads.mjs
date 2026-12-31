const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseThreadReference(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/^codex:\/\/threads\/([0-9a-f-]+)$/i);
  const threadId = match ? match[1] : raw;
  if (!UUID.test(threadId)) throw new Error("线程链接必须是 codex://threads/<UUID>");
  return { threadId: threadId.toLowerCase(), url: "codex://threads/" + threadId.toLowerCase() };
}
