/** 场景壳的左栏文案（授权大厅 / 初始化 / 后台）。
 *
 * 字段名与取值规则在共享包 `@homeos/shared/scene/scene-values` 里单点化：主应用那侧是
 * **同一套形状、另一套文案**（`packages/shared/src/scene/scene-values.ts`）。
 * 文案是各域内容，留在本文件。
 */
import { resolveSceneValues, type SceneValues } from "@homeos/shared/scene/scene-values";
import { versionedAssetUrl } from "@homeos/shared/utils/asset-version";

const SHARED = {
  SHELL_TITLE: "HomeOS 授权服务中心",
  SHELL_NAME: "授权中心",
  LOGO_SRC: versionedAssetUrl("/store-static/homeos-mark.svg"),
};

const VALUES: Record<string, SceneValues> = {
  store: {
    STATUS_LABEL: "授权服务就绪",
    TITLE: "账号就是你的授权凭证",
    TAGLINE: "账号用于登录，邮箱用于购买与发码；一台机器一份授权，换设备记录跟人走",
    DOSSIER_LABEL: "授权档案",
    DOSSIER: [
      ["账号", "账号名登录，邮箱验证注册"],
      ["授权", "一机一码，可自助解绑换机"],
      ["发码", "支付成功后发到注册邮箱"],
      ["售后", "订单号 + 下单邮箱即可查询"],
    ],
  },
  setup: {
    STATUS_LABEL: "尚未初始化",
    TITLE: "这台机器还没有店长",
    TAGLINE: "先把管理员定下来，商品、订单与授权才有归属",
    DOSSIER_LABEL: "部署档案",
    DOSSIER: [
      ["身份", "管理员账号只建在这台机器上"],
      ["权限", "商品、订单、授权码与站点配置"],
      ["数据", "订单与激活码落在本机数据库"],
      ["之后", "进后台开张上架"],
    ],
  },
  admin: {
    STATUS_LABEL: "授权服务就绪",
    TITLE: "后台只开给本机的管理员",
    TAGLINE: "运营动作全部在这套部署上完成，不等云端下发",
    DOSSIER_LABEL: "后台档案",
    DOSSIER: [
      ["账号", "初始化时创建，不开放注册"],
      ["权限", "只认本机管理员，越权一律拒绝"],
      ["数据", "订单、授权与审计都留在本机库"],
      ["建议", "经 HTTPS 或反代，不直连公网"],
    ],
  },
};

/** 取某页的壳信息 + 文案；未登记的 `page` 回落到授权大厅。 */
export function sceneValues(page: string | undefined) {
  return resolveSceneValues(SHARED, VALUES, page, "store");
}
