import { fileURLToPath } from "node:url";
import { finish, frame, ProfileError, type Frame, type Profile } from "./model.ts";

interface CallFrame {
  functionName?: string;
  url?: string;
  lineNumber?: number;
}
interface CpuNode {
  id: number;
  callFrame: CallFrame;
  children?: number[];
}
interface CpuProfile {
  nodes: CpuNode[];
  samples?: number[];
  timeDeltas?: number[];
}
interface HeapNode {
  callFrame: CallFrame;
  selfSize?: number;
  children?: HeapNode[];
}

/** `file:///a/b.js` as `/a/b.js`; other schemes (node:fs, webpack://) stay readable as they are. */
function place(call: CallFrame): string {
  let url = call.url ?? "";
  if (url === "") return "";
  if (url.startsWith("file://")) {
    try {
      url = fileURLToPath(url);
    } catch {
      // Keep the URL text.
    }
  }
  return typeof call.lineNumber === "number" && call.lineNumber >= 0
    ? `${url}:${call.lineNumber + 1}`
    : url;
}
const nameOf = (call: CallFrame) =>
  call.functionName === undefined || call.functionName === "" ? "(anonymous)" : call.functionName;

/** Whether `value` is a V8 CPU profile (`--cpu-prof`, `.cpuprofile`). */
export function isCpuProfile(value: unknown): value is CpuProfile {
  return (
    typeof value === "object" &&
    value !== null &&
    "nodes" in value &&
    Array.isArray(value.nodes) &&
    "samples" in value &&
    Array.isArray(value.samples)
  );
}

/** Whether `value` is a V8 sampling heap profile (`--heap-prof`, `.heapprofile`). */
export function isHeapProfile(value: unknown): value is { head: HeapNode } {
  return (
    typeof value === "object" &&
    value !== null &&
    "head" in value &&
    typeof value.head === "object" &&
    value.head !== null
  );
}

/**
 * Time per function from the samples. A sample's `timeDeltas` entry is the time since the one before
 * it, so the time a sample stood for is the next entry's. `idle` keeps `(idle)` time in the total.
 */
export function cpuProfile(data: CpuProfile, idle: boolean): Profile {
  const byId = new Map(data.nodes.map((node) => [node.id, node]));
  const self = new Map<number, number>();
  const samples = data.samples ?? [];
  const deltas = data.timeDeltas ?? [];
  for (const [at, id] of samples.entries()) {
    const span = deltas[at + 1] ?? deltas[at] ?? 0;
    if (span > 0) self.set(id, (self.get(id) ?? 0) + Math.round(span));
  }
  const root = data.nodes[0];
  if (!root) throw new ProfileError("The CPU profile has no nodes.");
  const seen = new Set<number>();
  const build = (node: CpuNode): Frame => {
    seen.add(node.id);
    const out = frame(nameOf(node.callFrame), place(node.callFrame));
    if (idle || node.callFrame.functionName !== "(idle)") out.self = self.get(node.id) ?? 0;
    for (const id of node.children ?? []) {
      const child = byId.get(id);
      if (child && !seen.has(id)) out.children.push(build(child));
    }
    return out;
  };
  return finish(build(root), "us");
}

/** Bytes still held per allocation site, from a sampling heap profile. */
export function heapProfile(data: { head: HeapNode }): Profile {
  const build = (node: HeapNode): Frame => {
    const out = frame(nameOf(node.callFrame), place(node.callFrame));
    out.self = Math.max(0, Math.round(node.selfSize ?? 0));
    for (const child of node.children ?? []) out.children.push(build(child));
    return out;
  };
  return finish(build(data.head), "bytes");
}
