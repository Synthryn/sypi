import { describe, expect, it } from "vitest";

import { TranscriptController } from "@sytui/controllers";
import { renderElement } from "@sytui/jsx";
import {
  CODE_TRUNCATION_MARKER,
  MAX_CODE_BLOCK_LINES,
  MAX_CODE_BLOCK_TOKENS,
  type CodeHighlighter,
  type CodeToken,
} from "../src/code-block.ts";
import {
  CodeBlock,
  Markdown,
  MARKDOWN_TRUNCATION_MARKER,
  Transcript,
  TRANSCRIPT_TRUNCATION_MARKER,
  type UIElement,
} from "../src/index.ts";
import {
  MAX_MARKDOWN_BLOCKS,
  MAX_MARKDOWN_LABEL_LENGTH,
  MAX_MARKDOWN_SOURCE_LENGTH,
  MarkdownController,
} from "../src/markdown.ts";
import { MAX_TRANSCRIPT_SEMANTIC_PREVIEW_LENGTH } from "../src/transcript.ts";
import { childAt, semanticRole, semanticValue } from "./helpers.ts";

function textOf(element: UIElement): string {
  const own = element.props.text;
  const value = typeof own === "string" ? own : "";
  return value + element.children.map(textOf).join("");
}

function countedChunkList(length: number): {
  readonly chunks: string[];
  readonly reads: () => number;
} {
  let count = 0;
  const chunks = Array.from({ length }, () => "x");
  for (let index = 0; index < length; index += 1) {
    Object.defineProperty(chunks, index, {
      configurable: true,
      enumerable: true,
      get: () => {
        count += 1;
        return "x";
      },
      set: () => undefined,
    });
  }
  return { chunks, reads: () => count };
}

function recreatedCountedChunkList(length: number, onRead: () => void, value = "x"): string[] {
  const chunks = Array.from({ length }, () => "x");
  for (let index = 0; index < length; index += 1) {
    Object.defineProperty(chunks, index, {
      configurable: true,
      enumerable: true,
      get: () => {
        onRead();
        return value;
      },
      set: () => undefined,
    });
  }
  return chunks;
}

function renderAt(element: UIElement, columns: number) {
  const rendered = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows: 12 },
  });
  if (!rendered.ok) throw new Error(rendered.error.code);
  return rendered.value;
}

describe("SyTUI content surfaces", () => {
  it("exposes safe Markdown links as bounded, focusable keyboard and pointer actions", () => {
    const label = "read the docs";
    const surface = Markdown({ source: `[${label}](https://example.com/docs)` });
    const link = surface.children
      .flatMap((block) => block.children)
      .find((child) => semanticRole(child) === "link");

    expect(link?.props).toMatchObject({
      semantics: { name: label, role: "link", value: "https://example.com/docs" },
      style: { interaction: { disabled: false, focusable: true } },
      bindings: [
        {
          commandId: "markdown.open-link",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ button: "primary", gesture: "activate" }],
        },
      ],
    });

    const rendered = renderAt(surface, 80);
    const renderedLink = rendered.scene.nodes.find((node) => node.semantics?.role === "link");
    expect(renderedLink).toMatchObject({
      bindings: [
        {
          commandId: "markdown.open-link",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ button: "primary", gesture: "activate" }],
        },
      ],
      semantics: { role: "link", value: "https://example.com/docs" },
      style: { interaction: { focusable: true } },
    });
  });

  it("keeps repeated Markdown links independently addressable", () => {
    const surface = Markdown({
      source: "[first](https://example.test/docs)\n\n[second](https://example.test/docs)",
    });
    const rendered = renderAt(surface, 80);
    const links = rendered.scene.nodes.filter((node) => node.semantics?.role === "link");

    expect(links).toHaveLength(2);
    expect(new Set(links.map((node) => node.bindings[0]?.actionId)).size).toBe(2);
  });

  it("keeps unsafe Markdown schemes inert instead of creating link actions", () => {
    const surface = Markdown({
      source:
        "[script](javascript:alert(1)) [file](file:///tmp/readme) [space](https://example.test/a b) [mail](mailto:docs@example.test)",
    });
    const inlineChildren = surface.children.flatMap((block) => block.children);
    const links = inlineChildren.filter((child) => semanticRole(child) === "link");

    expect(links).toHaveLength(1);
    expect(links[0]?.props).toMatchObject({
      semantics: { role: "link", value: "mailto:docs@example.test" },
    });
    expect(textOf(surface)).toContain("[script](javascript:alert(1))");
    expect(textOf(surface)).toContain("[file](file:///tmp/readme)");
    expect(textOf(surface)).toContain("[space](https://example.test/a b)");
  });

  it("keeps terminal-control link labels inert", () => {
    const display = `docs${String.fromCharCode(0x1b)}open`;
    const surface = Markdown({
      source: `[${display}](https://example.test/docs)`,
    });
    const inlineChildren = surface.children.flatMap((block) => block.children);

    expect(inlineChildren.some((child) => semanticRole(child) === "link")).toBe(false);
    expect(textOf(surface)).toContain(display);
  });

  it("bounds link labels and rejects oversized link URLs", () => {
    const label = "x".repeat(MAX_MARKDOWN_LABEL_LENGTH + 32);
    const bounded = Markdown({ source: `[${label}](https://example.test/docs)` });
    const boundedLink = bounded.children
      .flatMap((block) => block.children)
      .find((child) => semanticRole(child) === "link");
    expect(boundedLink?.props.text).toHaveLength(MAX_MARKDOWN_LABEL_LENGTH);

    const oversized = Markdown({
      source: `[docs](https://example.test/${"x".repeat(20_000)})`,
    });
    expect(
      oversized.children
        .flatMap((block) => block.children)
        .some((child) => semanticRole(child) === "link"),
    ).toBe(false);
  });

  it("renders one-byte and burst Markdown chunks without duplicating content", () => {
    const source = "# title\n\nA **bold** and *soft* [link](https://example.com).";
    const oneByte = Markdown({ chunks: source.split("") });
    const burst = Markdown({ chunks: [source.slice(0, 4), source.slice(4)] });

    expect(textOf(oneByte)).toContain("title");
    expect(textOf(oneByte)).toContain("bold");
    expect(textOf(oneByte)).toContain("link");
    expect(textOf(oneByte)).toBe(textOf(burst));
    expect(oneByte.props).toMatchObject({ semantics: { role: "document", live: "off" } });
    expect(oneByte.children[0]?.props).toMatchObject({ semantics: { role: "heading" } });
    const link = oneByte.children
      .flatMap((block) => block.children)
      .find((child) => semanticRole(child) === "link");
    expect(link?.props).toMatchObject({
      semantics: { role: "link", value: "https://example.com" },
    });
  });

  it("retains parser work across one-byte streaming revisions", () => {
    const source = "# title\n\nA **bold** and *soft* [link](https://example.com).";
    const controller = new MarkdownController();
    let parsedCharacters = 0;

    for (const chunk of source) {
      const snapshot = controller.append(chunk);
      parsedCharacters += chunk.length;
      expect(snapshot.metrics.parsedCharacters).toBe(parsedCharacters);
      expect(snapshot.metrics.parsedCharacters).toBeLessThanOrEqual(source.length);
    }

    const surface = Markdown({ controller });
    expect(textOf(surface)).toContain("title");
    expect(textOf(surface)).toContain("bold");
    expect(textOf(surface)).toContain("link");
    expect(controller.snapshot.blocks).toHaveLength(2);
    expect(controller.snapshot.metrics.parsedChunks).toBe(source.length);
  });

  it("treats source revisions as bounded replacements", () => {
    const controller = new MarkdownController();
    controller.setSource("first line\n");
    controller.setSource("second line\n");

    expect(controller.snapshot.blocks.map((block) => block.source)).toEqual(["second line"]);
    expect(controller.snapshot.metrics.parsedCharacters).toBe("first line\nsecond line\n".length);
    expect(controller.snapshot.metrics.resets).toBe(1);
  });

  it("retains parser work for growing source revisions", () => {
    const controller = new MarkdownController();
    let source = "";
    for (const chunk of ["# title\n", "\n", "body ", "continues\n"]) {
      source += chunk;
      controller.setSource(source);
    }

    expect(controller.snapshot.source).toBe(source);
    expect(controller.snapshot.blocks.map((block) => block.source)).toEqual([
      "title",
      "body continues",
    ]);
    expect(controller.snapshot.metrics.parsedCharacters).toBe(source.length);
    expect(controller.snapshot.metrics.resets).toBe(0);
  });

  it("keeps repeated growing source revisions incremental and bounded", () => {
    const controller = new MarkdownController();
    let source = "";
    for (let revision = 0; revision < 512; revision += 1) {
      source += `line ${String(revision)}\n`;
      const snapshot = controller.setSource(source);
      expect(snapshot.metrics.parsedCharacters).toBe(source.length);
      expect(snapshot.metrics.resets).toBe(0);
      expect(snapshot.source.length).toBe(source.length);
    }

    const repeated = controller.setSource(source);
    expect(repeated).toBe(controller.snapshot);
    expect(repeated.metrics.parsedChunks).toBe(512);
    expect(repeated.blocks).toHaveLength(512);
  });

  it("keeps streamed fenced code lazy and snapshot-stable", () => {
    const controller = new MarkdownController();
    const first = controller.append("```ts\n");
    controller.append("const answer = 42;\n");
    const second = controller.append("```\nnext");

    expect(first.blocks).toEqual([{ kind: "code", language: "ts", source: "" }]);
    expect(second.blocks).toEqual([
      { kind: "code", language: "ts", source: "const answer = 42;" },
      { kind: "paragraph", source: "next" },
    ]);
    expect(first.blocks).toEqual([{ kind: "code", language: "ts", source: "" }]);
  });

  it("renders source revisions without retaining stale blocks", () => {
    const controller = new MarkdownController();
    const first = Markdown({ controller, source: "# first\n\nold body" });
    const second = Markdown({ controller, source: "# second\n\nnew body" });

    expect(textOf(first)).toContain("first");
    expect(textOf(first)).toContain("old body");
    expect(textOf(second)).toContain("second");
    expect(textOf(second)).toContain("new body");
    expect(textOf(second)).not.toContain("old body");
    expect(controller.snapshot.metrics.resets).toBe(1);
  });

  it("keeps repeated public source props lossless and canonical", () => {
    const source = "before\n\n```ts\nconst answer = 42;\n```\n";
    const first = Markdown({ source });
    const second = Markdown({ source });

    expect(textOf(second)).toContain("const answer = 42;");
    expect(textOf(second)).not.toContain(MARKDOWN_TRUNCATION_MARKER);
    expect(second.children[1]?.props.semantics).toMatchObject({
      role: "region",
      name: "ts code",
      description: "ts",
    });
    expect(textOf(first)).toBe(textOf(second));
  });

  it("keeps append-only input bounded at the public source limit", () => {
    const controller = new MarkdownController();
    const snapshot = controller.append(
      `# bounded\n\n${"x".repeat(MAX_MARKDOWN_SOURCE_LENGTH * 2)}`,
    );

    expect(snapshot.source.length).toBe(MAX_MARKDOWN_SOURCE_LENGTH);
    expect(snapshot.metrics.parsedCharacters).toBe(MAX_MARKDOWN_SOURCE_LENGTH);
    expect(snapshot.blocks.length).toBeLessThanOrEqual(4_096);
  });

  it("shows a truncation receipt for direct and retained Markdown streams", () => {
    const source = "line\n".repeat(Math.ceil(MAX_MARKDOWN_SOURCE_LENGTH / 5) + 4);
    const direct = Markdown({ source });
    const controller = new MarkdownController();
    const retained = Markdown({ controller, chunks: [source] });

    expect(textOf(direct)).toContain(MARKDOWN_TRUNCATION_MARKER);
    expect(textOf(retained)).toContain(MARKDOWN_TRUNCATION_MARKER);
    expect(controller.snapshot.truncated).toBe(true);
    expect(controller.snapshot.metrics.truncatedCharacters).toBeGreaterThan(0);
  });

  it("materializes a one-byte source without retaining cumulative prefixes", () => {
    const controller = new MarkdownController();
    const source = `${"x".repeat(MAX_MARKDOWN_SOURCE_LENGTH - 1)}\n`;

    for (const chunk of source) controller.append(chunk);

    expect(controller.snapshot.source).toBe(source);
    expect(controller.snapshot.metrics).toMatchObject({
      parsedCharacters: MAX_MARKDOWN_SOURCE_LENGTH,
      parsedChunks: MAX_MARKDOWN_SOURCE_LENGTH,
    });
  }, 30_000);

  it("retains append-only chunk revisions when the array identity is stable", () => {
    const controller = new MarkdownController();
    const chunks: string[] = ["first"];

    Markdown({ controller, chunks });
    chunks.push(" line\n");
    const surface = Markdown({ controller, chunks });

    expect(controller.snapshot.blocks.map((block) => block.source)).toEqual(["first line"]);
    expect(controller.snapshot.metrics.parsedCharacters).toBe("first line\n".length);
    expect(controller.snapshot.metrics.resets).toBe(0);
    expect(textOf(surface)).toContain("first line");
  });

  it("rechecks a mutated prefix when a chunk array is reused", () => {
    const controller = new MarkdownController();
    const chunks = ["first\n", "tail"];

    const first = controller.setChunks(chunks);
    chunks[0] = "second\n";
    const second = controller.setChunks(chunks);

    expect(first).not.toBe(second);
    expect(second.blocks.map((block) => block.source)).toEqual(["second", "tail"]);
    expect(second.metrics.resets).toBe(1);
  });

  it("assigns stable keys to streamed Markdown blocks", () => {
    const controller = new MarkdownController();
    const first = Markdown({ controller, source: "# title\n\nbody" });
    const firstKeys = first.children.map((child) => child.key);
    const second = Markdown({ controller, source: "# title\n\nbody\nnext" });

    expect(firstKeys).toEqual(["markdown-block:0:heading", "markdown-block:1:paragraph"]);
    expect(second.children.slice(0, 2).map((child) => child.key)).toEqual(firstKeys);
    expect(second.children[2]?.key).toBe("markdown-block:2:paragraph");
  });

  it("reuses completed Markdown block elements across append-only revisions", () => {
    const controller = new MarkdownController();
    const first = Markdown({ controller, source: "# title\n\nbody\n" });
    const stableChildren = [...first.children];

    const second = Markdown({ controller, source: "# title\n\nbody\nnext" });

    for (const [index, child] of stableChildren.entries()) {
      expect(second.children[index]).toBe(child);
    }
    expect(second.children[2]?.key).toBe("markdown-block:2:paragraph");
  });

  it("keeps repeated stable chunk revisions idempotent after the retained prefix grows", () => {
    const controller = new MarkdownController();
    const chunks: string[] = ["start\n"];

    controller.setChunks(chunks);
    for (let revision = 0; revision < 256; revision += 1) {
      chunks.push(`line ${String(revision)}\n`);
      controller.setChunks(chunks);
    }

    const beforeRepeat = controller.snapshot;
    for (let repeat = 0; repeat < 64; repeat += 1) controller.setChunks(chunks);

    expect(controller.snapshot).toBe(beforeRepeat);
    expect(controller.snapshot.metrics.resets).toBe(0);
    expect(controller.snapshot.source).toContain("line 255");
  });

  it("keeps recreated large chunk revisions incremental through Markdown props", () => {
    const controller = new MarkdownController();
    let chunks = Array.from({ length: 9_000 }, () => "x");

    Markdown({ controller, chunks });
    expect(controller.snapshot.metrics).toMatchObject({
      parsedCharacters: 9_000,
      parsedChunks: 9_000,
      resets: 0,
    });

    for (let revision = 0; revision < 64; revision += 1) {
      chunks = [...chunks, "x"];
      Markdown({ controller, chunks });
      expect(controller.snapshot.metrics).toMatchObject({
        parsedCharacters: chunks.length,
        parsedChunks: chunks.length,
        resets: 0,
      });
    }
  });

  it("incrementally joins stable large direct chunk props", () => {
    const counted = countedChunkList(9_000);
    const { chunks } = counted;

    Markdown({ chunks });
    const initialReads = counted.reads();
    expect(initialReads).toBe(9_000);
    for (let revision = 0; revision < 64; revision += 1) {
      chunks.push("x");
      const before = counted.reads();
      Markdown({ chunks });
      expect(counted.reads() - before).toBeLessThan(64);
    }
  });

  it("rebuilds direct large chunk props after an unsampled mutation", () => {
    const first = Array.from({ length: 9_000 }, () => "x");
    Markdown({ chunks: first });

    const changed = [...first, "z"];
    changed[4_000] = "y";
    const surface = Markdown({ chunks: changed });

    expect(textOf(surface)).toContain("y");
    expect(textOf(surface)).toContain("z");
  });

  it("rechecks an unchanged-size large chunk revision before replacing it", () => {
    const controller = new MarkdownController();
    const first = Array.from({ length: 9_000 }, () => "x");
    controller.setChunks(first);

    const changed = [...first];
    changed[4_500] = "y";
    controller.setChunks(changed);

    expect(controller.snapshot.metrics.resets).toBe(1);
    expect(controller.snapshot.source).toBe(`${"x".repeat(4_500)}y${"x".repeat(4_499)}`);
  });

  it("revalidates an unsampled mutation when a large Markdown prop grows", () => {
    const controller = new MarkdownController();
    const first = Array.from({ length: 9_000 }, () => "x");
    Markdown({ controller, chunks: first });

    const changed = [...first, "z"];
    changed[4_500] = "y";
    const surface = Markdown({ controller, chunks: changed });

    expect(controller.snapshot.metrics.resets).toBe(1);
    expect(controller.snapshot.source).toBe(`${"x".repeat(4_500)}y${"x".repeat(4_499)}z`);
    expect(textOf(surface)).toContain("y");
  });

  it("replaces a recreated chunk list after a mutation beyond legacy samples", () => {
    const controller = new MarkdownController();
    const first = Array.from({ length: 50_000 }, () => "x");
    controller.setChunks(first);

    const changed = [...first, "z"];
    changed[20_000] = "y";
    controller.setChunks(changed);

    expect(controller.snapshot.metrics.resets).toBe(1);
    expect(controller.snapshot.source).toBe(`${"x".repeat(20_000)}y${"x".repeat(29_999)}z`);
  });

  it("keeps recreated chunk authentication bounded while catching distant mutation", () => {
    const controller = new MarkdownController();
    controller.setChunks(Array.from({ length: 50_000 }, () => "x"));
    let reads = 0;
    let chunks = recreatedCountedChunkList(50_000, () => {
      reads += 1;
    });

    for (let revision = 0; revision < 32; revision += 1) {
      chunks = recreatedCountedChunkList(chunks.length + 1, () => {
        reads += 1;
      });
      controller.setChunks(chunks);
    }

    expect(reads).toBeLessThanOrEqual(50_032 * 32);
    const changed = [...chunks, "z"];
    changed[8_193] = "y";
    controller.setChunks(changed);

    expect(controller.snapshot.metrics.resets).toBe(1);
    expect(controller.snapshot.source.slice(8_190, 8_198)).toBe("xxxyxxxx");
  });

  it("shows a truncation receipt when chunk ingestion reaches its work bound", () => {
    const controller = new MarkdownController();
    const chunks = recreatedCountedChunkList(MAX_MARKDOWN_SOURCE_LENGTH + 1, () => undefined, "");
    Object.defineProperty(chunks, MAX_MARKDOWN_SOURCE_LENGTH, {
      configurable: true,
      enumerable: true,
      value: "late content",
      writable: true,
    });

    const snapshot = controller.setChunks(chunks);

    expect(snapshot.truncated).toBe(true);
    expect(snapshot.complete).toBe(false);
    expect(snapshot.metrics.truncatedCharacters).toBe(0);
    expect(snapshot.blocks.at(-1)).toEqual({
      kind: "notice",
      source: MARKDOWN_TRUNCATION_MARKER,
    });
    expect(snapshot.source).toBe("");
  });

  it("reuses identical chunk-work overflow without replaying the retained prefix", () => {
    const controller = new MarkdownController();
    let reads = 0;
    const firstChunks = recreatedCountedChunkList(
      MAX_MARKDOWN_SOURCE_LENGTH + 1,
      () => {
        reads += 1;
      },
      "",
    );
    const first = controller.setChunks(firstChunks);
    const firstReads = reads;
    const recreatedChunks = recreatedCountedChunkList(
      MAX_MARKDOWN_SOURCE_LENGTH + 1,
      () => {
        reads += 1;
      },
      "",
    );

    const repeated = controller.setChunks(recreatedChunks);

    expect(repeated).toBe(first);
    expect(reads - firstReads).toBe(MAX_MARKDOWN_SOURCE_LENGTH);
    expect(repeated.metrics.truncatedCharacters).toBe(0);

    const replacement = controller.setChunks(["replacement\n"]);

    expect(replacement.truncated).toBe(false);
    expect(replacement.complete).toBe(true);
    expect(replacement.source).toBe("replacement\n");
    expect(replacement.blocks.map((block) => block.source)).toEqual(["replacement"]);
    expect(replacement.metrics.resets).toBe(1);
  });

  it("rejects a mutated overflow prefix before reusing its bounded receipt", () => {
    const controller = new MarkdownController();
    const chunks = recreatedCountedChunkList(MAX_MARKDOWN_SOURCE_LENGTH + 1, () => undefined, "");
    Object.defineProperty(chunks, 0, {
      configurable: true,
      enumerable: true,
      value: "first\n",
      writable: true,
    });
    controller.setChunks(chunks);

    Object.defineProperty(chunks, 0, {
      configurable: true,
      enumerable: true,
      value: "second\n",
      writable: true,
    });
    const replacement = controller.setChunks(chunks);

    expect(replacement.truncated).toBe(true);
    expect(replacement.source).toBe("second\n");
    expect(replacement.blocks[0]?.source).toBe("second");
    expect(replacement.blocks.at(-1)).toEqual({
      kind: "notice",
      source: MARKDOWN_TRUNCATION_MARKER,
    });
    expect(replacement.metrics.resets).toBe(1);
  });

  it("revalidates a previously seen chunk list after another input advances", () => {
    const controller = new MarkdownController();
    const first = ["first"];
    const second = ["first"];

    controller.setChunks(first);
    controller.setChunks(second);
    first.push(" one");
    controller.setChunks(first);
    second[0] = "second";
    controller.setChunks(second);

    expect(controller.snapshot.blocks.map((block) => block.source)).toEqual(["second"]);
    expect(controller.snapshot.metrics.resets).toBe(1);
  });

  it("does not re-admit a changed suffix after the bounded source is full", () => {
    const controller = new MarkdownController();
    const source = "x".repeat(MAX_MARKDOWN_SOURCE_LENGTH + 512);
    const first = controller.setSource(source);
    const second = controller.setSource(`${source}changed after the bound`);

    expect(second).toBe(first);
    expect(second.revision).toBe(first.revision);
    expect(second.metrics.truncatedCharacters).toBe(512);
  });

  it("treats the retained prefix of an oversized source as a replacement", () => {
    const controller = new MarkdownController();
    const oversized = "x".repeat(MAX_MARKDOWN_SOURCE_LENGTH + 128);
    const first = controller.setSource(oversized);
    const retained = controller.setSource(oversized.slice(0, MAX_MARKDOWN_SOURCE_LENGTH));

    expect(first.truncated).toBe(true);
    expect(retained).not.toBe(first);
    expect(retained.truncated).toBe(false);
    expect(retained.source).toHaveLength(MAX_MARKDOWN_SOURCE_LENGTH);
    expect(retained.metrics.resets).toBe(1);
  });

  it("avoids rereading an unchanged frozen chunk revision", () => {
    let reads = 0;
    const mutableChunks = Array.from({ length: 4 }, (_, index) => `line ${String(index)}\n`);
    for (let index = 0; index < mutableChunks.length; index += 1) {
      const value = mutableChunks[index];
      Object.defineProperty(mutableChunks, index, {
        configurable: false,
        enumerable: true,
        get: () => {
          reads += 1;
          return value;
        },
      });
    }
    const chunks = Object.freeze(mutableChunks);
    const controller = new MarkdownController();
    controller.setChunks(chunks);
    const initialReads = reads;
    const repeated = controller.setChunks(chunks);

    expect(repeated).toBe(controller.snapshot);
    expect(reads).toBe(initialReads);
  });

  it("keeps direct newline-heavy Markdown parsing bounded", () => {
    const surface = Markdown({ source: "\n".repeat(MAX_MARKDOWN_SOURCE_LENGTH) });

    expect(surface.children).toHaveLength(1);
    expect(textOf(surface)).toContain(MARKDOWN_TRUNCATION_MARKER);
  });

  it("does not report a truncation receipt at the exact parser line bound", () => {
    const lineLimit = MAX_MARKDOWN_BLOCKS + MAX_CODE_BLOCK_LINES + 2;
    const surface = Markdown({ source: "\n".repeat(lineLimit - 1) });

    expect(textOf(surface)).not.toContain(MARKDOWN_TRUNCATION_MARKER);
    expect(surface.children[0]?.props.text).toBe("no content");
  });

  it("retains parser work when growing chunk arrays are recreated", () => {
    const controller = new MarkdownController();
    const chunks: string[] = [];
    const sourceChunks = ["# title\n", "\n", "body ", "continues\n"];

    for (const chunk of sourceChunks) {
      chunks.push(chunk);
      controller.setChunks([...chunks]);
    }

    const snapshot = controller.snapshot;
    expect(snapshot.source).toBe(sourceChunks.join(""));
    expect(snapshot.blocks.map((block) => block.source)).toEqual(["title", "body continues"]);
    expect(snapshot.metrics.parsedCharacters).toBe(snapshot.source.length);
    expect(snapshot.metrics.resets).toBe(0);
  });

  it("resets chunk input when a recreated list changes its retained prefix", () => {
    const controller = new MarkdownController();
    controller.setChunks(["first\n"]);
    controller.setChunks(["second\n"]);

    expect(controller.snapshot.blocks.map((block) => block.source)).toEqual(["second"]);
    expect(controller.snapshot.metrics.resets).toBe(1);
  });

  it("accepts recreated chunk lists with a changed boundary", () => {
    const controller = new MarkdownController();
    controller.setChunks(["first"]);
    controller.setChunks(["fi", "rst\nnext"]);

    expect(controller.snapshot.source).toBe("first\nnext");
    expect(controller.snapshot.blocks.map((block) => block.source)).toEqual(["first", "next"]);
    expect(controller.snapshot.metrics.resets).toBe(0);
  });

  it("keeps fenced code bounded and semantically named", () => {
    const code = CodeBlock({ code: "const café = '😀';", language: "ts" });
    expect(code.props).toMatchObject({
      semantics: { role: "region", name: "ts code", description: "ts" },
    });
    expect(textOf(code)).toContain("café");
    expect(textOf(code)).toContain("😀");
  });

  it("routes fenced code through the canonical bounded CodeBlock", () => {
    const source = Array.from(
      { length: MAX_CODE_BLOCK_LINES },
      (_, index) => `const value${String(index)} = 1;`,
    ).join("\n");
    const direct = CodeBlock({ code: source, language: "ts" });
    const fenced = Markdown({ source: `\`\`\`ts\n${source}\n\`\`\`` });

    expect(textOf(fenced)).toContain(CODE_TRUNCATION_MARKER);
    expect(textOf(fenced)).toContain(textOf(direct).slice(0, 128));
    expect(fenced.children[0]?.props.semantics).toMatchObject({
      role: "region",
      name: "ts code",
      description: "ts",
    });
  });

  it("shares provider sanitization and token truncation for direct and fenced code", () => {
    const source = "const value = \u001b[31m;";
    const calls: Array<{ readonly language?: string; readonly line: string }> = [];
    const highlighter: CodeHighlighter = (line, context) => {
      calls.push({ line, language: context.language });
      return [{ kind: "keyword", text: line }];
    };

    const direct = CodeBlock({ code: source, language: "ts", highlighter });
    const fenced = Markdown({ source: `\`\`\`ts\n${source}\n\`\`\``, highlighter });

    expect(calls).toEqual([
      { line: "const value =  [31m;", language: "ts" },
      { line: "const value =  [31m;", language: "ts" },
    ]);
    expect(textOf(fenced)).toBe(textOf(direct));
    expect(textOf(fenced)).toContain("const value =  [31m;");
    expect(textOf(fenced)).not.toContain("\u001b");
    expect(fenced.children[0]?.children[0]?.children[0]?.props.className).toBe(
      direct.children[0]?.children[0]?.props.className,
    );

    const overflowTokens: readonly CodeToken[] = Array.from(
      { length: MAX_CODE_BLOCK_TOKENS + 1 },
      () => ({ kind: "plain" as const, text: "" }),
    );
    const truncatingHighlighter: CodeHighlighter = () => overflowTokens;
    const directTruncated = CodeBlock({
      code: source,
      language: "ts",
      highlighter: truncatingHighlighter,
    });
    const fencedTruncated = Markdown({
      source: `\`\`\`ts\n${source}\n\`\`\``,
      highlighter: truncatingHighlighter,
    });

    expect(textOf(fencedTruncated)).toBe(textOf(directTruncated));
    expect(textOf(fencedTruncated)).toContain(CODE_TRUNCATION_MARKER);
  });

  it("materializes at most the requested transcript window from ten thousand rows", () => {
    const controller = new TranscriptController({ maxEntries: 10_000 });
    expect(
      controller.append(
        Array.from({ length: 10_000 }, (_, index) => ({
          id: index,
          content: `entry ${index}`,
          kind: "plain" as const,
          role: "tool" as const,
        })),
      ).ok,
    ).toBe(true);
    const surface = Transcript({ controller, maxMaterialized: 24 });

    expect(surface.children).toHaveLength(24);
    expect(surface.children.every((child) => semanticRole(child) === "listitem")).toBe(true);
    expect(surface.props).toMatchObject({
      semantics: { role: "log", value: "10000 entries", description: "following tail" },
    });
  });

  it("keeps direct transcript payloads and semantic previews bounded", () => {
    const content = "😀".repeat(100_000);
    const surface = Transcript({
      entries: Array.from({ length: 200 }, (_, index) => ({
        id: index,
        content,
        kind: "plain" as const,
        role: "assistant" as const,
      })),
      maxMaterialized: 8,
    });

    expect(surface.children).toHaveLength(8);
    const first = childAt(surface, 0);
    expect(typeof semanticValue(first)).toBe("string");
    expect(String(semanticValue(first)).length).toBeLessThanOrEqual(
      MAX_TRANSCRIPT_SEMANTIC_PREVIEW_LENGTH,
    );
  });

  it("makes transcript overflow observable without expanding the render window", () => {
    const directEntries = Array.from({ length: 17 }, (_, index) => ({
      id: index,
      content: "x".repeat(1_000_000),
      kind: "plain" as const,
    }));
    const direct = Transcript({ entries: directEntries, maxMaterialized: 2 });

    expect(direct.children).toHaveLength(2);
    expect(direct.props).toMatchObject({
      semantics: {
        role: "log",
        value: "17 entries",
        description: "following tail; older entries omitted",
      },
    });

    const controller = new TranscriptController({ maxEntries: 2 });
    expect(
      controller.append(directEntries.slice(0, 3).map((entry) => ({ ...entry, content: "entry" })))
        .ok,
    ).toBe(true);
    const controlled = Transcript({ controller });
    expect(controlled.props).toMatchObject({
      semantics: {
        value: "2 entries",
        description: "following tail; older entries omitted",
      },
    });
    expect(textOf(controlled)).toContain(TRANSCRIPT_TRUNCATION_MARKER);
    expect(controlled.children.length).toBeLessThanOrEqual(128);
  });

  it("renders keyed diff entries beside Markdown and code states", () => {
    const surface = Transcript({
      entries: [
        { id: "md", content: "# heading", kind: "markdown" },
        { id: "code", content: "const ok = true;", kind: "code", language: "ts" },
        {
          id: "diff",
          content: "@@ -1 +1 @@\n-old\n+new",
          kind: "diff",
        },
      ],
    });

    expect(textOf(surface)).toContain("heading");
    expect(textOf(surface)).toContain("const ok = true;");
    expect(textOf(surface)).toContain("+new");
  });

  it("keeps transcript row keys stable while keyed content updates", () => {
    const controller = new TranscriptController({
      entries: [
        { id: "one", content: "one", kind: "plain" },
        { id: "two", content: "two", kind: "plain" },
      ],
    });
    const first = Transcript({ controller, maxMaterialized: 2 });
    const updated = controller.update("two", { content: "two revised" });
    expect(updated.ok).toBe(true);
    const second = Transcript({ controller, maxMaterialized: 2 });

    const firstKeys = first.children.map((child) => child.key);
    expect(firstKeys).toHaveLength(2);
    expect(firstKeys.every((key) => key?.startsWith("sytui:transcript-entry:") === true)).toBe(
      true,
    );
    expect(new Set(firstKeys).size).toBe(firstKeys.length);
    expect(second.children.map((child) => child.key)).toEqual(firstKeys);
    expect(textOf(second)).toContain("two revised");
  });

  it.each([20, 40, 80, 120])("keeps transcript semantics visible at %i columns", (columns) => {
    const surface = Transcript({
      entries: [{ id: "unicode", content: "assistant: café 😀", kind: "plain" }],
    });
    const rendered = renderAt(surface, columns);
    expect(rendered.cellFrame).toMatchObject({ columns, rows: 12 });
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "log")).toBe(true);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "listitem")).toBe(true);
  });

  it("shows explicit empty, loading, and error states", () => {
    expect(Transcript({ entries: [] }).children[0]?.props).toMatchObject({
      semantics: { role: "status", value: "no messages" },
    });
    expect(Transcript({ status: "loading" }).children[0]?.props).toMatchObject({
      semantics: { role: "status", live: "polite", value: "loading messages..." },
    });
    expect(
      Transcript({ status: "error", message: "retry connection" }).children[0]?.props,
    ).toMatchObject({
      semantics: { role: "status", live: "assertive", value: "retry connection" },
    });
  });
});
