import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { ProfileStore } from "../../../../../apps/sypi/src/features/profiles/store.ts";

const TITLE = "labels.title";
let root: string | undefined;

function open(onProblem?: (message: string) => void): {
  store: ProfileStore;
  meta: (name: string) => string;
} {
  root = mkdtempSync(join(tmpdir(), "sypi-profile-store-"));
  mkdirSync(join(root, "config"), { recursive: true });
  return {
    store: new ProfileStore(root, SETTINGS, onProblem),
    meta: (name) => join(root as string, "config", "profiles", name, "profile.json"),
  };
}

afterEach(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

describe("profile lineage file", () => {
  it("keeps the parent a child was created under", () => {
    const { store } = open();
    store.create("base");
    store.create("child", "base");
    expect(store.parentOf("child")).toBe("base");
  });

  it("sets a corrupt file aside instead of writing over the lineage and baselines it held", () => {
    const { store, meta } = open();
    store.create("base");
    store.create("child", "base");
    store.setOwn("child", TITLE, "Child desk");
    writeFileSync(meta("child"), "{ not json");

    expect(store.detach("child", TITLE)).toEqual({ ok: true });

    const [aside] = readdirSync(dirname(meta("child"))).filter((n) => n.includes(".bad-"));
    expect(readFileSync(join(dirname(meta("child")), aside as string), "utf8")).toBe("{ not json");
    expect(store.own("child")[TITLE]).toBe("Child desk");
  });

  it("reports the damaged file, naming the profile and where the copy went", () => {
    const problems: string[] = [];
    const { store, meta } = open((message) => problems.push(message));
    store.create("base");
    store.create("child", "base");
    writeFileSync(meta("child"), "{ not json");

    expect(store.parentOf("child")).toBeUndefined();

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("Profile child");
    expect(problems[0]).toContain("profile.json.bad-");
  });
});
