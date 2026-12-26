import { useEffect, useState } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import { loadCandidates } from "./load.ts";
import type { Candidate, ProviderKind, Trigger } from "./providers.ts";
import type { ComposerSources } from "./sources.ts";

/** The file, skill, reference or argument rows for `trigger`, loaded asynchronously; typing on cancels the load in flight. */
export function useRemoteCandidates(
  trigger: Trigger | undefined,
  view: {
    readonly workspace: string;
    readonly config: SypiConfig["composer"];
    readonly sources: ComposerSources;
    readonly sessionId: string;
  },
): { kind: ProviderKind; items: Candidate[]; cut?: boolean } | undefined {
  const { workspace, config, sources, sessionId } = view;
  const [remote, setRemote] = useState<
    { kind: ProviderKind; items: Candidate[]; cut?: boolean } | undefined
  >(undefined);
  // The first `@` must not wait for a walk of the workspace: list it once the composer is idle.
  const { fileEnabled } = config;
  useEffect(() => {
    if (!fileEnabled) return;
    const abort = new AbortController();
    const idle = setTimeout(() => void sources.paths(workspace, abort.signal).catch(() => {}), 250);
    return () => {
      clearTimeout(idle);
      abort.abort();
    };
  }, [fileEnabled, sources, workspace]);
  const kind = trigger?.kind;
  const query = trigger?.query;
  const argument = trigger?.argument;
  useEffect(() => {
    if (kind === undefined || kind === "slash") {
      setRemote(undefined);
      return;
    }
    const abort = new AbortController();
    const typed = query ?? "";
    const load = async (): Promise<void> => {
      let items: Candidate[] = [];
      try {
        items = await loadCandidates({
          kind,
          typed,
          argument,
          workspace,
          config,
          sources,
          sessionId,
          abort,
        });
      } catch {
        // A failed or cancelled listing shows no rows; a cancelled one is also dropped below.
      }
      if (!abort.signal.aborted)
        setRemote({ kind, items, cut: kind === "file" && sources.cut?.(workspace) === true });
    };
    void load();
    return () => abort.abort();
  }, [kind, query, argument, workspace, config, sources, sessionId]);
  return remote;
}
