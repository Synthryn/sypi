var __rewriteRelativeImportExtension =
  (this && this.__rewriteRelativeImportExtension) ||
  function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
      return path.replace(
        /\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i,
        function (m, tsx, d, ext, cm) {
          return tsx
            ? preserveJsx
              ? ".jsx"
              : ".js"
            : d && (!ext || !cm)
              ? m
              : d + ext + "." + cm.toLowerCase() + "js";
        },
      );
    }
    return path;
  };
/**
 * sypi-memory/natives — package-owned native capability selection.
 *
 * The probes themselves come from the extension API (`probeSqliteVec`,
 * `probeOnnxRuntime`); the sqlite driver seam and the probe-once selection stay
 * package-owned because the host does not expose openSqlite/selectNative.
 * `selectNative` remembers the settled answer per process so every caller
 * chooses the same way, and `resetNativeSelections` forgets it for tests that
 * re-probe under changed conditions.
 */
import { existsSync } from "node:fs";
import { platform } from "node:os";
import { probeOnnxRuntime, probeSqliteVec } from "@synthryn/sypi-coding-agent/extension-api";
function message(error) {
  return error instanceof Error ? error.message : String(error);
}
/** Bun's driver returns plain objects already; the cast records that contract. */
function asRow(value) {
  return typeof value === "object" && value !== null ? value : undefined;
}
function wrapBun(db) {
  return {
    prepare(sql) {
      const statement = db.query(sql);
      return {
        run: (...params) => statement.run(...params),
        get: (...params) => asRow(statement.get(...params)),
        all: (...params) =>
          statement.all(...params).flatMap((row) => {
            const parsed = asRow(row);
            return parsed === undefined ? [] : [parsed];
          }),
      };
    },
    exec(sql) {
      db.run(sql);
    },
    loadExtension: (path) => db.loadExtension(path),
    close: () => db.close(),
  };
}
async function loadModule(specifier) {
  return import(__rewriteRelativeImportExtension(specifier));
}
/**
 * Open (or create) a database. `extensions` on the result says whether the
 * caller may load `vec0`; it is false rather than fatal when the platform
 * cannot, so a vector store degrades to a scan instead of refusing to start.
 */
export async function openSqlite(path) {
  const failures = [];
  let nodeSqlite;
  try {
    nodeSqlite = await loadModule(["node", "sqlite"].join(":"));
  } catch (error) {
    failures.push(`node:sqlite: ${message(error)}`);
  }
  if (nodeSqlite !== undefined) {
    return {
      db: new nodeSqlite.DatabaseSync(path, { allowExtension: true }),
      runtime: "node",
      extensions: true,
    };
  }
  let bunSqlite;
  try {
    bunSqlite = await loadModule(["bun", "sqlite"].join(":"));
  } catch (error) {
    failures.push(`bun:sqlite: ${message(error)}`);
  }
  if (bunSqlite !== undefined) {
    // macOS is the only platform whose stock library refuses extensions; the
    // host's vendored libsqlite3 remedy stays host-owned, so a macOS Bun host
    // degrades to the pure-JS store rather than crashing.
    return {
      db: wrapBun(new bunSqlite.Database(path)),
      runtime: "bun",
      extensions: platform() !== "darwin",
    };
  }
  throw new Error(`no SQLite driver in this runtime (${failures.join("; ")})`);
}
// ── native libraries and probes ─────────────────────────────────────
/**
 * Where sqlite-vec's `vec0` lives, through this package's own dependency. The
 * npm resolver's answer is checked on disk before it is trusted.
 */
export async function sqliteVecLibrary() {
  try {
    const mod = await import("sqlite-vec");
    const resolve = mod.getLoadablePath;
    if (typeof resolve !== "function") return undefined;
    const path = resolve();
    return existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
}
/** The declared fallbacks, keyed by the same ids the probes answer for. */
const FALLBACKS = {
  "sqlite-vec": {
    powers: "vector search over saved notes",
    fallbackEffect: "notes are searched in memory and are not kept between sessions",
  },
  onnxruntime: {
    powers: "on-device embeddings",
    fallbackEffect: "note capture and recall are off until an embedder is available",
  },
};
const PROBES = {
  "sqlite-vec": probeSqliteVec,
  onnxruntime: probeOnnxRuntime,
};
/** One line that states what happened and the next action. */
function degradationNotice(probe) {
  if (probe.status === "ok") return undefined;
  const fallback = FALLBACKS[probe.id];
  if (fallback === undefined) return undefined;
  return `natives: ${fallback.powers} unavailable - ${fallback.fallbackEffect}`;
}
const selections = new Map();
function runSelection(id, runProbe) {
  return (async () => {
    let probe;
    try {
      probe = await runProbe();
    } catch (error) {
      probe = { id, status: "failed", exercised: "the probe itself", detail: message(error) };
    }
    if (probe.status === "ok") return { probe, available: true };
    const notice = degradationNotice(probe);
    return notice === undefined ? { probe, available: false } : { probe, available: false, notice };
  })();
}
/**
 * Probe once per process and remember the answer, so every caller choosing
 * between the real path and the declared fallback chooses the same way. Never
 * rejects: a probe that itself blows up reads as `failed`, which selects the
 * fallback — the crash this seam exists to prevent.
 */
export function selectNative(id, runProbe = PROBES[id]) {
  if (PROBES[id] === undefined) throw new Error(`no native dependency is registered as '${id}'`);
  let selection = selections.get(id);
  if (selection === undefined) {
    selection = runSelection(id, runProbe ?? PROBES[id]);
    selections.set(id, selection);
  }
  return selection;
}
/** Forget remembered selections, so tests can re-probe under changed conditions. */
export function resetNativeSelections() {
  selections.clear();
}
