import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../../text/template.ts";
import { Chip, SectionHeader } from "../../ui/surfaces.tsx";
import type { SourceListing, Sources } from "./sources.ts";
import { ReadingSheet } from "../reading-sheet.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { Button } from "../../ui/button.tsx";
import { Row } from "../../ui/layout.tsx";
import { Field } from "../../ui/fields.tsx";

/** Everything a source lists. One under review is kept with Add, once all of it was shown. */
function ListingSheet({
  sources,
  listing,
  keep,
}: {
  readonly sources: Sources;
  readonly listing: SourceListing;
  readonly keep: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.extensionSources;
  const error = useStore(sources.state, (s) => s.error);
  const gate = useGrantGate(JSON.stringify(listing));
  return (
    <ReadingSheet
      closeTestId="sources-close"
      label={text.heading}
      title={text.heading}
      width={config.extensions.reviewWidth}
      onClose={sources.cancel}
      {...(error === undefined
        ? {}
        : { pinned: <span className="text-danger break-words">{error}</span> })}
      footer={
        <>
          <Button
            testId="sources-cancel"
            variant="cancel"
            autoFocus={!keep}
            label={text.cancelLabel}
            onPress={sources.cancel}
          />
          {keep && (
            <GrantButton
              testId="sources-add"
              autoFocus
              rest={gate.rest}
              label={text.addLabel}
              onPress={() => gate.allow(sources.add)}
            />
          )}
        </>
      }
    >
      <GrantText gate={gate} className={theme.spacing[config.density].gap}>
        <span className="break-words">
          {fill(text.summary, {
            url: listing.url,
            count: listing.entries.length,
            revision: listing.revision,
          })}
        </span>
        {listing.entries.map((entry) => (
          <div key={`${entry.archiveUrl} ${entry.id}@${entry.version}`} className="flex flex-col">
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
      </GrantText>
    </ReadingSheet>
  );
}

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
      {pending?.status === "failed" && (
        <div className="flex flex-row">
          <Button
            size="compact"
            testId="sources-cancel"
            label={text.cancelLabel}
            onPress={sources.cancel}
          />
        </div>
      )}
      {listing !== undefined && (
        <ListingSheet sources={sources} listing={listing} keep={pending?.keep === true} />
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
