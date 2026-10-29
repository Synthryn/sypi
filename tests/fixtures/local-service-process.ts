import assert from "node:assert/strict";
import { readSync } from "node:fs";
import { startPrivateLocalService } from "../../packages/runtime/src/service/local-service.ts";

const [stateDirectory, workspaceDirectory] = process.argv.slice(2);
assert.ok(stateDirectory && workspaceDirectory);
if (process.argv[4] === "bind-barrier") {
  // Stop at the native listen boundary: the Unix socket is bound but refuses connections.
  const binding = Reflect.get(process, "binding") as (name: string) => {
    Pipe: { prototype: { listen(backlog: number): number } };
  };
  const prototype = binding("pipe_wrap").Pipe.prototype;
  const listen = prototype.listen;
  prototype.listen = function (backlog: number) {
    process.send?.({ event: "bound" });
    assert.equal(readSync(0, Buffer.alloc(1), 0, 1, null), 1);
    prototype.listen = listen;
    return listen.call(this, backlog);
  };
  process.umask(0o177);
}
const service = await startPrivateLocalService({
  stateDirectory,
  workspaceDirectory,
  dispatch: async () => undefined,
});
process.send?.({ socketPath: service.socketPath, credentialPaths: service.credentialPaths });
