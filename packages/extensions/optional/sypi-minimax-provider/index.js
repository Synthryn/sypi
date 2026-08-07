export const MINIMAX_PROVIDER = "minimax";

function usage(ctx) {
  ctx.ui.notify("provider:minimax use /minimax [status|login|logout]", "info");
}

export function formatStatus(status) {
  if (!status.configured) return "provider:minimax not configured";
  return `provider:minimax configured${status.method === undefined ? "" : ` with ${status.method}`}`;
}

export function registerMinimaxProvider(api) {
  api.registerCommand("minimax", {
    description: "Manage optional MiniMax provider authentication: /minimax [status|login|logout]",
    handler: async (args, ctx) => {
      const operation = args.trim().toLowerCase();
      if (operation === "") return usage(ctx);
      if (operation === "status") {
        const result = await ctx.providerAuth({ op: "status", provider: MINIMAX_PROVIDER });
        if (result.op === "status") ctx.ui.notify(formatStatus(result.status), "info");
        return;
      }
      if (operation === "login") {
        const result = await ctx.providerAuth({ op: "authenticate", provider: MINIMAX_PROVIDER });
        if (result.op === "authenticate") ctx.ui.notify(formatStatus(result.status), "info");
        return;
      }
      if (operation === "logout") {
        const result = await ctx.providerAuth({ op: "remove", provider: MINIMAX_PROVIDER });
        if (result.op === "remove") ctx.ui.notify("provider:minimax removed", "info");
        return;
      }
      usage(ctx);
    },
  });
}

export default function minimaxProvider(api) {
  registerMinimaxProvider(api);
}
