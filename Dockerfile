# 刻意不写 `# syntax=docker/dockerfile:1`：会额外出网拉前端镜像，且本文件未用到超出内置的语法。

# ═══════════════════════════════════════════════════════════════════════镜像与工具链版本：**全部按 digest / 精确版本钉死**，禁止浮动引用。换版本必须同步改 tag + digest（真源 ops/build/pins.json）。

ARG PYTHON_IMAGE=python:3.15-slim-trixie@sha256:0f67aa500f18586fe4e9bb124c4431661e28e5254fddab76027fc8b8fc751b8a
ARG CADDY_IMAGE=caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
ARG CYTHON_VERSION=3.3.2
ARG PIP_VERSION=26.3.1
ARG SETUPTOOLS_VERSION=84.2.1

# caddy 静态二进制（只 app 运行镜像用，商店不需要）
FROM ${CADDY_IMAGE} AS caddy-bin

FROM ${PYTHON_IMAGE} AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1

# APT 镜像源必须在第一条 apt-get 之前替换；子阶段（backend-build）继承改写后的 sources。
ARG APT_MIRROR=""
RUN if [ -n "$APT_MIRROR" ]; then \
        sed -i "s|deb.debian.org|$APT_MIRROR|g" /etc/apt/sources.list.d/debian.sources; \
    fi \
    && apt-get -o Acquire::http::Timeout=20 -o Acquire::Retries=5 update \
    && apt-get -o Acquire::http::Timeout=20 -o Acquire::Retries=5 install -y --no-install-recommends \
        ca-certificates \
        curl \
        tini \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 1000 homeos \
    && useradd --system --uid 1000 --gid homeos --home-dir /home/homeos --create-home --shell /usr/sbin/nologin homeos

WORKDIR /app

# 运行期依赖：仓库根 requirements.lock（精确版本 + sha256 哈希），由两个后端 requirements.txt 合并生成，**不进镜像**。合并成一份是因为两个后端共用同一层，公共依赖各钉一个版本会产生解析冲突。
COPY requirements.lock /tmp/requirements.lock
ARG PIP_INDEX_URL=""
ARG PIP_VERSION

# --require-hashes: 锁中每一项哈希不匹配直接失败，拒绝锁外传递依赖--only-binary=:all: 强制只用轮子，避免 sdist 退回 Rust/C 编译
RUN pip install --upgrade --no-cache-dir "pip==${PIP_VERSION}" ${PIP_INDEX_URL:+--index-url $PIP_INDEX_URL} \
    && pip install --no-cache-dir ${PIP_INDEX_URL:+--index-url $PIP_INDEX_URL} --require-hashes --only-binary=:all: \
        -r /tmp/requirements.lock \
    && rm -f /tmp/requirements.lock \
    && rm -rf /root/.cache/pip

# Cython 编译后端（主应用与商店共用）PROJECT 必传（homeos / homeos-store），决定复制哪个后端源码。编译产物是纯 .so，.py 源码会被删除（加密）。
FROM base AS backend-build
ARG PROJECT
ARG BACKEND_PKG
ARG CYTHON_VERSION
ARG SETUPTOOLS_VERSION
ARG HOMEOS_VERSION=""
ARG PIP_INDEX_URL=""

RUN apt-get -o Acquire::http::Timeout=20 -o Acquire::Retries=5 update \
    && apt-get -o Acquire::http::Timeout=20 -o Acquire::Retries=5 install -y --no-install-recommends gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir ${PIP_INDEX_URL:+--index-url $PIP_INDEX_URL} "cython==${CYTHON_VERSION}" "setuptools==${SETUPTOOLS_VERSION}" \
    && rm -rf /root/.cache/pip

COPY ops/build/docker/compile_python.py /tmp/compile_python.py
COPY ops/__init__.py ./ops/
COPY ops/build/__init__.py ./ops/build/
COPY ops/build/container_entrypoint.py ./ops/
COPY ops/build/license_keys.py ./ops/build/
COPY ops/build/docker ./ops/build/docker
COPY package.json /tmp/package.json
# 源码落到同名语义化包目录，Cython 模块名取自路径
COPY ${PROJECT}/backend/${BACKEND_PKG} ./${BACKEND_PKG}
# 共享包 packages/shared_py → ./shared_py（PYTHONPATH=/app 下可直接解析）
COPY packages/shared_py ./shared_py

RUN case "$PROJECT" in \
        homeos) start=app ;; \
        homeos-store) start=store ;; \
        *) echo "未知 PROJECT='$PROJECT'：只认 homeos / homeos-store" >&2; exit 1 ;; \
    esac \
    && mkdir -p /app/image \
    && rm -f /app/ops/build/docker/compile_python.py \
    && version="${HOMEOS_VERSION}" \
    && if [ -z "$version" ]; then \
         version="$(sed -n 's/^  "version":[[:space:]]*"\([^"]*\)".*/\1/p' /tmp/package.json | head -n 1)"; \
       fi \
    && if [ -z "$version" ]; then echo "无法确定版本号：package.json 缺 version 且未传 --build-arg HOMEOS_VERSION" >&2; exit 1; fi \
    && printf '__version__ = "%s"\n' "$version" > "/app/${BACKEND_PKG}/_version.py" \
    && echo "后端构建版本：$version（$PROJECT → /app/${BACKEND_PKG}）" \
    && python /tmp/compile_python.py /app \
    && rm -f /tmp/compile_python.py \
    # 关键 .so 存在性断言
    && ls "/app/${BACKEND_PKG}"/main.*.so >/dev/null \
    && ls "/app/${BACKEND_PKG}"/run.*.so >/dev/null \
    && ls "/app/${BACKEND_PKG}"/__init__.*.so >/dev/null \
    && ls "/app/${BACKEND_PKG}"/_version.*.so >/dev/null \
    && ls /app/ops/container_entrypoint.*.so >/dev/null \
    && ls /app/ops/build/license_keys.*.so >/dev/null \
    && ls "/app/ops/build/docker/start_${start}".*.so >/dev/null \
    # 关键 .py 已删除断言（加密完整性）
    && test ! -f "/app/${BACKEND_PKG}/main.py" \
    && test ! -f "/app/${BACKEND_PKG}/run.py" \
    && test ! -f /app/ops/container_entrypoint.py \
    && ls /app/shared_py/__init__.*.so >/dev/null \
    # 产物里只允许 .so；多一个 .py/.pyc/.pyi/.md 都算加密没做完整
    && stray="$(find "/app/${BACKEND_PKG}" /app/ops /app/shared_py -type f ! -name '*.so' -print)" \
    && if [ -n "$stray" ]; then echo "产物里混入了非 .so 文件：$stray" >&2; exit 1; fi

# 瘦身：删临时文件、strip 符号表（保留 .dynsym 供 Cython import）
RUN rm -f /tmp/package.json \
    && rm -rf /root/.cache \
    && if command -v strip >/dev/null 2>&1; then \
         find /app -type f -name '*.so' -exec strip --strip-unneeded {} +; \
       fi

# 导出阶段：FROM scratch + 只 COPY /app，使 --output type=local 得到干净目录
FROM scratch AS backend-export
COPY --from=backend-build /app/ /


# 运行镜像运行阶段不编译源码，只组装 dist/ 里已构建好的加密后端 + 前端产物。

FROM base AS app

# APP_ENVIRONMENT=production 启用授权门禁/5xx 脱敏/MCP fail-closed HOMEOS_ASSETS_DIR 与 entrypoint 读同一个环境变量，避免两边漂移
ENV APP_ENVIRONMENT=production \
    HOMEOS_DATA_DIR=/data \
    HOMEOS_BACKUPS_DIR=/data/backups \
    HOMEOS_PORT=8801 \
    APP_PORT=8801 \
    HOMEOS_IMAGE_DIR=/app/image \
    HOMEOS_ASSETS_DIR=/app/assets \
    HOMEOS_FRONTEND_DIR=/app/dist \
    APP_CLIENT_KEYS_DIR=/data/client-keys \
    APP_LICENSE_SERVER_URL=\
    PYTHONPATH=/app

ARG BACKEND_PLATFORM=linux-amd64

RUN mkdir -p /data /data/backups /data/client-keys /run/secrets \
    && chown -R homeos:homeos /data /run/secrets /home/homeos

COPY --chown=homeos:homeos dist/homeos/backend/${BACKEND_PLATFORM} /app
COPY --chown=homeos:homeos dist/homeos/frontend /app/dist

# 内置素材：/app/assets-seed 是镜像种子（只读），首次启动由 entrypoint 复制到/app/assets（运行期实例目录，compose bind mount 宿主机 ./assets 到这里可覆盖）
COPY --chown=homeos:homeos homeos/assets /app/assets-seed
RUN mkdir -p /app/assets && chown homeos:homeos /app/assets \
    && test -f /app/assets-seed/logo/logo.svg \
    && test -d /app/assets-seed/backgrounds \
    && test -d /app/assets-seed/sounds \
    && test -f /app/assets-seed/fonts/catalog.json

RUN mkdir -p /app/image && chown homeos:homeos /app/image
COPY --from=caddy-bin /usr/bin/caddy /usr/bin/caddy
COPY ops/deploy/caddy/app.Caddyfile /etc/caddy/Caddyfile

EXPOSE 8801 8803
VOLUME ["/data", "/run/secrets"]

ENTRYPOINT ["/usr/bin/tini", "--", "python", "-c", "import ops.container_entrypoint as m; m.main()"]
CMD ["python", "-c", "import ops.build.docker.start_app as m; m.main()"]

# 同时探活应用 (8801) 与内置反代 (8803)
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=5 CMD curl -fsS "http://127.0.0.1:${APP_PORT:-8801}/health/ready" >/dev/null && curl -fsSk "https://localhost:8803/health/ready" >/dev/null


FROM base AS store

# 商店**没有**内置 Caddy 反代：HTTPS 由公网隧道/跳板机终止，镜像只提供 8802 HTTP 入口
ENV APP_ENVIRONMENT=production \
    STORE_DATA_DIR=/data \
    STORE_LICENSE_KEYS_DIR=/data/license-keys \
    APP_CLIENT_KEYS_DIR=/data/client-keys \
    STORE_HOST=0.0.0.0 \
    STORE_PORT=8802 \
    PYTHONPATH=/app

ARG BACKEND_PLATFORM=linux-amd64

RUN mkdir -p /data /data/license-keys /data/client-keys \
    && chown -R homeos:homeos /data /home/homeos

COPY --chown=homeos:homeos dist/homeos-store/backend/${BACKEND_PLATFORM} /app
COPY --chown=homeos:homeos dist/homeos-store/frontend /app/dist

EXPOSE 8802
VOLUME ["/data"]

ENTRYPOINT ["/usr/bin/tini", "--", "python", "-c", "import ops.container_entrypoint as m; m.main()"]
CMD ["python", "-c", "import ops.build.docker.start_store as m; m.main()"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=5 CMD curl -fsS "http://127.0.0.1:${STORE_PORT:-8802}/healthz" >/dev/null
