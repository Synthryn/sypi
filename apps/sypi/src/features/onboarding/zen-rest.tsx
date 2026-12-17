import { useEffect, type ReactElement } from "react";
import { sendableKeys } from "../../actions/legacy-keys.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { chordLabel } from "../cheatsheet/model.ts";
import { useEnhancedKeys } from "../environment/host.ts";
import { capabilitiesForPlugins } from "../extensions/capabilities.ts";
import { rowsOf, type Flow } from "./flow.ts";
import { itemsUnder, PROJECT_FOLDER } from "./import-tree.ts";
import { ImportPreview } from "./bodies.tsx";
import type { OnboardingPage } from "./page.ts";
import { permissionLines } from "./permission-lines.ts";
import { CATALOGS } from "./catalogs-row.tsx";
import { ZenChoices, ZenPara, ZenStack, type ZenItem } from "./zen-parts.tsx";

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The plugins step: the bundles as radio rows, then what the one under the cursor holds and may do. */
export function ZenBundles({ page }: { readonly page: OnboardingPage }): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const ascii = config.appearance.ascii;
  const state = useStore(page.bundles.state, (s) => s);
  const here = state.bundles[state.cursor];
  const chosen = state.bundles.filter((bundle) => state.chosen.includes(bundle.id));
  const shown = chosen.length > 0 ? chosen : here === undefined ? [] : [here];
  const plugins = [...new Set(shown.flatMap((bundle) => bundle.plugins))];
  const wanted = plugins.join("\n");
  useEffect(() => {
    void page.bundles.learn(wanted === "" ? [] : wanted.split("\n"));
  }, [page, wanted]);
  const caps = capabilitiesForPlugins(
    plugins,
    state.knownCapabilities,
    state.unreadable,
    config.extensions,
  );
  const items: ZenItem[] = state.bundles.map((bundle) => ({
    key: bundle.id,
    label: bundle.title,
    sub: bundle.id === "own" ? bundle.description : plural(bundle.plugins.length, "plugin"),
    on: state.chosen.includes(bundle.id),
  }));
  return (
    <>
      <ZenPara as="muted">{text["bundlesBody"] ?? ""}</ZenPara>
      <span> </span>
      <ZenChoices
        items={items}
        at={state.cursor}
        onPress={(index) => {
          page.bundles.move(index - state.cursor);
          page.bundles.toggleCursor();
        }}
      />
      <span> </span>
      {here !== undefined && <ZenPara as="muted">{here.description}</ZenPara>}
      <ZenPara>{plugins.length > 0 ? plugins.join(", ") : (text["zenNoPlugins"] ?? "")}</ZenPara>
      <span> </span>
      <ZenPara bold>{text["zenCaps"] ?? ""}</ZenPara>
      {caps.length === 0 && <ZenPara as="muted">{text["zenCapsNone"] ?? ""}</ZenPara>}
      {caps.map((cap) => (
        <div key={cap.id} className="flex flex-col">
          <ZenPara as={cap.care ? "warning" : "ink"}>
            {`${cap.care ? (ascii ? "!" : "\u2691") : ascii ? "*" : "\u2022"} ${cap.title}${cap.care ? ` ${text["zenCare"] ?? ""}` : ""}`}
          </ZenPara>
          <ZenPara as="muted" indent={5}>
            {cap.detail}
          </ZenPara>
        </div>
      ))}
    </>
  );
}

/** The import step: what other tools left, as check rows under their folders. */
export function ZenImport({
  page,
  flow,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  if (flow.preview !== undefined) return <ImportPreview page={page} flow={flow} />;
  if (flow.found === undefined)
    return (
      <ZenPara center as="muted">
        {text["importScanning"] ?? ""}
      </ZenPara>
    );
  const rows = rowsOf(flow, config.onboarding.foundRows);
  if (rows.length === 0)
    return (
      <ZenPara center as="muted">
        {text["importNoneFound"] ?? ""}
      </ZenPara>
    );
  const every = (items: readonly { readonly id: string; readonly blocked?: string }[]): boolean => {
    const takeable = items.filter((item) => item.blocked === undefined);
    return takeable.length > 0 && takeable.every((item) => flow.picked.includes(item.id));
  };
  const items: ZenItem[] = rows.map((row, index): ZenItem => {
    const key = `${index}`;
    if (row.kind === "all")
      return {
        key,
        label: text["importEverything"] ?? "",
        sub: `${row.items.length}`,
        on: every(row.items),
      };
    if (row.kind === "folder") {
      const all = itemsUnder(row.folder);
      return {
        key,
        label: row.folder.key === PROJECT_FOLDER ? (text["importProject"] ?? "") : row.folder.label,
        sub: `${all.length}`,
        indent: row.depth * 2,
        on: every(all),
        box: true,
      };
    }
    if (row.kind === "item")
      return {
        key,
        label: row.item.label,
        sub: row.item.blocked ?? text[`importKind${row.item.kind}`] ?? row.item.kind,
        indent: row.depth * 2,
        on: flow.picked.includes(row.item.id),
        disabled: row.item.blocked !== undefined,
      };
    return {
      key,
      label: fill(text["importLoadMore"] ?? "", { count: row.left }),
      indent: row.depth * 2,
      plain: true,
    };
  });
  const count = flow.picked.length;
  return (
    <>
      <ZenPara center as="muted">
        {text["importBody"] ?? ""}
      </ZenPara>
      <span> </span>
      <div className="flex flex-col">
        <ZenChoices
          items={items}
          multi
          at={flow.cursor}
          onPress={(index) => {
            const row = rows[index];
            if (row?.kind === "folder") page.openRow(index);
            else if (row?.kind === "more") page.loadMore(index);
            else page.togglePick(index);
          }}
        />
      </div>
      <span> </span>
      <ZenPara center as="muted">
        {count > 0
          ? fill(text["zenImportCount"] ?? "", { count: plural(count, "item") })
          : (text["zenImportNone"] ?? "")}
      </ZenPara>
    </>
  );
}

/** The permissions step: the presets, then what runs freely, what asks and what never runs. */
export function ZenGrants({
  page,
  flow,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const { on } = useStore(page.tools.state, (s) => s);
  const rows = page.permRows();
  const items: ZenItem[] = rows.map((row, index): ZenItem => {
    const key = `${index}`;
    if (row.kind === "preset")
      return {
        key,
        label: text[`starter${row.starter}Label`] ?? row.starter,
        sub: text[`starter${row.starter}Risk`] ?? "",
        on: flow.created?.offer.starter === row.starter,
      };
    if (row.kind === "customize") return { key, label: text["grantsCustomize"] ?? "", plain: true };
    return { key, label: row.tool, on: on.includes(row.tool), box: true, indent: 3 };
  });
  const granted = flow.grants ?? [];
  const selectors =
    flow.confirmed || flow.created === undefined
      ? granted.map((grant) => grant.selector)
      : flow.created.offer.selectors;
  const lines = permissionLines(selectors, on, {
    inPath: text["grantsInFolder"] ?? "",
    elsewhere: text["grantsElsewhere"] ?? "",
    otherCommands: text["grantsOtherCommands"] ?? "",
  });
  const list = (found: readonly string[]): string =>
    found.length === 0 ? (text["grantsNothing"] ?? "") : found.join(", ");
  return (
    <>
      <ZenPara center as="muted">
        {text["grantsBody"] ?? ""}
      </ZenPara>
      <span> </span>
      {flow.created === undefined && (
        <>
          <ZenPara center as="muted">
            {text["grantsNoStarter"] ?? ""}
          </ZenPara>
          <span> </span>
        </>
      )}
      <ZenChoices
        items={items}
        at={flow.permCursor}
        onPress={(index) => void page.choosePerm(index)}
      />
      <span> </span>
      {flow.created !== undefined && !flow.confirmed && (
        <ZenPara center as="warning">
          {fill(text["grantsRisk"] ?? "", { risk: flow.created.offer.risk })}
        </ZenPara>
      )}
      <ZenStack
        rows={[
          [text["zenGrantFree"] ?? "", list(lines.free), "success"],
          [text["zenGrantAsks"] ?? "", list(lines.asks), "warning"],
          [text["zenGrantNever"] ?? "", list(lines.never), "danger"],
        ]}
      />
    </>
  );
}

/** The last step: what was chosen, then the keys worth knowing. */
export function ZenDone({
  page,
  flow,
  current,
  signedIn,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
  readonly current: string;
  readonly signedIn: string | undefined;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const enhanced = useEnhancedKeys();
  const bundles = useStore(page.bundles.state, (s) => s);
  const plugins = bundles.bundles
    .filter((bundle) => bundles.chosen.includes(bundle.id))
    .map((bundle) => bundle.title);
  const starter = flow.created?.offer.starter;
  const catalogs = CATALOGS.some((source) => config.models.sources.includes(source));
  const keys = page
    .keyGroups()
    .flatMap((group) => group.actions)
    .flatMap((action) => {
      const key = sendableKeys(action.keys, enhanced)[0];
      return key === undefined ? [] : [`${action.title} ${chordLabel(key)}`];
    });
  return (
    <>
      <ZenPara center as="muted">
        {text["doneBody"] ?? ""}
      </ZenPara>
      <span> </span>
      <ZenStack
        rows={[
          [
            text["zenSumTheme"] ?? "",
            page
              .themeColumns()
              .flat()
              .find((theme) => theme.id === current)?.name ?? current,
          ],
          [text["zenSumProviders"] ?? "", signedIn ?? text["zenNoProviders"] ?? ""],
          [
            text["zenSumCatalogs"] ?? "",
            catalogs ? (text["zenCatalogsOn"] ?? "") : (text["zenOff"] ?? ""),
          ],
          [
            text["zenSumPlugins"] ?? "",
            plugins.length > 0 ? plugins.join(", ") : (text["zenDefaults"] ?? ""),
          ],
          [
            text["zenSumImport"] ?? "",
            flow.picked.length > 0
              ? plural(flow.picked.length, "item")
              : (text["zenNothing"] ?? ""),
          ],
          [
            text["zenSumPermissions"] ?? "",
            starter === undefined
              ? (text["zenNothing"] ?? "")
              : (text[`starter${starter}Label`] ?? starter),
          ],
        ]}
      />
      <ZenPara center as="muted">
        {keys.join(text["zenKeysJoin"] ?? "  ")}
      </ZenPara>
    </>
  );
}
