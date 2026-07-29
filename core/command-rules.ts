/**
 * sypi-core/command-rules — the repository's view of per-command hide, rename,
 * and alias.
 *
 * The mechanism lives beside the command resolver that calls it, in the vendored tree, because that
 * package builds with `rootDir: src` and cannot import this directory. This module re-exports it so
 * there is one canonical import for reading a profile's rules and applying them to a command list.
 *
 * The rules themselves are a profile field — see the `commands` block in [[core/profile]].
 */
export {
  applyCommandRules,
  type CommandRules,
  type NamedCommand,
  readCommandRules,
} from "@synthryn/sypi-coding-agent";
