import type { SubagentView } from "../../runtime/subagents.ts";
import { createStore } from "../../state/create-store.ts";

/** The session's child agents as the transcript's task cards read them; kept by the feature while it is installed. */
export const liveAgents = createStore<readonly SubagentView[]>([]);

/** The children each running batch card started, by tool call ID, so the card keeps its rows once it settles. */
export const batches = new Map<string, readonly string[]>();
