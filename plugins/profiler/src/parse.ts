import { cpuProfile, heapProfile, isCpuProfile, isHeapProfile } from "./parse-v8.ts";
import { pprof } from "./parse-pprof.ts";
import { collapsed, isPerfScript, isSampleReport, perfScript, sampleReport } from "./parse-text.ts";
import { ProfileError, type Profile } from "./model.ts";

export interface ParseOptions {
  /** Keep V8's `(idle)` time, and the time of threads waiting in a `sample` report, in the totals. */
  readonly idle: boolean;
  /** How long one sample of a collapsed or perf profile stood for, when known. */
  readonly sampleUs?: number | undefined;
}

/** A profile file's format from its content: V8 JSON, pprof, `sample` report, perf script or collapsed stacks. */
export function parseProfile(bytes: Uint8Array, options: ParseOptions): Profile {
  if (bytes.length === 0) throw new ProfileError("The profile file is empty.");
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return pprof(bytes);
  const text = new TextDecoder().decode(bytes);
  if (text.trimStart().startsWith("{")) {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new ProfileError("The profile file is not valid JSON.");
    }
    if (isCpuProfile(data)) return cpuProfile(data, options.idle);
    if (isHeapProfile(data)) return heapProfile(data);
    throw new ProfileError("The JSON is neither a V8 CPU profile nor a heap profile.");
  }
  if (isSampleReport(text)) return sampleReport(text, options.idle);
  if (isPerfScript(text)) return perfScript(text, options.sampleUs);
  try {
    return collapsed(text, options.sampleUs);
  } catch (error) {
    if (bytes[0] !== 0x0a) throw error;
    return pprof(bytes);
  }
}
