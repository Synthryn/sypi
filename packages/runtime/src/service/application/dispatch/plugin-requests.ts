import {
  NETWORK_SECRET_SCHEMES,
  type NetworkSecretScheme,
} from "../../../plugins/backends/network-secrets.ts";
import {
  PLUGIN_SECRET_NAME,
  PLUGIN_SECRET_VALUE,
} from "../../../plugins/backends/plugin-secrets.ts";
import type { PrivateNetworkDestinations } from "../../../plugins/backends/destinations.ts";
import { parsePublicRequest } from "../../../../../protocol/src/public-session-contract.ts";
import { PluginApprovalRestorationError } from "../../plugin-management.ts";
import {
  objectParams,
  rpcError,
  response,
  isRecord,
  identifier,
  objectParamsWithOptional,
} from "../rpc-frames.ts";
import { sameHistoryIdentity } from "../session-state.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

/** Plugin changes a person makes; each takes the activation a background host refresh may hold. */
const WAITS_FOR_SESSION_HOSTS = new Set([
  "client.plugins.review",
  "client.plugins.restart",
  "client.plugins.enabled.set",
  "client.plugins.remove",
]);

export async function handlePluginRequest(
  ctx: RuntimeContext,
  rpcRequest: DispatchRequest,
): Promise<DispatchResult> {
  const { call, connectionId, frame } = rpcRequest;
  const window = ctx.windowOf(connectionId);
  const current = window.session;
  const folderIdentity = (window.workspace ?? ctx.launchWorkspace).identity;
  const installedForProfile = () => ctx.installedForProfile(current.profile.id, folderIdentity);
  const {
    networkDestinations,
    networkSecrets,
    managedPlugins,
    pluginSecrets,
    options,
    setProfilePackage,
    persistedProfileChanged,
    savedNoticeChannels,
  } = ctx;
  // A session switch refreshes plugin hosts in the background; a person's plugin change waits it
  // out, as it already waits out a crash recovery, instead of being refused as busy.
  if (WAITS_FOR_SESSION_HOSTS.has(call.method)) await ctx.settleSessionHosts();
  switch (call.method) {
    case "client.network.destinations.list": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      return response(call, { destinations: networkDestinations.listFromUser() });
    }
    case "client.network.destinations.set": {
      const params = objectParams(call.params, ["destination"]);
      if (!params || !isRecord(params["destination"]))
        return rpcError(call, -32602, "invalid destination");
      try {
        networkDestinations.setFromUser(
          params["destination"] as unknown as Parameters<
            PrivateNetworkDestinations["setFromUser"]
          >[0],
        );
        return response(call, { destinations: networkDestinations.listFromUser() });
      } catch {
        return rpcError(call, -32602, "invalid destination");
      }
    }
    case "client.network.credential.set":
    case "client.network.credential.status":
    case "client.network.credential.clear": {
      const set = call.method === "client.network.credential.set";
      const params = objectParams(
        call.params,
        set ? ["reference", "value", "scheme"] : ["reference"],
      );
      if (
        !params ||
        !identifier(params["reference"]) ||
        (set &&
          (typeof params["value"] !== "string" ||
            !/^[\x21-\x7e]{1,8192}$/u.test(params["value"]) ||
            !(NETWORK_SECRET_SCHEMES as readonly unknown[]).includes(params["scheme"]) ||
            (params["scheme"] === "basic" && !/^[^:]+:./u.test(params["value"]))))
      )
        return rpcError(call, -32602, "invalid network credential");
      if (set)
        networkSecrets.set(
          params["reference"],
          params["value"] as string,
          params["scheme"] as NetworkSecretScheme,
        );
      else if (call.method === "client.network.credential.clear")
        networkSecrets.clear(params["reference"]);
      return response(call, { stored: networkSecrets.has(params["reference"]) });
    }
    case "client.plugin.secret.set":
    case "client.plugin.secret.status":
    case "client.plugin.secret.clear": {
      const set = call.method === "client.plugin.secret.set";
      const params = objectParams(
        call.params,
        set
          ? ["origin", "packageId", "secretId", "name", "value"]
          : ["origin", "packageId", "secretId", "name"],
      );
      const setting =
        params && identifier(params["origin"]) && identifier(params["packageId"])
          ? managedPlugins?.declaredSecret(
              params["origin"],
              params["packageId"],
              String(params["secretId"]),
            )
          : undefined;
      if (
        !params ||
        !setting ||
        typeof params["name"] !== "string" ||
        !PLUGIN_SECRET_NAME.test(params["name"]) ||
        (!setting.keyed && params["name"] !== "") ||
        (set && (typeof params["value"] !== "string" || !PLUGIN_SECRET_VALUE.test(params["value"])))
      )
        return rpcError(call, -32602, "invalid plugin secret");
      const key = {
        origin: params["origin"] as string,
        packageId: params["packageId"] as string,
        secretId: setting.id,
        name: params["name"],
      };
      if (set) pluginSecrets.set(key, params["value"] as string);
      else if (call.method === "client.plugin.secret.clear") pluginSecrets.clear(key);
      // The values are never read back: only which names have one.
      return response(call, {
        names: pluginSecrets.names(key.origin, key.packageId, key.secretId),
      });
    }
    case "client.network.destinations.remove": {
      const params = objectParams(call.params, ["id"]);
      if (!params || !identifier(params["id"]))
        return rpcError(call, -32602, "invalid destination");
      networkDestinations.removeFromUser(params["id"]);
      return response(call, { destinations: networkDestinations.listFromUser() });
    }
    case "client.plugins.list": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      return response(call, installedForProfile());
    }
    case "client.plugins.permission": {
      const params = objectParams(call.params, ["origin", "packageId", "choice"]);
      if (
        !params ||
        !identifier(params["origin"]) ||
        !identifier(params["packageId"]) ||
        (params["choice"] !== "allow" && params["choice"] !== "deny")
      )
        return rpcError(call, -32602, "invalid plugin permission answer");
      if (!managedPlugins) return rpcError(call, -32601, "plugin activation unavailable");
      // The answer holds for every folder, as from the prompt.
      const answered = await managedPlugins.answerFolderPermission(
        params["origin"],
        params["packageId"],
        folderIdentity,
        current.profile.id,
        params["choice"],
      );
      if (!answered) return rpcError(call, -32010, "nothing-to-answer");
      return response(call, installedForProfile());
    }
    case "client.plugins.resources": {
      if (!objectParams(call.params, [])) return rpcError(call, -32602, "invalid parameters");
      return response(call, { packages: (await managedPlugins?.resources()) ?? [] });
    }
    case "client.plugins.update.settle": {
      const params = objectParams(call.params, ["origin", "packageId", "mode"]);
      if (
        !params ||
        !identifier(params["origin"]) ||
        !identifier(params["packageId"]) ||
        (params["mode"] !== "drain" && params["mode"] !== "cancel")
      )
        return rpcError(call, -32602, "invalid plugin update mode");
      if (!options.pluginManagement) return rpcError(call, -32601, "plugin update unavailable");
      await options.pluginManagement.settleUpdate(
        params["origin"],
        params["packageId"],
        params["mode"],
        connectionId,
        current.profile.id,
      );
      return response(call, installedForProfile());
    }
    case "client.plugins.review": {
      const params = objectParams(call.params, ["artifactPath", "sha256"]);
      if (
        !params ||
        typeof params["artifactPath"] !== "string" ||
        typeof params["sha256"] !== "string"
      )
        return rpcError(call, -32602, "local artifact and digest required");
      if (!options.pluginManagement) return rpcError(call, -32601, "plugin activation unavailable");
      try {
        return response(
          call,
          await options.pluginManagement.review(
            connectionId,
            params["artifactPath"],
            params["sha256"],
            current.profile.id,
          ),
        );
      } catch (error) {
        // The review's own refusals (a bad manifest, a digest mismatch) are what the person must see to fix the archive; a system error (it has a code) stays generic.
        if (error instanceof Error && !("code" in error))
          return rpcError(call, -32010, `review refused: ${error.message}`);
        throw error;
      }
    }
    case "client.plugins.approve": {
      const params = objectParamsWithOptional(call.params, ["reviewId"], ["enable"]);
      if (
        !params ||
        !identifier(params["reviewId"]) ||
        (params["enable"] !== undefined && typeof params["enable"] !== "boolean")
      )
        return rpcError(call, -32602, "review required");
      if (!options.pluginManagement) return rpcError(call, -32601, "plugin activation unavailable");
      try {
        await options.pluginManagement.approve(
          connectionId,
          params["reviewId"],
          current.profile.id,
          { enable: params["enable"] !== false },
        );
      } catch (error) {
        if (error instanceof PluginApprovalRestorationError)
          return rpcError(call, -32006, error.message);
        throw error;
      }
      ctx.portable?.changed();
      return response(call, installedForProfile());
    }
    case "client.plugins.restart": {
      const params = objectParams(call.params, ["origin", "packageId"]);
      if (!params || !identifier(params["origin"]) || !identifier(params["packageId"]))
        return rpcError(call, -32602, "invalid plugin restart");
      if (!options.pluginManagement || !managedPlugins)
        return rpcError(call, -32601, "plugin activation unavailable");
      if (
        !options.pluginManagement
          .list()
          .packages.some(
            ({ binding }) =>
              binding.manifest.identity.origin === params["origin"] &&
              binding.manifest.identity.id === params["packageId"],
          )
      )
        return rpcError(call, -32602, "package not installed");
      await managedPlugins.restart(params["origin"], params["packageId"]);
      ctx.portable?.changed();
      return response(call, installedForProfile());
    }
    case "client.plugins.enabled.set": {
      const params = objectParams(call.params, ["origin", "packageId", "scope", "enabled"]);
      if (
        !params ||
        !identifier(params["origin"]) ||
        !identifier(params["packageId"]) ||
        (params["scope"] !== "profile" &&
          params["scope"] !== "global" &&
          params["scope"] !== "project") ||
        (params["enabled"] !== null && typeof params["enabled"] !== "boolean")
      )
        return rpcError(call, -32602, "invalid plugin enablement");
      if (!options.pluginManagement) return rpcError(call, -32601, "plugin activation unavailable");
      const profileId = current.profile.id;
      if (params["scope"] === "profile") {
        if (
          !options.pluginManagement
            .list()
            .packages.some(
              ({ binding }) =>
                binding.manifest.identity.origin === params["origin"] &&
                binding.manifest.identity.id === params["packageId"],
            )
        )
          return rpcError(call, -32602, "package not installed");
        setProfilePackage(profileId, params["origin"], params["packageId"], params["enabled"]);
        await persistedProfileChanged();
        ctx.portable?.changed();
        return response(call, installedForProfile());
      }
      await options.pluginManagement.setEnabled(
        params["origin"],
        params["packageId"],
        params["scope"],
        params["enabled"],
      );
      if (params["enabled"] === true) {
        setProfilePackage(profileId, params["origin"], params["packageId"], true);
        await persistedProfileChanged();
      }
      ctx.portable?.changed();
      return response(call, installedForProfile());
    }
    case "client.plugins.remove": {
      const params = objectParamsWithOptional(
        call.params,
        ["origin", "packageId", "mode"],
        ["uninstall", "purge"],
      );
      if (
        !params ||
        !identifier(params["origin"]) ||
        !identifier(params["packageId"]) ||
        (params["mode"] !== "drain" && params["mode"] !== "cancel") ||
        (params["uninstall"] !== undefined && typeof params["uninstall"] !== "boolean") ||
        (params["purge"] !== undefined && typeof params["purge"] !== "boolean") ||
        (params["purge"] === true && params["uninstall"] === false)
      )
        return rpcError(call, -32602, "invalid plugin removal");
      if (!options.pluginManagement) return rpcError(call, -32601, "plugin removal unavailable");
      const result = await options.pluginManagement.remove(
        params["origin"],
        params["packageId"],
        params["mode"],
        params["uninstall"] !== false,
        params["purge"] === true,
      );
      ctx.portable?.changed();
      return response(call, result);
    }
    case "client.session.unsubscribe": {
      const params = objectParams(call.params, ["subscriptionId"]);
      if (!params || !identifier(params["subscriptionId"]))
        return rpcError(call, -32602, "invalid subscription");
      return response(
        call,
        ctx.portable?.unsubscribeConnection(connectionId, params["subscriptionId"]) ?? {
          status: "already-unsubscribed",
        },
      );
    }
    case "client.contributions.snapshot":
    case "client.session.subscribe":
    case "client.view.action": {
      const route = options.pluginRoute;
      if (!route?.contributions || !ctx.portable)
        return rpcError(call, -32601, "contributions unavailable");
      const request = parsePublicRequest(frame, undefined, {
        protocol: { major: 1, minor: 1 },
        features: ["plugin.contributions.v1"],
        contributionMode: route.contributions.mode,
      });
      if (
        request.method !== "client.contributions.snapshot" &&
        request.method !== "client.session.subscribe" &&
        request.method !== "client.view.action"
      )
        return rpcError(call, -32602, "invalid portable request");
      const attachmentId = request.params.attachmentId;
      if (!route.authenticateAttachment(connectionId, attachmentId, current.identity))
        return rpcError(call, -32001, "attachment is not authorized");
      ctx.portable.attach(
        connectionId,
        attachmentId,
        current.identity,
        current.profile.id,
        (outgoing) => savedNoticeChannels.get(connectionId)?.(outgoing) ?? false,
      );
      if (request.method === "client.contributions.snapshot")
        return response(
          call,
          ctx.portable.snapshot(
            connectionId,
            attachmentId,
            request.params.richKinds,
            request.params.page,
          ),
        );
      if (request.method === "client.session.subscribe") {
        if (!sameHistoryIdentity(current.identity, request.params.identity))
          return rpcError(call, -32001, "session changed");
        return response(call, ctx.portable.subscribe(connectionId, attachmentId));
      }
      return response(call, await ctx.portable.action(connectionId, request.params));
    }
    default:
      return UNHANDLED;
  }
}
