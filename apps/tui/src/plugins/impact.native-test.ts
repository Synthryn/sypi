import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { UIActionContext } from "sytui";
import type { UIActionHandler } from "@sytui/jsx";
import { dispatchRefused, renderViewSpied } from "../../../../tests/helpers/action-spy.ts";
import type { EmbeddableView } from "../presentation/react-bridge.tsx";
import type {
  PluginManifest,
  PluginManifestIdentity,
} from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import { inspectPluginInstallation } from "../../../../packages/runtime/src/plugins/install-plan.ts";
import { createInstallationImpactView } from "./impact.tsx";

function identity(id: string): PluginManifestIdentity {
  return {
    origin: "https://plugins.example",
    id,
    version: "1.0.0",
    digest: `sha256:${"a".repeat(64)}`,
  };
}
function manifest(
  id: string,
  dependencies: readonly PluginManifestIdentity[] = [],
): PluginManifest {
  return {
    manifestVersion: 1,
    identity: identity(id),
    dependencies,
    hostProtocol: "^1.0.0",
    platforms: ["darwin-arm64"],
    entry: { kind: "process", command: "synthetic-worker", args: ["--inspect"] },
    runtimes: [{ kind: "node", range: "22.x", managed: true }],
    commands: [{ id: "inspect", name: "Inspect", description: "Inspect declarations" }],
    tools: [
      {
        kind: "tool",
        contributionId: "read",
        description: "Read synthetic data",
        handler: { id: "read", inputContract: "read-input", outputContract: "read-output" },
        inputSchemaRevision: "read-input",
        outputSchemaRevision: "read-output",
        inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
        outputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
        consent: { family: "plugin", capability: "tool.invoke" },
      },
    ],
    hooks: [{ event: "run.before_settle", activation: "when invoked" }],
    ui: { portable: true, surfaces: [] },
    state: { schema: 1, concurrentGenerationWrites: false },
    requestedCapabilities: ["process"],
    impact: {
      staticPrompt: [],
      conditionalPrompt: [{ trigger: "invocation", measurement: "variable" }],
      modelCalls: { beforeInvocation: "unknown", afterInvocation: "workflow-dependent" },
      contextBytes: { status: "measured", value: 3 },
      tokens: { status: "unknown" },
    },
  };
}

function doNothing(): void {}

function readCapturedContext(capture: { context: UIActionContext | null }): UIActionContext | null {
  return capture.context;
}

const REFRESH = "installation-impact.refresh";

interface RefreshProbe {
  /** The latest native route Refresh received. */
  readonly captured: { context: UIActionContext | null };
  /** Forward routes to the view's own handler. */
  forward: boolean;
  /** While set, routes are recorded here and not forwarded. */
  hold: { context: UIActionContext | null } | null;
}

/** Renders `view` with Refresh intercepted so a test can record a native route and replay it later. */
function renderWithRefreshProbe(view: EmbeddableView, viewport: { columns: number; rows: number }) {
  const probe: RefreshProbe = { captured: { context: null }, forward: false, hold: null };
  let real: UIActionHandler | undefined;
  const { renderer, registry } = renderViewSpied(view, { viewport }, (commandId, handler) =>
    commandId !== REFRESH
      ? handler
      : async (context) => {
          real = handler;
          probe.captured.context = context;
          if (probe.hold) probe.hold.context = context;
          else if (probe.forward) await handler(context);
        },
  );
  /** The view's own Refresh handler as it is mounted now, bypassing the probe. */
  function refreshAction(context: UIActionContext): void | Promise<void> {
    registry.getHandler(REFRESH);
    if (!real) throw new Error("Refresh is not mounted");
    return real(context);
  }
  return { renderer, probe, refreshAction };
}

function assertMetadataDigest(details: { exact: string }, digest: string): void {
  // Word wrap drops the space at a row break, so the disclosure compares without whitespace.
  const displayed = [
    ...details.exact
      .replaceAll(/\s/gu, "")
      .matchAll(/Metadatadigest:(.*?)ThisdigestisNOTanartifacthash/gu),
  ].map((match) => match[1]);
  assert.deepEqual(displayed, [digest], "Complete metadata digest must be disclosed once");
}

void test("user inspects declared installation impact without authorizing effects", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "sypi-impact-view-")));
  const shared = {
    ...manifest("shared"),
    permissionMode: "inherit-profile" as const,
    requestedCapabilities: [],
  };
  const left = manifest("left", [shared.identity]);
  const right = manifest("right", [shared.identity]);
  const selected = manifest("selected", [left.identity, right.identity]);
  const files = [selected, left, right, shared];
  const input = {
    rootDirectory: root,
    manifestPaths: files.map((item) => `${item.identity.id}.json`),
    requested: [selected.identity],
  };
  const save = (item: PluginManifest) =>
    writeFile(join(root, `${item.identity.id}.json`), JSON.stringify(item), { mode: 0o600 });
  let calls = 0;
  let closes = 0;
  let fail = false;
  let digestDisclosure: "original" | "mutated" | "missing" | "suffix" = "original";
  let gate: Promise<void> | null = null;
  let release: () => void = doNothing;
  const selection = {
    selectionRevision: "original",
    generation: 1,
    connectionId: "local",
    connected: true,
  };
  const view = createInstallationImpactView(selection, {
    inspect: async (captured) => {
      calls += 1;
      assert.equal(captured.connectionId, "local");
      if (fail) throw new Error("synthetic-private-exception");
      const result = await inspectPluginInstallation(input, ["synthetic-private-metadata"]);
      if (gate) await gate;
      if (result.status === "inspection-only" && digestDisclosure !== "original") {
        return {
          ...result,
          metadataIdentity: {
            ...result.metadataIdentity,
            digest:
              digestDisclosure === "missing"
                ? ""
                : digestDisclosure === "suffix"
                  ? `${result.metadataIdentity.digest}z`
                  : `${result.metadataIdentity.digest.slice(0, -1)}z`,
          },
          declared:
            digestDisclosure === "suffix"
              ? {
                  ...result.declared,
                  manifests: result.declared.manifests.map((item) => ({
                    ...item,
                    identity: { ...item.identity, digest: `${item.identity.digest}z` },
                  })),
                }
              : result.declared,
        };
      }
      return result;
    },
    close: () => {
      closes += 1;
    },
  });
  const {
    renderer,
    probe,
    refreshAction: original,
  } = renderWithRefreshProbe(view.source, { columns: 120, rows: 32 });
  const capturedRefresh = probe.captured;
  async function refresh(): Promise<void> {
    const button = renderer.screen.getByRole("button", { name: "Refresh declared impact" });
    assert.ok(button.node?.bounds);
    assert.ok(button.node.bounds.row + button.node.bounds.height <= 32);
    const result = await renderer.user.clickTarget(button);
    assert.ok(result.ok);
    assert.equal(result.value.command?.commandId, "installation-impact.refresh");
    await renderer.user.idle();
  }
  type Placement = NonNullable<typeof renderer.native.applied.geometry>["placements"][number];
  async function allDetails(): Promise<{ prose: string; exact: string }> {
    const region = renderer.screen.getByRole("region", { name: "installation impact details" });
    assert.ok(region.nodeId);
    for (let index = 0; index < 8 && renderer.screen.queryFocused() !== region.nodeId; index += 1) {
      assert.ok((await renderer.user.keyboard("Tab")).ok);
      await renderer.user.idle();
    }
    renderer.screen.assertFocus(region.nodeId);
    for (let index = 0; index < 64; index += 1) {
      const before = renderer.native.applied.geometry?.placements.find(
        (item) => item.node === region.nodeId,
      );
      assert.ok(before);
      if (before.scrollOffset.rows === 0) break;
      const result = await renderer.user.keyboard("PageUp");
      assert.ok(result.ok);
      assert.equal(result.value.command?.commandId, "installation-impact.scroll");
      await renderer.user.idle();
      const after = renderer.native.applied.geometry?.placements.find(
        (item) => item.node === region.nodeId,
      );
      assert.ok(after);
      assert.equal(
        after.scrollOffset.rows,
        Math.max(0, before.scrollOffset.rows - Math.max(1, before.contentRect.height - 2)),
        "Paging up must move toward the disclosure header",
      );
    }
    assert.equal(
      renderer.native.applied.geometry?.placements.find((item) => item.node === region.nodeId)
        ?.scrollOffset.rows,
      0,
      "Disclosure scan must start at the measured top",
    );
    const lines = new Map<number, string>();
    for (let index = 0; index < 64; index += 1) {
      const placement: Placement | undefined = renderer.native.applied.geometry?.placements.find(
        (item) => item.node === region.nodeId,
      );
      assert.ok(placement);
      const frame = renderer.screen.captureText().split(/\r?\n/u);
      for (
        let row = 0;
        row <
        Math.min(
          placement.contentRect.height,
          placement.scrollExtent.height - placement.scrollOffset.rows,
        );
        row += 1
      ) {
        lines.set(
          placement.scrollOffset.rows + row,
          (frame[placement.contentRect.row + row] ?? "")
            .slice(
              placement.contentRect.column,
              placement.contentRect.column + placement.contentRect.width,
            )
            .trim(),
        );
      }
      if (
        placement.scrollOffset.rows >=
        placement.scrollExtent.height - placement.contentRect.height
      ) {
        assert.equal(
          lines.size,
          placement.scrollExtent.height,
          "Every physical disclosure row must be captured",
        );
        const rows = [...lines.entries()].toSorted(([a], [b]) => a - b).map(([, text]) => text);
        // Physical wrapping adds no character inside a URL or digest; blank rows still separate paragraphs.
        return { prose: rows.join(" "), exact: rows.map((text) => text || "\n").join("") };
      }
      const result = await renderer.user.keyboard("PageDown");
      assert.ok(result.ok);
      assert.equal(result.value.command?.commandId, "installation-impact.scroll");
      await renderer.user.idle();
      const after: Placement | undefined = renderer.native.applied.geometry?.placements.find(
        (item) => item.node === region.nodeId,
      );
      assert.ok(after);
      assert.equal(
        after.scrollOffset.rows,
        Math.min(
          placement.scrollExtent.height - placement.contentRect.height,
          placement.scrollOffset.rows + Math.max(1, placement.contentRect.height - 2),
        ),
        "Paging must advance with overlapping visible rows",
      );
    }
    throw new Error("Declared graph was not inspectable within bounded scroll actions");
  }
  function assertOwnerDigests(details: { exact: string }): void {
    // Word wrap drops the space at a row break, so identities compare without whitespace.
    const displayed = [...details.exact.matchAll(/Owner: ([^\n]*?)(?:\n*)Dependencies: /gu)].map(
      (match) => (match[1] ?? "").replaceAll(/\s/gu, ""),
    );
    assert.deepEqual(
      displayed.toSorted((a, b) => a.localeCompare(b)),
      files
        .map((item) =>
          `${item.identity.origin}/${item.identity.id}@${item.identity.version}; declared identity digest: ${item.identity.digest}`.replaceAll(
            /\s/gu,
            "",
          ),
        )
        .toSorted((a, b) => a.localeCompare(b)),
      "Complete owner identities and digests must be disclosed once",
    );
  }
  try {
    for (const item of files) await save(item);
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(calls, 0, "mount must not inspect in the background");
    await refresh();
    const oldContext = readCapturedContext(capturedRefresh);
    assert.ok(oldContext);
    await original({ ...oldContext, inputRoute: "programmatic" });
    assert.equal(calls, 0, "non-user routes cannot initiate inspection");
    await original(oldContext);
    assert.equal(calls, 1, "the same current native user route must initiate inspection");
    probe.forward = true;
    await renderer.user.idle();
    const first = await inspectPluginInstallation(input, []);
    assert.equal(first.status, "inspection-only");
    if (first.status !== "inspection-only") throw new Error("Missing permitted reader control");
    assert.equal(first.installReady, false);
    assert.equal(first.authorizesInstallation, false);
    const firstText = await allDetails();
    for (const text of [
      "Declared packages: 4; user commands: 4",
      "estimated 12",
      "NOT an artifact hash",
      "variable",
      "workflow-dependent",
      "Requested permissions (not grants): process",
      "inherits profile permissions",
      "Trust: unsigned; execution: user-full-access",
      "artifact-bytes-and-digest-verification",
      "distribution-and-external-host-graph",
      "authenticated-user-executable-approval",
      "host-authority-and-activation",
      "Model tools (1)",
      "run.before_settle",
      "synthetic-worker",
      "managed true",
      "Declared command name collision: Inspect",
      "Declared tool ID collision: read",
      'input {"type":"object","properties":{},"required":[],"additionalProperties":false}',
      'output {"type":"object","properties":{},"required":[],"additionalProperties":false}',
      "consent plugin/tool.invoke",
      "whole-request",
    ])
      assert.ok(firstText.exact.replaceAll(/\s/gu, "").includes(text.replaceAll(/\s/gu, "")), text);
    assert.equal(
      firstText.exact.replaceAll(/\s/gu, "").split("Owner:https://plugins.example/shared@1.0.0")
        .length - 1,
      1,
    );
    assertMetadataDigest(firstText, first.metadataIdentity.digest);
    assertOwnerDigests(firstText);
    assert.ok(
      files.some((item) => item.dependencies.length > 0),
      "some plugin declares dependencies",
    );
    for (const item of files) {
      // test-lint-allow vacuous-universal: the shared plugin declares no dependencies; at least one declaring plugin is asserted above.
      for (const dependency of item.dependencies) {
        assert.ok(
          firstText.exact
            .replaceAll(/\s/gu, "")
            .includes(
              `${dependency.origin}/${dependency.id}@${dependency.version} (${dependency.digest})`.replaceAll(
                /\s/gu,
                "",
              ),
            ),
        );
      }
    }
    for (const mode of ["mutated", "missing", "suffix"] as const) {
      digestDisclosure = mode;
      view.update({ ...selection, selectionRevision: mode });
      await renderer.user.idle();
      await refresh();
      const altered = await allDetails();
      assert.ok(altered.prose.includes("Declared packages: 4; user commands: 4"));
      assert.throws(() => assertMetadataDigest(altered, first.metadataIdentity.digest), {
        name: "AssertionError",
      });
      if (mode === "suffix")
        assert.throws(() => assertOwnerDigests(altered), { name: "AssertionError" });
    }
    digestDisclosure = "original";
    assert.equal(renderer.screen.queryByRole("button", { name: "Install" }), null);
    const beforeSelectionRefusal = calls;
    await save({
      ...shared,
      tools: shared.tools.map((tool) => ({ ...tool, description: "Changed tool description" })),
    });
    view.update({ ...selection, selectionRevision: "changed" });
    await renderer.user.idle();
    assert.ok(!renderer.screen.captureText().includes(first.metadataIdentity.digest));
    await dispatchRefused(
      () => original(oldContext),
      () => calls,
    );
    assert.equal(
      calls,
      beforeSelectionRefusal,
      "old visible action cannot inspect replacement selection",
    );
    await refresh();
    const changedText = await allDetails();
    assert.ok(changedText.prose.includes("Changed tool description"));
    assert.ok(!changedText.exact.includes(first.metadataIdentity.digest));

    await save({
      ...selected,
      dependencies: [],
      entry: { kind: "declarative" },
      runtimes: [],
      commands: [],
      tools: [],
      hooks: [],
      requestedCapabilities: [],
      ui: { portable: true, surfaces: ["toolbar"] },
      impact: {
        staticPrompt: [],
        conditionalPrompt: [],
        modelCalls: { beforeInvocation: "none", afterInvocation: "none" },
        contextBytes: { status: "measured", value: 0 },
        tokens: { status: "measured", value: 0 },
      },
    });
    view.update({ ...selection, selectionRevision: "ui-only" });
    await renderer.user.idle();
    await refresh();
    const uiOnly = await allDetails();
    const uiOnlyText = uiOnly.exact.replaceAll(/\s/gu, "");
    for (const text of [
      "Declared packages: 1; user commands: 0",
      "Context bytes: measured 0; estimated 0; unknown owners none",
      "Tokens: measured 0; estimated 0; unknown owners none",
      "Model tools (0): none",
      "Hooks: none",
      "Runtimes: none",
      "Model-call triggers: before invocation none; after invocation none",
      "invocation and history can create later cost even with zero always-on contribution",
    ])
      assert.ok(uiOnlyText.includes(text.replaceAll(/\s/gu, "")), text);
    assert.ok(!uiOnlyText.includes("Owner:https://plugins.example/shared"));
    assert.ok(!uiOnlyText.includes("namecollision"));
    assert.equal(renderer.screen.queryByRole("button", { name: "Install" }), null);
    await save(selected);

    await rm(join(root, "shared.json"));
    view.update({ ...selection, selectionRevision: "missing" });
    await renderer.user.idle();
    await refresh();
    assert.ok((await allDetails()).prose.includes("Inspection rejected"));
    await writeFile(join(root, "shared.json"), "{ invalid");
    view.update({ ...selection, selectionRevision: "invalid" });
    await renderer.user.idle();
    await refresh();
    assert.ok((await allDetails()).prose.includes("Inspection rejected"));
    await save({
      ...shared,
      entry: { kind: "process", command: "synthetic-private-metadata", args: [] },
    });
    view.update({ ...selection, selectionRevision: "secret" });
    await renderer.user.idle();
    await refresh();
    assert.ok(!renderer.screen.captureText().includes("synthetic-private-metadata"));
    fail = true;
    view.update({ ...selection, selectionRevision: "error" });
    await renderer.user.idle();
    await refresh();
    assert.ok(renderer.screen.captureText().includes("Inspection unavailable"));
    assert.ok(!renderer.screen.captureText().includes("synthetic-private-exception"));
    fail = false;
    await save(shared);

    // Capture a fresh native route without dispatching it to hold a deterministic stale response.
    view.update({ ...selection, selectionRevision: "delayed" });
    await renderer.user.idle();
    const held: { context: UIActionContext | null } = { context: null };
    probe.hold = held;
    await refresh();
    probe.hold = null;
    const delayedContext = readCapturedContext(held);
    assert.ok(delayedContext);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const delayed = original(delayedContext);
    view.update({ ...selection, generation: 2, connected: false });
    release();
    await delayed;
    await renderer.user.idle();
    assert.ok(renderer.screen.captureText().includes("Disconnected"));
    assert.ok(!renderer.screen.captureText().includes("Declared packages"));
    const beforeRefusal = calls;
    await dispatchRefused(
      () => original(delayedContext),
      () => calls,
    );
    assert.equal(calls, beforeRefusal);
    gate = null;
    view.update({ ...selection, generation: 3 });
    await renderer.user.idle();
    held.context = null;
    probe.hold = held;
    await refresh();
    probe.hold = null;
    const closedContext = readCapturedContext(held);
    assert.ok(closedContext);
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const closedResponse = original(closedContext);
    const close = await renderer.user.clickTarget(
      renderer.screen.getByRole("button", { name: "Close impact inspection" }),
    );
    assert.ok(close.ok);
    assert.equal(close.value.command?.commandId, "installation-impact.close");
    await renderer.user.idle();
    release();
    await closedResponse;
    await renderer.user.idle();
    assert.equal(closes, 1);
    assert.ok(!renderer.screen.captureText().includes("Declared packages"));
    const closeRefusalContext = readCapturedContext(capturedRefresh);
    assert.ok(closeRefusalContext);
    const beforeCloseRefusal = calls;
    await dispatchRefused(
      () => original(closeRefusalContext),
      () => calls,
    );
    assert.equal(calls, beforeCloseRefusal);
    view.source.dispose();
    await dispatchRefused(
      () => original(closeRefusalContext),
      () => calls,
    );
    assert.equal(calls, beforeCloseRefusal);

    const disposalCapture: { context: UIActionContext | null } = { context: null };
    const disposalGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const disposalView = createInstallationImpactView(selection, {
      inspect: async () => {
        const result = await inspectPluginInstallation(input, []);
        await disposalGate;
        return result;
      },
      close: () => {
        throw new Error("Disposal is not a user Close action");
      },
    });
    const {
      renderer: disposalRenderer,
      probe: disposalProbe,
      refreshAction: disposalRefresh,
    } = renderWithRefreshProbe(disposalView.source, { columns: 80, rows: 24 });
    disposalProbe.hold = disposalCapture;
    try {
      const captured = await disposalRenderer.user.clickTarget(
        disposalRenderer.screen.getByRole("button", { name: "Refresh declared impact" }),
      );
      assert.ok(captured.ok);
      const disposalContext = readCapturedContext(disposalCapture);
      assert.ok(disposalContext);
      const late = disposalRefresh(disposalContext);
      disposalView.source.dispose();
      release();
      await late;
      await dispatchRefused(
        () => disposalRefresh(disposalContext),
        () => calls,
      );
    } finally {
      release();
      assert.equal(disposalRenderer.dispose().ok, true);
      disposalView.dispose();
    }
  } finally {
    release();
    assert.equal(renderer.dispose().ok, true);
    view.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
