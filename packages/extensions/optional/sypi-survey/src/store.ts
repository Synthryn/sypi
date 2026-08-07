/**
 * sypi-survey/store — where the computed survey lives.
 *
 * One plain JSON artifact per project, under
 * `~/.sypi/survey/<slug>/survey.json`. It is both the recompute
 * cache (keyed by git HEAD + manifest mtimes) and the readable artifact
 * other code consumes via `readSurvey(cwd)`.
 */
import { join } from "node:path";
import {
  projectStateDir,
  readAtomicStateObject,
  updateAtomicStateObject,
} from "@synthryn/sypi-coding-agent/extension-api";
import { Check } from "typebox/value";
import { SURVEY_SCHEMA, type SurveyData } from "./survey.ts";

/** Per-project state dir: `~/.sypi/survey/<slug>/`. */
export function surveyDir(cwd: string): string {
  return projectStateDir("survey", cwd);
}

/** The computed survey artifact for `cwd`. */
export function surveyPath(cwd: string): string {
  return join(surveyDir(cwd), "survey.json");
}

/** The last computed survey for `cwd`, or undefined when none was written
 *  yet (a regenerable cache treats a corrupt file as a miss). */
export function readSurvey(cwd: string): SurveyData | undefined {
  try {
    const value = readAtomicStateObject(surveyPath(cwd));
    return value !== undefined && Check(SURVEY_SCHEMA, value) ? (value as SurveyData) : undefined;
  } catch {
    return undefined;
  }
}

export function writeSurvey(cwd: string, data: SurveyData): void {
  updateAtomicStateObject(surveyPath(cwd), () => data);
}
