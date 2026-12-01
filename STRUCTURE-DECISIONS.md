# 结构治理的「不改清单」与判据

这份文档记录本仓库在 2026-12-01 那次全仓结构治理里**刻意没有做**的事，以及当时用来
判断的依据。目的不是留档，而是**防止后人把已被判定为正确的现状当成欠债重做一遍** ——
每一条都写清了「为什么现在这样是对的」。

新增约束请先读 `README.md` 的「行数不作任何判据」一节：本仓库不设行数、扇出、
命名形态这类数字门槛（2026-11-28 已连同 `ops/checks` 一起主动删除）。因此下面的判断
全部基于**可验证的结构事实**，而不是阈值。

## 一、禁止改名（改名会静默破坏运行期）

| 位置 | 原因 | 失败模式 |
| --- | --- | --- |
| `src/studio/runtime/**`（129 文件） | 文件名就是公开 URL 的一段：`runtime/<路径>.ts` → `dist/.../modules/runtime/<路径>.js` → 后端 `manifest.json` 白名单 → `/api/v1/modules/interaction3d/<路径>.js` | 舞台模块 403 / 404，且构建不报错 |
| `src/studio/shims/**`（3 文件） | `tsconfig.json` 的 `paths` 与 `vite-studio.ts` 双重指向 | three 导入整条失效 |
| `src/workers/**`（4 文件） | `new Worker(new URL('./x.worker', import.meta.url))` 字面量引用 | 404 时**静默**触发 `error` 事件 |
| `vite-studio.ts` 的 `classicEntries` 现存 3 个目标 | 构建期按名字产出；改了映射才生效 | 构建**不报错、只是不产出** |
| 后端 `src.` 绝对导入根与包路径 | 镜像构建约定，`check:image-imports` 是硬门禁 | 镜像里 ImportError |

**`app/bridge/**` 不在此列**：实测 `manifest.json` 里与 bridge 相关的 7 条全是
`chunks/app/bridge/...-<hash>.js` —— 带哈希的内部 chunk，不是稳定入口 URL。
所以 bridge 下的文件名可以改（改了只是 chunk 路径变化），
原先笼统写「bridge 禁改」是过宽的判断。

**推论**：`src/studio/runtime/**` 里任何「零引用」都**不是死代码** —— 它们靠 URL 加载，
静态扫描必然看不见。`npm run analyze:modules` 已把该区标为契约区并排除。

## 二、刻意保留的形态

### 2.1 `public/static/` 下两个手写经典脚本

`boot-guard.js` 与 `3d-studio/studio-loading.js` 必须在 Vue 入口 module 执行**之前**
同步跑完（外壳 CSP 是 `script-src 'self'`，行内脚本会被拦）。打包会引入模块包装与异步
求值，`tsc` 会要求 import 图 —— 两者都与「首帧前执行」冲突。**不要模块化、不要删。**

### 2.2 `public/static/auth/scene/scene-depth.js`

它是 `@homeos/shared/scene/touch-profile` 的**手抄兜底副本**，dev 态下由 Vite 直接服务
`public/`，构建态由 `writeClassicIifeBundles` 从 `.ts` 重写同名文件覆盖。

两条结论：
- **不能删** —— 删了 dev 下登录场景就没有动效档位脚本。
- **不能只改一处** —— 判据漂移会让开发态与线上落到不同档位。已有守卫：
  `bun run check:scene-depth-drift`（已并入 `gate:static` 的 contract 组）。

### 2.3 `modules/interaction3d/`（后端唯一一个「只有一名成员」的顶层包）

它对应公开 URL 段 `/api/v1/modules/interaction3d/`，目录名与 URL 段一致反而是线索。
并入 `domains/` 会让「名字里的 modules 到底指 URL 还是分层」更难分辨。

### 2.4 文件 `X.ts` 与目录 `X/` 并存的三处

`studio/runtime/core/stage.ts ↔ stage/`、`studio/runtime/config-ui/config-editor.ts ↔ config-editor/`
是 **URL 契约的双入口**（一个是公开模块，一个是内部子模块目录）；`ops/dev.mjs ↔ ops/dev/`
是 CLI 入口 + 助手目录。其余 7 处同名冲突已在本轮消除。

### 2.5 包内同名模块

`service.py`(20) / `config.py`(8) / `schema.py`(8) / `linkage.py`(4) / `store.py`(4) 在 Python
里是包内合法约定（`domains/license/service.py` 与 `domains/home_mode/service.py` 本就不同）。
**不按「重名即错」处理。**

### 2.6 `tv_standard.mjs` 的 snake_case

文件名是**模型 id**：`rebuild-items.mjs` 按 ``import(`./items/${id}.mjs`)`` 组装，`id` 来自
模型目录。改成 kebab-case 会让 `bun run rebuild:items tv_standard` 失效。

### 2.7 433 个 Vue 的 PascalCase

全仓一致，无需改动。

## 三、刻意没拆的循环依赖

`analyze:modules` 把「运行期环」与「仅类型环」分开：后者由 `import type` 形成，
编译后整条消失，不参与求值顺序，**属良性**。剩下的运行期环都有明确理由：

| 环 | 为什么留着 |
| --- | --- |
| `kernel/config/frontend-config` ↔ `kernel/http/{client,index,system-api}` | 唯一的破环方式是让「公开配置拉取」绕开带 CSRF / traceId / 错误映射的客户端，自己写一份裸 fetch。这是应用**启动路径**上最关键的一段，为消除一个图论环去重写 HTTP 语义，风险远大于收益。现状用 `await import()` 延迟到客户端初始化之后，注释已写明 |
| `studio/runtime/{airer,climate,cover,device,fan,panels,speaker,television}`（8 文件） | 互引的是「设备面板 ↔ 通用面板」的运行时注册表。拆它需要先抽共享注册表接口，属独立设计议题；且该目录文件名是公开 URL，不能顺手改名 |
| `studio/app/renderer/panel-renderer` 等 25 文件 | 面板渲染器与各接缝互引。切口（注册表接口）尚未收敛，**强行拆会把一次可回滚的改名变成一次不可回滚的架构改动** |
| `studio/app/state/*.store` ↔ `chrome/*.vue` ↔ `entries/*.vue` | 视图层与 store 互引，修法是把 store 的视图依赖改成事件/注入。属独立议题 |
| 其余 2 文件环（`editor-3d ↔ light-toolbar`、`wiring ↔ workspace`、`security-state ↔ view`） | 每次都要先判断「谁才是真正的上游」，没有机械改法；已逐条列在报告里 |

## 四、刻意没做的事

- **不拆 godfile**（`authoring/app-boot.ts` 5921 行等 8 个 3000+ 行文件）。与改名混做时
  失败无法定位，且本仓库明文拒绝以行数取证。独立议题。
- **不全量清 `as xxx2` 别名**（1194 处 / 147 文件）。根因是 godfile 的同名导出扇出，
  不拆 godfile 就清不掉；只在改名恰好消除冲突时顺带清。
- **不新增命名 / 行数 / 依赖方向 CI 门禁**。`README.md` 已记录理由：门槛只能靠不断
  重录基线维持。
- **不删除 3 个后端零引用模块**（`homeos-store/.../ops/net_probe.py`、
  `domains/system/network_info.py`、`platform/core/http/deps.py`）。静态扫描确认无人
  import，但后端删除没有前端那样的 `typecheck` 兜底；它们的价值是「提示曾有一份
  同名实现被搬走」。要删请单独提交并跑 `check:selftests` + 启动。
- **不改深层相对路径**（仅 6 个文件）。

## 五、改名时必查的耦合点

任何改名/移动都必须过这张表。多数项**失败时不会报错**：

| 位置 | 内容 |
| --- | --- |
| `vite-studio.ts` `classicEntries` | 5 条固定入口名 → 源路径 |
| `vite.config.ts` `warmup.clientFiles` | 6 个 `.vue` 源码路径（失效即 `Pre-transform error`） |
| `vite.config.ts` 的 `stable` 列表 | 静态产物白名单 |
| `homeos/frontend/public-static.seed.json` | 54 条匿名放行清单（构建期按产物是否真实存在筛一遍） |
| `tsconfig.json` `paths` | 别名 + vendor 映射 + `/api/v1/modules/interaction3d/*` |
| `ops/checks/frontend/layout-audit.mjs` `VERIFIED_V_HTML` | 2 条按**精确路径**键控的 `v-html` 核对记录 |
| `ops/checks/frontend/style-audit.mjs` `acknowledgedColorDebt` | 长文本里含多个 CSS 路径 |
| `ops/checks/business/*_selftest.py` | 4 个自检按路径读前端源码（`baked_surface_program` / `region_highlight_shoulder` / `floor_tone_by_style` / 等） |
| `biome.json` overrides | 4 条 formatter 豁免路径 |
| `new Worker(new URL('…'))` / `new URL('…', import.meta.url)` | 字面量 URL，构建期才校验 |

`bun run analyze:modules` 会把这张表的前 6 项机器化扫一遍并标出失效项。

## 六、每批改动的最小验证

```bash
bun run typecheck            # 唯一能证明改名没漏的类型证据（开了 noUnusedLocals/Parameters）
bun run format:check         # biome，noUnusedImports: error 能抓残留导入
bun run check:selftests      # 67 条业务自检（后端改动必跑）
bun run build:app            # 动过 classicEntries / Worker URL / 依赖图时必跑
bun run audit:frontend:check # 动过 CSS / .vue / 审计白名单时必跑
```

前端**没有单元测试**（0 个），所有验证靠以上命令 + 手点。冒烟清单见
`docs/analysis/module-clusters/report.md` 与本次提交说明。

## 七、扁平化与合并（2026-12-01 起）

### 7.1 目标与现状

- 起点：381 个目录 / 2867 个代码文件，深度峰值 8 层（studio/app/renderer/panel-seams/controls）
- 现在：333 个目录 / 2745 个文件，深度峰值 6 层
- 目标：约 1355 文件 / 219 目录（自下而上估，非拍数）

### 7.2 冻结清单（811 项，不可合并）

| 原因 | 数量 |
| --- | ---: |
| `.vue` SFC（一文件一组件） | 433 |
| URL / 构建映射（runtime、shims、workers、public/static） | 173 |
| `__init__.py` 包骨架 | 89 |
| `*_selftest.py`（按模块名发现） | 67 |
| 模型 id（`rebuild-items` 按 `${id}.mjs` 装配） | 46 |
| `.d.ts` | 3 |

`analyze:modules` 的 `frozenReason()` 已把这张表写进工具，合并候选命中即跳过。

### 7.3 合并判据：只有「同一调用方」才算数

这条是**踩过坑才定下来的**：我一度把「同一主题」当成合并依据，一次并了
store/export/lights/render/interaction/window-designer/external-models 七组，结果
`export` 与 `interaction` 出现真实标识符冲突（`patchStudioFacadeState` 重复导入、
`axisRayParameter` 两处定义），机械去掉 `X2` 别名时还把 `builders.ts` 里
`floorLampBody` / `floorLampBody2` 两个不同符号误并成一个。

结论写进判据：**importer 集合完全相同的文件才是一件事**。`export` / `interaction` /
`lights` 的文件彼此并非同一调用方，它们的「重复」是不同用途的同名符号，合并只会
强行把它们变成一个。这三组保持现状。

### 7.4 合并特有的三个陷阱

1. **const 的 TDZ**：单文件时靠模块边界无感，合并到同一作用域后「声明前使用」立刻报错。
   `materials/presets` 的 `STONE_SLAB_ON_WHITE` 就是（已改为显式依赖序）。
2. **同名常量语义不同**：`cache` 的两处 `MAX_ENTRY_BYTES` 分别是 8MB（条目缓存）与
   24MB（纹理缓存），不是重复实现 —— 改名 `MAX_TEXTURE_ENTRY_BYTES` 区分。
3. **冗余再导出**：拆分时留下的 `export { x } from './sibling'` 在合并后与本地声明冲突，
   说明它们本来就是转发层，合并后应当消失。

### 7.5 biome 分层守卫的改写记录

`studio/app` 去掉后，守卫 #9/#10 的 includes 与 patterns 全部改写：

| 原 | 现 |
| --- | --- |
| `studio/app/shared/**` | `studio/shared/**` |
| `@app/editor/**`、`**/editor/**` | `@/studio/dashboard-editor/**`、`**/dashboard-editor/**` |
| `@app/renderer/**`、`**/renderer/**` | `@/studio/panel-renderer/**`、`**/panel-renderer/**` |
| `@app/display/**` | `@/studio/display/**` |

`check:biome-guards` 会统计每条 includes 实际匹配的文件数，为 0 即失败。已实测：
把路径改成不存在的目录时该检查立即报错，而 `format:check` 依然全绿 —— 这正是它存在的理由。

### 7.6 别名收敛

`@app/*` → `@/studio/*`（172 文件 / 360 处），`@runtime/*` 全仓 0 使用已删除。
`tsconfig.json` 与两处 vite config 的 `@app` 定义同步移除。

---

## 八、第二轮合并（2026-12-01 晚）

### 8.1 做法：按「簇」合并，不按目录

第一轮按目录整体并，代价是 `domains/license` 差点把 FastAPI 路由 `endpoints.py`
一起并进业务模块。这一轮改成**只并分析器给出的簇内文件**，且合并工具的用法固定为：

```
python3 /tmp/pymodmerge.py <包目录> --out <新名> --files a,b,c   # 目标不存在
python3 /tmp/prepend_merge.py <包目录> <目标.py> <被并入.py...>   # 目标已存在
node    /tmp/tsmerge.mjs      <目录> --out <新名> --files a,b,c
```

`pymodmerge` 拒绝在「目标文件已存在且不在簇内」时动手 —— 这条保护是拿两次事故换的：
先覆盖了 `agent/runtime/fast_path.py`（丢掉 `FastPathService`），后覆盖了
`realtime/gateway.py`（丢掉 `create_realtime_gateway`）。

### 8.2 本轮并掉的 20 个簇（51 → 20 个文件）

| 位置 | 结果 |
| --- | --- |
| `domains/license` | allow_cache/grace/hardware/heartbeat/status_view/trust → `lifecycle.py`（`endpoints.py` 路由保留） |
| `realtime` | gateway_* + msgpack_compat + ws_config/ws_manager → 并入既有 `gateway.py` |
| `bootstrap` | agent_services/energy_wiring/ha_state_effects/lifecycle/monitors → `wiring.py` |
| `domains/setup` | 5 → `model.py` |
| `agent/runtime` | 4 个 `fast_path_*` mixin → `fast_path.py`；batch_ops/evidence/tool_result → `tool_runtime.py` |
| `agent/speech` | cache/config/edge_tts/openai_tts/signing → `tts.py` |
| `agent/providers` | deepseek/mock/unavailable → `implementations.py` |
| `app_config/validate` | energy/sections_ops/sections_ui/security → `sections.py` |
| `home_mode` | 5 → `engine.py`；3 → `records.py`；activation/policy/runtime → `runtime.py` |
| `earthquake` | catalog_notify/eew_poll/global_service/leader/service → `service.py`；3 → `eval_parts.py` |
| `notification` | dispatch/event_handlers/prune/rules/settings → `pipeline.py`；3 → `pipeline_support.py` |
| `channels` | config/email/service/webpush/wecom → `services.py`；3 → `support.py` |
| `ha/integration` | service_idempotency/timeouts/states_snapshot → 并入 `service_support.py` |
| `security` | entry_delay/linkage_actions/linkage_allowlist → `linkage_policy.py` |
| `studio3d` | doors/floor_regions/windows → `geometry_parts.py` |
| `agent/tools` | lists+memory → `notes.py`；calendar+notify → `schedule.py`（另见 8.6） |
| `realtime` | state_delta/subscription/ws_buffer → `push_support.py` |
| 前端 `window-designer` | designer-canvas/designer-template/preview/tutorial → `designer-ui.ts` |
| 前端 `studio/authoring/ui` | 4 → `preview-panels.ts` |
| 前端 `dashboard/screensaver` | clock-weather/layout/lifecycle → `screensaver-model.ts` |

### 8.3 合并逼出来的七个真实问题

1. **同名常量语义不同**（第二轮）：`DEFAULT_VOICE` 在 `config` 是「按引擎的字典」、
   在 `openai_tts` 是字符串 `"alloy"` —— 工具丢弃后者后 openai 段会拿到整个 dict。
   改 `DEFAULT_VOICE[ENGINE_OPENAI]`。
2. **同名常量值不同**：`BOOT_DELAY_MS` 在 `catalog_notify` 是 15s、`eew_poll` 是 8s。
   拆成 `CATALOG_BOOT_DELAY_MS` / `EEW_BOOT_DELAY_MS`。这类**静默覆盖**是最危险的，
   现在用「同名定义逐对比较源码」的脚本兜底（见 8.4）。
3. **再导出被 lint 删掉**：`config.py` 只是 `from ..security.config import load_home_timezone`，
   下游却按 `config.load_home_timezone` 引用。合并后 ruff 的 F401 把它删了 → 运行时
   `ImportError`。改为显式 `__all__`。
4. **循环依赖换了个方向**：`service_support` ↔ `client`。原有代码靠「谁先 import」侥幸成立，
   合并把顺序固定成死循环。把 `service_support` 对 `client` 异常类的引用改成函数内延迟导入。
5. **`from __future__` 位置**：多文件拼接后它跑到中间，Python 直接 SyntaxError。
6. **`<style scoped src>` 不能并**：CSS 合并只在「同一组件用普通 `import './x.css'`」
   时安全；`scoped src` 的文件并进别处会丢掉作用域，`@import` 链里的文件并进去会重复注入。
   本轮只剩 `home-mode` 的 4 个 switcher 样式与 `security-view.css` 两处可并。
7. **重复 `logger`**：donor 已从兄弟模块 `import logger`，工具又补了一个定义 → F811。

### 8.4 每批必跑的三件事

1. `node ops/lib/py.mjs -m ruff check . --fix && ruff format <改动目录>`
2. `python3 /tmp/audit_reexports.py <每个合并产物>` —— 抓「再导出丢失」，
   这是 `ruff` 与 `typecheck` 都发现不了的一类回归（Python 没有静态导入校验）。
3. `bun run check:selftests` + `node ops/gates.mjs --group static`

### 8.5 明确不并的剩余项

分析器报告里其余候选全部有确定阻碍，逐条记录以免下一轮重复尝试：

| 候选 | 为什么不并 |
| --- | --- |
| `features/**` 的 CSS 组（8/7/6/5/4/3 个） | 全部是 `<style scoped src>`，并了丢作用域 |
| `kernel/ui`、`features/settings/shared` 的 CSS | 已被 `@import` 链引用，并进去会重复注入 |
| `domain/entity/entity-multi-select` | 簇内含 `.vue`，SFC 不动 |
| `studio/panel-renderer`（6 文件 11.9k 行） | 单文件已 3953 行，并成 12k 行违背「不造 godfile」 |
| `studio/authoring` 的 preview-transforms/render/scene-assembly | 同上：`render.ts` 已 6775 行 |
| `homeos-store/backend/api/store`、`api/admin` | 每组都是独立 `APIRouter` 分别 `include_router`，并了会打乱路由前缀与 tag |
| `ops/**`、`homeos/frontend/scripts/models` | 分析器按「共享 importer」聚合，但实际是 CLI 按**路径**逐个调用，并了就断 |

### 8.6 `agent/tools` 的二次整理（去掉目录名重复的 `home_tools_` 前缀）

这一批第一轮只并了两组，前缀也没动 —— 目录就叫 `tools`，`home_tools_areas.py` 里的
`home_tools_` 是纯粹的重复信息（全仓搜过：店端没有任何 `HomeTools`，前缀没有区分对象）。

| 原 | 现 | 理由 |
| --- | --- | --- |
| `home_tools_base.py`(94) + `home_tools_primitives.py`(111) + `tool_args_validator.py`(130) | `support.py`(334) | 三者 importer 集合是同一批 mixin，都是「宿主契约/原语/参数校验」 |
| `home_tools_schemas_automation.py`(346) | 并入 `schemas.py`(939) | 只有 `schemas.py` 一个消费者，且是纯字面量 |
| 其余 `home_tools_*.py` | 去掉前缀（`areas/automation/entities/insights/notes/schedule/scenes/service`） | 目录已表达「工具」 |

**不并**各工具族 mixin 本身（324~842 行）：并起来是一个 3400 行的类，与「不造 godfile」
冲突。它们各自对应一族用户意图，读代码时按族跳转比按行号跳转快。

`high_risk_denylist.py` 保留原名独立：它是**准入策略表**，被 `command_proxy_auth.py`
与两个自检按路径引用，名字本身就是它的用途。

顺带修掉的工具缺陷：合并时把 donor 的 `logger = ...` 当噪声删掉了。`primitives.py`
定义 `logger` 却不使用它，于是「正文里用到 logger 才补一个」的判据失效，下游
`from .support import logger` 立刻 `ImportError`。判据改成「donor 有定义就沿用」。
