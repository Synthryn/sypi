import type { ReactElement } from "react";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { Card, Notice, Row, SectionHeader, Segmented, testIdKey } from "../../ui/index.ts";
import { describeName, describeScope, describeSelector } from "./describe.ts";
import { defaultPackages, preApprovedPackages, type Grants } from "./model.ts";

/** One thing a run with nobody there may use: allowed once all of its words were shown, stopped at once. */
function Choice({
  words,
  listed,
  label,
  testId,
  onToggle,
}: {
  readonly words: string;
  readonly listed: boolean;
  readonly label: string;
  readonly testId?: string;
  readonly onToggle: () => void;
}): ReactElement {
  const gate = useGrantGate(words);
  return (
    <div className="flex flex-col">
      <GrantText gate={gate}>
        <span className="text-ink break-words">{showForApproval(words)}</span>
      </GrantText>
      <Row wrap gap={1}>
        <GrantButton
          size="compact"
          variant="secondary"
          rest={!listed && gate.rest}
          label={label}
          {...(testId === undefined ? {} : { testId })}
          onPress={() => (listed ? onToggle() : gate.allow(onToggle))}
        />
      </Row>
    </div>
  );
}

/**
 * What a scheduled or heartbeat run may do with nobody there: read only, or act on the permissions
 * the person picks here ahead of time. Only the person's own client can change it.
 */
export function UnattendedCard({ grants }: { readonly grants: Grants }): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.grants;
  const { unattended, view, status } = useStore(grants.state, (s) => s);
  const preApproved = unattended.mode === "pre-approved";
  const active = (view?.grants ?? [])
    .filter((grant) => grant.status === "active")
    .map((grant) => ({
      grant,
      selector: describeSelector(grant.selector, labels),
      words: `${describeSelector(grant.selector, labels)} (${describeScope(grant, labels)})`,
      listed: unattended.grantIds.includes(grant.id),
    }));
  // What pre-approved puts in force at once: the warning, and what was picked before.
  const starters = preApprovedPackages(unattended, labels);
  const picked = [...new Set(active.filter(({ listed }) => listed).map(({ words }) => words))];
  const gate = useGrantGate(JSON.stringify([labels.unattendedWarning, starters, picked]));
  if (status !== "ready") return null;
  const warning = <Notice tone="warning">{labels.unattendedWarning}</Notice>;
  // The listed packages plus the suggested ones not yet listed, each one switch away.
  const listedPackages = unattended.packages ?? [];
  const packages = [...new Set([...listedPackages, ...defaultPackages(labels)])];
  return (
    <Card compact>
      <SectionHeader title={labels.unattendedTitle} />
      <span className="text-subtle break-words">{labels.unattendedIntro}</span>
      {preApproved ? (
        warning
      ) : (
        <GrantText gate={gate}>
          {warning}
          {[
            { heading: labels.unattendedPackagesTitle, lines: starters },
            { heading: labels.unattendedPick, lines: picked },
          ].map(({ heading, lines }) =>
            lines.length === 0 ? null : (
              <div key={heading} className="flex flex-col">
                <span className="text-ink break-words">{heading}</span>
                {lines.map((line) => (
                  <span key={line} className="text-ink break-words">
                    {showForApproval(line)}
                  </span>
                ))}
              </div>
            ),
          )}
        </GrantText>
      )}
      <Segmented
        sunk
        label={labels.unattendedTitle}
        value={unattended.mode}
        segments={[
          { id: "read-only", label: labels.unattendedReadOnly },
          {
            id: "pre-approved",
            label:
              !preApproved && gate.rest
                ? config.pluginViews.showRest
                : labels.unattendedPreApproved,
          },
        ]}
        onChange={(id) =>
          id === "pre-approved"
            ? gate.allow(() => void grants.setMode(id))
            : void grants.setMode("read-only")
        }
      />
      {preApproved && (
        <span className="text-ink break-words">
          {active.length === 0 ? labels.unattendedNoGrants : labels.unattendedPick}
        </span>
      )}
      {preApproved &&
        active.map(({ grant, selector, words, listed }) => (
          <Choice
            key={grant.id}
            words={words}
            listed={listed}
            testId={`grants-${listed ? "stop" : "allow"}-${testIdKey(selector)}`}
            label={fill(listed ? labels.unattendedRemove : labels.unattendedAllow, {
              name: describeName(grant.selector),
              id: grant.id,
            })}
            onToggle={() => void grants.toggleApproved(grant)}
          />
        ))}
      {preApproved && packages.length > 0 && (
        <span className="text-ink break-words">{labels.unattendedPackagesTitle}</span>
      )}
      {preApproved &&
        packages.map((key) => {
          const listed = listedPackages.includes(key);
          return (
            <Choice
              key={key}
              words={key}
              listed={listed}
              label={fill(listed ? labels.unattendedPackageRemove : labels.unattendedPackageAllow, {
                package: key.slice(key.lastIndexOf("/") + 1),
              })}
              onToggle={() => void grants.togglePackage(key)}
            />
          );
        })}
    </Card>
  );
}
