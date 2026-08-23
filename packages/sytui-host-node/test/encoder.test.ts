import { describe, expect, it, vi } from "vitest";

import {
  composeCellFrame,
  DEFAULT_THEME,
  MAX_HYPERLINK_URI_LENGTH,
  renderScene,
  type CellFrameInput,
} from "@sytui/core";
import {
  encodeTerminalTransaction,
  resolveEncoderProfile,
  type TerminalEncoderInput,
} from "../src/index.ts";
import { indexFrameLinks } from "../src/encoder-links.ts";
import {
  SYTUI_CORE_REVISION,
  validateContractValue,
  type CapabilitySnapshot,
  type CellFrame,
  type ResourceProfile,
  type RouteEvidence,
  type SceneSnapshot,
  type TerminalTransaction,
} from "@sytui/spec";
import { createVirtualScreen } from "./virtual-screen.ts";

const HASH_A = "a".repeat(64);

function frame(
  frameId: string,
  rows: readonly string[],
  options: Readonly<{
    readonly cursor?: CellFrameInput["cursor"];
    readonly link?: boolean;
  }> = {},
): CellFrame {
  const columns = Math.max(...rows.map((row) => row.length), 1);
  const frameInput: CellFrameInput = {
    frameId,
    sceneRevision: "1",
    columns,
    rows: rows.length,
    unicodeProfileHash: HASH_A,
    themeProfileHash: HASH_A,
    cursor: options.cursor ?? null,
    links: options.link === true ? [{ id: "docs", uri: "https://example.test/docs" }] : [],
    spans: rows.flatMap((text, row) =>
      text.length === 0
        ? []
        : [
            {
              id: `row-${row}`,
              row,
              startColumn: 0,
              width: text.length,
              text,
              linkId: options.link === true ? "docs" : null,
              semanticOwner: "surface",
              hitOwner: null,
            },
          ],
    ),
  };
  const result = composeCellFrame(frameInput);
  if (!result.ok) throw new Error(`unexpected frame failure: ${result.error.code}`);
  return result.value;
}

function frameWithUnsafeLink(frameId: string, rows: readonly string[], uri: string): CellFrame {
  const target = frame(frameId, rows, { link: true });
  const link = target.links[0];
  if (link === undefined) throw new Error("expected a link record");
  return Object.freeze({
    ...target,
    links: Object.freeze([{ ...link, uri }]),
  });
}

function frameWithOversizedLinkTable(): CellFrame {
  const target = frame("1", [""]);
  const uri = `https://${"a".repeat(MAX_HYPERLINK_URI_LENGTH - 8)}`;
  return Object.freeze({
    ...target,
    links: Object.freeze(Array.from({ length: 65 }, (_, index) => ({ id: String(index), uri }))),
  });
}

function segmentedFrame(
  frameId: string,
  text: string,
  columns = Math.max(text.length, 1),
  cursor: CellFrameInput["cursor"] = null,
): CellFrame {
  const spans = Array.from(text).map((character, column) => ({
    id: `cell-${column}`,
    row: 0,
    startColumn: column,
    width: 1,
    text: character,
    semanticOwner: "surface",
    hitOwner: null,
  }));
  return requireFrame(
    composeCellFrame({
      frameId,
      sceneRevision: "1",
      columns,
      rows: 1,
      unicodeProfileHash: HASH_A,
      themeProfileHash: HASH_A,
      cursor,
      spans,
    }),
  );
}

function defaultThemeFrame(): CellFrame {
  const baseStyle = {
    interaction: { disabled: false, focusable: false, pointerEvents: "auto" as const },
    layout: {
      direction: "column" as const,
      gap: 0,
      height: { kind: "auto" as const },
      overflow: "visible" as const,
      padding: 0,
      width: { kind: "auto" as const },
    },
  };
  const scene: SceneSnapshot = {
    baseRevision: null,
    nodes: [
      {
        bindings: [],
        children: ["2"],
        id: "1",
        kind: "View",
        portalTarget: null,
        props: { kind: "view", label: null },
        semantics: null,
        style: {
          ...baseStyle,
          layout: {
            ...baseStyle.layout,
            height: { kind: "fraction", weight: 1 },
            width: { kind: "fraction", weight: 1 },
          },
          paint: { background: "default", emphasis: [], foreground: "default" },
        },
      },
      {
        bindings: [],
        children: [],
        id: "2",
        kind: "Text",
        portalTarget: null,
        props: { kind: "text", selectable: false, text: "ok" },
        semantics: null,
        style: {
          ...baseStyle,
          paint: { background: "surface", emphasis: [], foreground: "text" },
        },
      },
    ],
    revision: "1",
    roots: [{ nodeId: "1", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [{ columns: 2, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 1 }],
  };
  const rendered = renderScene(scene, {
    theme: DEFAULT_THEME,
    viewport: { columns: 2, rows: 1 },
  });
  if (!rendered.ok)
    throw new Error(`unexpected default theme render failure: ${rendered.error.code}`);
  return rendered.value.frame;
}

function routeEvidence(): RouteEvidence {
  return {
    routeId: "test-route",
    routeGeneration: "1",
    observedAt: "1",
    topology: [
      {
        kind: "terminal",
        name: "test-terminal",
        version: "0.1",
        configurationHash: HASH_A,
      },
    ],
  };
}

function capabilities(osc8 = false): CapabilitySnapshot {
  return {
    routeGeneration: "1",
    evidence: [
      {
        feature: osc8 ? "osc-8" : "mouse",
        state: "observed",
        source: "route-observation",
        routeGeneration: "1",
        recognition: "confirmed",
        conflict: false,
      },
    ],
  };
}

function synchronizedCapabilities(): CapabilitySnapshot {
  const baseline = capabilities();
  return {
    ...baseline,
    evidence: [
      ...baseline.evidence,
      {
        feature: "sync-output",
        state: "observed",
        source: "route-observation",
        routeGeneration: "1",
        recognition: "confirmed",
        conflict: false,
      },
    ],
  };
}

function resource(overrides: Readonly<Partial<ResourceProfile>> = {}): ResourceProfile {
  return {
    profileId: "test",
    revision: "0.1",
    memoryBytes: 1_048_576,
    stackBytes: 65_536,
    executionMicros: 100_000,
    hostCallMicros: 10_000,
    messageBytes: 1_048_576,
    sceneNodes: 256,
    sceneDepth: 32,
    pendingTasks: 8,
    eventsPerSecond: 100,
    outputBytes: 1_048_576,
    terminalOperations: 4096,
    writeBoundaries: 4096,
    persistentStateBytes: 0,
    restartsPerMinute: 3,
    ...overrides,
  };
}

function input(
  targetFrame: CellFrame,
  profile: TerminalEncoderInput["profile"],
  overrides: Readonly<Partial<TerminalEncoderInput>> = {},
): TerminalEncoderInput {
  return {
    transactionId: "1",
    modeEpoch: "1",
    targetFrame,
    routeEvidence: routeEvidence(),
    capabilitySnapshot: capabilities(),
    resourceProfile: resource(),
    profile,
    ...overrides,
  };
}

function requireTransaction(
  result: ReturnType<typeof encodeTerminalTransaction>,
): TerminalTransaction {
  if (!result.ok) throw new Error(`unexpected encoder failure: ${result.error.code}`);
  return result.value;
}

function requireFrame(result: ReturnType<typeof composeCellFrame>): CellFrame {
  if (!result.ok) throw new Error(`unexpected frame failure: ${result.error.code}`);
  return result.value;
}

function requireLinkBytes(indexed: ReturnType<typeof indexFrameLinks>, id: string): Uint8Array {
  const linkBytesValue = indexed.linkBytes.get(id);
  if (linkBytesValue === undefined) throw new Error(`expected link bytes for ${id}`);
  return linkBytesValue;
}

function outOfOrderFrame(frameId: string): CellFrame {
  return requireFrame(
    composeCellFrame({
      frameId,
      sceneRevision: "1",
      columns: 6,
      rows: 2,
      unicodeProfileHash: HASH_A,
      themeProfileHash: HASH_A,
      spans: [
        {
          id: "second-row",
          row: 1,
          startColumn: 0,
          width: 6,
          text: "second",
          semanticOwner: "surface",
          hitOwner: null,
        },
        {
          id: "late-first-row",
          row: 0,
          startColumn: 3,
          width: 3,
          text: "DEF",
          semanticOwner: "surface",
          hitOwner: null,
        },
        {
          id: "early-first-row",
          row: 0,
          startColumn: 0,
          width: 3,
          text: "ABC",
          semanticOwner: "surface",
          hitOwner: null,
        },
      ],
    }),
  );
}

function movedSparseSpanFrame(frameId: string, middleStart: number): CellFrame {
  return requireFrame(
    composeCellFrame({
      frameId,
      sceneRevision: "1",
      columns: 10,
      rows: 1,
      unicodeProfileHash: HASH_A,
      themeProfileHash: HASH_A,
      spans: [
        {
          id: "prefix",
          row: 0,
          startColumn: 0,
          width: 2,
          text: "ab",
          semanticOwner: "surface",
          hitOwner: null,
        },
        {
          id: "middle",
          row: 0,
          startColumn: middleStart,
          width: 2,
          text: "cd",
          semanticOwner: "surface",
          hitOwner: null,
        },
        {
          id: "suffix",
          row: 0,
          startColumn: 8,
          width: 2,
          text: "ef",
          semanticOwner: "surface",
          hitOwner: null,
        },
      ],
    }),
  );
}

function largeSparseRowFrame(
  frameId: string,
  spanCount: number,
  changedIndex: number,
  changedText: string,
): CellFrame {
  return requireFrame(
    composeCellFrame({
      frameId,
      sceneRevision: "1",
      columns: spanCount * 2,
      rows: 1,
      unicodeProfileHash: HASH_A,
      themeProfileHash: HASH_A,
      spans: Array.from({ length: spanCount }, (_, index) => ({
        id: `cell-${index}`,
        row: 0,
        startColumn: index * 2,
        width: 1,
        text: index === changedIndex ? changedText : "x",
        semanticOwner: "surface",
        hitOwner: null,
      })),
    }),
  );
}

function colorFrame(foreground: string, background = "default"): CellFrame {
  return requireFrame(
    composeCellFrame({
      frameId: "1",
      sceneRevision: "1",
      columns: 2,
      rows: 1,
      unicodeProfileHash: HASH_A,
      themeProfileHash: HASH_A,
      styles: [{ id: "color", foreground, background, attributes: [] }],
      spans: [
        {
          id: "content",
          row: 0,
          startColumn: 0,
          width: 2,
          text: "ok",
          styleId: "color",
          semanticOwner: "surface",
          hitOwner: null,
        },
      ],
    }),
  );
}

function bytes(transaction: TerminalTransaction): number[] {
  return [...Buffer.from(transaction.encodedBase64, "base64")];
}

function isTextOperation(
  operation: TerminalTransaction["operations"][number],
): operation is Extract<TerminalTransaction["operations"][number], { readonly kind: "text" }> {
  return operation.kind === "text";
}

function csi(payload: string): number[] {
  return [0x1b, 0x5b, ...new TextEncoder().encode(payload)];
}

describe("SyTUI terminal encoder", () => {
  it("emits a deterministic full ANSI transaction with exact control bytes", () => {
    const transaction = requireTransaction(
      encodeTerminalTransaction(input(frame("1", ["hi"]), { kind: "ansi" })),
    );

    expect(bytes(transaction)).toEqual([
      ...csi("2J"),
      ...csi("1;1H"),
      ...csi("0;39;49m"),
      0x68,
      0x69,
      ...csi("0m"),
      ...csi("K"),
      ...csi("1;1H"),
      ...csi("?25l"),
    ]);
    expect(transaction.operations).toEqual([
      { kind: "erase", cells: 2 },
      { kind: "cursor", column: 0, row: 0 },
      { kind: "style", styleId: "0" },
      { kind: "text", text: "hi" },
      { kind: "style", styleId: "0" },
      { kind: "erase", cells: 2 },
      { kind: "cursor", column: 0, row: 0 },
    ]);
    expect(transaction.acceptedByteOffset).toBe(0);
    expect(transaction.writerState).toBe("idle");
    expect(transaction.outcome).toBe("pending");
    expect(validateContractValue("TerminalTransaction", transaction)).toMatchObject({ ok: true });
  });

  it("wraps complete ANSI transactions only after synchronized output is observed", () => {
    const transaction = requireTransaction(
      encodeTerminalTransaction(
        input(
          frame("1", ["hi"]),
          { kind: "ansi" },
          {
            capabilitySnapshot: synchronizedCapabilities(),
          },
        ),
      ),
    );
    const output = new TextDecoder().decode(Uint8Array.from(bytes(transaction)));

    expect(output).toBe(
      "\u001b[?2026h\u001b[2J\u001b[1;1H\u001b[0;39;49mhi\u001b[0m\u001b[K\u001b[1;1H\u001b[?25l\u001b[?2026l",
    );
    expect(transaction.operations[0]).toEqual({
      kind: "feature",
      feature: "sync-output",
      enabled: true,
    });
    expect(transaction.operations.at(-1)).toEqual({
      kind: "feature",
      feature: "sync-output",
      enabled: false,
    });
    expect(validateContractValue("TerminalTransaction", transaction)).toMatchObject({ ok: true });
  });

  it("fails closed without returning a partially wrapped transaction", () => {
    const result = encodeTerminalTransaction(
      input(
        frame("1", ["hi"]),
        { kind: "ansi" },
        {
          capabilitySnapshot: synchronizedCapabilities(),
          resourceProfile: resource({ outputBytes: 16 }),
        },
      ),
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
  });

  it("suppresses NO_COLOR SGR colors without removing interactive output", () => {
    const target = requireFrame(
      composeCellFrame({
        frameId: "1",
        sceneRevision: "1",
        columns: 2,
        rows: 1,
        unicodeProfileHash: HASH_A,
        themeProfileHash: HASH_A,
        cursor: { column: 1, row: 0, visible: true, shape: "bar" },
        styles: [
          {
            id: "accent",
            foreground: "red",
            background: "blue",
            attributes: ["bold"],
          },
        ],
        links: [{ id: "docs", uri: "https://example.test/docs" }],
        spans: [
          {
            id: "content",
            row: 0,
            startColumn: 0,
            width: 2,
            text: "hi",
            styleId: "accent",
            linkId: "docs",
            semanticOwner: "surface",
            hitOwner: null,
          },
        ],
      }),
    );
    const transaction = requireTransaction(
      encodeTerminalTransaction(
        input(
          target,
          {
            kind: "terminfo",
            name: "xterm-256color",
            noColor: true,
            osc8: true,
          },
          { capabilitySnapshot: capabilities(true) },
        ),
      ),
    );

    expect(new TextDecoder().decode(Uint8Array.from(bytes(transaction)))).toBe(
      "\u001b[2J\u001b[1;1H\u001b[0;1m\u001b]8;;https://example.test/docs\u0007hi\u001b]8;;\u0007\u001b[0m\u001b[K\u001b[1;2H\u001b[?25h",
    );
    expect(transaction.operations).toContainEqual({ kind: "style", styleId: "1" });
    expect(transaction.operations).toContainEqual({ kind: "link", linkId: "0" });
    expect(transaction.operations).toContainEqual({ kind: "cursor", column: 1, row: 0 });
    const output = new TextDecoder().decode(Uint8Array.from(bytes(transaction)));
    expect(output).not.toContain("\u001b[38");
    expect(output).not.toContain("\u001b[48");
  });

  it("emits typed ANSI256 and truecolor values at their declared capability", () => {
    const target = colorFrame("truecolor:ff0000", "ansi256:21");
    const truecolor = requireTransaction(
      encodeTerminalTransaction(input(target, { kind: "ansi", colorDepth: "truecolor" })),
    );
    const ansi256 = requireTransaction(
      encodeTerminalTransaction(input(target, { kind: "ansi", colorDepth: "ansi256" })),
    );

    const truecolorOutput = new TextDecoder().decode(Uint8Array.from(bytes(truecolor)));
    const ansi256Output = new TextDecoder().decode(Uint8Array.from(bytes(ansi256)));
    expect(truecolorOutput).toContain("\u001b[0;38;2;255;0;0;48;5;21m");
    expect(ansi256Output).toContain("\u001b[0;38;5;196;48;5;21m");
  });

  it("lowers typed colors deterministically to ANSI16", () => {
    const target = colorFrame("truecolor:ff0000", "ansi256:21");
    const transaction = requireTransaction(
      encodeTerminalTransaction(input(target, { kind: "ansi", colorDepth: "ansi16" })),
    );

    expect(new TextDecoder().decode(Uint8Array.from(bytes(transaction)))).toContain(
      "\u001b[0;91;44m",
    );
  });

  it("rejects malformed typed colors instead of silently defaulting them", () => {
    const target = colorFrame("truecolor:12345");

    expect(encodeTerminalTransaction(input(target, { kind: "ansi" }))).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
        received: ["foreground=truecolor:12345"],
      },
    });
  });

  it("uses the baseline for deterministic incremental rows", () => {
    const baseline = frame("1", ["hi"]);
    const transaction = requireTransaction(
      encodeTerminalTransaction(
        input(frame("2", ["ho"]), { kind: "ansi" }, { baselineFrame: baseline }),
      ),
    );

    expect(transaction.baselineFrameId).toBe("1");
    expect(bytes(transaction)).not.toContain(0x4a);
    expect(transaction.operations).toContainEqual({ kind: "text", text: "ho" });
  });

  it("emits a true no-op when the target matches the accepted baseline", () => {
    const baseline = frame("1", ["same"], {
      cursor: { column: 2, row: 0, visible: true, shape: "bar" },
    });
    const transaction = requireTransaction(
      encodeTerminalTransaction(
        input(
          frame("2", ["same"], {
            cursor: { column: 2, row: 0, visible: true, shape: "bar" },
          }),
          { kind: "ansi" },
          {
            baselineFrame: baseline,
            capabilitySnapshot: synchronizedCapabilities(),
          },
        ),
      ),
    );

    expect(bytes(transaction)).toEqual([]);
    expect(transaction.operations).toEqual([]);
    expect(transaction.writeBoundaries).toEqual([]);
    expect(transaction.baselineFrameId).toBe("1");
    expect(validateContractValue("TerminalTransaction", transaction)).toMatchObject({ ok: true });
  });

  it("updates only changed cell runs while retaining unchanged terminal cells", () => {
    const baseline = segmentedFrame("1", "abcdefghij");
    const target = segmentedFrame("2", "abcXefghij");
    const transaction = requireTransaction(
      encodeTerminalTransaction(input(target, { kind: "ansi" }, { baselineFrame: baseline })),
    );
    const output = new TextDecoder().decode(Uint8Array.from(bytes(transaction)));
    const screen = createVirtualScreen(10, 1);
    screen.apply(
      Uint8Array.from(
        bytes(requireTransaction(encodeTerminalTransaction(input(baseline, { kind: "ansi" })))),
      ),
    );
    screen.apply(Uint8Array.from(bytes(transaction)));

    expect(output).toContain("\u001b[1;4H");
    expect(output).not.toContain("\u001b[1;1H\u001b[2K");
    expect(screen.snapshot().rows).toEqual(["abcXefghij"]);
  });

  it("emits the unchanged suffix after a changed row prefix", () => {
    const baseline = segmentedFrame("1", "before", 6);
    const target = segmentedFrame("2", "after", 6);
    const transaction = requireTransaction(
      encodeTerminalTransaction(input(target, { kind: "ansi" }, { baselineFrame: baseline })),
    );
    const screen = createVirtualScreen(6, 1);
    screen.apply(
      Uint8Array.from(
        bytes(requireTransaction(encodeTerminalTransaction(input(baseline, { kind: "ansi" })))),
      ),
    );
    screen.apply(Uint8Array.from(bytes(transaction)));

    const emittedText = transaction.operations
      .filter(isTextOperation)
      .map((operation) => operation.text)
      .join("");
    expect(emittedText).toContain("after");
    expect(screen.snapshot().rows).toEqual(["after "]);
  });

  it("expands changed runs across grapheme continuation cells and clears suffixes", () => {
    const baseline = requireFrame(
      composeCellFrame({
        frameId: "1",
        sceneRevision: "1",
        columns: 5,
        rows: 1,
        unicodeProfileHash: HASH_A,
        themeProfileHash: HASH_A,
        spans: [
          {
            id: "wide",
            row: 0,
            startColumn: 0,
            width: 2,
            text: "界",
            semanticOwner: "surface",
            hitOwner: null,
          },
          {
            id: "tail",
            row: 0,
            startColumn: 2,
            width: 3,
            text: "abc",
            semanticOwner: "surface",
            hitOwner: null,
          },
        ],
      }),
    );
    const target = requireFrame(
      composeCellFrame({
        frameId: "2",
        sceneRevision: "1",
        columns: 5,
        rows: 1,
        unicodeProfileHash: HASH_A,
        themeProfileHash: HASH_A,
        spans: [
          {
            id: "wide",
            row: 0,
            startColumn: 0,
            width: 2,
            text: "界",
            semanticOwner: "surface",
            hitOwner: null,
          },
          {
            id: "tail",
            row: 0,
            startColumn: 2,
            width: 1,
            text: "x",
            semanticOwner: "surface",
            hitOwner: null,
          },
        ],
      }),
    );
    const transaction = requireTransaction(
      encodeTerminalTransaction(input(target, { kind: "ansi" }, { baselineFrame: baseline })),
    );
    const output = new TextDecoder().decode(Uint8Array.from(bytes(transaction)));

    expect(output).toContain("\u001b[1;3H");
    expect(output).not.toContain("\u001b[1;2H");
    expect(transaction.operations).toContainEqual({ kind: "erase", cells: 2 });

    const screen = createVirtualScreen(5, 1);
    screen.apply(
      Uint8Array.from(
        bytes(requireTransaction(encodeTerminalTransaction(input(baseline, { kind: "ansi" })))),
      ),
    );
    screen.apply(Uint8Array.from(bytes(transaction)));
    expect(screen.snapshot().rows).toEqual(["界 x  "]);
  });

  it("re-renders an incremental row when a reused style or link changes", () => {
    const createStyledFrame = (frameId: string, foreground: string, uri: string): CellFrame =>
      requireFrame(
        composeCellFrame({
          frameId,
          sceneRevision: "1",
          columns: 4,
          rows: 1,
          unicodeProfileHash: HASH_A,
          themeProfileHash: HASH_A,
          styles: [
            {
              id: "accent",
              foreground,
              background: "default",
              attributes: [],
            },
          ],
          links: [{ id: "docs", uri }],
          spans: [
            {
              id: "content",
              row: 0,
              startColumn: 0,
              width: 4,
              text: "docs",
              styleId: "accent",
              linkId: "docs",
              semanticOwner: "surface",
              hitOwner: null,
            },
          ],
        }),
      );
    const baseline = createStyledFrame("1", "red", "https://example.test/old");
    const target = createStyledFrame("2", "green", "https://example.test/new");

    const transaction = requireTransaction(
      encodeTerminalTransaction(
        input(
          target,
          { kind: "ansi", osc8: true },
          {
            baselineFrame: baseline,
            capabilitySnapshot: capabilities(true),
            transactionId: "2",
          },
        ),
      ),
    );

    expect(transaction.operations).toContainEqual({ kind: "cursor", column: 0, row: 0 });
    expect(transaction.operations).toContainEqual({ kind: "text", text: "docs" });
    expect(bytes(transaction)).toContain(0x32);
    expect(new TextDecoder().decode(Uint8Array.from(bytes(transaction)))).toContain(
      "https://example.test/new",
    );
  });

  it("applies full and incremental ANSI frames to a virtual terminal", () => {
    const baseline = frame("1", ["hello", "world"]);
    const target = frame("2", ["hi", "there"], {
      cursor: { column: 1, row: 1, visible: false, shape: "bar" },
    });
    const screen = createVirtualScreen(5, 2);
    screen.apply(new TextEncoder().encode("xxxxx\nxxxxx"));
    const full = requireTransaction(encodeTerminalTransaction(input(baseline, { kind: "ansi" })));
    screen.apply(Uint8Array.from(bytes(full)));

    expect(screen.snapshot()).toMatchObject({
      rows: ["hello", "world"],
      cursor: { column: 0, row: 0, visible: false },
    });

    const incremental = requireTransaction(
      encodeTerminalTransaction(
        input(target, { kind: "ansi" }, { baselineFrame: baseline, transactionId: "2" }),
      ),
    );
    screen.apply(Uint8Array.from(bytes(incremental)));

    expect(screen.snapshot()).toEqual({
      rows: ["hi   ", "there"],
      cursor: { column: 1, row: 1, visible: false },
    });
  });

  it("renders the plain non-TTY path without escape bytes", () => {
    const transaction = requireTransaction(
      encodeTerminalTransaction(input(frame("1", ["one", "two"]), { kind: "plain" })),
    );
    const encoded = Uint8Array.from(bytes(transaction));
    const screen = createVirtualScreen(3, 2);

    expect(encoded).not.toContain(0x1b);
    screen.apply(encoded);
    expect(screen.snapshot().rows).toEqual(["one", "two"]);
  });

  it("positions spans and the cursor by declared terminal cell width", () => {
    const target = requireFrame(
      composeCellFrame({
        frameId: "1",
        sceneRevision: "1",
        columns: 4,
        rows: 1,
        unicodeProfileHash: HASH_A,
        themeProfileHash: HASH_A,
        cursor: { column: 2, row: 0, visible: true, shape: "bar" },
        spans: [
          {
            id: "wide",
            row: 0,
            startColumn: 0,
            width: 2,
            text: "界",
            semanticOwner: "surface",
            hitOwner: null,
          },
          {
            id: "tail",
            row: 0,
            startColumn: 2,
            width: 2,
            text: "ok",
            semanticOwner: "surface",
            hitOwner: null,
          },
        ],
      }),
    );
    const ansi = requireTransaction(encodeTerminalTransaction(input(target, { kind: "ansi" })));
    const plain = requireTransaction(encodeTerminalTransaction(input(target, { kind: "plain" })));
    const ansiOutput = new TextDecoder().decode(Uint8Array.from(bytes(ansi)));
    const plainOutput = new TextDecoder().decode(Uint8Array.from(bytes(plain)));

    expect(ansiOutput).toBe(
      "\u001b[2J\u001b[1;1H\u001b[0;39;49m界\u001b[1;3H\u001b[0;39;49mok\u001b[0m\u001b[K\u001b[1;3H\u001b[?25h",
    );
    expect(plainOutput).toBe("界ok");
    expect(plainOutput).not.toContain("\u001b");
  });

  it("encodes out-of-order spans in row-major order for plain and ANSI output", () => {
    const target = outOfOrderFrame("1");
    const plain = requireTransaction(encodeTerminalTransaction(input(target, { kind: "plain" })));
    expect(new TextDecoder().decode(Uint8Array.from(bytes(plain)))).toBe("ABCDEF\nsecond");

    const ansi = requireTransaction(encodeTerminalTransaction(input(target, { kind: "ansi" })));
    const screen = createVirtualScreen(6, 2);
    screen.apply(Uint8Array.from(bytes(ansi)));
    expect(screen.snapshot().rows).toEqual(["ABCDEF", "second"]);
  });

  it("keeps dense and sparse frame encoding row-indexed", () => {
    const denseRows = Array.from(
      { length: 24 },
      (_, row) => `dense${String(row).padStart(2, "0")}`,
    );
    const sparseRows = [
      "sparse0",
      "",
      "",
      "",
      "",
      "",
      "sparse1",
      "",
      "",
      "",
      "",
      "",
      "sparse2",
      "",
      "",
      "",
      "",
      "",
      "sparse3",
      "",
      "",
      "",
      "",
      "",
    ];
    const dense = frame("1", denseRows);
    const sparse = frame("2", sparseRows);
    const filterSpy = vi.spyOn(Array.prototype, "filter");
    const findSpy = vi.spyOn(Array.prototype, "find");

    try {
      const denseTransaction = requireTransaction(
        encodeTerminalTransaction(input(dense, { kind: "ansi" })),
      );
      const sparseTransaction = requireTransaction(
        encodeTerminalTransaction(input(sparse, { kind: "ansi" })),
      );
      expect(filterSpy).not.toHaveBeenCalled();
      expect(findSpy).not.toHaveBeenCalled();
      const denseScreen = createVirtualScreen(dense.columns, dense.rows);
      const sparseScreen = createVirtualScreen(sparse.columns, sparse.rows);
      denseScreen.apply(Uint8Array.from(bytes(denseTransaction)));
      sparseScreen.apply(Uint8Array.from(bytes(sparseTransaction)));

      expect(denseScreen.snapshot().rows).toEqual(denseRows);
      expect(sparseScreen.snapshot().rows).toEqual(
        sparseRows.map((row) => row.padEnd(sparse.columns, " ")),
      );
    } finally {
      filterSpy.mockRestore();
      findSpy.mockRestore();
    }
  });

  it("indexes canonical sparse frames without sorting", () => {
    const rows = Array.from({ length: 512 }, () => "");
    rows[0] = "top";
    rows[rows.length - 1] = "bottom";
    const sortSpy = vi.spyOn(Array.prototype, "toSorted");

    try {
      const transaction = requireTransaction(
        encodeTerminalTransaction(
          input(
            frame("1", rows),
            { kind: "ansi" },
            {
              resourceProfile: resource({ terminalOperations: 4096, writeBoundaries: 4096 }),
            },
          ),
        ),
      );

      expect(sortSpy).not.toHaveBeenCalled();
      expect(transaction.operations).toHaveLength(1 + rows.length * 3 + 5);
      const output = new TextDecoder().decode(Uint8Array.from(bytes(transaction)));
      expect(output).toContain("top");
      expect(output).toContain("bottom");
    } finally {
      sortSpy.mockRestore();
    }
  });

  it("sorts only when spans arrive out of row-major order", () => {
    const sortSpy = vi.spyOn(Array.prototype, "toSorted");

    try {
      const transaction = requireTransaction(
        encodeTerminalTransaction(input(outOfOrderFrame("1"), { kind: "ansi" })),
      );

      expect(sortSpy).toHaveBeenCalledTimes(1);
      const screen = createVirtualScreen(6, 2);
      screen.apply(Uint8Array.from(bytes(transaction)));
      expect(screen.snapshot().rows).toEqual(["ABCDEF", "second"]);
    } finally {
      sortSpy.mockRestore();
    }
  });

  it("diffs moved sparse spans without leaving stale cells", () => {
    const baseline = movedSparseSpanFrame("1", 4);
    const target = movedSparseSpanFrame("2", 5);
    const full = requireTransaction(encodeTerminalTransaction(input(baseline, { kind: "ansi" })));
    const incremental = requireTransaction(
      encodeTerminalTransaction(input(target, { kind: "ansi" }, { baselineFrame: baseline })),
    );
    const screen = createVirtualScreen(10, 1);
    screen.apply(Uint8Array.from(bytes(full)));
    screen.apply(Uint8Array.from(bytes(incremental)));

    expect(incremental.operations).toContainEqual({ kind: "cursor", column: 4, row: 0 });
    expect(screen.snapshot().rows).toEqual(["ab   cd ef"]);
  });

  it("keeps a bounded large sparse-row diff on the indexed sweep path", () => {
    const spanCount = 4096;
    const changedIndex = spanCount - 1;
    const baseline = largeSparseRowFrame("1", spanCount, -1, "y");
    const target = largeSparseRowFrame("2", spanCount, changedIndex, "y");
    const sortSpy = vi.spyOn(Array.prototype, "toSorted");

    try {
      const transaction = requireTransaction(
        encodeTerminalTransaction(input(target, { kind: "ansi" }, { baselineFrame: baseline })),
      );

      expect(sortSpy).not.toHaveBeenCalled();
      expect(transaction.operations).toEqual([
        { kind: "cursor", column: changedIndex * 2, row: 0 },
        { kind: "style", styleId: "0" },
        { kind: "text", text: "y" },
        { kind: "style", styleId: "0" },
      ]);
    } finally {
      sortSpy.mockRestore();
    }
  });

  it("falls back to visible text when OSC 8 is unavailable", () => {
    const transaction = requireTransaction(
      encodeTerminalTransaction(
        input(frame("1", ["docs"], { link: true }), { kind: "ansi", osc8: true }),
      ),
    );

    expect(bytes(transaction)).not.toContain(0x5d);
    expect(transaction.operations).not.toContainEqual({ kind: "link", linkId: "0" });
    expect(transaction.operations).toContainEqual({ kind: "text", text: "docs" });
  });

  it.each([
    "file:///tmp/sypi.txt",
    "javascript:alert(1)",
    "data:text/plain,unsafe",
    "https://example.test/\u001b]8;;evil\u0007",
  ])("keeps visible text and suppresses unsafe OSC 8 URI %s", (uri) => {
    const transaction = requireTransaction(
      encodeTerminalTransaction(
        input(
          frameWithUnsafeLink("1", ["docs"], uri),
          { kind: "ansi", osc8: true },
          { capabilitySnapshot: capabilities(true) },
        ),
      ),
    );
    const output = new TextDecoder().decode(Uint8Array.from(bytes(transaction)));

    expect(output).toContain("docs");
    expect(output).not.toContain("\u001b]8;;");
    expect(transaction.operations).not.toContainEqual({ kind: "link", linkId: "0" });
    expect(transaction.operations).not.toContainEqual({ kind: "link", linkId: null });
  });

  it.each(["http://example.test/docs", "https://example.test/docs", "mailto:docs@example.test"])(
    "emits OSC 8 for the safe URI scheme %s",
    (uri) => {
      const transaction = requireTransaction(
        encodeTerminalTransaction(
          input(
            frameWithUnsafeLink("1", ["docs"], uri),
            { kind: "ansi", osc8: true },
            { capabilitySnapshot: capabilities(true) },
          ),
        ),
      );
      const output = new TextDecoder().decode(Uint8Array.from(bytes(transaction)));

      expect(output).toContain(`\u001b]8;;${uri}\u0007`);
      expect(transaction.operations).toContainEqual({ kind: "link", linkId: "0" });
      expect(transaction.operations).toContainEqual({ kind: "link", linkId: null });
    },
  );

  it("emits OSC 8 only when the route evidence enables it", () => {
    const transaction = requireTransaction(
      encodeTerminalTransaction(
        input(
          frame("1", ["docs"], { link: true }),
          { kind: "ansi", osc8: true },
          {
            capabilitySnapshot: capabilities(true),
          },
        ),
      ),
    );

    expect(bytes(transaction)).toContain(0x5d);
    expect(transaction.operations).toContainEqual({ kind: "link", linkId: "0" });
    expect(transaction.operations).toContainEqual({ kind: "link", linkId: null });
  });

  it("does not materialize safe hyperlink records that no span references", () => {
    const unusedUri = `https://${"a".repeat(MAX_HYPERLINK_URI_LENGTH - 8)}`;
    const target = requireFrame(
      composeCellFrame({
        frameId: "1",
        sceneRevision: "1",
        columns: 4,
        rows: 1,
        unicodeProfileHash: HASH_A,
        themeProfileHash: HASH_A,
        cursor: null,
        links: [
          { id: "used", uri: "https://example.test/used" },
          { id: "unused", uri: unusedUri },
        ],
        spans: [
          {
            id: "content",
            row: 0,
            startColumn: 0,
            width: 4,
            text: "used",
            linkId: "used",
            semanticOwner: "surface",
            hitOwner: null,
          },
        ],
      }),
    );
    const transaction = requireTransaction(
      encodeTerminalTransaction(
        input(target, { kind: "ansi", osc8: true }, { capabilitySnapshot: capabilities(true) }),
      ),
    );
    const indexed = indexFrameLinks(target);
    const output = new TextDecoder().decode(Uint8Array.from(bytes(transaction)));

    expect(output).toContain("https://example.test/used");
    expect(output).not.toContain(unusedUri);
    expect(indexed.linkBytes.has("unused")).toBe(false);
  });

  it("snapshots a link URI before policy validation and OSC 8 materialization", () => {
    const target = frame("1", ["docs"], { link: true });
    let reads = 0;
    const uris = Object.freeze(["https://example.test/docs", "javascript:alert(1)"]);
    const link = {
      id: "0",
      get uri(): string {
        const uri = uris[Math.min(reads, 1)];
        reads += 1;
        return uri;
      },
    };
    const hostileFrame: CellFrame = Object.freeze({
      ...target,
      links: Object.freeze([link]),
    });

    const indexed = indexFrameLinks(hostileFrame);
    const linkBytes = requireLinkBytes(indexed, "0");
    expect(new TextDecoder().decode(linkBytes)).toBe("\u001b]8;;https://example.test/docs\u0007");
    expect(reads).toBe(1);
  });

  it("rejects an oversized unreferenced hyperlink table at the host boundary", () => {
    const result = encodeTerminalTransaction(
      input(frameWithOversizedLinkTable(), { kind: "ansi" }),
    );

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
  });

  it("closes an OSC 8 link before an unlinked span", () => {
    const linkedFrame = requireFrame(
      composeCellFrame({
        frameId: "1",
        sceneRevision: "1",
        columns: 2,
        rows: 1,
        unicodeProfileHash: HASH_A,
        themeProfileHash: HASH_A,
        cursor: null,
        links: [{ id: "docs", uri: "https://example.test/docs" }],
        spans: [
          {
            id: "linked",
            row: 0,
            startColumn: 0,
            width: 1,
            text: "a",
            linkId: "docs",
            semanticOwner: "surface",
            hitOwner: null,
          },
          {
            id: "plain",
            row: 0,
            startColumn: 1,
            width: 1,
            text: "b",
            linkId: null,
            semanticOwner: "surface",
            hitOwner: null,
          },
        ],
      }),
    );
    const transaction = requireTransaction(
      encodeTerminalTransaction(
        input(
          linkedFrame,
          { kind: "ansi", osc8: true },
          { capabilitySnapshot: capabilities(true) },
        ),
      ),
    );
    const linkOperations = transaction.operations.filter((operation) => operation.kind === "link");

    expect(linkOperations).toEqual([
      { kind: "link", linkId: "0" },
      { kind: "link", linkId: null },
    ]);
  });

  it("rejects output that exceeds the declared resource profile", () => {
    const result = encodeTerminalTransaction(
      input(
        frame("1", ["this is bounded text"]),
        { kind: "ansi" },
        {
          resourceProfile: resource({ outputBytes: 1 }),
        },
      ),
    );

    expect(result).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" } });
  });

  it("rejects oversized frame text before encoder materialization", () => {
    const target = frame("1", ["ok"]);
    const oversized = Object.freeze({
      ...target,
      spans: Object.freeze([{ ...target.spans[0], text: "x".repeat(1_000_001) }]),
    });

    expect(encodeTerminalTransaction(input(oversized, { kind: "plain" }))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
  });

  it("encodes the default theme frame after core color lowering", () => {
    const transaction = encodeTerminalTransaction(input(defaultThemeFrame(), { kind: "ansi" }));

    expect(transaction).toMatchObject({ ok: true });
  });

  it("rejects unknown CellFrame colors instead of defaulting them", () => {
    const target = requireFrame(
      composeCellFrame({
        frameId: "1",
        sceneRevision: "1",
        columns: 2,
        rows: 1,
        unicodeProfileHash: HASH_A,
        themeProfileHash: HASH_A,
        styles: [
          {
            id: "semantic",
            foreground: "dark-text",
            background: "default",
            attributes: [],
          },
        ],
        spans: [
          {
            id: "content",
            row: 0,
            startColumn: 0,
            width: 2,
            text: "ok",
            styleId: "semantic",
            linkId: null,
            semanticOwner: "surface",
            hitOwner: null,
          },
        ],
      }),
    );

    expect(encodeTerminalTransaction(input(target, { kind: "ansi" }))).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
        received: ["foreground=dark-text"],
      },
    });
  });

  it("refuses hex CellFrame colors until a newer contract is available", () => {
    const composed = requireFrame(
      composeCellFrame({
        frameId: "1",
        sceneRevision: "1",
        columns: 2,
        rows: 1,
        unicodeProfileHash: HASH_A,
        themeProfileHash: HASH_A,
        spans: [
          {
            id: "content",
            row: 0,
            startColumn: 0,
            width: 2,
            text: "ok",
            semanticOwner: "surface",
            hitOwner: null,
          },
        ],
      }),
    );
    const forged = {
      ...composed,
      styles: [
        {
          id: "0",
          foreground: "#123456",
          background: "default",
          attributes: [],
        },
      ],
    } as CellFrame;

    expect(encodeTerminalTransaction(input(forged, { kind: "ansi" }))).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
        received: ["foreground=#123456"],
      },
    });
  });

  it("reports whether a terminfo name uses the native-free fallback", () => {
    expect(resolveEncoderProfile({ kind: "terminfo", name: "xterm-256color" })).toMatchObject({
      kind: "ansi",
      colorDepth: "ansi256",
      usedFallback: false,
    });
    expect(resolveEncoderProfile({ kind: "terminfo", name: "xterm-truecolor" })).toMatchObject({
      kind: "ansi",
      colorDepth: "truecolor",
      usedFallback: false,
    });
    expect(resolveEncoderProfile({ kind: "terminfo", name: "unknown-term" })).toMatchObject({
      kind: "ansi",
      name: "ansi",
      usedFallback: true,
    });
  });
});
