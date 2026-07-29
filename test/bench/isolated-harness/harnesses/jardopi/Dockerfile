# jardopi - the pre-fork product this fork replaced: the published upstream
# host with this repository's extension bundle installed onto it, pinned at
# the last pre-vendoring commit (versions.jardopiRef in harnesses.json).
# pi -> jardopi is what the bundle cost on the shared host; jardopi -> sypi
# is what forking bought.
#
# The tree is reconstructed from this repository's own git history: run-all.sh
# hands docker the repo root as build context, and the sibling
# Dockerfile.dockerignore admits only .git plus this harness dir, so no
# working-tree state leaks into the image.
FROM sypi-bench-base:latest AS src
ARG JARDOPI_REF
COPY .git /gitsrc/.git
RUN test -n "$JARDOPI_REF" \
    && mkdir -p /jardopi \
    && git -C /gitsrc archive "$JARDOPI_REF" | tar -x -C /jardopi

# Builder stage carries the compilers the bundle's native deps need; the run
# stage copies the installed tree only, so disk weighs the product.
FROM sypi-bench-base:latest AS build
RUN apt-get update && apt-get install -y --no-install-recommends make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY --from=src /jardopi /jardopi
WORKDIR /jardopi
RUN npm ci --no-audit --no-fund

# Same published host install as the bare `pi` row (pinned in harnesses.json,
# forwarded by run-all.sh; no default so a missing arg breaks the build).
FROM sypi-bench-base:latest
ARG UPSTREAM_HOST_VERSION
RUN test -n "$UPSTREAM_HOST_VERSION" \
    && npm install -g @earendil-works/pi-coding-agent@"$UPSTREAM_HOST_VERSION"
COPY --from=build /jardopi /jardopi

# The pre-fork layout: the published host CLI with the checkout registered as
# the extension package - the host records the path and resolves the extension
# list from it at load time.
RUN pi install /jardopi

# Same capture-proxy routing as every row, one measuring instrument for all
# (rationale in harnesses/pi/models.json).
COPY test/bench/isolated-harness/harnesses/jardopi/models.json /root/.pi/agent/models.json

ENV HARNESS_ID=jardopi
