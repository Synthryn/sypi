import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import { fill } from "../../text/template.ts";

/** The line about private sessions that no run will erase any more; undefined when none is left. */
export async function leftPrivateNotice(
  control: Pick<RuntimeControl, "library">,
  { privacy, library }: Pick<SypiConfig, "privacy" | "library">,
): Promise<string | undefined> {
  if (privacy.leftOver === "") return undefined;
  // An older runtime cannot tell, and a launch must not fail over this.
  const count = await control.library?.leftPrivate?.().catch(() => 0);
  return count === undefined || count === 0
    ? undefined
    : fill(privacy.leftOver, { count, scope: library.keyScope });
}
