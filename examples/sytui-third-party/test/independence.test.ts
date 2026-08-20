import { describe, expect, it } from "vitest";
import manifestFile from "../sytui.manifest.json" with { type: "json" };
import packageFile from "../package.json" with { type: "json" };
import { validateAdapterManifest } from "@sytui/testing";

import {
  createHeadlessLibrary,
  THIRD_PARTY_ADAPTER_ID,
  THIRD_PARTY_PACKAGE_ID,
} from "../src/index.ts";

describe("third-party headless example", () => {
  it("keeps keyboard and pointer actions on one command path", () => {
    const library = createHeadlessLibrary();
    const state = library.createState("ready");
    const keyboard = library.apply(state, { route: "keyboard", commandId: "third-party.activate" });
    const pointer = library.apply(state, { route: "pointer", commandId: "third-party.activate" });
    expect(keyboard).toEqual(pointer);
    expect(keyboard).toMatchObject({ ok: true, state: { selected: true, value: "ready" } });
  });

  it("runs the public conformance adapter without SyPi or private imports", () => {
    const library = createHeadlessLibrary();
    expect(library.manifest.packageId).toBe(THIRD_PARTY_PACKAGE_ID);
    expect(library.manifest.adapterId).toBe(THIRD_PARTY_ADAPTER_ID);
    expect(library.manifest.publicImports).toEqual(["@sytui/testing"]);
    expect(library.conformanceAdapter().manifest).toBe(library.manifest);
    expect(library.fixtures).toHaveLength(1);
  });

  it("keeps the packed manifest closed and the package free of SyPi metadata", () => {
    expect(validateAdapterManifest(manifestFile)).toMatchObject({ ok: true });
    expect(JSON.stringify(packageFile).toLowerCase()).not.toContain("sypi");
    expect(JSON.stringify(manifestFile).toLowerCase()).not.toContain("sypi");
  });
});
