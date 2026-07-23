# Goose (Block), installed via its official release script. Routes to OpenRouter
# by env (GOOSE_PROVIDER=openrouter / GOOSE_MODEL / OPENROUTER_API_KEY) plus a
# seeded config.yaml (env-only may not satisfy goose's config gate).
# PROVISIONAL: install path, `goose run -t` flag, and config shape unverified.
FROM jardopi-bench-base:latest

RUN curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash \
    && ln -sf /root/.local/bin/goose /usr/local/bin/goose
COPY harnesses/goose/config.yaml /root/.config/goose/config.yaml

ENV HARNESS_ID=goose
