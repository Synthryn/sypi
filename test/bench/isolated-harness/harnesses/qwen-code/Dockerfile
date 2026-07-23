# Qwen Code (Gemini-CLI fork). Routes to OpenRouter/DeepSeek purely by env
# (OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL - set in the descriptor),
# so no config file. PROVISIONAL: `qwen -p` headless flag + env names
# unverified on this machine.
FROM jardopi-bench-base:latest

RUN npm install -g @qwen-code/qwen-code

ENV HARNESS_ID=qwen-code
