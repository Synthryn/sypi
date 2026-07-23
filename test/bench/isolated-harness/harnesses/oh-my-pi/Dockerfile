# Oh-My-Pi (omp) - a fork of Pi, installed via bun per its README. Headless
# `omp -p`. Routes to OpenRouter through ~/.omp/agent/models.yml (openai-
# completions) + config.yml. PROVISIONAL: models.yml/config.yml schema and the
# headless output shape are unverified (usage scraped by regex as a fallback).
FROM jardopi-bench-base:latest

RUN npm install -g bun \
    && bun install -g @oh-my-pi/pi-coding-agent
ENV PATH="/root/.bun/bin:${PATH}"
COPY harnesses/oh-my-pi/models.yml /root/.omp/agent/models.yml
COPY harnesses/oh-my-pi/config.yml /root/.omp/agent/config.yml

ENV HARNESS_ID=oh-my-pi
