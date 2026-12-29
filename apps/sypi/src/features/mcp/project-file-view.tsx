import type { ReactElement } from "react";
import type { McpProjectCandidate } from "../../../../../packages/runtime/src/mcp/project-file.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Badge, Button, Card, Loading, Notice, Row, gapY } from "../../ui/index.ts";
import type { ProjectFile } from "./project-file.ts";
import { SectionHeader } from "../../ui/surfaces.tsx";

const DIGEST_SHOWN = 12;

const line = (text: string): ReactElement => (
  <span className="text-subtle break-words">{text}</span>
);

function Candidate({
  candidate,
  busy,
  onApprove,
}: {
  readonly candidate: McpProjectCandidate;
  readonly busy: boolean;
  readonly onApprove: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.mcp;
  const stateText = {
    pending: labels.candidatePending,
    approved: labels.candidateApproved,
    changed: labels.candidateChanged,
    rejected: labels.candidateRejected,
  }[candidate.state];
  const stateTone =
    candidate.state === "approved"
      ? "success"
      : candidate.state === "rejected"
        ? "danger"
        : "warning";
  return (
    <Card className={gapY(1)}>
      <Row wrap gap={1}>
        <span className="text-ink">{candidate.name}</span>
        <Badge tone={stateTone}>{stateText}</Badge>
      </Row>
      {candidate.command !== undefined &&
        line(
          fill(labels.candidateRuns, {
            command: [candidate.command, ...(candidate.argv ?? [])].join(" "),
          }),
        )}
      {candidate.url !== undefined &&
        line(fill(labels.candidateAddress, { address: candidate.url }))}
      {candidate.resolvedCommand !== undefined &&
        line(fill(labels.candidateResolved, { program: candidate.resolvedCommand }))}
      {candidate.droppedEnvValues.length > 0 &&
        line(fill(labels.candidateEnvDropped, { names: candidate.droppedEnvValues.join(", ") }))}
      {candidate.droppedHeaders.length > 0 &&
        line(fill(labels.candidateHeadersDropped, { names: candidate.droppedHeaders.join(", ") }))}
      {candidate.reason !== undefined && <Notice tone="warning">{candidate.reason}</Notice>}
      {line(fill(labels.candidateDigest, { digest: candidate.digest.slice(0, DIGEST_SHOWN) }))}
      {(candidate.state === "pending" || candidate.state === "changed") && (
        <>
          {line(candidate.url === undefined ? labels.approveNote : labels.approveNoteRemote)}
          <Row wrap gap={1}>
            <Button
              size="compact"
              variant="primary"
              disabled={busy}
              testId={`mcp-approve-${candidate.id}`}
              label={labels.approveLabel}
              onPress={onApprove}
            />
          </Row>
        </>
      )}
    </Card>
  );
}

/** The servers the workspace's `.mcp.json` lists; approving binds to the digest shown. */
export function ProjectFileList({
  projectFile,
}: {
  readonly projectFile: ProjectFile;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.mcp;
  const { status, view, error, approving } = useStore(projectFile.state, (s) => s);
  return (
    <div className={`flex flex-col ${gapY(1)}`}>
      <SectionHeader title={labels.projectFileHeading} />
      {error !== undefined && <Notice tone="danger">{error}</Notice>}
      {view === undefined ? (
        status === "loading" && <Loading label={labels.projectFileLoading} />
      ) : view.mode === "off" ? (
        <Notice tone="info">{labels.projectFileOff}</Notice>
      ) : view.error !== undefined ? (
        <Notice tone="danger">
          {fill(labels.projectFileError, { file: view.file, error: view.error })}
        </Notice>
      ) : view.candidates.length === 0 ? (
        <span className="text-subtle">{fill(labels.projectFileNone, { file: view.file })}</span>
      ) : (
        view.candidates.map((candidate) => (
          <Candidate
            key={candidate.id}
            candidate={candidate}
            busy={approving !== undefined}
            onApprove={() => void projectFile.approve(candidate.id, candidate.digest)}
          />
        ))
      )}
    </div>
  );
}
