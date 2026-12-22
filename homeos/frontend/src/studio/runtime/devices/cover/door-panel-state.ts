/** 门面板的状态机文案（`cover-panel.js` 的 `doorOpener` 分支）。为什么门面板不能复用窗帘的文案：窗帘报 `open / closed / opening / closing` 四态，文案是「已开启 / 已关闭 / 正在开启 / 正在关闭」。 */

/** 面板按钮的可用性。 */

/** 门面板的「开门器 vs 门磁」一致性提示（`cover-panel.js`）。 */
export function doorContactMismatchNotice(
  openerOpen: boolean | null,
  contactOpen: boolean | null,
  waitingForReset = false,
): string {
  if (waitingForReset) return ''
  if (openerOpen === null || contactOpen === null) return ''
  return openerOpen === contactOpen ? '' : '开门器与门磁状态不一致，请核对门或设备回报。'
}

/** 不可用原因（面板角标）。空串 = 可用。 */
