import type { Configuration } from "./config.ts";
import { PadError } from "./host.ts";
import { appended, type Pad, type Store } from "./store.ts";

export type Mode = "append" | "replace";

/** Writes to a pad, creating it when it is new; the person's and the model's writes both come here. */
export function writePad(
  store: Store,
  config: Configuration,
  name: string,
  text: string,
  mode: Mode,
): { name: string; bytes: number; summary: string } {
  const old = store.find(name);
  const target = old?.name ?? name.trim();
  const next = mode === "append" ? appended(old?.text ?? "", text) : text;
  store.save(target, next, config);
  const verb = old === undefined ? "Created" : mode === "append" ? "Added to" : "Replaced";
  return { name: target, bytes: Buffer.byteLength(next), summary: `${verb} “${target}”.` };
}

/** Where "Add to pad" puts text: the pinned pad, or the capture pad. */
export const captureTarget = (store: Store, config: Configuration) =>
  (config.captureToPinned ? store.pinned()?.name : undefined) ?? config.capturePad;

/** Adds handed-over text (a selection, a message, a code block) to its pad. */
export function capture(store: Store, config: Configuration, given: string) {
  const said = given.trim();
  if (said === "") throw new PadError("Nothing was handed over to add.");
  return writePad(
    store,
    config,
    captureTarget(store, config),
    config.captureTemplate.replaceAll("{text}", () => said),
    "append",
  );
}

/** The pad a person means: its exact name, or the one name that starts with or contains what they typed. */
export function resolve(pads: readonly Pad[], word: string): Pad | undefined {
  const wanted = word.trim().toLowerCase();
  const exact = pads.find((pad) => pad.name.toLowerCase() === wanted);
  if (exact || wanted === "") return exact;
  const near = pads.filter((pad) => pad.name.toLowerCase().includes(wanted));
  return near.length === 1 ? near[0] : undefined;
}
