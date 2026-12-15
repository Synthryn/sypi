import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, Card, Notice, Row, SectionHeader, Segmented, testIdKey } from "../../ui/index.ts";
import { describeName, describeSelector } from "./describe.ts";
import { defaultPackages, type Grants } from "./model.ts";

/**
 * What a scheduled or heartbeat run may do with nobody there: read only, or act on the permissions
 * the person picks here ahead of time. Only the person's own client can change it.
 */
export function UnattendedCard({ grants }: { readonly grants: Grants }): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.grants;
  const { unattended, view, status } = useStore(grants.state, (s) => s);
  if (status !== "ready") return null;
  const preApproved = unattended.mode === "pre-approved";
  // The listed packages plus the suggested ones not yet listed, each one switch away.
  const listedPackages = unattended.packages ?? [];
  const packages = [...new Set([...listedPackages, ...defaultPackages(labels)])];
  const active = (view?.grants ?? []).filter((grant) => grant.status === "active");
  return (
    <Card compact>
      <SectionHeader title={labels.unattendedTitle} />
      <span className="text-subtle break-words">{labels.unattendedIntro}</span>
      <Segmented
        sunk
        label={labels.unattendedTitle}
        value={unattended.mode}
        segments={[
          { id: "read-only", label: labels.unattendedReadOnly },
          { id: "pre-approved", label: labels.unattendedPreApproved },
        ]}
        onChange={(id) => void grants.setMode(id === "pre-approved" ? id : "read-only")}
      />
      {preApproved && <Notice tone="warning">{labels.unattendedWarning}</Notice>}
      {preApproved && (
        <span className="text-ink">
          {active.length === 0 ? labels.unattendedNoGrants : labels.unattendedPick}
        </span>
      )}
      {preApproved && (
        <div className="flex flex-col">
          <span className="text-ink">{labels.unattendedPackagesTitle}</span>
          {packages.map((key) => {
            const allowed = listedPackages.includes(key);
            const name = key.slice(key.lastIndexOf("/") + 1);
            return (
              <Row key={key} wrap gap={1}>
                <span className="text-ink break-words flex-1 min-w-0">{name}</span>
                <Button
                  size="compact"
                  variant="secondary"
                  label={fill(
                    allowed ? labels.unattendedPackageRemove : labels.unattendedPackageAllow,
                    { package: name },
                  )}
                  onPress={() => void grants.togglePackage(key)}
                />
              </Row>
            );
          })}
        </div>
      )}
      {preApproved &&
        active.map((grant) => {
          const listed = unattended.grantIds.includes(grant.id);
          return (
            <div key={grant.id} className="flex flex-col">
              <span className="text-ink break-words">
                {describeSelector(grant.selector, labels)}
              </span>
              <Row wrap gap={1}>
                <Button
                  size="compact"
                  variant="secondary"
                  testId={`grants-${listed ? "stop" : "allow"}-${testIdKey(describeSelector(grant.selector, labels))}`}
                  label={fill(listed ? labels.unattendedRemove : labels.unattendedAllow, {
                    name: describeName(grant.selector),
                    id: grant.id,
                  })}
                  onPress={() => void grants.toggleApproved(grant)}
                />
              </Row>
            </div>
          );
        })}
    </Card>
  );
}
