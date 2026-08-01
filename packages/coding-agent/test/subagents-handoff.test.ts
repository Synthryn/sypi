import { describe, expect, it } from "vitest";
import {
  HANDOFF_INSTRUCTION,
  type HandoffV1,
  parseHandoff,
  renderHandoff,
} from "../../../core/subagents/handoff.ts";

const VALID: HandoffV1 = {
  version: 1,
  status: "done",
  summary: "Refactored the parser",
  findings: ["ref cycle in schema", "v2 body param drops required"],
  nextSteps: ["merge branch", "add fuzz test"],
  confidence: "high",
  artifacts: [
    { type: "branch", name: "agent/parser-fix" },
    { type: "file", path: "src/parse.ts" },
  ],
};

describe("subagents/handoff parseHandoff", () => {
  it("parses a valid fenced json handoff, ignoring leading prose", () => {
    const text = `Here is what I did.\n\n\`\`\`json\n${JSON.stringify(VALID)}\n\`\`\`\n`;
    const handoff = parseHandoff(text);
    expect(handoff?.status).toBe("done");
    expect(handoff?.artifacts).toHaveLength(2);
  });

  it("takes the LAST fenced block when several are present", () => {
    const first = JSON.stringify({ ...VALID, summary: "old" });
    const last = JSON.stringify({ ...VALID, summary: "final" });
    const text = `\`\`\`json\n${first}\n\`\`\`\n\`\`\`json\n${last}\n\`\`\``;
    expect(parseHandoff(text)?.summary).toBe("final");
  });

  it("parses a bare trailing json object with no fence", () => {
    expect(parseHandoff(JSON.stringify(VALID))?.confidence).toBe("high");
  });

  it("returns undefined for freeform text (fallback path)", () => {
    expect(parseHandoff("just a normal summary, no block")).toBeUndefined();
  });

  it("returns undefined for a malformed / wrong-shape block", () => {
    const bad = `\`\`\`json\n{"version":1,"status":"nope"}\n\`\`\``;
    expect(parseHandoff(bad)).toBeUndefined();
  });

  it("rejects an over-long findings list (untrusted bound)", () => {
    const flooded = { ...VALID, findings: Array.from({ length: 51 }, (_, i) => `f${i}`) };
    const text = `\`\`\`json\n${JSON.stringify(flooded)}\n\`\`\``;
    expect(parseHandoff(text)).toBeUndefined();
  });
});

describe("subagents/handoff renderHandoff", () => {
  it("renders status, summary, lists, and artifacts", () => {
    const out = renderHandoff(parseHandoff(JSON.stringify(VALID)) ?? VALID);
    expect(out).toContain("status: done (confidence: high)");
    expect(out).toContain("Refactored the parser");
    expect(out).toContain("branch: agent/parser-fix");
  });

  it("names the merge target when a branch artifact is present", () => {
    const handoff = parseHandoff(JSON.stringify(VALID));
    const out = renderHandoff(handoff ?? VALID, "/tmp/wt/agent-1");
    expect(out).toContain("merge target: /tmp/wt/agent-1");
  });

  it("omits the merge target when there is no branch artifact", () => {
    const noBranch: HandoffV1 = { ...VALID, artifacts: [{ type: "file", path: "a.ts" }] };
    const out = renderHandoff(parseHandoff(JSON.stringify(noBranch)) ?? noBranch, "/tmp/wt");
    expect(out).not.toContain("merge target");
  });
});

describe("subagents/handoff instruction", () => {
  it("documents the fenced json contract for the child prompt", () => {
    expect(HANDOFF_INSTRUCTION).toContain("```json");
    expect(HANDOFF_INSTRUCTION).toContain("version");
  });
});
