import { definePlugin } from "@synthryn/sypi/sdk/host";
import { declarations, LIST, RUN } from "./declarations.ts";
import { Host } from "./host.ts";
import { listTools, runCustom, type Locations } from "./run.ts";

let where: Locations;

definePlugin({
  name: "custom-tools",
  declarations,
  start() {
    // The plugin's own directory is its cwd; the workspace root is what the host names here.
    const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];
    if (!workspace) throw new Error("Missing plugin workspace location");
    where = { workspace, home: process.env["SYPI_PLUGIN_HOME"] ?? "" };
  },
  async invoke({ instance, request, occurrenceId, handlerId, input, signal }) {
    const host = new Host(instance, request);
    const settings = await host.configuration(occurrenceId);
    const on = !(
      typeof settings === "object" &&
      settings !== null &&
      Reflect.get(settings, "enabled") === false
    );
    if (handlerId === LIST) return listTools(where, on);
    if (handlerId !== RUN) throw new Error("Unknown handler");
    return runCustom(where, on, input, (name, json) =>
      host.nested(occurrenceId, name, json, signal),
    );
  },
});
