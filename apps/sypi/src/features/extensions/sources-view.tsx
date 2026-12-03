import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { Chip } from "../../ui/surfaces.tsx";
import { Btn, Card, Field, Heading, Row } from "./kit.tsx";
import type { Sources } from "./sources.ts";

const SHOWN = 12;

/**
 * Catalog sources: a field for `owner/repo` or the address of a JSON index, the review of what a
 * typed source lists (it is kept only after Add), the kept sources and the packages one offers.
 * Listed packages are community and unsigned, and installing one is still the package review.
 */
export function SourcesPanel({ sources }: { readonly sources: Sources }): ReactElement {
  const { config } = useEnvironment();
  const text = config.extensionSources;
  const { draft, pending, error, notice } = useStore(sources.state, (s) => s);
  const listing = pending?.listing;
  return (
    <>
      <Heading>{text.heading}</Heading>
      {error !== undefined && <span className="text-danger break-words">{error}</span>}
      {notice !== undefined && <span className="text-success break-words">{notice}</span>}
      <Row>
        <Field
          testId="sources-field"
          placeholder={text.placeholder}
          reserve={text.reviewLabel.length + 8}
          value={draft}
          onChange={sources.setDraft}
          onSubmit={() => void sources.review()}
        />
        <Btn
          testId="sources-review"
          label={text.reviewLabel}
          onClick={() => void sources.review()}
        />
      </Row>
      {pending?.status === "fetching" && (
        <span className="text-subtle">{fill(text.fetching, { url: pending.url })}</span>
      )}
      {pending !== undefined && pending.status !== "fetching" && (
        <Card>
          {listing !== undefined && (
            <>
              <span className="break-words">
                {fill(text.summary, {
                  url: listing.url,
                  count: listing.entries.length,
                  revision: listing.revision,
                })}
              </span>
              {listing.entries.slice(0, SHOWN).map((entry) => (
                <div key={`${entry.id}@${entry.version}`} className="flex flex-col">
                  <span className="break-words">
                    {fill(text.entry, {
                      id: entry.id,
                      version: entry.version,
                      description: entry.description,
                    })}
                  </span>
                  <span className="text-subtle break-words">
                    {fill(text.archive, { url: entry.archiveUrl })}
                  </span>
                </div>
              ))}
              {listing.entries.length > SHOWN && (
                <span className="text-subtle">
                  {fill(text.more, { count: listing.entries.length - SHOWN })}
                </span>
              )}
            </>
          )}
          <Row>
            {pending.keep && pending.status === "ready" && (
              <Btn testId="sources-add" accent label={text.addLabel} onClick={sources.add} />
            )}
            <Btn testId="sources-cancel" label={text.cancelLabel} onClick={sources.cancel} />
          </Row>
        </Card>
      )}
      {text.list.length === 0 && <span className="text-subtle">{text.empty}</span>}
      {text.list.map((url) => (
        <Row key={url}>
          <Chip text={url} />
          <div className="flex-1" />
          <Btn
            testId="sources-browse"
            label={text.browseLabel}
            onClick={() => void sources.browse(url)}
          />
          <Btn
            testId="sources-remove"
            label={text.removeLabel}
            onClick={() => sources.remove(url)}
          />
        </Row>
      ))}
    </>
  );
}
