import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as privateFiles from "../../../../packages/runtime/src/storage/private-files.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { openSessionViewStore } from "../../../../packages/runtime/src/storage/session-views.ts";

vi.mock(import("../../../../packages/runtime/src/storage/private-files.ts"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readPrivateJson: vi.fn<typeof actual.readPrivateJson>(actual.readPrivateJson),
  };
});

it("direct recorded view reads preserve scope and existing records", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-direct-view-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  try {
    const store = openSessionViewStore({ stateDirectory, workspaceDirectory });
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
    const scope = { identity, clientId: "private-user", submissionId: "request" };
    await journal.admit({ scope, payload: { text: "request" } });
    const submission = await journal.readSubmission(scope);
    if (!submission) throw new Error("missing admission");
    expect(
      store.saveSessionView({
        ...scope,
        profileId: "stored-profile",
        sequence: submission.admissionSequence,
        status: "completed",
        text: "legacy text",
        journal: submission,
      }),
    ).toBe("saved");
    const directory = join(stateDirectory, "session-views");
    const file = readdirSync(directory).find((name) => name.endsWith(".json"));
    if (!file) throw new Error("missing saved view");
    const path = join(directory, file);
    const original = readFileSync(path, "utf8");
    expect(store.readSessionView(identity, scope.clientId, scope.submissionId)).toMatchObject({
      profileId: "stored-profile",
      sequence: submission.admissionSequence,
    });
    expect(
      store.readSessionView(
        { ...identity, sessionId: "other" },
        scope.clientId,
        scope.submissionId,
      ),
    ).toBeUndefined();
    expect(store.readSessionView(identity, "other-client", scope.submissionId)).toBeUndefined();
    expect(store.readSessionView(identity, scope.clientId, "other-request")).toBeUndefined();
    expect(readFileSync(path, "utf8")).toBe(original);
    for (const changed of [
      { ...JSON.parse(original), clientId: "foreign" },
      { ...JSON.parse(original), submissionId: "foreign" },
      { ...JSON.parse(original), identity: { ...identity, historyId: "foreign" } },
      { ...JSON.parse(original), profileId: "" },
    ]) {
      writeFileSync(path, JSON.stringify(changed), { mode: 0o600 });
      expect(() => store.readSessionView(identity, scope.clientId, scope.submissionId)).toThrow(
        /saved session view/u,
      );
    }
    writeFileSync(path, "{broken", { mode: 0o600 });
    expect(() => store.readSessionView(identity, scope.clientId, scope.submissionId)).toThrow(
      /JSON/u,
    );
    writeFileSync(path, original, { mode: 0o600 });
    expect(store.loadSessionView(identity)).toEqual([
      store.readSessionView(identity, scope.clientId, scope.submissionId),
    ]);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("portable history is bounded, session-scoped and rejects executable or foreign data", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-contribution-history-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  try {
    const store = openSessionViewStore({ stateDirectory, workspaceDirectory });
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
    const input = {
      deliveryId: "delivery",
      profileId: "profile",
      pluginOrigin: "fixture",
      pluginId: "plugin",
      packageDigest: "digest",
      packageVersion: "1.0.0",
      generation: "generation",
      configRevision: "config",
      operationId: null,
      runId: null,
      content: "Readable notice",
    };
    for (let index = 0; index < 34; index++)
      store.saveContribution(identity, { ...input, deliveryId: `delivery-${index}` });
    const reopened = openSessionViewStore({ stateDirectory, workspaceDirectory });
    const history = reopened.loadContributions(identity);
    expect(history).toHaveLength(32);
    expect(history[0]?.deliveryId).toBe("delivery-2");
    expect(history.at(-1)).toEqual({ ...input, deliveryId: "delivery-33" });
    expect(reopened.loadContributions({ ...identity, sessionId: "other" })).toEqual([]);
    expect(reopened.loadSessionView(identity)).toEqual([]);
    expect(() => store.saveContribution(identity, { ...input, content: "x".repeat(4097) })).toThrow(
      "saved contribution is malformed",
    );
    const executable = { ...input, actionId: "not-history" };
    expect(() => store.saveContribution(identity, executable)).toThrow(
      "saved contribution is malformed",
    );
    expect(reopened.loadContributions(identity)).toEqual(history);
    const directory = join(stateDirectory, "session-views");
    const file = readdirSync(directory).find((name) => name.endsWith("-contributions.json"));
    if (!file) throw new Error("missing contribution history");
    const path = join(directory, file);
    const raw = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(
      path,
      JSON.stringify({ ...raw, identity: { ...identity, sessionId: "foreign" } }),
    );
    expect(reopened.loadContributions(identity)).toEqual([]);
    writeFileSync(
      path,
      JSON.stringify({ ...raw, contributions: [...raw.contributions, { actionId: "foreign" }] }),
    );
    expect(reopened.loadContributions(identity)).toEqual([]);
    writeFileSync(
      path,
      JSON.stringify({ ...raw, contributions: [input, { actionId: "foreign" }] }),
    );
    expect(reopened.loadContributions(identity)).toEqual([input]);
    writeFileSync(path, "{invalid");
    expect(reopened.loadContributions(identity)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("a republished panel replaces its saved line, other views and distinct notices stay", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-contribution-supersede-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  try {
    const store = openSessionViewStore({ stateDirectory, workspaceDirectory });
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
    const base = {
      profileId: "profile",
      pluginOrigin: "fixture",
      packageDigest: "digest",
      packageVersion: "1.0.0",
      generation: "generation",
      configRevision: "config",
      operationId: null,
      runId: null,
    };
    const save = (deliveryId: string, pluginId: string, content: string, viewId?: string) =>
      store.saveContribution(identity, {
        ...base,
        deliveryId,
        pluginId,
        content,
        ...(viewId === undefined ? { kind: "notice" as const } : { viewId }),
      });
    // Saved before views were tracked: the same words from the same package are the same panel.
    store.saveContribution(identity, {
      ...base,
      deliveryId: "legacy",
      pluginId: "goal",
      content: "No goal.",
    });
    for (let index = 0; index < 7; index++) save(`goal-${index}`, "goal", "No goal.", "progress");
    save("other", "goal", "Other view", "summary");
    save("notice-1", "goal", "Heads up");
    save("notice-2", "goal", "Heads up");
    save("notice-3", "goal", "Another heads up");
    save("elsewhere", "memory", "No goal.", "progress");
    // A panel saying the same words as a notice leaves the notice alone.
    save("panel-same-words", "goal", "Heads up", "alert");
    expect(store.loadContributions(identity).map((item) => item.deliveryId)).toEqual([
      "goal-6",
      "other",
      "notice-2",
      "notice-3",
      "elsewhere",
      "panel-same-words",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("a continuation marker keeps its title through save and load, and unknown titles are dropped", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-marker-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  try {
    const store = openSessionViewStore({ stateDirectory, workspaceDirectory });
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
    const base = { profileId: "profile", submissionId: "turn", replaced: 0 };
    store.saveMarker(identity, { ...base, id: "compaction-1", summary: "summary", replaced: 4 });
    store.saveMarker(identity, {
      ...base,
      id: "continued-1",
      summary: "continued by Hooks: tests failed",
      title: "continuation",
    });
    expect(store.loadMarkers(identity)).toEqual([
      { ...base, id: "compaction-1", summary: "summary", replaced: 4 },
      {
        ...base,
        id: "continued-1",
        summary: "continued by Hooks: tests failed",
        title: "continuation",
      },
    ]);
    expect(() =>
      store.saveMarker(identity, { ...base, id: "x", summary: "s", title: "other" as never }),
    ).toThrow(TypeError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("loading a session's views reads only its own files and still refuses an unsafe folder", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-view-listing-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  try {
    const store = openSessionViewStore({ stateDirectory, workspaceDirectory });
    const mine = { runtimeId: "runtime", historyId: "history", sessionId: "mine" };
    const other = { ...mine, sessionId: "other" };
    const contribution = {
      deliveryId: "delivery",
      profileId: "profile",
      pluginOrigin: "fixture",
      pluginId: "plugin",
      packageDigest: "digest",
      packageVersion: "1.0.0",
      generation: "generation",
      configRevision: "config",
      operationId: null,
      runId: null,
      content: "Readable notice",
    };
    // Contribution files carry the session digest that also prefixes the session's view files.
    const directory = join(stateDirectory, "session-views");
    const sessionOf = (identity: typeof mine) => {
      const before = new Set(readdirSync(directory));
      store.saveContribution(identity, contribution);
      const name = readdirSync(directory).find((entry) => !before.has(entry)) ?? "";
      return name.replace(/-contributions\.json$/u, "");
    };
    const mineSession = sessionOf(mine);
    const otherSession = sessionOf(other);
    expect(mineSession).toMatch(/^[a-f0-9]{64}$/u);
    expect(otherSession).toMatch(/^[a-f0-9]{64}$/u);
    expect(store.loadSessionView(mine)).toEqual([]);

    // Another session's unreadable view is not this session's to read.
    const otherView = join(directory, `${otherSession}.${"b".repeat(64)}.json`);
    writeFileSync(otherView, "{broken", { mode: 0o600 });
    expect(store.loadSessionView(mine)).toEqual([]);
    expect(() => store.loadSessionView(other)).toThrow(/JSON/u);

    // A corrupt file named as this session's view is never skipped.
    const ownView = join(directory, `${mineSession}.${"c".repeat(64)}.json`);
    writeFileSync(ownView, "{broken", { mode: 0o600 });
    expect(() => store.loadSessionView(mine)).toThrow(/JSON/u);
    rmSync(ownView);
    expect(store.loadSessionView(mine)).toEqual([]);

    // Unsafe entries anywhere in the folder still refuse every load.
    chmodSync(otherView, 0o644);
    expect(() => store.loadSessionView(mine)).toThrow(/mode 0600/u);
    rmSync(otherView);
    symlinkSync(join(directory, `${otherSession}-contributions.json`), otherView);
    expect(() => store.loadSessionView(mine)).toThrow(/cannot contain symlinks/u);
    rmSync(otherView);
    expect(store.loadSessionView(mine)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("loading a session again reads only the view files that changed", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-view-reload-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  try {
    const store = openSessionViewStore({ stateDirectory, workspaceDirectory });
    const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
    const save = async (submissionId: string, text: string) => {
      const scope = { identity, clientId: "private-user", submissionId };
      await journal.admit({ scope, payload: { text } });
      const submission = await journal.readSubmission(scope);
      if (!submission) throw new Error("missing admission");
      store.saveSessionView({
        ...scope,
        profileId: "profile",
        sequence: submission.admissionSequence,
        status: "completed",
        text,
        journal: submission,
      });
    };
    await save("one", "first");
    await save("two", "second");
    const directory = join(stateDirectory, "session-views");
    const texts = () => store.loadSessionView(identity).map((view) => view.text);
    expect(texts()).toEqual(["first", "second"]);
    const reads = vi.mocked(privateFiles.readPrivateJson);
    reads.mockClear();
    expect(texts()).toEqual(["first", "second"]);
    expect(reads).not.toHaveBeenCalled();
    // Another writer changes one file, and another removes it.
    const file = readdirSync(directory)
      .map((name) => join(directory, name))
      .find((path) => readFileSync(path, "utf8").includes('"first"'));
    if (!file) throw new Error("missing saved view");
    writeFileSync(file, readFileSync(file, "utf8").replace('"first"', '"rewritten"'), {
      mode: 0o600,
    });
    expect(texts()).toEqual(["rewritten", "second"]);
    expect(reads.mock.calls.map(([path]) => path)).toEqual([file]);
    rmSync(file);
    expect(texts()).toEqual(["second"]);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

const identityOf = (index: number) => ({
  runtimeId: "runtime",
  historyId: "history",
  sessionId: `session-${index}`,
});

it("loading many sessions does not keep every one of them in memory", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-view-bound-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory);
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  try {
    const store = openSessionViewStore({ stateDirectory, workspaceDirectory });
    for (let index = 0; index < 20; index += 1) {
      const scope = { identity: identityOf(index), clientId: "private-user", submissionId: "one" };
      await journal.admit({ scope, payload: { text: "hello" } });
      const submission = await journal.readSubmission(scope);
      if (!submission) throw new Error("missing admission");
      store.saveSessionView({
        ...scope,
        profileId: "profile",
        sequence: submission.admissionSequence,
        status: "completed",
        text: `reply ${index}`,
        journal: submission,
      });
      store.loadSessionView(scope.identity);
    }
    const reads = vi.mocked(privateFiles.readPrivateJson);
    reads.mockClear();
    expect(store.loadSessionView(identityOf(19)).map((view) => view.text)).toEqual(["reply 19"]);
    expect(reads).not.toHaveBeenCalled();
    expect(store.loadSessionView(identityOf(0)).map((view) => view.text)).toEqual(["reply 0"]);
    expect(reads).toHaveBeenCalledTimes(1);
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});
