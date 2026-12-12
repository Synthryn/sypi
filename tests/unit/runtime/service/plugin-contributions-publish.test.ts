import { expect, it } from "vitest";
import {
  type ContributionMode,
  portableContributionMode,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { ContributionRecord } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PluginSlotSelection } from "../../../../packages/protocol/src/plugin-customization-contract.ts";
import { parsePublicNotification } from "../../../../packages/protocol/src/public-session-contract.ts";
import type { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import type {
  PluginPresentationBackend,
  PresentationDelivery,
} from "../../../../packages/runtime/src/plugins/dispatch-presentation.ts";
import { AttachmentContributions } from "../../../../packages/runtime/src/service/plugin-contributions.ts";

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
const context = {
  protocol: { major: 1, minor: 1 },
  features: ["plugin.contributions.v1"],
  contributionMode: portableContributionMode,
} as const;

const tool = (description: string, contributionId = "demo.tool"): ContributionRecord => ({
  key: {
    origin: "local:demo",
    packageId: "demo",
    contributionId,
    generation: "generation",
  },
  package: {
    origin: "local:demo",
    id: "demo",
    digest: `sha256:${"a".repeat(64)}`,
    version: { major: 0, minor: 1, patch: 0 },
  },
  registrationId: `registration:${contributionId}`,
  revision: `record:${contributionId}`,
  state: "eligible",
  descriptor: {
    kind: "tool",
    contributionId,
    description,
    handler: { id: contributionId, inputContract: "json-v1", outputContract: "json-v1" },
    inputSchemaRevision: "json-v1",
    outputSchemaRevision: "json-v1",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    outputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    consent: { family: "plugin", capability: "tool.invoke" },
  },
});

/** A panel with one button whose registration has a handler, so its binding carries a handle. */
const panel = (body: string) =>
  ({
    deliveryId: "delivery",
    registrationId: "registration:view",
    occurrence: { identity, instance: { profileId: "profile" } },
    delivery: {
      kind: "panel",
      view: {
        target: { identity, operationId: "operation" },
        execution: {
          profileId: "profile",
          configRevision: "config",
          generation: "generation",
          runId: "run",
        },
        scope: {
          pluginId: "demo",
          pluginGeneration: "generation",
          viewId: "view",
          viewRevision: "r",
        },
        requiredInteractions: ["text", "group", "button"],
        fallback: { kind: "text", text: "panel" },
        root: {
          kind: "group",
          nodeId: "root",
          label: "Panel",
          children: [
            { kind: "text", nodeId: "body", text: body },
            { kind: "button", nodeId: "go", label: "Go" },
          ],
        },
      },
    },
  }) as unknown as PresentationDelivery;
const viewRecord = (actionHandler: { id: string } | null) => ({
  registrationId: "registration:view",
  descriptor: { kind: "view", actionHandler },
});
const slot = (collapsed: boolean): PluginSlotSelection[] => [
  {
    slot: "left",
    contents: [{ origin: "local:demo", packageId: "demo", contributionId: "demo.tool" }],
    collapsed,
  },
];

const noop = (): void => undefined;

type Notification = ReturnType<typeof parsePublicNotification>;
/** A replacement's record descriptions and button handles, or the method of any other frame. */
const shown = (frame: Notification | undefined) =>
  frame?.method === "runtime.contributions.changed"
    ? {
        records: frame.params.snapshot.records.map(({ descriptor }) =>
          descriptor.kind === "tool" ? descriptor.description : descriptor.kind,
        ),
        handles: frame.params.viewBindings.flatMap(({ actions }) =>
          actions.map(({ handle }) => handle?.actionId),
        ),
      }
    : frame?.method;

/** The state a toggle-and-save would read, mutable between `changed()` calls. */
function serve(mode: ContributionMode = portableContributionMode) {
  const state = {
    records: [tool("first")],
    panels: [panel("first")],
    handler: { id: "callback" } as { id: string } | null,
    layout: slot(false),
    config: "config-1",
    ok: true,
  };
  let changed = noop;
  const dispatcher = {
    registry: {
      revision: "registry",
      subscribe: () => () => undefined,
      discover: () => [...state.records, viewRecord(state.handler)],
    },
    discover: () => state.records,
    viewAction: async () => undefined,
  } as unknown as PluginCommandDispatcher;
  const presentation = {
    subscribe: (listener: () => void) => {
      changed = listener;
      return () => undefined;
    },
    subscribeDelivery: () => () => undefined,
    snapshot: () => state.panels,
  } as unknown as PluginPresentationBackend;
  const joiner = new AttachmentContributions(
    dispatcher,
    presentation,
    mode,
    () => state.config,
    () => state.layout,
  );
  const sent: string[] = [];
  const frames: Notification[] = [];
  joiner.attach("connection", "attachment", identity, "profile", (frame) => {
    const notification = parsePublicNotification(frame, undefined, context);
    sent.push(notification.method);
    frames.push(notification);
    return state.ok;
  });
  joiner.subscribe("connection", "attachment");
  return { state, joiner, sent, frames, changed: () => changed() };
}

it("publishes an unchanged registry once, as a set followed by a save does", () => {
  const { sent, changed } = serve();
  changed(); // profile.pluginSettings.set
  changed(); // profile.save
  expect(sent).toEqual(["runtime.contributions.changed"]);
});

it("publishes a changed record, view, layout or revision even though no count changed", () => {
  const { state, sent, changed } = serve();
  changed();
  state.records = [tool("second")];
  changed();
  state.panels = [panel("second")];
  changed();
  state.layout = slot(true);
  changed();
  state.config = "config-2";
  changed();
  expect(sent).toEqual(Array(5).fill("runtime.contributions.changed"));
});

it("publishes when a view's controls turn live or dead with the view itself unchanged", () => {
  const { state, frames, changed } = serve();
  const live = () =>
    frames.map((frame) =>
      frame.method === "runtime.contributions.changed"
        ? frame.params.viewBindings.flatMap(({ actions }) => actions.map(({ handle }) => !!handle))
        : [],
    );
  changed();
  state.handler = null;
  changed();
  state.handler = { id: "callback" };
  changed();
  expect(live()).toEqual([[true], [false], [true]]);
});

it("keeps a refused replacement from replacing what the client last read", async () => {
  // Room for one record a page past the runtime's reserve: the first read spans pages.
  const { state, joiner, sent, changed } = serve({
    ...portableContributionMode,
    limits: {
      ...portableContributionMode.limits,
      frameBytes: 4096 + Math.ceil(JSON.stringify(tool("first")).length * 1.5),
    },
  });
  state.records = [tool("first", "demo.one"), tool("second", "demo.two")];
  state.panels = [];
  const read = joiner.snapshot("connection", "attachment");
  // A record the contract refuses: planning it works, encoding it does not.
  state.records = [{ ...tool("refused"), state: "bogus" } as unknown as ContributionRecord];
  changed();
  expect(sent).toEqual(["runtime.session.repair"]);
  // The repair fenced every handle, and the page the client goes on reading is still its own.
  const page = joiner.snapshot("connection", "attachment", undefined, 1);
  expect(page.snapshot.records.map(({ descriptor }) => descriptor.contributionId)).toEqual([
    "demo.two",
  ]);
  expect(read.snapshot.records.map(({ descriptor }) => descriptor.contributionId)).toEqual([
    "demo.one",
  ]);
});

it("publishes again in full after a repair, a resubscription or a first-page read", () => {
  const { state, joiner, sent, frames, changed } = serve();
  state.ok = false; // the transport refuses the frame, so the client is repaired
  changed();
  state.ok = true;
  expect(sent).toEqual(["runtime.contributions.changed", "runtime.session.repair"]);
  changed(); // repaired and not yet resubscribed: nothing to send to
  joiner.subscribe("connection", "attachment");
  changed();
  joiner.subscribe("connection", "attachment");
  changed();
  expect(sent.slice(2)).toEqual(["runtime.contributions.changed", "runtime.contributions.changed"]);
  // A first page read mints new handles, which fence the ones the last notification carried.
  joiner.snapshot("connection", "attachment");
  changed();
  expect(sent).toHaveLength(5);
  // Each one is the whole replacement, with handles no earlier frame carried.
  const handles = frames.map((frame) => {
    const view = shown(frame);
    if (typeof view !== "object") return undefined;
    expect(view.records).toEqual(["first"]);
    return view.handles[0];
  });
  const minted = handles.filter((handle) => handle !== undefined);
  expect(minted).toHaveLength(4);
  expect(new Set(minted).size).toBe(4);
});

it("publishes fresh handles after a control spends one, even with nothing else changed", async () => {
  const { joiner, sent, frames, changed } = serve();
  changed();
  changed();
  expect(sent).toEqual(["runtime.contributions.changed"]);
  const [notification] = frames;
  if (notification?.method !== "runtime.contributions.changed") throw new Error("no replacement");
  const [binding] = notification.params.viewBindings;
  const handle = binding?.actions[0]?.handle;
  if (!binding || !handle) throw new Error("missing live handle");
  await joiner.action("connection", {
    attachmentId: "attachment",
    target: binding.target,
    execution: binding.execution,
    scope: binding.scope,
    nodeId: "go",
    ...handle,
    value: { kind: "press" },
  });
  changed();
  expect(sent).toEqual(["runtime.contributions.changed", "runtime.contributions.changed"]);
  const fresh = shown(frames[1]);
  expect(fresh).toEqual({ records: ["first"], handles: [expect.any(String)] });
  expect(typeof fresh === "object" && fresh.handles).not.toEqual([handle.actionId]);
});
