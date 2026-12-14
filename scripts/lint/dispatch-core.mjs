// An oxlint rule: a saved rate-limit reset is never spent by an internal path. `client.account.spendReset`
// refuses a call that re-enters `dispatchCore` with the fifth argument `true`, so every call that is not
// the client socket path must pass that literal. Aliasing or passing `dispatchCore` on would hide calls.
// Enabled for packages/runtime/src in .oxlintrc.json, with the definition files and the socket path off.

/** `dispatchCore`, `x.dispatchCore` or `x["dispatchCore"]`. */
function isNamed(node) {
  if (node?.type === "Identifier") return node.name === "dispatchCore";
  if (node?.type !== "MemberExpression") return false;
  return node.computed
    ? node.property.type === "Literal" && node.property.value === "dispatchCore"
    : node.property.name === "dispatchCore";
}

const MESSAGE = {
  unmarked:
    "dispatchCore must be the client socket path or a re-entry passing literal `true` as its fifth argument.",
  alias: "dispatchCore must be called directly: do not alias, rename or pass it on.",
};

export default {
  meta: { name: "dispatch-core" },
  rules: {
    "marked-reentry": {
      create(context) {
        const report = (node, messageId) => context.report({ node, message: MESSAGE[messageId] });
        return {
          CallExpression(node) {
            if (!isNamed(node.callee)) return;
            const marker = node.arguments[4];
            if (!(marker?.type === "Literal" && marker.value === true)) report(node, "unmarked");
          },
          MemberExpression(node) {
            if (
              isNamed(node) &&
              !(node.parent.type === "CallExpression" && node.parent.callee === node)
            )
              report(node, "alias");
          },
          Property(node) {
            if (node.computed || node.shorthand || !isNamed(node.key)) return;
            // `{ dispatchCore: go }` renames it on destructuring or stores it in an object.
            report(node, "alias");
          },
          Identifier(node) {
            if (node.name !== "dispatchCore") return;
            const { parent } = node;
            if (parent.type === "CallExpression" && parent.callee === node) return;
            if (parent.type === "MemberExpression" && parent.property === node && !parent.computed)
              return;
            // Destructuring `{ dispatchCore }` keeps the name, so its calls are still checked.
            if (parent.type === "Property" && !parent.computed) {
              if (parent.key === node) return;
              if (parent.parent.type === "ObjectPattern" && parent.key.name === "dispatchCore")
                return;
            }
            report(node, "alias");
          },
        };
      },
    },
  },
};
