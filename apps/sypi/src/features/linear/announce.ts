import { createStore } from "../../state/create-store.ts";

/** A line another surface has for linear mode's narration, until it is said. */
export const announced = createStore<{ readonly text: string } | undefined>(undefined);

export const announce = (text: string): void => announced.set({ text });
