import type { ActionResult } from "../../actions/registry.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import { createStore } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import type { Feature } from "../feature.ts";
import { AddressSheetView, type AddressSheet } from "./view.tsx";

/** The declared action behind `/address` and the palette's "Open address". */
export const ADDRESS_OPEN = "address.open";

/** What `@kind/path` names, opened from the palette or `/address @agents/peers`; reading is the runtime's. */
export function addressesFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "addresses",
    install({ slots, actions, config }) {
      const sheet = createStore<AddressSheet | undefined>(undefined);
      let reading = 0;

      async function open(address: string): Promise<ActionResult> {
        const ui = config.get().addresses;
        const typed = address.trim();
        if (deps.control.readAddress === undefined) {
          sheet.set({ address: typed, phase: "failed", text: "", reason: ui.unavailable });
          return { ok: false, reason: ui.unavailable };
        }
        if (typed === "") {
          sheet.set({ address: "", phase: "editing", text: "", reason: "" });
          return { ok: true };
        }
        const mine = (reading += 1);
        sheet.set({ address: typed, phase: "loading", text: "", reason: "" });
        const result = await deps.control.readAddress(typed.startsWith("@") ? typed : `@${typed}`);
        if (mine !== reading || sheet.get() === undefined) return { ok: true };
        sheet.set(
          result.ok
            ? { address: typed, phase: "done", text: result.text, reason: "" }
            : { address: typed, phase: "failed", text: "", reason: result.reason },
        );
        return result.ok
          ? { ok: true }
          : { ok: false, reason: fill(ui.failed, { reason: result.reason }) };
      }

      const registration = slots.register({
        slot: "palette",
        owner: "addresses",
        op: { kind: "add" },
        render: () => (
          <AddressSheetView
            sheet={sheet}
            onType={(typed) => {
              const current = sheet.get();
              if (current !== undefined)
                sheet.set({ ...current, address: typed, phase: "editing" });
            }}
            onOpen={() => void open(sheet.get()?.address ?? "")}
            onClose={() => {
              reading += 1;
              sheet.set(undefined);
            }}
          />
        ),
      });
      const undo = actions.provide({
        id: ADDRESS_OPEN,
        title: "Open address",
        slash: ["address"],
        run: (argument) => open(argument ?? ""),
      });
      return () => {
        undo();
        if (registration.ok) registration.registration.dispose();
        reading += 1;
        sheet.set(undefined);
      };
    },
  };
}
