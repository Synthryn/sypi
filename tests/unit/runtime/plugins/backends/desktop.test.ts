import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { expect, it } from "vitest";
import {
  PluginEffectLedger,
  type EffectOccurrenceInput,
  type EffectBackend,
} from "../../../../../packages/runtime/src/plugins/effects.ts";
import { createDesktopBackend } from "../../../../../packages/runtime/src/plugins/backends/desktop.ts";

// macOS initializes this encoding variable in a child even when spawn receives env: {}.
const hostEnv =
  process.platform === "darwin" ? { __CF_USER_TEXT_ENCODING: expect.any(String) } : {};

function fixture() {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-desktop-"));
  const path = join(directory, "notify-send");
  const record = join(directory, "argv.json");
  return {
    directory,
    path,
    record,
    write(body = "") {
      writeFileSync(
        path,
        `#!${process.execPath}\nimport {writeFileSync} from 'node:fs';\nwriteFileSync(${JSON.stringify(record)}, JSON.stringify({argv:process.argv.slice(2),env:process.env}));\n${body}`,
      );
      chmodSync(path, 0o700);
    },
    read() {
      return JSON.parse(readFileSync(record, "utf8")) as {
        argv: string[];
        env: Record<string, string>;
      };
    },
    close() {
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

/** `budgetMs` shortens the runner's own deadline for the one submission that must hit it. */
async function submit(backend: EffectBackend, title = "notice", body = "body", budgetMs?: number) {
  const input: EffectOccurrenceInput = {
    instance: {
      runtimeId: "runtime",
      instanceId: "instance",
      profileId: "profile",
      generation: "g1",
      configRevision: "c1",
      stateNamespace: "private",
      package: {
        origin: "local",
        id: "example",
        digest: "sha256-reviewed",
        version: { major: 1, minor: 0, patch: 0 },
      },
    },
    purpose: "invocation",
    admittedConfig: {},
    registryLease: "lease",
    operationId: null,
    runId: null,
    permissionMode: "declared",
    requestedCapabilities: ["desktop.submit"],
    permissionCeiling: ["desktop.submit"],
    deadline: performance.now() + 60_000,
  };
  const ledger = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    {
      "desktop.submit": {
        capMs: backend.capMs,
        prepare: (effect, context) =>
          backend.prepare(
            effect,
            budgetMs === undefined
              ? context
              : { ...context, deadline: performance.now() + budgetMs },
          ),
      },
    },
  );
  const occurrenceId = ledger.issue(input);
  const action = ledger.admit({
    instanceId: "instance",
    occurrenceId,
    remainingMs: 60_000,
    effect: { kind: "desktop.submit", title, body },
  });
  return ledger.execute({ ...action, remainingMs: 60_000 });
}

it("desktop submission distinguishes submitted unavailable failed and unknown", async () => {
  const file = fixture();
  try {
    const backend = createDesktopBackend({
      platform: "linux",
      env: {
        PATH: file.directory,
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/controlled-session",
        DISPLAY: ":1",
        SECRET_TOKEN: "must-not-leak",
      },
    });
    file.write();
    expect(await submit(backend)).toMatchObject({
      status: "completed",
      effects: "known",
      value: { status: "submitted" },
    });
    expect(file.read()).toEqual({
      argv: ["--", "notice", "body"],
      env: {
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/controlled-session",
        DISPLAY: ":1",
        ...hostEnv,
      },
    });
    expect(
      await submit(createDesktopBackend({ platform: "linux", env: { PATH: file.directory } })),
    ).toMatchObject({ status: "refused", effects: "none", reason: "unavailable" });
    writeFileSync(file.path, "#!/nonexistent/sypi-interpreter\n");
    expect(await submit(backend)).toMatchObject({ status: "failed", effects: "none" });
    // This fixture must outlive the real runner deadline; fake timers cannot govern a child.
    file.write("setInterval(() => {}, 1000);");
    expect(await submit(backend, "notice", "body", 1600)).toMatchObject({
      status: "unknown",
      effects: "unknown",
    });
    file.write("process.kill(process.pid, 'SIGTERM');");
    expect(await submit(backend)).toMatchObject({ status: "unknown", effects: "unknown" });
    file.write("process.exit(1);");
    expect(await submit(backend)).toMatchObject({ status: "unknown", effects: "unknown" });
  } finally {
    file.close();
  }
});

it("notification text cannot inject script source", async () => {
  const file = fixture();
  try {
    file.write();
    const backend = createDesktopBackend({
      platform: "darwin",
      osascriptPath: file.path,
      env: { SECRET: "hidden" },
    });
    const title = '-title " & do shell script "';
    const body = 'quotes " backslash \\ newline\n" & do shell script "';
    expect(await submit(backend, title, body)).toMatchObject({ status: "completed" });
    const first = file.read();
    expect(first.argv).toEqual([
      "-e",
      "on run argv\n  display notification (item 2 of argv) with title (item 1 of argv)\nend run",
      "--",
      title,
      body,
    ]);
    expect(first.env).toEqual(hostEnv);
    expect(await submit(backend, "ordinary", "text")).toMatchObject({ status: "completed" });
    expect(file.read().argv[1]).toBe(first.argv[1]);
  } finally {
    file.close();
  }
});

it("unavailable platform refuses before dispatch", async () => {
  const file = fixture();
  try {
    file.write();
    expect(
      await submit(createDesktopBackend({ platform: "win32", osascriptPath: file.path })),
    ).toMatchObject({ status: "refused", effects: "none", reason: "unavailable" });
    expect(() => file.read()).toThrow(/ENOENT/u);
    expect(
      await submit(
        createDesktopBackend({
          platform: "linux",
          env: { PATH: file.directory, DBUS_SESSION_BUS_ADDRESS: "unix:path=/controlled-session" },
        }),
      ),
    ).toMatchObject({ status: "completed", value: { status: "submitted" } });
  } finally {
    file.close();
  }
});

it("gdbus submission quotes GVariant text and never retries a selected tool", async () => {
  const file = fixture();
  try {
    file.write();
    const gdbus = join(file.directory, "gdbus");
    writeFileSync(gdbus, readFileSync(file.path));
    chmodSync(gdbus, 0o700);
    rmSync(file.path);
    const backend = createDesktopBackend({
      platform: "linux",
      env: { PATH: file.directory, DBUS_SESSION_BUS_ADDRESS: "unix:path=/controlled-session" },
    });
    expect(await submit(backend, "'title", "body\\\n")).toMatchObject({ status: "completed" });
    expect(file.read().argv).toEqual([
      "call",
      "--session",
      "--dest",
      "org.freedesktop.Notifications",
      "--object-path",
      "/org/freedesktop/Notifications",
      "--method",
      "org.freedesktop.Notifications.Notify",
      "'SyPi'",
      "0",
      "''",
      "'\\'title'",
      "'body\\\\\\n'",
      "[]",
      "{}",
      "-1",
    ]);
    file.write("process.exit(1);");
    expect(await submit(backend)).toMatchObject({ status: "unknown" });
    expect(file.read().argv).toEqual(["--", "notice", "body"]);
  } finally {
    file.close();
  }
});
