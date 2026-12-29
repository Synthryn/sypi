/** Why an action does nothing in the inline presentation, or undefined when it works there. */
export function inlineRefusal(id: string): string | undefined {
  const scrolls = id.startsWith("transcript.");
  const reason =
    scrolls || id === "find.open" || id === "outline.open"
      ? "the conversation is in your terminal's scrollback; scroll and search it there"
      : id === "tool.expandLast"
        ? "what is already in scrollback cannot be redrawn"
        : id === "tour.run" ||
            id === "sidebar.left.toggle" ||
            id === "sidebar.right.toggle" ||
            id.startsWith("split.")
          ? "there is no full screen"
          : undefined;
  return reason === undefined
    ? undefined
    : `Not available inline: ${reason}. /ui full switches back.`;
}
