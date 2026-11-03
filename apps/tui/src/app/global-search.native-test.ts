import assert from "node:assert/strict";
import test from "node:test";
import { testRender } from "@sytui/testing";
import {
  attachInput,
  createControllerSource,
  createInputAttachment,
  type UIActionContext,
} from "sytui";
import { createStateSource } from "../presentation/state-source.ts";
import { Input, Stack, TextInputController, dispatchControllerAction } from "sytui/ui";
import { collectSceneNodeIds } from "@sytui/jsx";
import { createGlobalSearch, type GlobalSearchContext } from "./global-search.tsx";
import type { RuntimeTranscriptEntry } from "../shell/shell.tsx";

void test("scoped profile search never queries unavailable categories or stale destinations", async () => {
  let context: GlobalSearchContext = {
    connectionId: "connection-1",
    profileId: "profile-0",
    uiGeneration: "generation-1",
    connected: true,
  };
  let profiles = Array.from({ length: 12 }, (_, index) => ({
    id: `profile-${index}`,
    label: `Workspace ${index}`,
    revision: "1",
  }));
  let reads = 0;
  const selections: string[] = [];
  const search = createGlobalSearch({
    peer: {
      listProfiles: () => {
        reads++;
        return profiles;
      },
    },
    getContext: () => context,
    onSelectProfile: (id, selectedContext) => {
      assert.deepEqual(selectedContext, context);
      selections.push(id);
    },
  });
  const draft = new TextInputController();
  const draftAttachment = createInputAttachment(draft);
  let draftNodeIds: ReadonlySet<string> = new Set();
  const host = createStateSource({
    initialState: 0,
    render: (_revision, renderContext) => {
      const draftInput = attachInput(
        Input({ label: "Message draft", controller: draft }),
        draftAttachment,
      );
      draftNodeIds = collectSceneNodeIds(draftInput);
      return Stack({
        direction: "column",
        children: [draftInput, search.source.render(search.source.getSnapshot(), renderContext)],
      });
    },
  });
  const unsubscribe = search.source.subscribe(() => host.updateState((revision) => revision + 1));
  const source = createControllerSource({ source: host, controllers: { draft } });
  const searchInputAction = search.actions["input.focus"];
  search.actions["input.focus"] = (input) => {
    assert.ok(input);
    if (search.handlesInputAction(input)) return searchInputAction?.(input);
    assert.equal(draftNodeIds.has(input.nodeId), true);
    const result = dispatchControllerAction(draft, input);
    assert.equal(result.ok, true);
  };
  const renderer = testRender(source, {
    viewport: { columns: 80, rows: 32 },
    actions: search.actions,
  });
  const click = async (role: "button" | "textbox" | "listitem", name: string) => {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
      true,
    );
    await renderer.user.idle();
  };
  const retainedResult = () => {
    const command = Object.keys(search.actions).find((key) =>
      key.startsWith("global-search.result."),
    );
    assert.ok(command);
    const action = search.actions[command];
    assert.ok(action);
    return action;
  };
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(reads, 0);
    await click("textbox", "Message draft");
    assert.equal((await renderer.user.text("keep my draft")).ok, true);
    await renderer.user.idle();
    assert.equal(draft.snapshot.value, "keep my draft");
    const draftNodeId = renderer.screen.getByRole("textbox", { name: "Message draft" }).node?.id;
    assert.ok(draftNodeId);
    await click("button", "Search");
    assert.ok(reads > 0);
    assert.equal(renderer.screen.queryByRole("listitem", { name: "Workspace 11" }), null);
    await click("textbox", "Scoped search");
    assert.equal(search.isOpen(), true);
    assert.equal((await renderer.user.text("@profiles profile-11")).ok, true);
    await renderer.user.idle();
    const scopedQuery = renderer.screen.getByRole("textbox", { name: "Scoped search" });
    const queryEvidence = JSON.stringify({
      queryValue: scopedQuery.node?.value,
      focusedQuery: renderer.screen.queryFocused() === scopedQuery.node?.id,
      visibleText: renderer.screen.captureText().slice(0, 2048),
    });
    assert.equal(scopedQuery.node?.value, "@profiles profile-11", queryEvidence);
    assert.ok(renderer.screen.queryByRole("listitem", { name: "Workspace 11" }), queryEvidence);
    await click("listitem", "Workspace 11");
    assert.deepEqual(selections, ["profile-11"]);
    assert.equal(draft.snapshot.value, "keep my draft");

    await click("button", "Search");
    await click("listitem", "Workspace 0");
    // Pointer activation closes the palette; keyboard must independently reach the same destination.
    await click("button", "Search");
    await click("textbox", "Scoped search");
    assert.equal((await renderer.user.keyboard({ key: "Tab" })).ok, true);
    const nextCommand = Object.keys(search.actions).find(
      (key) => key.startsWith("global-search.navigation.") && key.endsWith(".next"),
    );
    assert.ok(nextCommand);
    const nextAction = search.actions[nextCommand];
    assert.ok(nextAction);
    let nativeNavigation: UIActionContext | undefined;
    search.actions[nextCommand] = (input) => {
      nativeNavigation = input;
      return nextAction(input);
    };
    for (let index = 0; index < 11; index++) {
      assert.equal((await renderer.user.keyboard({ key: "ArrowDown" })).ok, true);
      await renderer.user.idle();
      if (index === 0) {
        assert.ok(nativeNavigation);
        assert.equal(
          renderer.screen.getByRole("list", { name: "Global search results" }).node?.value,
          "Workspace 1",
        );
        await nextAction({ ...nativeNavigation, nodeId: draftNodeId });
        await nextAction({ ...nativeNavigation, inputRoute: "programmatic" });
        await renderer.user.idle();
        assert.equal(
          renderer.screen.getByRole("list", { name: "Global search results" }).node?.value,
          "Workspace 1",
        );
      }
    }
    assert.ok(renderer.screen.getByRole("listitem", { name: "Workspace 11" }));
    assert.equal((await renderer.user.keyboard({ key: "Enter" })).ok, true);
    await renderer.user.idle();
    assert.equal(selections.at(-1), "profile-11");

    await click("button", "Search");
    assert.ok(nativeNavigation);
    await nextAction(nativeNavigation);
    await renderer.user.idle();
    assert.equal(
      renderer.screen.getByRole("list", { name: "Global search results" }).node?.value,
      "Workspace 0",
    );
    const beforeUnavailable = reads;
    for (const category of ["sessions", "settings", "commands"]) {
      await click("button", `@${category}`);
      assert.match(
        renderer.screen.captureText(),
        new RegExp(`@${category} search unavailable`, "u"),
      );
    }
    assert.equal(reads, beforeUnavailable);
    const selectedCount = selections.length;
    await click("button", "@profiles");
    const removed = retainedResult();
    profiles = profiles.filter((profile) => profile.id !== "profile-0");
    await Promise.resolve(removed());
    assert.equal(selections.length, selectedCount);

    const generationStale = retainedResult();
    context = { ...context, uiGeneration: "generation-2" };
    await Promise.resolve(generationStale());
    search.updateContext();
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    await click("button", "Search");
    const closed = retainedResult();
    await click("button", "Close search");
    await Promise.resolve(closed());
    await click("button", "Search");
    const disconnected = retainedResult();
    context = { ...context, connected: false };
    await Promise.resolve(disconnected());
    search.updateContext();
    await renderer.user.idle();
    context = { ...context, connected: true, connectionId: "connection-2" };
    await click("button", "Search");
    const profileStale = retainedResult();
    context = { ...context, profileId: "profile-2" };
    await Promise.resolve(profileStale());
    search.updateContext();
    await renderer.user.idle();
    await click("button", "Search");
    assert.equal((await renderer.user.keyboard({ key: "Escape" })).ok, true);
    await renderer.user.idle();
    assert.equal(
      renderer.screen.queryFocused(),
      renderer.screen.getByRole("button", { name: "Search" }).node?.id,
    );
    await click("button", "Search");
    const disposed = retainedResult();
    search.dispose();
    await Promise.resolve(disposed());
    assert.equal(selections.length, selectedCount);
    assert.equal(draft.snapshot.value, "keep my draft");
  } finally {
    unsubscribe();
    assert.equal(renderer.dispose().ok, true);
    search.dispose();
    source.dispose();
    draft.dispose();
  }
});

void test("navigation command search is lazy and rejects replaced or unavailable handlers", async () => {
  let context: GlobalSearchContext = {
    connectionId: "navigation",
    profileId: "work",
    uiGeneration: "1",
    connected: true,
  };
  let profileReads = 0;
  let commandReads = 0;
  const selected: string[] = [];
  const first = () => {
    selected.push("profiles");
  };
  let navigate = first;
  let available = true;
  const search = createGlobalSearch({
    peer: {
      listProfiles: () => {
        profileReads++;
        return [];
      },
    },
    getContext: () => context,
    onSelectProfile: () => {
      throw new Error("Commands must not select a profile");
    },
    getNavigationCommands: () => {
      commandReads++;
      return [
        {
          id: "workspace.profiles",
          label: "Profiles",
          owner: "SyPi workspace",
          available,
          navigate,
        },
      ];
    },
  });
  const renderer = testRender(search.source, {
    viewport: { columns: 80, rows: 32 },
    actions: search.actions,
  });
  const click = async (role: "button" | "textbox" | "listitem", name: string) => {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
      true,
    );
    await renderer.user.idle();
  };
  const retained = () => {
    const id = Object.keys(search.actions).find((candidateId) =>
      candidateId.startsWith("global-search.result."),
    );
    assert.ok(id);
    const action = search.actions[id];
    assert.ok(action);
    return action;
  };
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(commandReads, 0);
    await click("button", "Search");
    assert.equal(commandReads, 0);
    const beforeCommands = profileReads;
    await click("button", "@commands");
    assert.equal(profileReads, beforeCommands);
    assert.ok(renderer.screen.getByRole("listitem", { name: "Profiles" }));
    assert.match(renderer.screen.captureText(), /SyPi workspace/u);
    const replaced = retained();
    navigate = () => {
      selected.push("replacement");
    };
    await replaced();
    await renderer.user.idle();
    assert.deepEqual(selected, []);
    const disabled = retained();
    available = false;
    await disabled();
    await renderer.user.idle();
    assert.match(renderer.screen.captureText(), /No matching available commands/u);
    assert.deepEqual(selected, []);
    available = true;
    await click("button", "@commands");
    await click("textbox", "Scoped search");
    assert.equal((await renderer.user.text("workspace.profiles")).ok, true);
    await renderer.user.idle();
    assert.ok(renderer.screen.getByRole("listitem", { name: "Profiles" }));
    await click("listitem", "Profiles");
    assert.deepEqual(selected, ["replacement"]);
    assert.equal(profileReads, beforeCommands);
    await click("button", "Search");
    await click("button", "@commands");
    const closed = retained();
    await click("button", "Close search");
    await closed();
    await click("button", "Search");
    await click("button", "@commands");
    const stale = retained();
    context = { ...context, uiGeneration: "2" };
    await stale();
    search.updateContext();
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    assert.deepEqual(selected, ["replacement"]);
  } finally {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      search.dispose();
    }
  }
});

void test("scoped settings search selects only current available metadata", async () => {
  let context: GlobalSearchContext = {
    connectionId: "settings",
    profileId: "work",
    uiGeneration: "1",
    connected: true,
  };
  let settingsReads = 0;
  let profileReads = 0;
  let available = true;
  const selected: string[] = [];
  let navigate = () => {
    selected.push("original");
  };
  const search = createGlobalSearch({
    peer: {
      listProfiles: () => {
        profileReads++;
        return [];
      },
    },
    getContext: () => context,
    onSelectProfile: () => {
      throw new Error("Settings must not select a profile");
    },
    getSettingsFields: () => {
      settingsReads++;
      return [
        { id: "appearance.spacing", label: "Spacing", section: "Appearance", available, navigate },
      ];
    },
    onSelectSetting: (destination, selectedContext) => {
      assert.deepEqual(selectedContext, context);
      return destination();
    },
  });
  const renderer = testRender(search.source, {
    viewport: { columns: 80, rows: 32 },
    actions: search.actions,
  });
  const click = async (role: "button" | "textbox" | "listitem", name: string) => {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
      true,
    );
    await renderer.user.idle();
  };
  const retained = () => {
    const id = Object.keys(search.actions).find((key) => key.startsWith("global-search.result."));
    assert.ok(id);
    const action = search.actions[id];
    assert.ok(action);
    return action;
  };
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    assert.equal(settingsReads, 0);
    await click("button", "Search");
    assert.equal(settingsReads, 0);
    const beforeSettings = profileReads;
    await click("button", "@settings");
    await click("textbox", "Scoped search");
    assert.equal((await renderer.user.text("appearance.spacing")).ok, true);
    await renderer.user.idle();
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Scoped search" }).node?.value,
      "@settings appearance.spacing",
    );
    assert.match(renderer.screen.captureText(), /Show Appearance section/u);
    await click("listitem", "Spacing");
    assert.deepEqual(selected, ["original"]);
    assert.equal(profileReads, beforeSettings);

    await click("button", "Search");
    await click("button", "@settings");
    const replaced = retained();
    navigate = () => {
      selected.push("replacement");
    };
    await replaced();
    await renderer.user.idle();
    assert.deepEqual(selected, ["original"]);
    const unavailable = retained();
    available = false;
    await unavailable();
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("listitem", { name: "Spacing" }), null);
    assert.match(renderer.screen.captureText(), /No matching available settings/u);
    assert.deepEqual(selected, ["original"]);
    available = true;
    await click("button", "@settings");
    await click("listitem", "Spacing");
    assert.deepEqual(selected, ["original", "replacement"]);

    await click("button", "Search");
    await click("button", "@settings");
    const stale = retained();
    context = { ...context, uiGeneration: "2" };
    await stale();
    search.updateContext();
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    assert.deepEqual(selected, ["original", "replacement"]);
  } finally {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      search.dispose();
    }
  }
});

void test("captured search selects original assistant output without replay", async () => {
  let context: GlobalSearchContext = {
    connectionId: "captured",
    profileId: "work",
    uiGeneration: "1",
    connected: true,
  };
  const original: RuntimeTranscriptEntry = Object.freeze({
    id: "assistant-original",
    kind: "assistant",
    status: "completed",
    content: "needle in original assistant output",
  });
  let entries = Object.freeze<RuntimeTranscriptEntry[]>([
    { id: "tool-original", kind: "tool", status: "completed", content: "needle tool output" },
    {
      id: "reasoning-original",
      kind: "reasoning",
      status: "completed",
      content: "needle reasoning",
    },
    original,
  ]);
  let capturedReads = 0;
  let profileReads = 0;
  const selected: RuntimeTranscriptEntry[] = [];
  const search = createGlobalSearch({
    peer: {
      listProfiles: () => {
        profileReads++;
        return [];
      },
    },
    getContext: () => context,
    onSelectProfile: () => {
      throw new Error("Captured output must not select a profile");
    },
    getCapturedEntries: () => {
      capturedReads++;
      return entries;
    },
    onSelectCapturedEntry: (entry, selectedContext) => {
      assert.strictEqual(entry, original);
      assert.equal(entry.content, "needle in original assistant output");
      assert.deepEqual(selectedContext, context);
      selected.push(entry);
    },
  });
  const renderer = testRender(search.source, {
    viewport: { columns: 80, rows: 32 },
    actions: search.actions,
  });
  const click = async (role: "button" | "textbox" | "listitem", name: string) => {
    assert.equal(
      (await renderer.user.clickTarget(renderer.screen.getByRole(role, { name }))).ok,
      true,
    );
    await renderer.user.idle();
  };
  const findCaptured = async () => {
    const beforeReads = capturedReads;
    await click("button", "Search");
    const beforeProfiles = profileReads;
    await click("button", "@sessions");
    assert.equal(capturedReads, beforeReads);
    await click("button", "Search captured assistant entries");
    assert.equal(capturedReads, beforeReads);
    await click("textbox", "Scoped search");
    assert.equal((await renderer.user.text("needle")).ok, true);
    await renderer.user.idle();
    assert.equal(
      renderer.screen.getByRole("textbox", { name: "Scoped search" }).node?.value,
      "@sessions needle",
    );
    assert.ok(renderer.screen.getByRole("listitem", { name: "Captured entry 3" }));
    assert.equal(renderer.screen.queryByRole("listitem", { name: "Captured entry 1" }), null);
    assert.equal(renderer.screen.queryByRole("listitem", { name: "Captured entry 2" }), null);
    assert.equal(profileReads, beforeProfiles);
    const id = Object.keys(search.actions).find((key) => key.startsWith("global-search.result."));
    assert.ok(id);
    const action = search.actions[id];
    assert.ok(action);
    return action;
  };
  try {
    assert.equal(renderer.native.acknowledgement.accepted, true);
    const replaced = await findCaptured();
    entries = Object.freeze([...entries]);
    await replaced();
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    assert.deepEqual(selected, []);

    const disconnected = await findCaptured();
    context = { ...context, connected: false };
    await disconnected();
    search.updateContext();
    await renderer.user.idle();
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
    assert.deepEqual(selected, []);

    context = { ...context, connectionId: "captured-2", connected: true };
    const closed = await findCaptured();
    const capturedInput = entries;
    const beforeSelectProfiles = profileReads;
    await click("listitem", "Captured entry 3");
    await closed();
    assert.equal(selected.length, 1);
    assert.strictEqual(selected[0], original);
    assert.strictEqual(entries, capturedInput);
    assert.equal(profileReads, beforeSelectProfiles);
    assert.equal(renderer.screen.queryByRole("dialog", { name: "Global search" }), null);
  } finally {
    try {
      assert.equal(renderer.dispose().ok, true);
    } finally {
      search.dispose();
    }
  }
});
