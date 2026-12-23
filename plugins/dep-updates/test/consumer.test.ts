import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, closeAll, fakeNpm, project, start, track } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);
afterEach(closeAll);

describe("deps.outdated", () => {
  it("returns a row per package with versions, jump, advisory and changelog, worst first", async () => {
    const box = start();
    const result = await box.call("deps.outdated", {});
    expect(result["columns"]).toEqual([
      "package",
      "current",
      "wanted",
      "latest",
      "jump",
      "security",
      "changelog",
    ]);
    const rows = result["rows"] as string[][];
    expect(rows.map((row) => row[0])).toEqual([
      "node:lodash",
      "node:react",
      "node:vitest",
      "node:@scope/pkg",
    ]);
    expect(rows[0]).toEqual([
      "node:lodash",
      "4.17.20",
      "4.17.21",
      "4.17.21",
      "patch",
      "high: Prototype Pollution in lodash",
      "https://www.npmjs.com/package/lodash/v/4.17.21",
    ]);
    expect(result["summary"]).toContain(
      "4 outdated (2 major, 1 minor, 1 patch), 1 with security advisories",
    );
  });

  it("narrows by jump, filter and security; security also lists flagged packages that are not behind", async () => {
    const box = start();
    const ids = async (input: object) =>
      ((await box.call("deps.outdated", input))["rows"] as string[][]).map((row) => row[0]);
    expect(await ids({ jump: "major" })).toEqual(["node:react", "node:vitest"]);
    expect(await ids({ filter: "SCOPE" })).toEqual(["node:@scope/pkg"]);
    expect(await ids({ security: true })).toEqual(["node:lodash", "node:minimist"]);
    expect(await ids({ limit: 1 })).toEqual(["node:lodash"]);
    expect((await box.call("deps.outdated", { limit: 1 }))["truncated"]).toBe(true);
  });

  it("follows the settings: minJump, ignore, toolRows and showLinks", async () => {
    const box = start({ minJump: "minor", ignore: ["react"], toolRows: 2, showLinks: false });
    const result = await box.call("deps.outdated", {});
    const rows = result["rows"] as string[][];
    expect(rows.map((row) => row[0])).toEqual(["node:vitest", "node:@scope/pkg"]);
    expect(rows.every((row) => row[6] === "")).toBe(true);
    expect((await box.call("deps.outdated", { jump: "patch" }))["count"]).toBe(2);
  });

  it("says what failed or is missing in notes, and refuses unknown arguments and a disabled plugin", async () => {
    const broken = start({}, fakeNpm('{"error":{"summary":"no lockfile"}}'));
    const result = await broken.call("deps.outdated", {});
    expect((result["notes"] as string[])[0]).toContain("node: npm outdated --json");
    await expect(broken.call("deps.outdated", { nope: 1 })).rejects.toThrow("Invalid input");
    await expect(broken.call("deps.outdated", { jump: "huge" })).rejects.toThrow("jump must be");
    const off = start({ enabled: false });
    await expect(off.call("deps.outdated", {})).rejects.toThrow("turned off");
  });
});

const ran = async (config: Record<string, unknown>, input: object) => {
  const box = start(config);
  await box.call("deps.upgrade", input);
  return readFileSync(box.log, "utf8").trim();
};

describe("deps.upgrade", () => {
  it("runs the package manager as a host job and returns its output", async () => {
    const box = start();
    const result = await box.call("deps.upgrade", { package: "lodash" });
    expect(result).toMatchObject({
      status: "exited",
      exitCode: 0,
      command: "npm install lodash@4.17.21",
      package: "node:lodash",
      refused: false,
      job: "up1",
    });
    expect(String(result["output"])).toContain("added 1 package");
    expect(String(result["text"])).toContain(
      "Upgrade of node:lodash from 4.17.20 to 4.17.21 succeeded",
    );
    expect(readFileSync(box.log, "utf8")).toBe("install lodash@4.17.21\n");
    expect(box.effects.filter((effect) => effect["kind"] === "job.register")).toEqual([
      {
        kind: "job.register",
        jobId: "up1",
        title: "Upgrade node:lodash (npm install lodash@4.17.21)",
        stoppable: true,
      },
    ]);
    await eventually(() =>
      expect(box.reports.some((report) => report.status !== undefined)).toBe(true),
    );
    expect(box.reports.map((report) => report.append ?? "").join("")).toContain(
      "deprecation warning",
    );
    expect(box.reports.at(-1)).toEqual({ jobId: "up1", status: "exited", exitCode: 0 });
  });

  it("the target is the setting, or `to`: wanted, an exact version, and -D for a dev dependency", async () => {
    expect(await ran({ upgradeTo: "wanted" }, { package: "node:vitest" })).toBe(
      "install -D vitest@2.1.9",
    );
    expect(await ran({ upgradeTo: "wanted" }, { package: "react", to: "latest" })).toBe(
      "install react@19.1.0",
    );
    expect(await ran({}, { package: "@scope/pkg", to: "1.2.9" })).toBe("install @scope/pkg@1.2.9");
  });

  it("an upgrade changes what the next check says (the cached scan is dropped)", async () => {
    const box = start();
    expect(((await box.call("deps.outdated", {}))["rows"] as string[][]).length).toBe(4);
    await box.call("deps.upgrade", { package: "lodash" });
    const after = await box.call("deps.outdated", {});
    // Only what the audit still flags is left, with no versions to move.
    expect((after["rows"] as string[][]).map((row) => row[1])).toEqual(["", ""]);
  });

  it("a failing install comes back as a result with its exit code and output", async () => {
    const outdated = JSON.stringify({
      "fail-me": { current: "1.0.0", wanted: "1.1.0", latest: "1.1.0" },
    });
    const box = start({}, fakeNpm(outdated));
    expect(await box.call("deps.upgrade", { package: "fail-me" })).toMatchObject({
      status: "exited",
      exitCode: 1,
      refused: false,
    });
    expect(String((await box.call("deps.upgrade", { package: "fail-me" }))["output"])).toContain(
      "npm ERR! 404",
    );
  });

  it("refuses with a reason: unknown package, bad target, off, and a package already being upgraded", async () => {
    const box = start();
    expect(await box.call("deps.upgrade", { package: "nope" })).toMatchObject({
      refused: true,
      status: "refused",
      text: expect.stringContaining("is not outdated here"),
    });
    expect(await box.call("deps.upgrade", { package: "lodash", to: "--force" })).toMatchObject({
      refused: true,
    });
    expect(await box.call("deps.upgrade", { package: "lodash", to: "1.0.0 && rm" })).toMatchObject({
      refused: true,
    });
    await expect(box.call("deps.upgrade", { package: "lodash", extra: 1 })).resolves.toMatchObject({
      refused: true,
    });
    const off = start({ enabled: false });
    expect(await off.call("deps.upgrade", { package: "lodash" })).toMatchObject({ refused: true });
    const slow = start(
      { waitSeconds: 1 },
      fakeNpm(
        JSON.stringify({ "slow-pkg": { current: "1.0.0", wanted: "2.0.0", latest: "2.0.0" } }),
      ),
    );
    const running = await slow.call("deps.upgrade", { package: "slow-pkg" });
    expect(running).toMatchObject({ status: "running", exitCode: null });
    expect(await slow.call("deps.upgrade", { package: "slow-pkg" })).toMatchObject({
      refused: true,
      text: expect.stringContaining("already being upgraded"),
    });
  });

  it("maxRunning limits upgrades at once, and a cancelled call stops what it started", async () => {
    const outdated = JSON.stringify({
      "slow-a": { current: "1.0.0", wanted: "2.0.0", latest: "2.0.0" },
      "slow-b": { current: "1.0.0", wanted: "2.0.0", latest: "2.0.0" },
    });
    const box = start({ maxRunning: 1, waitSeconds: 1 }, fakeNpm(outdated));
    await box.call("deps.upgrade", { package: "slow-a" });
    expect(await box.call("deps.upgrade", { package: "slow-b" })).toMatchObject({
      refused: true,
      text: expect.stringContaining("1 upgrades are already running"),
    });
    const other = start({}, fakeNpm(outdated));
    const abort = new AbortController();
    const pending = other.call("deps.upgrade", { package: "slow-a" }, 60000, abort.signal);
    await eventually(() => expect(other.consumer.jobs.list().length > 0).toBe(true));
    abort.abort();
    expect(await pending).toMatchObject({ status: "stopped" });
  });
});

describe("crates.io fallback", () => {
  const CARGO = '[package]\nname = "app"\n[dependencies]\nserde = "1.0"\n';
  const NO_OUTDATED = '#!/bin/sh\necho "error: no such command: \\`outdated\\`" >&2\nexit 101\n';
  const destination = {
    destinationId: "crates-get",
    destinationRevision: "rev-1",
    method: "GET",
    url: "https://crates.io/api/v1/crates/",
  };

  it("asks through the consented destination and reports where the versions came from", async () => {
    const { root, bin } = project({ "Cargo.toml": CARGO }, { cargo: NO_OUTDATED });
    const asked: Record<string, unknown>[] = [];
    const box = track(
      app(root, { path: [bin], destinations: [destination] }, (effect) => {
        asked.push(effect);
        return { statusCode: 200, body: '{"crate":{"max_stable_version":"1.0.214"}}' };
      }),
    );
    const result = await box.call("deps.outdated", {});
    expect(result["rows"]).toEqual([
      ["cargo:serde", "1.0", "", "1.0.214", "patch", "", "https://crates.io/crates/serde/1.0.214"],
    ]);
    expect(String((result["notes"] as string[])[0])).toContain("asked crates.io");
    expect(asked[0]).toMatchObject({
      destinationId: "crates-get",
      method: "GET",
      url: "https://crates.io/api/v1/crates/serde",
    });
  });

  it("without a destination the note points at the guided setup, and nothing is sent", async () => {
    const { root, bin } = project({ "Cargo.toml": CARGO }, { cargo: NO_OUTDATED });
    const box = track(app(root, { path: [bin] }));
    const result = await box.call("deps.outdated", {});
    expect(result["count"]).toBe(0);
    expect(String((result["notes"] as string[])[0])).toContain("Connect an HTTP API");
    expect(box.effects.some((effect) => effect.kind === "network.request")).toBe(false);
  });

  it("a registry answer that is not a 200 is reported", async () => {
    const { root, bin } = project({ "Cargo.toml": CARGO }, { cargo: NO_OUTDATED });
    const box = track(
      app(root, { path: [bin], destinations: [destination] }, () => ({
        statusCode: 404,
        body: "",
      })),
    );
    const result = await box.call("deps.outdated", {});
    expect(String((result["notes"] as string[])[0])).toContain("crates.io answered 404 for serde");
  });
});
