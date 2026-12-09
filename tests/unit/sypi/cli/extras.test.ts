import { describe, expect, it, vi } from "vitest";
import { run as runModels } from "../../../../apps/sypi/src/cli/models.ts";
import { run as runUpdate } from "../../../../apps/sypi/src/cli/update.ts";
import { parseHeadless } from "../../../../apps/sypi/src/headless/args.ts";
import { parseArguments } from "../../../../apps/sypi/src/runtime/launch-args.ts";
import type { ModelsSource } from "../../../../apps/sypi/src/runtime/models.ts";
import { harness } from "./support.ts";

describe("other agents' flag spellings", () => {
  it("short and long aliases land on the same fields", () => {
    expect(parseArguments(["-c"]).resume).toEqual({ kind: "last" });
    expect(parseArguments(["-r"]).resume).toEqual({ kind: "pick" });
    expect(parseArguments(["--session=s1"]).resume).toEqual({ kind: "id", id: "s1" });
    expect(parseArguments(["--cwd", "/x"]).workspace).toBe("/x");
    expect(parseArguments(["--add-dir", "/a", "--add-dir", "/b"]).addDirs).toEqual(["/a", "/b"]);
    expect(parseArguments(["-e", "/p", "--extension", "/q"]).overrides).toContainEqual({
      id: "pluginBundles.directories",
      raw: JSON.stringify(["/p", "/q"]),
    });
    expect(parseArguments(["--fork", "s1"]).fork).toBe("s1");
    expect(() => parseArguments(["--fork", "s1", "--continue"])).toThrow(/--continue/u);
  });

  it("-p prints and --effort takes any level", () => {
    expect(parseHeadless(["-p", "hi"])).toMatchObject({ prompt: "hi" });
    expect(parseArguments(["--effort", "xhigh"]).effort).toBe("xhigh");
  });

  it("SYPI_PROFILE picks the profile and the flag wins", () => {
    expect(parseArguments([], { SYPI_PROFILE: "work" }).profile).toBe("work");
    expect(parseArguments(["--profile", "home"], { SYPI_PROFILE: "work" }).profile).toBe("home");
    expect(parseArguments(["--continue"], { SYPI_PROFILE: "work" }).profile).toBeUndefined();
    expect(parseHeadless(["-p", "hi"], { SYPI_PROFILE: "work" })).toMatchObject({
      profile: "work",
    });
  });
});

const entry = (key: string, efforts: string[]) => ({
  key,
  name: key.toUpperCase(),
  contextWindow: 200000,
  efforts,
});

const tags = (...names: string[]) =>
  vi.fn<typeof fetch>(() => Promise.resolve(Response.json(names.map((name) => ({ name })))));

describe("sypi --models", () => {
  const source = {
    models: () =>
      Promise.resolve({
        ok: true,
        current: undefined,
        failures: [],
        models: [entry("a:one", ["low", "high"]), entry("b:two", [])],
      }),
  } as unknown as ModelsSource;

  it("lists models and narrows by search", async () => {
    const io = harness({ source });
    expect(await runModels(["two"], io)).toBe(0);
    expect(io.text()).toBe("b:two  B:TWO 200k\n");
    const all = harness({ source });
    await runModels([], all);
    expect(all.text()).toContain("[low,high]");
  });
});

describe("sypi --update", () => {
  it("runs the upgrade only after a yes", async () => {
    const upgrade = vi.fn<() => Promise<number>>(() => Promise.resolve(0));
    const no = harness({ interactive: true, answers: ["n"] });
    await runUpdate([], no, { fetch: tags("v9.0.0"), installed: "1.0.0", upgrade });
    expect(upgrade).not.toHaveBeenCalled();
    const yes = harness({ interactive: true, answers: ["y"] });
    expect(await runUpdate([], yes, { fetch: tags("v9.0.0"), installed: "1.0.0", upgrade })).toBe(
      0,
    );
    expect(upgrade).toHaveBeenCalledTimes(1);
  });

  it("--check and a pipe never offer it, and a current install says so", async () => {
    const upgrade = vi.fn<() => Promise<number>>(() => Promise.resolve(0));
    const io = harness({ interactive: true });
    await runUpdate(["--check"], io, { fetch: tags("v9.0.0"), installed: "1.0.0", upgrade });
    expect(io.asked).toEqual([]);
    const same = harness();
    await runUpdate([], same, { fetch: tags("v1.0.0"), installed: "1.0.0", upgrade });
    expect(same.text()).toContain("up to date");
    expect(upgrade).not.toHaveBeenCalled();
  });
});
