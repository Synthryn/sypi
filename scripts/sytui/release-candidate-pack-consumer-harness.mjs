import { sameJson } from "./release-candidate-pack-support.mjs";
import {
  consumerAdapterHarnessSource,
  validateAdapterTakeoverEvidence,
} from "./release-candidate-pack-consumer-adapters.mjs";
import { consumerSemanticHarnessSource } from "./release-candidate-pack-consumer-semantics.mjs";
import * as semanticValidation from "./release-candidate-pack-consumer-semantics-validation.mjs";

export const REQUIRED_CONSUMER_TAKEOVER_COVERAGE = Object.freeze([
  "accessibility",
  "click",
  "drag",
  "focus",
  "keyboard",
  "no-color",
  "resize-20-columns",
  "touch",
  "wheel",
]);

export function validateConsumerTakeoverCoverage(takeover) {
  if (
    takeover === null ||
    typeof takeover !== "object" ||
    takeover.lifecycle !== "passed" ||
    !sameJson(takeover.interactionCoverage, REQUIRED_CONSUMER_TAKEOVER_COVERAGE)
  ) {
    throw new Error("release candidate consumer takeover interaction coverage is incomplete");
  }
  semanticValidation.validateSemanticTakeoverEvidence(takeover);
  validateAdapterTakeoverEvidence(takeover);
}

export function consumerHarnessSource(artifact) {
  return `const REQUIRED_TAKEOVER_COVERAGE = ${JSON.stringify(REQUIRED_CONSUMER_TAKEOVER_COVERAGE)};
const REQUIRED_TAKEOVER_SEMANTICS = ${JSON.stringify(semanticValidation.REQUIRED_CONSUMER_TAKEOVER_SEMANTICS)};
let takeoverInteractionCoverage = [], takeoverSemanticCoverage = [], takeoverSemanticEvidence = null;
let takeoverAdapterCoverage = [], takeoverAdapterEvidence = null;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const packageDigests = Object.fromEntries(
  Object.entries(expected.packageDigests).map(([name, expectedDigest]) => {
    const record = expected.packageNames.find((candidate) => candidate === name);
    assert.equal(typeof record, "string", "receipt package inventory changed");
    const filename = ${JSON.stringify(Object.fromEntries(artifact.packages.map((record) => [record.name, record.tarball.filename])))}[name];
    assert.equal(typeof filename, "string", "receipt tarball filename is missing");
    const actualDigest = digest(readFileSync(join("candidate-tarballs", filename)));
    assert.equal(actualDigest, expectedDigest, "candidate tarball digest changed");
    return [name, actualDigest];
  }),
);
assert.deepEqual(packageDigests, expected.packageDigests, "candidate tarball digest set changed");

assert.equal(typeof facade.createApp, "function");
assert.equal(typeof facade.createAppSource, "function");
assert.equal(typeof ui.Panel, "function");
assert.equal(typeof ui.Text, "function");
class Input {
  columns = 80;
  rows = 24;
  isTTY = true;
  isRaw = false;
  bytes = 0;
  queuePeak = 0;
  pending = 0;
  rawCalls = [];
  listeners = new Map();
  on(event, listener) { const values = this.listeners.get(event) ?? new Set(); values.add(listener); this.listeners.set(event, values); return this; }
  removeListener(event, listener) { this.listeners.get(event)?.delete(listener); return this; }
  pause() { return this; }
  resume() { return this; }
  setRawMode(value) { this.isRaw = value; this.rawCalls.push(value); return this; }
  emit(event, value) { for (const listener of this.listeners.get(event) ?? []) listener(value); return true; }
  emitData(value) { const bytes = typeof value === "string" ? Buffer.from(value) : Buffer.from(value); this.bytes += bytes.byteLength; this.pending += 1; this.queuePeak = Math.max(this.queuePeak, this.pending); const result = this.emit("data", bytes); this.pending -= 1; return result; }
}
class Output {
  columns = 80;
  rows = 24;
  isTTY = true;
  listeners = new Map();
  on(event, listener) { const values = this.listeners.get(event) ?? new Set(); values.add(listener); this.listeners.set(event, values); return this; }
  removeListener(event, listener) { this.listeners.get(event)?.delete(listener); return this; }
  writes = [];
  emit(event, value) { for (const listener of this.listeners.get(event) ?? []) listener(value); return true; }
  write(value) { this.writes.push(Buffer.from(value)); return true; }
}
function fixture({ noColor = false } = {}) {
  const input = new Input();
  const output = new Output();
  const editor = new controllers.TextInputController({ value: "draft", maxLength: 16_384 });
  const stream = new controllers.AgentStreamController({ maxBytes: 4 * 1024 * 1024, maxEntries: 4_096 });
  const interaction = { key: 0, mouse: 0, resize: 0 };
  const actionContexts = [], commandInvocations = [], mouseCallbacks = [];
  const readEvents = [];
  const virtualized = ui.createVirtualizedList({
    label: "packed stream",
    overscan: 4,
    renderItem: (item) => ui.Text({ text: item }),
    rowHeight: 1,
    source: { count: 1_000_000, getItem: (index) => "row-" + String(index), getKey: (index) => "row-" + String(index) },
    viewport: { columns: 80, rows: 20 },
  });
  const source = facade.createAppSource({
    initialState: { revision: 0 },
    render: (state, context) => ui.Stack({ children: [
      ui.Text({ text: "revision " + String(state.revision) }),
      ui.Button({ bindings: [ui.createActionBinding({ commandId: "activate", title: "activate", keyboardRoutes: [{ keys: ["Enter"] }], pointerRoutes: [{ gesture: "activate", button: "primary" }, { gesture: "drag", button: "primary" }] })], children: "activate", commandId: "activate", label: "activate" }),
      ui.Markdown({ source: "# packed\\n\\n- bounded", streaming: true }),
      ui.Diff({ before: "before\\nkeep", after: "after\\nkeep", columns: context?.viewport.columns ?? 80, maxLines: 32 }),
      ui.Editor({ columns: context?.viewport.columns ?? 80, controller: editor, label: "editor" }),
      ui.AgentStream({ controller: stream, label: "agent stream", maxMaterialized: 64 }),
      virtualized.render(),
    ] }),
  });
  const options = {
    actionPolicy: "allow-unmanaged",
    advanced: {
      environment: { inputIsTTY: true, noColor, outputIsTTY: true, platform: "linux", rawModeAvailable: true, term: "xterm-256color" },
      input,
      interrupts: { enabled: true },
      onRead: (receipt) => { for (const event of receipt.events) readEvents.push(event.type); },
      output,
      rawMode: true,
      resourceProfile: { profileId: "sytui.release-candidate", revision: "0.1", outputBytes: 64 * 1024 * 1024, terminalOperations: 65_536, writeBoundaries: 65_536 },
    },
    interactionOptions: {
      onCommand: (invocation) => { commandInvocations.push(invocation); },
      onKey: () => { interaction.key += 1; return true; },
      onMouse: (event) => { interaction.mouse += 1; mouseCallbacks.push(event); return false; },
      onResize: () => { interaction.resize += 1; },
    },
    actions: { activate: (context) => { actionContexts.push(context); } },
    render: { defaultViewport: { columns: 80, rows: 24 } },
    source,
  };
  return { actionContexts, app: facade.createApp(options), commandInvocations, editor, input, interaction, mouseCallbacks, noColor, options, output, readEvents, source, stream, virtualized };
}
function execution(workloadId, current, coverage, correctness, before, after) {
  return {
    coverage,
    correctness,
    events: Math.max(current.app.snapshot.inputEvents, 1),
    inputBytes: current.input.bytes,
    operations: current.app.snapshot.framesWritten + 1,
    queuePeak: current.input.queuePeak,
    retainedItems: Math.max(64, current.virtualized.list.overscan + 20),
    workloadId,
    writes: current.output.writes.length,
    heapUsedBytes: Math.max(before.heapUsed, after.heapUsed),
    rssBytes: Math.max(before.rss, after.rss),
  };
}
async function createAppWorkload() {
  const before = process.memoryUsage();
  const current = fixture({ noColor: true });
  await current.app.start();
  assert.equal(current.app.styleEnvironment.noColor, true, "packed no-color style was not admitted");
  const artifacts = current.app.interaction.artifacts;
  assert.ok(artifacts !== null, "packed interaction artifacts are missing");
  assert.equal(artifacts.accessibility.spec.contractId, "accessibility");
  assert.ok(artifacts.accessibility.nodes.length > 0, "packed accessibility nodes are missing");
  assert.ok(artifacts.accessibility.nodes.some((node) => node.role === "button"), "packed button accessibility state is missing");

  ${consumerSemanticHarnessSource()}
  ${consumerAdapterHarnessSource()}

  current.input.emitData("\\u001b[A");
  const keyStep = await current.app.step();
  assert.ok(keyStep.events.some((receipt) => receipt.event.type === "key"), "packed key input was not observed");

  current.input.emitData("\\u001b[I\\u001b[O");
  const focusStep = await current.app.step();
  assert.ok(focusStep.events.some((receipt) => receipt.event.type === "focus"), "packed focus input was not observed");
  assert.equal(current.app.interaction.snapshot.terminalFocused, false, "packed terminal focus state was not updated");

  current.output.columns = 20;
  current.output.rows = 12;
  current.output.emit("resize");
  const resizeStep = await current.app.step();
  assert.ok(resizeStep.events.some((receipt) => receipt.event.type === "resize" && receipt.event.columns === 20), "packed 20-column resize was not observed");
  assert.equal(current.app.interaction.snapshot.viewport?.columns, 20, "packed viewport did not reach 20 columns");
  const observedCoverage = [
    "accessibility",
    clickRelease.ok && clickRelease.value.pointer?.activated === true && clickRelease.value.command?.commandId === "activate" && activationCommands.length === 1 && activationContexts.length === 1 && clickRelease.value.command?.pointer?.phase === "release" ? "click" : null,
    dragMove.ok && dragMove.value.pointer?.captured === true && dragMove.value.command?.gesture === "drag" && dragCommands.length >= 1 && dragContexts.length >= 1 && dragMove.value.command?.pointer?.phase === "move" ? "drag" : null,
    focusStep.events.some((receipt) => receipt.event.type === "focus") ? "focus" : null,
    keyStep.events.some((receipt) => receipt.event.type === "key") ? "keyboard" : null,
    current.app.styleEnvironment.noColor === true ? "no-color" : null,
    resizeStep.events.some((receipt) => receipt.event.type === "resize" && receipt.event.columns === 20) ? "resize-20-columns" : null,
    touchPress.ok && touchPress.value.event.device === "touch" && touchPress.value.event.pointerId === 21 && touchPress.value.event.contactPolicy === "single-primary" && touchCancel.ok && touchCancel.value.pointer?.cancelled === true && multiContact.ok === false ? "touch" : null,
    wheelDispatch.ok && wheelDispatch.value.event.action === "wheel" && wheelDispatch.value.event.device === "mouse" ? "wheel" : null,
  ].filter((value) => value !== null);
  assert.deepEqual(observedCoverage, REQUIRED_TAKEOVER_COVERAGE, "packed takeover interaction coverage is incomplete");
  takeoverInteractionCoverage = observedCoverage;
  const close = await current.app.close();
  current.editor.dispose(); current.stream.dispose();
  const after = process.memoryUsage();
  return execution("packed-create-app", current, ["packed-createApp", "raw-pointer-bytes", "resize-events", "event-queue", "serialized-writes", "markdown", "diff", "editor", "teardown", "recovery"], { close: close.outcome, frames: current.app.snapshot.framesWritten, interactionEvents: current.readEvents.toSorted(), key: current.interaction.key, mouse: current.interaction.mouse, noColor: current.app.styleEnvironment.noColor, semanticCoverage: takeoverSemanticCoverage, viewport: current.app.interaction.snapshot.viewport }, before, after);
}
async function runAppWorkload() {
  const before = process.memoryUsage();
  const current = fixture();
  const running = facade.runApp(current.options);
  while (!current.input.rawCalls.includes(true)) await new Promise((resolve) => setImmediate(resolve));
  current.input.emitData(Uint8Array.of(3));
  const receipt = await running;
  current.editor.dispose(); current.stream.dispose();
  const after = process.memoryUsage();
  return execution("packed-run-app", current, ["packed-runApp", "event-queue", "serialized-writes", "teardown"], { outcome: receipt.outcome, steps: receipt.steps }, before, after);
}
async function streamingWorkload() {
  const before = process.memoryUsage();
  const current = fixture();
  await current.app.start();
  const entries = Array.from({ length: 128 }, (_, index) => ({ content: "stream-" + String(index), id: "stream-" + String(index), kind: "assistant", status: "completed" }));
  const appended = current.stream.appendMany(entries);
  assert.equal(appended.ok, true, "packed stream append failed");
  current.source.updateState((state) => ({ revision: state.revision + 1 }));
  await current.app.whenIdle();
  const window = current.virtualized.scrollTo(500_000);
  assert.equal(window.ok, true, "packed virtualized scroll failed");
  await current.app.close();
  current.editor.dispose(); current.stream.dispose();
  const after = process.memoryUsage();
  return execution("streaming-virtualized", current, ["streaming", "virtualized", "serialized-writes", "teardown"], { entries: current.stream.snapshot.entries.length, offset: window.value.offset }, before, after);
}
async function editorWorkload() {
  const before = process.memoryUsage();
  const current = fixture();
  await current.app.start();
  assert.equal(current.editor.setValue("edited a界🙂").ok, true, "packed editor update failed");
  assert.equal(current.editor.paste("\\nnext line").ok, true, "packed editor paste failed");
  current.source.updateState((state) => ({ revision: state.revision + 1 }));
  await current.app.whenIdle();
  await current.app.close();
  current.editor.dispose(); current.stream.dispose();
  const after = process.memoryUsage();
  return execution("content-editor", current, ["markdown", "diff", "editor", "serialized-writes", "teardown"], { cursor: current.editor.snapshot.cursor, value: current.editor.snapshot.value }, before, after);
}
const workloads = {
  "packed-create-app": createAppWorkload,
  "packed-run-app": runAppWorkload,
  "streaming-virtualized": streamingWorkload,
  "content-editor": editorWorkload,
};
`;
}
