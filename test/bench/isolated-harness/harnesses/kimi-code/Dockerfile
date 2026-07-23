# Kimi Code CLI (Moonshot), installed via its official script. PROVISIONAL and
# the roster's likeliest holdout: install is confirmed, but a headless flag
# (`kimi -p`) and OpenAI-compatible base_url routing to a non-Moonshot model
# (deepseek via OpenRouter) are UNCONFIRMED. If the install or route fails the
# build/run fails and run-all skips it - which is the honest outcome to report.
FROM jardopi-bench-base:latest

RUN curl -LsSf https://code.kimi.com/install.sh | bash \
    && (ln -sf /root/.local/bin/kimi /usr/local/bin/kimi 2>/dev/null || true)

ENV HARNESS_ID=kimi-code
