import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { IDENTITY_EXTENSION_SUFFIXES, IDENTITY_REGISTRY } from "./registry.ts";
import { REPO_ROOT } from "./root.ts";
import { readSamples, sampleKey } from "./samples.ts";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

const fields = IDENTITY_REGISTRY.flatMap((identity) =>
  identity.fields.map((field) => ({ identity, field })),
);

describe("identity registry", () => {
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

  it("leaves no field unchecked by both an installed probe and a record", () => {
    const samples = readSamples();
    for (const { identity, field } of fields) {
      const key = sampleKey(identity.id, field.field);
      const covered = field.installed !== undefined || samples[key] !== undefined;
      expect(
        covered,
        `${key} has neither an installed-client probe nor a recorded observation`,
      ).toBe(true);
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
