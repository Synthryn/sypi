import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { CommitConsumer, type Request } from "../src/commit.ts";
import { configure } from "../src/config.ts";
import { operate, parseSelection, readFileDiff, selectionPatch } from "../src/staging.ts";
import { makeRepo, sh, write, type TestRepo } from "../../../tests/helpers/git-repo.ts";

const ORIGINAL = Array.from({ length: 10 }, (_, at) => `l${at + 1}`);
/** One hunk with five changed lines: -l2 (1) +L2 (2) +new5 (3) -l9 (4) +L9 (5). */
const EDITED = ["l1", "L2", "l3", "l4", "l5", "new5", "l6", "l7", "l8", "L9", "l10"];
const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

let repo: TestRepo;
beforeEach(() => {
  repo = makeRepo();
  write(repo.root, "n.txt", text(ORIGINAL));
  sh(repo.root, "add", ".");
  sh(repo.root, "commit", "-q", "-m", "chore: add n");
  write(repo.root, "n.txt", text(EDITED));
});
afterEach(() => {
  configure(null);
  repo.remove();
});

const entry = { path: "n.txt", index: " ", worktree: "M", conflicted: false };
const changed = (diff: string) => diff.split("\n").filter((line) => /^[+-]([^+-]|$)/u.test(line));
const cached = () => changed(sh(repo.root, "diff", "--cached", "--no-color"));
const content = () => readFileSync(join(repo.root, "n.txt"), "utf8");

describe("staging by hunk and line", () => {
  it("stages exactly the selected lines and leaves the working tree alone", async () => {
    const file = await readFileDiff(repo.root, entry, "unstaged");
    expect(file.hunks).toHaveLength(1);
    expect(file.hunks[0]?.changed).toBe(5);
    await operate(repo.root, file, "stage", 0, parseSelection("2-3", 5));
    expect(cached()).toEqual(["+L2", "+new5"]);
    expect(content()).toBe(text(EDITED));
    expect(changed(sh(repo.root, "diff", "--no-color"))).toEqual(["-l2", "-l9", "+L9"]);
  });

  it("unstages a hunk", async () => {
    sh(repo.root, "add", "n.txt");
    expect(cached()).toHaveLength(5);
    const staged = await readFileDiff(repo.root, entry, "staged");
    await operate(repo.root, staged, "unstage", 0, undefined);
    expect(cached()).toEqual([]);
    expect(content()).toBe(text(EDITED));
  });

  it("unstages only selected lines of a staged hunk", async () => {
    sh(repo.root, "add", "n.txt");
    const staged = await readFileDiff(repo.root, entry, "staged");
    await operate(repo.root, staged, "unstage", 0, parseSelection("3", 5));
    expect(cached()).toEqual(["-l2", "+L2", "-l9", "+L9"]);
  });

  it("discards only the selected lines of the working tree and never touches the index", async () => {
    const file = await readFileDiff(repo.root, entry, "unstaged");
    await operate(repo.root, file, "discard", 0, parseSelection("3", 5));
    expect(content()).toBe(text(EDITED.filter((line) => line !== "new5")));
    expect(cached()).toEqual([]);
  });

  it("discards a removed line by putting it back", async () => {
    const file = await readFileDiff(repo.root, entry, "unstaged");
    await operate(repo.root, file, "discard", 0, parseSelection("4", 5));
    expect(content()).toBe(
      text(["l1", "L2", "l3", "l4", "l5", "new5", "l6", "l7", "l8", "l9", "L9", "l10"]),
    );
  });

  it("keeps a CRLF file's line ends when staging and discarding under autocrlf", async () => {
    sh(repo.root, "config", "core.autocrlf", "true");
    const crlf = (lines: readonly string[]) => text(lines).replaceAll("\n", "\r\n");
    write(repo.root, "n.txt", crlf(EDITED));
    await operate(
      repo.root,
      await readFileDiff(repo.root, entry, "unstaged"),
      "stage",
      0,
      parseSelection("3", 5),
    );
    expect(content()).toBe(crlf(EDITED));
    const rest = await readFileDiff(repo.root, entry, "unstaged");
    await operate(repo.root, rest, "discard", 0, undefined);
    // The first hunk is `l2`; the second, `L9`, stays.
    expect(content()).toBe(
      crlf(["l1", "l2", "l3", "l4", "l5", "new5", "l6", "l7", "l8", "L9", "l10"]),
    );
    expect(sh(repo.root, "show", ":n.txt")).not.toContain("\r");
  });

  it("refuses a selection outside the hunk and an empty one", async () => {
    expect(() => parseSelection("6", 5)).toThrow(/not a changed line/u);
    expect(() => parseSelection("3-2", 5)).toThrow(/not a changed line/u);
    expect(parseSelection(" 1-2, 5 ", 5)).toEqual(new Set([1, 2, 5]));
    const file = await readFileDiff(repo.root, entry, "unstaged");
    expect(() => selectionPatch(file, 0, new Set(), false)).toThrow(/at least one/u);
    expect(selectionPatch(file, 0, new Set([2]), false)).toContain("+L2");
  });

  it("moves new files as a whole and refuses to discard them", async () => {
    write(repo.root, "fresh.txt", "x\n");
    const fresh = await readFileDiff(
      repo.root,
      { path: "fresh.txt", index: "?", worktree: "?", conflicted: false },
      "unstaged",
    );
    expect(fresh.whole).toBe(true);
    await expect(operate(repo.root, fresh, "discard", 0, undefined)).rejects.toThrow(
      /not discarded/u,
    );
    expect(readFileSync(join(repo.root, "fresh.txt"), "utf8")).toBe("x\n");
    await operate(repo.root, fresh, "stage", 0, undefined);
    expect(sh(repo.root, "diff", "--cached", "--name-only").trim()).toBe("fresh.txt");
    const staged = await readFileDiff(
      repo.root,
      { path: "fresh.txt", index: "A", worktree: " ", conflicted: false },
      "staged",
    );
    await operate(repo.root, staged, "unstage", 0, undefined);
    expect(sh(repo.root, "diff", "--cached", "--name-only").trim()).toBe("");
  });
});

interface Shown {
  nodes: Item[];
}
interface Item {
  kind: string;
  nodeId: string;
  value?: string;
  options?: { id: string }[];
  children?: Item[];
}

function harness(reply: () => string) {
  const effects: { kind: string; role?: string }[] = [];
  let shown: Shown | undefined;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit") {
      const effect = params["effect"] as {
        kind: string;
        role?: string;
        delivery?: { view: { root: { children: Item[] } } };
      };
      effects.push({ kind: effect.kind, ...(effect.role ? { role: effect.role } : {}) });
      if (effect.delivery)
        shown = {
          nodes: effect.delivery.view.root.children.flatMap((node) =>
            node.nodeId === "review" ? (node.children ?? []) : [node],
          ),
        };
      return { actionId: effect.kind, actionRevision: 1, remainingMs: 1000 };
    }
    if (method === "host.effect.execute")
      return {
        status: "completed",
        value:
          params["actionId"] === "presentation.publish" ? { revision: "r2" } : { text: reply() },
      };
    throw new Error(`unexpected ${method}`);
  }) as unknown as Request;
  const scope = {
    operationId: "op",
    runId: "run",
    runtimeId: "rt",
    historyId: "h",
    sessionId: "s",
    profileId: "p",
    generation: 1,
    configRevision: "c",
  } as unknown as PluginHostScope;
  const instance = {
    instanceId: "i",
    profileId: "p",
    generation: 1,
    package: { id: "git" },
  } as unknown as PluginHostInstance;
  const consumer = new CommitConsumer(
    instance,
    request,
    { registrationId: "reg", revision: "r1" },
    repo.root,
  );
  const act = (nodeId: string, value: unknown) =>
    consumer.action({
      instanceId: "i",
      invocationId: "inv",
      occurrenceId: "occ",
      scope,
      nodeId,
      value,
    } as never);
  return { consumer, scope, effects, act, view: () => shown?.nodes ?? [] };
}

const JSON_MESSAGE = (type: string, subject: string, scope: string | null = null) =>
  JSON.stringify({ type, scope, subject, body: "" });

describe("the staging screen", () => {
  it("opens from the git page, stages chosen lines, and shows a generated message for edit before committing", async () => {
    const fake = harness(() => JSON_MESSAGE("fix", "rewrite two lines"));
    await fake.consumer.command("occ", fake.scope);
    expect(fake.view().some((node) => node.nodeId === "staging")).toBe(true);

    await fake.act("staging", { kind: "press" });
    const open = fake.view();
    expect(open.map((node) => node.kind)).toContain("diff");
    // The keyboard lands on the first button or field of the new screen: it must be at the top, not the commit box.
    expect(open.find((node) => node.kind === "button" || node.kind === "input")?.nodeId).toBe(
      "back",
    );
    expect(open.find((node) => node.nodeId === "view")?.options?.map((o) => o.id)).toEqual([
      "split",
      "inline",
      "hunks",
    ]);

    await fake.act("a0", { kind: "choice", optionId: "pick" });
    await fake.act("l0", { kind: "input", text: "2-3" });
    await fake.act("a0", { kind: "choice", optionId: "apply" });
    expect(cached()).toEqual(["+L2", "+new5"]);

    // Empty message: the commit model writes one and nothing is committed yet.
    const before = sh(repo.root, "rev-parse", "HEAD");
    await fake.act("commit", { kind: "press" });
    expect(sh(repo.root, "rev-parse", "HEAD")).toBe(before);
    expect(fake.effects.some((e) => e.kind === "model.background" && e.role === "commit")).toBe(
      true,
    );
    expect(fake.view().find((node) => node.nodeId === "message")?.value).toBe(
      "fix: rewrite two lines",
    );

    await fake.act("message", { kind: "input", text: "fix: edited by hand" });
    await fake.act("commit", { kind: "press" });
    expect(sh(repo.root, "log", "-1", "--format=%s").trim()).toBe("fix: edited by hand");
    expect(cached()).toEqual([]);
  });

  it("commits the generated message when it is left unedited", async () => {
    const fake = harness(() => JSON_MESSAGE("feat", "add new5", "n"));
    await fake.consumer.command("occ", fake.scope);
    await fake.act("staging", { kind: "press" });
    await fake.act("a0", { kind: "choice", optionId: "apply" });
    await fake.act("commit", { kind: "press" });
    await fake.act("commit", { kind: "press" });
    expect(sh(repo.root, "log", "-1", "--format=%s").trim()).toBe("feat(n): add new5");
  });

  it("discard asks first and changes only the selected lines once confirmed", async () => {
    const fake = harness(() => "{}");
    await fake.consumer.command("occ", fake.scope);
    await fake.act("staging", { kind: "press" });
    await fake.act("a0", { kind: "choice", optionId: "pick" });
    await fake.act("l0", { kind: "input", text: "3" });
    await fake.act("a0", { kind: "choice", optionId: "discard" });
    expect(content()).toBe(text(EDITED));
    expect(fake.view().map((node) => node.nodeId)).toContain("confirm");
    await fake.act("keep", { kind: "press" });
    expect(content()).toBe(text(EDITED));
    expect(fake.view().map((node) => node.nodeId)).not.toContain("confirm");

    await fake.act("a0", { kind: "choice", optionId: "discard" });
    await fake.act("confirm", { kind: "press" });
    expect(content()).toBe(text(EDITED.filter((line) => line !== "new5")));
  });

  it("refuses to apply a hunk that changed after it was shown", async () => {
    const fake = harness(() => "{}");
    await fake.consumer.command("occ", fake.scope);
    await fake.act("staging", { kind: "press" });
    write(repo.root, "n.txt", text([...EDITED, "late"]));
    await fake.act("a0", { kind: "choice", optionId: "apply" });
    expect(cached()).toEqual([]);
    await fake.act("a0", { kind: "choice", optionId: "apply" });
    expect(cached()).toContain("+late");
  });
});
