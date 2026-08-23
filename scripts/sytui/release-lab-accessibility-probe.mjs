export async function accessibilityProbeMain() {
  const { accessibility, createAccessibilitySnapshot } =
    await import("../../packages/sytui-core/src/index.ts");
  const state = { checked: null, disabled: false, expanded: null, selected: false };
  const snapshot = createAccessibilitySnapshot({
    sessionGeneration: 7n,
    revision: 1n,
    focusedNodeId: 2n,
    nodes: [
      {
        id: 1n,
        parentId: null,
        role: "region",
        name: "workspace",
        state,
        text: "workspace",
      },
      {
        id: 2n,
        parentId: 1n,
        role: "button",
        name: "save",
        value: "ready",
        state: { ...state, selected: true },
        actions: ["focus", "activate"],
      },
    ],
  });
  if (!snapshot.ok) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: snapshot.error.code })}\n`);
    return;
  }
  const view = accessibility.openView(snapshot.value);
  if (!view.ok) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: view.error.code })}\n`);
    return;
  }
  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      focusedNodeId: view.value.focusedNodeId,
      lines: view.value.lines,
      semanticHash: view.value.semanticHash,
    })}\n`,
  );
}
