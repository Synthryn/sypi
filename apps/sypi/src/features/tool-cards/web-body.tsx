import { LongMarkdown } from "../../ui/long-text-view.tsx";
import { useState, type ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useCopy } from "./copy.ts";
import { slug, str, type Call } from "./model.ts";
import { formatSize, parseFetch, parseSearch, type SearchHit } from "./web-model.ts";

/** The address as a button: pressing it copies it and says so. `shown` false leaves only the copy label. */
function CopyUrl({ url, shown }: { readonly url: string; readonly shown: boolean }) {
  const { config, theme } = useEnvironment();
  const copy = useCopy();
  const [done, setDone] = useState(false);
  const { gap } = theme.spacing[config.density];
  return (
    <button
      data-testid={"web-copy-url"}
      className={`flex flex-row ${gap}`}
      onClick={() => {
        copy(url, ({ kind }) => setDone(kind === "copied"));
      }}
    >
      {shown && <span className="flex-1 min-w-0 text-primary break-words">{url}</span>}
      <span className={`${theme.typography.chrome} ${done ? "text-success" : "text-subtle"}`}>
        {done ? config.search.copiedLabel : config.search.copyLabel}
      </span>
    </button>
  );
}

function Hit({ hit, index }: { readonly hit: SearchHit; readonly index: number }): ReactElement {
  const { config, theme } = useEnvironment();
  const s = config.search;
  const { gap } = theme.spacing[config.density];
  const snippet = hit.text.split("\n").slice(0, s.snippetLines).join("\n");
  return (
    <div className="flex flex-col">
      <div className={`flex flex-row ${gap}`}>
        {s.numbered && <span className="text-subtle">{`${index + 1}.`}</span>}
        <span className={`flex-1 min-w-0 truncate ${theme.typography.strong} text-ink`}>
          {hit.title === "" ? hit.url : hit.title}
        </span>
        {s.showEngine && hit.engine !== "" && (
          <span className={`${theme.typography.chrome} text-subtle`}>{hit.engine}</span>
        )}
      </div>
      <CopyUrl url={hit.url} shown={s.showUrl} />
      {s.snippetLines > 0 && snippet !== "" && <p className="text-subtle break-words">{snippet}</p>}
    </div>
  );
}

function SearchBody({ output }: { readonly output: string }): ReactElement | null {
  const { config } = useEnvironment();
  const s = config.search;
  const parsed = parseSearch(output);
  if (parsed === undefined) return null;
  const shown = parsed.hits.slice(0, s.maxResults);
  const left = parsed.hits.length - shown.length;
  return (
    <div className="flex flex-col">
      <span className="text-subtle">
        {s.resultsLabel.replace("{n}", String(parsed.hits.length))}
      </span>
      {shown.map((hit, index) => (
        <Hit key={`${index}:${hit.url}`} hit={hit} index={index} />
      ))}
      {left > 0 && <span className="text-subtle">{s.moreLabel.replace("{n}", String(left))}</span>}
      {parsed.truncated && <span className="text-warning">{s.truncatedLabel}</span>}
    </div>
  );
}

interface WebBodyProps {
  readonly client: ClientStore;
  readonly sessionId: string;
  readonly cardId: string;
  readonly call: Call;
  readonly output: string;
}

function FetchBody({ client, sessionId, cardId, call, output }: WebBodyProps): ReactElement | null {
  const { config, theme } = useEnvironment();
  const s = config.search;
  const all = useStore(
    client,
    (state) => `${cardId}:all` in selectSessionUi(state, sessionId).expanded,
  );
  const parsed = parseFetch(output, str(call.args, "url") || call.text);
  if (parsed === undefined) return null;
  const lines = parsed.text.split("\n");
  const hidden = Math.max(0, lines.length - s.fetchPreviewRows);
  const preview = (all ? lines : lines.slice(0, s.fetchPreviewRows)).join("\n");
  const range =
    parsed.page === undefined
      ? ""
      : [
          s.fetchPageLabel
            .replace("{from}", String(parsed.page.from))
            .replace("{to}", String(parsed.page.to))
            .replace("{total}", String(parsed.page.total)),
          parsed.page.next === undefined
            ? ""
            : s.fetchNextLabel.replace("{next}", String(parsed.page.next)),
        ]
          .filter((part) => part !== "")
          .join(", ");
  const meta = s.fetchMetaLabel
    .replace("{type}", parsed.contentType)
    .replace("{size}", formatSize(new TextEncoder().encode(parsed.text).length));
  return (
    <div className="flex flex-col">
      <CopyUrl url={parsed.url} shown={s.fetchShowUrl} />
      <span className="text-subtle">
        {[
          parsed.status === undefined
            ? ""
            : s.fetchStatusLabel.replace("{status}", String(parsed.status)),
          meta,
          range,
        ]
          .filter((part) => part !== "")
          .join(" | ")}
      </span>
      {s.fetchMarkdown ? (
        <LongMarkdown source={preview} streaming={false} />
      ) : (
        <p className="text-ink break-words">{preview}</p>
      )}
      {hidden > 0 && (
        <button
          data-testid={"web-more"}
          className={`${theme.typography.chrome} text-primary`}
          onClick={() => client.toggleExpanded(sessionId, `${cardId}:all`)}
        >
          {all ? s.fetchLessLabel : s.fetchMoreLabel.replace("{n}", String(hidden))}
        </button>
      )}
      {parsed.truncated && <span className="text-warning">{s.fetchTruncatedLabel}</span>}
    </div>
  );
}

const kindOfWeb = (call: Call): "search" | "fetch" | undefined => {
  const name = slug(call.name);
  return /search/u.test(name) ? "search" : /fetch|^browser-read$/u.test(name) ? "fetch" : undefined;
};

/** Whether `output` is the result of the web search or fetch tool, so `WebBody` can draw it (an error message is not). */
export function hasWebResult(call: Call, output: string): boolean {
  const kind = kindOfWeb(call);
  return kind === "search"
    ? parseSearch(output) !== undefined
    : kind === "fetch" && parseFetch(output, "") !== undefined;
}

/** The body of `web.search` and `web.fetch` results. */
export function WebBody(props: WebBodyProps): ReactElement | null {
  return kindOfWeb(props.call) === "search" ? (
    <SearchBody output={props.output} />
  ) : (
    <FetchBody {...props} />
  );
}
