import { skillSettings, skillLayer, skillMutation, skillIds } from "./skills-wire.ts";
import { mcpRevision } from "./mcp-wire.ts";
import type { PeerContext } from "./peer-context.ts";
import type { RemoteProfilePeerWithTransfer } from "../remote-profile-peer.ts";

export function skillsMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  "getSkillSettings" | "setSkillSettings" | "clearSkillSettings"
> {
  const { call } = ctx;
  return {
    async getSkillSettings(profileId, projectIdentity) {
      return skillSettings(
        await call("client.skills.settings.get", { profileId }),
        profileId,
        projectIdentity,
      );
    },
    async setSkillSettings(scope, expectedRevision, patch) {
      if (!mcpRevision(expectedRevision) || (scope !== "global" && scope !== "project"))
        throw new Error("invalid Skill mutation request");
      const validated = skillLayer(patch);
      if (validated.selectedSkillIds === undefined && validated.enabled === undefined)
        throw new Error("empty Skill mutation request");
      return skillMutation(
        await call("client.skills.settings.set", { scope, expectedRevision, ...validated }),
        scope,
        expectedRevision,
      );
    },
    async clearSkillSettings(scope, expectedRevision, clear) {
      const selectedSkillIds: unknown = clear.selectedSkillIds;
      if (
        !mcpRevision(expectedRevision) ||
        (scope !== "global" && scope !== "project") ||
        Object.keys(clear).some((key) => key !== "selectedSkillIds" && key !== "enabledSkillIds") ||
        (selectedSkillIds !== undefined && selectedSkillIds !== true)
      )
        throw new Error("invalid Skill clear request");
      if (selectedSkillIds === undefined && clear.enabledSkillIds === undefined)
        throw new Error("empty Skill clear request");
      const validated = {
        ...(selectedSkillIds === true ? { selectedSkillIds: true } : {}),
        ...(clear.enabledSkillIds === undefined
          ? {}
          : { enabledSkillIds: skillIds(clear.enabledSkillIds) }),
      };
      return skillMutation(
        await call("client.skills.settings.clear", { scope, expectedRevision, ...validated }),
        scope,
        expectedRevision,
      );
    },
  };
}
