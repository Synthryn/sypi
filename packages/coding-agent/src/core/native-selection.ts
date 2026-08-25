import type { NativeProbe, NativeProbeRunner, NativeSelection } from "./natives.ts";

interface NativeSelectionDependencies {
  readonly isRegistered: (id: string) => boolean;
  readonly probeNative: NativeProbeRunner;
  readonly degradationNotice: (probe: NativeProbe) => string | undefined;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Create the process-local settle-once cache for native fallback choices. */
export function createNativeSelector(dependencies: NativeSelectionDependencies): {
  selectNative: (id: string, runProbe?: NativeProbeRunner) => Promise<NativeSelection>;
  resetNativeSelections: () => void;
} {
  const selections = new Map<string, Promise<NativeSelection>>();

  const runSelection = (id: string, runProbe: NativeProbeRunner): Promise<NativeSelection> =>
    (async (): Promise<NativeSelection> => {
      let probe: NativeProbe;
      try {
        probe = await runProbe(id);
      } catch (error) {
        probe = { id, status: "failed", exercised: "the probe itself", detail: message(error) };
      }
      if (probe.status === "ok") return { probe, available: true };
      const notice = dependencies.degradationNotice(probe);
      return notice === undefined
        ? { probe, available: false }
        : { probe, available: false, notice };
    })();

  function selectNative(id: string, runProbe = dependencies.probeNative): Promise<NativeSelection> {
    if (!dependencies.isRegistered(id)) {
      throw new Error(`no native dependency is registered as '${id}'`);
    }
    if (runProbe !== dependencies.probeNative) return runSelection(id, runProbe);
    let selection = selections.get(id);
    if (selection === undefined) {
      selection = runSelection(id, dependencies.probeNative);
      selections.set(id, selection);
    }
    return selection;
  }

  function resetNativeSelections(): void {
    selections.clear();
  }

  return { selectNative, resetNativeSelections };
}
