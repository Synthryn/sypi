import { createStore } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { ADDRESS_VIEW } from "./model.ts";
import { AddressViewer, type Viewed } from "./view.tsx";

/**
 * Shows what an address names, read-only, in a sheet. The runtime reads it for the person with the
 * agent's own scoping and masks; this side never writes and never guesses a reason.
 */
export function addressesFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "addresses",
    install({ slots, actions, config }) {
      const viewed = createStore<Viewed | undefined>(undefined);
      let reading = 0;

      async function view(address: string) {
        const ui = config.get().addresses;
        const mine = (reading += 1);
        if (deps.control.readAddress === undefined) {
          viewed.set({ address, phase: "failed", text: "", reason: ui.unavailable });
          return { ok: false as const, reason: ui.unavailable };
        }
        viewed.set({ address, phase: "loading", text: "", reason: "" });
        const result = await deps.control.readAddress(address);
        if (mine !== reading || viewed.get() === undefined) return { ok: true as const };
        viewed.set(
          result.ok
            ? { address, phase: "done", text: result.text, reason: "" }
            : {
                address,
                phase: "failed",
                text: "",
                reason: fill(ui.notFound, { reason: result.reason }),
              },
        );
        return result.ok
          ? { ok: true as const }
          : { ok: false as const, reason: fill(ui.notFound, { reason: result.reason }) };
      }

      const registration = slots.register({
        slot: "palette",
        owner: "addresses",
        op: { kind: "add" },
        render: () => (
          <AddressViewer
            viewed={viewed}
            onClose={() => {
              reading += 1;
              viewed.set(undefined);
            }}
          />
        ),
      });
      const undo = actions.provide({
        id: ADDRESS_VIEW,
        title: "View address",
        palette: false,
        run: (argument) => view((argument ?? "").trim()),
      });
      return () => {
        undo();
        if (registration.ok) registration.registration.dispose();
        reading += 1;
        viewed.set(undefined);
      };
    },
  };
}
