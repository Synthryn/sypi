import { useMemo, type ReactElement } from "react";
import { CodeBlock, ThemeProvider } from "sytui";
import type { StudioConfig } from "../../config/domains/studio.ts";
import { EnvironmentProvider, useEnvironment } from "../../theme/context.tsx";
import { themeVariables } from "../../theme/css.ts";
import type { ColorRole, Theme } from "../../theme/tokens.ts";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { buttonClass } from "../ui.tsx";

/** One literal class per role, so the style compiler sees every swatch it may be asked for. */
const SWATCH: Readonly<Record<ColorRole, string>> = {
  canvas: "bg-canvas",
  surface: "bg-surface",
  raised: "bg-raised",
  overlay: "bg-overlay",
  ink: "bg-ink",
  subtle: "bg-subtle",
  border: "bg-border",
  accent: "bg-accent",
  onAccent: "bg-on-accent",
  selected: "bg-selected",
  focus: "bg-focus",
  mist: "bg-mist",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  info: "bg-info",
  successSoft: "bg-success-soft",
  warningSoft: "bg-warning-soft",
  dangerSoft: "bg-danger-soft",
  infoSoft: "bg-info-soft",
};

function Sample({
  text,
  selected,
}: {
  readonly text: StudioConfig["text"];
  readonly selected: ColorRole;
}): ReactElement {
  const { theme } = useEnvironment();
  const { icons, radius } = theme;
  return (
    <div className="flex flex-col gap-1 p-2 bg-canvas text-ink">
      <div className={`flex flex-row gap-2 px-2 bg-raised ${radius.control}`}>
        <span className="text-accent">{icons.user}</span>
        <span className="flex-1 min-w-0 break-words">{text.previewUser}</span>
      </div>
      <div className="flex flex-row gap-2 px-2">
        <span className="text-accent">{icons.assistant}</span>
        <span className="flex-1 min-w-0 break-words">{text.previewAssistant}</span>
      </div>
      <span className="px-2 text-subtle">{text.previewThinking}</span>
      <div className={`flex flex-col px-2 bg-surface ${radius.card}`}>
        <div className="flex flex-row gap-2">
          <span className="text-accent">{icons.tool}</span>
          <span className="flex-1 min-w-0">{text.previewTool}</span>
          <span className="text-success">{icons.success}</span>
        </div>
        <span className="text-warning">{`${icons.warning} ${text.previewWarning}`}</span>
        <span className="text-danger">{`${icons.danger} ${text.previewDanger}`}</span>
      </div>
      <DiffBody diff={text.previewDiff} bare mode="unified" context={1} />
      <CodeBlock code={text.previewCode} language="ts" showLanguage={false} />
      <div className="flex flex-row gap-1">
        <span className={buttonClass("primary", radius.control)}>{text.previewPrimary}</span>
        <span className={buttonClass("soft", radius.control)}>{text.previewSoft}</span>
        <span className={buttonClass("secondary", radius.control)}>{text.previewSecondary}</span>
        <span className={buttonClass("danger", radius.control)}>{text.previewDeny}</span>
      </div>
      <div className="flex flex-row flex-wrap gap-x-2">
        {(Object.keys(SWATCH) as ColorRole[]).map((role) => (
          <div key={role} className="flex flex-row">
            <span className={SWATCH[role]}>{"  "}</span>
            <span className={role === selected ? "text-accent font-semibold" : "text-subtle"}>
              {` ${role}`}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The draft theme applied to sample content: a conversation, a tool card, a diff, code, buttons and the palette. */
export function Preview({
  theme,
  selected,
}: {
  readonly theme: Theme;
  readonly selected: ColorRole;
}): ReactElement {
  const real = useEnvironment();
  const environment = useMemo(() => ({ ...real, theme }), [real, theme]);
  return (
    <ThemeProvider theme={themeVariables(theme)} mode={theme.scheme}>
      <EnvironmentProvider value={environment}>
        <Sample text={real.config.studio.text} selected={selected} />
      </EnvironmentProvider>
    </ThemeProvider>
  );
}
