import { useEffect } from "react";
import { useGuard } from "../../ui/press-guard.ts";
import type { Approvals } from "./model.ts";

/** Lets `request` (a `requestKey`; "" for none) be allowed once its card has been on screen for the guard's time. */
export function Arm({
  approvals,
  request,
  millis,
}: {
  readonly approvals: Approvals;
  readonly request: string;
  readonly millis: number;
}): null {
  const ready = useGuard(millis);
  const { armed } = approvals;
  useEffect(() => {
    armed.current = ready ? request : "";
    // Without its card on screen (a setup flow over the window) nothing can be allowed.
    return () => void (armed.current = "");
  }, [armed, ready, request]);
  return null;
}
