FROM oven/bun:1.2-slim

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates ffmpeg \
  && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock tsconfig.json vite.config.ts index.html ./
COPY src ./src
COPY server.ts ./

RUN bun install --frozen-lockfile \
  && bun run build

ENV HOST=0.0.0.0
ENV PORT=8790
ENV MAX_UPLOAD_MB=300

EXPOSE 8790

CMD ["bun", "server.ts"]
