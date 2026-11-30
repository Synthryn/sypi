import type { ActionResult } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { SubagentSource } from "../../runtime/subagents.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { createFeeds, followCommand } from "./feeds.ts";
import { createMux, type Mux } from "./service.ts";

type Viewer = "jobs" | "agents";

export interface Native {
  /**
   * Shows `id`'s live output in a pane of the multiplexer when the `viewer` setting routes there,
   * else (or when auto cannot) runs `fallback`, the built-in viewer.
   */
  open(
    viewer: Viewer,
    id: string,
    title: string,
    fallback: () => ActionResult,
  ): ActionResult | Promise<ActionResult>;
  dispose(): void;
}

export function createNative(deps: {
  readonly config: Store<SypiConfig>;
  readonly cwd: () => string;
  readonly client?: ClientStore;
  readonly control?: RuntimeControl;
  readonly source?: SubagentSource;
  readonly mux?: Mux;
}): Native {
  const mux = deps.mux ?? createMux({ config: deps.config });
  const feeds = createFeeds({ client: deps.client, control: deps.control, source: deps.source });
  return {
    open(viewer, id, title, fallback) {
      const mode = deps.config.get().environment.multiplexers[viewer];
      const route = mux.route(mode);
      if (route.kind === "embedded") return fallback();
      if (route.kind === "refused") return { ok: false, reason: route.reason };
      const file = viewer === "jobs" ? feeds.job(id) : feeds.agent(id);
      const unsupported = "the runtime does not offer this output to a pane";
      const failed = (reason: string): ActionResult | Promise<ActionResult> =>
        mode === "on" ? { ok: false, reason } : fallback();
      if (file === undefined) return failed(unsupported);
      return mux.open({ title, cwd: deps.cwd(), ...followCommand(file) }).then(
        (): ActionResult => ({ ok: true }),
        (error: unknown) => failed(error instanceof Error ? error.message : String(error)),
      );
    },
    dispose: () => feeds.dispose(),
  };
}
