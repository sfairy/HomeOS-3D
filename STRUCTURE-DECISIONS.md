# 结构决策与数据契约清单

本文件记录 2026-12-21 全仓目录结构重构后的**目标结构、不可破坏的运行期契约与结构守卫判据**。
2026-12-01 时代的「冻结路径 / 不改清单」已废弃：目录不再决定公开 URL，也不再以历史路径为约束。

## 一、总体结构

```text
HomeOS-3D/
├── homeos/backend/api/   # 主后端：bootstrap / modules / platform / realtime
├── homeos/frontend/src/         # 主前端：app / core / modules / studio
├── homeos/assets/               # 默认 UI 素材种子（镜像内置 /app/assets-seed）
├── homeos-store/backend/api/   # 商店后端：bootstrap / modules / platform
├── homeos-store/frontend/src/   # 商店前端：app / core / modules / styles
├── packages/shared/             # @homeos/shared 前端共享包（src / assets/scene / scripts）
├── packages/shared_py/          # 双后端共享 Python 包（导入包名 shared_py）
└── ops/                         # build / dev / ci / checks / contracts / scripts / shared / deploy / release
```

- 两个可独立部署的应用（`homeos` 与商店）保持独立后端和前端；商店仓库目录统一为 `homeos-store`，CLI 构建目标沿用简写 `store`，Docker 服务/容器/镜像名同为 `homeos-store`。
- 两个后端的源码包目录统一为 `backend/api`（包名 `api`，主后端亦可按 `homeos.backend.api.*` 解析），不再出现名为 `src` 的 Python 包。
- 前端业务代码统一位于 `src/modules/<business>/`，模块内按 `views/components/composables/stores/api/model/styles/workers` 分层；composable 统一收敛在各模块 `composables/`。
- settings 共享展示件已下沉 `core/ui/{shell,shared-layout}`；chrome-store 与 settings-lock 缓存位于 `core/state/`。core 组件不得 import 业务模块（含 styles），跨层交互用 provide/inject 注入（如设置锁 PIN 校验由壳层注入 `LockModal`，键在 `core/ui/settings-lock-key.ts`）。
- `modules/layout` 为独立布局状态域（自 dashboard 迁出）；`water` 并入 `security`、`backup` 并入 `system`。
- 后端路由统一为 `modules/<name>/routers/<business>.py`，由 `bootstrap/routes.py` 集中注册；`platform/database/models.py` 按域拆分为 `models_<domain>.py` 并在 `models.py` 统一 re-export（既有 `from ...database.models import X` 导入不变）。
- `core/`、`platform/`、`packages/shared` 等基础设施层不得反向依赖业务模块；主前端基础工具集中在 `core/base/`（logger / local-storage / error-message 等）。

## 二、目录与命名规则（由 `check:structure` 强制）

| 规则 | 判据 |
| --- | --- |
| 目录深度 | `homeos/frontend/src`、`homeos-store/frontend/src`、`homeos/backend/api`、`homeos-store/backend/api` ≤ 4 层；`packages/shared/src`、`shared_py`、`ops` ≤ 3 层 |
| 禁止泛化名 | 禁止 `utils/common/helpers/misc` 目录与同名代码文件（`packages/shared/src/utils`、`homeos-store/frontend/src/core/utils` 为显式共享工具目录例外） |
| 禁止同名冲突 | 任意层级同一目录内不得同时存在 `X.ext` 与 `X/`（`index` / `__init__` / 生成型 CSS 除外），父子目录也不得同名（如 `core/core`） |
| 旧路径残留 | `store/`（旧根目录名）、`backend/src`、`backend/homeos_api`、`backend/homeos_store_api`、`homeos/frontend/src/styles/`、`features/`、`domain/`、`kernel/`、`ops/lib/`、`ops/checks/business/` 等旧目录不得复活 |
| 运行时 URL 清单 | `RUNTIME_PUBLIC_ENTRIES` 与 `classicEntries` 声明的源文件必须真实存在、键唯一且格式合法 |
| 配置一致性 | 根配置、CI、钩子与 `ops/**` 活跃脚本不得引用废弃目录前缀 |

`bun run check:structure` 已纳入 `gate:static`。命名约定：

- Vue 组件 / 视图 PascalCase，TS 模块 kebab-case，Python 模块 snake_case；
- 例外：`homeos/frontend/scripts/models/recipes/*.mjs` 中的文件名是模型 ID 真源（如 `tv_standard.mjs`），由 `rebuild-items.mjs` 动态导入，不得改成 kebab-case；
- `index.ts` 仅作为应用入口或模块公开边界，不得仅为转发存在。

## 三、运行时公开 URL 契约

目录与公开 URL 解耦：源码路径可以演进，公开 URL 保持兼容。

### 3.1 3D 运行时模块

- 显式映射在 `homeos/frontend/vite.runtime.config.ts` 的 `RUNTIME_PUBLIC_ENTRIES`（公开键 → 源文件）。
- `vite.runtime.config.ts` 构建时生成 `dist/homeos/frontend/modules/runtime/manifest.json`；后端 `interaction3d` 资源路由读取同一清单决定可访问资源。
- 公开 URL `/api/v1/modules/interaction3d/<key>.js` 与 `/api/v1/modules/interaction3d/stage.html` 保持不变。
- 新增或改名公开入口必须同步修改 `RUNTIME_PUBLIC_ENTRIES`；`check:frontend-guards`（runtime-manifest）与 `check:structure` 双重校验。

### 3.2 经典 IIFE / Worker 入口

- `homeos/frontend/vite-studio.ts` 的 `classicEntries` 是固定产物名的唯一声明；源路径写错时 Vite 会静默不产出，因此由 `check:structure` 校验源文件存在。
- `new Worker(new URL('./x.worker', import.meta.url))` 使用字面量路径，改名必须同步改调用点。
- 动效档位判据真源是 `packages/shared/src/domain/scene/touch-profile.ts`（主应用 `studio/platform/scene-depth.ts` 与商店 `homeos-store/frontend/src/core/scene/scene-depth.ts` 消费），与 `homeos/frontend/public/static/auth/scene/scene-depth.js` 是同一判据的源码与兜底副本，由 `check:frontend-guards`（scene-depth-drift）校验不漂移。

### 3.3 静态资源与页面

- `/static/**`（主应用）与 `/store-static/**`（商店）公开前缀保持不变。
- `homeos/frontend/public/static/` 区分源文件与生成物：手写启动脚本位于 `scripts/`，模型位于 `models/`，第三方库位于 `vendor/`（内部保持上游结构），生成清单位于 `manifests/`；根级生成 CSS 与 `renderer/`、`modules/interaction3d/`、`3d-studio/`、`auth/scene` 中非手写文件由 `ops/scripts/css/build-static-css.mjs` 或 `sync:scene` 产出；`public/static/*.css` 与 `studio/runtime/{core/stage,core/runtime,presence/presence-editor}.css` 不入库（见 `.gitignore`），dev / build / `gate:static` 前自动重建。
- 主前端不再保留 `src/styles/` 目录；固定路径样式的拼接/复制清单统一收口在 `ops/scripts/css/static-css.manifest.json`，由 `build-static-css.mjs` 读取。
- 商店手写源 CSS 收敛在 `homeos-store/frontend/src/styles/`，构建输出继续发布到 `/store-static/*.css`。
- HTTP API 前缀 `/api/v1` 与前端页面路由（`/login`、`/`、`/display/:projectId`、`/3d-studio`、`/studio/editor`、`/settings`；商店 `/`、`/products`、`/admin`、`/setup`）保持兼容。

## 四、模块边界与依赖方向

- 后端：`modules` 之间只通过公开模块/契约导入；`modules` 不得导入 `bootstrap`、`realtime`、`main`；`platform` 不得导入 `modules`；跨模块纯契约集中在 `platform/contracts/` 或 `packages/shared_py`。
- 前端：`core` 不得反向依赖 `modules`、`studio`、`app`；商店 `core` 不得反向依赖 `modules`、`app`；根应用只能从 `@/studio` 公共入口依赖 studio。
- 跨端纯契约放在 `ops/contracts/`、`packages/shared/src/infra/contracts` 或 `packages/shared_py/contracts`，由同步脚本生成双端副本。

`bun run check:import-cycles` 是唯一环/分层门禁：Python 模块级与模块内子包 SCC=0、分层违规=0；前端运行时与类型全图 SCC=0、分层违规=0；不允许维护新增环白名单。

## 五、按需保留的形态

- `public/static/scripts/` 下的手写经典脚本必须在 Vue 入口模块执行前同步运行（CSP `script-src 'self'`），不要模块化或合并。
- 3D 模型目录 `recipes/*.mjs` 的 snake_case 文件名是模型 ID 真源，不要重命名。
- 商店 `public/static/fonts/` 与 `font.min.css` 是 `build-font-subset.mjs` 的构建产物；`homeos-store/frontend/assets/fonts/` 才是源文件。
- 第三方 `public/static/vendor/**` 保持上游目录结构，不做业务语义重排。

## 六、改名 / 移动必查项

| 位置 | 失败模式 |
| --- | --- |
| `vite.runtime.config.ts` `RUNTIME_PUBLIC_ENTRIES` | 公开 URL 404 / 后端清单不一致 |
| `vite-studio.ts` `classicEntries` | 构建静默不产出对应 classic 脚本 |
| `vite.config.ts` warmup / stable / classic 校验 | 构建预转换错误或产物校验失败 |
| `homeos/frontend/public-static.seed.json` | 匿名放行清单缺项，未登录页面资源 403/404 |
| 前端 `tsconfig.json` / `homeos-store/tsconfig.json` `paths` | 别名导入失效 |
| `new Worker(new URL('...'))` / `new URL(..., import.meta.url)` | 运行期静默 404 |
| `ops/checks/**`、`ops/scripts/**` 中的前端源码动态导入路径 | 静态检查才发现 `undefined is not a function` |
| 后端 `modules/<name>/routers/*.py` 注册顺序（`bootstrap/routes.py`） | 路由冲突或鉴权中间件匹配顺序变化 |
| `.dockerignore` 排除规则（如 `ops/deploy`） | 误伤 Dockerfile `COPY` 源文件（`ops/deploy/caddy/app.Caddyfile`），镜像构建失败 |

## 七、本地验证

```bash
bun run gate:static     # 类型 / lint / 结构守卫 / 导入环 / 契约 / 自检 / 验收
bun run gate:build      # 干净重建 + 静态 CSS + runtime manifest + 产物预算
bun run gate:infra      # shellcheck / actionlint / compose / Caddy / Cython 等
```

前端没有单元测试，验证依赖类型检查、静态守卫、构建产物校验与手工路由冒烟。

## 八、历史治理结论

- 2026-12-01 起的扁平化与合并轮次已清除多轮 `styles/bundled` 重复树、深层单链目录和文件/目录同名冲突；
- 2026-12-05 至 2026-12-10 的死代码清理保留的结论仍有效：动态导入面（`scripts/`、`ops/`、自检源码路径读取）、模型 ID 真源、第三方 vendor、装饰器注册与运行时 URL 契约区不得按「静态零引用」删除；
- 2026-12-22：商店根目录统一为 `homeos-store`；两个后端包目录统一为 `backend/api`（包名 `api`）；移除主前端 `src/styles/` 目录，样式清单迁移到 `ops/scripts/css/static-css.manifest.json`。
- 2026-12-25（模块化收尾）：settings 共享展示件下沉 `core/ui/{shell,shared-layout}`、chrome-store/settings-lock 迁 `core/state/`、`modules/layout` 独立成布局状态域（water→security、backup→system）；后端路由统一 `modules/<name>/routers/<business>.py`、`platform/database/models.py` 按域拆分 re-export；core→modules 反向依赖清零（跨层用 provide/inject）。
- 2026-12-30（死代码与依赖清理）：移除根 `package.json` 未被引用的 `sharp` 依赖；删除 6 处无引用函数/常量（`supportsFloorTone`、`mapOnLevels`、`routeOnLevels`、`shouldRenderHeating`、`fitSize`、`lathe`）与 home-mode 3 个孤立 CSS；收紧 215 个内部符号导出并删除 165 个无引用导出类型，静态门禁与自检保持全绿。
- 本次重构后若旧文档与本文件冲突，以本文件和 `check:structure` / `check:import-cycles` 的当前判据为准。
