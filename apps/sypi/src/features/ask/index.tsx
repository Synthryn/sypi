import { createElement } from "react";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { createAsks } from "./model.ts";
import { AskDock } from "./view.tsx";

/**
 * The questions the model asks mid-run. Answering needs the runtime's control, which only `main`
 * has, so like approvals it is built per client and installed beside `FEATURES`.
 */
export function askFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "ask",
    install: ({ slots, actions, client, config }) => {
      const asks = createAsks({ client, config, control: deps.control });
      slots.declare("ask", () => createElement(AskDock, { client, asks, actions }));
      return () => asks.dispose();
    },
  };
}
