import assert from "node:assert/strict";
import { startPrivateLocalService } from "../../packages/runtime/src/service/local-service.ts";

const [stateDirectory, workspaceDirectory] = process.argv.slice(2);
assert.ok(stateDirectory && workspaceDirectory);
const service = await startPrivateLocalService({
  stateDirectory,
  workspaceDirectory,
  dispatch: async () => undefined,
});
process.send?.({ socketPath: service.socketPath, credentialPaths: service.credentialPaths });
