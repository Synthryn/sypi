import { dirname, resolve } from "node:path";

const equality = new Set([
  "toBe",
  "toEqual",
  "toStrictEqual",
  "equal",
  "strictEqual",
  "deepEqual",
  "deepStrictEqual",
]);
const functions = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"]);
const testSuffix = /\.(?:native-test|test)\.(?:ts|mjs)$/;

function name(node) {
  if (node?.type === "Identifier") return node.name;
  if (node?.type === "MemberExpression" && !node.computed) {
    const base = name(node.object);
    return base && `${base}.${node.property.name}`;
  }
  return undefined;
}

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (typeof node.type !== "string") return;
  if (visit(node) === false) return;
  for (const key of Object.keys(node)) {
    if (!["parent", "loc", "range", "tokens", "comments"].includes(key)) walk(node[key], visit);
  }
}

function unwrap(node) {
  while (
    [
      "ChainExpression",
      "TSAsExpression",
      "TSSatisfiesExpression",
      "TSTypeAssertion",
      "TSNonNullExpression",
    ].includes(node?.type)
  )
    node = node.expression;
  return node;
}

function initializer(source, node) {
  if (node?.type !== "Identifier") return undefined;
  let scope = source.getScope(node);
  while (scope) {
    const variable = scope.set.get(node.name);
    if (variable)
      return variable.defs.find((def) => def.node.type === "VariableDeclarator")?.node.init;
    scope = scope.upper;
  }
  return undefined;
}

function assertion(node, asserts) {
  if (node.type !== "CallExpression") return undefined;
  const callee = name(node.callee);
  const root =
    callee &&
    [...asserts.keys()].find(
      (candidate) => callee === candidate || callee.startsWith(`${candidate}.`),
    );
  if (root) {
    const canonical = asserts.get(root) + callee.slice(root.length);
    const matcher = canonical === "assert.strict" ? "assert" : canonical.split(".").at(-1);
    return {
      actual: unwrap(node.arguments[0]),
      expected: node.arguments[1],
      matcher,
      truthy: ["assert", "ok", "helper"].includes(matcher),
      negated: false,
    };
  }
  const member = node.callee;
  if (member.type !== "MemberExpression" || member.computed) return undefined;
  let subject = member.object;
  let negated = false;
  while (
    subject.type === "MemberExpression" &&
    !subject.computed &&
    ["not", "resolves", "rejects"].includes(subject.property.name)
  ) {
    if (subject.property.name === "not") negated = !negated;
    subject = subject.object;
  }
  if (
    subject.type !== "CallExpression" ||
    !["expect", "expect.soft"].includes(name(subject.callee))
  )
    return undefined;
  return {
    actual: unwrap(subject.arguments[0]),
    expected: node.arguments[0],
    matcher: member.property.name,
    truthy: false,
    negated,
  };
}

function assertsTrue(a) {
  return (
    !a.negated &&
    (a.truthy ||
      a.matcher === "toBeTruthy" ||
      (["toBe", "toEqual", "toStrictEqual", "equal", "strictEqual"].includes(a.matcher) &&
        a.expected?.type === "Literal" &&
        a.expected.value === true))
  );
}

function setup(context) {
  const source = context.sourceCode;
  const options = context.options[0] ?? {};
  const asserts = new Map([
    ["assert", "assert"],
    ...(options.assertionFunctionNames ?? []).map((entry) => [entry, "helper"]),
  ]);
  // Import aliases for both the default callable and named node:assert functions.
  for (const statement of source.ast.body) {
    if (
      statement.type !== "ImportDeclaration" ||
      !/^node:assert(?:\/strict)?$/.test(statement.source.value)
    )
      continue;
    for (const specifier of statement.specifiers) {
      const imported = specifier.type === "ImportSpecifier" ? specifier.imported.name : "assert";
      asserts.set(specifier.local.name, imported === "strict" ? "assert" : imported);
    }
  }
  const text = (node) => (node ? source.getText(node) : "");
  const same = (a, b) => a && b && a.type === b.type && text(a) === text(b);
  const report = (node, ruleId, message) => {
    // Only an adjacent comment with a non-empty reason suppresses this occurrence.
    const comments = source.getAllComments();
    const allowed = comments.some(
      (comment) =>
        comment.loc.end.line >= node.loc.start.line - 1 &&
        comment.loc.end.line <= node.loc.start.line &&
        comment.range[1] <= node.range[0] &&
        source.getText().slice(0, comment.range[0]).split("\n").at(-1).trim() === "" &&
        new RegExp(`^\\s*test-lint-allow ${ruleId}:\\s*\\S.*$`).test(comment.value),
    );
    if (!allowed) context.report({ node, message });
  };
  return { source, options, asserts, same, report, filename: context.filename };
}

function rule(id, create) {
  return {
    meta: {
      type: "suggestion",
      docs: { description: `${id} test-quality check` },
      schema: [
        {
          type: "object",
          properties: {
            assertionFunctionNames: { type: "array", items: { type: "string" } },
            nonEmptyAssertionFunctionNames: { type: "array", items: { type: "string" } },
          },
          additionalProperties: false,
        },
      ],
    },
    create(context) {
      if (!testSuffix.test(context.filename)) return {};
      return create(setup(context));
    },
  };
}

const literal = (value) => value?.type === "Literal" && !value.regex;
// Repeated calls can observe changing state; do not call those self-comparisons.
const stable = (value) =>
  value?.type === "Identifier" ||
  (value?.type === "MemberExpression" && !value.computed && stable(value.object));
const constant = rule("constant-assertion", ({ asserts, same, report }) => ({
  CallExpression(node) {
    const a = assertion(node, asserts);
    if (!a) return;
    if (
      ([...equality, "notEqual", "notStrictEqual", "notDeepEqual", "notDeepStrictEqual"].includes(
        a.matcher,
      ) &&
        ((literal(a.actual) && literal(a.expected)) ||
          (stable(a.actual) && same(a.actual, a.expected)))) ||
      ((a.truthy ||
        ["toBeTruthy", "toBeFalsy", "toBeDefined", "toBeUndefined", "toBeNull"].includes(
          a.matcher,
        )) &&
        literal(a.actual))
    ) {
      report(
        node,
        "constant-assertion",
        "Assertion compares constants or an expression with itself; exercise an observable result.",
      );
    }
  },
}));

const production = (path) =>
  /(?:^|\/)(?:packages|apps|plugins|scripts)\/.*\.(?:tsx?|m?js)$/.test(path) &&
  !/\.(?:test|native-test)\./.test(path) &&
  !/(?:^|\/)(?:dist|generated|fixtures)\//.test(path);
const spelling = rule("source-spelling", ({ source, asserts, report, filename }) => {
  function pathText(node, seen = new Set()) {
    node = unwrap(node);
    if (!node || seen.has(node)) return undefined;
    seen.add(node);
    if (node.type === "Literal" && typeof node.value === "string")
      return node.value.startsWith(".") ? resolve(dirname(filename), node.value) : node.value;
    if (node.type === "Identifier") {
      if (node.name === "__dirname") return dirname(filename);
      return pathText(initializer(source, node), seen);
    }
    if (node.type === "TemplateLiteral") {
      if (node.expressions.some((part) => pathText(part, new Set(seen)) === null)) return null;
      const text = node.quasis.map((quasi) => quasi.value.cooked).join("/");
      return /(?:^|\/)(?:packages|apps|plugins|scripts)\//.test(text) ? text : undefined;
    }
    if (
      node.type === "NewExpression" &&
      name(node.callee) === "URL" &&
      source.getText(node.arguments[1]) === "import.meta.url"
    )
      return pathText(node.arguments[0], seen);
    if (node.type === "CallExpression") {
      const callee = name(node.callee) ?? "";
      if (/(?:^|\.)(?:mkdtemp|mkdtempSync|tmpdir)$/.test(callee)) return null;
      if (/(?:^|\.)fileURLToPath$/.test(callee)) {
        if (source.getText(node.arguments[0]) === "import.meta.url") return filename;
        return pathText(node.arguments[0], seen);
      }
      if (/(?:^|\.)dirname$/.test(callee)) {
        const path = pathText(node.arguments[0], seen);
        return path === null ? null : path ? dirname(path) : undefined;
      }
      if (callee === "process.cwd") return process.cwd();
    }
    if (
      node.type === "CallExpression" &&
      /(?:^|\.)(?:join|resolve)$/.test(name(node.callee) ?? "")
    ) {
      const first = node.arguments[0];
      // Temporary roots stay non-repository even when named root/repoRoot.
      const root = pathText(first, new Set(seen));
      if (root === null) return null;
      const repoRoot =
        ["root", "repoRoot", "repositoryRoot", "projectRoot"].includes(name(first)) &&
        !initializer(source, first);
      if (!root && !repoRoot) return undefined;
      const rest = node.arguments.slice(1);
      if (!rest.every((part) => part.type === "Literal" && typeof part.value === "string"))
        return undefined;
      return resolve(root ?? process.cwd(), ...rest.map((part) => part.value));
    }
    return undefined;
  }
  function sourceRead(node, seen = new Set()) {
    if (!node || seen.has(node)) return false;
    seen.add(node);
    if (node.type === "Identifier") return sourceRead(initializer(source, node), seen);
    if (node.type === "AwaitExpression") return sourceRead(node.argument, seen);
    if (node.type !== "CallExpression") return false;
    const callee = name(node.callee);
    if (/(?:^|\.)(?:readFileSync|readFile)$/.test(callee ?? "")) {
      return production(pathText(node.arguments[0]) ?? "");
    }
    return (
      node.callee.type === "MemberExpression" &&
      node.callee.property.name === "toString" &&
      sourceRead(node.callee.object, seen)
    );
  }
  return {
    CallExpression(node) {
      const a = assertion(node, asserts);
      if (!a) return;
      let found =
        ["toMatch", "toContain", "match", "doesNotMatch", "notMatch"].includes(a.matcher) &&
        sourceRead(a.actual);
      walk(a.actual, (part) => {
        if (part.type !== "CallExpression" || part.callee.type !== "MemberExpression") return;
        const method = part.callee.property.name;
        if (
          (["includes", "match"].includes(method) && sourceRead(part.callee.object)) ||
          (method === "test" && sourceRead(part.arguments[0]))
        )
          found = true;
      });
      if (found)
        report(
          node,
          "source-spelling",
          "Assertion inspects production source spelling; execute behavior or justify the text contract.",
        );
    },
  };
});

const universal = rule("vacuous-universal", ({ source, options, asserts, same, report }) => {
  function fixedNonEmpty(node, seen = new Set()) {
    node = unwrap(node);
    if (!node || seen.has(node)) return false;
    seen.add(node);
    if (node.type === "Identifier") return fixedNonEmpty(initializer(source, node), seen);
    if (node.type === "ArrayExpression")
      return node.elements.some((part) => part && part.type !== "SpreadElement");
    if (node.type === "CallExpression" && name(node.callee) === "Array.from") {
      const argument = unwrap(node.arguments[0]);
      return (
        argument?.type === "ObjectExpression" &&
        argument.properties.some(
          (part) =>
            part.type === "Property" &&
            (part.key.name ?? part.key.value) === "length" &&
            part.value.type === "Literal" &&
            typeof part.value.value === "number" &&
            part.value.value > 0,
        )
      );
    }
    if (
      node.type === "CallExpression" &&
      node.arguments.length === 0 &&
      node.callee.type === "MemberExpression" &&
      ["entries", "values", "keys"].includes(node.callee.property.name)
    )
      return fixedNonEmpty(node.callee.object, seen);
    return false;
  }
  // map/toSorted/toReversed keep the length, so a fixed non-empty result proves a non-empty source.
  function derivesFrom(node, collection) {
    node = unwrap(node);
    return (
      node?.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      ["map", "toSorted", "toReversed"].includes(node.callee.property.name) &&
      (same(unwrap(node.callee.object), collection) || derivesFrom(node.callee.object, collection))
    );
  }
  function containsAssertion(node) {
    let found = false;
    walk(node, (part) => {
      if (assertion(part, asserts)) found = true;
    });
    return found;
  }
  function establishes(statement, collection) {
    let found = false;
    walk(statement, (part) => {
      // Conditional/nested assertions do not establish an unconditional precondition.
      if (
        functions.has(part.type) ||
        [
          "IfStatement",
          "ForOfStatement",
          "ForStatement",
          "WhileStatement",
          "ConditionalExpression",
          "LogicalExpression",
        ].includes(part.type)
      )
        return false;
      if (part.type !== "CallExpression") return;
      if (
        (options.nonEmptyAssertionFunctionNames ?? []).includes(name(part.callee)) &&
        same(part.arguments[0], collection)
      )
        found = true;
      const a = assertion(part, asserts);
      if (!a) return;
      const zero = a.expected?.type === "Literal" && a.expected.value === 0;
      if (
        a.negated &&
        zero &&
        ((a.matcher === "toHaveLength" && same(a.actual, collection)) ||
          (["toBe", "toEqual", "toStrictEqual"].includes(a.matcher) &&
            a.actual?.type === "MemberExpression" &&
            ["length", "size"].includes(a.actual.property.name) &&
            same(a.actual.object, collection)))
      )
        found = true;
      if (a.negated) return;
      const object = unwrap(a.expected);
      if (
        collection.type === "CallExpression" &&
        ["Object.values", "Object.keys", "Object.entries"].includes(name(collection.callee)) &&
        same(a.actual, unwrap(collection.arguments[0])) &&
        ["toEqual", "toStrictEqual", "deepEqual", "deepStrictEqual"].includes(a.matcher) &&
        object?.type === "ObjectExpression" &&
        object.properties.some((property) => property.type === "Property")
      )
        found = true;
      if (
        derivesFrom(a.actual, collection) &&
        ((a.matcher === "toHaveLength" && a.expected?.type === "Literal" && a.expected.value > 0) ||
          (["toEqual", "toStrictEqual", "deepEqual", "deepStrictEqual"].includes(a.matcher) &&
            fixedNonEmpty(a.expected)))
      )
        found = true;
      const positive =
        a.expected?.type === "Literal" &&
        typeof a.expected.value === "number" &&
        a.expected.value > 0;
      if (
        same(a.actual, collection) &&
        ((a.matcher === "toHaveLength" && positive) ||
          (["toEqual", "toStrictEqual", "deepEqual", "deepStrictEqual"].includes(a.matcher) &&
            a.expected &&
            !same(a.actual, a.expected)))
      )
        found = true;
      if (
        a.actual?.type === "MemberExpression" &&
        ["length", "size"].includes(a.actual.property.name) &&
        same(a.actual.object, collection) &&
        positive &&
        ["toBe", "equal", "strictEqual", "toBeGreaterThanOrEqual"].includes(a.matcher)
      )
        found = true;
      const comparison = a.actual;
      if (
        comparison?.type === "BinaryExpression" &&
        [">", ">="].includes(comparison.operator) &&
        comparison.left.type === "MemberExpression" &&
        ["length", "size"].includes(comparison.left.property.name) &&
        same(comparison.left.object, collection) &&
        comparison.right.type === "Literal" &&
        typeof comparison.right.value === "number" &&
        comparison.right.value >= (comparison.operator === ">" ? 0 : 1) &&
        assertsTrue(a)
      )
        found = true;
      if (
        a.matcher === "toBeGreaterThan" &&
        a.actual?.type === "MemberExpression" &&
        ["length", "size"].includes(a.actual.property.name) &&
        same(a.actual.object, collection) &&
        a.expected?.type === "Literal" &&
        typeof a.expected.value === "number" &&
        a.expected.value >= 0
      )
        found = true;
    });
    return found;
  }
  function check(node, collection) {
    collection = unwrap(collection);
    if (!collection || fixedNonEmpty(collection)) return;
    // Follow the straight-line block ancestry, stopping at this callback/test body.
    let child = node;
    let parent = node.parent;
    while (parent && !functions.has(parent.type)) {
      if (parent.type === "BlockStatement") {
        const index = parent.body.indexOf(child);
        if (
          index >= 0 &&
          parent.body.slice(0, index).some((statement) => establishes(statement, collection))
        )
          return;
      }
      child = parent;
      parent = parent.parent;
    }
    if (!parent || parent.parent?.type !== "CallExpression") return;
    let callee = parent.parent.callee;
    while (callee?.type === "CallExpression") callee = callee.callee;
    if (!/^(?:(?:test|it)(?:\.|$)|t\.test$)/.test(name(callee) ?? "")) return;
    report(
      node,
      "vacuous-universal",
      "Universal assertion may pass on an empty collection; assert required observations first.",
    );
  }
  return {
    CallExpression(node) {
      const a = assertion(node, asserts);
      if (
        a?.actual?.type === "CallExpression" &&
        a.actual.callee.type === "MemberExpression" &&
        a.actual.callee.property.name === "every" &&
        assertsTrue(a)
      )
        check(node, a.actual.callee.object);
      if (
        node.callee.type === "MemberExpression" &&
        node.callee.property.name === "forEach" &&
        node.arguments.some(containsAssertion)
      )
        check(node, node.callee.object);
    },
    ForOfStatement(node) {
      if (containsAssertion(node.body)) check(node, node.right);
    },
  };
});

export default {
  meta: { name: "test-quality" },
  rules: {
    "constant-assertion": constant,
    "source-spelling": spelling,
    "vacuous-universal": universal,
  },
};
