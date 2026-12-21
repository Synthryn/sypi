import type { RuntimeControl } from "../../runtime/control.ts";
import type { ResetsSource } from "../../runtime/resets.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import type { ModelsSource } from "../../runtime/models.ts";
import { createResets, type ResetAccount } from "./resets-model.ts";
import { createSavedRequests } from "./saved-model.ts";
import { SavedView } from "./saved-view.tsx";
import { createUsagePage, type UsageReadout, UsageView } from "./view.tsx";
import type { McpSource } from "../../runtime/mcp.ts";
import type { ToolCost } from "../../runtime/tools.ts";
import { tokensOfText } from "../context-viewer/model.ts";

async function readUsage({ usage }: RuntimeControl): Promise<UsageReadout> {
  if (usage === undefined) return { kind: "unsupported" };
  const totals = await usage();
  return totals === undefined ? { kind: "no-session" } : { kind: "measured", totals };
}

/** The tools the model is offered with their estimated cost: the runtime's, then connected MCP servers' by name. */
async function readTools(
  { toolPreview }: RuntimeControl,
  mcp: Pick<McpSource, "list"> | undefined,
): Promise<readonly ToolCost[]> {
  const [preview, listing] = await Promise.all([
    toolPreview?.().catch(() => undefined),
    mcp?.list().catch(() => undefined),
  ]);
  const mcpTools: ToolCost[] =
    listing?.ok !== true
      ? []
      : listing.servers
          .filter((server) => server.enabled && server.status === "connected")
          .flatMap((server) =>
            server.tools.map((tool) => ({
              name: `${server.name}: ${tool}`,
              source: "mcp" as const,
              basis: "name" as const,
              tokens: tokensOfText(tool),
            })),
          );
  return [...(preview?.status === "ready" ? preview.tools : []), ...mcpTools];
}

export const USAGE_OPEN = "usage.open";
export const RECEIPTS_OPEN = "usage.receipts.open";
export const RESET_SPEND = "usage.resetSpend";

/** The subscription accounts the runtime holds saved resets for. */
export async function subscriptionAccounts(
  models: Pick<ModelsSource, "providers"> | undefined,
): Promise<ResetAccount[]> {
  const listing = await models?.providers();
  if (listing === undefined) return [];
  if (!listing.ok) throw new Error(listing.reason);
  const seen = new Set<string>();
  return listing.providers.flatMap((entry) =>
    entry.accounts
      .filter((a) => a.billing === "subscription" && !seen.has(a.credentialId))
      .map((a) => {
        seen.add(a.credentialId);
        return { accountId: a.credentialId, label: `${entry.id} ${a.accountId}` };
      }),
  );
}

/**
 * `/usage`: a full-screen view of the session's tokens and cost and of the context window, each
 * number tagged by how the runtime knows it. Built per client: it reads the runtime control.
 */
export function usageFeature(deps: {
  readonly control: RuntimeControl;
  /** Clock for the age of an allowance observation. */
  readonly now?: () => number;
  /** Lists the signed-in accounts saved resets are read for. */
  readonly models?: Pick<ModelsSource, "providers">;
  /** The MCP servers of the active profile, whose connected tools are listed by name. */
  readonly mcp?: () => Pick<McpSource, "list"> | undefined;
  readonly resets?: () => ResetsSource | undefined;
}): Feature {
  return {
    id: "usage",
    install({ slots, actions, client, config }) {
      const now = deps.now ?? Date.now;
      const saved = createSavedRequests({
        control: () => deps.control.savedRequests,
        client,
        config,
      });
      const unbindSaved = bindPage(
        slots,
        "usage.receipts",
        saved.state,
        () => <SavedView page={saved} now={now} />,
        () => saved.state.set((s) => ({ ...s, open: false })),
      );
      const undoSaved = actions.provide({
        id: RECEIPTS_OPEN,
        title: "Saved requests and receipts",
        slash: ["receipts"],
        run() {
          saved.open();
        },
      });
      const resets = createResets({
        source: () => deps.resets?.(),
        accounts: () => subscriptionAccounts(deps.models),
        config: () => config.get().savedResets,
      });
      const page = createUsagePage();
      const unbind = bindPage(
        slots,
        "usage",
        page,
        () => <UsageView page={page} resets={resets} />,
        () => page.set((s) => ({ ...s, open: false })),
      );
      const undo = actions.provide({
        id: USAGE_OPEN,
        title: "Usage and context",
        slash: ["usage"],
        async run(argument) {
          const { control } = deps;
          page.set({ open: true, load: { kind: "loading" } });
          const reading = argument?.trim() === "reset" ? resets.startPick() : resets.load();
          try {
            const [totals, readback, tools] = await Promise.all([
              readUsage(control),
              control.context?.(),
              readTools(control, deps.mcp?.()),
            ]);
            page.set((s) => ({
              ...s,
              load: {
                kind: "loaded",
                usage: totals,
                context: readback,
                tools,
              },
            }));
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            page.set((s) => ({ ...s, load: { kind: "failed", reason } }));
          }
          await reading;
        },
      });
      const undoSpend = actions.provide({
        id: RESET_SPEND,
        title: "Spend a saved rate-limit reset",
        async run() {
          await actions.run(USAGE_OPEN, "reset");
        },
      });
      return () => {
        undoSpend();
        undo();
        unbind();
        undoSaved();
        unbindSaved();
        saved.dispose();
      };
    },
  };
}
