<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import SceneStage from "@store/core/ui/SceneStage.vue";
import DeckTiles from "@store/core/ui/DeckTiles.vue";
import EntryShell from "@homeos/shared/components/EntryShell.vue";
import type { EntryStep } from "@homeos/shared/components/entry-step";
import PasswordField from "@homeos/shared/components/PasswordField.vue";
import { api } from "@store/core/http/http";
import { retryAfterSeconds } from "@store/core/http/error";
import { errorMessage } from "@store/core/model/store-types";
import { useSessionStore } from "@store/core/utils/session";
import { useSiteStore } from "@store/core/utils/site";
import { useStoreToast } from "@store/core/utils/toast";
import { useCodeCooldown } from "@homeos/shared/utils/use-cooldown";
import { clearInvite, readInvite } from "@store/modules/storefront/auth/model/invite";
import { isPasswordPolicyCompliant, PASSWORD_POLICY_MESSAGE } from "@homeos/shared/security/password-policy";

const props = defineProps<{ mode: string }>();
const router = useRouter();
const session = useSessionStore();
const site = useSiteStore();
const toast = useStoreToast();

const login = reactive({ account: "", password: "" });
const register = reactive({
  username: "",
  email: "",
  code: "",
  referralCode: "",
  password: "",
  confirmPassword: "",
});
const forget = reactive({ email: "", code: "", password: "", confirmPassword: "" });
const verify = reactive({ email: "", code: "" });
const verifyCooldown = useCodeCooldown();

const submitting = ref(false);
/** 验证码「发送中」标记：防连点发两封邮件（与 `submitting` 分开，两者互不阻塞）。 */
const sendingCode = ref(false);
/** 认证成功后已安排跳转：此时不再释放 `submitting`，避免 350ms 间隙里重复提交。 */
let navigating = false;
let redirectTimer: number | undefined;
function scheduleRedirect(target: string, delay: number) {
  if (redirectTimer !== undefined) window.clearTimeout(redirectTimer);
  redirectTimer = window.setTimeout(() => {
    redirectTimer = undefined;
    void router.push(target);
  }, delay);
}

onBeforeUnmount(() => {
  if (redirectTimer !== undefined) {
    window.clearTimeout(redirectTimer);
    redirectTimer = undefined;
  }
});
const mismatch = ref(false);
const errorText = ref("");
const registerCooldown = useCodeCooldown();
const forgetCooldown = useCodeCooldown();

const mode = computed(() => props.mode);

/** 账号访问的三步：编号只在这条轨道里出现一次。 */
const AUTH_FLOW_STEPS = [
  { key: "login", label: "登录" },
  { key: "register", label: "注册" },
  { key: "forget", label: "找回密码" },
  { key: "verify", label: "验证邮箱" },
] as const;

const stepList = computed<EntryStep[]>(() => {
  const activeIndex = AUTH_FLOW_STEPS.findIndex((step) => step.key === mode.value);
  return AUTH_FLOW_STEPS.map((step, index) => ({
    key: step.key,
    label: step.label,
    ordinal: String(index + 1).padStart(2, "0"),
    state: index === activeIndex ? "current" : index < activeIndex ? "done" : "todo",
  }));
});

/** 三页共用一套坞体（描边、四角、开通轨、抬头），只有表单不同 —— 抬头文案随模式取。文案与改造前逐字一致，只是从模板搬进数据里，省掉三份重复的面板骨架。 */
const PANEL_COPY = {
  login: {
    eyebrow: "登录",
    secure: "账号或邮箱登录",
    title: "登录后取回你的授权",
    desc: "用账号或邮箱登录均可。订单、激活码与设备绑定仍挂在注册邮箱下；换设备登录，购买记录跟人走。",
    meta: ["登录态失效可重登", "已授权设备不因重登解绑"],
    note: "换浏览器只是重新登录一次，激活码与已绑定的设备仍挂在账号上。",
  },
  register: {
    eyebrow: "注册",
    secure: "账号 + 邮箱验证",
    title: "开一个订单跟着你的账号",
    desc: "账号用于登录，邮箱用于购买与发码；验证通过后即可下单。",
    meta: ["账号用于登录", "邮箱用于购买与发码", "邀请码选填"],
    note: "账号创建后即可下单，激活码会进入账号中心。",
  },
  forget: {
    eyebrow: "找回密码",
    secure: "验证码发到邮箱",
    title: "换一个能记住的密码",
    desc: "验证码只会发送到已注册的邮箱，重置成功后请用新密码重新登录。",
    meta: ["验证码有时效", "新密码至少 8 位，含字母与数字", "不影响已授权设备"],
    note: "已登录客户端的授权不受密码重置影响。",
  },
  verify: {
    eyebrow: "验证邮箱",
    secure: "验证码发到当前邮箱",
    title: "确认这是你的邮箱",
    desc: "未验证邮箱不能下单。验证码会发到当前账号绑定的邮箱。",
    meta: ["需先登录", "验证码有时效", "验证后即可购买"],
    note: "后台改过邮箱后需要重新验证。",
  },
} as const;

const panelCopy = computed(() => {
  const current = mode.value;
  if (current === "forget") return PANEL_COPY.forget;
  if (current === "register") return PANEL_COPY.register;
  if (current === "verify") return PANEL_COPY.verify;
  return PANEL_COPY.login;
});

onMounted(async () => {
  await site.load();
  register.referralCode = readInvite();
  if (mode.value === "verify") {
    try {
      await session.load();
      verify.email = String(session.account?.email || "");
    } catch {
      router.replace("/user/authentication/login");
    }
  }
});

watch(mode, () => {
  errorText.value = "";
  mismatch.value = false;
});

function validatePasswords(password: string, confirmation: string) {
  mismatch.value = Boolean(confirmation) && password !== confirmation;
  if (!isPasswordPolicyCompliant(password)) {
    errorText.value = PASSWORD_POLICY_MESSAGE;
    return false;
  }
  return !mismatch.value;
}

async function applyVerification(
  result: {
    resendAfter?: number;
    delivered?: boolean;
    deliveryPending?: boolean;
    deliveryError?: string;
    deliveryMode?: string;
  },
  cooldown: { startCooldown: (n: number) => void },
) {
  cooldown.startCooldown(Number(result.resendAfter) || 120);
  if (result.deliveryPending) {
    // 服务端已受理投递（SMTP 发信在响应之后），投递结果还没回来：按成功提示，不误报失败。
    toast.show("验证码正在发送，请稍后查收邮箱。");
    return;
  }
  if (result.delivered === true) {
    toast.show("验证码已发送，请检查邮箱。");
    return;
  }
  if (result.deliveryError) {
    toast.show(result.deliveryError, "err");
    return;
  }
  toast.show(`验证码未能通过邮件发出（当前投递方式：${result.deliveryMode || "未知"}），请联系客服。`, "err");
}

async function sendCode(purpose: "register" | "reset" | "verify") {
  // 防连点：此前完全没有在途标记，双击会发两封验证码邮件，第二封还可能撞上服务端冷却而弹出「请稍后再试」—— 用户以为自己点错了。
  if (sendingCode.value) return;
  errorText.value = "";
  const target = purpose === "register" ? register : purpose === "verify" ? verify : forget;
  const cooldown = purpose === "register" ? registerCooldown : purpose === "verify" ? verifyCooldown : forgetCooldown;
  const email = target.email.trim();
  if (!email) {
    errorText.value = "请先填写邮箱。";
    return;
  }
  sendingCode.value = true;
  try {
    const result = await api<{
      resendAfter?: number;
      delivered?: boolean;
      deliveryPending?: boolean;
      deliveryError?: string;
      deliveryMode?: string;
    }>("/verifications", { method: "POST", body: JSON.stringify({ email, purpose }) });
    await applyVerification(result, cooldown);
  } catch (error) {
    // 等待时间由 `api-error` 统一解析（`errorMessage` 也会把它拼进提示语），这里额外读一次是为了让发送按钮就地进入冷却，而不是让用户反复点。
    const wait = retryAfterSeconds(error);
    if (wait) cooldown.startCooldown(wait);
    errorText.value = errorMessage(error);
  } finally {
    sendingCode.value = false;
  }
}

/** 认证成功后的跳转。`submitting` 在跳转前**不释放**：否则 350ms 的间隙里按钮会重新可点，用户能再发一次`POST /auth/login`（成功页还没到）。 */
function afterAuth() {
  navigating = true;
  const target = session.hasPermanentLicense ? "/user/dashboard/index" : "/products";
  scheduleRedirect(target, 350);
}

async function submitLogin() {
  errorText.value = "";
  submitting.value = true;
  try {
    await session.login(login.account, login.password);
    if (session.account && session.account.emailVerified === false) {
      toast.show("请先验证邮箱后再购买。");
      navigating = true;
      scheduleRedirect("/user/authentication/verify", 350);
      return;
    }
    toast.show(session.hasPermanentLicense ? "登录成功，正在进入账号中心。" : "登录成功，正在进入购买页。");
    afterAuth();
  } catch (error) {
    errorText.value = errorMessage(error);
  } finally {
    if (!navigating) submitting.value = false;
  }
}

async function submitRegister() {
  errorText.value = "";
  if (!validatePasswords(register.password, register.confirmPassword)) return;
  submitting.value = true;
  try {
    const result = await session.register({
      username: register.username,
      email: register.email,
      code: register.code,
      password: register.password,
      confirmPassword: register.confirmPassword,
      referralCode: register.referralCode.trim() || null,
    });
    clearInvite();
    const note = (result as { referralNote?: string }).referralNote;
    toast.show(
      note
        ? `注册成功。${note}`
        : session.hasPermanentLicense
          ? "注册成功，正在进入账号中心。"
          : "注册成功，正在进入购买页。",
    );
    afterAuth();
  } catch (error) {
    errorText.value = errorMessage(error);
  } finally {
    if (!navigating) submitting.value = false;
  }
}

async function submitVerify() {
  errorText.value = "";
  submitting.value = true;
  try {
    await api("/account/email/verify", {
      method: "POST",
      body: JSON.stringify({ email: verify.email.trim(), code: verify.code.trim() }),
    });
    await session.load(true);
    toast.show("邮箱已验证。");
    afterAuth();
  } catch (error) {
    errorText.value = errorMessage(error);
  } finally {
    if (!navigating) submitting.value = false;
  }
}

async function submitForget() {
  errorText.value = "";
  if (!validatePasswords(forget.password, forget.confirmPassword)) return;
  submitting.value = true;
  try {
    await api("/auth/password/reset", {
      method: "POST",
      body: JSON.stringify({
        email: forget.email.trim(),
        code: forget.code.trim(),
        password: forget.password,
        confirmPassword: forget.confirmPassword,
      }),
    });
    toast.show("密码已重置，请重新登录。");
    navigating = true;
    scheduleRedirect("/user/authentication/login", 500);
  } catch (error) {
    errorText.value = errorMessage(error);
  } finally {
    if (!navigating) submitting.value = false;
  }
}
</script>

<template>
  <!-- 外壳：`.hos-page / 背景 / .hos-dock / .hos-panel / 边缘光 / 四角 / 入轨信号` 全部来自@homeos/shared 的 EntryShell（主应用五个入户页同一份）。`:panel-key="mode"` 让切换模式时只重建坞体、重放 hos-rise 入场；场景（SceneStage）留在外壳里不重建，避免切页时背景闪一下。 -->
  <EntryShell
    class="hb-auth-stage"
    tone="accent"
    :eyebrow="panelCopy.eyebrow"
    :secure="panelCopy.secure"
    :title="panelCopy.title"
    :description="panelCopy.desc"
    :steps="stepList"
    steps-label="账号访问进度"
    :panel-key="mode"
    :panel-attrs="{ 'data-store-page': mode }"
  >
    <template #scene><SceneStage page="store" /></template>

    <DeckTiles page="store" />

    <template v-if="mode === 'login'">
      <form class="hos-form" @submit.prevent="submitLogin">
        <p v-if="errorText" id="store-login-error" class="hos-msg is-err" role="alert">{{ errorText }}</p>
        <div class="hos-field">
          <div class="hos-label-row"><label for="store-login-account">账号或邮箱</label></div>
          <div class="hos-control">
            <input
              id="store-login-account"
              v-model="login.account"
              inputmode="email"
              autocomplete="username"
              placeholder="账号或邮箱"
              required
            />
          </div>
        </div>
        <div class="hos-field">
          <div class="hos-label-row">
            <label for="store-login-password">密码</label>
            <RouterLink class="hos-hint" to="/user/authentication/forget">忘记密码？</RouterLink>
          </div>
          <PasswordField
            id="store-login-password"
            v-model="login.password"
            name="password"
            :disabled="submitting"
            :describedby="errorText ? 'store-login-error' : ''"
          />
        </div>
        <div class="hos-actions">
          <button class="hos-btn-primary" type="submit" :disabled="submitting">
            {{ submitting ? "登录中…" : "登录" }}
          </button>
        </div>
      </form>
      <p class="hos-switch">还没有账号？<RouterLink to="/user/authentication/register">立即注册</RouterLink></p>
    </template>

    <template v-else-if="mode === 'verify'">
      <form class="hos-form" @submit.prevent="submitVerify">
        <p v-if="errorText" id="store-verify-error" class="hos-msg is-err" role="alert">{{ errorText }}</p>
        <div class="hos-field">
          <div class="hos-label-row"><label for="store-verify-email">当前邮箱</label></div>
          <div class="hos-control">
            <input id="store-verify-email" v-model="verify.email" type="email" autocomplete="email" readonly />
          </div>
        </div>
        <div class="hos-row-2">
          <div class="hos-field">
            <div class="hos-label-row"><label for="store-verify-code">邮箱验证码</label></div>
            <div class="hos-control">
              <input id="store-verify-code" v-model="verify.code" type="text" inputmode="numeric" maxlength="6" placeholder="6 位验证码" required />
            </div>
          </div>
          <div class="hos-field hos-field--action">
            <div class="hos-label-row" aria-hidden="true">&nbsp;</div>
            <button type="button" class="hos-btn-ghost" :disabled="verifyCooldown.cooldown.value > 0 || sendingCode" @click="sendCode('verify')">
              {{ sendingCode ? "发送中…" : verifyCooldown.cooldown.value > 0 ? `${verifyCooldown.cooldown.value} 秒后重发` : "获取验证码" }}
            </button>
          </div>
        </div>
        <div class="hos-actions">
          <button class="hos-btn-primary" type="submit" :disabled="submitting">
            {{ submitting ? "验证中…" : "验证邮箱" }}
          </button>
        </div>
      </form>
      <p class="hos-switch"><RouterLink to="/user/dashboard/index">返回账号中心</RouterLink></p>
    </template>

    <template v-else-if="mode === 'forget'">
      <form class="hos-form" @submit.prevent="submitForget">
        <p v-if="errorText" id="store-forget-error" class="hos-msg is-err" role="alert">{{ errorText }}</p>
        <div class="hos-field">
          <div class="hos-label-row"><label for="store-forget-email">注册邮箱</label></div>
          <div class="hos-control">
            <input id="store-forget-email" v-model="forget.email" type="email" autocomplete="email" placeholder="name@example.com" required />
          </div>
        </div>
        <div class="hos-row-2">
          <div class="hos-field">
            <div class="hos-label-row"><label for="store-forget-code">邮箱验证码</label></div>
            <div class="hos-control">
              <input id="store-forget-code" v-model="forget.code" type="text" inputmode="numeric" maxlength="6" placeholder="6 位验证码" required />
            </div>
          </div>
          <div class="hos-field hos-field--action">
            <div class="hos-label-row" aria-hidden="true">&nbsp;</div>
            <button type="button" class="hos-btn-ghost" :disabled="forgetCooldown.cooldown.value > 0 || sendingCode" @click="sendCode('reset')">
              {{ sendingCode ? "发送中…" : forgetCooldown.cooldown.value > 0 ? `${forgetCooldown.cooldown.value} 秒后重发` : "获取验证码" }}
            </button>
          </div>
        </div>
        <div class="hos-row-2">
          <div class="hos-field">
            <div class="hos-label-row"><label for="store-forget-password">新密码</label></div>
            <PasswordField id="store-forget-password" name="password" v-model="forget.password" autocomplete="new-password" placeholder="至少 8 位，含字母与数字" :minlength="8" :disabled="submitting"
              :describedby="mismatch ? 'store-forget-mismatch' : errorText ? 'store-forget-error' : ''" />
          </div>
          <div class="hos-field">
            <div class="hos-label-row"><label for="store-forget-confirm">确认新密码</label></div>
            <PasswordField id="store-forget-confirm" name="password_confirmation" v-model="forget.confirmPassword" autocomplete="new-password" placeholder="请再次输入密码" :minlength="8" :disabled="submitting"
              :invalid="mismatch" :describedby="mismatch ? 'store-forget-mismatch' : errorText ? 'store-forget-error' : ''" />
          </div>
        </div>
        <p v-if="mismatch" id="store-forget-mismatch" class="hos-msg is-err" role="alert">两次输入的密码不一致。</p>
        <div class="hos-actions">
          <button class="hos-btn-primary" type="submit" :disabled="submitting">
            {{ submitting ? "重置中…" : "重置密码" }}
          </button>
        </div>
      </form>
      <p class="hos-switch"><RouterLink to="/user/authentication/login">返回登录</RouterLink></p>
    </template>

    <template v-else>
      <form class="hos-form" @submit.prevent="submitRegister">
        <p v-if="errorText" id="store-register-error" class="hos-msg is-err" role="alert">{{ errorText }}</p>
        <div class="hos-row-id">
          <div class="hos-field">
            <div class="hos-label-row"><label for="store-register-username">账号</label></div>
            <div class="hos-control">
              <input
                id="store-register-username"
                v-model="register.username"
                autocomplete="username"
                placeholder="登录用账号"
                minlength="3"
                maxlength="64"
                pattern="[^@\s]{3,64}"
                title="账号至少 3 位，不能包含 @ 或空格（@ 保留给邮箱登录）"
                required
              />
            </div>
          </div>
          <div class="hos-field">
            <div class="hos-label-row"><label for="store-register-email">邮箱</label></div>
            <div class="hos-control">
              <input id="store-register-email" v-model="register.email" type="email" autocomplete="email" placeholder="name@example.com" required />
            </div>
          </div>
          <div class="hos-field hos-field--action">
            <div class="hos-label-row" aria-hidden="true">&nbsp;</div>
            <button type="button" class="hos-btn-ghost" :disabled="registerCooldown.cooldown.value > 0 || sendingCode" @click="sendCode('register')">
              {{ sendingCode ? "发送中…" : registerCooldown.cooldown.value > 0 ? `${registerCooldown.cooldown.value} 秒后重发` : "获取验证码" }}
            </button>
          </div>
        </div>
        <div class="hos-row-2">
          <div class="hos-field">
            <div class="hos-label-row"><label for="store-register-code">邮箱验证码</label></div>
            <div class="hos-control">
              <input id="store-register-code" v-model="register.code" type="text" inputmode="numeric" maxlength="6" placeholder="6 位验证码" required />
            </div>
          </div>
          <div class="hos-field">
            <div class="hos-label-row">
              <label for="store-register-referral">邀请码（选填）</label>
              <span class="hos-hint">仅邀请绑定 · 无折扣</span>
            </div>
            <div class="hos-control">
              <input id="store-register-referral" v-model="register.referralCode" type="text" maxlength="8" pattern="[2-9A-HJ-NP-Za-hj-np-z]{8}" autocapitalize="characters" spellcheck="false" placeholder="8 位邀请码（大写字母与数字）" title="8 位邀请码，由大写字母与数字组成（不含 0/1/I/O）" />
            </div>
          </div>
        </div>
        <div class="hos-row-2">
          <div class="hos-field">
            <div class="hos-label-row"><label for="store-register-password">密码</label></div>
            <PasswordField id="store-register-password" name="password" v-model="register.password" autocomplete="new-password" placeholder="至少 8 位，含字母与数字" :minlength="8" :disabled="submitting"
              :describedby="mismatch ? 'store-register-mismatch' : errorText ? 'store-register-error' : ''" />
          </div>
          <div class="hos-field">
            <div class="hos-label-row"><label for="store-register-confirm">确认密码</label></div>
            <PasswordField id="store-register-confirm" name="password_confirmation" v-model="register.confirmPassword" autocomplete="new-password" placeholder="请再次输入密码" :minlength="8" :disabled="submitting"
              :invalid="mismatch" :describedby="mismatch ? 'store-register-mismatch' : errorText ? 'store-register-error' : ''" />
          </div>
        </div>
        <p v-if="mismatch" id="store-register-mismatch" class="hos-msg is-err" role="alert">两次输入的密码不一致。</p>
        <div class="hos-actions">
          <button class="hos-btn-primary" type="submit" :disabled="submitting">
            {{ submitting ? "注册中…" : "注册" }}
          </button>
        </div>
      </form>
      <p class="hos-switch">已有账号？<RouterLink to="/user/authentication/login">立即登录</RouterLink></p>
    </template>

    <!-- 坞脚：三种模式共用一块结构，只有条目与那句说明随模式变。改造前三个分支各写一份 .hos-panel__copy，分隔条的判定也要各写一遍。 -->
    <template #copy>
      <div class="hos-panel__meta">
        <template v-for="(item, index) in panelCopy.meta" :key="item">
          <i v-if="index > 0" class="hos-panel__meta-sep" aria-hidden="true"></i>
          <span>{{ item }}</span>
        </template>
      </div>
      <p>{{ panelCopy.note }}</p>
    </template>
  </EntryShell>
</template>
