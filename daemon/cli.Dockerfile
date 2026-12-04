FROM oven/bun:debian AS builder
WORKDIR /build/daemon
COPY daemon/package.json daemon/bun.lock ./
RUN bun install --frozen-lockfile --production
COPY daemon/tsconfig.json ./
COPY daemon/prompts prompts
COPY daemon/scripts scripts
COPY daemon/src src
RUN bun run build:shore

FROM debian:testing
RUN apt-get update && apt-get install -y --no-install-recommends vim-tiny \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /build/daemon/dist/shore /usr/local/bin/shore
RUN useradd -m -u 1000 shore && install -d -o shore -g shore /home/shore/.config /home/shore/.config/shore
USER shore
ENV SHORE_ADDR=http://shore-daemon:7340
ENTRYPOINT ["shore"]
