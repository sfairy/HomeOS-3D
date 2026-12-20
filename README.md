# HomeOS

面向 [Home Assistant](https://www.home-assistant.io/) 的本机仪表盘与中控。版本号唯一来源是根 `package.json` 的 `version`。

| 我想 | 去看 |
| --- | --- |
| 改代码 / 本地启动 | [§3 本地开发](#3-本地开发) |
| 查实时数据通道与静态资源 | [§4 运行时](#4-运行时) |
| 改设置页 | [§2.3 设置页结构](#23-设置页结构) |
| 改 3D 模型、材质或户型逻辑 | [§5 3D Studio 与模型库](#5-3d-studio-与模型库) |
| 查备份口径 | [§6 备份](#6-备份) |
| 部署（本机或客户机） | [§7 部署](#7-部署) |
| 改工具链版本 | [§8 版本真源](#8-版本真源) |

---

## 1. 入口

| 能力 | 路由 |
| --- | --- |
| 3D 仪表盘 | `/`、`/display/:projectId`、`/homeos/:name` |
| 户型绘制 | `/3d-studio` |
| 面板编辑器 | `/studio/editor`（从「设置 → 布局」进入） |
| 设备 | `/devices`、`/device` |
| 房间 | `/settings?tab=rooms` |
| 安防 / 通知 | `/security`、`/notifications` |
| 其它 | `/events`、`/earthquake-history`、`/mode-logs`、`/settings` |
| 内嵌 | `/embed/:id`、`/embed/movie-pilot` |
| 3D 舞台 | `/api/v1/modules/interaction3d/stage.html` |
| 认证外 | `/login`、`/register`、`/reset-password`、`/activate`、`/license-recovery` |

后端领域（`homeos/backend/src/domains/`，共 33 个）：

| 领域 | 内容 |
| --- | --- |
| `auth` | 账号资料纯函数（头像校验等） |
| `contracts` | 跨领域纯契约层（能力码、事件日志、能耗规则、场景组件等） |
| `ha` | HA WebSocket 订阅 + REST 回退、实体目录、状态中枢、实时事件合批 |
| `entity_state` | 实体区域索引与引用、告警观察索引、热更新（共享状态本体在 `realtime/state_store.py`） |
| `security` / `alerts` | 布防、区域、告警规则与条件运算、安防事件 |
| `earthquake` | 地震预警（中国地震台网 / 四川局 / Wolfx EEW）、跨源去重 |
| `awareness` | STT / TTS / 语音指令 |
| `agent` | LLM 提供商、工具调用、IntentGate、快路径、执行实证、记忆；`learning/`（别名 / 房间默认 / 习惯候选）、`mcp/`（网关） |
| `device_profile` | 媒体 / 空调 / 热水器的类型确认、别名、房间默认设备、人工确认审计、Apple TV 控制 |
| `media` | Music Assistant 搜索 / 点歌 + MoviePilot 入库轮询；`lifestyle/`（影音场景） |
| `automation` | 自动化草案（只预览不写 HA）、发现与落地 |
| `notification` / `channels` | 通知持久化、去重与投递（Email / WebPush / 企微） |
| `logs` | 操作日志、事件分层、能耗采集与自愈（SGCC、异常跳变护栏） |
| `energy` / `water` | 用能聚合与报表、用水 / 水阀监测 |
| `home_mode` | 家庭模式、场景执行与回放 |
| `interaction3d` | 3D 交互增量包：配置校验、控件投影、控制指令与渲染缓存 |
| `proxy` | 命令代理唯一出口（白名单、幂等、三态后置校验） |
| `backup` / `retention` | 自动备份、数据库留存清理 |
| `environment` | 室内环境子域容器：`circadian/`（昼夜节律）、`iaq/`（空气质量）、`weather/`（天气联动） |
| `ui_config` / `app_config` | 界面配置、系统参数校验与导入归一 |
| `license` | 授权校验与授权生命周期（商店侧客户端在 `license/store/`） |
| `studio3d` | 场景存档与户型文档 |
| `projects` | 仪表盘项目保存与校验用例（由 `api/projects.py` 下沉） |
| `system` / `setup` / `device_timer` / `client_power` / `voice_device` | 运维与网络信息、首装向导、设备倒计时、终端电量与充放电、语音设备会话与唤醒 |

## 2. 结构

前端路径如无特别说明，均相对 `homeos/frontend/src/`；§5 内部路径相对 `homeos/frontend/src/studio/`。

### 2.1 目录

```text
HomeOS/
├── homeos/                        # 主应用
│   ├── backend/src/               # FastAPI（包名 src）
│   │   ├── api/                   # 路由层
│   │   ├── domains/               # 领域服务（见 §1）
│   │   ├── platform/              # core（db / ha / entity / http / runtime / fonts）/ security
│   │   ├── realtime/              # Socket.IO 网关、状态中枢、订阅与广播
│   │   ├── panel/                 # 面板文档与 schema
│   │   └── bootstrap/             # 装配、中间件、静态挂载、lifespan
│   ├── frontend/
│   │   ├── src/                   # app / kernel / domain / features / studio / workers
│   │   ├── scripts/models/        # 模型库工具：重建、目录归位、契约与名字索引
│   │   ├── vite.config.ts         # 主应用构建（资源版本戳、发布到 dist）
│   │   ├── vite.runtime.config.ts # 第二条构建：runtime/** 每个 .ts 一个入口
│   │   └── public/static/         # 3D 模型与静态资源
│   ├── assets-default/            # 镜像内置默认 UI 素材（容器内 /app/assets-default）
│   ├── data/                      # 源码态运行时数据（不入库；容器内 /data）
│   └── scripts/run.mjs            # TS 侧 prep / typecheck / build 编排
├── homeos-store/                  # 授权商店
│   ├── backend/src/               # api / commerce / licensing / payments / security / core / infra / services
│   ├── frontend/scripts/stage-plan.mjs   # 首屏 3D 舞台示意图生成
│   └── data/ keys/local/          # 源码态运行时数据 + 开发态授权密钥
├── packages/
│   ├── shared/                    # @homeos/shared 前端共享契约包（scene/static/ 为场景 CSS / 字体真源）
│   └── shared-py/                 # homeos_shared Python 共享包（构建期内联进 .so）
├── ops/
│   ├── gates.mjs                  # 门禁清单（唯一来源）
│   ├── dev.mjs / build.py / ports.mjs   # 本地联调 / 镜像与后端构建 / 端口真源
│   ├── docker-pins.json           # 基础镜像 tag + digest 真源
│   ├── contracts/                 # 跨端契约真源（能力码、产物版本号、嵌入规则、HTTP 文案、go2rtc 样例）
│   ├── checks/                    # architecture / business / contract / frontend / live
│   ├── scripts/ lib/ release/ dev/ deploy/  # 脚本 / 共享库 / 发布 / 本地清理 / 部署辅助
│   └── ci/ docker/ caddy/ vite/   # CI 脚本 / 容器入口 / Caddyfile / Vite 辅助
├── assets/                        # 运行期可替换 UI 素材（挂载到 /app/assets）
├── backups/                       # 备份包落点（挂载到 /data/backups）
├── keys/                          # 授权公钥（私钥只在商店侧）
├── dist/                          # 构建产物（不入库；镜像只消费它）
├── docker-compose.yml             # 管理员这台：商店 + 主应用
├── docker-compose.app.yml         # 客户机：只有主应用
├── Dockerfile                     # 双目标运行镜像：--target app / --target store
└── package.json / bun.lock        # 版本号唯一来源 + 全仓唯一依赖锁
```

### 2.2 两个独立项目

| 项目 | 部署位置 |
| --- | --- |
| `homeos` | 每台客户机 |
| `homeos-store` | 厂商侧唯一一台 |

互不 import 后端包。主应用启动时向商店 `GET /v2/keys` 取授权公钥并缓存到数据卷，之后商店不可达可离线启动。

| 服务 | 容器名 | HTTP | HTTPS | 入口 |
| --- | --- | --- | --- | --- |
| 主应用 | `homeos` | 8801 | 8803（自签，镜像内置 Caddy） | `/login` |
| 商店 | `homeos-store` | 8802 | —— | `/setup`、`/admin` |

### 2.3 设置页结构

`/settings?tab=<id>` 是唯一入口，侧栏分 6 组。标签与文案真源在 `kernel/registry/settings-nav.ts`，图标组装在 `features/settings/shell/nav.ts`，独立保存的面板见 `INDEPENDENT_SAVE_TABS`。

| 组 | 标签 |
| --- | --- |
| 入门与连接 | 首装向导 / HA 连接 / 集成绑定 / 绑定清理 |
| 家居配置 | 房间配置 / 设备画像 / 生活账户 / 智能充放电 / 常用设备库 |
| 界面与体验 | 基础设置 / 仪表板编辑 / 面板部件 / 浮动组件 / 内嵌网页管理 |
| 自动化与安防 | 家庭模式 / 安防场景 / 自动化草案 |
| 感知交互 | 语音中心 / 智能管家 / 告警规则 / 媒体与入库 |
| 系统与账户 | 家庭状态 / 访问控制 / 方案与备份 / 授权状态 / 数据保留 / 运维诊断 / 网络信息 / 高级参数 |

大屏背景位于「基础设置 → 大屏背景」（`/settings?tab=general&section=backdrop`）；旧链接 `?tab=assets` 会自动改写到这里。

## 3. 本地开发

依赖：Bun 1.5.0（根 `packageManager`）、Python 3.15（镜像 `PYTHON_IMAGE`）。端口真源：`ops/ports.mjs`。

```bash
bun install
bun run setup:hooks
bun run dev
bun run dev -- --lan     # 局域网
```

`setup:hooks` 指向 `.githooks/`：`pre-commit` 拦场景生成物，`pre-push` 对即将推送的提交跑 `gate:static`（失败中止；`git push --no-verify` 跳过）。

| 地址 | 用途 |
| --- | --- |
| 127.0.0.1:8805 | 主应用 HMR |
| 127.0.0.1:8806 | 商店 HMR |
| 127.0.0.1:8801/login | 主应用 API |
| 127.0.0.1:8802/setup | 商店 API |

`bun run dev` 自带 watch-build（`frontend/{src,public}` 与 `studio/runtime` → 根 `dist/`），`--no-watch-build` 关闭；默认只绑 `127.0.0.1`。

| 脚本 | 作用 |
| --- | --- |
| `dev:backend` | 只起两个后端 |
| `dev:frontend` / `dev:store` | 只起 Vite HMR |
| `dev:prepare` | 只装 `.venv-store` |
| `dev:runtime` | 只 watch runtime 构建 |
| `build` | 前端（Vite + CSS 压缩 + 预压缩）+ 后端（Cython `.so`）→ `dist/` |
| `build:app` / `build:store` | 单侧前端 |
| `check:dist-assets` | 校验 `.br` / `.gz` sidecar、静态产物与完整性 |
| `image:app` / `image:store` | 组装运行镜像 |
| `set-version <x.y.z>` | 全仓版本槽位对齐 |
| `typecheck` | shared 构建 + 两个前端原生 `tsc`（TypeScript 7 + `@vue/content-mapper`） |
| `typecheck:node` | vite 配置 / `ops` 脚本类型 |
| `lint:py` / `check:pyright` | Python lint / 类型检查 |

### 门禁

清单唯一来源 `ops/gates.mjs`（`--list` / `--list --json` 查），共三组：

| 组 | 管什么 |
| --- | --- |
| `static` | 类型 / lint / 契约与结构守卫 / 依赖锁 / 业务自检 |
| `build` | 清 `dist` → 构建与产物断言 → 字体子集 → 静态产物处理 |
| `infra` | shellcheck / actionlint / compose / Caddy 校验 / Cython |

`static` 的步骤按标签分 `types` / `lint` / `contract` / `business`，新增步骤必须在 `TAG_GROUPS` 登记。`contract` 与 `business` 的完整清单见 `ops/gates.mjs`。

`ruff.toml` 的 `target-version` 与 `pyproject.toml` 的 `requires-python` 是声明：允许落后运行时一个 minor，不允许超前。

### 批量入口与单项调试

`ops/checks/` 按域分 5 个目录：`architecture` / `business` / `contract` / `frontend` / `live`。业务自检是 `business/*_selftest.py`，唯一入口 `run_selftests.py`，单项调试用 `--module`（精确匹配模块名）。回归断言统一放在业务自检与 `check:*` 守卫里，不另设 `pytest` / `vitest` 用例目录。

Python 脚本的 `PYTHONPATH`（仓库根 + 业务自检目录）由 `ops/lib/py.mjs` 统一注入。

```bash
bun run gate                 # static（默认）
bun run gate:fast            # 日常快检：static 的 types + lint
bun run check:selftests      # 业务规则自检（模块清单以 --list 为准）
bun run check:selftests -- --module device_selftest
bun run check:acceptance     # 实机验收探针（需先 bun run dev；服务未起时 SKIP）
node ops/gates.mjs --tag business
node ops/gates.mjs --step selftests
node ops/gates.mjs --group static --jobs 1
node ops/gates.mjs --list --json
```

默认并行 4（`--jobs` / `HOMEOS_GATE_JOBS` 可改）；`build` / `infra` 组内有先后依赖，恒为串行。缺工具本机 SKIP、CI 失败。

| 命令 | 跑在 | 覆盖什么 | 不覆盖什么 |
| --- | --- | --- | --- |
| `check:selftests` | 进程内，无服务 | 纯逻辑 / 状态机 / SQL 行为（内存库） | 真进程、真 HTTP、真运行库 |
| `check:acceptance` | 对着**运行中**的服务 | 鉴权信封、真实库上的口径 | 需要 HA / 支付沙箱的场景 |

`check:acceptance` 在服务不可达时以退出码 3 结束，门禁记为 **SKIP** 而非 PASS。

### 前端审计（按需，不进 `gates`）

```bash
bun run audit:frontend          # 报告 → docs/analysis/frontend-audit-<date>/
bun run audit:frontend:check    # 只对 P0/P1 失败
bun run audit:frontend:baseline # 保存体积 / 问题数基线
bun run audit:frontend:diff     # 与基线逐项对比
```

只读审计脚本在 `ops/checks/frontend/`：`style-audit`、`layout-audit`、`perf-audit`、`geometry-audit`。可判定的缺陷计入失败，其余指标只记录。

### 调试

`bun run dev -- --debug` → attach 主应用 `8811`、商店 `8812`（首次会装 debugpy）。端口占用时 `pkill -f ops/dev.mjs`。

首次联调：`/login` 建本机账号（验证码由商店代发）→ `/activate` → 商店 `/setup` 建管理员、`/admin` 配 SMTP 与支付 → 下单拿码后回来填下单邮箱 + 激活码 → 配 HA → `/3d-studio` 保存户型。激活码按商店下单邮箱归属。

## 4. 运行时

| 通道 | URL | 用途 |
| --- | --- | --- |
| 实体流（Socket.IO） | `/socket.io/` | 全量快照 + 增量 delta，`since` / `lastEventId` 续传 |
| 舞台流（原生 WS） | `/api/v1/ws/runtime` | 按订阅集合下快照 + 增量，一槽多分片、`update_subscription` |
| MCP | `/api/v1/mcp`（+ `/sse`） | IP 白名单 + `x-homeos-mcp-key`，不走 JWT / CSRF |

bfcache 交接在 `kernel/page-cache-lifecycle.ts`：`pagehide(persisted)` / `freeze` 断开并保留订阅，`pageshow(persisted)` / `resume` 重连。

静态交付三层：

| 机制 | 真源 |
| --- | --- |
| 内容哈希文件名 `/static/assets/<name>-<hash>.js`、`/store-static/assets/**` | Vite |
| 稳定 URL 补 `?v=<内容哈希>`（主应用 `/static/**` + 商店 `/store-static/**`、`/fonts/**`） | `writeResourceVersion()` → `resource-version.json` + `<meta name="homeos-asset-hashes">` → `frontend_resources.py` + 共享 `@homeos/shared/utils/asset-version` |
| 预压缩 sidecar `.br` / `.gz`（同目录同名同 mtime） | `ops/scripts/precompress-static.mjs` |

`/static/vendor/<lib>/<版本>/` 与带正确 `?v=` 的稳定 URL 发 `immutable`（一年）；缺版本或版本过期的稳定 URL 回 `no-cache` + ETag 校验。`sw.js` 缓存名 = revision。

`studio/runtime/**` 是第二条构建：每个 `.ts` 是入口，按 `/api/v1/modules/interaction3d/<相对路径>.js` 投放，**URL 即公网路径**。

### 4.1 语音终端接入

这里的「终端」是**能主动发 HTTP 请求的设备**（ESP32 / 自研网关 / 树莓派）。小米、天猫、HomePod 这类成品音箱不适用（只连厂商云）；成品音箱仍可当播报喇叭（「设置 → 语音 → 播报输出」选 media_player）。

终端用**设备凭证**调用 `/agent/voice-chat`，不走登录 Cookie：

```text
管理端「设置 → 语音 → 语音终端」生成配对码（10 分钟，一次性）
→ 终端 POST /api/v1/agent/voice-devices/pair   {pairingCode, voiceGatewayId, voiceDeviceId}
→ 终端 POST /api/v1/agent/voice-devices/renew  {deviceCredential} → 15 分钟 accessToken
→ 终端 POST /api/v1/agent/voice-chat           Authorization: Bearer <accessToken>
```

没有硬件时可用面板里的「本机模拟配对（调试）」按钮：用 `gw-local-test` / `spk-local-test` 调一次真实的 `pair`，验证「发码 → 换凭证 → 列表出现 → 吊销」整条链路（创建的是真实授权，测完吊销即可）。

| 语义 | 落点 |
| --- | --- |
| 三把凭据（配对码 / 设备凭证 / 访问令牌）只存 sha256 | `domains/voice_device/service.py` |
| 配对码一次性、过期整行删除、同设备重配对即吊销旧凭证 | 同上 |
| 唤醒词真源在语音网关，本地只镜像；写入带 `expectedVersion` CAS，加词是追加 | `domains/voice_device/wake_words.py`、`wake_word_flow.py` |
| 「退下 / 结束对话 / 晚安」→ `terminalActions: [end_conversation]` | `domains/agent/runtime/service.py` |
| 「发到手机」按终端默认接收人 / 点名，只推该账号的 WebPush 设备 | `agent/tools/notify.py` + `domains/channels/providers.py` |

网关未配置时唤醒词只在「语音交互 → 唤醒词」本地保存，配对与对话不受影响。变量见 `.env.example` 的 G 段。

`/api/v1/agent/voice-devices/pair|renew|unlink` 与 `/agent/voice-chat` 在 CSRF 豁免表里（`platform/security/csrf.py`），它们用 Bearer 凭证鉴权。

## 5. 3D Studio 与模型库

创作页与展示页共用 `buildStudioScene`。根应用只 `import '@/studio'`，不直达 `@/studio/**` 内部实现。

### 模型库

`homeos/frontend/public/static/3d-studio/models/`：3 个一级分区（家居 / 庭院 / 电器）、32 个二级目录、347 个 id、694 个 GLB（约 25 MB）。

- 每 id 两文件：`<中文名>-lite.glb`（首选）、`<中文名>.glb`（兜底）；磁盘中文名、代码英文 id，映射在 `loaders/external-models/model-asset-folders.ts` + `model-file-names.generated.ts`。
- `MODEL-NAMES.md` 由 `bun run index:model-names` 生成。
- 物品模型 16 族 / 64 类型分支（`authoring/items/builders/index.ts` 的 `ITEM_MODEL_FAMILIES` + `authoring/items/builders/*.ts`），族序即命中优先级。
- vendor：three 0.187.0、hls.js 1.7.5、meshoptimizer 1.3.0、mdi 7.4.47、meteocons；mdi 构建期打成 `static/vendor/mdi/7.4.47/mdi-bundle.pack`，由 `/api/v1/icons` 按需提供。

新增模型：`model-asset-folders.ts` 登记 id → 放两个 GLB → `StudioView.vue` 加 `data-library-name` 卡片 → `index:model-names`。

### 材质契约（生成物）

| 文件 | 生成方式 |
| --- | --- |
| `homeos/frontend/scripts/models/specs/model-material-audit.json`（**入库**） | `build:material-audit`（从磁盘 GLB + 运行时角色解析器合成；内容未变时逐字节不变） |
| `homeos/frontend/scripts/models/specs/model-slot-contracts.json` | `build:slot-contracts`（**输入**上一行的审计快照） |
| `homeos/frontend/scripts/models/specs/model-specs.json` | `build-model-specs.mjs --write` |
| `homeos/frontend/src/studio/authoring/materials/model-slot-roles.generated.ts` | 已提交版本保持不动 |

`check:model-artifacts` 校验生成物与磁盘 GLB 一致；`check:material-coverage` 校验材质角色 / 主题槽 / 面板分组的一致性。已退役的模型资产登记在 `model-asset-folders.ts` 的 `RETIRED_MODEL_ASSET_IDS`（当前只有 `floor-lamp`）。

### 地面分区与高差

- 地面分区（`floorRegions`）支持 `levelCm` 高差，由 `plan/levels-trial.ts` 计算台阶 / 门洞 / 楼板衔接并校核落地物件的跨区与支撑。
- 铺装盖板由 `sceneFloorFinishLayers` 按房间、洞口与庭院裁切；存在盖板时楼板走 `floorSlabWithoutTop({ stripTop: true })` 去掉顶面，避免 z-fighting。
- 高差 / 墙体高度 / 厚度 / 标定等候选改动经 `validateLevelsScene` 与基线场景作差校验（`head:*` / `swing:*` / `support:*` / `boundary:*`），只拦截新增错误。
- 取暖壁挂炉 / 热水器配置支持 `floorHeating` 动画跟随来源（旧 `underfloorHeating` 保持兼容），渲染与保存前清理在 `runtime/config-ui/config-editor/rendering/floor-heating-section.ts`。

### 模型工具

| 命令 | 作用 |
| --- | --- |
| `organize:models` / `index:model-names` | 迁移目录 / 生成索引（生成物，需提交） |
| `rebuild:items` | 按配方重建精修件 |

## 6. 备份

`domains/backup/business_backup.py` 的口径是「配置 + 实体目录」，不是整机快照：

| 进包 | 不进包 |
| --- | --- |
| 数据库（清空历史 / 时序 / 运行时缓存 / 授权表后） | `data/backups/`（迁移快照与备份包自身） |
| `secrets/` 中的 HA 令牌密钥 | `secrets/license_credentials.key`、`instance-id`、`hardware-fallback-id`（授权相关） |
| `assets/`、`studio3d/`、`exports/`、场景与窗帘记忆 | `cache/`、`logs/`、`backup-work/`、`backup-recovery/` |
|  | `event_logs`、`notifications`、能耗与时序、`agent_context_timeline`、`agent_task_execution_logs`、`sessions`、HA 目录缓存、`license_state` |

判据：「换机后是否仍然有意义」；表清单在 `domains/backup/scope.py`（`EXCLUDED_DB_TABLES`）。

授权不进备份包（按本机硬件指纹绑定）；恢复时保留恢复前的 `license_state` 与授权文件。备份归档上限为展开后 4 GB / 50000 文件。

## 7. 部署

| 文件 | 起什么 | 给谁 |
| --- | --- | --- |
| `docker-compose.yml` | 商店 + 主应用 | 管理员这台 |
| `docker-compose.app.yml` | 只有主应用 | 客户机 |

前者商店与主应用同机（`http://homeos-store:8802`）；后者商店地址为公网域名。

环境变量、内网 HTTPS 与 SNI、穿透、备份与升级、排错：见 `.env.example`（按 A–H 分段，默认全部注释，复制即可启动）与两个 compose 的注释。

镜像：`bun run build` → `bun run image:app` / `image:store`。基础镜像按多架构 digest 钉死，真源 `ops/docker-pins.json`。

## 8. 版本真源

| 值 | 真源 | 消费方 |
| --- | --- | --- |
| 产品版本 | 根 `package.json` | `ops/release/set-version.mjs` 同步各槽位；`_version.py` 构建期生成 |
| JS 依赖 | `package.json` + `bun.lock` | 全仓（hoisted） |
| Bun | 根 `packageManager`（`homeos-store` 另有 `engines`） | workflow 的 `bun-version` |
| Python 解释器 | `ops/docker-pins.json` 的 `python` 标签 | `Dockerfile` 的 `PYTHON_IMAGE`、workflow 的 `python-version`、`ruff.toml` / `pyproject.toml` 的声明（允许落后一个 minor） |
| Python 依赖 | 两个 `requirements.txt` | `python_lock.py` → 根 `requirements.lock`（含 sha256），构建按 `--require-hashes --only-binary=:all:` 安装 |
| 基础镜像 digest | `ops/docker-pins.json` | Dockerfile ARG / compose / `ops/build.py` |
| 端口 | `ops/ports.mjs` | dev 脚本 / compose |
| 设置页标签与文案 | `kernel/registry/settings-nav.ts` | 侧栏 / 页头 / 深链 |
| 能力码 | `ops/contracts/feature_codes.json` | 授权校验 |
| 产物版本号 | `ops/contracts/artifact-versions.json` | 生成 `artifact-versions.ts` / `artifact_versions.py`；`check:artifact-versions` 比对生成物 |

改 Python 依赖必须 `python3 ops/ci/python_lock.py generate`（单包 `--upgrade-package <名>`），否则 `check:python-lock` 与镜像哈希校验都会失败。

镜像安装同时要求 `--require-hashes` 与 `--only-binary=:all:`。升级基础镜像或改 Python minor 时需确认锁里每个包都有匹配的轮子（基础镜像 glibc 说明见 `Dockerfile` 的 trixie 段）。

## 9. 文档与工作流

| 文件 | 内容 |
| --- | --- |
| `ops/gates.mjs` | 门禁清单 |
| `ops/docker-pins.json` | 基础镜像 tag / digest |
| `ops/ports.mjs` | 端口表（含归属 dev / proxy / debug） |
| `ops/contracts/` | 跨端契约真源 |
| `MODEL-NAMES.md` | 模型中文名索引（生成，`index:model-names`） |
| `STRUCTURE-DECISIONS.md` | 结构治理的「不改清单」与判据 |
| `.env.example` | 全部环境变量 |
| [`meshoptimizer LICENSE`](homeos/frontend/public/static/vendor/meshoptimizer/1.3.0/LICENSE.md) | 第三方许可（勿改） |

**入库**的 `.md` 只有四个：本文件、`STRUCTURE-DECISIONS.md`、`MODEL-NAMES.md`（生成）、`meshoptimizer LICENSE.md`（第三方）。`docs/` 被 gitignore 忽略，只放可重跑产物与本地分析笔记。

| 工作流 | 触发 | 内容 |
| --- | --- | --- |
| `checks.yml` | push 到 main、PR、`workflow_call`、手动 | static / build / lint-infra 三个 job |
| `docker.yml` | 手动 | amd64 + arm64 → GHCR；发版前经 `workflow_call` 复用 checks |
| `audit.yml` | 每周一 03:17 UTC、手动 | `bun audit --production`、`pip-audit`、`detect-secrets` |
