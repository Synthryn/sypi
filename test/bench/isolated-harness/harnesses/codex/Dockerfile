# OpenAI Codex CLI, routed to OpenRouter/DeepSeek via a custom model_provider
# in ~/.codex/config.toml (Codex speaks the OpenAI-compatible wire format, and
# OpenRouter exposes one). PROVISIONAL: exact config keys + `codex exec` flags
# unverified on this machine - calibrate on first run.
FROM jardopi-bench-base:latest

RUN npm install -g @openai/codex
COPY harnesses/codex/config.toml /root/.codex/config.toml

ENV HARNESS_ID=codex
