import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { localSources } from "../../../../../apps/sypi/src/features/composer/sources.ts";

describe("localSources added roots", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it("lists a broad root's ordinary files but not SyPi's own state", async () => {
    root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-sources-"));
    const workspace = join(root, "w");
    const broad = join(root, "broad");
    const state = join(broad, "state");
    mkdirSync(workspace);
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "x.txt"), "secret\n");
    writeFileSync(join(broad, "ok.txt"), "fine\n");
    const paths = await localSources(() => [broad], state).paths(
      workspace,
      new AbortController().signal,
    );
    expect(paths).toContain(`${broad}/ok.txt`);
    expect(paths.filter((path) => path.startsWith(state))).toEqual([]);
  });
});
