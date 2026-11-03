/** @jsxImportSource @sytui/react */
import { useSyncExternalStore } from "@sytui/react";
import type { ComponentType, ReactElement } from "react";
import { EmbeddedSource, type EmbeddableSource } from "../presentation/react-bridge.tsx";

interface SwitchedUi {
  readonly source: EmbeddableSource;
}

/** Shows onboarding while it is active, then the workspace. */
export function OnboardingSwitch({
  onboarding,
  workspace,
  viewport,
}: {
  onboarding: SwitchedUi & { isActive(): boolean };
  workspace: { readonly Frame: ComponentType<{ viewport: { columns: number; rows: number } }> };
  viewport: { columns: number; rows: number };
}): ReactElement {
  const active = useSyncExternalStore(
    (listener) => onboarding.source.subscribe(listener),
    () => onboarding.isActive(),
  );
  return active ? (
    <EmbeddedSource source={onboarding.source} viewport={viewport} />
  ) : (
    <workspace.Frame viewport={viewport} />
  );
}
