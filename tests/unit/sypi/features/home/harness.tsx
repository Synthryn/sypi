import type {
  RuntimeControl,
  LibrarySession,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { mountFeature } from "../testing.tsx";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import type { LedgerStorage } from "../../../../../apps/sypi/src/features/ledger/book.ts";
import { homeFeature } from "../../../../../apps/sypi/src/features/home/index.tsx";
import type { WorkspaceInfo } from "../../../../../apps/sypi/src/features/home/workspace.ts";

export const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);

export const session = (id: string, title: string | null, extra: Partial<LibrarySession> = {}) => ({
  id,
  title,
  pinned: false,
  archived: false,
  profileId: "p1",
  sequence: id.replace(/\D/gu, "") || "1",
  revision: "1",
  ...extra,
});

export function memoryStorage(
  initial?: unknown,
): LedgerStorage & { text: () => string | undefined } {
  let text = initial === undefined ? undefined : JSON.stringify(initial);
  return {
    read: () => text,
    write(next) {
      text = next;
    },
    text: () => text,
  };
}

export interface Options {
  readonly sessions?: readonly LibrarySession[];
  /** The session list fails with this message. */
  readonly listFailure?: string;
  readonly activity?: unknown;
  readonly workspace?: WorkspaceInfo;
  readonly ledger?: string;
  readonly seed?: number;
  readonly settings?: Record<string, Record<string, unknown>>;
  readonly columns?: number;
  readonly rows?: number;
  readonly storage?: LedgerStorage;
}

/** The transcript surface with the dashboard installed over its welcome card. */
export async function openHome(options: Options = {}) {
  const control = {
    library: {
      list: () =>
        options.listFailure === undefined
          ? Promise.resolve(options.sessions ?? [])
          : Promise.reject(new Error(options.listFailure)),
    },
  } as unknown as RuntimeControl;
  const home = homeFeature({
    control,
    now: () => NOW,
    seed: options.seed ?? 0,
    workspace: () =>
      Promise.resolve(
        options.workspace ?? { branch: undefined, changed: undefined, project: undefined },
      ),
    activityStorage: options.storage ?? memoryStorage(options.activity),
    ledger: () => options.ledger,
  });
  const both: Feature = {
    id: "home-test",
    install(context) {
      const undo = [transcriptFeature.install(context), home.install(context)];
      return () => undo.toReversed().forEach((step) => step?.());
    },
  };
  const t = await mountFeature(both, ["transcript"], {
    settings: options.settings ?? {},
    columns: options.columns ?? 150,
    rows: options.rows ?? 50,
  });
  // Data arrives after the first paint.
  await t.settle();
  await t.settle();
  return t;
}
