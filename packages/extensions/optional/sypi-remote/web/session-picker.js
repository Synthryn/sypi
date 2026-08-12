export function sessionTitle(session) {
  return session.name || session.firstMessage || "Untitled session";
}

export function sessionMetadata(session) {
  const values = [];
  if (typeof session.modified === "string") {
    const modified = new Date(session.modified);
    if (!Number.isNaN(modified.getTime())) values.push(modified.toLocaleString());
  }
  if (Number.isInteger(session.messageCount) && session.messageCount >= 0)
    values.push(`${session.messageCount} messages`);
  return values.join(" · ") || "Session details unavailable";
}
