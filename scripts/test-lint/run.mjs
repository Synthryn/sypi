import { spawnSync } from "node:child_process";
import { dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const suffix = /\.(?:test|native-test)\.(?:tsx?|mjs)$/;
const ignored = new Set(["node_modules", ".git", ".cache", ".worktrees", "dist", "fixtures"]);
function discover(directory) {
  const result = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
    cwd: directory,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Git discovery failed: ${result.stderr}`);
  return [...new Set(result.stdout.split("\0"))]
    .filter(
      (path) =>
        suffix.test(path) &&
        !path.split("/").some((part) => part.startsWith(".") || ignored.has(part)),
    )
    .map((path) => resolve(directory, path));
}

try {
  const args = process.argv.slice(2);
  // Warning policy belongs to this separate lane, never to a caller's required lint flags.
  const paths = args.filter((arg) => arg !== "--deny-warnings");
  if (paths.some((path) => path.startsWith("-") || !suffix.test(path)))
    throw new Error("Expected literal *.test.ts/tsx/mjs or *.native-test.ts/tsx/mjs paths");
  const files = paths.length ? [...new Set(paths.map((path) => resolve(path)))] : discover(root);
  if (!files.length) throw new Error("No test files selected");
  const result = spawnSync(
    process.execPath,
    [
      resolve(root, "node_modules/oxlint/bin/oxlint"),
      "--config",
      resolve(root, "scripts/test-lint/config.json"),
      "--disable-nested-config",
      "--threads",
      "1",
      "--format",
      "json",
      ...files,
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.signal) throw new Error(`Oxlint terminated by ${result.signal}`);
  let output;
  try {
    output = JSON.parse(result.stdout);
  } catch {
    throw new Error(`Invalid Oxlint output (exit ${result.status}): ${result.stdout}`);
  }
  const counts = new Map();
  for (const diagnostic of output.diagnostics) {
    const rule = diagnostic.code ?? "tool-error";
    const line = diagnostic.labels?.[0]?.span?.line ?? 1;
    console.log(
      `${relative(root, resolve(root, diagnostic.filename))}:${line} ${rule} ${diagnostic.message}`,
    );
    counts.set(rule, (counts.get(rule) ?? 0) + 1);
  }
  console.log(
    `Test-quality: ${output.number_of_files} files, ${output.diagnostics.length} findings. ${[...counts].map(([rule, count]) => `${rule}=${count}`).join(", ")}`,
  );
  if (output.number_of_files !== files.length)
    throw new Error(`Oxlint linted ${output.number_of_files} files; requested ${files.length}`);
  // Oxlint exits non-zero for error findings; parser/plugin/config failures must never pass either.
  if (
    result.status !== 0 ||
    output.diagnostics.some((diagnostic) => diagnostic.severity === "error")
  )
    process.exitCode = result.status || 1;
} catch (error) {
  console.error(`Test-quality tool failure: ${error.message}`);
  process.exitCode = 1;
}
