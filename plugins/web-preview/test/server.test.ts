import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { detectServer, Refusal, words } from "../src/detect.ts";
import { DevServer, listening, type Start } from "../src/server.ts";
import { app, cleanup, freePort, signal } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);

describe("detectServer", () => {
  it("runs the first listed package.json script with the project's package manager", async () => {
    const box = await app();
    writeFileSync(
      join(box.workspace, "package.json"),
      JSON.stringify({ scripts: { start: "node a.js", dev: "vite --port 4321" } }),
    );
    expect(detectServer(box.workspace, configuration({}))).toEqual({
      argv: ["npm", "run", "dev"],
      label: "npm run dev",
      portHint: 4321,
    });
    writeFileSync(join(box.workspace, "pnpm-lock.yaml"), "");
    expect(detectServer(box.workspace, configuration({ scripts: ["start"] })).argv).toEqual([
      "pnpm",
      "run",
      "start",
    ]);
  });

  it("explains what is missing", async () => {
    const box = await app();
    expect(() => detectServer(box.workspace, configuration({}))).toThrow("No package.json");
    writeFileSync(join(box.workspace, "package.json"), JSON.stringify({ scripts: { test: "x" } }));
    expect(() => detectServer(box.workspace, configuration({}))).toThrow(Refusal);
    expect(() => detectServer(box.workspace, configuration({}))).toThrow("dev, start, serve");
  });

  it("prefers the command setting", async () => {
    const box = await app();
    const spec = detectServer(box.workspace, configuration({ command: "bun x serve -p 9000" }));
    expect(spec).toMatchObject({ argv: ["bun", "x", "serve", "-p", "9000"], portHint: 9000 });
  });

  it("splits words with quotes and refuses an open quote", () => {
    expect(words(`node "a b.js" 'c d'`)).toEqual(["node", "a b.js", "c d"]);
    expect(() => words(`node "a`)).toThrow("unclosed quote");
  });
});

const start = (
  box: Awaited<ReturnType<typeof app>>,
  argv: string[],
  extra: Partial<Start> = {},
): Start => ({
  argv,
  cwd: box.workspace,
  env: { PATH: process.env["PATH"] },
  port: undefined,
  fixedPort: false,
  waitMs: 15000,
  signal: signal(),
  hooks: { output: () => undefined, end: () => undefined },
  ...extra,
});

describe("DevServer", () => {
  it("waits for the port, keeps log and error lines, and stops with its children", async () => {
    const box = await app();
    const port = await freePort();
    const server = new DevServer();
    const ended: string[] = [];
    await server.start(
      "fake",
      start(box, [process.execPath, "server.mjs", `listen=${port}`, "start-delay=400"], {
        hooks: { output: () => undefined, end: (status) => ended.push(status) },
      }),
    );
    // No hint was given: the port came from the server's own address line.
    expect(server.port).toBe(port);
    expect(server.url).toBe(`http://localhost:${port}`);
    expect(server.lines).toContain("Local:   http://localhost:" + port + "/");
    // stderr is another pipe: it can arrive after the port already answers.
    await eventually(() => expect(server.errors).toEqual(["warning: an Error went to stderr"]));
    expect(await listening(port)).toBe(true);
    await server.stop();
    expect(server.phase).toBe("stopped");
    expect(ended).toEqual(["cancelled"]);
    expect(await listening(port)).toBe(false);
  });

  it("uses a hinted port when the server says nothing", async () => {
    const box = await app();
    const port = await freePort();
    const server = new DevServer();
    await server.start(
      "quiet",
      start(box, [process.execPath, "server.mjs", `listen=${port}`, "quiet"], {
        port,
        fixedPort: true,
      }),
    );
    expect(server.url).toBe(`http://localhost:${port}`);
    await server.stop();
  });

  it("fails with the server's last error when it ends before listening", async () => {
    const box = await app();
    const server = new DevServer();
    await expect(
      server.start("crash", start(box, [process.execPath, "server.mjs", "crash"], { port: 1 })),
    ).rejects.toThrow("Cannot find module 'vite'");
    expect(server.phase).toBe("failed");
    expect(server.exitCode).toBe(1);
  });

  it("says so when the program is not installed", async () => {
    const box = await app();
    const server = new DevServer();
    await expect(server.start("none", start(box, ["no-such-program-xyz"]))).rejects.toThrow(
      "no-such-program-xyz is not installed",
    );
  });

  it("gives up and stops the server when the port never opens", async () => {
    const box = await app();
    const port = await freePort();
    const server = new DevServer();
    await expect(
      server.start(
        "slow",
        start(box, [process.execPath, "server.mjs", `listen=${port}`, "start-delay=60000"], {
          waitMs: 800,
        }),
      ),
    ).rejects.toThrow("did not listen within 1 seconds (no port found");
    expect(server.running).toBe(false);
  });

  it("stops when the start is cancelled", async () => {
    const box = await app();
    const port = await freePort();
    const controller = new AbortController();
    const server = new DevServer();
    const starting = server.start(
      "cancelled",
      start(box, [process.execPath, "server.mjs", `listen=${port}`, "start-delay=60000"], {
        signal: controller.signal,
      }),
    );
    setTimeout(() => controller.abort(), 300);
    await expect(starting).rejects.toThrow("Cancelled.");
    await server.stop();
    expect(server.running).toBe(false);
  });
});
