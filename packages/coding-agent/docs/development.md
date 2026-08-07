# Development

See [AGENTS.md](../../../AGENTS.md) for additional guidelines.

## Setup

```bash
git clone ../../..
cd repository
npm install
npm run build:packages
```

Run from source:

```bash
npm start
```

The built CLI (`node /path/to/repository/packages/coding-agent/dist/cli.js`) can be run from any directory. SyPi keeps the caller's current working directory.

## Product Metadata

The product manifest uses the owned `sypi` namespace:

```json
{
  "sypi": {
    "stateDir": ".sypi"
  }
}
```

Product metadata only declares the state directory. Optional packages declare
their own extension API range and entries with the same namespace.

## Path Resolution

Three execution modes: npm install, standalone binary, tsx from source.

**Always use `src/config.ts`** for package assets:

```typescript
import { getPackageDir, getThemesDir } from "./config.js";
```

Never use `__dirname` directly for package assets.

## Debug Command

`/debug` (hidden) writes to `~/.sypi/sypi-debug.log`:

- Rendered TUI lines with ANSI codes
- Last messages sent to the LLM

## Testing

```bash
npm test                          # Run root tests (hermetic, no API keys needed)
npm test -- test/specific.test.ts # Run specific test
npm run check:tests               # Root, package, and optional-package suites
```

To run the CI `check` job locally in a Linux container before pushing, use
`npm run ci:local` from the repository root — see "Local CI" in
[CONTRIBUTING.md](../../../CONTRIBUTING.md).

## Project Structure

```
packages/
  ai/           # LLM provider abstraction
  agent/        # Agent loop and message types
  tui/          # Terminal UI components
  coding-agent/ # CLI and interactive mode
```
