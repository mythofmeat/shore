FROM oven/bun:debian AS builder
WORKDIR /build/daemon
COPY daemon/package.json daemon/bun.lock ./
RUN bun install --frozen-lockfile --production
COPY daemon/tsconfig.json ./
COPY daemon/prompts prompts
COPY daemon/scripts scripts
COPY daemon/src src
RUN bun run build:shore

FROM debian:testing AS runtime
RUN apt-get update && apt-get upgrade -y && apt-get install -y \
    # required
    ca-certificates git git-lfs openssh-client procps ripgrep tini tzdata \
    # media
    ffmpeg imagemagick libimage-exiftool-perl sox \
    # archives
    unzip zip zstd \
    # network
    curl iproute2 rsync \
    # data
    bc jq sqlite3 \
    # inspecting files
    bsdextrautils file tree xxd \
    # languages
    cargo python3 python3-pip python3-matplotlib python3-numpy python3-pil python3-zstandard \
    && git lfs install --system
COPY --from=mikefarah/yq:latest /usr/bin/yq /usr/local/bin/
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/
COPY --from=oven/bun:debian /usr/local/bin/bun /usr/local/bin/
COPY daemon/scripts/healthcheck.sh /opt/shore/healthcheck
COPY <<EOF /etc/pip.conf
[global]
break-system-packages = true
EOF

ARG SHORE_UID=1000
ARG SHORE_GID=1000
ARG SHORE_CHARACTER_USERS=""
RUN <<'EOF'
set -eu
ln -s /usr/local/bin/bun /usr/local/bin/bunx
ln -s /usr/local/bin/bun /usr/local/bin/node
ln -s /opt/shore/shore /usr/local/bin/shore
groupadd -g "$SHORE_GID" shore
useradd -M -u "$SHORE_UID" -g shore -d /home/shore -s /bin/sh shore
install -d -o shore -g shore -m 700 /config /data /cache /home/shore
install -d -o shore -g shore /workspace
for entry in $SHORE_CHARACTER_USERS; do
  name=${entry%%:*}
  uid=${entry#"$name"}; uid=${uid#:}
  groupadd ${uid:+-g "$uid"} "$name"
  useradd -M ${uid:+-u "$uid"} -g "$name" -d "/home/$name" -s /bin/bash "$name"
  usermod -aG "$name" shore
  usermod -aG shore "$name"
  install -d -o "$name" -g "$name" -m 700 "/home/$name"
  install -d -o "$name" -g "$name" -m 2770 "/workspace/$name"
done
EOF

WORKDIR /workspace
ENV HOME=/home/shore USER=shore LOGNAME=shore \
    PATH=/home/shore/.local/bin:/home/shore/.bun/bin:/home/shore/.cargo/bin:$PATH \
    SHORE_WEB_ADDR=0.0.0.0:7340 \
    SHORE_CONFIG_DIR=/config SHORE_DATA_DIR=/data SHORE_CACHE_DIR=/cache SHORE_WORKSPACE_DIR=/workspace
EXPOSE 7340
HEALTHCHECK --interval=30s --timeout=15s --start-period=5m --retries=3 CMD ["/opt/shore/healthcheck"]
ENTRYPOINT ["/usr/bin/tini", "-s", "--", \
    "setpriv", "--reuid=shore", "--regid=shore", "--init-groups", \
    "--inh-caps=-all,+setuid,+setgid,+kill", "--ambient-caps=-all,+setuid,+setgid,+kill", "--"]
CMD ["/opt/shore/shore", "daemon"]

FROM runtime
COPY --from=builder /build/daemon/dist/shore /opt/shore/
