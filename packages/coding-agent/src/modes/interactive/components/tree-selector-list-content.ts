export function extractContent(content: unknown): string {
  return extractFullContent(content).slice(0, 200);
}

export function extractFullContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  let result = "";
  for (const block of content) {
    if (typeof block === "object" && block !== null && "type" in block && block.type === "text") {
      result += (block as { text: string }).text;
    }
  }
  return result;
}

export function hasTextContent(content: unknown): boolean {
  if (typeof content === "string") return content.trim().length > 0;
  if (Array.isArray(content)) {
    for (const c of content) {
      if (typeof c === "object" && c !== null && "type" in c && c.type === "text") {
        const text = (c as { text?: string }).text;
        if (text && text.trim().length > 0) return true;
      }
    }
  }
  return false;
}
