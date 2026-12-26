import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  peerTransfer,
  type ImportView,
} from "../../../../apps/sypi/src/runtime/profile-transfer.ts";

const view = (source: string) => ({ skills: [{ name: "lint", source }] }) as unknown as ImportView;

it("puts imported skills in SyPi's skill folder and never replaces one already there", async () => {
  const folder = await mkdtemp(join(tmpdir(), "sypi-skills-"));
  const peer = {
    importProfile: async () => ({ profile: { id: "p", displayName: "P" }, warnings: [] }),
    selectProfile: async () => undefined,
  } as unknown as Parameters<typeof peerTransfer>[0];
  const transfer = peerTransfer(peer, { home: folder, project: folder }, folder);
  const first = await transfer.confirmImport(view("one"), "P");
  expect(first.ok && first.value.skills).toEqual({ added: ["lint"], kept: [] });
  await writeFile(join(folder, "lint", "SKILL.md"), "edited by the user");

  const again = await transfer.confirmImport(view("two"), "P");
  expect(again.ok && again.value.skills).toEqual({ added: [], kept: ["lint"] });
  expect(await readFile(join(folder, "lint", "SKILL.md"), "utf8")).toBe("edited by the user");
  expect(await readdir(folder)).toEqual(["lint"]);
});
