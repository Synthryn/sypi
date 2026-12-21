import {
  ADDRESS_CONTRIBUTION_ID,
  ADDRESS_LIST_CONTRIBUTION_ID,
  ADDRESS_WRITE_CONTRIBUTION_ID,
  addressRequest,
  addressWriteRequest,
} from "@synthryn/sypi/sdk/addresses";
import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethod,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { listAddress, readAddress } from "./address.ts";
import { configuration, type Configuration } from "./config.ts";
import { openVaults, VaultError } from "./vault.ts";

export type Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** A refusal the model can read; the host runs it as a failed call that changed nothing. */
export class Refusal extends Error {}

export class VaultConsumer {
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async settings(occurrenceId: string, scope: PluginHostScope): Promise<Configuration> {
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    return configuration(captured.configuration);
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: unknown,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      tool !== ADDRESS_CONTRIBUTION_ID &&
      tool !== ADDRESS_LIST_CONTRIBUTION_ID &&
      tool !== ADDRESS_WRITE_CONTRIBUTION_ID
    )
      throw new Refusal("Unknown tool");
    const config = await this.settings(occurrenceId, scope);
    const opened = { ...openVaults(config), dailyFolder: config.dailyFolder };
    try {
      if (tool === ADDRESS_CONTRIBUTION_ID)
        return { text: readAddress(addressRequest(input), opened, this.now()) };
      if (tool === ADDRESS_LIST_CONTRIBUTION_ID) return listAddress(opened);
      const request = addressWriteRequest(input);
      const [name, ...rest] = request.path.split("/").filter((part) => part !== "");
      const vault = opened.vaults.find((v) => v.name === name);
      if (!vault) throw new VaultError(`No vault ${name ?? ""}; write @vault/<vault>/<note>.`);
      if (rest.length === 0) throw new VaultError("Name a note: @vault/<vault>/<note>.");
      return { text: vault.write(rest.join("/"), request.content) };
    } catch (error) {
      if (error instanceof VaultError) throw new Refusal(error.message);
      throw error;
    }
  }
}
