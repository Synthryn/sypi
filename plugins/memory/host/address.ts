import { addressRequest, pageAddressText, type AddressReply } from "@synthryn/sypi/sdk/addresses";
import { clipLine } from "@synthryn/sypi/sdk/host";
import type { MemorySnapshot } from "./state-model.ts";

/** Most memories a bare `@memory` lists. */
const LIST_ROWS = 200;

/** `@memory` lists the profile's memories; `@memory/<id>` reads one with its source; both page with `?offset=`. */
export function memoryAddress(
  input: unknown,
  snapshot: MemorySnapshot,
): Pick<AddressReply, "text"> {
  const { path, query } = addressRequest(input);
  const id = path.replace(/^\/+|\/+$/gu, "");
  let text: string;
  if (id === "") {
    const shown = snapshot.records.slice(0, LIST_ROWS);
    text = [
      `${snapshot.records.length} memories${shown.length < snapshot.records.length ? `, first ${shown.length}` : ""}`,
      ...shown.map((record) => `${record.id}: ${clipLine(record.text, 120)}`),
    ].join("\n");
  } else {
    const record = snapshot.records.find((entry) => entry.id === id);
    if (!record) throw new Error(`No memory ${clipLine(id, 80)}`);
    text = `${record.id}\nSource: ${record.source.label}\n\n${record.text}`;
  }
  return { text: pageAddressText(text, query) };
}
