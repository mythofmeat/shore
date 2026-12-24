FROM oven/bun:debian AS builder
WORKDIR /build/daemon
COPY daemon/package.json daemon/bun.lock ./
RUN bun install --frozen-lockfile --production
COPY daemon/ ./
RUN bun run build:shore

FROM debian:testing
RUN apt-get update && apt-get upgrade -y && apt-get install -y \
    ca-certificates curl ffmpeg git openssh-client procps sqlite3 tini tzdata
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/
COPY daemon/scripts/healthcheck.sh /usr/local/bin/shore-healthcheck

# The daemon runs as the user shore. Give it your uid on the host, so files it
# writes into bind-mounted folders are yours.
ARG SHORE_UID=1000
RUN useradd --uid "$SHORE_UID" --user-group --create-home shore \
    && install -d -o shore -g shore -m 700 /config /data /cache \
    && install -d -o shore -g shore /workspace

# Each "name:uid" in SHORE_CHARACTER_USERS becomes a user that runs that
# character's tools, so they can't reach the daemon's secrets or another
# character's files. shore joins the character's group to reach its workspace,
# and the character joins shore's group to read the pictures the daemon saves.
ARG SHORE_CHARACTER_USERS=""
RUN <<'EOF'
set -e
for user in $SHORE_CHARACTER_USERS; do
  name=${user%:*} uid=${user#*:}
  useradd --uid "$uid" --user-group --groups shore --create-home --shell /bin/bash "$name"
  usermod --append --groups "$name" shore
  install -d -o "$name" -g "$name" -m 2770 "/workspace/$name"
done
EOF

WORKDIR /workspace
ENV HOME=/home/shore USER=shore LOGNAME=shore \
    PATH=/home/shore/.local/bin:/home/shore/.bun/bin:/home/shore/.cargo/bin:$PATH \
    SHORE_WEB_ADDR=0.0.0.0:7340 \
    SHORE_CONFIG_DIR=/config SHORE_DATA_DIR=/data SHORE_CACHE_DIR=/cache SHORE_WORKSPACE_DIR=/workspace
EXPOSE 7340
HEALTHCHECK --interval=30s --timeout=15s --start-period=5m --retries=3 CMD ["shore-healthcheck"]

# The container starts as root only so setpriv can switch to shore while keeping
# the three capabilities the daemon needs to run tools as a character's user
# (setuid, setgid) and to stop them (kill). tini cleans up finished processes.
ENTRYPOINT ["tini", "--", "setpriv", "--reuid=shore", "--regid=shore", "--init-groups", \
    "--inh-caps=-all,+setuid,+setgid,+kill", "--ambient-caps=-all,+setuid,+setgid,+kill", "--"]
CMD ["shore", "daemon"]

COPY --from=builder /build/daemon/dist/shore /usr/local/bin/
