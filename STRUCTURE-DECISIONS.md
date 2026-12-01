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
