#!/usr/bin/env bash
# 源码态启动主应用后端（非 Docker 生产路径）。冒烟里的一条管线（`... | head`）在没有 pipefail 时会把上游失败吞掉，所以这行是必须的。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

log() { printf '[run-backend] %s\n' "$*"; }

load_env() {
  for file in "${HOMEOS_ENV_FILE:-}" "$ROOT/homeos/backend/.env" "$ROOT/homeos/.env"; do
    [ -n "${file:-}" ] || continue
    if [ -f "$file" ]; then
      log "加载环境变量：$file"
      set -a
      # shellcheck disable=SC1090
      . "$file"
      set +a
      break
    fi
  done
}

load_env
export PORT="${PORT:-8801}"

log "启动 FastAPI/Python 后端（PORT=${PORT}）"
cd "$ROOT/homeos/backend"
exec python -m src.run
