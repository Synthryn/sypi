/** @jsxImportSource @sytui/react */
import { Button, NativeSource, ScrollArea, Stack, Text } from "@sytui/react";
import type { AppSource, UIViewport } from "sytui";
import type { UIActionBinding } from "sytui/ui";
import type { ComponentType, ReactElement } from "react";
import { appearanceTextColor, type PresentationPalette } from "../presentation/select.ts";
import type { ReactViewComponent } from "../presentation/react-bridge.tsx";
import { pluginLayoutFrame } from "../plugins/layout.tsx";
import type { ContributionSnapshot } from "../../../../packages/protocol/src/plugin-contribution-snapshot.ts";

/** The session with the plugin layout or portable contributions around it. */
export interface SessionDestination {
  readonly shell: ComponentType<{ readonly viewport: UIViewport }>;
  /** A selected plugin layout that surrounds, rather than replaces, the session. */
  readonly layout?: ContributionSnapshot | undefined;
  /** Contribution views shown in a scrollable band under the session. */
  readonly portable: readonly AppSource<unknown>[];
  readonly portableOffset: number;
  readonly portableScrollId: string;
  readonly portableScrollBinding: UIActionBinding;
}

/** A destination source, embedded as React when it provides its view as a component. */
export type DestinationSource = AppSource<unknown> & { readonly Component?: ReactViewComponent };

function DestinationBody({
  source,
  viewport,
}: {
  source: DestinationSource;
  viewport: UIViewport;
}): ReactElement {
  return source.Component ? (
    <source.Component viewport={viewport} />
  ) : (
    <NativeSource source={source} viewport={viewport} />
  );
}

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
        id={session.portableScrollId}
        label="Plugin contributions"
        offsetRow={session.portableOffset}
        scrollCommandId="workspace.plugin-scroll"
        bindings={[session.portableScrollBinding]}
        className="col min-h-0 w-full"
        style={{ layout: { height: { kind: "cells", value: contributionRows } } }}
      >
        {session.portable.map((source, index) => (
          <NativeSource
            key={index}
            source={source}
            viewport={{ ...viewport, rows: contributionRows }}
          />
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
    const editor = <DestinationBody source={content.source} viewport={viewport} />;
    return content.notice ? (
      <Stack direction="column" className="col grow overflow-clip">
        <Text text={content.notice} />
        <Button
          label="Recover destination draft"
          commandId="workspace.models"
          disabled={content.recoverDisabled}
        />
        {editor}
      </Stack>
    ) : (
      editor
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
        <DestinationBody source={content.body} viewport={viewport} />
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
            : { className: "fg-muted", tone: "muted" as const })}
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
