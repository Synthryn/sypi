import { Type } from "typebox";
import { withAuthorizedProjectWrites } from "@synthryn/sypi-coding-agent/extension-api";
import {
  astGrepInstallRemedy,
  installedOptionalAstGrep,
  installOptionalAstGrep,
} from "./optional-tool.js";

export const DEFAULT_CONFIG = Object.freeze({ sgTimeoutMs: 120000 });

function positiveInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

export function readAstEditConfig(ctx) {
  const settings = ctx.readScopedSettings("astEdit");
  if (settings === undefined || !positiveInteger(settings.sgTimeoutMs))
    return { ...DEFAULT_CONFIG };
  return { sgTimeoutMs: settings.sgTimeoutMs };
}

export function buildSgArgs(op, params) {
  const args = ["run", "--pattern", params.pattern];
  if (params.lang !== undefined) args.push("--lang", params.lang);
  if ((op === "preview" || op === "apply") && params.rewrite !== undefined) {
    args.push("--rewrite", params.rewrite);
  }
  if (op === "apply") args.push("--update-all");
  if (op === "search" || op === "apply") args.push("--json=stream");
  args.push("--color", "never");
  for (const glob of params.globs ?? []) args.push("--globs", glob);
  for (const path of params.paths ?? []) args.push(path);
  return args;
}

function readStart(range) {
  if (typeof range !== "object" || range === null) return { line: 1, column: 1 };
  const start = range.start;
  if (typeof start !== "object" || start === null) return { line: 1, column: 1 };
  return {
    line: typeof start.line === "number" ? start.line + 1 : 1,
    column: typeof start.column === "number" ? start.column + 1 : 1,
  };
}

function toMatch(value) {
  if (typeof value !== "object" || value === null) return undefined;
  if (typeof value.file !== "string" || typeof value.text !== "string") return undefined;
  const start = readStart(value.range);
  const match = {
    file: value.file,
    line: start.line,
    column: start.column,
    text: value.text.split("\n")[0] ?? value.text,
  };
  if (typeof value.replacement === "string") match.replacement = value.replacement;
  return match;
}

export function parseSgMatches(stdout) {
  const trimmed = stdout.trim();
  if (trimmed === "") return [];
  let values;
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) values = parsed;
    } catch {}
  }
  if (values === undefined) {
    values = trimmed.split("\n").flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  }
  return values.map(toMatch).filter((match) => match !== undefined);
}

// Only the launch-failure signals: a bare "not found" also matches ast-grep's
// own "rule not found" and "language not found", which would answer an ordinary
// tool error with "ast-grep is not installed - run /ast-edit install".
function missingBinary(result) {
  if (result.code === 127) return true;
  const text = result.stderr.toLowerCase();
  return result.code !== 0 && (text.includes("command not found") || text.includes("enoent"));
}

function ok(text, details) {
  return { content: [{ type: "text", text }], details };
}

function fail(text) {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

function authority(ctx) {
  return {
    resolveTrust: () => ({ projectRoot: ctx.cwd, projectTrusted: ctx.isProjectTrusted() }),
    authorize: (request) =>
      request.projectTrusted
        ? { outcome: "allow" }
        : {
            outcome: "reject",
            reason: "ast_edit apply requires a trusted project - trust it, then retry",
          },
  };
}

function renderSearch(matches) {
  if (matches.length === 0) return ok("no matches", { op: "search", matches: 0 });
  return ok(
    `${matches.length} match(es):\n${matches.map((match) => `${match.file}:${match.line}:${match.column}  ${match.text}`).join("\n")}`,
    { op: "search", matches: matches.length },
  );
}

function renderPreview(stdout) {
  const diff = stdout.trimEnd();
  if (diff === "")
    return ok("no changes — pattern did not match, nothing to rewrite", {
      op: "preview",
      matches: 0,
    });
  return ok(
    `${diff}\n\n(preview only — nothing was written. Run op:apply to write these changes.)`,
    { op: "preview" },
  );
}

function renderApply(matches) {
  if (matches.length === 0)
    return ok(
      "ast-grep applied with no reported rewrites — nothing changed. Verify with op:search.",
      { op: "apply", files: 0, matches: 0 },
    );
  const files = [...new Set(matches.map((match) => match.file))];
  return ok(
    `applied ${matches.length} rewrite(s) across ${files.length} file(s):\n${files.map((file) => `  ${file}`).join("\n")}`,
    { op: "apply", files: files.length, matches: matches.length },
  );
}

const parameters = Type.Object({
  op: Type.Union([Type.Literal("search"), Type.Literal("preview"), Type.Literal("apply")]),
  pattern: Type.String({ description: "ast-grep structural pattern" }),
  rewrite: Type.Optional(Type.String({ description: "replacement pattern for preview/apply" })),
  lang: Type.Optional(Type.String({ description: "language for pattern" })),
  paths: Type.Optional(Type.Array(Type.String({ description: "file or directory" }))),
  globs: Type.Optional(Type.Array(Type.String({ description: "ast-grep glob" }))),
});

export function buildAstEdit(deps) {
  return function registerAstEdit(api) {
    api.registerTool({
      name: "ast_edit",
      label: "AST Edit",
      description:
        "Structural search and rewrite via ast-grep. Preview before apply; apply requires a trusted project.",
      parameters,
      async execute(_toolCallId, params, signal, _onUpdate, ctx) {
        if ((params.op === "preview" || params.op === "apply") && params.rewrite === undefined) {
          return fail(`op:${params.op} requires a rewrite`);
        }
        let result;
        try {
          if (params.op === "apply") {
            const paths =
              params.paths === undefined || params.paths.length === 0 ? ["."] : params.paths;
            result = await withAuthorizedProjectWrites(
              paths,
              { authority: authority(ctx) },
              async (requests) =>
                deps.run(
                  buildSgArgs(params.op, {
                    ...params,
                    paths: requests.map((request) => request.canonicalPath),
                  }),
                  signal,
                  ctx,
                ),
            );
          } else {
            result = await deps.run(buildSgArgs(params.op, params), signal, ctx);
          }
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
        if (missingBinary(result)) return fail(astGrepInstallRemedy());
        if (result.code !== 0)
          return fail(`ast-grep exited ${result.code}: ${result.stderr.trim() || "(no stderr)"}`);
        if (params.op === "search") return renderSearch(parseSgMatches(result.stdout));
        if (params.op === "preview") return renderPreview(result.stdout);
        return renderApply(parseSgMatches(result.stdout));
      },
    });
  };
}

export function sgRunner(
  api,
  resolve = () => Promise.resolve(installedOptionalAstGrep() ?? "ast-grep"),
) {
  let binary;
  return async (args, signal, ctx) => {
    binary ??= resolve();
    const command = await binary;
    if (command === undefined) return { stdout: "", stderr: "ast-grep missing", code: 127 };
    try {
      const result = await api.exec(command, args, {
        ...(signal === undefined ? {} : { signal }),
        timeout: readAstEditConfig(ctx).sgTimeoutMs,
      });
      return { stdout: result.stdout, stderr: result.stderr, code: result.code };
    } catch (error) {
      return {
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        code: 127,
      };
    }
  };
}

export default function astEdit(api) {
  buildAstEdit({ run: sgRunner(api) })(api);
  api.registerCommand("ast-edit", {
    description: "Install the pinned optional ast-grep tool",
    async handler(args, ctx) {
      if (args.trim() !== "install") {
        ctx.ui.notify("ast-edit needs install - run /ast-edit install", "warning");
        return;
      }
      const accepted = await ctx.ui.confirm(
        "install optional ast-grep",
        "Download the pinned ast-grep binary for this platform into SyPi state? No download occurs unless you accept.",
      );
      const result = await installOptionalAstGrep({ accepted });
      ctx.ui.notify(result.message, result.ok ? "info" : "warning");
    },
  });
}
