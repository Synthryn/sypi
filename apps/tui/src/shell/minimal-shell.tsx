/** @jsxImportSource @sytui/react */
import { Button, Dialog, Panel, Stack, Text } from "@sytui/react";
import type { ComponentType } from "react";
import {
  appearanceTextColor,
  displayAppearanceText,
  type PresentationPalette,
} from "../presentation/select.ts";
import { createEmbeddedReactSource } from "../presentation/react-compat.ts";
import type { RuntimeClientSnapshot } from "./shell.tsx";

export interface MinimalShellState {
  readonly snapshot: RuntimeClientSnapshot;
  readonly palette: PresentationPalette;
  readonly applyPalette: boolean;
  readonly sidebarNotice: string | undefined;
  readonly composerMessage: string | undefined;
  readonly contextDetailsOpen: boolean;
  readonly profileId: string;
  readonly runId: string;
  readonly generation: string;
}

export function createMinimalShell(
  read: () => MinimalShellState,
  Composer: ComponentType,
  Navigation: ComponentType<{ readonly columns: number; readonly rows: number }>,
  contextDetailsInvoker: string,
) {
  return createEmbeddedReactSource(({ columns, rows }) => {
    const state = read();
    const { snapshot, palette, applyPalette } = state;
    const surface = (background: string) =>
      applyPalette
        ? {
            style: {
              paint: {
                background,
                foreground: appearanceTextColor(palette.mist, background, palette.contrast),
                border: palette.border,
              },
            },
          }
        : {};
    const muted = applyPalette
      ? {
          style: {
            paint: {
              foreground: appearanceTextColor(palette.muted, palette.raised, palette.contrast),
            },
          },
        }
      : { className: "fg-muted", tone: "muted" as const };
    return (
      <Stack
        {...surface(palette.canvas)}
        className="col h-full overflow-clip"
        direction="column"
        label="Minimal session"
      >
        <Text
          {...muted}
          text={displayAppearanceText(
            `${snapshot.connection} · ${snapshot.profile.label}${snapshot.projection.waitingApprovals.length ? ` · ${snapshot.projection.waitingApprovals.length} approvals` : ""}`,
            palette.textDisplay,
          )}
        />
        {state.sidebarNotice ? <Text text={state.sidebarNotice} /> : null}
        <Button
          id={contextDetailsInvoker}
          label="Runtime context details"
          commandId="session.context.details"
          style={{ layout: { height: { kind: "cells", value: 1 }, padding: 0 } }}
        />
        <Panel {...surface(palette.canvas)} className="col grow overflow-clip" label="conversation">
          <Navigation
            columns={columns}
            rows={Math.max(0, rows - 10 - (state.sidebarNotice ? 1 : 0))}
          />
        </Panel>
        <Panel
          {...surface(palette.surface)}
          className="col gap-1 bg-surface border-border"
          label="message composer"
        >
          <Composer />
          {state.composerMessage === undefined ? null : (
            <Text
              {...(applyPalette
                ? {
                    style: {
                      paint: {
                        foreground: appearanceTextColor(
                          palette.coral,
                          palette.raised,
                          palette.contrast,
                        ),
                      },
                    },
                  }
                : { tone: "muted" as const })}
              text={displayAppearanceText(state.composerMessage, palette.textDisplay)}
            />
          )}
        </Panel>
        <Dialog
          open={state.contextDetailsOpen}
          label="Runtime context details"
          title="Runtime context details"
          columns={columns}
          invokerId={contextDetailsInvoker}
          closeCommandId="session.context.close"
          closeOnEscape={true}
        >
          <Panel
            {...surface(palette.raised)}
            className={
              columns >= (palette.spacing === "comfortable" ? 68 : 60)
                ? "col gap-1 p-1 bg-raised border-border"
                : columns <= 40
                  ? "col px-1 bg-raised border-border"
                  : "col p-1 bg-raised border-border"
            }
            label="runtime context"
          >
            <Text {...muted} text="profile" />
            <Text text={snapshot.profile.label} />
            <Text {...muted} text={state.profileId} />
            <Text {...muted} text="active run" />
            <Text text={state.runId} />
            <Text {...muted} text="generation" />
            <Text text={state.generation} />
          </Panel>
          <Button label="Close runtime context details" commandId="session.context.close" />
        </Dialog>
      </Stack>
    );
  });
}
