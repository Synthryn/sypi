import { createElement, type ReactElement } from "react";
import { sandboxMode } from "../../config/domains/command-safety.ts";
import type { BundleHost } from "../../../../../packages/runtime/src/plugins/bundle-host.ts";
import type { BundleHookEvent } from "../../../../../packages/runtime/src/plugins/bundle-dirs.ts";
import type { Settings } from "../../config/settings.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { Badge, Notice } from "../../ui/index.ts";
import type { Feature } from "../feature.ts";
import { showToast } from "../toasts/hub.ts";
import { provideBundleSkillRoots } from "../composer/shell.ts";
import { Button } from "../../ui/button.tsx";
import { Card, SectionHeader } from "../../ui/surfaces.tsx";
import { Row } from "../../ui/layout.tsx";

interface PanelState {
  /** The bundle being reviewed: nothing it holds has started. */
  readonly reviewing: string | undefined;
  readonly error: string | undefined;
}

function BundlesPanel({
  host,
  state,
  act,
}: {
  readonly host: BundleHost;
  readonly state: Store<PanelState>;
  readonly act: (job: Promise<{ ok: boolean; reason?: string }>) => void;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.pluginBundles;
  const { reviewing, error } = useStore(state, (s) => s);
  // Consent lives in settings, so a change re-renders the panel through the live config.
  const { bundles, problems } = host.list();
  return (
    <>
      <SectionHeader title={text.heading} />
      {error !== undefined && <Notice tone="danger">{error}</Notice>}
      {problems.map((problem) => (
        <Notice key={problem.path} tone="danger">
          {fill(text.problemLine, { where: problem.path, reason: problem.reason })}
        </Notice>
      ))}
      {bundles.length === 0 && problems.length === 0 && (
        <span className="text-subtle">{text.empty}</span>
      )}
      {bundles.map(({ bundle, state: status, changed }) => (
        <Card compact key={bundle.id}>
          <Row wrap>
            <span className="font-bold">{`${bundle.id} ${bundle.version}`}</span>
            <Badge tone={status === "enabled" ? "success" : "muted"}>
              {status === "enabled" ? text.enabledText : text.disabledText}
            </Badge>
            <div className="flex-1" />
            {status === "enabled" ? (
              <Button
                size="compact"
                testId="bundle-disable"
                label={text.disableLabel}
                onPress={() => act(host.disable(bundle.id))}
              />
            ) : (
              <Button
                size="compact"
                testId="bundle-review"
                label={text.enableLabel}
                onPress={() => state.set({ reviewing: bundle.id, error: undefined })}
              />
            )}
          </Row>
          {bundle.description !== "" && (
            <span className="text-subtle break-words">{bundle.description}</span>
          )}
          {changed && <span className="text-warning">{text.changedText}</span>}
          <span className="text-subtle">
            {fill(text.contents, {
              skills: bundle.skills.length,
              commands: bundle.commands.length,
              rules: bundle.rules.length,
              hooks: bundle.hooks.length,
              servers: bundle.mcpServers.length,
            })}
          </span>
          {(reviewing === bundle.id || status === "enabled") &&
            bundle.hooks.map((hook) => (
              <span key={`${hook.event}-${hook.command}`} className="break-words">
                {fill(text.hookLine, { event: hook.event, command: hook.command })}
              </span>
            ))}
          {(reviewing === bundle.id || status === "enabled") &&
            bundle.mcpServers.map((server) => (
              <span key={server.name} className="break-words">
                {fill(text.serverLine, {
                  name: server.name,
                  command:
                    server.kind === "remote"
                      ? server.url
                      : [server.command, ...server.argv].join(" "),
                })}
              </span>
            ))}
          {reviewing === bundle.id &&
            bundle.notes.map((note) => (
              <span key={note} className="text-subtle break-words">
                {note}
              </span>
            ))}
          {reviewing === bundle.id && status !== "enabled" && (
            <Row wrap>
              <Button
                size="compact"
                testId="bundle-enable"
                variant="primary"
                label={text.confirmLabel}
                onPress={() => {
                  state.set({ reviewing: undefined, error: undefined });
                  act(host.enable(bundle.id, bundle.fingerprint));
                }}
              />
              <Button
                size="compact"
                testId="bundle-cancel"
                label={text.cancelLabel}
                onPress={() => state.set({ reviewing: undefined, error: undefined })}
              />
            </Row>
          )}
        </Card>
      ))}
    </>
  );
}

/**
 * Plugin bundles read from disk: listed disabled, reviewed, then enabled one by one. Nothing a bundle
 * holds runs or connects before that; its hooks run at session start, on each run and when it ends.
 */
export function bundlesFeature(deps: {
  readonly host: BundleHost;
  readonly settings: Settings;
  /** The runtime is someone else's (`--connect`): the bundle servers saved there are not this client's to tidy. */
  readonly guest?: boolean;
}): Feature {
  return {
    id: "plugin-bundles",
    install({ slots, client, app }) {
      const state = createStore<PanelState>({ reviewing: undefined, error: undefined });
      const act = (job: Promise<{ ok: boolean; reason?: string }>): void =>
        void job.then((result) =>
          state.set((s) => ({ ...s, error: result.ok ? undefined : result.reason })),
        );
      const fire = (event: BundleHookEvent, sessionId: string | undefined): void => {
        const workspace = app.get().runtime?.workspace;
        if (workspace === undefined) return;
        void deps.host
          .run(event, { sessionId }, { workspace, sandbox: deps.settings.get(sandboxMode) })
          .then((runs) =>
            runs
              .filter((run) => !run.ok)
              .map((run) =>
                showToast(app, {
                  tone: "warning",
                  source: "plugin",
                  from: "plugin-bundles",
                  text: `${event} hook failed: ${run.detail}`,
                }),
              ),
          );
      };
      if (deps.guest !== true) void deps.host.reconcile();
      fire("SessionStart", client.get().activeSessionId);
      const seen = new Map(Object.values(client.get().entities.runs).map((r) => [r.id, r.status]));
      const stop = client.subscribe(() => {
        for (const run of Object.values(client.get().entities.runs)) {
          const before = seen.get(run.id);
          if (before === run.status) continue;
          seen.set(run.id, run.status);
          if (before === undefined && run.status === "running")
            fire("UserPromptSubmit", run.sessionId);
          else if (run.status !== "running") fire("Stop", run.sessionId);
        }
      });
      const section = slots.register({
        slot: "settings.section.plugins",
        owner: "plugin-bundles",
        op: { kind: "add" },
        render: () => createElement(BundlesPanel, { host: deps.host, state, act }),
      });
      const unprovide = provideBundleSkillRoots(() => deps.host.skillRoots());
      return () => {
        unprovide();
        stop();
        if (section.ok) section.registration.dispose();
      };
    },
  };
}
