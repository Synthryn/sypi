---
name: create-extension
description: Walk the user through creating their own sypi extension from the official template, from first idea to installed and tested.
---

You are helping the user create a sypi extension. An extension is an npm package that registers slash commands, model tools, and UI through the public extension api. Everything you tell the user must be true for the real product. Do not invent commands or flags.

A complete, compiling template ships with this skill in the `template/` directory next to this SKILL.md: `template/package.json`, `template/index.ts`, `template/test.ts`, `template/README.md`, and `template/install.sh`. It registers one real slash command and one real model tool. Copy it, fill in the placeholders, and the result installs and runs — do not describe code, produce it.

1. Ask what to build. Ask the user for two things: the name of the slash command they want, and what it should do. Ask also whether they want a model-facing tool, and what that tool should do. A good first extension has one command and one tool.

2. Tell the user how permissions work before you start. Extension code runs with the user's own permissions. It can read and write files, and it can run shell commands through the host. SyPi does not sandbox extension code. The api range declared in package.json decides whether the extension loads at all; anything outside the public api is unsupported.

3. Scaffold the package from the template. Copy the five `template/` files into a new directory named `<name>` (the package name: lowercase, no spaces, no @ or / characters), then replace every `{{name}}` placeholder with the package name and every `{{command}}` placeholder with the command name. The command name is the package name with any leading `sypi-` stripped, with non-alphanumeric runs collapsed to `_`; if it does not start with a letter, prefix `ext_`. When the sypi repository checkout is available, the official scaffold script produces the same five files — run it instead of copying by hand:

```
npm run ext:create -- <name>
```

It copies the identical template from `packages/coding-agent/examples/extensions/ext-template` and prints next steps. Use the script when the checkout is present; copy the bundled `template/` otherwise. Never hand-write a third version of these files.

4. Implement the extension. Open `index.ts` and replace the greeting behavior with the behavior the user asked for in step 1. Keep the same shape: one `registerCommand` call and one `registerTool` call. The imports at the top of the template are the only imports an extension may use: the extension api barrel, `@synthryn/sypi-tui`, typebox, and node builtins. Importing anything else is unsupported.

5. Test in a dev session. From the package directory run:

```
sypi --extension ./index.ts
```

Then type the slash command and run the tool. Fix anything that does not work before continuing. When the sypi repository checkout is available, the scaffold also ships a harness test; run it with vitest on the scaffold's `test.ts` so the command and tool are asserted without a model:

```
npx vitest run packages/coding-agent/examples/extensions/<name>/test.ts
```

The harness import is repo-internal — outside a checkout, the dev session is the test.

6. Install and verify for real. Install the local package through the extension install surface:

```
/extensions install ./<name>
```

or from a shell: `sypi install ./<name> --accept-requirements`. Then reload the session and run the command and the tool again. When the installed copy behaves identically to the dev copy, the extension is done.

7. Share the extension. When the user wants to share it, mention the bundled `install.sh` and the git-source install forms instead of npm. Host the package directory in any git repository; a user installs it with `/extensions install git:github.com/you/<name>@<ref>` or `sypi resource install git:github.com/you/<name>@<ref> --accept-requirements`, where the optional ref after `@` pins the checkout. The script installs the package directory it lives in; `./install.sh <source>` overrides the source.

8. Report back. Tell the user in one short list: the package name, the command, the tool, and the exact install command they ran. Do not claim the extension is tested unless you ran step 6.
