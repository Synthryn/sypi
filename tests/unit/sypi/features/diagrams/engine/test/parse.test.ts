import { describe, expect, it } from "vitest";
import { parseFlow } from "../../../../../../../apps/sypi/src/features/diagrams/engine/flow-parse.ts";
import { mermaidType } from "../../../../../../../apps/sypi/src/features/diagrams/engine/mermaid.ts";
import { parseSequence } from "../../../../../../../apps/sypi/src/features/diagrams/engine/sequence-parse.ts";
import {
  cleanText,
  SyntaxProblem,
} from "../../../../../../../apps/sypi/src/features/diagrams/engine/source.ts";
import { parseState } from "../../../../../../../apps/sypi/src/features/diagrams/engine/state-parse.ts";

/** The message parseFlow fails with for `source`. */
function bad(source: string): string {
  try {
    parseFlow(source);
  } catch (error) {
    return error instanceof SyntaxProblem ? error.message : String(error);
  }
  return "no error";
}

describe("flowchart source", () => {
  it("reads node shapes, text and the direction", () => {
    const flow = parseFlow(
      'flowchart LR\n  a[Rect] --> b(Round) --> c{Choice}\n  d((Dot)) --> e([Pill]) --> f[(Store)]\n  g{{Hex}} --> h[/Skew/] --> i[\\Back\\] --> j>Flag]\n  k["Quoted [text]"]',
    );
    expect(flow.direction).toBe("LR");
    const shapes = Object.fromEntries([...flow.nodes.values()].map((n) => [n.id, n.shape]));
    expect(shapes).toEqual({
      a: "rect",
      b: "round",
      c: "diamond",
      d: "circle",
      e: "stadium",
      f: "cylinder",
      g: "hexagon",
      h: "parallelogram",
      i: "parallelogram-alt",
      j: "flag",
      k: "rect",
    });
    expect(flow.nodes.get("k")?.text).toBe("Quoted [text]");
  });

  it("reads every link form with its label, line and ends", () => {
    const flow = parseFlow(
      "graph TD\n A -->|yes| B\n A -- no --> C\n B -.-> D\n C ==> D\n D --- E\n E --x F\n F --o G\n G <--> A\n A -. maybe .-> E\n B == strong ==> F",
    );
    const e = flow.edges.map((x) => [x.from, x.to, x.label, x.line, x.head, x.tail]);
    expect(e).toEqual([
      ["A", "B", "yes", "solid", "arrow", "none"],
      ["A", "C", "no", "solid", "arrow", "none"],
      ["B", "D", "", "dotted", "arrow", "none"],
      ["C", "D", "", "thick", "arrow", "none"],
      ["D", "E", "", "solid", "none", "none"],
      ["E", "F", "", "solid", "cross", "none"],
      ["F", "G", "", "solid", "circle", "none"],
      ["G", "A", "", "solid", "arrow", "arrow"],
      ["A", "E", "maybe", "dotted", "arrow", "none"],
      ["B", "F", "strong", "thick", "arrow", "none"],
    ]);
  });

  it("expands chains and & groups into every pair", () => {
    const flow = parseFlow("graph TD\n A & B --> C & D --> E");
    expect(flow.edges.map((x) => `${x.from}${x.to}`)).toEqual(["AC", "AD", "BC", "BD", "CE", "DE"]);
  });

  it("collects subgraph members (nested too) and applies styles and classes", () => {
    const flow = parseFlow(
      "graph TD\n subgraph outer [Outer box]\n  a --> b\n  subgraph inner\n   c\n  end\n end\n classDef hot fill:#f00,stroke:#000,color:#fff\n class a hot\n b:::hot\n style c fill:#0f0,stroke-width:3px\n d",
    );
    expect(flow.groups.map((g) => [g.id, g.title, g.parent, g.members])).toEqual([
      ["outer", "Outer box", undefined, ["a", "b", "c"]],
      ["inner", "inner", "outer", ["c"]],
    ]);
    expect(flow.nodes.get("a")?.style).toMatchObject({
      fill: "#ff0000",
      stroke: "#000000",
      color: "#ffffff",
    });
    expect(flow.nodes.get("b")?.style.fill).toBe("#ff0000");
    expect(flow.nodes.get("c")?.style).toMatchObject({ fill: "#00ff00", strokeWidth: 3 });
  });

  it("ignores comments, semicolons, directives and interactions", () => {
    const flow = parseFlow(
      "%%{init: {}}%%\ngraph TD; A-->B; %% note\n linkStyle 0 stroke:red\n click A callback\n B-->C",
    );
    expect(flow.edges).toHaveLength(2);
  });

  it("turns line breaks, entities and long text into lines", () => {
    expect(cleanText("one<br/>two &amp; <b>three</b>")).toBe("one\ntwo & three");
    expect(cleanText("a long label that needs wrapping to stay narrow", 20)).toBe(
      "a long label that\nneeds wrapping to\nstay narrow",
    );
  });

  it("names the line of a problem", () => {
    expect(bad("pie\n a")).toMatch(/starts with "graph" or "flowchart"/u);
    expect(bad("graph TD\n A[open --> B")).toMatch(/^line 2: "\[" is not closed/u);
    expect(bad("graph TD\n A --> \n")).toMatch(/line 2/u);
    expect(bad("graph TD\n end")).toMatch(/"end" without a subgraph/u);
    expect(bad("graph TD\n subgraph x\n A")).toMatch(/not closed by "end"/u);
    expect(bad("graph TD\n A ?? B")).toMatch(/line 2: unexpected/u);
  });
});

describe("mermaid type", () => {
  it("is read past front matter and comments", () => {
    expect(mermaidType("---\ntitle: T\n---\n%% hi\nflowchart TD\nA-->B")).toBe("flowchart");
    expect(mermaidType("stateDiagram-v2\n[*] --> A")).toBe("state");
    expect(mermaidType("sequenceDiagram\nA->>B: x")).toBe("sequence");
    expect(mermaidType('pie title Pets\n"Dogs" : 3')).toBe("pie");
    expect(mermaidType("%% only a comment")).toBe("empty");
  });
});

describe("state diagram source", () => {
  it("makes states, start and end marks, labels, descriptions and composites", () => {
    const flow = parseState(
      "stateDiagram-v2\n [*] --> Idle\n Idle --> Busy : go\n Busy --> [*]\n Idle : waiting\n state Busy {\n  [*] --> Warm\n }\n state c <<choice>>",
    );
    expect(flow.nodes.get("Idle")?.text).toBe("Idle\nwaiting");
    expect(flow.nodes.get("c")?.shape).toBe("diamond");
    expect(
      [...flow.nodes.values()].filter((n) => n.shape === "start" || n.shape === "end"),
    ).toHaveLength(3);
    expect(flow.groups.map((g) => [g.id, g.members.some((id) => id === "Warm")])).toEqual([
      ["Busy", true],
    ]);
    // The arrow into the composite enters its first member; the composite itself is only a box.
    expect(flow.nodes.has("Busy")).toBe(false);
    expect(flow.edges.find((e) => e.label === "go")?.to).toBe("Busy[*]start");
  });

  it("refuses text that is not a state diagram line", () => {
    expect(() => parseState("stateDiagram-v2\n A ==> B")).toThrow(/line 2: unexpected/u);
  });
});

describe("sequence source", () => {
  it("reads participants, messages, activations, notes and blocks", () => {
    const sequence = parseSequence(
      "sequenceDiagram\n autonumber\n actor U as User\n participant S\n U->>+S: hi\n S-->>-U: ok\n Note over U,S: both\n alt a\n U-)S: x\n else b\n U--xS: y\n end",
    );
    expect(sequence.numbered).toBe(true);
    expect(sequence.participants.map((p) => [p.id, p.label, p.actor])).toEqual([
      ["U", "User", true],
      ["S", "S", false],
    ]);
    const messages = sequence.rows.filter((row) => row.kind === "message");
    expect(messages.map((m) => [m.head, m.dashed, m.activate, m.deactivate])).toEqual([
      ["filled", false, true, false],
      ["filled", true, false, true],
      ["open", false, false, false],
      ["cross", true, false, false],
    ]);
    expect(sequence.rows.map((r) => r.kind).filter((k) => k !== "message")).toEqual([
      "note",
      "open",
      "branch",
      "close",
    ]);
  });

  it("refuses an unclosed block and unknown lines", () => {
    expect(() => parseSequence("sequenceDiagram\n loop x\n A->>B: hi")).toThrow(
      /not closed by "end"/u,
    );
    expect(() => parseSequence("sequenceDiagram\n A ~~ B")).toThrow(/line 2: unexpected/u);
  });
});
