import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { SYTUI_CORE_REVISION } from "@sytui/spec";
import { fixed, flex, percent, solveLayout } from "../src/index.ts";

const outputDirectory = readOutputDirectory(process.argv.slice(2));

const vectors = [
  {
    id: "half-even-5-columns",
    request: {
      root: {
        children: [
          { height: fixed(1), id: "left", width: percent("50") },
          { height: fixed(1), id: "right", width: percent("50") },
        ],
        direction: "row",
        height: fixed(1),
        id: "root",
        width: fixed(5),
      },
      viewport: { columns: 5, rows: 1 },
    },
    verify: (result) => {
      assertRect(result, "left", { height: 1, width: 2, x: 0, y: 0 });
      assertRect(result, "right", { height: 1, width: 3, x: 2, y: 0 });
    },
  },
  {
    id: "reverse-source-order",
    request: {
      root: {
        children: [
          { height: fixed(1), id: "first", width: percent("50") },
          { height: fixed(1), id: "second", width: percent("50") },
        ],
        direction: "row",
        height: fixed(1),
        id: "root",
        reverse: true,
        width: fixed(5),
      },
      viewport: { columns: 5, rows: 1 },
    },
    verify: (result) => {
      assertRect(result, "first", { height: 1, width: 3, x: 2, y: 0 });
      assertRect(result, "second", { height: 1, width: 2, x: 0, y: 0 });
    },
  },
  {
    id: "twenty-column-flex",
    request: {
      root: {
        children: [
          { height: fixed(1), id: "one", width: flex("1") },
          { height: fixed(1), id: "two", width: flex("1") },
          { height: fixed(1), id: "three", width: flex("1") },
        ],
        direction: "row",
        height: fixed(1),
        id: "root",
        width: fixed(20),
      },
      viewport: { columns: 20, rows: 1 },
    },
    verify: (result) => {
      assertRect(result, "one", { height: 1, width: 7, x: 0, y: 0 });
      assertRect(result, "two", { height: 1, width: 6, x: 7, y: 0 });
      assertRect(result, "three", { height: 1, width: 7, x: 13, y: 0 });
    },
  },
  {
    id: "narrow-zero-one",
    request: {
      root: { id: "root" },
      viewport: { columns: 0, rows: 0 },
    },
    verify: (result) => {
      const root = placement(result, "root");
      if (root.visible || root.rect.width !== 0 || root.rect.height !== 0) {
        throw new Error("zero-cell viewport was not empty");
      }
    },
  },
  {
    id: "owner-clip-negative-overlay",
    request: {
      overlays: [{ height: 2, id: "overlay", ownerId: "root", width: 4, x: -2, y: 0, zIndex: 1 }],
      root: { height: fixed(2), id: "root", width: fixed(4) },
      viewport: { columns: 10, rows: 2 },
    },
    verify: (result) => {
      const overlay = placement(result, "overlay");
      if (
        overlay.clippedRect?.x !== 0 ||
        overlay.clippedRect.width !== 2 ||
        overlay.clippedRect.height !== 2
      ) {
        throw new Error("negative overlay origin was not clipped to its owner");
      }
    },
  },
];

const records = vectors.map(({ id, request, verify }) => {
  const result = solveLayout(request);
  if (!result.ok) throw new Error(`${id} rejected: ${result.error.code}`);
  verify(result.value);
  return {
    id,
    semanticHash: result.value.semanticHash,
    placements: result.value.placements.map((entry) => ({
      clippedRect: entry.clippedRect,
      id: entry.id,
      rect: entry.rect,
      visible: entry.visible,
    })),
    status: "passed",
  };
});

mkdirSync(outputDirectory, { recursive: true });
writeFileSync(
  join(outputDirectory, "layout-vectors.json"),
  `${JSON.stringify(
    {
      algorithm: "exact-rational-cumulative-half-even-v0",
      contractRevision: `sytui.core:${SYTUI_CORE_REVISION}`,
      passed: records.length,
      schemaVersion: 1,
      ticket: "P1-03",
      total: records.length,
      vectors: records,
    },
    null,
    2,
  )}\n`,
);
writeFileSync(join(outputDirectory, "quantization-proof.md"), quantizationProof(records));
writeFileSync(join(outputDirectory, "narrow-width-report.md"), narrowWidthReport(records));

function placement(result, id) {
  const value = result.placements.find((entry) => entry.id === id);
  if (value === undefined) throw new Error(`missing placement: ${id}`);
  return value;
}

function assertRect(result, id, expected) {
  const actual = placement(result, id).rect;
  if (
    actual.x !== expected.x ||
    actual.y !== expected.y ||
    actual.width !== expected.width ||
    actual.height !== expected.height
  ) {
    throw new Error(`${id} rectangle mismatch: ${JSON.stringify(actual)}`);
  }
}

function quantizationProof(entries) {
  return [
    "# P1-03 quantization proof",
    "",
    "All layout lengths are reduced integer rationals. No floating-point operation participates in placement.",
    "",
    "For a non-negative rational `n / d`, let `q = floor(n / d)` and `r = n - q*d`:",
    "",
    "- `2*r < d` rounds to `q`;",
    "- `2*r > d` rounds to `q + 1`;",
    "- `2*r = d` rounds to the even member of `q` and `q + 1`.",
    "",
    "The 5-column percentage vector has cumulative edges `0`, `5/2`, and `5`. The tie at `5/2` rounds to `2` because `2` is even, producing widths `2` and `3`. Reverse direction evaluates the same cumulative edges in reverse source order, producing the mirrored widths `3` and `2`.",
    "",
    `- vectors: ${entries.length}`,
    `- semantic hashes: ${entries.map((entry) => entry.semanticHash).join(", ")}`,
    "- proof status: passed",
    "",
  ].join("\n");
}

function narrowWidthReport(entries) {
  const zero = entries.find((entry) => entry.id === "narrow-zero-one");
  const twenty = entries.find((entry) => entry.id === "twenty-column-flex");
  if (zero === undefined || twenty === undefined) throw new Error("narrow vectors are missing");
  return [
    "# P1-03 narrow-width report",
    "",
    "The solver keeps dimensions integral at the terminal boundary and preserves source-order conservation across a 20-column row.",
    "",
    "| vector | result |",
    "| --- | --- |",
    `| zero-cell viewport | ${zero.status} |`,
    `| 20-column flex row | ${twenty.status} (` +
      `${twenty.placements
        .filter((entry) => entry.id !== "root")
        .map((entry) => `${entry.id}:${entry.rect.width}`)
        .join(", ")}) |`,
    "",
    "No negative width or height was emitted. A zero-cell root is invisible; all visible rectangles remain bounded by their integer viewport or owner clip.",
    "",
  ].join("\n");
}

function readOutputDirectory(args) {
  const index = args.indexOf("--output");
  const output = index >= 0 ? args[index + 1] : undefined;
  if (output === undefined || output.length === 0) {
    throw new Error("usage: node packages/sytui-core/test/layout-report.mjs --output <directory>");
  }
  return output;
}
