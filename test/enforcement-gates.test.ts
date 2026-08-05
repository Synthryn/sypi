/**
 * The gate roster, checked against the source rather than trusted.
 *
 * A registry nobody verifies is a comment. These tests scan every shipped source
 * file for the shapes that refuse something — a `tool_call` block, an `input`
 * cancellation, an authority rejection, a forced turn — and require each one to
 * be classified, explicitly excused, or recorded as belonging to code the
 * extension triage marked for removal. A gate that classifies itself by habit
 * rather than by declaration fails here.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GATE_CLASS_CONTRACT, type GateClass } from "@synthryn/sypi-coding-agent";
import {
  DECLARED_NON_GATES,
  ENFORCEMENT_GATES,
  UNCLASSIFIED_PENDING_REMOVAL,
  gatesInSource,
  type EnforcementShape,
} from "../tooling/enforcement-gates.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * The source shapes that refuse. Written as one pattern each so the scan cannot
 * silently under-report the way a truncating search would: every hit in every
 * file is counted, and nothing caps the result.
 */
const SHAPES: Readonly<Record<EnforcementShape, RegExp>> = {
  block: /\bblock:\s*true\b/,
  handled: /\baction:\s*"handled"/,
  reject: /\boutcome:\s*"reject"/,
  triggerTurn: /\btriggerTurn:\s*true\b/,
};

/** Trees that ship behaviour. The vendored package is scanned only where the authority lives. */
const SCANNED_ROOTS: readonly string[] = [
  "packages/coding-agent/src/core",
  "packages/extensions",
];

/** Test files assert on these shapes; they do not enforce them. */
function isSource(path: string): boolean {
  return path.endsWith(".ts") && !path.endsWith("test.ts") && !path.endsWith(".test.ts");
}

/** Package-owned optional extensions can ship JavaScript runtime entrypoints. */
const PACKAGED_RUNTIME_SOURCES: readonly string[] = [
  "packages/extensions/optional/sypi-scope/index.js",
];

function walk(dir: string, out: string[]): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (isSource(full)) out.push(relative(ROOT, full));
  }
  return out;
}

const sources: string[] = [
  ...SCANNED_ROOTS.flatMap((root) => walk(join(ROOT, root), [])),
  ...PACKAGED_RUNTIME_SOURCES,
];

/** Every (file, shape) pair present in the tree — the ground truth the roster is checked against. */
const found: Array<{ source: string; shape: EnforcementShape }> = [];
for (const source of sources) {
  const text = readFileSync(join(ROOT, source), "utf8");
  for (const [shape, pattern] of Object.entries(SHAPES)) {
    if (pattern.test(text)) found.push({ source, shape: shape as EnforcementShape });
  }
}

function excused(source: string, shape: EnforcementShape): boolean {
  return [...DECLARED_NON_GATES, ...UNCLASSIFIED_PENDING_REMOVAL].some(
    (entry) => entry.source === source && entry.shapes.includes(shape),
  );
}

describe("the scan itself", () => {
  it("uses the package authority without a root compatibility facade", () => {
    expect(existsSync(join(ROOT, "core/authority.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tool-authority.ts"))).toBe(true);
  });

  it("reads a tree, not an empty one — a silent zero would pass every test below", () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(found.length).toBeGreaterThan(5);
  });

  it("finds the authority's own rejection, the one gate that cannot be opted out of", () => {
    expect(found).toContainEqual({
      source: "packages/coding-agent/src/core/tool-authority.ts",
      shape: "reject",
    });
  });
});

describe("every enforcement gate declares a class", () => {
  it.each(found.map(({ source, shape }) => [source, shape] as const))(
    "%s refuses via `%s`, and that refusal is accounted for",
    (source, shape) => {
      if (excused(source, shape)) return;
      const declared = gatesInSource(source).filter((gate) => gate.shape === shape);
      expect(
        declared.length,
        `${source} refuses a call via \`${shape}\` but declares no gate for it. ` +
          "Add it to ENFORCEMENT_GATES with a class, or record it in DECLARED_NON_GATES " +
          "with the reason it refuses nothing.",
      ).toBeGreaterThan(0);
    },
  );

  it("classifies every gate as exactly one of the three classes", () => {
    for (const gate of ENFORCEMENT_GATES) {
      expect(Object.keys(GATE_CLASS_CONTRACT), gate.id).toContain(gate.gateClass);
    }
  });

  it("gives every gate a unique id", () => {
    const ids = ENFORCEMENT_GATES.map((gate) => gate.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives every gate a rationale, because the class is a judgement and not a lookup", () => {
    for (const gate of ENFORCEMENT_GATES) {
      expect(gate.rationale.length, gate.id).toBeGreaterThan(20);
    }
  });
});

describe("a correctness or policy refusal names what to do instead", () => {
  const owing = ENFORCEMENT_GATES.filter(
    (gate) => GATE_CLASS_CONTRACT[gate.gateClass].requiresRemedy,
  );

  it("covers the classes whose contract demands one, and finds some", () => {
    expect(owing.length).toBeGreaterThan(5);
    for (const gate of owing) expect(gate.gateClass, gate.id).not.toBe("security");
  });

  it.each(owing.map((gate) => [gate.id] as const))(
    "%s declares a remedy rather than refusing bare",
    (id) => {
      const gate = ENFORCEMENT_GATES.find((entry) => entry.id === id);
      expect(
        gate?.remedy,
        `${id} is a ${gate?.gateClass} gate and must name a remedy`,
      ).toBeDefined();
      expect(gate?.remedy?.length, id).toBeGreaterThan(0);
    },
  );

  it.each(
    owing.flatMap((gate) =>
      (gate.remedy ?? []).map((text) => [gate.id, gate.source, text] as const),
    ),
  )("%s hands the caller text its source really contains", (id, source, text) => {
    expect(
      readFileSync(join(ROOT, source), "utf8"),
      `${id} declares a remedy its source no longer says. Update the roster, or restore the text.`,
    ).toContain(text);
  });

  it("keeps every remedy an instruction, not a restatement of the refusal", () => {
    for (const gate of owing) {
      for (const text of gate.remedy ?? []) {
        expect(text.trim().length, `${gate.id}: "${text}"`).toBeGreaterThan(10);
      }
    }
  });
});

describe("the roster describes code that exists", () => {
  it.each(ENFORCEMENT_GATES.map((gate) => [gate.id, gate.source, gate.shape] as const))(
    "%s points at a source that really refuses",
    (_id, source, shape) => {
      expect(sources).toContain(source);
      expect(SHAPES[shape].test(readFileSync(join(ROOT, source), "utf8"))).toBe(true);
    },
  );

  it.each(
    [...DECLARED_NON_GATES, ...UNCLASSIFIED_PENDING_REMOVAL].map(
      (entry) => [entry.source, entry.reason] as const,
    ),
  )("%s is excused against a file that exists", (source) => {
    expect(sources).toContain(source);
  });

  it("states a reason for every excused source", () => {
    for (const entry of [...DECLARED_NON_GATES, ...UNCLASSIFIED_PENDING_REMOVAL]) {
      expect(entry.reason.length, entry.source).toBeGreaterThan(20);
    }
  });
});

describe("core authority gates", () => {
  it("keeps loop-guard correctness separate from project-write consent", () => {
    expect(
      ENFORCEMENT_GATES.filter((gate) => gate.domain === "core").map((gate) => [
        gate.id,
        gate.source,
        gate.gateClass,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [
          "authority-loopguard.budget-cap",
          "packages/coding-agent/src/core/loop-guard.ts",
          "correctness",
        ],
        [
          "authority-loopguard.repeat-cycle",
          "packages/coding-agent/src/core/loop-guard.ts",
          "correctness",
        ],
        [
          "project-write.authorization",
          "packages/coding-agent/src/core/project-write-authority.ts",
          "security",
        ],
      ]),
    );
  });
});

describe("class contracts are read from the table, not restated per gate", () => {
  it("keeps security non-degrading and replayed — the property every approval depends on", () => {
    expect(GATE_CLASS_CONTRACT.security.retryStable).toBe(true);
    expect(GATE_CLASS_CONTRACT.security.advisoryAfterRejection).toBe(false);
  });

  it("keeps correctness un-replayed, so its own remedy stays reachable", () => {
    expect(GATE_CLASS_CONTRACT.correctness.retryStable).toBe(false);
    expect(GATE_CLASS_CONTRACT.correctness.advisoryAfterRejection).toBe(false);
    expect(GATE_CLASS_CONTRACT.correctness.requiresRemedy).toBe(true);
  });

  it("is the only class that goes advisory, and it is policy", () => {
    const advisory = (Object.keys(GATE_CLASS_CONTRACT) as GateClass[]).filter(
      (name) => GATE_CLASS_CONTRACT[name].advisoryAfterRejection,
    );
    expect(advisory).toEqual(["policy"]);
  });
});

describe("the permissions decider", () => {
  const gates = ENFORCEMENT_GATES.filter((gate) => gate.domain === "sypi-permissions");

  it("refuses as security everywhere a decision was actually made", () => {
    expect(gates.length).toBeGreaterThan(0);
    for (const gate of gates) {
      expect(gate.gateClass, gate.id).toBe("security");
    }
  });

  it("keeps the nobody-to-ask refusal out of the security class in the ported source", () => {
    // Nobody said no - there was nobody to ask. Calling that security would
    // replay it for the session and bury the remedy that names where it can be
    // answered. The ported decider keeps that path correctness-classed.
    const text = readFileSync(
      join(ROOT, "packages/extensions/core/sypi-permissions/index.ts"),
      "utf8",
    );
    expect(text).toContain('gate: "correctness"');
  });

  it("never uses a class its source does not actually return", () => {
    const text = readFileSync(
      join(ROOT, "packages/extensions/core/sypi-permissions/index.ts"),
      "utf8",
    );
    const returned = new Set([...text.matchAll(/\bgate:\s*"(\w+)"/g)].map((match) => match[1]));
    expect(returned.size).toBeGreaterThan(0);
    for (const gate of gates) {
      expect(returned, `${gate.id} declares a class its source never returns`).toContain(
        gate.gateClass,
      );
    }
  });
});

describe("gates awaiting the extension triage", () => {
  it("refuses to classify a gate inside an extension marked for removal", () => {
    const pending = UNCLASSIFIED_PENDING_REMOVAL.map((entry) => entry.source);
    for (const source of pending) {
      expect(
        gatesInSource(source),
        `${source} is pending removal and must not be classified`,
      ).toEqual([]);
    }
  });

  it("names the triage verdict rather than leaving the omission unexplained", () => {
    for (const entry of UNCLASSIFIED_PENDING_REMOVAL) {
      expect(entry.reason, entry.source).toMatch(/triage verdict (kill|merge)/);
    }
  });
});
