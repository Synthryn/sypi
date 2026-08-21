import ts from "typescript-compiler";

const COLLECTION_NAMES = new Set(["Array", "Map", "Set"]);

function unwrapExpression(expression) {
  let current = expression;
  while (ts.isParenthesizedExpression(current)) current = current.expression;
  return current;
}

export function inspectBoundarySyntax(source, fileName = "boundary.tsx") {
  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    /\.(?:tsx|jsx)$/u.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const anyLines = new Set();
  const untypedCollectionLines = new Set();
  function visit(node) {
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    if (node.kind === ts.SyntaxKind.AnyKeyword) anyLines.add(line);
    if (ts.isNewExpression(node) && node.typeArguments === undefined) {
      const expression = unwrapExpression(node.expression);
      const collectionName = ts.isIdentifier(expression)
        ? expression.text
        : ts.isPropertyAccessExpression(expression) &&
            ts.isIdentifier(expression.expression) &&
            expression.expression.text === "globalThis"
          ? expression.name.text
          : undefined;
      if (collectionName !== undefined && COLLECTION_NAMES.has(collectionName)) {
        untypedCollectionLines.add(line);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return { anyLines, untypedCollectionLines };
}
