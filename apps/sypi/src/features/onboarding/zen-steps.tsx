import { useEffect, useState, type ReactElement } from "react";
import type { ProviderEntry } from "../../runtime/models.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { methodLabel } from "../models/login-sources.ts";
import { CATALOGS } from "./catalogs-row.tsx";
import type { OnboardingPage } from "./page.ts";
import {
  moveKey,
  useSearch,
  useZenKeys,
  ZenChoices,
  ZenLine,
  ZenPara,
  type ZenItem,
} from "./zen-parts.tsx";

/** The theme step: a live preview over a filtered list; ←→ change the filter, `/` searches. */
export function ZenTheme({
  page,
  current,
}: {
  readonly page: OnboardingPage;
  readonly current: string | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.onboarding.text;
  const ascii = config.appearance.ascii;
  const schemes = (text["zenSchemes"] ?? "").split(",");
  const [scheme, setScheme] = useState(0);
  const search = useSearch(text["zenThemeSearch"] ?? "");
  const all = page.themeColumns().flat();
  const needle = search.query.trim().toLowerCase();
  const kind = scheme === 1 ? "dark" : scheme === 2 ? "light" : undefined;
  const filtered = (by: string | undefined): typeof all =>
    all.filter(
      (item) =>
        (by === undefined || item.scheme === by) &&
        `${item.name} ${item.id}`.toLowerCase().includes(needle),
    );
  const list = filtered(kind);
  const at = Math.max(
    0,
    list.findIndex((item) => item.id === current),
  );
  const pickAt = (index: number): void => {
    const item = list[index];
    if (item !== undefined) page.selectTheme(item.id);
  };
  // Choosing dark or light also switches to a theme of that kind, so the filter visibly does something.
  const chooseScheme = (index: number): void => {
    setScheme(index);
    const by = index === 1 ? "dark" : index === 2 ? "light" : undefined;
    const first = filtered(by)[0];
    if (by !== undefined && first !== undefined && theme.scheme !== by) page.selectTheme(first.id);
  };
  useZenKeys((event) => {
    const moved = moveKey(event, at, list.length);
    if (moved !== undefined) {
      pickAt(moved);
      return true;
    }
    if (!search.active && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      const step = event.key === "ArrowRight" ? 1 : -1;
      chooseScheme((scheme + step + schemes.length) % schemes.length);
      return true;
    }
    return search.keys(event);
  });
  const c = theme.colors;
  const swatch = ascii ? "## " : "\u2588\u2588 ";
  const mark = ascii ? "" : "\u25b8 ";
  const items: ZenItem[] = list.map((item) => ({
    key: item.id,
    label: item.name,
    sub: item.scheme,
    on: item.id === current,
  }));
  return (
    <>
      <ZenLine>
        <span className="text-subtle">{`${mark}${text["zenPreviewRead"] ?? ""} `}</span>
        <span>src/checkout.ts</span>
        <span className="text-subtle-low">{"  48 lines"}</span>
      </ZenLine>
      <ZenLine>
        <span>{text["zenPreviewText"]}</span>
      </ZenLine>
      <ZenLine>
        <span className="text-subtle">{`${mark}${text["zenPreviewWrite"] ?? ""} `}</span>
        <span>src/checkout.ts</span>
        <span className="text-success">{"  +3"}</span>
        <span className="text-danger">{" -1"}</span>
      </ZenLine>
      <ZenLine>
        {[c.canvas, c.surface, c.accent, c.success, c.warning, c.danger].map((color, index) => (
          <span key={index} style={{ color }}>
            {swatch}
          </span>
        ))}
      </ZenLine>
      <div className="flex flex-row">
        <span className="whitespace-pre text-subtle">
          {`   ${schemes.map((name, index) => (index === scheme ? `[${name}]` : ` ${name} `)).join(" ")}`}
        </span>
        {search.view}
      </div>
      <span> </span>
      {items.length > 0 ? (
        <ZenChoices items={items} at={at} onPress={pickAt} />
      ) : (
        <ZenPara as="muted">{fill(text["zenNoMatch"] ?? "", { query: search.query })}</ZenPara>
      )}
    </>
  );
}

/** A provider row, or the Sign in row under an open one. */
type Row = ZenItem & { readonly entry: ProviderEntry; readonly child?: boolean };

/** The provider step: a row per provider; Space opens it and its Sign in row starts the sign-in. */
export function ZenProvider({
  page,
  action,
  signedIn,
  modelChosen,
}: {
  readonly page: OnboardingPage;
  readonly action: string;
  readonly signedIn: string | undefined;
  readonly modelChosen: string | undefined;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const ascii = config.appearance.ascii;
  const [entries, setEntries] = useState<readonly ProviderEntry[]>([]);
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [at, setAt] = useState(0);
  const search = useSearch(text["zenProviderSearch"] ?? "");
  useEffect(() => {
    let live = true;
    void page.providers().then((found) => live && setEntries(found));
    return () => {
      live = false;
    };
  }, [page]);
  const needle = search.query.trim().toLowerCase();
  const rows = entries
    .filter((entry) => `${entry.label} ${entry.id}`.toLowerCase().includes(needle))
    .flatMap((entry): Row[] => {
      const key = `${entry.id}-${entry.method ?? ""}`;
      const shut = ascii ? ">" : "\u25b8";
      const wide = ascii ? "v" : "\u25be";
      const head: Row = {
        key,
        label: `${open === key ? wide : shut} ${entry.label}`,
        sub: methodLabel(entry, config.models),
        plain: true,
        entry,
      };
      return open === key
        ? [
            head,
            {
              key: `${key}:in`,
              label: text["providerButton"] ?? "",
              plain: true,
              indent: 3,
              entry,
              child: true,
            },
          ]
        : [head];
    });
  const go = (index: number): void => {
    const row = rows[index];
    if (row === undefined) return;
    if (row.child === true) void page.act(action, row.entry.id);
    else setOpen(open === row.key ? undefined : row.key);
  };
  useZenKeys((event) => {
    const moved = moveKey(event, at, rows.length);
    if (moved !== undefined) {
      setAt(moved);
      return true;
    }
    if (event.key === " " || event.key === "Space") {
      go(at);
      return true;
    }
    if (event.key === "c" && !search.active) {
      page.toggleCatalogs();
      return true;
    }
    return search.keys(event);
  });
  const on = CATALOGS.filter((source) => config.models.sources.includes(source)).length;
  const box = ascii
    ? on === CATALOGS.length
      ? "[x]"
      : "[ ]"
    : (text[on === CATALOGS.length ? "zenBoxOn" : "zenBoxOff"] ?? "");
  const note = signedIn ?? text["zenNothingYet"] ?? "";
  return (
    <>
      <ZenPara as="muted">{text["providerBody"] ?? ""}</ZenPara>
      <span> </span>
      <div className="flex flex-row">
        <span
          className={`whitespace-pre ${signedIn === undefined ? "text-subtle" : "text-success"}`}
        >
          {`   ${note}`}
        </span>
        {search.view}
      </div>
      {modelChosen !== undefined && (
        <ZenPara as="muted">{fill(text["modelChosenTitle"] ?? "", { model: modelChosen })}</ZenPara>
      )}
      <span
        className={`whitespace-pre ${on > 0 ? "text-accent" : "text-subtle"}`}
        onPointerDown={() => page.toggleCatalogs()}
      >
        {`   ${fill(text["zenCatalogs"] ?? "", { box })}`}
      </span>
      <span> </span>
      {rows.length > 0 ? (
        <ZenChoices items={rows} at={at} onPress={(index) => (setAt(index), go(index))} />
      ) : (
        <ZenPara as="muted">{fill(text["zenNoMatch"] ?? "", { query: search.query })}</ZenPara>
      )}
      <span> </span>
      <ZenPara as="muted">{text["catalogsBody"] ?? ""}</ZenPara>
    </>
  );
}
