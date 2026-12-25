// Conventional Commits; the project no longer tracks work in tickets.
const CONVENTIONAL =
  /^(feat|fix|refactor|perf|test|docs|build|ci|chore|style|revert)(\([a-z0-9][a-z0-9./-]*\))?!?: \S/u;

/** Returns why a commit subject is rejected, or undefined when it is valid. */
export function subjectProblem(subject) {
  if (!CONVENTIONAL.test(subject)) {
    return "subject must be a Conventional Commit: <type>(<scope>): <summary>";
  }
  if ([...subject].length > 72) return "subject must be 72 characters or fewer";
  return undefined;
}
