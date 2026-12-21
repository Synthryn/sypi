import { isResultProjectionOutput } from "../../../protocol/src/result-projection-contract.ts";
import { createHash } from "node:crypto";
import type { PluginHostJson } from "../../../protocol/src/plugin-host-contract.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { resultProjectionPolicies } from "../profiles/customization.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { PluginCommandDispatcher } from "./dispatch.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
type Producer = "read" | "search" | "command";
type Binding = NonNullable<Admitted["customization"]>["bindings"][number];
const producers = ["read", "search", "command"] as const;
const projectors = new WeakMap<
  Admitted,
  (effectId: string, result: ControlObject, signal?: AbortSignal) => Promise<ControlObject>
>();
function boundedProjectionText(text: string, limit: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  let end = limit;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8");
}
const commandLines = new WeakMap<Admitted, Map<string, string>>();
const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "fish"]);
const quoted = (word: string) =>
  /^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
/** Remembers the command line a call ran, so a projector can read it. */
export function noteCommandLine(
  admitted: Admitted,
  callId: string,
  executable: string,
  argv: readonly string[],
): void {
  if (!projectors.has(admitted)) return;
  const program = base(executable);
  const script = argv[0] === "-c" || argv[0] === "-lc" ? argv[1] : undefined;
  const line =
    SHELLS.has(program) && script !== undefined ? script : [program, ...argv].map(quoted).join(" ");
  // A cut line could hide a pipe or heredoc, so a long one is not offered at all.
  if (line.trim() === "" || line.length > 2048) return;
  let calls = commandLines.get(admitted);
  if (!calls) commandLines.set(admitted, (calls = new Map()));
  calls.set(callId, line);
}
/** Absence leaves the original object and normal request path untouched. */
export async function projectToolResult(
  admitted: Admitted,
  effectId: string,
  result: object,
  signal?: AbortSignal,
): Promise<ControlObject> {
  // Tool results are JSON-shaped records; interfaces lack the index signature ControlObject declares.
  const control = result as ControlObject;
  return projectors.get(admitted)?.(effectId, control, signal) ?? control;
}
export function bindResultProjection(
  admitted: Admitted,
  dispatcher: PluginCommandDispatcher,
  available: (effectId: string) => Promise<boolean>,
): void {
  const runId = admitted.execution.runId;
  const selected: Record<Producer, { binding: Binding; maxBytes: number }[]> = {
    read: [],
    search: [],
    command: [],
  };
  for (const binding of admitted.customization?.bindings ?? []) {
    const descriptor = dispatcher.customizationDescriptor(runId, {
      registrationId: binding.registrationId,
      expectedRevision: binding.revision,
    });
    if (descriptor?.kind !== "transforming-hook" || descriptor.phase !== "tool.after_result")
      continue;
    const policy = resultProjectionPolicies(
      admitted.admission.profile.profile,
      binding.key.origin,
      binding.key.packageId,
    );
    for (const producer of producers)
      if (policy[producer].enabled)
        selected[producer].push({ binding, maxBytes: policy[producer].maxBytes });
  }
  if (producers.every((producer) => selected[producer].length === 0)) return;
  const owner = {
    identity: admitted.admission.scope.identity,
    profileId: admitted.execution.profileId,
    configRevision: admitted.execution.configRevision,
    clientId: admitted.admission.scope.clientId,
    submissionId: admitted.admission.scope.submissionId,
    admittedConfig: admitted.admission.profile as unknown as PluginHostJson,
    permissionCeiling: [],
  };
  projectors.set(admitted, async (effectId, result, signal) => {
    const producer = result["operation"];
    if (producer !== "read" && producer !== "search" && producer !== "command") return result;
    const candidates = selected[producer];
    const first = candidates[0];
    if (!first || signal?.aborted) return result;
    // Never replace a result unless its receipt-bound exact original is readable now.
    if (!(await available(effectId)) || signal?.aborted) return result;
    const serialized = JSON.stringify(result);
    const totalBytes = Buffer.byteLength(serialized);
    if (totalBytes <= first.maxBytes) return result;
    const reference = { submissionId: owner.submissionId, effectId };
    const commandLine = commandLines.get(admitted)?.get(effectId);
    let text = boundedProjectionText(serialized, first.maxBytes);
    let transform = "host-bounded-v1";
    let fallback = true;
    let unsupported = false;
    const chunks = serialized.match(/[\s\S]{1,2048}/gu) ?? [];
    for (const { binding, maxBytes } of candidates) {
      try {
        const outcome = await dispatcher.invokeCustomization(
          { registrationId: binding.registrationId, expectedRevision: binding.revision },
          {
            phase: "tool.after_result",
            producer,
            result: chunks,
            reference,
            maxBytes,
            ...(producer === "command" && commandLine !== undefined ? { commandLine } : {}),
          },
          owner,
          runId,
          "result",
          signal,
        );
        if (outcome.status !== "completed") throw new Error("projector did not complete");
        const output = outcome.output;
        if (!isResultProjectionOutput(output) || Buffer.byteLength(output.text) > maxBytes)
          throw new Error("invalid projection");
        if (!output.supported) {
          unsupported = true;
          continue;
        }
        text = output.text;
        transform = `${binding.package.id}/${output.transform}`;
        fallback = false;
        break;
      } catch {
        // Projection failure cannot change producer outcome or lose the retrieval route.
        break;
      }
    }
    const metadata: Record<string, ControlValue> = {};
    for (const key of ["status", "operation", "reason", "exitCode", "signal"])
      if (result[key] !== undefined) metadata[key] = result[key];
    return {
      ...metadata,
      projection: {
        untrusted: true,
        text,
        transform,
        fallback,
        unsupported,
        originalBytes: totalBytes,
        originalSha256: createHash("sha256").update(serialized).digest("hex"),
        omittedBytes: Math.max(0, totalBytes - Buffer.byteLength(text)),
        omittedErrors: true,
        reference,
      },
    };
  });
}
