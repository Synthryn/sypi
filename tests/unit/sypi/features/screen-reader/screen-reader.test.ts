import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isHeadless } from "../../../../../apps/sypi/src/headless/args.ts";
import { runHeadless } from "../../../../../apps/sypi/src/headless/index.ts";
import { io, start } from "../../headless/harness.ts";

const talk = async (runtime: Awaited<ReturnType<typeof start>>, typed: string[]) => {
  const streams = io();
  const code = await runHeadless(
    ["--screen-reader"],
    streams,
    {},
    runtime.open,
    (async function* () {
      yield* typed;
    })(),
  );
  return { code, out: streams.out };
};

describe("sypi --screen-reader", () => {
  it("runs without the screen", () => {
    expect(isHeadless(["--screen-reader"])).toBe(true);
  });

  it("reads each reply once, as plain lines, and asks for the next message", async () => {
    const runtime = await start();
    const { code, out } = await talk(runtime, ["hello", "/model", "again", "/quit"]);
    expect(code).toBe(0);
    expect(out.match(/answer \d/gu)).toEqual(["answer 1", "answer 2"]);
    expect(out).toContain("Your message:\nanswer 1\nReply finished.\nYour message:");
    expect(out).toContain("Commands are not available");
    expect(out).not.toContain("\x1b");
  });

  it("offers an approval as numbered choices and runs the tool only when allowed", async () => {
    const runtime = await start({ files: true });
    const made = join(runtime.workspace, "made.txt");
    const denied = await talk(runtime, ["please write it", "nonsense", "1", "/quit"]);
    expect(denied.out).toContain("1. Deny\n2. Allow once\nType a number, then Enter:");
    expect(denied.out.match(/Approval needed/gu)).toHaveLength(2);
    expect(existsSync(made)).toBe(false);
    const other = await start({ files: true });
    await talk(other, ["please write it", "2", "/quit"]);
    expect(existsSync(join(other.workspace, "made.txt"))).toBe(true);
  });

  it("offers a question's options by number", async () => {
    const runtime = await start();
    const { out } = await talk(runtime, ["please ask me", "2", "/quit"]);
    expect(out).toContain("Which colour?\n1. crimson\n2. teal");
    expect(out).toContain("All done.");
    expect(runtime.bodies.at(-1)).toContain("teal");
  });

  it("denies what is waiting when the input ends", async () => {
    const runtime = await start({ files: true });
    const { code } = await talk(runtime, ["please write it"]);
    expect(code).toBe(0);
    expect(existsSync(join(runtime.workspace, "made.txt"))).toBe(false);
  });
});
