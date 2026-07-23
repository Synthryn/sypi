# Claude Code, routed to OpenRouter/DeepSeek with ENV VARS ONLY - no proxy.
# OpenRouter exposes an Anthropic-compatible POST /api/v1/messages endpoint
# (verified: it 401s on a keyless request, i.e. it exists), so Claude Code
# points ANTHROPIC_BASE_URL at it and authenticates with the OpenRouter key.
# The env lives in the descriptor (harnesses.json): ANTHROPIC_BASE_URL /
# ANTHROPIC_API_KEY=${OPENROUTER_API_KEY} / ANTHROPIC_MODEL. Still not an
# Anthropic-endorsed path (routing Claude Code off Claude models), but it is
# the real, minimal one - no LiteLLM.
FROM jardopi-bench-base:latest

RUN npm install -g @anthropic-ai/claude-code

ENV HARNESS_ID=claude-code
