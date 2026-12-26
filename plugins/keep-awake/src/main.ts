import { definePlugin } from "@synthryn/sypi/sdk/host";
import { Awake } from "./awake.ts";
import { declarations } from "./declarations.ts";
import { start } from "./inhibit.ts";

let awake: Awake | undefined;

definePlugin({
  name: "keep-awake",
  declarations,
  start({ instance, request, diagnostic }) {
    awake = new Awake(
      async (occurrenceId) =>
        (
          await request("host.configuration.read", {
            instanceId: instance.instanceId,
            occurrenceId,
          })
        ).configuration,
      start,
      diagnostic,
    );
  },
  async observe({ occurrenceId, event }) {
    await awake?.observe(occurrenceId, event);
  },
  stop: () => awake?.release(),
});
