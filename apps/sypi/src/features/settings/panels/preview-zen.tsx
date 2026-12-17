import type { ReactElement, ReactNode } from "react";
import { MinimalFrame } from "../../composer/minimal.tsx";
import { MinimalStatusLine } from "../../statusline/minimal.tsx";
import { useEnvironment } from "../../../theme/context.tsx";
import { Divider } from "../../../ui/card.tsx";
import { Conversation, Field } from "./preview-sample.tsx";
import type { PreviewKit } from "./preview-kit.tsx";

/** A quiet label over a hairline rule, for an interface drawn straight onto the screen rather than in cards. */
function Ruled({
  part,
  title,
  children,
}: {
  readonly part: string;
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div data-testid={`settings-preview-${part}`} className="flex flex-col">
      <span className={`${theme.typography.chrome} text-subtle`}>{title}</span>
      <Divider />
      {children}
      <Divider />
    </div>
  );
}

function FullOnly(): ReactElement {
  const { theme, config } = useEnvironment();
  return (
    <span className={`${theme.typography.chrome} text-subtle`}>
      {config.editors.layoutFullOnly}
    </span>
  );
}

/** The Zen interface's preview pieces: its one-row status line, filled prompt and one-line tool calls. */
export const ZEN_KIT: PreviewKit = {
  status: (ctx) => <MinimalStatusLine app={ctx.app} client={ctx.client} />,
  composer: (ctx) => (
    <MinimalFrame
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
  layout: () => <FullOnly />,
  frame: ({ part, title, children }) => (
    <Ruled part={part} title={title}>
      {children}
    </Ruled>
  ),
};
