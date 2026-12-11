# HomeOS

面向 [Home Assistant](https://www.home-assistant.io/) 的本机仪表盘与中控。版本号的唯一来源是根 `package.json` 的 `version`（本文件不重复写版本号，避免与真源脱节）。

| 我想 | 做什么 | 去看 |
| --- | --- | --- |
| 改代码 | `bun install && bun run dev` | [§3](#3-本地开发) |
| 实时数据 / 静态资源问题 | 查两条 WS 通道与静态交付 | [§4](#4-运行时) |
| 改模型或材质 | 先看契约生成顺序 | [§5](#5-3d-studio-与模型库) |
| 改设置页某个面板 | 先看「设置页结构」与卡片约定 | [§2.3](#23-设置页结构) |
| 改工具链版本（Bun / Python / 基础镜像） | 先看唯一真源与跟随点 | [§7](#7-版本真源) |
| 装自己这台（含商店） | `docker compose up -d` | [§6](#6-部署) |
| 给客户装一台 | `docker compose -f docker-compose.app.yml up -d` | [§6](#6-部署) |

---

## 1. 入口

| 能力 | 路由 |
| --- | --- |
| 3D 仪表盘 | `/`、`/display/:projectId`、`/homeos/:name` |
| 户型绘制 | `/3d-studio` |
| 面板编辑器 | `/studio/editor`（从「设置 → 布局」进入） |
| 设备 | `/devices`、`/device` |
| 房间 | `/rooms` → 重定向 `/settings?tab=rooms` |
| 安防 / 通知 | `/security`、`/notifications` |
| 其它 | `/events`、`/earthquake-history`、`/mode-logs`、`/settings` |
| 内嵌 | `/embed/:id`、`/embed/movie-pilot` |
| 3D 舞台 | `/api/v1/modules/interaction3d/stage.html` |
| 认证外 | `/login`、`/register`、`/reset-password`、`/activate`、`/license-recovery` |

后端领域（`homeos/backend/src/domains/`，共 29 个）：

| 领域 | 内容 |
| --- | --- |
| `ha` | HA WebSocket 订阅 + REST 回退、实体目录、状态中枢、实时事件合批 |
| `entity_state` | 实体区域索引与引用、告警观察索引、热更新（共享状态本体在 `realtime/state_store.py`） |
| `security` / `alerts` | 布防、区域、告警规则与条件运算、安防事件 |
| `earthquake` | 地震预警（中国地震台网 / 四川局 / Wolfx EEW）、跨源去重 |
| `awareness` | STT / TTS / 语音指令 |
| `agent` | LLM 提供商、工具调用、IntentGate、快路径、执行实证、记忆；`learning/`（别名 / 房间默认 / 习惯候选）、`mcp/`（网关） |
| `device_profile` | 媒体 / 空调 / 热水器的类型确认、别名、房间默认设备、人工确认审计、Apple TV 控制 |
| `media` | Music Assistant 搜索 / 点歌 + MoviePilot 入库轮询 |
| `automation` | 自动化草案（只预览不写 HA）、发现与落地 |
| `notification` / `channels` | 通知持久化、去重与投递（Email / WebPush / 企微） |
| `logs` | 操作日志、事件分层、能耗采集与自愈（SGCC、异常跳变护栏） |
| `energy` / `water` | 用能聚合与报表、用水 / 水阀监测 |
| `home_mode` | 家庭模式、场景执行与回放 |
| `proxy` | 命令代理唯一出口（白名单、幂等、三态后置校验） |
| `backup` / `retention` | 自动备份、数据库留存清理 |
| `environment` | 室内环境子域容器：`circadian/`（昼夜节律）、`iaq/`（空气质量）、`weather/`（天气联动） |
| `ui_config` / `app_config` | 界面配置、系统参数校验与导入归一 |
| `license` | 授权校验与授权生命周期（商店侧客户端在 `license/store/`） |
| `studio3d` | 场景存档与户型文档 |
| `system` / `setup` / `device_timer` / `client_power` / `voice_device` | 运维与网络信息、首装向导、设备倒计时、终端电量与充放电、语音设备会话与唤醒 |

领域之外的运行期设施与能力：`platform/core/fonts`（字体子集）、`realtime/`（共享状态与实时网关）、`modules/interaction3d/`（3D 运行时数据面），以及 `agent` 内的 `lifestyle`（生活账户）。

另有 MCP 网关 `/api/v1/mcp`（+ `/sse`），鉴权为 IP 白名单 + `x-homeos-mcp-key`，不走 JWT/CSRF（见 CSRF 豁免表）。

## 2. 结构与约定

### 2.1 目录

```text
HomeOS/
├── homeos/                        # 主应用
│   ├── backend/src/               # FastAPI（包名 src）
│   │   ├── api/                   # 路由：auth / ha / projects / studio3d / mcp / device_profile / media / automation …
│   │   ├── domains/               # 领域服务（见 §1 领域表）
│   │   ├── platform/              # core（db / ha / entity / http / runtime）/ security
│   │   ├── realtime/              # Socket.IO 网关、状态中枢、订阅与广播、msgpack 兼容
│   │   ├── panel/ modules/        # 面板文档与 schema、interaction3d 运行时投放
│   │   └── bootstrap/             # 装配、中间件、静态挂载、lifespan、HA 状态副作用
│   ├── frontend/
│   │   ├── src/                   # app（路由/壳/指令）/ kernel（L0 设施）/ domain（L1 领域）
│   │   │                          # features（L2 业务）/ studio（3D 与面板）/ workers（入口 main.ts / App.vue）
│   │   ├── src/studio/            # 3D 创作、面板编辑器与渲染器、实时舞台（runtime/）
│   │   │                          # dashboard-editor：canvas/（画布逻辑）+ boot/（引导与卸载）
│   │   │                          # + inspectors/ popups/ shell/ workspace/ assets/ metadata/
│   │   ├── scripts/models/        # 模型库工具：重建、目录归位、契约与名字索引
│   │   ├── vite.config.ts         # 主应用构建（含资源版本戳、发布到 dist）
│   │   ├── vite.runtime.config.ts # 第二条构建：runtime/** 每个 .ts 一个入口
│   │   └── public/static/3d-studio/models/   # 336 个 id / 672 个 GLB（29 MB）
│   ├── assets-default/            # 随镜像烘焙的默认 UI 素材（容器内 /app/assets-default）
│   ├── data/                      # 源码态运行时数据（不入库；容器内 /data）
│   └── scripts/run.mjs            # TS 侧 prep / typecheck / build 编排
├── homeos-store/                  # 授权商店
│   ├── backend/src/               # api / commerce / licensing / payments / security / core / infra / ops
│   ├── frontend/
│   │   └── scripts/stage-plan.mjs # 首屏 3D 舞台示意图生成
│   └── data/ keys/local/          # 源码态运行时数据 + 开发态授权密钥
├── packages/
│   ├── shared/                    # @homeos/shared 前端共享契约包
│   │   └── scene/static/          # 场景 CSS / 字体的唯一真源
│   └── shared-py/                 # homeos_shared Python 共享包（构建期各自内联进 .so）
├── ops/
│   ├── gates.mjs                  # 门禁清单（唯一来源）
│   ├── dev.mjs / build.py / ports.mjs   # 本地联调 / 镜像与后端构建 / 端口唯一真源
│   ├── docker-pins.json           # 基础镜像 tag + digest 真源
│   ├── contracts/                 # feature_codes.json（能力码唯一真源，18 项 / 2 组）
│   │                              # artifact-versions.json（产物版本号唯一真源，生成两侧常量）
│   ├── checks/                    # 检查脚本，按域分目录：
│   │   ├── run_selftests.py        #   业务自检批量入口（`--module` / `--list`）
│   │   ├── business/               #   业务规则自检 + 共享骨架（`_selftest_harness.py`）
│   │   ├── frontend/               #   模板标签可达性、生命周期监听、契约守卫辅助
│   │   ├── contract/               #   跨端事件契约
│   │   ├── architecture/           #   工程台账断言 / 后端领域环
│   │   ├── comments/               #   注释审计（手动）
│   │   └── live/                   #   实机验收探针（需服务在跑，否则 SKIP）
│   ├── scripts/                   # 构建期与离线工具：CSS 压缩、预压缩 sidecar、时序表瘦身
│   ├── lib/                       # 解释器入口（py.mjs）、walk、vue-tsc 与 biome 包装
│   ├── release/                   # set-version.mjs
│   ├── dev/                       # clean-local.mjs
│   ├── deploy/                    # 公网接入与穿透示例、preflight.sh、run-backend.sh
│   └── ci/ docker/ caddy/ vite/   # 容器入口、Caddyfile、Vite 辅助、CI 脚本
├── assets/                        # 运行期可替换 UI 素材（挂载到 /app/assets）
├── backups/                       # 备份包落点（挂载到 /data/backups）
├── keys/                          # 授权公钥（私钥只在商店侧）
├── dist/                          # 构建产物（不入库；镜像只消费它）
├── docker-compose.yml             # 管理员这台：商店 + 主应用
├── docker-compose.app.yml         # 客户机：只有主应用
├── Dockerfile                     # 双目标运行镜像：--target app / --target store
└── package.json / bun.lock        # 版本号唯一来源 + 全仓唯一依赖锁
```

`homeos/data/` 与 `homeos-store/data/` 是源码态运行时数据，容器内对应 `/data`。

### 2.2 两个独立项目

| 项目 | 部署位置 |
| --- | --- |
| `homeos` | 每台客户机 |
| `homeos-store` | 厂商侧唯一一台 |

互不 import 后端包。主应用启动时 `GET /v2/keys` 取授权公钥并缓存到数据卷，之后商店不可达可离线启动。

| 服务 | 容器名 | HTTP | HTTPS | 入口 |
| --- | --- | --- | --- | --- |
| 主应用 | `homeos` | 8801 | 8803（自签，镜像内置 Caddy） | `/login` |
| 商店 | `homeos-store` | 8802 | —— | `/setup`、`/admin` |

容器名 / 镜像名 / 数据卷名里的 `homeos` 不改（改名即换卷，且 hostname 参与授权指纹）。

### 2.3 设置页结构

`/settings?tab=<id>` 是唯一入口，侧栏分 6 组（`features/settings/shell/nav.ts` 是标签与文案的唯一真源）：

| 组 | 标签 |
| --- | --- |
| 入门与连接 | 首装向导 / HA 连接 / 集成绑定 / 绑定清理 |
| 家居配置 | 房间配置 / 设备画像 / 生活账户 / 智能充放电 / 常用设备库 |
| 界面与体验 | 基础设置 / 仪表板编辑 / 面板部件 / 浮动组件 / 内嵌网页管理 |
| 自动化与安防 | 家庭模式 / 安防场景 / 自动化草案 |
| 感知交互 | 语音中心 / 智能管家 / 告警规则 / 媒体与入库 |
| 系统与账户 | 家庭状态 / 访问控制 / 方案与备份 / 授权状态 / 数据保留 / 运维诊断 / 网络信息 / 高级参数 |

面板约定（`features/settings/shared/` + `features/settings/shell/PageShell.vue`）：

- 外壳统一 `PageShell`（页头 + actions + 单/双列 `layout`）+ `SettingsCard`；
- 卡片开头优先用 `CardIntro`（图标球 + 眉标 + 标题 + 说明；26 处 / 19 个文件采用，新面板照抄即可）；
- 按钮只用 `settings-btn-accent / settings-btn-ghost`（紧凑档加 `settings-btn--sm`），高度取 `--control-height-*`；
- 颜色 / 时长只用 `--hos-*` / `--set-*` 令牌（约定，不再由门禁逐字面量扫描）；
- 断点用 `@container hos-canvas`，不写窗口 `@media`（约定，同上）。

开机氛围（原「素材库」入口已并入此处，不再有独立 Tab）：

- **基础设置 → 大屏背景**（`/settings?tab=general&section=backdrop`）：开灯 / 关灯两张图，
  写入布局的 `lightOnBackgroundUrl` / `lightOffBackgroundUrl`，随侧栏「保存布局」一起落库；
- 消费方是 `features/dashboard/shell/display-light-backdrop.ts`：总览首页由 `MainLayout` 铺在页面布局区域，
  独立整屏（`display` / `homeos`）由 `App.vue` 铺满视口；灯亮判定优先看收藏灯，否则看 `lightCount`；
- 图片存在「随包只读层（`homeos/assets/backgrounds`）+ 用户层（`data/ui-assets/backgrounds`）」，
  `/backgrounds/**` 分层取值；删随包图只写 `.hidden-assets.json`，升级不会复活；
- 旧链接 `?tab=assets` 会自动改写到 `tab=general&section=backdrop`（`LEGACY_TAB_SECTIONS`）；
- 状态图标素材库已下线：`/icons/**` 与 `/api/v1/config/icons*` 不再存在，历史 `icons/` 目录在
  启动时改名为 `.icons-retired`（`UiConfigStaticAssetService.retire_legacy_icon_assets`，只改名不删）。
- 保存口径两种：多数面板随布局一起保存（侧栏「保存全部」），列在 `INDEPENDENT_SAVE_TABS` 的面板
  自己即时保存、不受「保存全部」影响 —— 新增面板要先决定属于哪一类，别两边都写。

### 2.4 全局约定

- 产物只进根 `dist/`，镜像只消费它。
- 依赖只在仓库根装一份（`bun.lock` 唯一，子包无 `node_modules`）。
- 磁盘中文文件名、代码英文 id；存档 / 撤销历史 / 导出包按 id 引用。
- `docs/` 不入库（`.gitignore` 忽略）：可重跑产物（模型审计、重复代码报告）与本地分析笔记都放这里，随时可删。
- Python 解释器只走 `ops/lib/py.mjs`（`HOMEOS_PYTHON` → `.venv-store` → `python3`），脚本不写死路径。
- 门禁只登记在 `ops/gates.mjs`，workflow 不另抄命令。
- 四份「唯一真源」不要各写一份：端口 `ops/ports.mjs`、能力码 `ops/contracts/feature_codes.json`、基础镜像 `ops/docker-pins.json`、产物版本号 `ops/contracts/artifact-versions.json`。

## 3. 本地开发

依赖：Bun 1.4.5（根 `packageManager`）、Python 3.15（镜像 `PYTHON_IMAGE`）。端口真源：`ops/ports.mjs`。

```bash
bun install
bun run setup:hooks
bun run dev
bun run dev -- --lan     # 局域网
```

`setup:hooks` 装 `.githooks/`：`pre-commit` 拦场景生成物，`pre-push` 就地跑 `gate:static`（约 30s，
失败中止推送；`git push --no-verify` 跳过）。pre-push 对「即将推送的提交」验证：工作区干净就地跑，
否则在临时 worktree 里检出该提交再跑，避免被未提交的 WIP 误拦。

| 地址 | 用途 |
| --- | --- |
| 127.0.0.1:8805 | 主应用 HMR |
| 127.0.0.1:8806 | 商店 HMR |
| 127.0.0.1:8801/login | 主应用 API |
| 127.0.0.1:8802/setup | 商店 API |

`bun run dev` 自带 watch-build（`frontend/{src,public}` 与 `studio/runtime` → 根 `dist/`，刷新 8801 生效），`--no-watch-build` 关闭。只绑 `127.0.0.1`。

| 脚本 | 作用 |
| --- | --- |
| `dev:backend` | 只起两个后端 |
| `dev:frontend` / `dev:store` | 只起 Vite HMR |
| `dev:prepare` | 只装 `.venv-store` |
| `dev:runtime` | 只 watch runtime 构建 |
| `build` | 前端（Vite + CSS 压缩 + 预压缩）+ 后端（Cython `.so`）→ `dist/` |
| `build:app` / `build:store` | 单侧前端 |
| `check:dist-assets` | 校验 `.br` / `.gz` sidecar、压缩后的 static CSS/JS 与产物完整性（`minify-dist-assets --check` + `precompress-static --check` + `frontend-integrity --check`） |
| `image:app` / `image:store` | 组装运行镜像 |
| `set-version <x.y.z>` | 全仓版本槽位对齐 |
| `typecheck` | shared 构建 + 两个前端 `vue-tsc` |
| `typecheck:node` | vite 配置 / `ops` 脚本类型 |
| `lint:py` | `ruff check`（Python 唯一阻断项；类型检查无 `bun run` 入口，直接跑 `.venv-store/bin/pyright`） |

### 门禁

清单唯一来源 `ops/gates.mjs`（`--list` / `--list --json` 查）。共三组：

| 组 | 管什么 |
| --- | --- |
| `static` | 类型 / lint / 契约与结构守卫 / 依赖锁 / 业务自检（28 步） |
| `build` | 清 `dist` → 构建与产物断言 → 字体子集 → 静态产物处理（6 步） |
| `infra` | shellcheck / actionlint / compose / Caddy 格式与校验 / Cython（8 步） |

static 的步骤按**标签**分四类（`--list` 按此打印，`--tag` 可整类跑）：`types` / `lint` /
`contract` / `business`。新增 static 步骤必须在 `TAG_GROUPS` 里登记标签，
否则启动即报错 —— 分类过期比没有分类更糟。

`contract` 组在 2026-12 重新长出了一批**结构守卫**（它们断言的是「引用是否可达 / 契约是否
仍成立」，不是「代码长什么样」）：`check:contract-guards`（runtime 清单 / 包导出 / 分层守卫
本身有效 / 导入可解析 / 自定义元素已放行）、`check:studio-deps`（根代码不得深引 studio 内部）、
`check:ledgers`（工程台账的可执行断言）、`check:import-cycles`（后端领域环只减不增）、
`check:component-tags`（模板里的 PascalCase 标签必须能解析到绑定）、`check:lifecycle-listeners`、
`check:artifact-versions`、`check:model-artifacts`、`check:material-coverage`、`check:event-contract`。

### 批量入口与单项调试

`ops/checks/` 按域分 6 个目录（`architecture` / `business` / `comments` / `contract` /
`frontend` / `live`）。业务自检是 `business/*_selftest.py`，唯一入口 `run_selftests.py`；
单项调试用 `--module`（精确名优先、其余按子串）：
`bun run check:selftests -- --module device_profile_selftest`。

Python 脚本的 `PYTHONPATH`（仓库根 + 业务自检目录）由 `ops/lib/py.mjs` 统一注入 ——
脚本里不再各写 `sys.path.insert`。

```bash
bun run gate                 # static（默认）
bun run gate:fast            # 日常快检：static 的 types + lint
bun run check:selftests      # 业务规则自检
bun run check:selftests -- --module device_profile_selftest   # 单条（子串匹配）
bun run check:acceptance     # 实机验收探针（需先 bun run dev；服务未起时 SKIP）
node ops/gates.mjs --tag business         # 只跑某一类
node ops/gates.mjs --step selftests       # 按名字子串命中
node ops/gates.mjs --group static --jobs 1  # 串行逐条看
node ops/gates.mjs --list --json          # 机器可读
```

默认并行 4（`--jobs` / `HOMEOS_GATE_JOBS` 可改）；`build` / `infra` 有组内先后依赖，恒为串行。
并行模式下通过的步骤只留一行结果，失败才展开完整输出。缺工具本机 SKIP、CI 失败。

**两类检查的分工**（不要互相替代）：

| 命令 | 跑在 | 覆盖什么 | 不覆盖什么 |
| --- | --- | --- | --- |
| `check:selftests` | 进程内，无服务 | 纯逻辑 / 状态机 / SQL 行为（内存库） | 真进程、真 HTTP、真运行库 |
| `check:acceptance` | 对着**运行中**的服务 | 鉴权信封、真实库上的口径（如通知时间序列） | 需要 HA / 支付沙箱的场景 |

`check:acceptance` 在服务不可达时以退出码 3 结束，门禁记为 **SKIP** 而非 PASS ——
「没跑」和「跑过了」必须能区分。

2026-11-28 的瘦身把 `ops/checks` 下的**计数与基线类**工程门禁整体移除（前端分层像素门槛、
模型 GLB 审计基线、跨语言契约快照、AST 守卫、WS 鉴权扫描、浏览器冒烟、soak 及其全部基线
JSON）。2026-12 又按「只断言可验证事实、不设数字门槛」的口径补回了一批结构守卫（见上一节的
`contract` 组），但**没有**恢复任何需要重录基线的棘轮。

已删除且未恢复的门禁（连同脚本、基线、`package.json` 条目）：代码量总量（`check:code-size`）、
单文件行数审计（`audit:file-size`）、巨型文件扇出审计（`audit:giant-files`）、
重复代码棘轮（`check:duplicates`）、别名 / 性能反模式计数（`check:aliases` /
`check:perf-ratchet`）、命名与目录形态（`check:naming`）、覆盖率棘轮（`check:coverage`）、
视觉回归（`check:visual`）、可访问性基线（`check:a11y`）、Web Vitals（`check:vitals`）、
HTTP 微基准（`check:perf-http`）、依赖许可证审计（`check:licenses`）、突变测试套件、
四类后端计数棘轮（静默 except / 裸 `create_task` / 中文 `HTTPException` / `os.getenv` 白名单）、
路由数量与接口覆盖率快照（`check:routes` / `check:store-routes` / `check:api-contract` /
`check:frontend-coverage`）、`any` 计数、前端 / 后端函数复杂度、硬编码样式、UI 溢出、
CSS 重复、CSS 令牌、画布断点、Studio 拆分预算、0.8.9 对齐、后端热点字节预算、bundle 体积预算。
它们共同的问题是把「代码长什么样」固化成像素或数字门槛，而门槛只能靠不断重录基线维持 ——
与「不设巨型文件定义」是同一条原则。一次性工具（`ops/scripts/codemod/`、`ops/bench/`）也一并删除。

**行数不作任何判据**：项目不再统计单文件行数，也不再设「巨型文件」定义；
按行数或扇出取证的手动入口已一并删除，不维护任何体量基线。

`check:toolchain` 已随工程门禁移除；三条版本线（Bun / 基础镜像 / Python）的真源不变：根
`packageManager`、`ops/docker-pins.json`、workflow 的 `bun-version` / `python-version`。

`ruff.toml` 的 `target-version` 与 `pyproject.toml` 的 `requires-python` 是**声明**，允许落后运行时一个 minor
（上游工具链常还没支持最新 minor，强行要求相等会把「升 Python」卡在工具上），但绝不允许超前 ——
超前等于放行跑不了的语法。

业务规则层「跑断言」的门禁是 `ops/checks/business/*_selftest.py`（标准库 + 运行期依赖，不需要 pytest）。
`check:selftests` 串起 `ops/checks/business/` 下全部业务自检模块（数量以
`node ops/lib/py.mjs ops/checks/run_selftests.py --list` 为准，不在文档里手写），单项调试用 `--module`
（`bun run check:selftests -- --module device_profile_selftest`）：

- 设备画像（58 项）：分类规则、别名归一与房间作用域、在线 / 可用二分、确认与审计、
  房间默认设备校验、climate / water_heater 命令校验、快路径不 fail-open；
- 备份（29 项）：排除项语义（`backups/` 永不算业务数据）、超限报错必须点名占位最大项、
  迁移快照按字节预算清理且永不清空；
- 事件日志（37 项）：能耗副作用失败时**不得**重复写事件日志、批内去重、清空世代，以及
  「保留策略的键 / 表 / 时间列必须三处对齐」（写错列名会静默删 0 行）。
- 其余：用水 / 用能 / 室内环境监测、电价与逐小时聚合、昼夜节律、日出日落、安防进入延时、
  设备倒计时、通知静音、公开配置、商店入口、UI 素材、设备时序、来源判定、命令出口。
- 修复回归（每项都钉住一个已修缺陷）：危险联动关阀服务名、实时订阅范围与背压 sid、
  通知统计时间解析、能耗报表口径与小时桶护栏、智能管家工具准入、告警升级与 EEW 去重、
  商店资金与授权口径、商店资金流程、自动化草案归属。

合并只改执行方式：省掉重复的解释器启动与导入，断言一条不少；失败仍按模块名定位。
其余 `check:*` 都是「读源码 / 读产物做不变量断言」（几何、场景载荷、状态游标等）。

### 前端样式与可访问性（按需审计，不进 `gates`）

```bash
bun run audit:frontend          # 三份报告 → docs/analysis/frontend-audit-<date>/
bun run audit:frontend:check    # 只对 P0/P1 失败（缺可访问名、伪模态、跨 chunk 重复…）
bun run audit:frontend:baseline # 存一份体积 / 问题数基线
bun run audit:frontend:diff     # 与基线逐项对比
```

三个只读脚本在 `ops/checks/frontend/`：`style-audit`（未定义变量、裸 `z-index`、
重复声明块、布局属性过渡、硬编码色密度）、`layout-audit`（模态三件套、表单可访问名、
列表 key、异步入口防连点）、`perf-audit`（跨 chunk 的 CSS 重复、`index.html` 里的
路由私有样式、body 级浮层脱离性能分档、`deep: true` 清单）。

**为什么不并入 `ops/gates.mjs`**：上面「已删除的门禁」里有一整批样式类门槛，删除的
理由是「把代码长什么样固化成数字门槛」。这里刻意只把**可判定的缺陷**（缺可访问名、
声明了 `aria-modal` 却没有焦点陷阱、同一份 CSS 被两个路由各打包一次）算作失败，
颜色数量、`!important` 条数这类**只记录不断言**，且报告落在 gitignore 的 `docs/` 下，
不产生需要重录的基线文件。

三条约定（新增代码请遵守，审计器会盯着）：

1. **模态三件套**：声明 `role="dialog"` + `aria-modal="true"` 的浮层，必须同时有
   焦点陷阱（`useFocusTrap` 或原生 `<dialog>.showModal()`）、背景隔离
   （`useBackgroundInert`）、滚动锁（`useBodyScrollLock`）。非模态浮层（锚定弹层、
   公告卡、停靠面板）**不要**声明 `aria-modal` —— 那会让读屏谎称整页不可用。
   Esc 一律走 `useEscLayer`，不要各自在 `window` 上加 `keydown`。
2. **浮层与性能分档**：`Teleport to="body"` 的浮层不在 `.app-shell` 子树里，
   `.perf-low` 够不到。分档同时写 `html[data-perf]`（`applyPerfTierDocument`），
   新增的降级规则必须两种选择器都写。
3. **CSS 归属**：一份样式被两个以上**路由组件**引用时，走一个只做 `import './x.css'`
   的 loader 模块，不要在两边 `<style>` 里各 `@import` —— 否则构建后会在两个异步
   chunk 里各存一份（`devices-theme-loader.ts` 是范本）。

审计器里有两张豁免表（`INTENTIONAL_DUPLICATES` / `INTENTIONAL_LAYOUT_TRANSITIONS`），
每条都必须写清「为什么不能合并 / 不能改成 transform」。加新条目要求同样的理由，
不允许只写「已知」。

另有两类**文件内声明**，用于「数量本身就是债务、但此刻不该机械替换」的情况。
两者都必须写理由，且计数仍会进 `baseline.json` 供趋势跟踪：

| 标记 | 用在哪 | 效果 |
| --- | --- | --- |
| `/* important-rationale: … */` | `!important` ≥25 的文件 | 该文件不再报 `important-density`；未写标记的热点仍会报 |
| `/* color-debt: … */` | 裸色值密集的文件 | 不再报 `hardcoded-color-density` / `color-token-debt`；计数留在审计 meta |

写标记的门槛是「能说清为什么不改」，不是「嫌它烦」：例如渲染层的材质配色与几何数据强耦合，
或者玻璃层刻度与设计系统的 `--hos-line-*` 并不重合（机械替换会整体改变层次）。

**已声明的技术债**（写在各文件头部，改这些文件前先读一遍）：

- `public/static/{app,renderer,3d-studio/studio,modules/interaction3d/natural-theme}.css`
  与 `studio-window-designer.css`：整层遗留外观/渲染材质配色；
- 六个设置与安防特性表（`security` / `alert-rules` / `diagnostics-theme` /
  `settings-agent-panel` / `layout-panels` / `setup-wizard`）：白色/黑色 alpha 玻璃刻度；
- `!important` 热点：`studio/chrome/chrome.css`（外壳栅格 vs 预装样式表）、`3d-studio/studio.css`
  （预装侧需与接管侧同步）、`renderer.css`（压过运行时内联）、`stage.css`、`main.css`
  （性能分档 + 无障碍兜底）。

### 调试

`bun run dev -- --debug` → attach 主应用 `8811`、商店 `8812`（首次会装 debugpy）。端口占用时 `pkill -f ops/dev.mjs`。

首次联调：`/login` 建本机账号（验证码由商店代发）→ `/activate` → 商店 `/setup` 建管理员、`/admin` 配 SMTP 与支付 → 下单拿码后回来填下单邮箱 + 激活码 → 配 HA → `/3d-studio` 保存户型。激活码按商店下单邮箱归属。

## 4. 运行时

| 通道 | URL | 用途 |
| --- | --- | --- |
| 实体流（Socket.IO） | `/socket.io/` | 全量快照 + 增量 delta，`since` / `lastEventId` 续传 |
| 舞台流（原生 WS） | `/api/v1/ws/runtime` | 按订阅集合下快照 + 增量，一槽多分片、`update_subscription` |
| MCP | `/api/v1/mcp`（+ `/sse`） | IP 白名单 + `x-homeos-mcp-key` |

bfcache 交接在 `kernel/page-cache-lifecycle.ts`：`pagehide(persisted)` / `freeze` 断开并保留订阅，`pageshow(persisted)` / `resume` 重连。`Page entered Back-Forward Cache` 是 Chrome 149+ 预期行为，JS 侧消不掉。

静态交付三层：

| 机制 | 真源 |
| --- | --- |
| 内容哈希文件名 `/static/assets/<name>-<hash>.js` | Vite |
| 稳定 URL 补 `?v=<revision>` | `writeResourceVersion()` → `resource-version.json` → `frontend_resources.py` |
| 预压缩 sidecar `.br` / `.gz`（同目录同名同 mtime） | `ops/scripts/precompress-static.mjs` |

`/static/vendor/<lib>/<版本>/` 发 `immutable`（一年）。`sw.js` 缓存名 = revision。

`studio/runtime/**` 是第二条构建：每个 `.ts` 是入口，按 `/api/v1/modules/interaction3d/<相对路径>.js` 投放，**URL 即公网路径**。

### 4.1 几条不轻易改的语义

| 位置 | 语义 | 为什么 |
| --- | --- | --- |
| `domains/proxy/command_proxy.py` | 所有下发走唯一下发出口；`policy` 默认 `"http"`（白名单 + 字段校验），已校验的管家通道显式传 `"agent"` | 「忘传参数 = 最严」，新增通道不会静默漏校验 |
| `domains/ha/integration/live_events.py` | 状态事件先合批再落库 / 广播（默认 16ms 窗口，按实体取最后一条） | 场景切换一次推上百条，逐条事务 + 逐条广播会写放大成卡顿 |
| `domains/device_profile/` | 空调 / 热水器 kind **恒为 unknown 直到人工确认**；确认即真相，规则不再覆盖；`available`（在线）与 `usable`（可自动选中）分开 | 猜错形态会把 `hvac_mode` 发给地暖；把「待确认」当「不可用」会让面板误导 |
| `domains/device_profile/` 别名 | 只匹配**已确认**画像，且优先限定在用户提到的房间内 | 「卧室冷气」不能命中客厅的同名别名 |
| `domains/logs/` 显示行与能耗记账 | 两条路径**各自独立容错**：显示行提交后，能耗失败只损失记账，绝不能让整批回灌 | 回灌会重写已提交的行 —— 11-18→11-21 的 1200 万行重复就是这么来的（`event_logs` 1222 万行里只有 4365 条真事件，库涨到 9.9 GB） |
| `domains/logs/` 批内去重 | 同一 `(实体, 时刻, 变化)` 在一批里只写一条 | 上游重复投递不该等比例放大表体积 |
| `platform/core/db/retention.py` | 保留策略的「键 / 表 / 时间列」三处对齐（时序表是 `changedAt`，不是 `createdAt`） | 写错列名不报错，只会每轮静默删 0 行：表一直涨，面板显示「已清理」 |
| `domains/agent/runtime/fast_path*` | 只做确定性解析；有任何画像 / 多候选疑义就返回 `None` 交给 LLM | 快路径宁可不答，也不能猜错设备 |
| `domains/agent/learning/` | 别名 / 房间默认按 `household` 共享，偏好按 `user:{id}` 隔离 | 设备叫法是一家人的常识，偏好是个人习惯 |

### 4.2 语音终端接入

这里的「终端」是**能主动发 HTTP 请求的设备**（ESP32 / 自研网关 / 树莓派）。
小米、天猫、HomePod 这类成品音箱**不适用**：它们只连厂商云，没有「把语音转发给自有服务器」
的接口。成品音箱仍然能当播报喇叭（「设置 → 语音 → 播报输出」选 media_player），那是另一条链路。

终端用**设备凭证**调用 `/agent/voice-chat`，不走登录 Cookie（终端上没有浏览器会话）：

```
管理端「设置 → 语音 → 语音终端」生成配对码（10 分钟，一次性）
  → 终端 POST /api/v1/agent/voice-devices/pair      {pairingCode, voiceGatewayId, voiceDeviceId}
  → 终端 POST /api/v1/agent/voice-devices/renew     {deviceCredential} → 15 分钟 accessToken
  → 终端 POST /api/v1/agent/voice-chat              Authorization: Bearer <accessToken>
```

没有硬件时可用面板里的「本机模拟配对（调试）」按钮：它用 `gw-local-test` / `spk-local-test`
调一次真实的 `pair`，验证「发码 → 换凭证 → 列表出现 → 吊销」整条链路（创建的是**真实**授权，
测完点吊销即可）。

| 语义 | 落点 |
| --- | --- |
| 三把凭据（配对码 / 设备凭证 / 访问令牌）只存 sha256 | `domains/voice_device/service.py` |
| 配对码一次性、过期整行删除、同设备重配对即吊销旧凭证 | 同上（条件更新 + 同设备互斥） |
| 唤醒词真源在语音网关，本地只镜像；写入带 `expectedVersion` CAS | `domains/voice_device/wake_words.py` |
| 「允许语音添加唤醒词」逐台开关；加词是**追加**不是替换 | `wake_word_flow.py` |
| 「退下 / 结束对话 / 晚安」→ `terminalActions: [end_conversation]` | `domains/agent/runtime/service.py` |
| 「发到手机」按终端默认接收人 / 点名，只推该账号的 WebPush 设备 | `agent/tools/notify.py` + `domains/channels/providers.py` 的 `send_text(user_ids=…)` |

网关未配置时唤醒词只在「语音交互 → 唤醒词」本地保存，配对与对话不受影响。变量见 `.env.example` 的 G 段。

`/api/v1/agent/voice-devices/pair|renew|unlink` 与 `/agent/voice-chat` 在 CSRF 豁免表里（`platform/security/csrf.py`）：
它们用 Bearer 凭证鉴权，双提交校验只会把配对流程锁死。

## 5. 3D Studio 与模型库

创作页与展示页共用 `buildStudioScene`。根应用只 `import '@/studio'`，不直达 `@/studio/**` 内部实现。

### 模型库

`homeos/frontend/public/static/3d-studio/models/`：3 个一级分区、32 个二级目录、340 个 id、680 个 GLB（30 MB）。

- 每 id 两文件：`<中文名>-lite.glb`（首选）、`<中文名>.glb`（兜底）。
- 磁盘中文名、代码英文 id；映射在 `loaders/external-models/model-asset-folders.ts` + `model-file-names.generated.ts`。
- `MODEL-NAMES.md` 由 `bun run index:model-names` 生成。
- 物品模型 16 族 / 64 类型分支（`items/builders.ts` 的 `ITEM_MODEL_FAMILIES` + `items/*.ts`），族序即命中优先级，重排前先确认没有交叠条件。
- vendor：three 0.187.0、hls.js 1.7.5、meshoptimizer 0.25、mdi 7.4.47、meteocons。

新增模型：`model-asset-folders.ts` 登记 id → 放两个 GLB → `StudioView.vue` 加 `data-library-name` 卡片 → `index:model-names`。

### 材质契约（生成物）

| 文件 | 生成方式 |
| --- | --- |
| `specs/model-material-audit.json`（**入库**） | `build:material-audit`（从磁盘 GLB + 运行时角色解析器合成；`target` 沿用上一版契约；内容未变时输出逐字节不变） |
| `model-slot-contracts.json` | `build:slot-contracts`（**输入**上一行的审计快照） |
| `specs/model-specs.json` | `build-model-specs.mjs --write` |
| `model-slot-roles.generated.ts` / `legacy-material-aliases.generated.ts` | 生成器已随 `ops/checks/studio` 移除；文件保持已提交版本 |

2026-11-28 的瘦身移除了 GLB 审计与槽位修复工具（`audit_glb_*` / `repair_glb_material_slots`）
及其基线。`build:material-audit` 是 2026-12 补回的**最小替代品**：它只重建「角色 / 表面 /
嵌入 PBR / 几何指纹」这些可推导的事实，不复制人工裁定 —— 所以新增模型（如
`outdoor-camera` / `spiral-stairs`）现在可以自己走进契约。

> 审计快照已从 `docs/model-audit/`（整个 `docs/` 在 `.gitignore` 里）**挪到 `specs/` 入库**：
> 放在 `docs/` 意味着干净检出时 `build:slot-contracts` 永远报「缺少审计快照」，契约就
> 只能停在旧版本。现在两个生成器的输出都是确定性的（`generatedAt` 默认沿用已有快照），
> 因此可以用 `bun run check:model-artifacts` 在 CI 里比对「已提交的三份产物是否与磁盘 GLB 一致」。
>
> 材质角色 / 主题槽 / 面板分组的一致性由 `bun run check:material-coverage` 把关
> （覆盖率、零覆盖模型、错配进 `wall` 的槽、面板「其它部件」角色、主题槽的调色板键）。
>
> **已退役的资产**登记在 `model-asset-folders.ts` 的 `RETIRED_MODEL_ASSET_IDS`
> （目前只有 `floor-lamp` —— 落地灯旧版，已被 `floorlamp` 顶替）。文件留在磁盘备查，
> 但不再进契约 / 规格 / 审计；用显式清单而不是「注册表里没有就跳过」，是为了让
> **漏登记**仍然报错。

### 模型工具

| 命令 | 作用 |
| --- | --- |
| `organize:models` / `index:model-names` | 迁移目录 / 生成索引（生成物，需提交） |
| `rebuild:items` | 按配方重建精修件 |

GLB 审计门禁与 `audit_glb_*` 已随 `ops/checks/studio` 移除；模型坏了直接重导出或 `rebuild:items`。

### 备份包含什么

`domains/backup/business_backup.py` 的口径是「配置 + 实体目录」，**不是**整机快照：

| 进包 | 不进包 |
| --- | --- |
| 数据库（清空历史 / 时序 / 运行时缓存 / 授权表后） | `data/backups/`（迁移快照与备份包自身） |
| `secrets/` 中的 HA 令牌密钥 | `secrets/license_credentials.key`、`instance-id`、`hardware-fallback-id`（授权相关） |
| `assets/`、`studio3d/`、`exports/`、场景与窗帘记忆 | `cache/`、`logs/`、`backup-work/`、`backup-recovery/` |
|  | `event_logs`、`notifications`、能耗与时序、`agent_context_timeline`、`agent_task_execution_logs`、`sessions`、HA 目录缓存、`license_state` |

判据是「换机后是否仍然有意义」：配置、用户、设备画像、别名、场景要留；「什么时候什么变成了什么」
不要 —— 那是本机的观测历史，不是家的配置。表的清单在 `domains/backup/scope.py`（`EXCLUDED_DB_TABLES`）。

**商业授权不进包**：授权按本机硬件指纹绑定，换机必须重新激活，激活码 / 租约 / 令牌不应随
备份文件流转。恢复侧同样不动授权：整库替换后把恢复前的 `license_state` 与授权文件原样写回
（`_apply_local_license` / `_restore_auth_files`），旧版本的包带着授权也不会覆盖本机状态。

两条容易踩的边界：

- **排除项必须覆盖 `data_dir/backups`**。迁移前快照默认落在 `backups/schema/*.db`，每份都是整库的
  `VACUUM INTO` 副本；漏排时备份会把自己装进去（实测 9.9 GB 的库被收成 54 GB 而失败）。
- **上限是「展开后 4 GB / 50000 文件」**，超限报错必须点名占位最大的几项，否则排查只能靠猜。
  `check:selftests -- --module backup_selftest` 钉住这两条。
- **历史表要同时有保留策略**。`agent_context_timeline` 曾既进备份又无清理（2 个多月 224 万行 /
  0.94 GB）；现在它已不进包，并在「数据保留」里有一行可调（默认 30 天），
  `check:selftests -- --module event_log_selftest` 钉住「键 / 表 / 时间列」对齐。

## 6. 部署

| 文件 | 起什么 | 给谁 |
| --- | --- | --- |
| `docker-compose.yml` | 商店 + 主应用 | 管理员这台 |
| `docker-compose.app.yml` | 只有主应用 | 客户机 |

前者商店与主应用同机（`http://homeos-store:8802`）；后者商店地址为公网域名。

环境变量、内网 HTTPS 与 SNI、穿透、备份与升级、排错：见 `.env.example`（101 个变量，分 A–H 八段）与两个 compose 的注释。模板里不允许出现没有读取方的键。

镜像：`bun run build` → `bun run image:app` / `image:store`。基础镜像按多架构 digest 钉死，真源 `ops/docker-pins.json`。

## 7. 版本真源

| 值 | 真源 | 消费方 |
| --- | --- | --- |
| 产品版本 | 根 `package.json` | `set-version.mjs` 同步各槽位；`_version.py` 构建期生成 |
| JS 依赖 | `package.json` + `bun.lock` | 全仓（hoisted） |
| Bun | 根 `packageManager`（`homeos-store` 另有 `engines`）；CI 的 `bun-version` 必须跟随 | workflow `bun-version` |
| Python 解释器 | `ops/docker-pins.json` 的 `python` 标签 | `Dockerfile` 的 `PYTHON_IMAGE`、workflow 的 `python-version`、`ruff.toml` / `pyproject.toml` 的声明（允许落后一个 minor） |
| Python 依赖 | 两个 `requirements.txt` | `python_lock.py` → 根 `requirements.lock`（49 项 + sha256），构建按 `--require-hashes --only-binary=:all:` 装 |
| 基础镜像 digest | `ops/docker-pins.json` | Dockerfile ARG / compose / `ops/build.py` |
| 端口 | `ops/ports.mjs` | dev 脚本 / compose |
| 设置页标签与文案 | `features/settings/shell/nav.ts`（表本体在 `kernel/registry/settings-nav.ts`） | 侧栏 / 页头 / 深链 |
| 能力码 | `ops/contracts/feature_codes.json` | 授权校验（18 项 / 2 组） |
| 产物版本号 | `ops/contracts/artifact-versions.json` | 生成 `artifact-versions.ts` / `artifact_versions.py`；`check:artifact-versions` 比对生成物 |

改 Python 依赖必须 `python3 ops/ci/python_lock.py generate`（单包 `--upgrade-package <名>`），否则 `check:python-lock` 与镜像的哈希校验都会失败。`overrides` 与子包声明要一起改。

镜像装依赖同时要求 `--require-hashes` 与 `--only-binary=:all:`：前者校验下载物的哈希，后者禁止任何「没有兼容轮子就退回源码编译」的降级 —— 两件事独立，只靠前者时，锁里同时钉了 sdist 哈希的包会静默走源码编译，而 base 阶段没有 C/Rust 工具链，失败点会停在编译器上而非真因（基础镜像 glibc 太旧，见 `Dockerfile` 里 trixie 那段）。因此**升级基础镜像或改 Python minor 时必须核对锁里每个包是否都有匹配的轮子**：比 `manylinux_2_<N>` 的 N 还低的 glibc 会让对应包直接装不上。

## 8. 文档

| 文档 | 内容 |
| --- | --- |
| `ops/gates.mjs` | 门禁清单 |
| `ops/docker-pins.json` | 基础镜像 tag / digest |
| `ops/ports.mjs` | 端口表（含归属 dev / proxy / debug） |
| `ops/contracts/` | 能力码与产物版本号的唯一真源 |
| `MODEL-NAMES.md` | 模型中文名索引（生成，`index:model-names`） |
| `STRUCTURE-DECISIONS.md` | 结构治理的「不改清单」与判据（URL 契约区、刻意保留的形态、已做的合并） |
| `docs/engineering/` | 命名与分层约定、桶名扫尾台账、Vue 改名映射（本地，不入库） |
| [`meshoptimizer LICENSE`](homeos/frontend/public/static/vendor/meshoptimizer/0.25/LICENSE.md) | 第三方许可（勿改） |
| `.env.example` | 全部环境变量 |

**入库**的 `.md` 只有四个：本文件、`STRUCTURE-DECISIONS.md`、`MODEL-NAMES.md`（生成）、
`meshoptimizer LICENSE.md`（第三方）。不另维护文档副本：约定写在门禁脚本，部署信息写在
compose 与 `.env.example`。`docs/` 被 gitignore 忽略，只放可重跑产物与本地分析笔记，不入库、
不作为契约。

| 工作流 | 触发 | 内容 |
| --- | --- | --- |
| `checks.yml` | push 到 main、PR、`workflow_call`、手动 | static / build / lint-infra 三个 job |
| `docker.yml` | 手动 | amd64 + arm64 → GHCR；发版前经 `workflow_call` 复用 checks |
| `audit.yml` | 每周一 03:17 UTC、手动 | `bun audit --production`、`pip-audit`、`detect-secrets` |
