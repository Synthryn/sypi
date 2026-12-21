import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  hostJsonFault,
  type PluginHostInstance,
  type PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-nodes.ts";
import { Consumer, type Request } from "../src/consumer.ts";
import type { Node } from "../src/panel.ts";
import { conflicted, sh, type TestRepo } from "./repo.ts";

const scope = {
  profileId: "profile",
  sessionId: "session",
  runtimeId: "runtime",
  historyId: "history",
  operationId: "operation",
  runId: "run",
  generation: "generation",
  configRevision: "config",
} as unknown as PluginHostScope;
const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "generation",
  package: { id: "merge-conflicts" },
} as unknown as PluginHostInstance;
const FILE = {
  base: "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n",
  main: "one\nmain2\nthree\nfour\nfive\nsix\nseven\nmain8\nnine\n",
  side: "one\nside2\nthree\nfour\nfive\nsix\nseven\nside8\nnine\n",
};

let repo: TestRepo;
let outcome: "completed" | "denied" = "completed";
let views: { root: Node; interactions: string[] }[] = [];
let writes: { path: string; oldText: string; newText: string; expectedDigest: string }[] = [];
afterEach(() => repo.remove());

/** Stands in for the host: publishes record the tree, an approved write does what the host does. */
function consumer(): Consumer {
  let admitted: { kind: string; [key: string]: unknown } = { kind: "" };
  let revision = 0;
  views = [];
  writes = [];
  outcome = "completed";
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.effect.admit") {
      admitted = params["effect"] as typeof admitted;
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (admitted.kind === "presentation.publish") {
      const view = (
        admitted as never as { delivery: { view: { root: Node; requiredInteractions: string[] } } }
      ).delivery.view;
      views.push({ root: view.root, interactions: view.requiredInteractions });
      return { status: "completed", value: { revision: `rev-${++revision}` } };
    }
    const write = admitted as unknown as (typeof writes)[number];
    if (outcome !== "completed") return { status: outcome, reason: "the user said no" };
    const file = join(repo.root, write.path);
    const text = readFileSync(file, "utf8");
    expect(createHash("sha256").update(text).digest("hex")).toBe(write.expectedDigest);
    writes.push(write);
    writeFileSync(
      file,
      text.replace(write.oldText, () => write.newText),
    );
    return { status: "completed", value: null };
  }) as unknown as Request;
  return new Consumer(instance, request, { registrationId: "view", revision: "rev-0" }, repo.root);
}

const press = (who: Consumer, nodeId: string) =>
  who.action({
    occurrenceId: "o",
    scope,
    nodeId,
    value: { kind: "press" },
    remainingMs: 1000,
  } as never);
const type = (who: Consumer, text: string) =>
  who.action({
    occurrenceId: "o",
    scope,
    nodeId: "edit",
    value: { kind: "input", text },
    remainingMs: 1000,
  } as never);
const walk = (node: Node): Node[] => [
  node,
  ...(node.kind === "group" ? node.children.flatMap(walk) : []),
];
const last = () => walk(views.at(-1)?.root as Node);
const ids = () => last().map((node) => node.nodeId);
const textOf = (id: string) =>
  (last().find((node) => node.nodeId === id) as { text: string } | undefined)?.text;
const labels = () =>
  last()
    .filter((node) => node.kind === "button")
    .map((node) => (node as { label: string }).label);
const read = (name: string) => readFileSync(join(repo.root, name), "utf8");

describe("the /conflicts panel", () => {
  it("lists the conflicted files with a way into each, in a tree the host accepts", async () => {
    repo = conflicted({ "app.ts": FILE, "lib/b.ts": FILE });
    const who = consumer();
    const reply = await who.invoke("o", scope, "conflicts", { arguments: { text: "" } }, 1000);
    expect(reply).toEqual({ status: "shown" });
    expect(textOf("status")).toBe(
      "Merge in progress: 2 files in conflict. Ours is your branch, theirs is the branch being merged in.",
    );
    expect(ids()).toContain("open:app.ts");
    expect(textOf("f0-meta")).toBe("both modified · 2 conflicts");
    const view = views.at(-1);
    expect(getPublicClientNodeInteractions(view?.root)).not.toBeNull();
    expect((view?.interactions ?? []).toSorted()).toEqual(["button", "group", "text"]);
  });

  it("says so when nothing is in conflict", async () => {
    repo = conflicted({ "app.ts": FILE });
    sh(repo.root, "merge", "--abort");
    await consumer().invoke("o", scope, "conflicts", {}, 1000);
    expect(textOf("status")).toMatch(/^No conflicts/u);
  });

  it("draws the open conflict as columns of ours and theirs with the labels, and resolves it on approval", async () => {
    repo = conflicted({ "app.ts": FILE });
    const who = consumer();
    await who.invoke("o", scope, "conflicts", {}, 1000);
    await press(who, "open:app.ts");
    const table = last().find((node) => node.kind === "table") as Extract<Node, { kind: "table" }>;
    expect(table.columns.map((column) => column.label)).toEqual(["Ours · HEAD", "Theirs · side"]);
    expect(table.rows).toEqual([["main2", "side2"]]);
    expect(textOf("where")).toBe("app.ts · conflict 1 of 2 · lines 2–6");
    expect(labels()).toEqual(
      expect.arrayContaining([
        "Take ours",
        "Take theirs",
        "Take both",
        "Both, theirs first",
        "Use edited text",
      ]),
    );
    expect((views.at(-1)?.interactions ?? []).toSorted()).toEqual([
      "button",
      "group",
      "input",
      "table",
      "text",
    ]);

    await press(who, "take:theirs");
    expect(writes).toHaveLength(1);
    expect(read("app.ts")).toContain("one\nside2\nthree");
    expect(textOf("notice")).toBe("Took theirs for conflict 1. 1 conflict left.");
    expect(textOf("where")).toBe("app.ts · conflict 1 of 1 · lines 8–12");

    await press(who, "take:both");
    expect(read("app.ts")).toBe("one\nside2\nthree\nfour\nfive\nsix\nseven\nmain8\nside8\nnine\n");
    expect(textOf("notice")).toContain("No conflicts left: mark the file resolved.");
    expect(labels()).toContain("Mark resolved");

    await press(who, "stage");
    expect(sh(repo.root, "status", "--porcelain")).toBe("M  app.ts\n");
    expect(textOf("notice")).toBe("Marked resolved: app.ts");
    expect(textOf("status")).toMatch(/^No conflicts/u);
  });

  it("applies the text the person typed, prefilled with both sides", async () => {
    repo = conflicted({ "app.ts": FILE });
    const who = consumer();
    await who.invoke("o", scope, "conflicts", {}, 1000);
    await press(who, "open:app.ts");
    const edit = last().find((node) => node.nodeId === "edit") as { value: string };
    expect(edit.value).toBe("main2\nside2");
    await type(who, "merged2");
    await press(who, "edit-apply");
    expect(read("app.ts")).toContain("one\nmerged2\nthree");
    await press(who, "edit-apply");
    expect(read("app.ts")).toContain("main8\nside8\nnine");
  });

  it("walks between conflicts, and changes nothing when the write is not approved", async () => {
    repo = conflicted({ "app.ts": FILE });
    const who = consumer();
    await who.invoke("o", scope, "conflicts", {}, 1000);
    await press(who, "open:app.ts");
    await press(who, "next");
    expect(textOf("where")).toContain("conflict 2 of 2");
    await press(who, "next");
    expect(textOf("where")).toContain("conflict 1 of 2");
    outcome = "denied";
    await press(who, "take:ours");
    expect(textOf("notice")).toBe("Not written (denied: the user said no).");
    expect(read("app.ts")).toContain("<<<<<<< HEAD\nmain2");
  });

  it("refuses to write over a file that changed after the panel drew it", async () => {
    repo = conflicted({ "app.ts": FILE });
    const who = consumer();
    await who.invoke("o", scope, "conflicts", {}, 1000);
    await press(who, "open:app.ts");
    writeFileSync(join(repo.root, "app.ts"), read("app.ts").replace("six", "SIX"));
    await press(who, "take:ours");
    expect(textOf("notice")).toMatch(/changed since/u);
    expect(writes).toHaveLength(0);
  });

  it("refuses to mark a file resolved while markers remain", async () => {
    repo = conflicted({ "app.ts": FILE });
    const who = consumer();
    await who.invoke("o", scope, "conflicts", {}, 1000);
    await press(who, "stage:app.ts");
    expect(textOf("notice")).toMatch(/still has conflict markers/u);
    expect(sh(repo.root, "status", "--porcelain")).toBe("UU app.ts\n");
  });
});

describe("the model's tools", () => {
  it("lists, shows and resolves with the shapes the manifest promises", async () => {
    repo = conflicted({ "app.ts": FILE });
    const who = consumer();
    const run = (tool: string, input: object) =>
      who.invoke("o", scope, tool, input as never, 1000) as Promise<Record<string, unknown>>;
    expect(await run("conflicts_list", {})).toEqual({
      operation: "merge",
      files: [{ path: "app.ts", state: "both modified", hunks: 2, note: "" }],
      summary: "1 conflicted file(s); 1 with conflict blocks to resolve.",
    });
    const shown = await run("conflicts_show", { path: "app.ts", context: 1 });
    expect(shown).toMatchObject({ total: 2, crlf: false });
    // A two-way conflict has no base text; the host would refuse a result that carries `undefined`.
    expect(hostJsonFault(shown)).toBeUndefined();
    const done = await run("conflicts_resolve", {
      path: "app.ts",
      digest: shown["digest"],
      resolutions: [
        { hunk: 1, choice: "ours" },
        { hunk: 2, choice: "text", text: "own" },
      ],
    });
    expect(done).toMatchObject({ status: "resolved", applied: 2, remaining: 0 });
    expect(read("app.ts")).toBe("one\nmain2\nthree\nfour\nfive\nsix\nseven\nown\nnine\n");
    expect(writes).toHaveLength(1);
  });

  it("rejects malformed arguments before reading anything", async () => {
    repo = conflicted({ "app.ts": FILE });
    const who = consumer();
    const run = (tool: string, input: object) => who.invoke("o", scope, tool, input as never, 1000);
    await expect(run("conflicts_show", {})).rejects.toThrow(/path is required/u);
    await expect(run("conflicts_show", { path: "app.ts", context: 99 })).rejects.toThrow(
      /context/u,
    );
    await expect(run("conflicts_resolve", { path: "app.ts", resolutions: [] })).rejects.toThrow(
      /resolutions/u,
    );
    await expect(
      run("conflicts_resolve", { path: "app.ts", resolutions: [{ hunk: 0, choice: "ours" }] }),
    ).rejects.toThrow(/hunk/u);
    await expect(
      run("conflicts_resolve", { path: "app.ts", resolutions: [{ hunk: 1, choice: "mine" }] }),
    ).rejects.toThrow(/choice/u);
    await expect(run("conflicts_nope", {})).rejects.toThrow(/Unknown handler/u);
    expect(writes).toHaveLength(0);
  });
});

describe("the @merge-conflicts address", () => {
  const call = (who: Consumer, tool: "address" | "address-write", path: string, content?: string) =>
    who.invoke(
      "o",
      scope,
      tool,
      { path, query: "", ...(content === undefined ? {} : { content }) },
      1000,
    ) as Promise<{ text: string }>;

  it("lists blocks across files and reads a block and each side of it", async () => {
    repo = conflicted({ "app.ts": FILE, "lib/b.ts": FILE }, [["merge.conflictStyle", "diff3"]]);
    const who = consumer();
    const listed = (await call(who, "address", "")).text.split("\n");
    expect(listed).toEqual([
      "1  app.ts:2-8  HEAD | side",
      "2  app.ts:14-20  HEAD | side",
      "3  lib/b.ts:2-8  HEAD | side",
      "4  lib/b.ts:14-20  HEAD | side",
    ]);
    expect((await call(who, "address", "3")).text).toMatch(
      /^# lib\/b\.ts:2-8\n<<<<<<< HEAD\nmain2\n\|{7} \w+\ntwo\n=======\nside2\n>>>>>>> side$/u,
    );
    expect((await call(who, "address", "2/ours")).text).toBe("main8");
    expect((await call(who, "address", "2/theirs")).text).toBe("side8");
    expect((await call(who, "address", "2/base")).text).toBe("eight");
    await expect(call(who, "address", "9")).rejects.toThrow(/there are 4/u);
    await expect(call(who, "address", "1/mine")).rejects.toThrow(/Use @merge-conflicts/u);
  });

  it("lists the blocks as readable addresses", async () => {
    repo = conflicted({ "app.ts": FILE });
    const who = consumer();
    const listed = (await who.invoke(
      "o",
      scope,
      "address-list",
      { path: "", query: "" },
      1000,
    )) as {
      entries: { path: string; detail: string }[];
    };
    expect(listed.entries.map((entry) => entry.path)).toEqual(["1", "2"]);
    expect((await call(who, "address", listed.entries[1]?.path as string)).text).toContain("side8");
  });

  it("replaces one block with the written text and leaves the others in conflict", async () => {
    repo = conflicted({ "app.ts": FILE });
    const who = consumer();
    const receipt = await call(who, "address-write", "2", "merged8\n");
    expect(receipt.text).toMatch(/^Replaced block 2 of app\.ts; 1 conflict\(s\) left/u);
    expect(read("app.ts")).toContain("seven\nmerged8\nnine\n");
    expect(read("app.ts")).toContain("<<<<<<< HEAD\nmain2");
    // The blocks renumber: the one left is now block 1.
    expect((await call(who, "address", "")).text).toBe("1  app.ts:2-6  HEAD | side");
  });

  it("takes one side everywhere with all, file by file, and refuses a content that names no side", async () => {
    repo = conflicted({ "app.ts": FILE, "lib/b.ts": FILE });
    const who = consumer();
    await expect(call(who, "address-write", "all", "my own text")).rejects.toThrow(/ours, theirs/u);
    expect(writes).toHaveLength(0);
    const receipt = await call(who, "address-write", "all", "theirs\n");
    expect(receipt.text).toContain("app.ts: took theirs for 2 block(s)");
    expect(receipt.text).toContain("lib/b.ts: took theirs for 2 block(s)");
    expect(read("lib/b.ts")).toBe(FILE.side);
    expect(read("app.ts")).toBe(FILE.side);
    expect(writes).toHaveLength(2);
  });

  it("writes nothing when the person does not approve", async () => {
    repo = conflicted({ "app.ts": FILE });
    const who = consumer();
    outcome = "denied";
    await expect(call(who, "address-write", "1", "x")).rejects.toThrow(/Not written/u);
    await expect(call(who, "address-write", "all", "ours")).rejects.toThrow(/Not written/u);
    expect(read("app.ts")).toContain("<<<<<<< HEAD\nmain2");
    expect(writes).toHaveLength(0);
  });
  it("pages a side larger than one host string and rebuilds it from the continuations", async () => {
    const big = Array.from({ length: 2500 }, (_, i) => `line ${i} é€`).join("\n");
    repo = conflicted({
      "big.ts": { base: "top\nmid\nend\n", main: `top\n${big}\nend\n`, side: "top\nside\nend\n" },
    });
    const who = consumer();
    let rebuilt = "";
    let query = "";
    let pages = 0;
    for (; ; pages++) {
      const { text } = (await who.invoke(
        "o",
        scope,
        "address",
        { path: "1/ours", query },
        1000,
      )) as { text: string };
      const cut = /\n\[reply cut: bytes \d+-\d+ of \d+; continue with \?offset=(\d+)/u.exec(text);
      rebuilt += cut ? text.slice(0, cut.index) : text;
      if (!cut) break;
      query = `offset=${cut[1]}`;
    }
    expect(pages).toBeGreaterThan(1);
    expect(rebuilt).toBe(big);
  });
});
