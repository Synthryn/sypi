import type { ReactElement } from "react";
import { Slot, useHasSlots } from "../slots/slot.tsx";

/**
 * The approval that waits while a sheet is open, at the foot of the window and inside the modal of
 * the sheet on `top`: one modal and one scrim, so both take clicks and Escape closes the sheet.
 */
export function SheetCard({ top }: { readonly top: boolean }): ReactElement | null {
  const drawn = useHasSlots();
  return top && drawn ? <Slot id="approval.sheet" /> : null;
}
