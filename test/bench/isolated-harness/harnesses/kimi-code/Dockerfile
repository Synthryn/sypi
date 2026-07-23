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
RUN curl -fsSL https://code.kimi.com/install.sh | bash \
    && (ln -sf /root/.local/bin/kimi /usr/local/bin/kimi 2>/dev/null || true)
COPY harnesses/kimi-code/config.toml /root/.kimi/config.toml

ENV HARNESS_ID=kimi-code
