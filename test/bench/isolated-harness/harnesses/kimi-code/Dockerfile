# Kimi Code CLI (Moonshot). Use the current installer (the legacy one is
# deprecated) and pre-set PATH so its bundled `uv` is found in the same RUN
# (the legacy build failed with "uv not found after installation").
#
# PROVISIONAL - the roster's holdout: routing Kimi to a NON-Moonshot model
# (deepseek via OpenRouter) is unconfirmed. The OPENAI_* env below is a best
# guess; if Kimi ignores it the query fails and the doctor flags it.
FROM jardopi-bench-base:latest

ENV PATH="/root/.local/bin:${PATH}"
RUN curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash \
    && (ln -sf /root/.local/bin/kimi /usr/local/bin/kimi 2>/dev/null || true)

ENV HARNESS_ID=kimi-code
