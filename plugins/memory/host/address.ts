import { addressRequest, type AddressReply } from "sypi/sdk/addresses";
import { clipLine } from "sypi/sdk/host";
import type { Fits } from "./recall.ts";
import type { MemorySnapshot } from "./state-model.ts";

/** Most memories a bare `@memory` lists. */
const LIST_ROWS = 200;

/** `@memory` lists the profile's memories; `@memory/<id>` reads one with its source. */
export function memoryAddress(
  input: unknown,
  snapshot: MemorySnapshot,
  fits: Fits,
): Pick<AddressReply, "text"> {
  const { path } = addressRequest(input);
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
  // The reply must fit one host frame; JSON escaping can make text longer than it reads.
  while (text !== "" && !fits({ result: text })) text = text.slice(0, text.length >> 1);
  return { text };
}
