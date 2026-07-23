# aider, installed into the shared bench venv. Routes to OpenRouter/DeepSeek by
# flag + env (no config file needed): --model openrouter/deepseek/... and
# OPENROUTER_API_KEY. aider prints a "Tokens: N sent, M received. Cost: $X"
# line that bench.py scrapes (regex usage mode). PROVISIONAL on exact wording.
FROM jardopi-bench-base:latest

# Install via uv on Python 3.12 - modern aider's deps don't build on the base's
# Python 3.13, so plain pip backtracks to an ancient (0.16.0) release that fails.
RUN /opt/pyenv/bin/pip install --no-cache-dir uv \
    && /opt/pyenv/bin/uv tool install --python 3.12 aider-chat
ENV PATH="/root/.local/bin:${PATH}"

ENV HARNESS_ID=aider
# aider tries to touch git identity even with --no-git; set a dummy one.
RUN git config --global user.email bench@local && git config --global user.name bench
