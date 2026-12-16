import type { LibraryConfig } from "../../config/domains/library.ts";
import type { LibraryControl, LibrarySession } from "../../runtime/control.ts";
import { fill } from "../../text/template.ts";
import type { LibraryState } from "./types.ts";

/**
 * What stops a session from opening: its profile is gone, or it belongs to another profile and
 * the switch is not yet confirmed. Undefined when it may open.
 */
export function holdOpen(
  session: LibrarySession,
  confirming: string | undefined,
  deps: {
    readonly config: () => LibraryConfig;
    readonly control: () => LibraryControl | undefined;
  },
): Partial<LibraryState> | undefined {
  const config = deps.config();
  const ownProfile = deps.control()?.profileId?.();
  const title = { title: session.title ?? config.untitled };
  if (session.profileDeleted) return { notice: fill(config.profileGone, title) };
  if (
    session.profileId !== null &&
    ownProfile !== undefined &&
    session.profileId !== ownProfile &&
    confirming !== session.id
  ) {
    return { confirming: session.id, notice: fill(config.switchConfirm, title) };
  }
  return undefined;
}
