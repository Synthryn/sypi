import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-compiler";

export interface ProfileReaderFinding {
  readonly path: string;
  readonly message: string;
}

interface JsonSchema {
  readonly properties?: Record<string, JsonSchema>;
}

function propertyName(
  node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  const argument = node.argumentExpression;
  return argument !== undefined && ts.isStringLiteral(argument) ? argument.text : undefined;
}

function isProfileType(checker: ts.TypeChecker, type: ts.Type): boolean {
  return type.isUnion()
    ? type.types.some((member) => isProfileType(checker, member))
    : checker.typeToString(type).startsWith("Profile");
}

function profileAccessPath(checker: ts.TypeChecker, node: ts.Expression): string | undefined {
  const parts: string[] = [];
  let current: ts.Expression = node;
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    const part = propertyName(current);
    if (part === undefined) return undefined;
    parts.unshift(part);
    current = current.expression;
  }
  return isProfileType(checker, checker.getTypeAtLocation(current)) ? parts.join(".") : undefined;
}

function scopeLiteral(node: ts.CallExpression): string | undefined {
  const candidate = node.arguments.at(-1);
  if (candidate === undefined || !ts.isObjectLiteralExpression(candidate)) return undefined;
  for (const property of candidate.properties) {
    if (!ts.isPropertyAssignment(property) || property.name.getText() !== "scope") continue;
    return ts.isStringLiteral(property.initializer) ? property.initializer.text : undefined;
  }
  return undefined;
}

function typedConfigReads(checker: ts.TypeChecker, node: ts.CallExpression): string[] {
  if (!ts.isIdentifier(node.expression) || node.expression.text !== "readExtConfig") return [];
  const scope = scopeLiteral(node);
  const typeArgument = node.typeArguments?.[0];
  if (scope === undefined || typeArgument === undefined) return [];
  return checker
    .getTypeFromTypeNode(typeArgument)
    .getProperties()
    .map((property) => `${scope}.${property.name}`);
}

function addPathAndParents(paths: Set<string>, path: string): void {
  const parts = path.split(".");
  for (let length = 1; length <= parts.length; length += 1) {
    paths.add(parts.slice(0, length).join("."));
  }
}

/** Collect provider profile paths read through typed access or typed config coercion. */
export function collectProfileReaderPaths(program: ts.Program): ReadonlySet<string> {
  const checker = program.getTypeChecker();
  const paths = new Set<string>();
  for (const source of program.getSourceFiles()) {
    if (source.isDeclarationFile || source.fileName.includes("/node_modules/")) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const path = profileAccessPath(checker, node);
        if (path?.startsWith("providers.")) addPathAndParents(paths, path);
      }
      if (ts.isCallExpression(node)) {
        for (const path of typedConfigReads(checker, node)) {
          if (path.startsWith("providers.")) addPathAndParents(paths, path);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return paths;
}

export function unreadProfileFields(
  declared: readonly string[],
  read: ReadonlySet<string>,
): ProfileReaderFinding[] {
  return declared
    .filter((path) => !read.has(path))
    .map((path) => ({
      path,
      message: `profile reader gate: ${path} is declared but no typed reader uses it — remove it from the schema or read it through a typed reader (typed access or readExtConfig<T>)`,
    }));
}

export function declaredBlockFields(schema: JsonSchema, block: string): string[] {
  return Object.keys(schema.properties?.[block]?.properties ?? {}).map(
    (leaf) => `${block}.${leaf}`,
  );
}

export function profileReaderFindings(
  root: string,
  rootNames: readonly string[],
): ProfileReaderFinding[] {
  const schema = JSON.parse(readFileSync(join(root, "profile.schema.json"), "utf8")) as JsonSchema;
  const program = ts.createProgram({
    rootNames: [...rootNames],
    options: {
      allowImportingTsExtensions: true,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: ts.ScriptTarget.ES2022,
    },
  });
  return unreadProfileFields(
    declaredBlockFields(schema, "providers"),
    collectProfileReaderPaths(program),
  );
}
