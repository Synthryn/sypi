// Development only: the built runtime, seeded with the scripted `mockup` sessions.
//   node tests/fixtures/mockup-runtime.ts <state-directory> <workspace>
// Then start the built client with the same two directories; it attaches to this runtime.
import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type * as Runtime from "../../packages/runtime/src/main.ts";
import type * as Tuning from "../../packages/runtime/src/tuning.ts";
import type * as RunTools from "../../packages/runtime/src/agent/run-tools.ts";
import {
  createMockupProviderFixture,
  finishMockupRefactor,
  installMockupShim,
  removeMockupShim,
  scheduleMockupLive,
  seedMockupSessions,
} from "./mockup-provider.ts";
import { createMockupState } from "./mockup-state.ts";

const [state, workspace] = process.argv.slice(2);
if (!state || !workspace) throw new Error("usage: mockup-runtime.ts <state-directory> <workspace>");
const workspaceDirectory = resolve(workspace);

// Built output, absent until a build, so it cannot be a static import.
const built = (file: string): string =>
  new URL(`../../dist/packages/runtime/src/${file}`, import.meta.url).href;
const { startPrivateRuntimeApplication } = (await import(built("main.js"))) as typeof Runtime;
const { applyRuntimeTuning } = (await import(built("tuning.js"))) as typeof Tuning;
const { BatchActivity } = (await import(built("agent/run-tools.js"))) as typeof RunTools;

const mockup = createMockupState();
installMockupShim(BatchActivity);
// The mockup's commands name `npm` bare, which the runtime finds on the PATH they inherit.
applyRuntimeTuning({ commandEnvPass: ["PATH"] }, workspaceDirectory);
const options = {
  stateDirectory: resolve(state),
  workspaceDirectory,
  provider: mockup.gate(createMockupProviderFixture()),
  accountFetcher: mockup.accountFetcher,
  // The mockup's jobs end while the window is attached; their endings must not start turns of their own.
  jobs: { autoDeliver: false },
  grants: [
    {
      id: "user-selected-workspace-files",
      directory: ".",
      operations: ["read", "edit"] as const,
    },
    { id: "user-selected-file-writes", directory: ".", operations: ["write"] as const },
  ],
  commandPolicy: {
    grants: [{ id: "command-1", executable: realpathSync("/bin/sh"), directory: "." }],
    approval: { mode: "always-ask" as const },
  },
};

const home = process.env["SYPI_HOME"];
const homeOption = home !== undefined && isAbsolute(home) ? home : undefined;
let runtime = await startPrivateRuntimeApplication(options);
await seedMockupSessions(runtime, {
  ...(homeOption === undefined ? {} : { home: homeOption }),
  workspace: workspaceDirectory,
});
await mockup.seed(runtime, homeOption);
// A restart turns the queued message into a suspended one, which `reopen` resumes.
await runtime.close();
runtime = await startPrivateRuntimeApplication(options);
await mockup.reopen(runtime);
await finishMockupRefactor(runtime, workspaceDirectory);

const stop = async (): Promise<void> => {
  await runtime.stopActiveWork();
  await runtime.waitForActiveDispatches();
  await runtime.close();
  removeMockupShim();
};
process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());
process.stdout.write("Mockup runtime ready\n");
// Left running: the events land after the window has attached.
await scheduleMockupLive();
