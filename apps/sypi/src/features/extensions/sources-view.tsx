import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { Chip, Card, SectionHeader } from "../../ui/surfaces.tsx";
import type { Sources } from "./sources.ts";
import { Button } from "../../ui/button.tsx";
import { Row } from "../../ui/layout.tsx";
import { Field } from "../../ui/fields.tsx";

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
      <SectionHeader title={text.heading} />
      {error !== undefined && <span className="text-danger break-words">{error}</span>}
      {notice !== undefined && <span className="text-success break-words">{notice}</span>}
      <Row wrap>
        <Field
          testId="sources-field"
          placeholder={text.placeholder}
          reserve={text.reviewLabel.length + 8}
          value={draft}
          onChange={sources.setDraft}
          onSubmit={() => void sources.review()}
        />
        <Button
          testId="sources-review"
          label={text.reviewLabel}
          onPress={() => void sources.review()}
        />
      </Row>
      {pending?.status === "fetching" && (
        <span className="text-subtle">{fill(text.fetching, { url: pending.url })}</span>
      )}
      {pending !== undefined && pending.status !== "fetching" && (
        <Card compact>
          {listing !== undefined && (
            <>
              <span className="break-words">
                {fill(text.summary, {
                  url: listing.url,
                  count: listing.entries.length,
                  revision: listing.revision,
                })}
              </span>
              {listing.entries.slice(0, text.shown).map((entry) => (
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
              {listing.entries.length > text.shown && (
                <span className="text-subtle">
                  {fill(text.more, { count: listing.entries.length - text.shown })}
                </span>
              )}
            </>
          )}
          <Row wrap>
            {pending.keep && pending.status === "ready" && (
              <Button
                size="compact"
                testId="sources-add"
                variant="primary"
                label={text.addLabel}
                onPress={sources.add}
              />
            )}
            <Button
              size="compact"
              testId="sources-cancel"
              label={text.cancelLabel}
              onPress={sources.cancel}
            />
          </Row>
        </Card>
      )}
      {text.list.length === 0 && <span className="text-subtle">{text.empty}</span>}
      {text.list.map((url) => (
        <Row key={url} wrap>
          <Chip text={url} />
          <div className="flex-1" />
          <Button
            size="compact"
            testId="sources-browse"
            label={text.browseLabel}
            onPress={() => void sources.browse(url)}
          />
          <Button
            size="compact"
            testId="sources-remove"
            label={text.removeLabel}
            onPress={() => sources.remove(url)}
          />
        </Row>
      ))}
    </>
  );
}
