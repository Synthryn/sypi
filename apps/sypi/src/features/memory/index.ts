import { createElement } from "react";
import type { MemorySource } from "../../runtime/memory.ts";
import type { Feature } from "../feature.ts";
import { createMemory } from "./model.ts";
import { MemorySheet } from "./view.tsx";

export const MEMORY_OPEN = "memory.open";

/**
 * The Memory sheet behind `memory.open` (palette entry and `/memory`): what the agent
 * remembers, searchable, with where and when each was learned, and edit and forget. Built per
 * client because the memory comes from the runtime attachment.
 */
export function memoryFeature(deps: { readonly source: MemorySource }): Feature {
  return {
    id: "memory",
    install({ slots, actions, config }) {
      const memory = createMemory(deps.source, () => config.get().memory);
      const sheet = slots.register({
        slot: "palette",
        owner: "memory",
        op: { kind: "add" },
        render: () => createElement(MemorySheet, { memory }),
      });
      const undo = actions.provide({
        id: MEMORY_OPEN,
        title: "Memory",
        slash: ["memory"],
        run: () => memory.open(),
      });
      return () => {
        undo();
        memory.close();
        if (sheet.ok) sheet.registration.dispose();
      };
    },
  };
}
