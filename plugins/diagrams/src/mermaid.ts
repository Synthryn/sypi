import { flowScene } from "./flow-draw.ts";
import { parseFlow } from "./flow-parse.ts";
import type { Look, Scene } from "./scene.ts";
import { sequenceScene } from "./sequence.ts";
import { parseSequence } from "./sequence-parse.ts";
import { parseState } from "./state-parse.ts";

/** The diagram types the built-in renderer draws, by the type word of their first line. */
export const BUILTIN_TYPES = ["flowchart", "state", "sequence"] as const;

/** Source without a leading `---` front-matter block. */
export function body(source: string): string {
  const match = /^\s*---\r?\n[\s\S]*?\r?\n---\r?\n/u.exec(source);
  return match ? source.slice(match[0].length) : source;
}

/** The type of a Mermaid diagram: "flowchart", "state", "sequence", or the first word of an unsupported kind. */
export function mermaidType(source: string): string {
  for (const line of body(source).split(/\r?\n/u)) {
    const text = line.trim();
    if (text === "" || text.startsWith("%%")) continue;
    const word = /^[A-Za-z][\w-]*/u.exec(text)?.[0] ?? "";
    if (word === "graph" || word === "flowchart") return "flowchart";
    if (word === "stateDiagram" || word === "stateDiagram-v2") return "state";
    if (word === "sequenceDiagram") return "sequence";
    return word === "" ? "unknown" : word;
  }
  return "empty";
}

/** The laid-out drawing of Mermaid `source` of a type the built-in renderer knows; throws `SyntaxProblem` for bad source. */
export function mermaidScene(type: string, source: string, look: Look): Scene {
  const text = body(source);
  if (type === "flowchart") return flowScene(parseFlow(text), look);
  if (type === "state") return flowScene(parseState(text), look);
  return sequenceScene(parseSequence(text), look);
}
