import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { managedFixture } from "../../../helpers/plugin-management-fixture.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";
import { processPlacement } from "../../../../packages/runtime/src/plugins/placement.ts";
import { parseManifest } from "../../../../packages/runtime/src/plugins/manifest-parse.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";

const base = parseManifest(
  JSON.parse(
    readFileSync(
      new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
      "utf8",
    ),
  ),
);
export const channelManifest: Partial<PluginManifest> = {
  channels: [{ id: "chat", label: "Chat", hosts: ["127.0.0.1"] }],
  settings: [
    ...(base.settings ?? []),
    { id: "chatSenders", kind: "text", label: "Who may message" },
    { id: "chatApprovers", kind: "text", label: "Who may approve" },
  ],
  requestedCapabilities: [...base.requestedCapabilities, "channel"],
};

export type Fixture = Parameters<Parameters<typeof managedFixture>[0]>[0];
export type Started = {
  workspace: string | undefined;
  host: ProcessPluginHost;
  /** Kills the worker process, as a crash does. */
  crash(): Promise<unknown>;
};

/** The fixture workspace (A) plus a second folder (B); every worker start is recorded. */
export async function twoFolders(
  channel: boolean,
  check: (ctx: { a: string; b: string; started: Started[]; fixture: Fixture }) => Promise<void>,
  {
    hostedIn,
    state,
    mixed,
    ...options
  }: {
    holdsHost?: (instanceId: string) => boolean;
    /** Records reviewed contributions per folder, so a recorded host can start without a worker. */
    build?: string;
    /** The one folder whose windows show the profiles. */
    hostedIn?: (b: string, a: string) => string;
    /** The channel package's state declaration: a separate package, so installing it migrates nothing. */
    state?: PluginManifest["state"];
    /** Also installs the fixture's concurrent package beside the state writer. */
    mixed?: boolean;
  } = {},
) {
  const b = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-folder-b-")));
  const started: Started[] = [];
  const real = ProcessPluginHost.start.bind(ProcessPluginHost);
  const spy = vi.spyOn(ProcessPluginHost, "start").mockImplementation(async (input) => {
    const placement = input.placement ?? processPlacement;
    let stop: (() => Promise<unknown>) | undefined;
    const host = await real({
      ...input,
      placement: {
        start(launch) {
          const session = placement.start(launch);
          stop = () => session.stop();
          return session;
        },
      },
    });
    started.push({
      workspace: input.env?.["SYPI_PLUGIN_WORKSPACE"],
      host,
      crash: async () => stop?.(),
    });
    return host;
  });
  try {
    await managedFixture(
      async (fixture) => {
        fixture.hosting.only = new Set(["profile"]);
        if (hostedIn) fixture.hosting.folder = hostedIn(b, fixture.workspace);
        if (state)
          for (const profile of fixture.profiles)
            profile.packages.push({ origin: "fixture", packageId: "writer", enabled: true });
        const artifact =
          channel || state
            ? fixture.replacement(
                state ? "writer" : "managed",
                state,
                "0.1.1",
                channel ? channelManifest : {},
              )
            : fixture;
        const { management } = fixture;
        for (const item of mixed ? [fixture, artifact] : [artifact])
          await management.approve(
            "user",
            (await management.review("user", item.artifactPath, item.sha256)).reviewId,
            "profile",
          );
        await check({ a: fixture.workspace, b, started, fixture });
      },
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      undefined,
      { ...options, folders: () => [{ identity: b, root: b }] },
    );
  } finally {
    spy.mockRestore();
    rmSync(b, { recursive: true, force: true });
  }
}

export const workspaces = (started: Started[]) =>
  started.map((item) => item.workspace).toSorted((x, y) => (x ?? "").localeCompare(y ?? ""));
