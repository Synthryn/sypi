import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Segmented } from "../../ui/list.tsx";
import { fill } from "../../text/template.ts";
import { Btn, Card, Row } from "../extensions/kit.tsx";
import { describeSelector } from "./describe.ts";
import type { Grants } from "./model.ts";

/**
 * What a scheduled or heartbeat run may do with nobody there: read only, or act on the grants the
 * person picks here ahead of time. Only the person's own client can change it.
 */
export function UnattendedCard({ grants }: { readonly grants: Grants }): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.grants;
  const { unattended, view, status } = useStore(grants.state, (s) => s);
  if (status !== "ready") return null;
  const preApproved = unattended.mode === "pre-approved";
  const active = (view?.grants ?? []).filter((grant) => grant.status === "active");
  return (
    <Card heading={labels.unattendedTitle} spaced>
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
      {preApproved && <span className="text-warning break-words">{labels.unattendedWarning}</span>}
      {preApproved && (
        <span className="text-ink">
          {active.length === 0 ? labels.unattendedNoGrants : labels.unattendedPick}
        </span>
      )}
      {preApproved &&
        active.map((grant) => {
          const listed = unattended.grantIds.includes(grant.id);
          return (
            <div key={grant.id} className="flex flex-col">
              <span className="text-ink break-words">
                {describeSelector(grant.selector, labels)}
              </span>
              <Row>
                <Btn
                  accent={!listed}
                  label={fill(listed ? labels.unattendedRemove : labels.unattendedAllow, {
                    id: grant.id,
                  })}
                  onClick={() => void grants.toggleApproved(grant)}
                />
              </Row>
            </div>
          );
        })}
    </Card>
  );
}
