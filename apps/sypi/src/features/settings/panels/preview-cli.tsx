import type { ReactElement, ReactNode } from "react";
import { CliFrame } from "../../composer/cli.tsx";
import { CliStatusLine } from "../../statusline/cli.tsx";
import { StagedStatusLine } from "./visual-previews.tsx";
import { Conversation, Field } from "./preview-sample.tsx";
import { useEnvironment } from "../../../theme/context.tsx";
import { CardFrame } from "./preview-frame.tsx";
import { ZEN_KIT } from "./preview-zen.tsx";
import type { PreviewKit } from "./preview-kit.tsx";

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
      <div className={`bg-surface px-1 text-subtle ${theme.typography.footnote}`}>
        {props.title}
      </div>
      <div className="pr-3">{props.children}</div>
    </div>
  );
}

/**
 * The Minimal (plain scrolling CLI) preview pieces: its prompt row, its status row and the same
 * one-line tool calls; it sits in Full's card; the full-only layout note is Zen's.
 */
export const MINIMAL_KIT: PreviewKit = {
  ...ZEN_KIT,
  frame: MinimalFrame,
  status: (ctx) => <StagedStatusLine ctx={ctx} bar={CliStatusLine} />,
  composer: (ctx) => (
    <CliFrame
      list={null}
      app={ctx.app}
      field={<Field />}
      pastes={[]}
      notice={undefined}
      running={false}
      onSend={() => undefined}
      onStop={() => undefined}
    />
  ),
  tools: () => <Conversation />,
};
