import { useState, type ReactElement } from "react";
import { useRenderContext, type DirectLayoutEvent, type KeyboardEvent } from "sytui";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Rounded } from "../../ui/rounded.tsx";
import { Icon } from "../../ui/icon.tsx";
import { ListRow, SearchField } from "../../ui/list.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { fill } from "../../text/template.ts";
import type { ModelEntry } from "../../runtime/models.ts";
import { windowOf } from "../library/order.ts";
import { searchItems } from "./search.ts";
import type { Login } from "./login.ts";

/** Rows of the done screen around the list, a first guess until the list has been laid out. */
const CHROME_ROWS = 20;

/**
 * The models a new key listed, filtered as one types. Arrows move the highlight and Enter starts on
 * the highlighted model; a long list shows a page at a time with a row that loads the next page.
 */
function ListedModels({
  login,
  listed,
  picked,
}: {
  readonly login: Login;
  readonly listed: readonly ModelEntry[];
  readonly picked: string | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.models;
  const metrics = useMetrics();
  const { rows: screen } = useRenderContext().viewport;
  const rowRows = metrics.touch ? metrics.buttonRows : 1;
  const [room, setRoom] = useState(screen - CHROME_ROWS);
  const fit = Math.max(3, Math.floor(room / rowRows));
  // A page leaves its last row for the one that loads the next page.
  const page = fit - 1;
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(() =>
    Math.max(
      0,
      listed.findIndex((m) => m.key === picked),
    ),
  );
  const [pages, setPages] = useState(1);
  const found = searchItems(
    listed.map((model) => ({ id: model.key, label: model.name, keywords: model.model })),
    query,
  ).flatMap((item) => listed.find((model) => model.key === item.id) ?? []);
  const shown = found.slice(0, Math.max(pages * page, at + 1));
  const more = found.length - shown.length;
  // The "more" row is the last one the arrows reach.
  const count = shown.length + (more > 0 ? 1 : 0);
  const here = Math.min(at, Math.max(0, count - 1));
  const [first, end] = windowOf(Array<number>(count).fill(rowRows), here, fit * rowRows);
  const choose = (index: number): void => {
    setAt(index);
    const model = shown[index];
    if (model === undefined) setPages(Math.ceil(shown.length / page) + 1);
    else void login.useListed(model.key);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.modifiers.length > 0) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step !== 0) {
      event.preventDefault();
      setAt(Math.min(Math.max(here + step, 0), Math.max(0, count - 1)));
    } else if (event.key === "Enter" && count > 0) {
      event.preventDefault();
      choose(here);
    }
  };
  return (
    <div className="flex flex-col flex-1 min-h-0 gap-1">
      <SearchField
        label={text.startModelLabel}
        placeholder={text.modelListPlaceholder}
        value={query}
        autoFocus
        testId="login-listed-search"
        onChange={(next) => {
          setQuery(next);
          setAt(0);
        }}
        onKeyDown={onKeyDown}
      />
      <div
        data-testid="login-listed"
        className="flex flex-col flex-1 min-h-0 overflow-hidden"
        onLayoutChange={({ rect }: DirectLayoutEvent) => setRoom(rect.height)}
      >
        {found.length === 0 && <span className="px-2 text-subtle">{text.emptyLabel}</span>}
        {Array.from({ length: end - first }, (_, offset) => {
          const index = first + offset;
          const model = shown[index];
          if (model === undefined)
            return (
              <ListRow
                key="more"
                testId="login-listed-more"
                title={fill(text.startModelMore, { n: Math.min(more, page), left: more })}
                icon="more"
                dense
                tabStop={false}
                selected={index === here}
                onPress={() => choose(index)}
              />
            );
          return (
            <ListRow
              key={model.key}
              testId={`login-listed-${model.model}`}
              title={model.name}
              leading={
                picked === model.key ? <Icon name="success" className="text-success" /> : null
              }
              accessory={
                model.name === model.model ? null : (
                  <span className={`shrink-0 truncate ${theme.typography.footnote}`}>
                    {model.model}
                  </span>
                )
              }
              dense
              tabStop={false}
              selected={index === here}
              onPress={() => choose(index)}
            />
          );
        })}
      </div>
    </div>
  );
}

/** A finished sign-in: its confirmation and the models a new key listed, to start on one. */
export function LoginDone({
  login,
  message,
}: {
  readonly login: Login;
  readonly message: string;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.models;
  const { gap } = theme.spacing[config.density];
  const listed = useStore(login.state, (s) => s.listed);
  const picked = useStore(login.state, (s) => s.picked);
  const narrowed = useStore(login.state, (s) => s.narrowed);
  return (
    <div className={`flex flex-col flex-1 min-h-0 items-center ${gap}`}>
      <Rounded
        fill="bg-success-soft"
        radius="rounded-card"
        pad=""
        cellPad=""
        frame="w-[10ch]"
        className="flex flex-row items-center justify-center"
        style={{ height: "3rem" }}
      >
        <Icon name="success" className={`text-success ${theme.typography.title}`} />
      </Rounded>
      <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
        {message}
      </span>
      {listed.length > 0 && (
        <div className="flex flex-col flex-1 min-h-0 self-stretch">
          <span className={theme.typography.footnote}>{text.startModelLabel}</span>
          {narrowed !== undefined && (
            <span data-testid="login-narrowed" className={theme.typography.footnote}>
              {narrowed}
            </span>
          )}
          <ListedModels login={login} listed={listed} picked={picked} />
        </div>
      )}
      <div className={`flex flex-row shrink-0 ${gap}`}>
        <Button
          testId="login-continue"
          label={text.continueButton}
          variant="primary"
          iconOnly={false}
          autoFocus={listed.length === 0}
          onPress={() => login.proceed()}
        />
      </div>
    </div>
  );
}
