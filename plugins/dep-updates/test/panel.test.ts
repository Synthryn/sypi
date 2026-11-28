import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, closeAll, fakeNpm, PACKAGE, project, start, track } from "./helpers.ts";

afterEach(cleanup);
afterEach(closeAll);

describe("/deps panel", () => {
  it("lists packages with chips, versions, advisory, link, and ask / upgrade buttons that fill the message", async () => {
    const box = start();
    expect(await box.command("")).toEqual({ status: "shown" });
    expect(box.groups()).toContain("npm (4)");
    expect(box.texts()).toContain("lodash  4.17.20 → 4.17.21");
    expect(box.texts()).toContain("react  17.0.2 → 19.1.0");
    expect(box.texts()).toContain("vitest  2.0.0 → 2.1.9 → 3.2.0");
    expect(box.texts()).toContain("security high: Prototype Pollution in lodash");
    expect(box.texts()).toContain("https://www.npmjs.com/package/react/v/19.1.0");
    expect(box.chips()).toContainEqual([
      "major 2/danger",
      "minor 1/warning",
      "patch 1/info",
      "security 2/danger",
    ]);
    expect(box.chips()).toContainEqual(["patch/info", "high advisory/danger"]);
    expect(box.chips()).toContainEqual(["major/danger", "dev/neutral"]);
    const ids = box.buttons().map((button) => button.nodeId);
    expect(ids).toContain("client:insert:/deps upgrade node:react latest");
    expect(ids).toContain(
      "client:insert:Upgrade react (node) from 17.0.2 to 19.1.0: read its changelog, make the major upgrade, fix what breaks and run the tests.",
    );
    expect(box.buttons().filter((button) => button.label === "Ask the agent")).toHaveLength(5);
    expect(
      box.groups().some((label) => label.startsWith("Security advisories, not behind (1)")),
    ).toBe(true);
    expect(box.texts()).toContain("minimist  security moderate: Prototype Pollution");
  });

  it("choices and the filter narrow the list; a press on Rescan scans again", async () => {
    const box = start();
    await box.command("");
    await box.choose("jump", "major");
    expect(box.texts().filter((text) => text.includes("→"))).toEqual([
      "react  17.0.2 → 19.1.0",
      "vitest  2.0.0 → 2.1.9 → 3.2.0",
    ]);
    await box.choose("jump", "patch");
    await box.choose("security", "security");
    expect(box.texts().filter((text) => text.includes("→"))).toEqual(["lodash  4.17.20 → 4.17.21"]);
    await box.choose("security", "all");
    await box.type("filter", "scope");
    expect(box.texts().filter((text) => text.includes("→"))).toEqual(["@scope/pkg  1.2.3 → 1.3.0"]);
    await box.type("filter", "zzz");
    expect(box.texts()).toContain("No package matches the filters.");
    await box.type("filter", "");
    await box.press("refresh");
    expect(box.texts().filter((text) => text.includes("→"))).toHaveLength(4);
  });

  it("settings change what is drawn: labels, prompts, tones, links, rows per page, minimum jump, target", async () => {
    const box = start({
      askLabel: "Explain",
      upgradeLabel: "Bump",
      askPrompt: "Bump {name} to {latest} ({wanted})",
      jumpTones: { major: "warning", patch: "success" },
      securityTone: "neutral",
      showLinks: false,
      rowsShown: 2,
      upgradeTo: "wanted",
    });
    await box.command("");
    const labels = box.buttons().map((button) => button.label);
    expect(labels).toContain("Explain");
    expect(labels).toContain("Bump");
    expect(labels).not.toContain("Ask the agent");
    expect(box.buttons().map((button) => button.nodeId)).toContain(
      "client:insert:Bump lodash to 4.17.21 (4.17.21)",
    );
    expect(box.buttons().map((button) => button.nodeId)).toContain(
      "client:insert:/deps upgrade node:lodash wanted",
    );
    expect(box.chips()).toContainEqual(["patch/success", "high advisory/neutral"]);
    expect(box.texts().filter((text) => text.startsWith("https://"))).toEqual([]);
    expect(box.texts().filter((text) => text.includes("→"))).toHaveLength(2);
    expect(box.buttons().map((button) => button.nodeId)).toContain("next");
    await box.press("next");
    expect(box.texts().filter((text) => text.includes("→"))).toEqual([
      "vitest  2.0.0 → 2.1.9 → 3.2.0",
      "@scope/pkg  1.2.3 → 1.3.0",
    ]);
    expect(box.buttons().map((button) => button.nodeId)).toContain("prev");
    box.nextConfig({ path: [box.bin], minJump: "major" });
    await box.press("refresh");
    expect(box.texts().filter((text) => text.includes("→"))).toHaveLength(2);
  });

  it("an ecosystem choice appears with more than one ecosystem, and a tool that is not installed is explained", async () => {
    const { root, bin } = project(
      { "package.json": PACKAGE, "go.mod": "module app\n" },
      {
        npm: fakeNpm(),
        go: `#!/bin/sh\necho '{"Path":"github.com/a/b","Version":"v1.0.0","Update":{"Version":"v1.0.1"}}'\n`,
      },
    );
    const box = track(app(root, { path: [bin] }));
    await box.command("");
    expect(box.groups()).toEqual(expect.arrayContaining(["npm (4)", "go (1)"]));
    await box.choose("ecosystem", "go");
    expect(box.texts().filter((text) => text.includes("→"))).toEqual([
      "github.com/a/b  v1.0.0 → v1.0.1",
    ]);
    expect(box.texts()).toContain("https://github.com/a/b/releases/tag/v1.0.1");
    await box.choose("ecosystem", "all");
    expect(box.texts().filter((text) => text.includes("→"))).toHaveLength(5);
  });

  it("a disabled plugin says so; unsupported actions are answered, not drawn", async () => {
    const off = start({ enabled: false });
    await off.command("");
    expect(off.texts()[0]).toContain("turned off");
    const box = start();
    await box.command("");
    expect(await box.press("gone")).toEqual({ status: "That action is no longer available." });
    expect(await box.press("client:insert:hello")).toEqual({
      status: expect.stringContaining("Your client does not run package buttons"),
    });
  });
});

describe("/deps command", () => {
  it("hands `upgrade` to deps.upgrade as a run of its own, so the tool's approval applies", async () => {
    const box = start();
    expect(await box.command("upgrade lodash wanted")).toEqual({ status: "started" });
    expect(box.effects.findLast((effect) => effect.kind === "child.delegate")).toEqual({
      kind: "child.delegate",
      parentRunId: "run",
      tool: "deps.upgrade",
      input: { package: "lodash", to: "wanted" },
    });
    await box.command("upgrade node:react");
    expect(box.effects.findLast((effect) => effect.kind === "child.delegate")).toMatchObject({
      input: { package: "node:react" },
    });
    expect(box.texts()[0]).toContain("Upgrade of node:react started");
    // Nothing ran yet: the host asks first.
    expect(() => readFileSync(box.log, "utf8")).toThrow("ENOENT");
    await expect(box.command("upgrade")).rejects.toThrow("Use /deps upgrade");
    await expect(start({ enabled: false }).command("upgrade lodash")).rejects.toThrow("turned off");
  });

  it("the argument is a filter for the panel", async () => {
    const box = start();
    await box.command("react");
    expect(box.texts().filter((text) => text.includes("→"))).toEqual(["react  17.0.2 → 19.1.0"]);
  });
});
