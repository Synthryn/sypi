import { useEffect, useRef, useState, type ReactElement } from "react";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { graphemes } from "../../text/graphemes.ts";
import {
  Button,
  Disclosure,
  EmptyState,
  ErrorState,
  Loading,
  Notice,
  SearchField,
  Skeleton,
  px,
  useMetrics,
} from "../../ui/index.ts";
import type { Bundles } from "./bundles.ts";
import { PluginDetailDialog, UninstallConfirmDialog, type PluginDetailTarget } from "./dialogs.tsx";
import { Field, Row } from "./kit.tsx";
import { BundlesPanel, ManagerTabs } from "./manager-tabs.tsx";
import type { Extensions } from "./model.ts";
import { PluginProfilePanel } from "./ops.tsx";
import {
  AvailablePluginRow,
  InstalledPluginRow,
  PluginGroup,
  matchesInstalled,
  matchesOffer,
} from "./plugin-rows.tsx";
import type { PluginProfile } from "./profile.ts";
import { ReviewSheet } from "./review.tsx";
import type { Sources } from "./sources.ts";
import { SourcesPanel } from "./sources-view.tsx";

export type ManagerTab = "extensions" | "bundles";

/**
 * The 3-state plugin manager: live search across Enabled, Installed (off), and Available plugins,
 * local-path install disclosure, detail/review/uninstall dialogs, and Bundles tab.
 */
export function ExtensionsManager({
  extensions,
  bundles,
  onClose,
  profile,
  views,
  sources,
  autoFocus = false,
  tab: shownTab,
  onTab,
}: {
  readonly extensions: Extensions;
  /** The tab shown, when the caller keeps it (a sheet remounts its page on a resize); else the manager does. */
  readonly tab?: ManagerTab;
  readonly onTab?: (tab: ManagerTab) => void;
  /** The Bundles tab; absent when the runtime offers none. */
  readonly bundles?: Bundles | undefined;
  /** The plugin order and layout controls; absent when the runtime keeps no profile draft. */
  readonly profile?: PluginProfile | undefined;
  readonly views?: PluginViews | undefined;
  readonly sources?: Sources | undefined;
  readonly onClose?: () => void;
  /** Focus the search field on open; the settings section leaves focus with the settings list. */
  readonly autoFocus?: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.extensions;
  const state = useStore(extensions.state, (s) => s);
  const [ownTab, setOwnTab] = useState<ManagerTab>("extensions");
  const tab = shownTab ?? ownTab;
  const setTab = onTab ?? setOwnTab;
  const [chosen, setChosen] = useState(false);
  const [query, setQuery] = useState("");
  const [pathOpen, setPathOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | undefined>(undefined);
  const onBundles = bundles !== undefined && tab === "bundles";

  useEffect(() => {
    void extensions.refresh();
    void bundles?.load();
  }, [extensions, bundles]);
  useEffect(() => extensions.watchResources(), [extensions]);

  const { gap } = theme.spacing[config.density];
  const { page, minColumns } = useMetrics();
  const seen = useRef<ReadonlySet<string> | undefined>(undefined);
  const [fresh, setFresh] = useState<string>();
  useEffect(() => {
    const now = new Set(state.installed.map((item) => item.id));
    const added = [...now].filter((id) => seen.current?.has(id) === false);
    if (added.length > 0) setFresh(added[added.length - 1]);
    if (state.installed.length > 0 || state.status !== "loading") seen.current = now;
  }, [state.installed, state.status]);

  const availableAll = labels.showCatalog
    ? state.offers.filter((o) => !state.installed.some((item) => item.id === o.id))
    : [];
  const totalCount = state.installed.length + availableAll.length;
  const needle = query.trim().toLowerCase();

  const enabled = state.installed.filter(
    (item) => item.enabled && matchesInstalled(item, needle, labels),
  );
  const installedOff = state.installed.filter(
    (item) => !item.enabled && matchesInstalled(item, needle, labels),
  );
  const available = availableAll.filter((offer) => matchesOffer(offer, needle));
  const matchCount = enabled.length + installedOff.length + available.length;

  const reviewPath = (): void =>
    void extensions.reviewTarget({ kind: "path", path: state.path.trim() });

  const detailTarget: PluginDetailTarget | undefined =
    detailId === undefined
      ? undefined
      : (() => {
          const inst = state.installed.find((item) => item.id === detailId);
          if (inst !== undefined) return { kind: "installed", extension: inst };
          const off = availableAll.find((item) => item.id === detailId);
          return off === undefined ? undefined : { kind: "available", offer: off };
        })();

  const confirmTarget =
    state.confirming !== undefined || state.purging !== undefined
      ? state.installed.find((item) => item.id === (state.purging ?? state.confirming))
      : undefined;

  const showPathBox = pathOpen || state.path !== "" || state.error === labels.noSourceLabel;

  const tabStrip = bundles !== undefined && (
    <ManagerTabs
      bundles={bundles}
      pluginCount={totalCount}
      tab={tab}
      onTab={(next) => {
        setChosen(true);
        setTab(next);
      }}
    />
  );

  return (
    <div
      className={`flex flex-col ${gap} ${onClose === undefined ? "" : px(page)} py-1 ${theme.typography.body}`}
    >
      {onClose === undefined && (
        <span
          className={`order-first ${theme.typography.title} ${theme.typography.strong} text-ink`}
        >
          {labels.title}
        </span>
      )}
      {!onBundles && state.status !== "failed" && state.error !== undefined && (
        <Notice tone="danger">{state.error}</Notice>
      )}
      {!onBundles && state.notice !== undefined && <Notice tone="success">{state.notice}</Notice>}
      {!onBundles && state.reviewing && <Loading label={labels.pendingLabel} />}
      {!onBundles && state.review !== undefined && (
        <ReviewSheet extensions={extensions} review={state.review} />
      )}
      {!onBundles &&
        state.review === undefined &&
        confirmTarget === undefined &&
        detailTarget !== undefined && (
          <PluginDetailDialog
            target={detailTarget}
            extensions={extensions}
            usage={
              detailTarget.kind === "installed"
                ? state.resources === undefined
                  ? null
                  : state.resources[detailTarget.extension.id]
                : undefined
            }
            switching={
              detailTarget.kind === "installed" && state.switching === detailTarget.extension.id
            }
            busy={state.switching !== undefined}
            removing={
              detailTarget.kind === "installed" && state.removing === detailTarget.extension.id
            }
            onClose={() => setDetailId(undefined)}
          />
        )}
      {!onBundles && state.review === undefined && confirmTarget !== undefined && (
        <UninstallConfirmDialog
          extension={confirmTarget}
          purging={state.purging === confirmTarget.id}
          busy={state.switching !== undefined}
          removing={state.removing === confirmTarget.id}
          extensions={extensions}
        />
      )}
      {!onBundles && (
        <SearchField
          testId="extensions-search"
          label="Search plugins"
          placeholder={`Search ${totalCount} plugins`}
          value={query}
          onChange={setQuery}
          autoFocus={autoFocus && !chosen}
          {...(onClose === undefined ? {} : { onEscape: onClose })}
        />
      )}
      {tabStrip}
      {onBundles && <BundlesPanel bundles={bundles} inline={onClose === undefined} />}
      {!onBundles && (
        <>
          <Disclosure
            testId="extensions-path-disclosure"
            title="Install from path…"
            open={showPathBox}
            onToggle={setPathOpen}
          >
            <Row>
              <Field
                testId="extensions-path"
                autoFocus={pathOpen}
                placeholder={labels.pathPlaceholder}
                reserve={
                  2 * page + 4 + Math.max(minColumns, graphemes(labels.reviewLabel).length + 4)
                }
                value={state.path}
                onChange={extensions.setPath}
                onSubmit={reviewPath}
              />
              <Button
                testId="extensions-review"
                size="compact"
                label={labels.reviewLabel}
                onPress={reviewPath}
              />
            </Row>
          </Disclosure>

          {state.status === "failed" && state.error !== undefined ? (
            <ErrorState
              title="Could not load plugins"
              detail={state.error}
              onRetry={() => void extensions.refresh()}
            />
          ) : state.status === "loading" && totalCount === 0 ? (
            <div className="flex flex-col gap-1">
              <Loading label="Loading plugins…" />
              <Skeleton rows={3} />
            </div>
          ) : needle !== "" && matchCount === 0 ? (
            <EmptyState
              testId="extensions-search-empty"
              icon="search"
              title="No plugins match"
              hint={`Nothing matches “${query}”.`}
              actionLabel="Clear search"
              onAction={() => setQuery("")}
            />
          ) : totalCount === 0 ? (
            <EmptyState title={labels.emptyLabel} hint={labels.emptyHint} />
          ) : (
            <>
              <PluginGroup heading="Enabled" count={enabled.length} testId="plugins-group-enabled">
                {enabled.map((extension) => (
                  <InstalledPluginRow
                    key={extension.id}
                    extension={extension}
                    extensions={extensions}
                    switching={state.switching === extension.id}
                    busy={state.switching !== undefined}
                    removing={state.removing === extension.id}
                    dialogOpen={state.confirming === extension.id || state.purging === extension.id}
                    usage={state.resources === undefined ? null : state.resources[extension.id]}
                    fresh={fresh === extension.id}
                    onInspect={() => setDetailId(extension.id)}
                  />
                ))}
              </PluginGroup>
              <PluginGroup
                heading="Installed, off"
                count={installedOff.length}
                testId="plugins-group-installed-off"
              >
                {installedOff.map((extension) => (
                  <InstalledPluginRow
                    key={extension.id}
                    extension={extension}
                    extensions={extensions}
                    switching={state.switching === extension.id}
                    busy={state.switching !== undefined}
                    removing={state.removing === extension.id}
                    dialogOpen={state.confirming === extension.id || state.purging === extension.id}
                    usage={state.resources === undefined ? null : state.resources[extension.id]}
                    fresh={fresh === extension.id}
                    onInspect={() => setDetailId(extension.id)}
                  />
                ))}
              </PluginGroup>
              <PluginGroup
                heading="Available"
                count={available.length}
                testId="plugins-group-available"
              >
                {available.map((offer) => (
                  <AvailablePluginRow
                    key={offer.id}
                    offer={offer}
                    extensions={extensions}
                    onInspect={() => setDetailId(offer.id)}
                  />
                ))}
              </PluginGroup>
            </>
          )}
          {sources !== undefined && <SourcesPanel sources={sources} />}
          {profile !== undefined && views !== undefined && (
            <PluginProfilePanel profile={profile} views={views} installed={state.installed} />
          )}
        </>
      )}
    </div>
  );
}
