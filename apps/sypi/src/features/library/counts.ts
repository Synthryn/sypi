import { useEffect, useState } from "react";
import type { RecordedControl } from "../../runtime/control.ts";
import type { Library } from "./types.ts";

/** A row reads at most this many messages to count them; a longer session shows the cap. */
const CAP = 999;

/** How many messages a stored session holds; `undefined` when the runtime cannot read them. */
export async function countMessages(
  recorded: RecordedControl | undefined,
  id: string,
): Promise<number | undefined> {
  if (recorded === undefined) return undefined;
  return (await recorded.recent(id, CAP).catch(() => undefined))?.length;
}

/** A row's message count: what the client already holds when it has the session, else read once the row shows. */
export function useMessageCount(
  library: Library,
  id: string,
  loaded: number | undefined,
): number | undefined {
  const [read, setRead] = useState<number>();
  useEffect(() => {
    if (loaded !== undefined) return;
    let live = true;
    void library.count(id).then((count) => live && setRead(count));
    return () => {
      live = false;
    };
  }, [library, id, loaded]);
  return loaded ?? read;
}
