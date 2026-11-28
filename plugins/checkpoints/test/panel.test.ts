import { afterEach, describe, expect, it } from "vitest";
import { diffText } from "../src/diff.ts";
import { configuration } from "../src/config.ts";
import { interactionsOf, panelChildren, type Node } from "../src/panel.ts";
import { fileAt, sandbox, settings, turnAt } from "./helpers.ts";

const boxes: ReturnType<typeof sandbox>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));
type Box = ReturnType<typeof sandbox>;
const make = (files: Record<string, string> = {}) => {
  const box = sandbox(files);
  boxes.push(box);
  return box;
};

const panel = (box: Box, config = settings(), over: Record<string, unknown> = {}) =>
  panelChildren({
    turns: box.checkpoints.turns("session"),
    store: box.checkpoints.store,
    config,
    notice: "",
    conflicts: undefined,
    insideGit: false,
    bytes: 0,
    ...over,
  });
const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);
const labels = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) =>
    node.kind === "text" ? [] : [node.kind === "button" ? node.label : node.label],
  );
const texts = (nodes: readonly Node[]) =>
  flat(nodes).flatMap((node) => (node.kind === "text" ? [node.text] : []));

const lines = (count: number, tag: string) =>
  Array.from({ length: count }, (_, at) => `${tag} ${at}`).join("\n") + "\n";

const letters = (edit: Record<string, string>) =>
  "abcdefghijkl"
    .split("")
    .map((letter) => edit[letter] ?? letter)
    .join("\n") + "\n";

describe("diff", () => {
  it("gives hunks with context and counts", () => {
    const diff = diffText(letters({}), letters({ d: "D", k: "K" }).replace("l\n", "l\nM\n"), 100);
    expect(diff.lines).toEqual([
      "@@ -2,5 +2,5 @@",
      " b",
      " c",
      "-d",
      "+D",
      " e",
      " f",
      "@@ -9,4 +9,5 @@",
      " i",
      " j",
      "-k",
      "+K",
      " l",
      "+M",
    ]);
    expect([diff.added, diff.removed]).toEqual([3, 2]);
  });

  it("cuts at maxLines and says so", () => {
    const diff = diffText("", lines(50, "n"), 5);
    expect([diff.lines.length, diff.truncated]).toEqual([5, true]);
  });
});

describe("settings", () => {
  it("reject a value out of range or of the wrong kind, and unknown names", () => {
    expect(() => configuration({ maxTurns: 0 })).toThrow(/maxTurns/);
    expect(() => configuration({ gitHint: "yes" })).toThrow(/gitHint/);
    expect(() => configuration({ nope: 1 })).toThrow(/unknown nope/);
    expect(configuration({ maxTurns: 7 }).maxTurns).toBe(7);
  });
});

describe("panel", () => {
  it("lists turns newest first with their files, diffs and the buttons that fit", () => {
    const box = make({ "a.txt": "one\n" });
    box.agentWrites("r1", "a.txt", "two\n", settings(), "first prompt");
    box.agentWrites("r2", "a.txt", "three\n", settings(), "second prompt");
    box.settle();
    const nodes = panel(box);
    expect(labels(nodes).filter((label) => label.startsWith("#"))).toEqual([
      expect.stringContaining("#2"),
      expect.stringContaining("#1"),
    ]);
    expect(labels(nodes)).toContain("Restore this turn");
    expect(texts(nodes).some((text) => text.includes("-two") && text.includes("+three"))).toBe(
      true,
    );
    // the newest turn needs no "rewind to before this turn": restoring it is the same thing
    expect(labels(nodes).filter((label) => label.startsWith("Rewind"))).toHaveLength(1);
    expect(interactionsOf(nodes).toSorted()).toEqual(["button", "group", "text"]);
  });

  it("shows a reverted file with a redo button", () => {
    const box = make({ "a.txt": "one\n" });
    box.agentWrites("r1", "a.txt", "two\n");
    box.settle();
    const file = fileAt(turnAt(box, 0), 0);
    file.undone = { from: file.after, seq: 1 };
    const shown = labels(panel(box));
    expect(shown).toContain("Redo this file");
    expect(shown).not.toContain("Restore this turn");
    expect(shown.some((label) => label.includes("(all reverted)"))).toBe(true);
  });

  it("follows diffLines, turnsShown and filesShown", () => {
    const box = make({ "a.txt": lines(40, "x"), "b.txt": "b\n" });
    box.agentWrites("r1", "a.txt", lines(40, "y"));
    box.agentWrites("r1", "b.txt", "bb\n");
    box.agentWrites("r2", "b.txt", "bbb\n");
    box.settle();
    const diffLength = (config: ReturnType<typeof settings>) =>
      Math.max(
        ...texts(panel(box, config))
          .filter((text) => text.startsWith("@@"))
          .map((text) => text.split("\n").length),
      );
    expect([
      diffLength(settings({ diffLines: 10 })),
      diffLength(settings({ diffLines: 30 })),
    ]).toEqual([11, 31]);
    const turnLabels = (config: ReturnType<typeof settings>) =>
      labels(panel(box, config)).filter((label) => label.startsWith("#"));
    expect(turnLabels(settings({ turnsShown: 1 }))).toHaveLength(1);
    expect(texts(panel(box, settings({ turnsShown: 1 })))).toContain(
      "1 older turns are kept but not listed.",
    );
    expect(texts(panel(box, settings({ filesShown: 1 })))).toContain("1 more files in this turn.");
  });

  it("offers the git hint only inside a repository and only when asked", () => {
    const box = make();
    const hint = (insideGit: boolean, gitHint: boolean) =>
      texts(panel(box, settings({ gitHint }), { insideGit })).some((text) =>
        text.includes("git restore"),
      );
    expect([hint(true, true), hint(true, false), hint(false, true)]).toEqual([true, false, false]);
  });

  it("holds restores for the user's word when files changed", () => {
    const box = make();
    const nodes = panel(box, settings(), { conflicts: [{ path: "a.txt", why: "changed since" }] });
    expect(labels(nodes)).toEqual(expect.arrayContaining(["Overwrite anyway", "Keep my files"]));
    expect(texts(nodes).join("\n")).toContain("- a.txt (changed since)");
  });

  it("stays inside one host frame however much changed", () => {
    const files = Object.fromEntries(
      Array.from({ length: 12 }, (_, at) => [`f${at}.txt`, lines(300, "old")]),
    );
    const box = make(files);
    for (const at of Object.keys(files)) box.agentWrites("r1", at, lines(300, "new"));
    box.settle();
    const nodes = panel(box, settings({ diffLines: 400, filesShown: 24 }));
    expect(Buffer.byteLength(JSON.stringify(nodes))).toBeLessThan(65_536);
    expect(texts(nodes).filter((text) => text.startsWith("@@")).length).toBeGreaterThan(0);
  });

  it("says plainly when there is nothing yet", () => {
    expect(texts(panel(make()))[0]).toContain("No checkpoints yet");
  });
});
