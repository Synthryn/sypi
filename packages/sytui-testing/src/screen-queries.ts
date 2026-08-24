import type {
  AccessibilityNode,
  AccessibilitySnapshot,
  CellFrame,
  SemanticEvent,
  SemanticSnapshot,
} from "@sytui/spec";

import { captureFrameText } from "./component-renderer-screen.ts";
import type {
  ComponentTestScreenMatch,
  ComponentTestTextMatcher,
} from "./component-renderer-types.ts";

const MAX_QUERY_NODES = 4_096;
const MAX_QUERY_PROJECTIONS = 4_096;
const MAX_QUERY_TRACE = 4_096;
const MAX_QUERY_ROWS = 32_768;
const MAX_QUERY_SPANS = 65_536;
const MAX_QUERY_FRAME_CELLS = 1_000_000;
const MAX_QUERY_TEXT = 4_194_304;
const MAX_QUERY_MATCHER_TEXT = 16_384;

/** Limits applied before a query or assertion walks renderer-owned artifacts. */
export const SCREEN_QUERY_LIMITS = Object.freeze({
  maxFrameCells: MAX_QUERY_FRAME_CELLS,
  maxFrameRows: MAX_QUERY_ROWS,
  maxMatcherText: MAX_QUERY_MATCHER_TEXT,
  maxNodes: MAX_QUERY_NODES,
  maxProjections: MAX_QUERY_PROJECTIONS,
  maxSpans: MAX_QUERY_SPANS,
  maxText: MAX_QUERY_TEXT,
  maxTrace: MAX_QUERY_TRACE,
});

/** The renderer projection consumed by the public testing DSL. */
export interface ScreenQuerySource {
  readonly accessibility: AccessibilitySnapshot;
  readonly frame: CellFrame;
  readonly semantic: SemanticSnapshot;
}

export interface ScreenQueryTextOptions {
  /** String matchers are exact by default; set false for a substring match. */
  readonly exact?: boolean;
}

export interface ScreenQueryRoleOptions extends ScreenQueryTextOptions {
  readonly name?: ComponentTestTextMatcher;
}

export type ScreenQueryLabelOptions = ScreenQueryTextOptions;

export interface ScreenFrameAssertion {
  readonly columns?: number;
  readonly cursor?: ScreenCursorAssertion;
  readonly frameHash?: string;
  readonly rows?: number;
  readonly spanCount?: number;
  readonly spanTexts?: readonly string[];
  readonly text?: string;
}

export type ScreenCursorAssertion = null | Readonly<{
  readonly column: number;
  readonly row: number;
  readonly shape: "bar" | "block" | "underline";
  readonly visible: boolean;
}>;

export interface ScreenSemanticAssertion {
  readonly focusedNodeId?: string | null;
  readonly names?: readonly string[];
  readonly nodeCount?: number;
  readonly revision?: string;
  readonly roles?: readonly AccessibilityNode["role"][];
  readonly selectedNodeIds?: readonly string[];
  readonly traceKinds?: readonly SemanticEvent["kind"][];
  readonly traceLength?: number;
}

/** A bounded query and assertion surface for a component test render. */
export interface ScreenQueries {
  readonly text: string;
  captureText(): string;
  getByLabel(label: ComponentTestTextMatcher, options?: ScreenQueryLabelOptions): ScreenQueryMatch;
  getByRole(role: AccessibilityNode["role"], options?: ScreenQueryRoleOptions): ScreenQueryMatch;
  getByText(text: ComponentTestTextMatcher, options?: ScreenQueryTextOptions): ScreenQueryMatch;
  queryByLabel(
    label: ComponentTestTextMatcher,
    options?: ScreenQueryLabelOptions,
  ): ScreenQueryMatch | null;
  queryByRole(
    role: AccessibilityNode["role"],
    options?: ScreenQueryRoleOptions,
  ): ScreenQueryMatch | null;
  queryByText(
    text: ComponentTestTextMatcher,
    options?: ScreenQueryTextOptions,
  ): ScreenQueryMatch | null;
  assertFrame(expected: ScreenFrameAssertion): void;
  assertSemantic(expected: ScreenSemanticAssertion): void;
}

/** A semantic match, safe to pass to component-test interaction helpers. */
export type ScreenQueryMatch = ComponentTestScreenMatch;

export function createScreenQueries(source: ScreenQuerySource): ScreenQueries {
  const queries: ScreenQueries = {
    get text(): string {
      return captureText(source);
    },
    captureText: () => captureText(source),
    getByLabel: (label, options) => getByLabel(source, label, options),
    getByRole: (role, options) => getByRole(source, role, options),
    getByText: (text, options) => getByText(source, text, options),
    queryByLabel: (label, options) => queryByLabel(source, label, options),
    queryByRole: (role, options) => queryByRole(source, role, options),
    queryByText: (text, options) => queryByText(source, text, options),
    assertFrame: (expected) => assertScreenFrame(source, expected),
    assertSemantic: (expected) => assertScreenSemantic(source, expected),
  };
  return Object.freeze(queries);
}

/** Alias with test-library-style call syntax: `screen(renderer).getByRole(...)`. */
export function screen(source: ScreenQuerySource): ScreenQueries {
  return createScreenQueries(source);
}

export function getByText(
  source: ScreenQuerySource,
  text: ComponentTestTextMatcher,
  options: ScreenQueryTextOptions = {},
): ScreenQueryMatch {
  const match = queryByText(source, text, options);
  if (match !== null) return match;
  throw new Error(`screen: text ${matcherDescription(text)} not found`);
}

export function queryByText(
  source: ScreenQuerySource,
  text: ComponentTestTextMatcher,
  options: ScreenQueryTextOptions = {},
): ScreenQueryMatch | null {
  const matcher = checkedMatcher(text);
  const exact = options.exact ?? true;
  const accessibility = checkedAccessibility(source.accessibility);
  const nodes = new Map<string, AccessibilityNode>(
    accessibility.nodes.map((node) => [node.id, node] as const),
  );
  const matches: ScreenQueryMatch[] = [];
  for (const projection of accessibility.textualProjection) {
    if (!matchesText(projection.text, matcher, exact)) continue;
    const node = nodes.get(projection.nodeId);
    if (node !== undefined) matches.push(screenMatch(node, projection.text));
  }
  if (matches.length > 1) {
    throw new Error(`screen: text query matched ${matches.length} accessibility nodes`);
  }
  const match = matches[0];
  if (match !== undefined) return match;

  const visibleText = captureText(source);
  const visibleLine = visibleText.split("\n").find((line) => matchesText(line, matcher, exact));
  return visibleLine === undefined ? null : screenMatch(null, visibleLine);
}

export function getByRole(
  source: ScreenQuerySource,
  role: AccessibilityNode["role"],
  options: ScreenQueryRoleOptions = {},
): ScreenQueryMatch {
  const match = queryByRole(source, role, options);
  if (match !== null) return match;
  throw new Error(
    `screen: no ${role}${roleNameDescription(options.name)} accessibility node found`,
  );
}

export function queryByRole(
  source: ScreenQuerySource,
  role: AccessibilityNode["role"],
  options: ScreenQueryRoleOptions = {},
): ScreenQueryMatch | null {
  const matcher = options.name === undefined ? null : checkedMatcher(options.name);
  const exact = options.exact ?? true;
  const accessibility = checkedAccessibility(source.accessibility);
  const projections = new Map<string, string>(
    accessibility.textualProjection.map((projection) => [projection.nodeId, projection.text]),
  );
  const matches = accessibility.nodes.filter(
    (node) => node.role === role && (matcher === null || matchesText(node.name, matcher, exact)),
  );
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    throw new Error(
      `screen: ${matches.length} ${role}${roleNameDescription(options.name)} accessibility nodes found`,
    );
  }
  const node = matches[0];
  if (node === undefined) return null;
  return screenMatch(node, projections.get(node.id) ?? node.name);
}

export function getByLabel(
  source: ScreenQuerySource,
  label: ComponentTestTextMatcher,
  options: ScreenQueryLabelOptions = {},
): ScreenQueryMatch {
  const match = queryByLabel(source, label, options);
  if (match !== null) return match;
  throw new Error(`screen: label ${matcherDescription(label)} not found`);
}

export function queryByLabel(
  source: ScreenQuerySource,
  label: ComponentTestTextMatcher,
  options: ScreenQueryLabelOptions = {},
): ScreenQueryMatch | null {
  const matcher = checkedMatcher(label);
  const exact = options.exact ?? true;
  const accessibility = checkedAccessibility(source.accessibility);
  const projections = new Map<string, string>(
    accessibility.textualProjection.map((projection) => [projection.nodeId, projection.text]),
  );
  const matches = accessibility.nodes.filter((node) => matchesText(node.name, matcher, exact));
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    throw new Error(`screen: label query matched ${matches.length} accessibility nodes`);
  }
  const node = matches[0];
  if (node === undefined) return null;
  return screenMatch(node, projections.get(node.id) ?? node.name);
}

export function assertScreenFrame(source: ScreenQuerySource, expected: ScreenFrameAssertion): void {
  const frame = checkedFrame(source.frame);
  if (expected.columns !== undefined)
    assertSafeCount("frame columns", expected.columns, MAX_QUERY_FRAME_CELLS);
  if (expected.rows !== undefined) assertSafeCount("frame rows", expected.rows, MAX_QUERY_ROWS);
  if (expected.spanCount !== undefined)
    assertSafeCount("frame span count", expected.spanCount, MAX_QUERY_SPANS);
  if (expected.spanTexts !== undefined)
    checkedStrings("frame span texts", expected.spanTexts, MAX_QUERY_SPANS);
  if (expected.text !== undefined) checkedText("frame text", expected.text);
  if (expected.frameHash !== undefined) checkedText("frame hash", expected.frameHash);

  if (expected.columns !== undefined && frame.columns !== expected.columns) {
    throw assertionMismatch("frame columns", expected.columns, frame.columns);
  }
  if (expected.rows !== undefined && frame.rows !== expected.rows) {
    throw assertionMismatch("frame rows", expected.rows, frame.rows);
  }
  if (expected.spanCount !== undefined && frame.spans.length !== expected.spanCount) {
    throw assertionMismatch("frame span count", expected.spanCount, frame.spans.length);
  }
  if (expected.spanTexts !== undefined) {
    const actual = frame.spans.map((span) => span.text);
    assertSequence("frame span texts", expected.spanTexts, actual);
  }
  if (expected.text !== undefined) {
    const actual = captureFrameText(frame);
    if (actual !== expected.text) throw assertionMismatch("frame text", expected.text, actual);
  }
  if (expected.frameHash !== undefined && frame.frameHash !== expected.frameHash) {
    throw assertionMismatch("frame hash", expected.frameHash, frame.frameHash);
  }
  if (expected.cursor !== undefined) assertCursor(frame, expected.cursor);
}

export function assertScreenSemantic(
  source: ScreenQuerySource,
  expected: ScreenSemanticAssertion,
): void {
  const semantic = checkedSemantic(source.semantic);
  if (expected.nodeCount !== undefined)
    assertSafeCount("semantic node count", expected.nodeCount, MAX_QUERY_NODES);
  if (expected.traceLength !== undefined)
    assertSafeCount("semantic trace length", expected.traceLength, MAX_QUERY_TRACE);
  if (expected.names !== undefined) checkedStrings("semantic names", expected.names);
  if (expected.roles !== undefined) checkedStrings("semantic roles", expected.roles);
  if (expected.selectedNodeIds !== undefined)
    checkedStrings("semantic selected node IDs", expected.selectedNodeIds);
  if (expected.traceKinds !== undefined)
    checkedStrings("semantic trace kinds", expected.traceKinds);
  if (expected.revision !== undefined) checkedText("semantic revision", expected.revision);
  if (expected.focusedNodeId !== undefined && expected.focusedNodeId !== null)
    checkedText("semantic focused node ID", expected.focusedNodeId);

  if (expected.nodeCount !== undefined && semantic.nodes.length !== expected.nodeCount) {
    throw assertionMismatch("semantic node count", expected.nodeCount, semantic.nodes.length);
  }
  if (expected.names !== undefined) {
    assertSequence(
      "semantic names",
      expected.names,
      semantic.nodes.map((node) => node.semantics.name),
    );
  }
  if (expected.roles !== undefined) {
    assertSequence(
      "semantic roles",
      expected.roles,
      semantic.nodes.map((node) => node.semantics.role),
    );
  }
  if (expected.focusedNodeId !== undefined && semantic.focusedNodeId !== expected.focusedNodeId) {
    throw assertionMismatch(
      "semantic focused node ID",
      expected.focusedNodeId,
      semantic.focusedNodeId,
    );
  }
  if (expected.selectedNodeIds !== undefined) {
    assertSequence(
      "semantic selected node IDs",
      expected.selectedNodeIds,
      semantic.selectedNodeIds,
    );
  }
  if (expected.revision !== undefined && semantic.revision !== expected.revision) {
    throw assertionMismatch("semantic revision", expected.revision, semantic.revision);
  }
  if (expected.traceLength !== undefined && semantic.trace.length !== expected.traceLength) {
    throw assertionMismatch("semantic trace length", expected.traceLength, semantic.trace.length);
  }
  if (expected.traceKinds !== undefined) {
    assertSequence(
      "semantic trace kinds",
      expected.traceKinds,
      semantic.trace.map((event) => event.kind),
    );
  }
}

function captureText(source: ScreenQuerySource): string {
  return captureFrameText(checkedFrame(source.frame));
}

function checkedMatcher(value: ComponentTestTextMatcher): ComponentTestTextMatcher {
  if (typeof value === "string") {
    if (value.length > MAX_QUERY_MATCHER_TEXT) {
      throw new RangeError(`screen: query matcher exceeds ${MAX_QUERY_MATCHER_TEXT} characters`);
    }
    return value;
  }
  if (value.source.length > MAX_QUERY_MATCHER_TEXT) {
    throw new RangeError(`screen: query matcher exceeds ${MAX_QUERY_MATCHER_TEXT} characters`);
  }
  return value;
}

function checkedText(label: string, value: string): void {
  if (value.length > MAX_QUERY_TEXT) {
    throw new RangeError(`screen: ${label} exceeds ${MAX_QUERY_TEXT} characters`);
  }
}

function checkedStrings(
  label: string,
  values: readonly string[],
  maxEntries = MAX_QUERY_NODES,
): void {
  if (values.length > maxEntries) {
    throw new RangeError(`screen: ${label} exceeds ${maxEntries} entries`);
  }
  for (const value of values) checkedText(label, value);
}

function checkedAccessibility(snapshot: AccessibilitySnapshot): AccessibilitySnapshot {
  if (snapshot.nodes.length > MAX_QUERY_NODES) {
    throw new RangeError(`screen: accessibility nodes exceed ${MAX_QUERY_NODES}`);
  }
  if (snapshot.textualProjection.length > MAX_QUERY_PROJECTIONS) {
    throw new RangeError(`screen: accessibility projections exceed ${MAX_QUERY_PROJECTIONS}`);
  }
  checkedTotalText(
    "accessibility projection text",
    snapshot.textualProjection.map((projection) => projection.text),
  );
  return snapshot;
}

function checkedSemantic(snapshot: SemanticSnapshot): SemanticSnapshot {
  if (snapshot.nodes.length > MAX_QUERY_NODES) {
    throw new RangeError(`screen: semantic nodes exceed ${MAX_QUERY_NODES}`);
  }
  if (snapshot.trace.length > MAX_QUERY_TRACE) {
    throw new RangeError(`screen: semantic trace exceeds ${MAX_QUERY_TRACE}`);
  }
  checkedTotalText(
    "semantic node names",
    snapshot.nodes.map((node) => node.semantics.name),
  );
  return snapshot;
}

function checkedTotalText(label: string, values: readonly string[]): void {
  let total = 0;
  for (const value of values) {
    total += value.length;
    if (total > MAX_QUERY_TEXT) throw new RangeError(`screen: ${label} exceeds ${MAX_QUERY_TEXT}`);
  }
}

function checkedFrame(frame: CellFrame): CellFrame {
  if (
    !Number.isSafeInteger(frame.columns) ||
    !Number.isSafeInteger(frame.rows) ||
    frame.columns < 1 ||
    frame.rows < 1 ||
    frame.rows > MAX_QUERY_ROWS ||
    frame.columns * frame.rows > MAX_QUERY_FRAME_CELLS
  ) {
    throw new RangeError("screen: frame dimensions exceed the bounded query limit");
  }
  if (frame.spans.length > MAX_QUERY_SPANS) {
    throw new RangeError(`screen: frame spans exceed ${MAX_QUERY_SPANS}`);
  }
  let textLength = 0;
  for (const span of frame.spans) {
    if (
      !Number.isSafeInteger(span.row) ||
      !Number.isSafeInteger(span.startColumn) ||
      !Number.isSafeInteger(span.width) ||
      span.row < 0 ||
      span.row >= frame.rows ||
      span.startColumn < 0 ||
      span.width < 0
    ) {
      throw new RangeError("screen: frame contains an invalid span geometry");
    }
    textLength += span.text.length;
    if (textLength > MAX_QUERY_TEXT) {
      throw new RangeError(`screen: frame text exceeds ${MAX_QUERY_TEXT} characters`);
    }
  }
  return frame;
}

function assertCursor(frame: CellFrame, expected: ScreenCursorAssertion): void {
  if (expected === null) {
    if (frame.cursor !== null) throw assertionMismatch("frame cursor", null, frame.cursor);
    return;
  }
  if (frame.cursor === null) throw assertionMismatch("frame cursor", expected, null);
  for (const key of ["column", "row", "visible", "shape"] as const) {
    if (frame.cursor[key] !== expected[key]) {
      throw assertionMismatch(`frame cursor ${key}`, expected[key], frame.cursor[key]);
    }
  }
}

function assertSequence<Value>(
  label: string,
  expected: readonly Value[],
  actual: readonly Value[],
): void {
  if (expected.length !== actual.length) {
    throw assertionMismatch(`${label} length`, expected.length, actual.length);
  }
  for (let index = 0; index < expected.length; index += 1) {
    if (expected[index] !== actual[index]) {
      throw assertionMismatch(`${label}[${index}]`, expected[index], actual[index]);
    }
  }
}

function assertSafeCount(label: string, value: number, max = MAX_QUERY_NODES): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError(`screen: ${label} must be an integer from 0 through ${max}`);
  }
}

function assertionMismatch(label: string, expected: unknown, actual: unknown): Error {
  return new Error(
    `screen: ${label} expected ${describe(expected)} but received ${describe(actual)}`,
  );
}

function describe(value: unknown): string {
  const serialized = typeof value === "string" ? JSON.stringify(value) : String(value);
  return serialized.length <= 256 ? serialized : `${serialized.slice(0, 253)}...`;
}

function roleNameDescription(name: ComponentTestTextMatcher | undefined): string {
  return name === undefined ? "" : ` named ${matcherDescription(name)}`;
}

function matcherDescription(value: ComponentTestTextMatcher): string {
  return typeof value === "string" ? JSON.stringify(value) : value.toString();
}

function matchesText(value: string, matcher: ComponentTestTextMatcher, exact: boolean): boolean {
  if (typeof matcher === "string") return exact ? value === matcher : value.includes(matcher);
  const lastIndex = matcher.lastIndex;
  matcher.lastIndex = 0;
  const matched = matcher.test(value);
  matcher.lastIndex = lastIndex;
  return matched;
}

function screenMatch(node: AccessibilityNode | null, text: string): ScreenQueryMatch {
  return Object.freeze({
    name: node?.name ?? null,
    node,
    nodeId: node?.id ?? null,
    role: node?.role ?? null,
    text,
  });
}
