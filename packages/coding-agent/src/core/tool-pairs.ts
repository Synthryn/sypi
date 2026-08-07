import type { AgentMessage } from "@synthryn/sypi-agent-core";

function toolCallIds(messages: readonly AgentMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.content) {
      if (part.type === "toolCall") ids.add(part.id);
    }
  }
  return ids;
}

function toolResultIds(messages: readonly AgentMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role === "toolResult") ids.add(message.toolCallId);
  }
  return ids;
}

export function sanitizeToolPairs(messages: readonly AgentMessage[]): AgentMessage[] {
  const calls = toolCallIds(messages);
  const pairedResults = messages.filter(
    (message) => message.role !== "toolResult" || calls.has(message.toolCallId),
  );
  const resolvedCalls = toolResultIds(pairedResults);
  const sanitized: AgentMessage[] = [];

  for (const message of pairedResults) {
    if (message.role !== "assistant") {
      sanitized.push(message);
      continue;
    }

    const content = message.content.filter(
      (part) => part.type !== "toolCall" || resolvedCalls.has(part.id),
    );
    if (content.length > 0) sanitized.push({ ...message, content });
  }

  return sanitized;
}
