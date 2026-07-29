# sypi built FROM THIS REPOSITORY. The fork vendors the host under packages/
# and every import resolves there, so installing a published host plus a git
# install of the extensions would measure the pre-fork product - a thing we no
# longer ship. run-all.sh hands docker the REPO ROOT as build context for this
# one harness; the sibling Dockerfile.dockerignore keeps local state, caches,
# and build output out of that context.
#
# Builder stage carries the compilers the native modules need (node-pty et al
# have no prebuild for every linux/arch/Node combo); the run stage copies the
# built tree only, so the disk metric weighs the product, not the toolchain.
FROM sypi-bench-base:latest AS build
RUN apt-get update && apt-get install -y --no-install-recommends make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY . /src
WORKDIR /src
RUN npm ci --no-audit --no-fund && npm run build:packages

FROM sypi-bench-base:latest
COPY --from=build /src /src

# The documented from-source layout: the built CLI on PATH, then the checkout
# registered as the extension package - the host records the path and resolves
# the extension list from it at load time, so the full bundle loads.
RUN ln -s /src/packages/coding-agent/dist/cli.js /usr/local/bin/sypi \
    && sypi install /src

# Same capture-proxy routing as the bare `pi` row, so the two are measured by
# one instrument and the delta between them is the fork's own weight, not a
# difference in who counted the tokens.
COPY test/bench/isolated-harness/harnesses/sypi/models.json /root/.pi/agent/models.json

ENV HARNESS_ID=sypi
