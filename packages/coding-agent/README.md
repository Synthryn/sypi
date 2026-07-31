# SyPi coding agent

SyPi is a terminal coding agent and TypeScript SDK.

## Install

```sh
npm install -g --ignore-scripts @synthryn/sypi-coding-agent
sypi
```

SyPi stores product state in `~/.sypi` by default. Set
`SYPI_CODING_AGENT_DIR` to use a different product-state directory.

## SDK

```ts
import { createAgentSession } from "@synthryn/sypi-coding-agent";

const { session } = await createAgentSession();
```

## License

SyPi is MIT licensed. See [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) for attribution.
