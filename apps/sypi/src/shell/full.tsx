import type { ReactElement } from "react";
import type { AppStore } from "../state/app-state.ts";
import { useStore } from "../state/store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { GemMark } from "./gem-mark.tsx";

function Header(): ReactElement {
  const { theme, config } = useEnvironment();
  const { gap, pad } = theme.spacing[config.density];
  return (
    <div className={`flex flex-row items-center bg-surface ${gap} ${pad}`}>
      <GemMark />
      <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
        {config.labels.title}
      </span>
    </div>
  );
}

function Transcript(): ReactElement {
  const { theme, config } = useEnvironment();
  return (
    <div
      className={`flex flex-1 flex-col items-center justify-center ${theme.spacing[config.density].pad}`}
    >
      <span className={`${theme.typography.body} text-muted`}>{config.labels.emptyTranscript}</span>
    </div>
  );
}

function Composer(): ReactElement {
  const { theme, config } = useEnvironment();
  const { pad, padCard } = theme.spacing[config.density];
  return (
    <div className={pad}>
      <div
        className={`flex flex-row items-center border border-border bg-raised ${theme.radius.card} ${padCard}`}
      >
        <span className="text-accent">{theme.icons.prompt} </span>
        <span className={`${theme.typography.body} text-muted`}>
          {config.labels.composerPlaceholder}
        </span>
      </div>
    </div>
  );
}

function StatusLine({ store }: { store: AppStore }): ReactElement {
  const { theme, config } = useEnvironment();
  const runtime = useStore(store, (state) => state.runtime);
  const segments =
    runtime === undefined
      ? [config.labels.statusPlaceholder]
      : [`${theme.icons.success} runtime`, runtime.profile, runtime.workspace, theme.name];
  return (
    <div className={`flex flex-row bg-surface px-2 ${theme.typography.chrome} text-muted`}>
      <span>{segments.join("  \u00b7  ")}</span>
    </div>
  );
}

/** The Full composition: header, transcript, composer and status line. */
export function FullShell({ store }: { store: AppStore }): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className={`flex flex-col h-full w-full bg-canvas text-ink ${theme.typography.body}`}>
      <Header />
      <Transcript />
      <Composer />
      <StatusLine store={store} />
    </div>
  );
}
