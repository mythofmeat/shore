#!/bin/sh
url=${SHORE_HEALTH_URL:-http://127.0.0.1:7340/api/health}
state=${SHORE_HEALTH_STATE:-/tmp/shore-health}
limit=${SHORE_HEALTH_FAILURES:-5}
pid=${SHORE_HEALTH_PID:-$(pgrep -xf '/opt/shore/shore daemon' | head -n 1)}
daemon=$([ -n "$pid" ] && ps -o pid=,lstart= -p "$pid")

curl -fs -o /dev/null --max-time 5 "$url"
answered=$?
if [ "$answered" -ne 0 ] && [ "$answered" -ne 28 ]; then
  curl -fsk -o /dev/null --max-time 5 "https:${url#http:}"
  answered=$?
fi

mkdir -p "$state"
if [ "$answered" -eq 0 ]; then
  printf '%s\n' "$daemon" >"$state/answered"
  rm -f "$state/failures"
  exit 0
fi

if [ -z "$daemon" ] || [ "$(cat "$state/answered" 2>/dev/null)" != "$daemon" ]; then
  exit 1
fi
failures=$(($(cat "$state/failures" 2>/dev/null || echo 0) + 1))
printf '%s\n' "$failures" >"$state/failures"
if [ "$failures" -ge "$limit" ]; then
  echo "shore: the daemon (pid $pid) answered $url before but not the last $failures times, so it is stopped for the container to restart" >&2
  kill -KILL "$pid"
fi
exit 1
