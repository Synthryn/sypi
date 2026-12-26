import { describe, expect, it } from "vitest";
import { DRIVERS } from "../../../../../apps/sypi/src/features/multiplexers/drivers.ts";

function open(fails?: string) {
  const ran: string[] = [];
  const opened = DRIVERS.zellij.open(
    {
      bin: "zellij",
      env: { ZELLIJ_PANE_ID: "7" },
      run: (_bin, args) => {
        ran.push(args.join("|"));
        return fails !== undefined && args.includes("--no-focus")
          ? Promise.reject(new Error(fails))
          : Promise.resolve("3\n");
      },
    },
    { title: "git", command: "lazygit", args: ["-p", "a b"], cwd: "/work" },
    { place: "tab", direction: "right", percent: 50, focus: false },
  );
  return { ran, opened };
}

describe("a zellij tab opened without taking focus", () => {
  it("asks zellij to keep the focus, and does without on a version that has no such option", async () => {
    const recent = open();
    await recent.opened;
    expect(recent.ran).toEqual(["action|new-tab|-n|git|-c|/work|--no-focus|--|lazygit|-p|a b"]);
    const old = open("error: Found argument '--no-focus' which wasn't expected");
    await old.opened;
    expect(old.ran.at(-1)).toBe("action|new-tab|-n|git|-c|/work|--|lazygit|-p|a b");
  });

  it("does not open a second tab after any other failure", async () => {
    const broken = open("no session");
    await expect(broken.opened).rejects.toThrow("no session");
    expect(broken.ran).toHaveLength(1);
  });
});
