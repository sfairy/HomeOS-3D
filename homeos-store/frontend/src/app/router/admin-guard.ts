/** `/admin` 的路由级闸门。抽成「入参即依赖」的纯函数之后，`scripts/_store_admin_guard_smoke.mjs` 能用假 store 直接驱动它，把「未登录不放行 / 确认失败回登录屏 / 已验证不重复探针」变成断言。 */

const STORE_LOGIN_PATH = "/user/authentication/login";

/** 放行（`true`）或改道（`replace` 为 true 时不往历史里塞一条，避免「后退」回不去）。 */
type GuardResult = true | { path: string; replace: true };

/** 守卫实际读取的导航目标：只声明 `meta`。TypeScript 的「弱类型」检查（TS2559）不把索引签名算作「共同属性」，所以声明成 `{ requiresAuth?: unknown; area?: unknown }` 会让真实的`RouteLocationNormalized` 不可赋值 —— 两个形状都试过，都报 TS2559。 */
interface GuardRoute {
  meta?: Record<PropertyKey, unknown>;
}

/** 闸门依赖的会话能力，由 `stores/admin` 提供（`router/index.ts` 里注入真实现）。 */
interface AdminGateDeps {
  /** 服务端渲染进外壳的登录态：`guest` 表示服务端已确认这一页没有会话。 */
  serverAuthState(): string;
  /** 后台会话阶段：`boot` | `login` | `ready`。 */
  adminPhase(): string;
  /** 确认后台会话（`/auth/me` + 管理员作用域探针），返回是否可进后台。 */
  bootstrap(): Promise<boolean>;
  /** 会话确认失败时切回登录屏（并抹掉外壳上的登录态）。 */
  showLogin(): void;
}

/** 判定一次导航：放行、还是改道。 */
export async function resolveAdminGate(to: GuardRoute, deps: AdminGateDeps): Promise<GuardResult> {
  const meta = to.meta ?? {};
  if (meta.requiresAuth === true && deps.serverAuthState() === "guest") {
    return { path: STORE_LOGIN_PATH, replace: true };
  }
  if (meta.area !== "admin") return true;
  // 后台会话已经确认过（用户正在控制台里跳页）：不再重复探针。
  if (deps.adminPhase() === "ready") return true;
  // `bootstrap()` 自己会把失败原因写进 `loginError` 并落到 login 阶段（见 `stores/admin.ts`），正常路径不抛错；这里的 `catch` 只兜「探针自己炸了」——守卫抛错会让整次导航失败，而白屏比「回登录屏重来一次」糟糕得多。失败路径统一走下面的确定性回落。
  let ok: boolean;
  try {
    ok = await deps.bootstrap();
  } catch {
    // 探针自身抛错 = 确认失败，交给下面的确定性回落（不留空 catch 的语义债：失败路径有明确去处，且 store 那边已经把原因写进了 `loginError`）。
    ok = false;
  }
  if (ok) return true;
  // 确认不了后台会话（非管理员账号 / 会话在渲染后被踢掉）→ 切回登录屏状态，**放行**到`/admin` 就地显示后台登录屏。「未登录不下发 console bundle」这条验收由上面 `requiresAuth` 那条分支保证 —— 真正没会话的访客（`data-auth="guest"`）在更早一步就换页了，走不到这里。
  deps.showLogin();
  return true;
}
