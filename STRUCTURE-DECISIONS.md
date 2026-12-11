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

### 2.4 文件 `X.ts` 与目录 `X/` 并存的四处

`studio/runtime/core/stage.ts ↔ stage/`、`studio/runtime/config-ui/config-editor.ts ↔ config-editor/`
是 **URL 契约的双入口**（一个是公开模块，一个是内部子模块目录）；`ops/dev.mjs ↔ ops/dev/`
是 CLI 入口 + 助手目录。

以下两处**不属于**刻意保留，是待清理项（2026-12 全仓扫描实测共 4 处并存，此前「三处 + 其余 7 处已消除」的结论已过期）：

| 位置 | 现状 | 处理 |
| --- | --- | --- |
| `studio/dashboard-editor/editor-shell.ts ↔ home/` | 已解决：`editor-shell.ts` 于 2026-12-11 拆为 `canvas/`（编辑器单体逻辑）与 `boot/lifecycle.ts`（引导体），`home/` 目录随之消失 | 无需再改，`check:ledgers` 断言 `dashboard-editor/home` 不得复活 |
| `platform/core/db/models.py ↔ models/` | `models/` 目录只剩 `__pycache__` | 已删除空目录（`models.py` 仍是唯一实现） |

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
  —— **2026-12-05 已按这条要求删除**，单独提交、`check:selftests` 75/75 与逐模块
  import 冒烟都过了，判据见 §十。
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
`bun run analyze:modules` 生成的 `docs/analysis/module-clusters/report.md`（本地产物，
不入库，随时可删可重建）与本次提交说明。

## 七、扁平化与合并（2026-12-01 起）

### 7.1 目标与现状

- 起点：381 个目录 / 2867 个代码文件，深度峰值 8 层（studio/app/renderer/panel-seams/controls）
- 第一轮（§7）：333 个目录 / 2745 个文件
- 第二轮（§8）：见 §8.2 的簇清单
- **第三轮后（§9，当前）**：342 个目录 / 2576 个代码文件，深度 ≥ 8 的目录 1 个
  （仅剩 `studio/runtime/config-ui/config-editor/rendering`，属 URL 契约区）
- 目标：约 1355 文件 / 219 目录（自下而上估，非拍数）

> 数字口径：只统计代码文件（`.ts/.tsx/.js/.jsx/.mjs/.cjs/.py/.pyi/.vue/.css/.html/.sh`），
> 排除 `node_modules`/`dist`/`build`/`data`/`.venv-store`/`public/static/vendor`。
> 复算：按上面的口径数 `git ls-files` 里的代码文件与目录即可。当时的一次性统计脚本
> 放在 `docs/analysis/refactor/` 里，属本地分析产物（不入库），已随该目录删除。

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

---

## 九、第三轮：全仓扁平化 + 多段前缀 + barrel 合并（2026-12-01 晚）

### 9.1 这一轮换了判据

前两轮按「目录整体」并，容易把不同职责的文件并到一起。这一轮的合并判据是
**importer 集合完全相同 + 文件名共享同一特征前缀** —— 也就是 §7.3 已经写下的那条。
它比「代码相似度」更能抓到「同一职责的多个切面」（`utility-meter-popup.calendar`
与 `.charts` 的 token 几乎不重叠，但确实是同一件事）。

代码相似度（token Jaccard）在 313,562 对全仓比较里只有 1 对 > 0.80，说明仓库里
**没有**遗留的重复实现 —— 这一条只用来证明「没有近乎重复的文件」，不用来找合并对象。

### 9.2 做了什么

| 类别 | 数量 | 净减文件 |
| --- | ---: | ---: |
| 特征族合并（N→1） | 9 组 | 14 |
| barrel 与唯一实现合并（`<域>/index.ts` 吸收 `model.ts`） | 7 组 | 7 |
| 删除陈旧副本 | 1 | 1 |
| 去冗余前缀（含**多段**前缀） | 175 | 0 |
| 目录扁平化 | 3 处 / 224 文件 | 0 |

结果：2598 → 2576 个代码文件，343 → 342 个目录，深度 ≥ 8 的目录 14 → 1。

### 9.3 多段前缀：只去一层是不够的

第二轮只去了「父目录名」这一段。实际存在两层乃至三层的重复：

```
features/settings/perception/voice/settings-voice-tts-section.css
                                    └─ settings + voice 都是祖先目录名
                                    → tts-section.css
studio/authoring/scene/overview/studio-overview-stack.ts
                                └─ studio + overview 都是祖先目录名
                                → stack.ts
```

判据：反复去掉「等于任一祖先目录名的前缀」，直到不再命中；剩余名必须
非空、≥4 字符、不是 `index/types/utils/config/style` 这类过泛词，且不得与同名目录并存。

三条例外（**不改**，各有确定理由）：
- `Kernel/frontend-config.ts` → 若改成 `config.ts`，会与 `kernel/config/` 形成
  `config.ts` ↔ `config/` 并存（§2.4 记录的形态）
- `studio/authoring/loaders/studio-external-models.ts` → `external-models.ts`
  会与同目录 `external-models/` 并存
- `studio/authoring/scene/studio-scene-style.ts` → `style.ts` 过于含糊，丢失「场景」语义

### 9.4 barrel 合并：`export * from './model'` 的特例

`packages/shared/src/<域>/` 下同时有 `index.ts` 与 `model.ts`。当 `index.ts` 对
`model.ts` 做**完整转发**（`export *` 或具名清单逐项覆盖全部导出）时，合并后公共
导出面完全不变 —— 这是唯一能安全去掉 barrel 层的情形。

七个域都满足（home / config / notification / entity / setup / earthquake / ha）。
反例：`ha/index.ts` 只转发 `model.ts` 的 7 个导出中的 7 个 → 满足；但若某个域只转发
一部分，合并会把私有符号暴露成公共 API，**必须逐域核对导出清单**，不能批量套用。

### 9.5 明确不做的三件事（都验证过，不是偷懒）

1. **跨目录同调用方簇（29 个）**：最大的 22 文件簇全是 `studio/authoring/**` 下
   不同职责的文件（`iframe-messages` / `keyboard-shortcuts` / `draco-loader` /
   `pointer-input` / `lights/*` …）。它们的 importer 相同，是因为都只被
   `app-boot.ts` 这一个巨型编排器引用 —— 这正是 §7.3 警告的情形：调用方是一个
   编排器时，「同调用方」不等于「同一件事」。
2. **纯转发文件（26 个）**：逐个看过，多数是打包边界或契约点，注释里写明了理由 ——
   `devices-theme-loader.ts`（CSS 单点引入，防重复下载）、`list-page/shell.ts`
   （按需 CSS chunk）、`scene-depth.ts`（classicEntries 硬编码）、
   `lifecycle.ts`（boot entry，19 个消费者）。删掉会破坏分块或构建入口。
3. **薄包装 `.vue`（7 个）**：模板只包一个组件、script 无逻辑的那几个（如
   `PaletteSettings.vue` 8 行包 `PalettePanel`）确实可以删掉让调用方直接用被包组件，
   但组件名承载「在设置页里叫 PaletteSettings」这层语境，删除会把语境压平。属命名
   判断题，不按机械规则做。

### 9.6 这一轮踩到的三个新坑

1. **按 basename 全局映射会误伤同名模块**：`entity_area → area` 把
   `domains/entity_state/entity_area.py`（未改名）的导入也一起改了，后端启动即
   `ImportError`。判据改成「先把点分路径解析成真实文件路径，只有恰好等于待改名
   文件时才改」。
2. **`import * as NS, { a }` 是非法语法**：两个文件一个用命名空间、一个用具名导入，
   归并后必须拆成两条语句。
3. **合并产物后来又被改名**：`studio-television.ts` 先由合并产生、又被去 `studio-`
   前缀成 `television.ts`。验证脚本的「基线 → 最终位置」解析必须支持**链式**
   （改名链 + 合并重定向串联），只做一层会把中间态当最终态。

### 9.7 改名时新增的必查点

| 位置 | 内容 | 失败模式 |
| --- | --- | --- |
| `ops/checks/business/*_selftest.py` | 有 1 条按**路径**读前端源码（`spiral_stairs_registry_selftest.py` 的 `ROLES`） | 自检直接 FileNotFoundError |
| `ops/checks/frontend/camera-frame-roundtrip.mjs` | `path.join(SRC, 'authoring/...')` 动态 import | 检查脚本 MODULE_NOT_FOUND |
| 源码注释里的 `` `xxx.ts` `` | 指向被改名文件的文案 | 不会报错，只是文档失真 |
| `biome.json` overrides / files.includes | 指向已不存在的路径 | 规则静默不生效（本轮清掉 2 条陈旧项） |

### 9.8 dist 产物的压缩覆盖（三个静默漏点）

「构建通过、类型检查通过、门禁全绿」并不表示产物被压缩过。三处漏点各有原因，
共同点是**都不会报错**：

| 漏点 | 原因 | 体积代价 |
| --- | --- | --- |
| `static/**/*.css` | `public/static` 原样拷进产物，不经打包器，`build.cssMinify` 覆盖不到 | `studio.css` 42KB、`app.css` 22KB，合计约 300KB |
| `static/**/*.js` | 同上（手写经典脚本：`boot-guard.js`、`3d-studio/studio-loading.js`） | `boot-guard.js` 27.9KB → 7.9KB（-72%） |
| `modules/runtime/**/*.css` | runtime 构建用自己的 `closeBundle` 直接 `writeFileSync`，绕过 Vite 的 CSS 管线 | `core/stage.css` 210KB → 174KB，21 个文件 |

处理方式：
- 前两类由 `ops/scripts/minify-dist-assets.mjs` 在 `build:frontend` 链条里压缩，
  `check:dist-assets` 用同源判据校验（收益 ≥512B 或「换行 ≥10 且仍有收益」）；
- 第三类在 `vite.runtime.config.ts` 的 `bundleRuntimeCss` 里压（构建自洽：只跑
  runtime 构建也不会漏），同时把它纳入 `minify-dist-assets` 的扫描范围，让回归能被门禁抓到。

**触发条件**：只跑裸 `vite build` 会跳过 `minify:dist-assets`。本仓库真实发生过两次
（§9 之前排查 chunk 体积时），所以 `build:frontend` 的链条顺序不能改。
`static/vendor/**` 是例外：第三方原样分发，由 `sync:three` 对齐上游产物，重压会让
「上游更新时无法 diff」。

同类陷阱：`lightningcss` 的 `TransformResult.code` 是 `Uint8Array` 而非 Buffer ——
`code.toString('utf8')` 得到的是字节列表而非文本，而且 `Uint8Array#toString()` 不接受
编码参数（`tsc` 会报 `Expected 0 arguments`）。

## 十、2026-12-05 清理轮次：删了什么、留了什么

这一轮的目标是「死代码 / 注释 / 性能 / 无关文件」，口径与前三轮治理不同：前三轮在
**结构**上判（合并、改名、扁平化），这一轮在**可达性**上判（有没有人用）。

### 10.1 实际删除

| 类别 | 数量 | 判据 |
| --- | ---: | --- |
| 只在本文件内使用、却带 `export` 的符号 | 910 | 全仓 import 方为 0 → 只删 `export` 关键字 |
| 全仓零引用的顶层声明（含 32 行级类型别名） | 137 | import 方与本文件引用都为 0 → 整段删 |
| 因上面两项失去唯一消费者的私有辅助 | 41 | 以 `tsc` 的 `TS6133/TS6196` 为真源迭代删 |
| 后端零引用整模块 | 3 | 同 §四 的约定，单独提交 + 自检 + import 冒烟 |
| 后端零引用模块级定义 | 16 | `ast` 精确区间删除；前向引用字符串的条目保留 |
| 注释里的版本号标注 | 124 | 版本号对读者无信息量，约束本身保留 |
| 合并遗留的分段横幅（`# ===== x.py =====`） | 9 | §8 合并的副产物，函数并入后已无指向 |

### 10.2 明确**不删**的东西（都是踩过或差点踩到的）

| 对象 | 为什么不删 |
| --- | --- |
| 契约区（`studio/runtime｜bridge｜shims｜workers`）的 51 条未使用导出 | 这些文件靠公开 URL 与 `manifest.json` 白名单加载，静态导入图看不见。`docs/analysis/tools/url-contract.mjs` 复核：170 个契约区文件里只有 1 个既无 URL 也无导入方（`runtime/security/door-motion-source.ts`），其余全部可达 |
| 195 条「历史叙述」注释 | 分类器按 `此前／旧实现` 命中，但它们几乎都在**解释当前形状的成因**（「旧实现这里静默 pass，于是磁盘上留明文引导密钥而运维毫无线索」）。这类注释是本仓库最有价值的部分，整条删会把约束一起丢掉 |
| 29 个纯转发文件 | 多数是 `features/*/index.ts` 这样的域 barrel：删掉会把内部文件路径泄漏成公共 API。`shims/*` 是 `tsconfig.paths` 的解析目标，删了 three 整条导入链失效 |
| 2 个薄包装 `.vue` | 包一层是为了保留「在设置页里叫 PaletteSettings」这层语境（同 §9.5.3） |
| `as xxx2` 别名（1107 处 / 108 文件） | 根因是 godfile 的同名导出扇出。这一轮清完未使用导出后重算，冲突集没有变小，说明它们来自**仍在使用的**同名导出，不是残留 |
| MDI 图标（7472 个） | 图标名来自 HA 实体的 `icon` 属性，是**运行期数据**而不是代码常量。按静态引用判死会删掉用户正在用的图标 |
| 680 个 GLB | 全部能在 `specs/model-file-names.json` 的 341 个 stem 里找到归属（含 `-lite`），零孤儿 |

### 10.3 这一轮新增的审计入口（一次性脚本，在 `docs/analysis/tools/`）

`docs/` 整体 gitignore，这些脚本随目录销毁，结论留在本节与提交说明里：

| 脚本 | 作用 |
| --- | --- |
| `unused-exports.mjs` | 名字级穿透 barrel 找零导入导出；区分「整段可删」与「只删 export」 |
| `unused-python.py` | `ast` 找后端零引用模块级定义；跳过含动态取名的模块 |
| `url-contract.mjs` | 把 URL / classicEntries / warmup / Worker / tsconfig paths 五类引用解析成可达性 |
| `hot-path.mjs` | 静态定位 rAF 分配、未清理监听、轮询、deep 侦听、async 里的同步 IO |
| `strip-export.mjs` / `remove-unused-symbols.mjs` / `cleanup-unused-locals.mjs` / `remove-python-symbols.py` | 四步删除的执行端，都以编译器的报错为最终判据 |

### 10.4 三个必须记住的坑

1. **再导出语句本身是硬约束**：`export { x } from './y'` 要求 y 真的导出 x，哪怕这个
   barrel 名字没人用。只看「y 的 x 有没有消费者」就会把构建打断（本轮补回 31 处）。
   `typecheck` 是这个方向的**完整**检查，删完必须跑。

2. **`*/scripts` 与 `ops/` 会用算出来的路径动态导入前端源码**：

   ```js
   const { modelAssetFolder, modelPbrIsReplaced } = await import(
     path.join(frontendSrc, 'materials/material-pipeline.ts')
   )
   ```

   specifier 是 `path.join` 的结果，名字级静态分析解析不到；而这些 `.mjs` 又不在 TS
   工程里，`typecheck` 也不会报。后果是**静默**的：删掉的符号在解构时变成 `undefined`，
   只有在跑 `check:model-artifacts` / `check:material-coverage` 时才会炸成
   `X is not a function`。本轮因此回滚了 10 个「被脚本消费」的文件。
   判据已写进 `docs/analysis/tools/restore-dynamic-imports.mjs`：扫 `ops/` 与各包
   `scripts/` 里像源码路径的字面量，后缀匹配到真实文件后，这些文件的导出面**一律不收窄**。

3. **装饰器就是注册，函数名不会出现在任何 import 里**：`products_cache.py` 的两个
   SQLAlchemy 钩子

   ```python
   @event.listens_for(Session, "after_commit")
   def _invalidate_after_commit(session: Session) -> None:  # pyright: ignore[reportUnusedFunction]
   ```

   在全仓零引用，`ruff` / `pyright` / `typecheck` 全都不会报错 —— 它们本来就被
   `reportUnusedFunction` 显式压掉了。删掉后商品目录缓存**再也不会失效**（写库成功
   但列表一直返回旧数据），而门禁全绿。已回滚。
   判据已收紧：后端模块级函数**只要带装饰器就不作死代码判定**。

4. **自检里的 `export function` 断言会误伤**：`region_highlight_shoulder_selftest` 用
   `"export function brightnessTopKnee" in source` 判存在。公开面收窄后断言失效，
   判据已改成只查 `function brightnessTopKnee` —— 自检要钉的是「函数在」，不是「它导出」。

### 10.5 性能：这一轮的结论是「几乎不用改」

`audit:frontend:check` 的结构层（CSS 跨 chunk 重复、全站私有样式、perf 分档够不到 body
浮层）三项**本来就是 0**。热路径静态扫描 40 条，逐条看下来只有 2 处是真问题：

- `api/fonts.py` / `api/studio3d.py` 在 `async def` 里同步 `read_bytes()` 整个上传文件
  （上限 32 MB），阻塞事件循环。已改为 `asyncio.to_thread`。
- `UsageStats.vue`（原 `DeviceUsageStats.vue`）的 `watch(usageData, …, { deep: true })`：`usageData` 派生自
  整体替换的 ref，浅侦听已足够。已改浅侦听。

其余命中都是**判据噪音**，已在工具侧修正（而不是改代码）：`deep: true` 出现在
「说明为什么不用 deep」的注释里；监听器用 `AbortController` 的 `signal` 卸载但键序
没被识别；rAF 回调是一次性的却按「每帧分配」记账。

### 10.6 2026-12-08：缺陷修复 + 安全清死代码

本轮不做结构扁平化，只修正确性与可达性清理：

| 类别 | 做了什么 |
| --- | --- |
| 门动画 `motionSource` | `security.ts` 经 `resolveDoorMotion` / `doorOpenerReading` 接到开门器+门磁；`buildLockMotionInput` 给门锁挂同扇开门器，并纳入「仅开门器」的门 |
| 店端退款升级拦截 | `_later_paid_upgrade_orders` 改为拦 `REFUNDABLE_STATUSES`（含已收款未履约），不再只看 `fulfilled_at` |
| studio3d 模型上传 | `upload_studio3d_model` 写盘/fsync 与导出 ZIP 一样进 `asyncio.to_thread` |
| 非契约区死导出 | 再收窄一批 `export-unnecessary`，删除一批非契约 `unused-symbol`；**保留** scripts 动态导入的 `material-pipeline` / `model-asset-folders` 符号 |
| 店端 race-smoke | 补回 `homeos-store/frontend/scripts/_store_frontend_race_smoke.mjs`，并修正 feature 路径注释 |

**仍不删**：契约区 URL 模块、godfile、已知环、`scene-depth` 手抄件、MDI/GLB、装饰器注册。

### 10.7 2026-12-08：同效减量（薄门面 + 开门器 UI）

| 类别 | 做了什么 |
| --- | --- |
| 店端 `ops` 薄门面 | 删除 `ops/{features,incidents,mailer,mail_settings}.py`；调用改 `core.features` / `infra.*`；保留 `site_settings` / `appearance` |
| 店端 `security.security` | 调用改 `core.clock|ids|text` / `security.passwords` / `homeos_shared.password_policy` 后删除门面文件 |
| 开门器/开窗器配置 UI | 抽出 `opener-section-shared.ts`；删未用的 `doorContactLabel` |
| `door-motion-source` | 删未接线的 `DOOR_ANIMATION_TYPES` / `normalizeDoorAnimationType` / `rollerPose`（保留 `resolveDoorMotion` / `doorOpenerReading`） |

不合并门/窗运行时动画循环；不拆 godfile。

### 10.8 2026-12-10：残余瘦身（A/B/C/D 加力）

行为不变；门禁：`typecheck` / `format:check` / `lint:py` / `check:selftests`。

| 类别 | 做了什么 |
| --- | --- |
| A 注释 | 重扫后删 **70** 条无 `why` 的 history；**124** 条 why/约束类保留 |
| B reexport | 收窄 16 条非契约 `local-reexport`（climate/earthquake/setup-wizard/user-decorations/contact-shadow/region-lights/render/registry/layout 等） |
| C godfile | `home.ts` 机械整文件拆分因相对路径/`noUnusedLocals` 失败已回滚；改为抽出 `render-kit/camera-view.ts`、`camera-motion.ts`、`idle-quality.ts`，`render.ts` 约 **6879→6437** |
| D 导出收窄 | 含契约区共剥 **262** 处 `export-unnecessary`；随后 `restore-dynamic-imports --write` **补回 77** 处（ops/`scripts` 动态导入面）；本轮再收窄 `StatusSectionDeps` 等非契约本文件类型。剩余 `export-unnecessary`（~84）几乎全在动态导入消费面（presets / region-lights / floor-finish / model-asset-folders 等），**不可再机械剥** |
| 其它死符号 | 删 `layout.ts#merge`、`isRecord`、`vehiclePresenceMoving`；`windowModelIdSet` 单点收敛 |

**仍不删**：URL 契约区 `unused-symbol` 整段、why 型历史注释、MDI/GLB、装饰器注册、`model-asset-folders` / `material-pipeline` / presets 等脚本与自检面。`stage.ts` 大拆需单独按导入图做，不可再整文件复制 preamble（`home.ts`/`lifecycle-boot.ts` 已于 §十二批拆为 `canvas/` + `boot/lifecycle.ts`）。

**复核（同日，不拆 godfile）**：零引用文件 0；`export-unnecessary`/`unused-symbol` 开放面 0（余项均契约或动态导入/前向引用，如 `MediaPlaylistItemDto`）；注释候选 124 全带 `why`。额外清掉无人查询的 `container-name: editor-preview` / `hos-page`（保留 `container-type`，匿名 `@container` / `cqw` 不受影响），并更正 `chrome.css`（原 `studio-chrome.css`）里过时的具名容器说明。
