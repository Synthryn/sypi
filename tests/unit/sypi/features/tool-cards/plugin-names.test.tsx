import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configWith } from "../testing.tsx";
import { mount, rowWith, toggle, unmountCards } from "./harness.tsx";
import { setPluginNames } from "../../../../../apps/sypi/src/features/tool-cards/plugin-names.ts";

beforeEach(() =>
  setPluginNames([
    {
      id: "ssh-hosts",
      displayName: "SSH hosts",
      tools: [{ name: "ssh.exec", title: "Run on host" }, { name: "ssh.read" }],
    },
  ]),
);
afterEach(async () => {
  setPluginNames([]);
  await unmountCards();
});

const open = { tools: { collapsedOther: false } };
const exec = {
  id: "x1",
  name: "ssh-hosts.ssh.exec",
  input: JSON.stringify({ host: "lh", command: "uname -a" }),
  output: JSON.stringify({
    host: "lh",
    exitCode: 0,
    command: "uname -a",
    stdout: "Darwin\n",
    stderr: "",
    durationMs: 31,
  }),
  ok: true,
};
const count = (frame: string, text: string) => frame.split(text).length - 1;

describe("a package tool card", () => {
  it("is titled with the package's display name and the tool's human title, not the raw id", async () => {
    const m = await mount([exec], open);
    expect(rowWith(m.view.frame(), "Run on host")).toContain("SSH hosts \u00b7 Run on host");
    expect(rowWith(m.view.frame(), "Run on host")).not.toContain("ssh-hosts.ssh.exec");
    m.config.set(configWith({ tools: { pluginToolTitle: "{tool} on {package}" } }));
    await m.settle();
    expect(rowWith(m.view.frame(), "Run on host")).toContain("Run on host on SSH hosts");
  });

  it("keeps the raw arguments behind a button when the typed result already shows the command", async () => {
    const m = await mount([exec], open);
    let frame = m.view.frame();
    expect(count(frame, "uname -a")).toBe(2); // header summary + the typed card's command line
    expect(frame).not.toContain('"command"');
    expect(frame).not.toContain("ssh-hosts.ssh.exec");
    await toggle(m, /Show arguments/u);
    frame = m.view.frame();
    expect(frame).toContain('"command"');
    expect(frame).toContain("ssh-hosts.ssh.exec");
    await toggle(m, /Hide arguments/u);
    expect(m.view.frame()).not.toContain('"command"');
  });

  it("falls back to the tool's id when the package gave it no title", async () => {
    const read = {
      ...exec,
      id: "x2",
      name: "ssh-hosts.ssh.read",
      output: "plain failure",
      ok: false,
    };
    const m = await mount([read], open);
    expect(rowWith(m.view.frame(), "SSH hosts")).toContain("SSH hosts \u00b7 ssh.read");
    // A failed call: one line says why; the raw id and arguments wait behind the button.
    const frame = m.view.frame();
    expect(rowWith(frame, "SSH hosts")).toContain("plain failure");
    expect(frame).not.toContain('"command"');
    expect(frame).not.toContain("ssh-hosts.ssh.read");
    await toggle(m, /Show arguments/u);
    expect(m.view.frame()).toContain('"command"');
    expect(m.view.frame()).toContain("ssh-hosts.ssh.read");
  });

  it("shows a succeeded untyped call's arguments as its content", async () => {
    const read = { ...exec, id: "x3", name: "ssh-hosts.ssh.read", output: "plain text", ok: true };
    const m = await mount([read], open);
    expect(m.view.frame()).toContain('"command"');
    expect(m.view.frame()).toContain("ssh-hosts.ssh.read");
  });
});

const call = (name: string) => ({
  id: name,
  name,
  input: "{}",
  output: JSON.stringify({ items: [] }),
  ok: true,
});

describe("tool titles keyed with the package prefix", () => {
  beforeEach(() =>
    setPluginNames([
      {
        id: "plane",
        displayName: "Plane",
        tools: [
          { name: "plane.item.list", title: "List work items" },
          { name: "task.run", title: "Run a task" },
        ],
      },
    ]),
  );

  it("finds the title whether the call carries the package prefix once or twice", async () => {
    for (const name of ["plane.item.list", "plane.plane.item.list"]) {
      const m = await mount([call(name)], open);
      expect(m.view.frame()).toContain("Plane \u00b7 List work items");
      await unmountCards();
    }
  });

  it("finds a title keyed by the bare tool name", async () => {
    const m = await mount([call("plane.task.run")], open);
    expect(m.view.frame()).toContain("Plane \u00b7 Run a task");
  });
});
