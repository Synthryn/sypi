import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  createImageIntake,
  localImageSource,
} from "../../../../../apps/sypi/src/features/images/intake.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

const folder = mkdtempSync(join(tmpdir(), "sypi-paths-"));
const png = Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001", "hex");
const spaced = join(folder, "x y.png");
const other = join(folder, "z w.png");
for (const path of [spaced, other]) writeFileSync(path, png);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const intake = () =>
  createImageIntake({ config: createStore(testConfig({})), source: localImageSource });

describe("a paste of file paths", () => {
  it("attaches two files written quoted and as a file:// address", async () => {
    const images = intake();
    const pasted = `'${spaced}' ${pathToFileURL(other).href}`;
    const outcome = await images.paste("a", folder, pasted);
    expect(outcome?.strip).toBe(pasted);
    expect(images.drafts.get()["a"]?.map((image) => image.name)).toEqual(["x y.png", "z w.png"]);
  });

  it("attaches the image of a mixed paste and keeps the other path as text", async () => {
    const images = intake();
    const notes = join(folder, "my notes.txt");
    const outcome = await images.paste("a", folder, `'${spaced}' '${notes}'`);
    expect(outcome?.keep).toBe(`'${notes}'`);
    expect(images.drafts.get()["a"]).toHaveLength(1);
  });

  it("leaves paths with no image among them as the text that was pasted", () => {
    expect(intake().paste("a", folder, join(folder, "a.txt"))).toBeUndefined();
  });
});
