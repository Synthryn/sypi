# Kimi CLI (legacy variant), routed to deepseek via OpenRouter. Per user-
# confirmed docs: the legacy `~/.kimi/config.toml` provider (type openai_legacy,
# base_url incl /api/v1) is the working path; credentials are read ONLY from the
# config file, never process.env - so the key is rendered into config.toml at
# runtime by bench.py (renderFiles).
#
# PATH is pre-set so the installer's bundled `uv` is found in the same RUN (the
# legacy install otherwise fails with "uv not found after installation").
FROM jardopi-bench-base:latest

ENV PATH="/root/.local/bin:${PATH}"
ENV KIMI_CLI_FORCE_OLD=1
# Install kimi-cli deterministically via uv (the curl installer landed the binary
# off PATH). The final `command -v kimi` fails the BUILD if it's missing, so a
# broken install becomes a clean run-all SKIP instead of a runtime crash.
RUN /opt/pyenv/bin/pip install --no-cache-dir uv \
    && /opt/pyenv/bin/uv tool install --python 3.13 kimi-cli \
    && ln -sf /root/.local/bin/kimi /usr/local/bin/kimi \
    && command -v kimi
COPY harnesses/kimi-code/config.toml /root/.kimi/config.toml

ENV HARNESS_ID=kimi-code
