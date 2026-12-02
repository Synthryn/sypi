import { expect, it } from "vitest";
import { offeredSshAgent } from "../../../../packages/runtime/src/plugins/ssh-agent.ts";

it("offers the runtime's agent socket only when it is an absolute path", () => {
  expect(offeredSshAgent({ SSH_AUTH_SOCK: "/tmp/agent.sock" })).toEqual({
    SYPI_PLUGIN_SSH_AUTH_SOCK: "/tmp/agent.sock",
  });
  for (const socket of [undefined, "", "relative.sock", "/tmp/a\0b"])
    expect(offeredSshAgent({ SSH_AUTH_SOCK: socket })).toEqual({});
});
