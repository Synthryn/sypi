import type { ReactElement, ReactNode } from "react";
import { ZenFrame } from "../../composer/zen.tsx";
import { ZenStatusLine } from "../../statusline/zen.tsx";
import { StagedStatusLine } from "./visual-previews.tsx";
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
  const { theme, config } = useEnvironment();
  const rule = config.appearance.ascii ? "-" : "\u2500";
  return (
    <div data-testid={`settings-preview-${part}`} className="flex flex-col">
      <div className={`${theme.typography.chrome} flex flex-row overflow-hidden whitespace-nowrap`}>
        <span className="shrink-0 whitespace-pre text-subtle">{`${rule} ${title} `}</span>
        <div aria-hidden="true" className="flex flex-row flex-1 min-w-0 text-border-solid">
          <span className="overflow-hidden whitespace-nowrap">{rule.repeat(240)}</span>
        </div>
      </div>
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
  status: (ctx) => <StagedStatusLine ctx={ctx} bar={ZenStatusLine} />,
  composer: (ctx) => (
    <ZenFrame
      list={null}
      app={ctx.app}
      field={<Field />}
      pastes={[]}
      notice={undefined}
      running={false}
      onAttach={() => undefined}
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
