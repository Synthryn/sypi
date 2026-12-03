import type { ReactElement } from "react";
import type { McpProjectCandidate } from "../../../../../packages/runtime/src/mcp/project-file.ts";
import { fill } from "../../text/template.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, Heading, Row } from "../extensions/kit.tsx";
import type { ProjectFile } from "./project-file.ts";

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
  return (
    <Card>
      <Row>
        <span className="text-ink">{candidate.name}</span>
        <span className={candidate.state === "approved" ? "text-success" : "text-warning"}>
          {stateText}
        </span>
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
      {candidate.reason !== undefined && (
        <span className="text-warning break-words">{candidate.reason}</span>
      )}
      {line(fill(labels.candidateDigest, { digest: candidate.digest.slice(0, DIGEST_SHOWN) }))}
      {(candidate.state === "pending" || candidate.state === "changed") && (
        <>
          {line(candidate.url === undefined ? labels.approveNote : labels.approveNoteRemote)}
          <Row>
            <Btn
              accent
              disabled={busy}
              testId={`mcp-approve-${candidate.id}`}
              label={labels.approveLabel}
              onClick={onApprove}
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
    <div className="flex flex-col">
      <Heading>{labels.projectFileHeading}</Heading>
      {error !== undefined && <span className="text-danger break-words">{error}</span>}
      {view === undefined ? (
        status === "loading" && <span className="text-subtle">{labels.projectFileLoading}</span>
      ) : view.mode === "off" ? (
        <span className="text-subtle break-words">{labels.projectFileOff}</span>
      ) : view.error !== undefined ? (
        <span className="text-danger break-words">
          {fill(labels.projectFileError, { file: view.file, error: view.error })}
        </span>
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
