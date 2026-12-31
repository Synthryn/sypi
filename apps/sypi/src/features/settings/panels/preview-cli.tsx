import type { ReactElement, ReactNode } from "react";
import { CliFrame } from "../../composer/cli.tsx";
import { CliStatusLine } from "../../statusline/cli.tsx";
import { StagedStatusLine } from "./visual-previews.tsx";
import { Conversation, Field } from "./preview-sample.tsx";
import { useEnvironment } from "../../../theme/context.tsx";
import { CardFrame } from "./preview-frame.tsx";
import type { PreviewKit } from "./preview-kit.tsx";

function FullOnly(): ReactElement {
  const { theme, config } = useEnvironment();
  return (
    <span className={`${theme.typography.chrome} text-subtle`}>
      {config.editors.layoutFullOnly}
    </span>
  );
}

/** Minimal's preview box: an outlined box with a titled band over the prompt. */
function MinimalFrame(props: {
  readonly part: string;
  readonly title: string;
  readonly narrow: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  if (props.narrow) return <CardFrame {...props} />;
  return (
    <div
      data-testid={`settings-preview-${props.part}`}
      className="bg-canvas rounded-card border border-hair"
    >
      <div className="bg-surface px-1 text-subtle">
        <span className={theme.typography.footnote}>{props.title}</span>
      </div>
      <div className="pr-3">{props.children}</div>
    </div>
  );
}

/**
 * The Minimal (plain scrolling CLI) preview pieces: its prompt row, its status row and the same
 * one-line tool calls; the layout note says it is full-only.
 */
export const MINIMAL_KIT: PreviewKit = {
  frame: MinimalFrame,
  status: (ctx) => <StagedStatusLine ctx={ctx} bar={CliStatusLine} />,
  composer: (ctx) => (
    <CliFrame
      list={null}
      app={ctx.app}
      field={<Field />}
      rowsAt={() => 1}
      draft=""
      pastes={[]}
      notice={undefined}
      running={false}
      onSend={() => undefined}
      onStop={() => undefined}
      boxProps={{}}
    />
  ),
  tools: () => <Conversation />,
  layout: () => <FullOnly />,
};
