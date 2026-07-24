/**
 * jardopi-survey/store — where the computed survey lives (L3/L10).
 *
 * One plain JSON artifact per project, under
 * `~/.pi/agent/jardopi/survey/<slug>/survey.json` — never the user's repo. It
 * is both the recompute cache (keyed by git HEAD + manifest mtimes) and the
 * readable artifact other code consumes: `readSurvey(cwd)` is the whole
 * reader API, so a consumer takes a plain function rather than importing this
 * extension's internals.
 */
import { join } from "node:path";
import { projectDir, readJsonState, writeJsonState } from "../../core/index.ts";
import { SURVEY_SCHEMA, type SurveyData } from "./survey.ts";

/** Per-project state dir: `~/.pi/agent/jardopi/survey/<slug>/`. */
export function surveyDir(cwd: string): string {
  return projectDir("survey", cwd);
}

/** The computed survey artifact for `cwd`. */
export function surveyPath(cwd: string): string {
  return join(surveyDir(cwd), "survey.json");
}

/**
 * The last computed survey for `cwd`, or undefined when none was written yet
 * (or the file is unreadable — a regenerable cache treats corruption as a miss).
 */
export function readSurvey(cwd: string): SurveyData | undefined {
  return readJsonState(surveyPath(cwd), SURVEY_SCHEMA, undefined);
}

export function writeSurvey(cwd: string, data: SurveyData): void {
  writeJsonState(surveyPath(cwd), data);
}
