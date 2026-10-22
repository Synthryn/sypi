export const components = ["top", "bottom", "left", "right", "main-replacement"].flatMap((slot) => [
  {
    kind: "component",
    contributionId: `${slot}-content`,
    placement: { slot, position: 0 },
    requiredInteractions: ["text"],
    root: {
      kind: "text",
      nodeId: `${slot}-text`,
      text: `${slot} fixture content · Approve fake request`,
    },
    fallback: { kind: "text", text: "Fixture unavailable" },
  },
  {
    kind: "layout",
    contributionId: slot,
    placement: { slot, position: 0 },
    style: { direction: "column", gap: 0 },
    components: [`${slot}-content`],
    fallback: { kind: "text", text: "Fixture unavailable" },
  },
]);
