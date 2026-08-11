# Containerization

SyPi runs with all permissions by default, but in some cases, you will want to have more control over what directories SyPi can write to and which accesses it has.

There are two general options. You can either

1. run the whole `sypi` process inside an isolated environment, or
2. run `sypi` on the host and route tool execution into an isolated environment.

## Choose a pattern

| Pattern      | What is isolated                                    | Best for                        | Notes                                  |
| ------------ | --------------------------------------------------- | ------------------------------- | -------------------------------------- |
| Plain Docker | Whole `sypi` process in a local container           | Simple local isolation          | Provider API keys enter the container. |
| OpenShell    | Whole `sypi` process in a policy-controlled sandbox | Local or remote managed sandbox | Requires an OpenShell gateway          |

Extensions run wherever the `sypi` process runs. Run the whole process inside your chosen isolation boundary so built-in tools, `!` commands, and extension tools share the same constraints. SyPi does not require or bundle a particular VM, container, or sandbox runtime.

## Plain Docker

Run the whole `sypi` process in Docker when you want the simplest local container boundary.

`Dockerfile.sypi`:

```dockerfile
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates git ripgrep \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g --ignore-scripts @synthryn/sypi-coding-agent

WORKDIR /workspace
ENTRYPOINT ["sypi"]
```

Build and run:

```bash
docker build -t sypi-sandbox -f Dockerfile.sypi .

docker run --rm -it \
  -e ANTHROPIC_API_KEY \
  -v "$PWD:/workspace" \
  -v sypi-agent-home:/root/.sypi \
  sypi-sandbox
```

The `-v "$PWD:/workspace"` mounts your current directory into the container at /workspace, so reads and writes there directly affect your host files.

Use a named volume for `/root/.sypi` if you want container-local settings and sessions. Mounting your host `~/.sypi` exposes host auth and session files to the container.

## OpenShell

Use [NVIDIA OpenShell](https://docs.nvidia.com/openshell/about/overview) when you want a policy-controlled sandbox with filesystem, process, network, credential, and inference controls.
OpenShell can run sandboxes through a local gateway backed by Docker, Podman, or a VM runtime, or through a remote Kubernetes gateway.

Every sandbox requires an active gateway.
Register and select one before creating a sandbox:

```bash
openshell gateway add <gateway-url> --name <name>
openshell gateway select <name>
```

Launch `sypi` inside an OpenShell sandbox:

```bash
openshell sandbox create --name sypi-sandbox --from sypi -- sypi
```

In this pattern, the whole `sypi` process runs inside the sandbox.
Built-in tools, `!` commands, and extension tools execute inside the OpenShell boundary.

If the gateway is remote, project files are not bind-mounted from the host, meaning writes in the sandbox are not reflected on your machine.
Clone the repository inside the sandbox or use OpenShell file transfer commands:

```bash
openshell sandbox upload sypi-sandbox ./repo /workspace
openshell sandbox download sypi-sandbox /workspace/repo ./repo-out
```

OpenShell providers can keep raw model API keys outside the sandbox.
When inference routing is configured, code inside the sandbox can call `https://inference.local`, and the gateway injects the configured provider credentials upstream.
Configure SyPi to use the corresponding OpenAI-compatible or Anthropic-compatible endpoint if you want model traffic to use this route.
