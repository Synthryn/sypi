import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SETTINGS } from "../../config/definitions.ts";
import { ProfileStore } from "./store.ts";

const TITLE = "labels.title";
let root: string | undefined;

function open(): { store: ProfileStore; meta: (name: string) => string } {
  root = mkdtempSync(join(tmpdir(), "sypi-profile-store-"));
  mkdirSync(join(root, "config"), { recursive: true });
  return {
    store: new ProfileStore(root, SETTINGS),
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

    expect(readFileSync(`${meta("child")}.bad`, "utf8")).toBe("{ not json");
    expect(store.own("child")[TITLE]).toBe("Child desk");
  });
});
