# An image for "container" in .provelane/config.json: Claude Code, git and Node.
# Add what your setup and test commands need, then: docker build -t my-agents container
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates ripgrep && rm -rf /var/lib/apt/lists/*
RUN npm install -g @anthropic-ai/claude-code
