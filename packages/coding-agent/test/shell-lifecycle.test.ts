import { afterEach, describe, expect, it } from "vitest";
import {
  getShellEnv,
  terminateProcessTree,
  type ProcessTreeTerminationOptions,
} from "../src/utils/shell.ts";

const environmentKeys = [
  "SYPI_SHELL_TEST_MANAGED",
  "SHELL_TEST_TOKEN",
  "SHELL_TEST_PLAIN",
] as const;

const originalEnvironment = new Map<string, string | undefined>();

afterEach(() => {
  for (const key of environmentKeys) {
    const value = originalEnvironment.get(key);
    if (value === undefined) Reflect.deleteProperty(process.env, key);
    else process.env[key] = value;
  }
  originalEnvironment.clear();
});

function setTestEnvironment(
  values: Readonly<Record<(typeof environmentKeys)[number], string>>,
): void {
  for (const key of environmentKeys) {
    originalEnvironment.set(key, process.env[key]);
    if (key in values) process.env[key] = values[key];
  }
}

describe("shell child environment", () => {
  it("scrubs ambient credentials and SyPi variables but keeps explicit overrides", () => {
    setTestEnvironment({
      SYPI_SHELL_TEST_MANAGED: "ambient-managed",
      SHELL_TEST_TOKEN: "ambient-token",
      SHELL_TEST_PLAIN: "ambient-plain",
    });

    const scrubbed = getShellEnv();
    expect(scrubbed.SYPI_SHELL_TEST_MANAGED).toBeUndefined();
    expect(scrubbed.SHELL_TEST_TOKEN).toBeUndefined();
    expect(scrubbed.SHELL_TEST_PLAIN).toBe("ambient-plain");

    const env = getShellEnv({
      SHELL_TEST_TOKEN: "explicit-token",
      SYPI_SHELL_TEST_MANAGED: "explicit-managed",
      SHELL_TEST_PLAIN: undefined,
    });

    expect(env.SHELL_TEST_TOKEN).toBe("explicit-token");
    expect(env.SYPI_SHELL_TEST_MANAGED).toBe("explicit-managed");
    expect(env.SHELL_TEST_PLAIN).toBeUndefined();
  });
});

describe("process tree termination", () => {
  it("escalates from TERM to KILL and waits for quiescence", async () => {
    let alive = true;
    const signals: NodeJS.Signals[] = [];
    const options: ProcessTreeTerminationOptions = {
      graceMs: 0,
      isAlive: () => alive,
      sendSignal: (_pid, signal) => {
        signals.push(signal);
        if (signal === "SIGKILL") alive = false;
      },
    };

    await terminateProcessTree(42, options);

    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(alive).toBe(false);
  });

  it("reports a stable error when forced termination does not quiesce", async () => {
    await expect(
      terminateProcessTree(42, {
        graceMs: 0,
        isAlive: () => true,
        sendSignal: () => {},
      }),
    ).rejects.toThrow("process tree did not quiesce after SIGKILL");
  });
});
