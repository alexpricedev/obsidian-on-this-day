# Bun runtime + git (the base image ships neither git nor a CA bundle by default,
# both of which the vault clone over HTTPS needs).
FROM oven/bun:1

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# marked (markdown) and sharp (photo resizing). Fail the build if install fails,
# rather than shipping an image that can't render the digest.
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile

COPY . .

# Run once to completion; the process exits cleanly so Railway can schedule the
# next cron run (an overlapping/never-exiting run would be skipped).
CMD ["bun", "run", "src/index.ts"]
