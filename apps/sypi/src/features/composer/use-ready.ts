import { createStore } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import type { ImageIntake } from "../images/intake.ts";

const NO_IMAGES: ImageIntake["drafts"] = createStore({});

/** Whether the composer holds something to send: text that is more than blanks, or an image, which goes alone too. */
export function useReady(
  draft: string,
  intake: ImageIntake | undefined,
  sessionId: string,
): boolean {
  const images = useStore(
    intake?.drafts ?? NO_IMAGES,
    (drafts) => (drafts[sessionId]?.length ?? 0) > 0,
  );
  return images || draft.trim() !== "";
}
