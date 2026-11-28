import { cleanText, SyntaxProblem, sourceLines } from "./source.ts";

export interface Participant {
  readonly id: string;
  label: string;
  actor: boolean;
}
export interface Message {
  readonly kind: "message";
  readonly from: string;
  readonly to: string;
  readonly text: string;
  readonly dashed: boolean;
  readonly head: "filled" | "open" | "cross" | "none";
  readonly activate: boolean;
  readonly deactivate: boolean;
}
export type Row =
  | Message
  | {
      readonly kind: "note";
      readonly over: readonly string[];
      readonly side: "left" | "right" | "over";
      readonly text: string;
    }
  | {
      readonly kind: "open";
      readonly block: string;
      readonly text: string;
      readonly frame: boolean;
    }
  | { readonly kind: "branch"; readonly text: string }
  | { readonly kind: "close" }
  | { readonly kind: "activate"; readonly who: string }
  | { readonly kind: "deactivate"; readonly who: string };

export interface Sequence {
  readonly participants: Participant[];
  readonly rows: Row[];
  readonly numbered: boolean;
}

const ARROW = /^(\S+?)\s*(-->>|->>|--x|-x|--\)|-\)|-->|->)\s*([+-]?)(\S+?)\s*:\s*(.*)$/u;
const HEADS = {
  "->>": "filled",
  "-->>": "filled",
  "-)": "open",
  "--)": "open",
  "-x": "cross",
  "--x": "cross",
  "->": "none",
  "-->": "none",
} as const;
const BLOCKS = new Set(["loop", "alt", "opt", "par", "critical", "break", "rect", "box"]);

export function parseSequence(source: string): Sequence {
  const participants: Participant[] = [];
  const rows: Row[] = [];
  let numbered = false;
  let header = false;
  let depth = 0;
  const known = (id: string): void => {
    if (!participants.some((one) => one.id === id))
      participants.push({ id, label: id, actor: false });
  };
  for (const [number, text] of sourceLines(source)) {
    if (!header) {
      if (!/^sequenceDiagram\s*$/u.test(text))
        throw new SyntaxProblem('a sequence diagram starts with "sequenceDiagram"', number);
      header = true;
      continue;
    }
    let match: RegExpExecArray | null;
    if ((match = /^(participant|actor)\s+(\S+)(?:\s+as\s+(.+))?$/u.exec(text))) {
      known(match[2] ?? "");
      const one = participants.find((p) => p.id === match?.[2]);
      if (one) {
        one.label = cleanText(match[3] ?? match[2] ?? "");
        one.actor = match[1] === "actor";
      }
    } else if (text === "autonumber") numbered = true;
    else if (/^(title|accTitle|accDescr|link|links|create|destroy)\b/u.test(text)) continue;
    else if ((match = /^(activate|deactivate)\s+(\S+)$/u.exec(text))) {
      known(match[2] ?? "");
      rows.push({ kind: match[1] === "activate" ? "activate" : "deactivate", who: match[2] ?? "" });
    } else if ((match = /^note\s+(left of|right of|over)\s+([^:]+?)\s*:\s*(.*)$/iu.exec(text))) {
      const over = (match[2] ?? "").split(",").map((id) => id.trim());
      for (const id of over) known(id);
      const side = (match[1] ?? "").toLowerCase().startsWith("left")
        ? "left"
        : (match[1] ?? "").toLowerCase().startsWith("right")
          ? "right"
          : "over";
      rows.push({ kind: "note", over, side, text: cleanText(match[3] ?? "") });
    } else if ((match = /^(\w+)(?:\s+(.*))?$/u.exec(text)) && BLOCKS.has(match[1] ?? "")) {
      depth += 1;
      rows.push({
        kind: "open",
        block: match[1] ?? "",
        text: cleanText(match[2] ?? ""),
        frame: match[1] !== "rect" && match[1] !== "box",
      });
    } else if ((match = /^(else|and|option)(?:\s+(.*))?$/u.exec(text)))
      rows.push({ kind: "branch", text: cleanText(match[2] ?? "") });
    else if (text === "end") {
      if (depth === 0) throw new SyntaxProblem('"end" without a block', number);
      depth -= 1;
      rows.push({ kind: "close" });
    } else if ((match = ARROW.exec(text))) {
      const from = match[1] ?? "";
      const to = match[4] ?? "";
      known(from);
      known(to);
      const arrow = match[2] as keyof typeof HEADS;
      rows.push({
        kind: "message",
        from,
        to,
        text: cleanText(match[5] ?? ""),
        dashed: arrow.startsWith("--"),
        head: HEADS[arrow],
        activate: match[3] === "+",
        deactivate: match[3] === "-",
      });
    } else throw new SyntaxProblem(`unexpected "${text.slice(0, 24)}"`, number);
  }
  if (!header) throw new SyntaxProblem("the diagram is empty", 1);
  if (depth > 0) throw new SyntaxProblem('a block is not closed by "end"', 1);
  return { participants, rows, numbered };
}
