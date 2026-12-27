import type * as Fs from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { runtimeArguments } from "../../../../apps/sypi/src/runtime/launch-args.ts";

const present = vi.hoisted(() => new Set<string>());
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof Fs>()),
  existsSync: (path: string) => present.has(path),
}));

const platform = Object.getOwnPropertyDescriptor(process, "platform");
afterEach(() => {
  present.clear();
  if (platform) Object.defineProperty(process, "platform", platform);
});

const allowed = (system: NodeJS.Platform, commands: string[]) => {
  Object.defineProperty(process, "platform", { value: system });
  const args = runtimeArguments("/s", "/w", 250, false, {
    files: "",
    fileWrites: "",
    commands,
    commandApproval: "always-ask",
  });
  return args.filter((_, index) => args[index - 1] === "--allow-command");
};

it("a system without /bin/sh starts its runtime without it", () => {
  expect(allowed("linux", ["/bin/sh"])).toEqual([]);
});

it("Windows passes /bin/sh on, which its runtime reads as Git bash", () => {
  expect(allowed("win32", ["/bin/sh"])).toEqual(["/bin/sh"]);
});

it("a Windows path in a shared config never names a file of the current folder", () => {
  present.add("C:/tools/x").add("/bin/sh");
  expect(allowed("linux", ["C:/tools/x", "/bin/sh"])).toEqual(["/bin/sh"]);
});
