/** @jsxImportSource @sytui/react */
import type { AppSource } from "sytui";
import { NativeSource, useSyncExternalStore } from "@sytui/react";
import type { ReactElement } from "react";

interface SwitchedUi {
  readonly source: AppSource<unknown>;
}

/** Shows onboarding while it is active, then the workspace. */
export function OnboardingSwitch({
  onboarding,
  workspace,
  viewport,
}: {
  onboarding: SwitchedUi & { isActive(): boolean };
  workspace: SwitchedUi;
  viewport: { columns: number; rows: number };
}): ReactElement {
  const active = useSyncExternalStore(
    (listener) => onboarding.source.subscribe(listener),
    () => onboarding.isActive(),
  );
  return (
    <NativeSource source={active ? onboarding.source : workspace.source} viewport={viewport} />
  );
}
