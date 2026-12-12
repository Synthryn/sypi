# Official Node 22.23.2 bookworm-slim Linux/amd64 manifest, verified via Docker Registry API.
FROM --platform=linux/amd64 node:22.23.2-bookworm-slim@sha256:43aeff40f4afc22e83f7589a2f37e111cff5ca84529571f1c8415bcc5fcc21b2

# Git is required by checkout/history; Python supplies the packed-consumer PTY fixture;
# procps supplies the /bin/ps process census the RSS measurements read;
# iproute2 supplies the ss socket listing the port-manager plugin reads.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git iproute2 procps python3 \
    && rm -rf /var/lib/apt/lists/*
# pnpm comes from Corepack at the exact version package.json pins in `packageManager`.
RUN corepack enable pnpm
ENV CARGO_BUILD_JOBS=1 npm_config_jobs=1
