/**
 * sypi-survey/store — where the computed survey lives.
 *
 * One plain JSON artifact per project, under
 * `~/.pi/agent/sypi/survey/<slug>/survey.json`. It is both the recompute
 * cache (keyed by git HEAD + manifest mtimes) and the readable artifact
 * other code consumes via `readSurvey(cwd)`.
 */
import { join } from "node:path";
import { projectDir } from "../../core/paths.ts";
import { readJsonState, writeJsonState } from "../../core/state.ts";
import { SURVEY_SCHEMA, type SurveyData } from "./survey.ts";

/** Per-project state dir: `~/.pi/agent/sypi/survey/<slug>/`. */
export function surveyDir(cwd: string): string {
  return projectDir("survey", cwd);
}

/** The computed survey artifact for `cwd`. */
export function surveyPath(cwd: string): string {
  return join(surveyDir(cwd), "survey.json");
}

/** The last computed survey for `cwd`, or undefined when none was written
 *  yet (a regenerable cache treats a corrupt file as a miss). */
export function readSurvey(cwd: string): SurveyData | undefined {
  return readJsonState(surveyPath(cwd), SURVEY_SCHEMA, undefined);
}

export function writeSurvey(cwd: string, data: SurveyData): void {
  writeJsonState(surveyPath(cwd), data);
}
