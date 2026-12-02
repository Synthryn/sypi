import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { connectPrivateLocalService } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { startPrivateLocalService } from "../../../../packages/runtime/src/service/local-service.ts";

// A request that waits for the person's consent holds its connection unless the service answers other
// frames meanwhile; the consent decision travels on that same connection.
it.each(["client.session.submit", "client.view.action"])(
  "%s lets the consent decision it waits for arrive on its own connection",
  async (waiting) => {
    const temporary = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-consent-wait-")));
    const stateDirectory = join(temporary, "state");
    const workspaceDirectory = join(temporary, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    let decide!: () => void;
    const decided = new Promise<void>((done) => {
      decide = done;
    });
    const service = await startPrivateLocalService({
      stateDirectory,
      workspaceDirectory,
      dispatch: async (frame) => {
        const call = parseRpcEnvelope(frame);
        if (call.kind !== "request") return undefined;
        if (call.method === waiting) await decided;
        else decide();
        return encodeRpcResponse(call.id, { result: { answered: call.method } });
      },
    });
    const client = await connectPrivateLocalService({
      socketPath: service.socketPath,
      credentialPath: service.credentialPaths.user,
    });
    try {
      const request = client.sendFrame(encodeRpcRequest(waiting, "waits", {}));
      const consent = client.sendFrame(
        encodeRpcRequest("client.plugin.approval.decide", "decides", {}),
      );
      const answers = Promise.all([request, consent]);
      const timeout = new Promise<"stuck">((done) => setTimeout(() => done("stuck"), 3000));
      expect(await Promise.race([answers, timeout])).not.toBe("stuck");
    } finally {
      decide();
      await client.close().catch(() => undefined);
      await service.close().catch(() => undefined);
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);
