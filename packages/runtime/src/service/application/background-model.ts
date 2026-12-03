import type { BackgroundModelPorts } from "../../plugins/background-model.ts";
import { askSide } from "../side-question.ts";
import { selectionFor } from "./provider-binding.ts";
import type { RuntimeContext } from "./context.ts";

const SYSTEM =
  "Answer briefly and directly. You have no tools and no access to any file or earlier message; use only the text you are given.";

/** Background calls for packages: a side request to a profile's role model, tool-less and unrecorded. */
export function backgroundModelPorts(ctx: RuntimeContext): BackgroundModelPorts {
  return {
    offline: () => ctx.offline,
    ask: async ({ profileId, role, text, maxOutputTokens, signal }) => {
      const admission = ctx.profileCatalog.admit("plugin-runtime", profileId);
      const selected =
        admission.status === "admitted"
          ? ctx.providerForRole(admission.snapshot.profile, role)
          : undefined;
      const peer = selectionFor(selected);
      if (!selected || !peer) return { status: "failed", reason: "no model is selected" };
      if (
        selected.kind === "xai-responses" ||
        selected.kind === "meta-responses" ||
        selected.kind === "azure-responses" ||
        peer.provider === "acp"
      )
        return { status: "failed", reason: "background calls are not available for this provider" };
      const { provider: family, selection, ...rest } = peer;
      const answer = await askSide({
        provider: family,
        selection,
        question: text,
        system: SYSTEM,
        outputTokens: maxOutputTokens,
        fetcher: selected.fetcher,
        signal,
        ...("maxOutputTokens" in rest ? { maxOutputTokens: rest.maxOutputTokens } : {}),
        ...(family === "chat-completions"
          ? { chat: rest as NonNullable<Parameters<typeof askSide>[0]["chat"]> }
          : {}),
      });
      return answer.status === "answered" ? { status: "answered", text: answer.text } : answer;
    },
  };
}
