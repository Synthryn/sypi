import { execFileSync, fork, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import type * as ChildProcessModule from "node:child_process";
import { withholdCredentials } from "../../../../packages/runtime/src/service/credential-handover.ts";
import { attachOrStartRuntime } from "../../../../apps/sypi/src/runtime/attach.ts";
import { eventually } from "../../../helpers/eventually.ts";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>();
  return { ...actual, fork: vi.fn<typeof actual.fork>(actual.fork) };
});

const RUNTIME = new URL("../../../../packages/runtime/src/main.ts", import.meta.url);
const roots: string[] = [];
const fresh = () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-handover-")));
  roots.push(root);
  return root;
};

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const result of vi.mocked(fork).mock.results)
    if (result.type === "return") result.value.kill("SIGTERM");
  for (const root of roots) {
    await eventually(() => {
      if (existsSync(join(root, "state", "runtime-user.token")))
        throw new Error("runtime still running");
    });
    rmSync(root, { recursive: true, force: true });
  }
});

/** The environment the process was started with, as other processes of this user read it. */
const startingEnvironment = (pid: number) =>
  execFileSync("ps", ["eww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });

it("starts the runtime with no credential in its process environment", async () => {
  vi.stubEnv("FAKE_PROVIDER_API_KEY", "fake-key-value");
  vi.stubEnv("FAKE_SERVICE_TOKEN", "fake-token-value");
  vi.stubEnv("FAKE_DATABASE_URL", "postgres://u:fake-url-password@db/app");
  vi.stubEnv("FAKE_PLAIN_SETTING", "plain-value");
  const root = fresh();
  const state = join(root, "state");
  const workspace = join(root, "work");
  for (const directory of [state, workspace]) mkdirSync(directory, { mode: 0o700 });
  await attachOrStartRuntime(
    state,
    workspace,
    ["--state-directory", state, "--workspace", workspace, "--idle-timeout-ms", "60000"],
    RUNTIME,
  );
  const started = vi.mocked(fork).mock.results[0]?.value as ChildProcessModule.ChildProcess;
  const environment = startingEnvironment(Number(started.pid));
  // The control: the reading does show this process's environment.
  expect(environment).toContain("plain-value");
  expect(environment).not.toContain("fake-key-value");
  expect(environment).not.toContain("fake-token-value");
  expect(environment).not.toContain("fake-url-password");
});

it("hands the withheld variables to the runtime, which reads them as its own environment", async () => {
  const root = fresh();
  const module = pathToFileURL(
    join(import.meta.dirname, "../../../../packages/runtime/src/service/credential-handover.ts"),
  ).href;
  const script = join(root, "read.mjs");
  writeFileSync(
    script,
    `import { receiveCredentials } from ${JSON.stringify(module)};
await receiveCredentials();
process.stdout.write(JSON.stringify([process.env.FAKE_API_KEY, process.env.PLAIN]));
`,
  );
  const handover = withholdCredentials({ FAKE_API_KEY: "fake-ключ", PLAIN: "p" });
  expect(handover.env["FAKE_API_KEY"]).toBeUndefined();
  const child = spawn(process.execPath, [script], {
    env: handover.env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  handover.send(child.stdin);
  let output = "";
  for await (const chunk of child.stdout.setEncoding("utf8")) output += chunk;
  expect(JSON.parse(output)).toEqual(["fake-ключ", "p"]);
});
