import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  applyProfileStateMigration,
  planProfileStateMigration,
  type ProfileStateMigrationInput,
} from "../src/core/profile-migration.ts";

let root: string;

afterEach(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

function setup(): ProfileStateMigrationInput & {
  readonly source: string;
  readonly destination: string;
} {
  root = mkdtempSync(join(tmpdir(), "sypi-profile-migration-"));
  const agentDir = join(root, "state");
  const source = join(agentDir, "legacy.json");
  const destination = join(agentDir, "profiles", "work", "effort.json");
  mkdirSync(join(agentDir, "profiles", "work"), { recursive: true });
  writeFileSync(source, '{"level":"high"}\n');
  return {
    agentDir,
    profileName: "work",
    domain: "effort",
    legacyPath: source,
    destinationPath: destination,
    source,
    destination,
  };
}

describe("profile state migration", () => {
  it("plans without creating or changing any files", () => {
    const input = setup();
    const before = readFileSync(input.source, "utf-8");

    const plan = planProfileStateMigration(input);

    expect(plan.status).toBe("ready");
    expect(readFileSync(input.source, "utf-8")).toBe(before);
    expect(() => readFileSync(input.destination, "utf-8")).toThrow(/ENOENT|no such file/);
    expect(() => readFileSync(plan.markerPath, "utf-8")).toThrow(/ENOENT|no such file/);
  });

  it("copies a valid document atomically, preserves the source, and records completion", () => {
    const input = setup();
    const source = readFileSync(input.source, "utf-8");

    const result = applyProfileStateMigration(planProfileStateMigration(input));

    expect(result.status).toBe("migrated");
    expect(readFileSync(input.source, "utf-8")).toBe(source);
    expect(JSON.parse(readFileSync(input.destination, "utf-8"))).toEqual({ level: "high" });
    expect(JSON.parse(readFileSync(result.markerPath, "utf-8"))).toMatchObject({
      kind: "sypi-profile-state-migration",
      phase: "completed",
      profileName: "work",
      domain: "effort",
    });
  });

  it("is idempotent only through its completed marker and never overwrites", () => {
    const input = setup();
    const first = applyProfileStateMigration(planProfileStateMigration(input));
    writeFileSync(input.source, '{"level":"changed"}\n');

    const plan = planProfileStateMigration(input);
    expect(plan.status).toBe("already-migrated");
    expect(applyProfileStateMigration(plan).status).toBe("already-migrated");
    expect(JSON.parse(readFileSync(input.destination, "utf-8"))).toEqual({ level: "high" });
    expect(first.destinationPath).toBe(input.destination);
  });

  it("resumes an interrupted prepared migration without replacing matching state", () => {
    const input = setup();
    const initial = planProfileStateMigration(input);
    const marker = initial.markerPath;
    mkdirSync(join(input.agentDir, "profiles", "work"), { recursive: true });
    writeFileSync(
      marker,
      `${JSON.stringify({
        version: 1,
        kind: "sypi-profile-state-migration",
        phase: "prepared",
        agentDir: input.agentDir,
        profileName: input.profileName,
        domain: input.domain,
        legacyPath: input.legacyPath,
        destinationPath: input.destinationPath,
        sourceHash: initial.sourceHash,
      })}\n`,
    );
    writeFileSync(input.destination, '{"level":"high"}\n');

    expect(planProfileStateMigration(input).status).toBe("resumable");
    expect(applyProfileStateMigration(initial).status).toBe("migrated");
    expect(JSON.parse(readFileSync(marker, "utf-8"))).toMatchObject({ phase: "completed" });
  });

  it("refuses malformed inputs, traversal, existing destinations, and credential domains", () => {
    const input = setup();
    const cases: ProfileStateMigrationInput[] = [
      { ...input, profileName: "../work" },
      { ...input, domain: "../effort" },
      { ...input, domain: "credentials" },
      { ...input, destinationPath: join(input.agentDir, "outside.json") },
    ];
    for (const candidate of cases) {
      expect(() => planProfileStateMigration(candidate)).toThrow(/invalid|credential/);
    }

    expect(
      planProfileStateMigration({
        ...input,
        legacyPath: join(input.agentDir, "missing.json"),
      }).status,
    ).toBe("missing-source");

    writeFileSync(input.legacyPath, "[]\n");
    expect(() => planProfileStateMigration(input)).toThrow("expected an object");
    writeFileSync(input.legacyPath, '{"level":"high"}\n');
    writeFileSync(input.destinationPath, '{"level":"existing"}\n');
    expect(planProfileStateMigration(input).status).toBe("destination-exists");
    expect(() => applyProfileStateMigration(planProfileStateMigration(input))).toThrow("overwrite");
  });
});
