import { Type } from "typebox";

export const PROFILE_TOOLS_FIELD = Type.Optional(
  Type.Array(Type.String({ minLength: 1 }), {
    description: "tool names active for this profile; absent uses the session default tool set",
  }),
);

export const PROFILE_SUBAGENT_TOOLS_FIELD = Type.Optional(
  Type.Array(Type.String({ minLength: 1 }), {
    description: "maximum child tools; absent uses role tools under the agent ceiling",
  }),
);
