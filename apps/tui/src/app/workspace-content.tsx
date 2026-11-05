/** @jsxImportSource @sytui/react */
import { Button, ScrollArea, Stack, Text } from "@sytui/react";
import type { UIViewport } from "sytui";
import type { UIActionBinding } from "sytui/ui";
import type { ComponentType, ReactElement } from "react";
import { appearanceTextColor, type PresentationPalette } from "../presentation/select.ts";
import type { EmbeddableView } from "../presentation/react-bridge.tsx";
import { ONE_ROW_BUTTON } from "../presentation/one-row-button.ts";
import { pluginLayoutFrame } from "../plugins/layout.tsx";
import type { ContributionSnapshot } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";

/** The session with the plugin layout or portable contributions around it. */
export interface SessionDestination {
  readonly shell: ComponentType<{ readonly viewport: UIViewport }>;
  /** A selected plugin layout that surrounds, rather than replaces, the session. */
  readonly layout?: ContributionSnapshot | undefined;
  /** Contribution views shown in a scrollable band under the session. */
  readonly portable: readonly EmbeddableView[];
  readonly portableOffset: number;
  readonly portableScrollId: string;
  readonly portableScrollBinding: UIActionBinding;
}

/** A destination view, embedded as a component. */
export type DestinationSource = EmbeddableView;

/** What the workspace shows in the space the presentation gives it. */
export interface WorkspaceContent {
  readonly destination:
    | {
        /** The profile editor; its host cannot be asked to stop from here. */
        readonly kind: "profiles";
        readonly source: DestinationSource;
        /** Present when a destination publication left a draft to recover. */
        readonly notice?: string;
        readonly recoverDisabled: boolean;
      }
    | {
        readonly kind: "view";
        /** Either a native destination or the session with its contributions. */
        readonly body: DestinationSource | SessionDestination;
        /** Keys the view so Stop works from anywhere inside it. */
        readonly stopId: string;
        readonly stopBinding: UIActionBinding;
        /** Names the child run a pending decision belongs to. */
        readonly origin?: string;
        readonly status?: string;
      };
  /** Settings-lookup status and transient usage, shown above the destination. */
  readonly notices: readonly string[];
  readonly palette?: PresentationPalette | undefined;
}

function sessionShell(session: SessionDestination, viewport: UIViewport): ReactElement {
  return <session.shell viewport={viewport} />;
}

function SessionView({
  session,
  viewport,
}: {
  session: SessionDestination;
  viewport: UIViewport;
}): ReactElement {
  const host = (hostViewport: UIViewport) => sessionShell(session, hostViewport);
  if (session.layout) return pluginLayoutFrame(session.layout, viewport, host) ?? host(viewport);
  if (!session.portable.length) return host(viewport);
  const contributionRows = Math.max(1, Math.floor(viewport.rows / 3));
  const sessionRows = Math.max(1, viewport.rows - contributionRows);
  return (
    <Stack direction="column" className="col grow min-h-0">
      <Stack
        direction="column"
        className="col overflow-clip"
        style={{ layout: { height: { kind: "cells", value: sessionRows } } }}
      >
        {host({ ...viewport, rows: sessionRows })}
      </Stack>
      <ScrollArea
        followEnd={false}
        id={session.portableScrollId}
        label="Plugin contributions"
        offsetRow={session.portableOffset}
        scrollCommandId="workspace.plugin-scroll"
        bindings={[session.portableScrollBinding]}
        className="col min-h-0 w-full"
        style={{ layout: { height: { kind: "cells", value: contributionRows } } }}
      >
        {session.portable.map((view, index) => (
          <view.Component key={index} viewport={{ ...viewport, rows: contributionRows }} />
        ))}
      </ScrollArea>
    </Stack>
  );
}

function Destination({
  content,
  viewport,
}: {
  content: WorkspaceContent["destination"];
  viewport: UIViewport;
}): ReactElement {
  if (content.kind === "profiles") {
    // One tree shape: a notice appearing must not remount the editor and retire its owner.
    // The editor is sized to the rows its viewport has, so the notice's rows come off it.
    const noticeHeight = content.notice
      ? Math.ceil(content.notice.length / Math.max(1, viewport.columns)) + 1
      : 0;
    return (
      <Stack direction="column" className="col grow overflow-clip">
        {content.notice ? (
          <>
            <Text text={content.notice} />
            <Button
              label="Recover destination draft"
              commandId="workspace.models"
              disabled={content.recoverDisabled}
              {...ONE_ROW_BUTTON}
            />
          </>
        ) : null}
        <content.source.Component
          viewport={{ ...viewport, rows: Math.max(1, viewport.rows - noticeHeight) }}
        />
      </Stack>
    );
  }
  return (
    <Stack
      id={content.stopId}
      className="col grow overflow-clip"
      direction="column"
      bindings={[content.stopBinding]}
    >
      {content.origin ? <Text text={content.origin} /> : null}
      {"shell" in content.body ? (
        <SessionView session={content.body} viewport={viewport} />
      ) : (
        <content.body.Component viewport={viewport} />
      )}
      {content.status ? <Text text={content.status} /> : null}
    </Stack>
  );
}

/** Rows a notice occupies once wrapped to the available columns. */
function noticeRows(notices: readonly string[], columns: number): number {
  return notices.reduce(
    (rows, line) => rows + Math.max(1, Math.ceil(line.length / Math.max(1, columns))),
    0,
  );
}

/** The destination under its notices, sized to the rows left after them. */
export function WorkspaceContentView({
  content,
  viewport,
}: {
  content: WorkspaceContent;
  viewport: UIViewport;
}): ReactElement {
  if (!content.notices.length)
    return <Destination content={content.destination} viewport={viewport} />;
  const { palette } = content;
  return (
    <Stack className="col grow overflow-clip" direction="column">
      {content.notices.map((line, index) => (
        <Text
          key={index}
          className="px-1"
          text={line}
          {...(palette
            ? {
                style: {
                  paint: {
                    foreground: appearanceTextColor(
                      palette.muted,
                      palette.canvas,
                      palette.contrast,
                    ),
                  },
                },
              }
            : { className: "px-1 fg-muted", tone: "muted" as const })}
        />
      ))}
      <Stack className="col grow overflow-clip" direction="column">
        <Destination
          content={content.destination}
          viewport={{
            ...viewport,
            rows: Math.max(1, viewport.rows - noticeRows(content.notices, viewport.columns)),
          }}
        />
      </Stack>
    </Stack>
  );
}
