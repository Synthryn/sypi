export { BUILTIN_PATTERNS, compilePatterns, type SecretPattern } from "./patterns.ts";
export {
  REDACTION_SURFACES,
  Redactor,
  SecretVault,
  type RedactionOptions,
  type RedactionSurface,
} from "./redactor.ts";
export { DEFAULT_SECRET_FILES, isSecretFile } from "./secret-files.ts";
export { DEFAULT_MASK, redactStructured, type Mask } from "./structured.ts";
