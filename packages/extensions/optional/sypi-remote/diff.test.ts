import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  boundedDiffText,
  buildDiffRows,
  createDiffViewer,
  getRenderWindow,
  parseDiff,
  resolveDiffMode,
} from "./web/diff.js";

type FakeEvent = {
  readonly type: string;
  readonly target: FakeElement;
  readonly key?: string;
  readonly altKey?: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
};

type FakeListener = (event: FakeEvent) => void;

class FakeStyle {
  transform = "";
  height = "";

  setProperty(name: string, value: string): void {
    if (name === "transform") this.transform = value;
    if (name === "height") this.height = value;
  }
}

class FakeClassList {
  private readonly owner: FakeElement;

  constructor(owner: FakeElement) {
    this.owner = owner;
  }

  add(...tokens: readonly string[]): void {
    const current = new Set(this.owner.className.split(/\s+/u).filter(Boolean));
    for (const token of tokens) current.add(token);
    this.owner.className = [...current].join(" ");
  }

  remove(...tokens: readonly string[]): void {
    const current = new Set(this.owner.className.split(/\s+/u).filter(Boolean));
    for (const token of tokens) current.delete(token);
    this.owner.className = [...current].join(" ");
  }

  contains(token: string): boolean {
    return this.owner.className.split(/\s+/u).includes(token);
  }
}

class FakeElement {
  readonly children: FakeElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style = new FakeStyle();
  readonly classList = new FakeClassList(this);
  readonly listeners = new Map<string, Set<FakeListener>>();
  readonly attributes = new Map<string, string>();
  readonly tagName: string;
  parentElement: FakeElement | undefined;
  className = "";
  textContent = "";
  value = "";
  type = "";
  placeholder = "";
  disabled = false;
  hidden = false;
  focused = false;
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;
  scrollTop = 0;
  clientHeight = 480;
  clientWidth = 1000;
  isContentEditable = false;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  get childElementCount(): number {
    return this.children.length;
  }

  append(...nodes: readonly FakeElement[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: readonly FakeElement[]): void {
    for (const child of this.children) child.parentElement = undefined;
    this.children.length = 0;
    this.append(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name.startsWith("data-")) this.dataset[dataSetKey(name)] = value;
    if (name === "disabled") this.disabled = true;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name.startsWith("data-")) Reflect.deleteProperty(this.dataset, dataSetKey(name));
    if (name === "disabled") this.disabled = false;
  }

  toggleAttribute(name: string, force?: boolean): boolean {
    const next = force ?? !this.attributes.has(name);
    if (next) this.setAttribute(name, "");
    else this.removeAttribute(name);
    return next;
  }

  addEventListener(type: string, listener: FakeListener): void {
    const listeners = this.listeners.get(type) ?? new Set<FakeListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: FakeListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Omit<FakeEvent, "target" | "defaultPrevented" | "preventDefault">): void {
    let defaultPrevented = false;
    const dispatched: FakeEvent = {
      ...event,
      target: this,
      get defaultPrevented() {
        return defaultPrevented;
      },
      set defaultPrevented(value: boolean) {
        defaultPrevented = value;
      },
      preventDefault() {
        defaultPrevented = true;
      },
    };
    for (const listener of this.listeners.get(event.type) ?? []) listener(dispatched);
  }

  focus(): void {
    this.focused = true;
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const matches: FakeElement[] = [];
    for (const child of this.children) {
      if (matchesSelector(child, selector)) matches.push(child);
      matches.push(...child.querySelectorAll(selector));
    }
    return matches;
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class FakeHTMLElement extends FakeElement {}
class FakeInputElement extends FakeHTMLElement {}
class FakeTextAreaElement extends FakeHTMLElement {}
class FakeSelectElement extends FakeHTMLElement {}

class FakeDocument {
  createElement(tagName: string): FakeElement {
    if (tagName === "input") return new FakeInputElement(tagName);
    if (tagName === "textarea") return new FakeTextAreaElement(tagName);
    if (tagName === "select") return new FakeSelectElement(tagName);
    return new FakeHTMLElement(tagName);
  }
}

class FakeResizeObserver {
  disconnect(): void {}
  observe(_target: FakeElement): void {}
}

type GlobalSnapshot = Map<string, PropertyDescriptor | undefined>;

function dataSetKey(name: string): string {
  return name.slice(5).replace(/-([a-z])/gu, (_match, letter: string) => letter.toUpperCase());
}

function attributeValue(element: FakeElement, name: string): string | undefined {
  return name.startsWith("data-")
    ? element.dataset[dataSetKey(name)]
    : element.attributes.get(name);
}

function matchesSelector(element: FakeElement, selector: string): boolean {
  const attributePattern = /\[([^\]=~$]+)(?:([~$]?=)["']?([^"'\]]+)["']?)?\]/gu;
  let bare = selector;
  for (const match of selector.matchAll(attributePattern)) {
    const name = match[1];
    const operator = match[2];
    const expected = match[3];
    const actual = name ? attributeValue(element, name) : undefined;
    if (actual === undefined) return false;
    if (!operator) continue;
    if (operator === "=" && actual !== expected) return false;
    if (operator === "$=" && !actual.endsWith(expected ?? "")) return false;
  }
  bare = bare.replace(attributePattern, "");
  if (bare.startsWith(".")) return element.classList.contains(bare.slice(1));
  return bare === "" || bare === "*" || element.tagName.toLowerCase() === bare.toLowerCase();
}

function installFakeDom(): { readonly root: FakeHTMLElement; readonly restore: () => void } {
  const globals = globalThis as unknown as Record<string, unknown>;
  const names = [
    "document",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "ResizeObserver",
    "window",
    "navigator",
  ];
  const previous: GlobalSnapshot = new Map(
    names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
  );
  const root = new FakeHTMLElement("div");
  const replacements: Record<string, unknown> = {
    document: new FakeDocument(),
    HTMLElement: FakeHTMLElement,
    HTMLInputElement: FakeInputElement,
    HTMLTextAreaElement: FakeTextAreaElement,
    HTMLSelectElement: FakeSelectElement,
    ResizeObserver: FakeResizeObserver,
    window: { matchMedia: () => ({ matches: false }) },
    navigator: { clipboard: { writeText: async (_value: string) => {} } },
  };
  for (const [name, value] of Object.entries(replacements))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  return {
    root,
    restore: () => {
      for (const [name, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globals, name);
      }
    },
  };
}

function patchWithHunks(path: string, hunkLines: readonly (readonly string[])[]): string {
  const lines = [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];
  for (const [index, hunk] of hunkLines.entries()) {
    lines.push(`@@ -${index * 100 + 1},1 +${index * 100 + 1},${hunk.length} @@`);
    lines.push(...hunk);
  }
  return lines.join("\n");
}

let dom: ReturnType<typeof installFakeDom>;

beforeEach(() => {
  dom = installFakeDom();
});

afterEach(() => {
  if (dom) dom.restore();
});

describe("remote diff viewer model", () => {
  it("bounds a long patch at a complete line and keeps the truncation marker", () => {
    const source = Array.from({ length: 12 }, (_, index) => `+line-${index}`).join("\n");
    const bounded = boundedDiffText(source, 48);
    expect(bounded).toContain("[diff truncated at 4 MB]");
    expect(bounded).not.toContain("+line-11");
    expect(new TextEncoder().encode(bounded).byteLength).toBeLessThanOrEqual(48);
  });

  it("keeps staged and unstaged host states selectable", () => {
    const viewer = createDiffViewer({
      diff: {
        scope: "unstaged",
        unstaged: { diff: "@@ -1 +1 @@\n-old\n+new", status: "available" },
        staged: { diff: "", available: false, reason: "staging data is not exposed" },
      },
      mode: "unified",
    });

    expect(viewer.getState()).toMatchObject({ scope: "unstaged", files: 1 });
    expect(viewer.setScope("staged")).toBe(true);
    expect(viewer.getState()).toMatchObject({
      scope: "staged",
      availability: "unavailable",
      files: 0,
    });
  });

  it("treats an empty patch as no changes", () => {
    expect(parseDiff("").files).toHaveLength(0);
  });

  it("keeps wrapped split layout mode-aware", () => {
    const stylesheet = readFileSync(new URL("./web/diff.css", import.meta.url), "utf8");
    expect(stylesheet).toContain(
      '.sypi-diff-viewer[data-diff-mode="split"][data-wrap="wrapped"] .sypi-diff-lines',
    );
    expect(stylesheet).toContain('.sypi-diff-viewer[data-wrap="wrapped"] .sypi-diff-row.split');
    expect(stylesheet).toContain(
      '.sypi-diff-lines[data-diff-virtualized="false"]\n  .sypi-diff-row.split',
    );
    expect(stylesheet).toContain(
      '.sypi-diff-lines[data-diff-virtualized="false"]\n  .sypi-diff-window',
    );
    expect(stylesheet).toContain("@media (max-width: 430px)");
    expect(stylesheet).toContain(
      '.sypi-diff-controls [data-diff-mode="unified"] {\n    flex: 0 0 62px;',
    );
    expect(stylesheet).toContain(
      ".sypi-diff-controls {\n    flex: 0 0 auto;\n    min-width: 0;\n    max-width: min(158px, calc(100% - 6rem));",
    );
    expect(stylesheet).toContain("overflow-x: auto;\n    overflow-y: hidden;");
    expect(stylesheet).toContain(".sypi-diff-scope-control {\n  min-height: 44px !important;");
    expect(stylesheet).not.toContain(".sypi-diff-scope-control {\n  min-height: 36px !important;");
  });

  it("parses multi-file git patches and preserves review metadata", () => {
    const document = parseDiff(
      [
        "diff --git a/src/<unsafe>.ts b/src/<unsafe>.ts",
        "index 1111111..2222222 100644",
        "--- a/src/<unsafe>.ts",
        "+++ b/src/<unsafe>.ts",
        "@@ -1,3 +1,4 @@ export function run()",
        ' const value = "<script>";',
        "-return value;",
        "+return value.trim();",
        " ",
        "diff --git a/assets/logo.png b/assets/logo.png",
        "new file mode 100644",
        "Binary files /dev/null and b/assets/logo.png differ",
      ].join("\n"),
    );

    expect(document.stats).toMatchObject({ files: 2, additions: 1, deletions: 1, binary: 1 });
    expect(document.files[0]).toMatchObject({
      path: "src/<unsafe>.ts",
      status: "modified",
      additions: 1,
      deletions: 1,
    });
    expect(document.files[0]?.hunks[0]?.section).toBe("export function run()");
    expect(document.files[0]?.hunks[0]?.lines[0]?.text).toContain("<script>");
    expect(document.files[1]).toMatchObject({
      path: "assets/logo.png",
      binary: true,
      status: "added",
    });
  });

  it("recognizes added, deleted, and renamed files without text hunks", () => {
    const document = parseDiff(
      [
        "diff --git a/old.md b/new.md",
        "similarity index 100%",
        "rename from old.md",
        "rename to new.md",
        "diff --git a/removed.md b/removed.md",
        "deleted file mode 100644",
        "--- a/removed.md",
        "+++ /dev/null",
        "@@ -1 +0,0 @@",
        "-gone",
        "diff --git a/created.md b/created.md",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/created.md",
        "@@ -0,0 +1 @@",
        "+new",
      ].join("\n"),
    );

    expect(document.files.map((file) => [file.path, file.status])).toEqual([
      ["new.md", "renamed"],
      ["removed.md", "deleted"],
      ["created.md", "added"],
    ]);
  });

  it("folds complete unchanged runs while retaining their expansion lines", () => {
    const file = {
      path: "src/app.ts",
      hunks: [
        {
          lines: [
            ...Array.from({ length: 10 }, (_, index) => ({
              kind: "context",
              text: `line ${index}`,
              oldLine: index + 1,
              newLine: index + 1,
            })),
            { kind: "add", text: "changed", newLine: 11 },
          ],
        },
      ],
    };

    const rows = buildDiffRows(file, { contextLines: 2 });
    expect(rows.map((row) => row.kind)).toEqual([
      "hunk",
      "context",
      "context",
      "collapse",
      "context",
      "context",
      "add",
    ]);
    expect(rows[3]).toMatchObject({ kind: "collapse", count: 6, expandable: true });
    expect(buildDiffRows(file, { collapseUnchanged: false })).toHaveLength(12);
  });

  it("represents omitted patch context as a non-expandable range", () => {
    const file = {
      path: "src/app.ts",
      hunks: [
        {
          oldStart: 1,
          oldCount: 2,
          newStart: 1,
          newCount: 2,
          header: "@@ -1,2 +1,2 @@",
          lines: [{ kind: "context", text: "first" }],
        },
        {
          oldStart: 10,
          oldCount: 1,
          newStart: 10,
          newCount: 1,
          header: "@@ -10 +10 @@",
          lines: [{ kind: "context", text: "last" }],
        },
      ],
    };

    const rows = buildDiffRows(file);
    expect(rows.map((row) => row.kind)).toEqual(["hunk", "context", "collapse", "hunk", "context"]);
    expect(rows[2]).toMatchObject({ count: 7, expandable: false, lines: [] });
  });

  it("bounds huge-diff rendering to a deterministic viewport window", () => {
    const atStart = getRenderWindow(1_000_000, 0, 480, 12);
    const inMiddle = getRenderWindow(1_000_000, 500_000 * 24, 480, 12);
    const atEnd = getRenderWindow(1_000_000, Number.MAX_SAFE_INTEGER, 480, 12);

    expect(atStart).toEqual({ start: 0, end: 32 });
    expect(inMiddle).toEqual({ start: 499_988, end: 500_032 });
    expect(atEnd).toEqual({ start: 999_988, end: 1_000_000 });
    expect(inMiddle.end - inMiddle.start).toBeLessThan(64);
  });

  it("selects split mode only when auto layout has room", () => {
    expect(resolveDiffMode("auto", 839)).toBe("unified");
    expect(resolveDiffMode("auto", 840)).toBe("split");
    expect(resolveDiffMode("split", 320)).toBe("split");
    expect(resolveDiffMode("unified", 1200)).toBe("unified");
  });

  it("keeps the embeddable API usable before mounting", () => {
    const viewer = createDiffViewer({
      diff: "@@ -1 +1 @@\n-old\n+new",
      mode: "unified",
      lineNumbers: false,
    });

    expect(viewer.getDocument().stats).toMatchObject({ files: 1, additions: 1, deletions: 1 });
    expect(viewer.getState()).toMatchObject({ mode: "unified", lineNumbers: false, files: 1 });
    expect(() => viewer.mount(undefined)).toThrow("mount target");
  });

  it("preserves file-filter focus and caret while keeping the query across refresh", () => {
    const viewer = createDiffViewer({
      diff:
        patchWithHunks("src/alpha.ts", [["+alpha"]]) +
        "\n" +
        patchWithHunks("src/beta.ts", [["+beta"]]),
      mode: "unified",
      root: dom.root,
    });
    const search = dom.root.querySelector(".sypi-diff-search");
    expect(search).not.toBeNull();
    if (!search) return;
    search.value = "beta";
    search.selectionStart = 2;
    search.selectionEnd = 2;
    search.dispatchEvent({ type: "input" });
    const nextSearch = dom.root.querySelector(".sypi-diff-search");
    expect(nextSearch?.value).toBe("beta");
    expect(nextSearch?.focused).toBe(true);
    expect(nextSearch?.selectionStart).toBe(2);
    expect(nextSearch?.selectionEnd).toBe(2);
    viewer.setDiff("@@ -1 +1 @@\n-old\n+new");
    expect(dom.root.querySelector(".sypi-diff-search")?.value).toBe("beta");
  });

  it("keeps selected file and hunk navigation inside document boundaries", () => {
    const first = patchWithHunks("src/alpha.ts", [["+first"], ["+second"]]);
    const second = patchWithHunks("src/beta.ts", [["+third"]]);
    const viewer = createDiffViewer({
      diff: `${first}\n${second}`,
      mode: "unified",
      root: dom.root,
    });

    expect(viewer.previousHunk()).toBe(false);
    expect(viewer.nextHunk()).toBe(true);
    expect(viewer.getState()).toMatchObject({ selectedFile: 0, currentHunkIndex: 0 });
    expect(viewer.nextHunk()).toBe(true);
    expect(viewer.nextHunk()).toBe(false);
    expect(viewer.getState().currentHunkIndex).toBe(1);
    expect(viewer.previousHunk()).toBe(true);
    expect(viewer.previousHunk()).toBe(false);

    expect(viewer.nextFile()).toBe(true);
    expect(viewer.getState()).toMatchObject({ selectedFile: 1, currentHunkIndex: -1 });
    expect(viewer.nextFile()).toBe(false);
    expect(viewer.previousFile()).toBe(true);
    expect(viewer.previousFile()).toBe(false);
    expect(viewer.focusFile("src/beta.ts")).toBe(true);
    expect(viewer.getState().selectedFile).toBe(1);
    expect(viewer.focusFile("src/missing.ts")).toBe(false);
  });

  it("keeps the active hunk focused after virtualized navigation and copies it", async () => {
    const firstLines = Array.from({ length: 10_000 }, (_, index) => `+line-${index}`);
    const patch = patchWithHunks("src/large.ts", [firstLines, ["+active hunk"]]);
    let copied = "";
    const navigatorValue = globalThis.navigator as unknown as {
      clipboard: { writeText(value: string): Promise<void> };
    };
    navigatorValue.clipboard.writeText = async (value: string) => {
      copied = value;
    };
    const viewer = createDiffViewer({
      diff: patch,
      mode: "unified",
      root: dom.root,
      virtualizeAfter: 240,
    });
    expect(viewer.getState().renderedRows).toBeLessThan(400);
    expect(dom.root.querySelectorAll(".sypi-diff-row").length).toBeLessThan(400);
    expect(viewer.nextHunk()).toBe(true);
    expect(viewer.nextHunk()).toBe(true);
    expect(viewer.getState().currentHunkIndex).toBe(1);
    expect(dom.root.querySelector("[data-diff-current-hunk]")?.dataset.diffCurrentHunk).toBe("0-1");
    expect(dom.root.querySelector('[data-diff-current-hunk-row="true"]')).not.toBeNull();
    expect(dom.root.querySelector(".sypi-diff-lines")?.scrollTop).toBeGreaterThan(0);
    expect(viewer.getState().renderedRows).toBeLessThan(400);
    const copy = dom.root.querySelector(".sypi-diff-copy-hunk");
    expect(copy).not.toBeNull();
    copy?.dispatchEvent({ type: "click" });
    await Promise.resolve();
    expect(copied).toContain("@@ -101,1 +101,1 @@");
    expect(copied).toContain("+active hunk");
  });

  it("replaces rather than duplicates keyboard listeners across mounts and removes them on destroy", () => {
    const viewer = createDiffViewer({
      diff: patchWithHunks("src/alpha.ts", [["+first"], ["+second"]]),
      mode: "unified",
    });
    const otherRoot = new FakeHTMLElement("div");
    viewer.mount(dom.root);
    viewer.mount(dom.root);
    expect(dom.root.listenerCount("keydown")).toBe(1);
    dom.root.dispatchEvent({ type: "keydown", key: "]" });
    expect(viewer.getState().currentHunkIndex).toBe(0);
    viewer.mount(otherRoot);
    expect(dom.root.listenerCount("keydown")).toBe(0);
    expect(otherRoot.listenerCount("keydown")).toBe(1);
    viewer.destroy();
    expect(otherRoot.listenerCount("keydown")).toBe(0);
    expect(otherRoot.childElementCount).toBe(0);
  });
});
