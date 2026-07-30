/**
 * sypi-diagnostics: anonymous error and command-count reporting, opt-in once.
 *
 * With no endpoint configured — which is every build until the ingest decision
 * lands — this registers nothing: no hooks, no command, no consent prompt, no
 * state file. That is the whole of the unconfigured path, and it is why the
 * unconfigured product behaves exactly as it did before this domain existed.
 *
 * Everything collected is built by `payload.ts` from an allowlist. Every hook
 * body runs inside `run`, so a fault in this domain is counted rather than
 * thrown into a turn.
 */
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme, VERSION } from "@synthryn/sypi-coding-agent";
import { mountBoard } from "../../core/tui/board.ts";
import {
  BOARD_LEGEND,
  BOARD_TITLE,
  buildDiagnosticsRows,
  createDiagnosticsBoard,
  type BoardView,
  type DiagnosticsBoardAction,
} from "./board.ts";
import { SessionCounts } from "./collect.ts";
import {
  ensureInstallId,
  readDiagnosticsState,
  resolveIngest,
  type Consent,
  type Ingest,
} from "./config.ts";
import { resolveConsent, setConsent } from "./consent.ts";
import { budgetOf, refill } from "./limiter.ts";
import {
  admitCommandName,
  admitProvider,
  admitStatus,
  admitToolName,
  buildPayload,
  commandFromInput,
  providerKey,
} from "./payload.ts";
import { platformFetcher, sendReport, type Fetcher, type SendOutcome } from "./sender.ts";

export interface DiagnosticsOptions {
  /** Transport seam; tests pass a fake so no suite can reach a network. */
  readonly fetcher?: Fetcher;
  /** Product wiring seam; production uses only the immutable built-in relay. */
  readonly ingest?: Ingest;
  readonly now?: () => number;
}

const HTTP_ERROR_FLOOR = 400;

function commandSourcePath(pi: ExtensionAPI, name: string): string | undefined {
  const found = pi.getCommands().find((command) => command.name === name);
  // The host may not populate origin metadata; an unknown origin is not admitted.
  const info: { path?: string } | undefined = found?.sourceInfo;
  return info?.path;
}

function toolSourcePath(pi: ExtensionAPI, name: string): string | undefined {
  const found = pi.getAllTools().find((tool) => tool.name === name);
  const info: { path?: string } | undefined = found?.sourceInfo;
  return info?.path;
}

/**
 * Provider ids the shipped model registry knows. Loaded rather than written
 * down because one built-in id collides with a name this project may not put
 * on a shipped surface; a failed load admits no provider at all.
 */
async function knownProviders(): Promise<ReadonlySet<string>> {
  try {
    const { getBuiltinProviders } = await import("@synthryn/sypi-ai/providers/all");
    return new Set<string>(getBuiltinProviders());
  } catch {
    return new Set<string>();
  }
}

/**
 * Register the domain. Returns whether it activated — `false` is the shipped
 * answer today and means nothing at all was registered.
 */
export function registerDiagnostics(pi: ExtensionAPI, options: DiagnosticsOptions = {}): boolean {
  const ingest = options.ingest ?? resolveIngest(readDiagnosticsState());
  if (ingest === undefined) return false;

  const now = options.now ?? ((): number => Date.now());
  const fetcher = options.fetcher ?? platformFetcher();
  const counts = new SessionCounts();
  let consent: Consent | undefined;
  let providers: ReadonlySet<string> = new Set<string>();

  const run = (code: string, body: () => void): void => {
    try {
      body();
    } catch (error) {
      if (consent === "granted") counts.error(error, code);
    }
  };

  const flush = async (): Promise<SendOutcome> => {
    if (consent !== "granted") return "no-consent";
    return sendReport(
      buildPayload(counts.drain(), {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        release: VERSION,
        installId: ensureInstallId(),
      }),
      { consent, ingest, now: now(), fetcher },
    );
  };

  /**
   * Crashes, observed without being caught. `uncaughtExceptionMonitor` is the
   * one process event that cannot alter what happens next: it runs before any
   * `uncaughtException` listener and before the runtime's default action, and
   * installing it suppresses neither. An unhandled rejection arrives here too,
   * because with no `unhandledRejection` listener anywhere the runtime raises
   * it as an uncaught exception. A crash still crashes.
   */
  const onUncaught = (error: unknown): void => {
    run("process.uncaught", () => {
      if (consent !== "granted") return;
      counts.error(error, "process.uncaught");
    });
  };
  process.on("uncaughtExceptionMonitor", onUncaught);

  pi.on("session_start", async (_event, ctx) => {
    counts.clear();
    try {
      providers = await knownProviders();
      consent = await resolveConsent(ctx, now());
    } catch {
      consent = undefined; // an unanswerable ask sends nothing and stays owed
    }
  });

  pi.on("input", (event) => {
    run("hook.input", () => {
      if (consent !== "granted") return;
      const name = commandFromInput(event.text);
      if (name === undefined) return;
      counts.command(admitCommandName(name, commandSourcePath(pi, name)));
    });
  });

  pi.on("tool_execution_end", (event) => {
    run("hook.tool", () => {
      if (consent !== "granted") return;
      const name = admitToolName(event.toolName, toolSourcePath(pi, event.toolName));
      counts.toolCall(name);
      if (event.isError) counts.toolError(name);
    });
  });

  pi.on("after_provider_response", (event, ctx) => {
    run("hook.provider", () => {
      if (consent !== "granted" || event.status < HTTP_ERROR_FLOOR) return;
      const status = admitStatus(event.status);
      if (status === undefined) return;
      counts.providerFailure(providerKey(admitProvider(ctx.model?.provider, providers), status));
    });
  });

  pi.on("agent_settled", () => {
    void flush();
  });

  pi.on("session_shutdown", () => {
    void flush();
    process.off("uncaughtExceptionMonitor", onUncaught);
  });

  const apply = (next: Consent, ctx: ExtensionContext): void => {
    setConsent(next, now());
    consent = next;
    if (next === "denied") counts.clear();
    ctx.ui.notify(
      next === "granted"
        ? "diagnostics on - errors and command counts only"
        : "diagnostics off - nothing is sent",
      "info",
    );
  };

  const view = (): BoardView => {
    const state = readDiagnosticsState();
    const at = now();
    const budget = refill(budgetOf(state, at), at);
    return {
      consent: state.consent,
      host: ingest.host,
      pending: counts.pending,
      tokens: budget.tokens,
      cooloffUntil: budget.cooloffUntil,
      now: at,
    };
  };

  pi.registerCommand("diagnostics", {
    description: "what this machine shares, and whether it shares anything",
    handler: async (args: string, ctx: ExtensionContext): Promise<void> => {
      const arg = args.trim().toLowerCase();
      if (arg === "on" || arg === "off") {
        apply(arg === "on" ? "granted" : "denied", ctx);
        return;
      }
      if (arg !== "") {
        ctx.ui.notify("diagnostics takes on, off, or nothing - opening the board", "warning");
      }
      for (;;) {
        const action = await mountBoard<DiagnosticsBoardAction | undefined>(
          ctx,
          (done) =>
            createDiagnosticsBoard(buildDiagnosticsRows(view()), getSelectListTheme(), done),
          { height: "centered", title: BOARD_TITLE, legend: (): string[] => [BOARD_LEGEND] },
        );
        if (action === undefined) return;
        apply(action.kind === "grant" ? "granted" : "denied", ctx);
      }
    },
  });

  return true;
}

export default function (pi: ExtensionAPI): void {
  registerDiagnostics(pi);
}
