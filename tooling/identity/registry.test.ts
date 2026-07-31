import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { RecordedSample } from "./check.ts";
import { buildGateReport } from "./report.ts";
import { IDENTITY_EXTENSION_SUFFIXES, IDENTITY_REGISTRY } from "./registry.ts";
import { REPO_ROOT } from "./root.ts";
import { readSamples, sampleKey } from "./samples.ts";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

const fields = IDENTITY_REGISTRY.flatMap((identity) =>
  identity.fields.map((field) => ({ identity, field })),
);

function gateFixtures(): Record<string, RecordedSample> {
  const fixtures: Record<string, RecordedSample> = {};
  for (const { identity, field } of fields) {
    fixtures[sampleKey(identity.id, field.field)] = {
      value: field.presented(),
      observedFrom: "identity registry fixture",
      observedAt: "1970-01-01",
      verified: true,
    };
  }
  return fixtures;
}

describe("identity registry", () => {
  it("gates repository pins without probing installed clients", () => {
    const installed = vi.fn<() => string>(() => "installed-value");
    const report = buildGateReport(
      [
        {
          id: "fixture",
          provider: "fixture",
          module: "fixture.ts",
          fields: [{ field: "client-id", presented: () => "shipped-value", installed }],
        },
      ],
      {
        "fixture/client-id": {
          value: "recorded-value",
          observedFrom: "fixture",
          observedAt: "2026-01-01",
          verified: false,
        },
      },
    );

    expect(installed).not.toHaveBeenCalled();
    expect(report.hasDrift).toBe(true);
    expect(report.rows[0]?.status).toBe("drift");
  });

  it("passes every declared field through the repository gate", () => {
    const fixtures = gateFixtures();
    const report = buildGateReport(IDENTITY_REGISTRY, fixtures);

    expect(report.hasDrift).toBe(false);
    expect(report.rows.map((row) => sampleKey(row.identity, row.field)).toSorted()).toEqual(
      Object.keys(fixtures).toSorted(),
    );
    expect(report.rows.every((row) => row.status === "match")).toBe(true);
  });

  it("fails the repository gate for each declared field with a changed pin", () => {
    for (const { identity, field } of fields) {
      const key = sampleKey(identity.id, field.field);
      const fixtures = gateFixtures();
      const fixture = fixtures[key];
      expect(fixture, key).toBeDefined();
      if (fixture === undefined) continue;
      fixtures[key] = { ...fixture, value: `fixture-drift:${fixture.value}` };

      const report = buildGateReport(IDENTITY_REGISTRY, fixtures);
      expect(report.hasDrift, key).toBe(true);
      expect(
        report.rows
          .filter((row) => row.status === "drift")
          .map((row) => sampleKey(row.identity, row.field)),
        key,
      ).toEqual([key]);
    }
  });

  it("points every entry at a module that exists", () => {
    for (const identity of IDENTITY_REGISTRY) {
      expect(existsSync(join(REPO_ROOT, identity.module)), identity.module).toBe(true);
    }
  });

  it("names each identity and field once", () => {
    const keys = fields.map(({ identity, field }) => sampleKey(identity.id, field.field));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("gives every field a source of truth or a stated reason it has none", () => {
    for (const { identity, field } of fields) {
      const key = sampleKey(identity.id, field.field);
      const hasSource = field.installed !== undefined || field.noClientReason !== undefined;
      expect(hasSource, `${key} must either probe an installed client or say why it cannot`).toBe(
        true,
      );
    }
  });

  it("pins every field used by the deterministic repository gate", () => {
    const samples = readSamples();
    for (const { identity, field } of fields) {
      const key = sampleKey(identity.id, field.field);
      expect(samples[key], `${key} has no recorded observation`).toBeDefined();
    }
  });

  it("composes a non-empty presented value for every field", () => {
    for (const { identity, field } of fields) {
      const key = sampleKey(identity.id, field.field);
      expect(field.presented(), key).not.toBe("");
    }
  });

  it("covers every extension that ships a first-party identity", () => {
    const covered = new Set(IDENTITY_REGISTRY.map((identity) => identity.module));
    const dirs = readdirSync(join(REPO_ROOT, "extensions"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((name) => IDENTITY_EXTENSION_SUFFIXES.some((suffix) => name.endsWith(suffix)));

    expect(dirs.length).toBeGreaterThan(0);
    for (const dir of dirs) {
      const hasEntry = [...covered].some((module) => module.startsWith(`extensions/${dir}/`));
      expect(hasEntry, `extensions/${dir} ships an identity with no registry entry`).toBe(true);
    }
  });
});

describe("recorded observations file", () => {
  const samples = readSamples();

  it("records a value, a source and a readable date for every entry", () => {
    for (const [key, sample] of Object.entries(samples)) {
      expect(sample.value, key).not.toBe("");
      expect(sample.observedFrom, key).not.toBe("");
      expect(sample.observedAt, key).toMatch(ISO_DATE);
    }
  });

  it("files nothing against an identity or field the registry does not know", () => {
    const known = new Set(fields.map(({ identity, field }) => sampleKey(identity.id, field.field)));
    for (const key of Object.keys(samples)) {
      expect(known.has(key), `${key} is recorded but no registry field claims it`).toBe(true);
    }
  });
});
