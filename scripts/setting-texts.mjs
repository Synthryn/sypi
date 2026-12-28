// Takes the setting descriptions out of the client's JavaScript: a string literal in a settings
// domain that is one of the registry's descriptions, or part of one, becomes a token, and the wording goes to an
// asset that `config/setting-text.ts` reads when a description is first asked for.
import { createHash } from "node:crypto";
import { posix, sep } from "node:path";

/** Shorter words cost as much as their token. */
const SHORTEST = 30;

/** The value of a literal, a template without holes, or `+` between them. */
function constant(node) {
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : undefined;
  if (node.type === "TemplateLiteral")
    return node.expressions.length === 0 ? node.quasis[0].value.cooked : undefined;
  if (node.type !== "BinaryExpression" || node.operator !== "+") return undefined;
  const left = constant(node.left);
  const right = left === undefined ? undefined : constant(node.right);
  return right === undefined ? undefined : left + right;
}

export function settingTexts(definitions) {
  // A word that is also part of a default, a label or a choice stays where it is: it is not only
  // wording, and only the description reads tokens back.
  const kept = definitions
    .flatMap((d) => [d.id, d.default, d.ui.label, d.ui.group, ...Object.values(d.labels ?? {})])
    .filter((word) => typeof word === "string")
    .join("\n");
  const descriptions = definitions.map((d) => d.description).join("\n");
  /** A helper may add a sentence to what it is given, so a part of a description counts too. */
  const wording = (value) =>
    value !== undefined &&
    value.length >= SHORTEST &&
    !kept.includes(value) &&
    descriptions.includes(value);
  /** Keys whose words are read as they are. */
  const plain = new Set(["default", "expect"]);
  const table = {};
  return {
    name: "setting-texts",
    transform(code, id) {
      const path = id.split(sep).join("/");
      if (!path.includes("/apps/sypi/src/config/domains/")) return null;
      const found = [];
      const walk = (node) => {
        if (Array.isArray(node)) return node.forEach(walk);
        if (typeof node?.type !== "string") return;
        if (node.type === "Property" && plain.has(node.key.name)) return;
        const value = constant(node);
        if (!wording(value)) return Object.values(node).forEach(walk);
        const key = createHash("sha256").update(value).digest("hex").slice(0, 8);
        if ((table[key] ??= value) !== value) throw new Error(`setting texts collide on ${key}`);
        found.push({ start: node.start, end: node.end, token: `\u0000${key}\u0000` });
      };
      walk(this.parse(code, { lang: "ts" }));
      let out = code;
      for (const { start, end, token } of found.toSorted((a, b) => b.start - a.start))
        out = out.slice(0, start) + JSON.stringify(token) + out.slice(end);
      return found.length === 0 ? null : { code: out };
    },
    // Written beside the chunk that reads it, wherever the bundler put that.
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        const reader = chunk.moduleIds?.some((id) =>
          id.split(sep).join("/").endsWith("/apps/sypi/src/config/setting-text.ts"),
        );
        if (reader !== true) continue;
        this.emitFile({
          type: "asset",
          fileName: posix.join(posix.dirname(chunk.fileName), "setting-texts.json"),
          source: JSON.stringify(table),
        });
      }
    },
  };
}
