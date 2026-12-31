<script setup lang="ts">
/** 编辑器对话框壳（弹出模块 / 项目 / 页面 / 复制 / 删除 / 错误与恢复）。改动约束：元素 id 属于对外契约，重命名/删除必须同步 `@/studio/dashboard-editor/**` 里的取值方。 */
</script>

<template>
    <dialog id="popup-name-dialog" class="settings-dialog popup-name-dialog" aria-labelledby="popup-name-dialog-title">
        <div class="dialog-heading">
            <div><span>COMBO POPUP</span>
                <h2 id="popup-name-dialog-title">新建组合弹窗</h2>
            </div><button id="popup-name-close" class="icon-button" type="button" aria-label="关闭">&times;</button>
        </div>
        <form id="popup-name-form" class="settings-form"> <label><span>组合弹窗名称</span><input name="name" value="新建组合弹窗"
                    maxlength="128" required></label>
            <div class="dialog-actions"><button id="popup-name-cancel" type="button">取消</button><button class="primary"
                    type="submit">确定</button></div>
        </form>
    </dialog>

    <dialog id="popup-page-dialog" class="settings-dialog" aria-labelledby="popup-page-title">
        <div class="dialog-heading">
            <div><span>COMBO POPUP</span>
                <h2 id="popup-page-title">分页设置</h2>
            </div><button type="button" class="icon-button" data-dismiss aria-label="关闭">&times;</button>
        </div>
        <form class="settings-form">
            <label><span>页面名称</span><input name="pageName" maxlength="32" required></label>
            <p class="settings-note" data-legacy-layout hidden>旧布局超过单页容量。启用分页后，超出的模块会按原顺序保留在续页中。</p>
            <div data-page-settings>
                <label><span>显示顺序</span><select name="position" aria-label="显示顺序"></select></label>
                <div class="popup-page-commands">
                    <button type="button" data-copy>复制页面</button>
                    <button type="button" data-remove>删除页面</button>
                </div>
            </div>
            <div class="dialog-actions"><button type="button" data-dismiss>取消</button><button type="submit" class="primary">确定</button></div>
        </form>
        <div class="delete-warning" hidden>
            <strong>确认删除「<b></b>」？</strong>
            <p></p>
            <div class="dialog-actions"><button type="button" data-cancel>取消</button><button type="button" class="danger" data-confirm>确认删除</button></div>
        </div>
    </dialog>

    <dialog id="popup-module-dialog" class="settings-dialog popup-module-dialog" aria-labelledby="popup-module-dialog-title">
        <div class="dialog-heading">
            <div><span>POPUP MODULE</span>
                <h2 id="popup-module-dialog-title">添加弹窗模块</h2>
            </div><button id="popup-module-close" class="icon-button" type="button" aria-label="关闭">&times;</button>
        </div>
        <form id="popup-module-form" class="settings-form"> <label><span>模块类型</span><select name="type">
                    <option value="light">灯光</option>
                    <option value="climate">空调 / 浴霸</option>
                    <option value="air-purifier">空气净化器</option>
                    <option value="water-heater">热水器</option>
                    <option value="media-player">媒体</option>
                    <option value="electric-bed">电动床</option>
                    <option value="switch">开关 / 按钮</option>
                    <option value="cover">窗帘</option>
                    <option value="camera">摄像头</option>
                    <option value="line-chart">折线图</option>
                    <option value="generic">通用设备</option>
                </select></label>
            <div id="popup-module-entity-picker" class="inspector-picker popup-module-entity-picker"> <span
                    class="inspector-picker-title">实体</span> <button id="popup-module-entity-button"
                    class="inspector-picker-button" type="button" aria-haspopup="listbox"
                    aria-expanded="false">选择实体</button>
                <div id="popup-module-entity-menu" class="inspector-picker-menu" hidden> <input aria-label="搜索实体名称或 ID"
                        id="popup-module-entity-search" type="search" placeholder="搜索实体名称或 ID" autocomplete="off">
                    <div id="popup-module-entity-options" class="inspector-entity-options" role="listbox"></div>
                </div> <input name="entityId" type="hidden">
            </div>
            <div id="popup-module-climate-device-type" class="popup-module-device-type" hidden> <span>设备类型</span>
                <div class="navigation-segmented-options three-columns" role="group" aria-label="空调或浴霸设备类型"> <button
                        type="button" data-popup-module-device-type="auto">自动识别</button> <button type="button"
                        data-popup-module-device-type="air-conditioner">空调</button> <button type="button"
                        data-popup-module-device-type="bath-heater">浴霸</button> </div> <input name="deviceType"
                    type="hidden" value="auto">
            </div>
            <label><span>所在页面</span><select name="modulePage" aria-label="所在页面"></select></label>
            <label><span>模块标题（可选）</span><input name="title" maxlength="128" placeholder="默认使用实体备注"></label>
            <div class="dialog-actions"><button id="popup-module-cancel" type="button">取消</button><button
                    class="primary" type="submit">确认</button></div>
        </form>
    </dialog>

    <dialog id="component-template-dialog" class="settings-dialog component-template-dialog" aria-labelledby="component-template-title">
        <div class="dialog-heading">
            <div><span>COMPONENT LIBRARY</span>
                <h2 id="component-template-title">控件模板</h2>
            </div><button id="component-template-close" class="icon-button" type="button"
                aria-label="关闭控件模板">&times;</button>
        </div>
        <div class="component-template-body">
            <div class="component-template-bar">
                <p id="component-template-scope" class="component-template-scope">所有控件均可添加到侧边栏或当前主页面。</p>
                <small id="day-night-popup-hint" hidden>固定生效，不随日夜切换（不影响 3D 内部弹窗）</small>
                <div id="day-night-popup-row" hidden>
                    <span id="day-night-popup-label">2D 弹窗风格</span>
                    <div class="day-night-segments" id="day-night-popup" role="group" aria-labelledby="day-night-popup-label">
                        <button type="button" value="auto">跟随 3D / 背景</button>
                        <button type="button" value="default">深蓝静境</button>
                        <button type="button" value="warm-wood">暖阳原木</button>
                        <button type="button" value="natural-wood">自然木语</button>
                    </div>
                </div>
            </div>
            <div id="component-template-filter" class="component-template-filter" role="tablist" aria-label="控件分类">
                <button type="button" data-template-filter="all" aria-pressed="true">全部</button>
                <button type="button" data-template-filter="space">户型与画面</button>
                <button type="button" data-template-filter="device">设备与传感</button>
                <button type="button" data-template-filter="info">导航与信息</button>
                <button type="button" data-template-filter="decor">图表与装饰</button>
            </div>
            <div id="component-template-list" class="component-template-list"></div>
        </div>
    </dialog>

    <dialog id="screensaver-dialog" class="settings-dialog" aria-labelledby="screensaver-title">
        <form id="screensaver-form">
            <div class="dialog-heading">
                <h2 id="screensaver-title">屏保设置</h2>
                <button type="button" data-cancel aria-label="关闭">×</button>
            </div>
            <div class="screensaver-body">
                <button type="button" class="day-night-toggle" id="screensaver-enabled" role="switch" aria-checked="false">
                    <strong>闲置后自动进入屏保</strong><span aria-hidden="true"></span>
                </button>
                <p>应用到当前仪表盘的所有页面。轻点屏幕、移动鼠标或按键即可唤醒。</p>
                <section>
                    <h3>等待时间</h3>
                    <div class="day-night-segments" role="group" aria-label="等待时间" data-choices="idleMinutes"></div>
                </section>
                <section>
                    <h3>屏保样式</h3>
                    <div id="screensaver-styles" role="group" aria-label="屏保样式" data-choices="style"></div>
                </section>
                <section id="screensaver-arrival" hidden>
                    <div class="day-night-setting"><span>归家场景</span>
                        <div class="day-night-segments" role="group" aria-label="归家场景" data-choices="scene"></div>
                    </div>
                    <p>跟随仪表盘日夜切换。未开启日夜切换时，按本机时间早 7 点和晚 7 点切换。</p>
                </section>
                <section id="screensaver-silk" hidden>
                    <div class="day-night-setting"><span>流光配色</span>
                        <div class="day-night-segments" role="group" aria-label="流光配色" data-choices="palette"></div>
                    </div>
                    <div class="day-night-setting"><span>流光效果</span>
                        <div class="day-night-segments" role="group" aria-label="流光效果" data-choices="motion"></div>
                    </div>
                </section>
                <p id="screensaver-error" role="alert" hidden></p>
            </div>
            <div class="dialog-actions"><button type="button" data-cancel>取消</button><button type="submit" class="primary">应用</button></div>
        </form>
    </dialog>

    <dialog id="day-night-dialog" class="settings-dialog" aria-labelledby="day-night-title">
        <form id="day-night-form">
            <div class="dialog-heading">
                <h2 id="day-night-title">日夜自动切换</h2>
                <button type="button" data-dismiss aria-label="关闭">×</button>
            </div>
            <div class="day-night-body">
                <button id="day-night-enabled" type="button" class="day-night-toggle" role="switch" aria-checked="false"
                    aria-controls="day-night-options">
                    <strong>自动切换仪表盘外观</strong><span aria-hidden="true"></span>
                </button>
                <p id="day-night-intro">按日出日落或指定时间，切换 3D 风格、页面背景和控件颜色。</p>
                <div id="day-night-options" hidden>
                    <section aria-labelledby="day-night-when">
                        <h3 id="day-night-when">① 什么时候切换</h3>
                        <div class="day-night-setting">
                            <span id="day-night-mode-label">切换方式</span>
                            <div class="day-night-segments" id="day-night-mode" role="group" aria-labelledby="day-night-mode-label">
                                <button type="button" value="sun">跟随 HA 日出日落</button>
                                <button type="button" value="schedule">自定义时间</button>
                            </div>
                        </div>
                        <div id="day-night-times" hidden>
                            <label>白天开始<input type="time" id="day-night-day" required></label>
                            <label>晚上开始<input type="time" id="day-night-night" required></label>
                        </div>
                        <p id="day-night-fallback"></p>
                    </section>
                    <section aria-labelledby="day-night-looks">
                        <h3 id="day-night-looks">② 白天和晚上分别长什么样</h3>
                        <div class="day-night-setting">
                            <span id="day-night-base-label">当前画布用作</span>
                            <div class="day-night-segments" id="day-night-base" role="group" aria-labelledby="day-night-base-label">
                                <button type="button" value="day">☀ 白天</button>
                                <button type="button" value="night">🌙 晚上</button>
                            </div>
                        </div>
                        <p id="day-night-alternate"></p>
                        <div id="day-night-items">
                            <div id="day-night-groups"></div>
                            <details id="day-night-details" hidden>
                                <summary></summary>
                                <div id="day-night-pages"></div>
                            </details>
                        </div>
                    </section>
                </div>
            </div>
            <p role="alert" id="day-night-error"></p>
            <div class="dialog-actions">
                <button type="button" data-dismiss>取消</button>
                <button type="submit" class="primary">应用</button>
            </div>
        </form>
    </dialog>

    <dialog id="floorplan-auto-diagram-dialog" class="settings-dialog floorplan-auto-diagram-dialog" aria-labelledby="floorplan-auto-diagram-title">
        <div class="dialog-heading">
            <div><span>AUTO FLOOR PLAN</span>
                <h2 id="floorplan-auto-diagram-title">户型图自动导图</h2>
            </div><button id="floorplan-auto-diagram-close" class="icon-button" type="button"
                aria-label="关闭户型图自动导图">&times;</button>
        </div>
        <div id="floorplan-auto-diagram-guide" class="floorplan-auto-diagram-guide"> <strong>开始前请确认</strong>
            <p>户型图、家具、灯光和灯组是否已经绘制完成？完成后将按当前仪表盘的分辨率和比例进入视角调整。</p>
            <div class="dialog-actions"><button id="floorplan-auto-diagram-later" type="button">取消添加</button><button
                    id="floorplan-auto-diagram-continue" class="primary" type="button">已完成，开始设置</button></div>
        </div>
    </dialog>

    <dialog id="navigation-style-apply-dialog" class="settings-dialog navigation-style-apply-dialog" aria-labelledby="navigation-style-apply-title">
        <div class="dialog-heading">
            <div><span>BATCH APPLY</span>
                <h2 id="navigation-style-apply-title">应用导航按钮设置</h2>
            </div> <button id="navigation-style-apply-close" class="icon-button" type="button"
                aria-label="关闭应用设置窗口">&times;</button>
        </div>
        <div class="navigation-style-apply-body">
            <p id="navigation-style-apply-summary" class="navigation-style-apply-summary"></p>
            <div class="navigation-style-apply-columns">
                <section>
                    <div class="navigation-style-apply-heading"><strong>要应用的修改</strong><span>可单独取消</span></div>
                    <div id="navigation-style-apply-properties" class="navigation-style-apply-options"></div>
                </section>
                <section>
                    <div class="navigation-style-apply-heading"><strong
                            id="navigation-style-apply-target-heading">应用到导航按钮</strong><span
                            id="navigation-style-apply-target-scope">按区域与页面区分</span></div>
                    <div id="navigation-style-apply-targets" class="navigation-style-apply-options"></div>
                </section>
            </div>
            <p id="navigation-style-apply-message" class="navigation-style-apply-message" hidden></p>
            <div class="dialog-actions"> <button id="navigation-style-apply-cancel" type="button">取消</button> <button
                    id="navigation-style-apply-confirm" class="primary" type="button">应用所选</button> </div>
        </div>
    </dialog>

    <dialog id="effect-image-align-dialog" class="settings-dialog effect-image-align-dialog" aria-labelledby="effect-image-align-title">
        <div class="dialog-heading">
            <div><span>ALIGN EFFECT IMAGE</span>
                <h2 id="effect-image-align-title">选择本页对齐图片</h2>
            </div><button id="effect-image-align-close" class="icon-button" type="button"
                aria-label="关闭对齐图片窗口">&times;</button>
        </div>
        <div class="effect-image-align-body">
            <p>选择一张本页面的普通图片。确认后将同步图片布局、左右位置、上下位置、缩放和旋转。</p>
            <div id="effect-image-align-options" class="effect-image-align-options" role="radiogroup"
                aria-label="选择本页对齐图片"></div>
            <p id="effect-image-align-message" class="navigation-style-apply-message" hidden></p>
            <div class="dialog-actions"><button id="effect-image-align-cancel" type="button">取消</button><button
                    id="effect-image-align-confirm" class="primary" type="button">确认对齐</button></div>
        </div>
    </dialog>

    <dialog id="project-dialog" class="settings-dialog project-dialog" aria-labelledby="project-dialog-title">
        <div class="dialog-heading">
            <div><span id="project-dialog-kicker">NEW PROJECT</span>
                <h2 id="project-dialog-title">创建仪表盘项目</h2>
            </div><button id="project-close" class="icon-button" type="button" aria-label="关闭仪表盘窗口">×</button>
        </div>
        <form id="project-form" class="settings-form">
            <div id="project-template-fields" class="project-template-fields"> <span>创建方式</span>
                <div id="project-template-options" class="project-template-options" role="radiogroup"
                    aria-label="选择仪表盘模板"></div>
            </div>
            <div id="project-canvas-fields" class="project-canvas-fields">
                <div class="project-details-grid"> <label class="project-name-field"><span>仪表盘名称</span><input
                            name="name" value="我的仪表盘" maxlength="128" required></label> <label
                        class="project-canvas-control"><span>宽度（px）</span><input id="project-canvas-width"
                            name="canvasWidth" type="number" value="2778" min="320" max="7680" step="1"
                            inputmode="numeric" required></label> <label
                        class="project-canvas-control"><span>高度（px）</span><input id="project-canvas-height"
                            name="canvasHeight" type="number" value="1940" min="240" max="4320" step="1"
                            inputmode="numeric" required></label>
                    <div class="project-aspect-field project-canvas-control"><span>画布比例</span><button
                            id="project-aspect-lock" class="project-aspect-lock" type="button" aria-pressed="false"
                            title="锁定当前画布比例"><svg viewBox="0 0 20 20" aria-hidden="true">
                                <path d="M6.5 8V6.3a3.5 3.5 0 0 1 7 0V8" />
                                <rect x="4.5" y="8" width="11" height="8.5" rx="2" />
                            </svg><span id="project-aspect-lock-label">锁定</span><output id="project-aspect-ratio"
                                for="project-canvas-width project-canvas-height">1389 : 970</output></button></div>
                </div> <small id="project-canvas-hint"
                    class="project-canvas-control">编辑器和仪表盘将共用该分辨率与比例，显示时只做等比缩放。</small>
                <div id="project-content-lock-fields" class="project-content-lock-fields" hidden> <label
                        class="check-row"><input id="project-content-lock" name="lockContent"
                            type="checkbox"><span>锁定控件大小及位置</span></label> <small>锁定后普通控件保持原尺寸和位置，3D
                        交互外框仍按画布宽高适配。</small> </div>
            </div>
            <div id="project-message" class="settings-message" hidden></div>
            <div class="dialog-actions"><button id="project-cancel" type="button">取消</button><button id="project-submit"
                    class="primary" type="submit">创建项目</button></div>
        </form>
    </dialog>

    <dialog id="project-preview-dialog" class="settings-dialog project-preview-dialog" aria-labelledby="project-preview-title">
        <div class="project-preview-heading">
            <div><span>QI GUANG PREVIEW</span>
                <h2 id="project-preview-title">HomeOS预览</h2>
            </div>
            <div class="project-preview-heading-actions"><span id="project-preview-count">1 / 9</span><button
                    id="project-preview-close" class="icon-button" type="button" aria-label="关闭HomeOS预览">×</button></div>
        </div>
        <div class="project-preview-stage"><button id="project-preview-previous" class="project-preview-arrow previous"
                type="button" aria-label="上一张">‹</button><img id="project-preview-image" alt=""><button
                id="project-preview-next" class="project-preview-arrow next" type="button" aria-label="下一张">›</button>
        </div>
    </dialog>

    <dialog id="page-dialog" class="settings-dialog page-dialog" aria-labelledby="page-dialog-title">
        <div class="dialog-heading">
            <div><span id="page-dialog-kicker">NEW PAGE</span>
                <h2 id="page-dialog-title">新建页面</h2>
            </div><button id="page-close" class="icon-button" type="button" aria-label="关闭页面窗口">×</button>
        </div>
        <form id="page-form" class="settings-form"> <label><span>页面名称</span><input name="name" maxlength="128"
                    required></label>
            <div id="page-message" class="settings-message" hidden></div>
            <div class="dialog-actions"><button id="page-cancel" type="button">取消</button><button id="page-submit"
                    class="primary" type="submit">创建页面</button></div>
        </form>
    </dialog>

    <dialog id="component-group-rename-dialog" class="settings-dialog page-dialog" aria-labelledby="component-group-rename-title">
        <div class="dialog-heading">
            <div><span>EDIT GROUP</span>
                <h2 id="component-group-rename-title">重命名组合</h2>
            </div><button id="component-group-rename-close" class="icon-button" type="button"
                aria-label="关闭组合重命名窗口">×</button>
        </div>
        <form id="component-group-rename-form" class="settings-form"> <label><span>组合名称</span><input
                    id="component-group-rename-input" name="name" maxlength="128" autocomplete="off" required></label>
            <div id="component-group-rename-message" class="settings-message" hidden></div>
            <div class="dialog-actions"><button id="component-group-rename-cancel" type="button">取消</button><button
                    class="primary" type="submit">保存修改</button></div>
        </form>
    </dialog>

    <dialog id="delete-project-dialog" class="settings-dialog delete-dialog" aria-labelledby="delete-project-title">
        <div class="native-confirm-main">
            <div class="native-confirm-icon is-danger" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
                    <path d="M12 8v4" /><path d="M12 16h.01" />
                </svg>
            </div>
            <div class="native-confirm-copy">
                <h2 id="delete-project-title" class="hos-modal-title">删除仪表盘项目</h2>
                <p>该操作会删除项目及当前草稿。Home Assistant 连接、实体目录、账号和其他项目不会受影响。当前阶段删除后无法在系统内恢复。</p>
            </div>
            <button id="delete-project-close" class="native-confirm-close" type="button" aria-label="关闭删除项目">×</button>
        </div>
        <form id="delete-project-form" class="settings-form">
            <label><span>请输入完整项目名称 <b id="delete-project-name"></b></span><input name="confirmation"
                    maxlength="128" autocomplete="off" required></label>
            <div id="delete-project-message" class="settings-message" hidden></div>
            <div class="dialog-actions"><button id="delete-project-cancel" type="button">取消</button><button
                    class="danger" type="submit">确认删除</button></div>
        </form>
    </dialog>

    <dialog id="copy-component-page-dialog" class="settings-dialog copy-component-page-dialog" aria-labelledby="copy-component-page-title">
        <div class="dialog-heading">
            <div><span>COPY COMPONENT</span>
                <h2 id="copy-component-page-title">复制控件到其他区域</h2>
            </div><button id="copy-component-page-close" class="icon-button" type="button"
                aria-label="关闭复制控件窗口">×</button>
        </div>
        <form id="copy-component-page-form" class="settings-form"> <small><b id="copy-component-page-name"></b> <span
                    data-copy-component-description>将当前控件完整复制到目标区域。</span></small> <label><span>复制范围</span><select
                    id="copy-component-page-scope" name="targetScope" required>
                    <option value="current">本仪表盘</option>
                    <option value="other">其他仪表盘</option>
                </select></label> <label id="copy-component-page-project-field" hidden><span>目标仪表盘</span><select
                    id="copy-component-page-project" name="targetProject"></select></label> <label
                id="copy-component-page-target-field"><span id="copy-component-page-target-label">本仪表盘目标页面</span><select
                    id="copy-component-page-target" name="targetPage" required></select></label>
            <section id="copy-component-scale-options" class="copy-component-scale-options" hidden>
                <div><strong>目标仪表盘分辨率不同</strong><span id="copy-component-resolution-summary"></span></div> <label><input
                        type="radio" name="copyScaleMode" value="proportional"
                        checked><span><strong>等比缩放（推荐）</strong><small>按目标画布调整位置和尺寸，不拉伸控件。</small></span></label>
                <label><input type="radio" name="copyScaleMode"
                        value="none"><span><strong>不缩放</strong><small>保留原位置和尺寸，控件可能超出目标画布。</small></span></label>
                <small>3D 交互外框始终按目标画布宽高适配，内部户型保持自身比例。</small>
            </section>
            <div id="copy-component-page-message" class="settings-message" hidden></div>
            <div class="dialog-actions"><button id="copy-component-page-cancel" type="button">取消</button><button
                    id="copy-component-page-submit" class="primary" type="submit">复制并前往</button></div>
        </form>
    </dialog>

    <dialog id="copy-component-success-dialog" class="settings-dialog copy-component-success-dialog" aria-labelledby="copy-component-success-title">
        <div class="dialog-heading">
            <div><span>COPY COMPLETE</span>
                <h2 id="copy-component-success-title">复制成功</h2>
            </div>
        </div>
        <div class="settings-form">
            <div id="copy-component-success-message" class="settings-message success"></div>
            <p class="settings-help">复制结果已经保存。是否现在前往目标位置查看？</p>
            <div class="dialog-actions"><button id="copy-component-success-stay" type="button">留在当前页面</button><button
                    id="copy-component-success-go" class="primary" type="button">前往查看</button></div>
        </div>
    </dialog>

    <dialog id="error-dialog" class="settings-dialog error-dialog" aria-labelledby="error-dialog-title">
        <div class="dialog-heading">
            <div><span>OPERATION FAILED</span>
                <h2 id="error-dialog-title">操作没有完成</h2>
            </div><button id="error-dialog-close" class="icon-button" type="button" aria-label="关闭错误提示">×</button>
        </div>
        <div class="settings-form">
            <div id="error-dialog-message" class="settings-message error"></div>
            <div class="dialog-actions"><button id="error-dialog-confirm" class="primary" type="button">知道了</button>
            </div>
        </div>
    </dialog>

    <dialog id="recovery-dialog" class="settings-dialog recovery-dialog" aria-labelledby="recovery-dialog-title">
        <div class="native-confirm-main">
            <div class="native-confirm-icon is-warning" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
                    <path d="M12 9v4M12 17h.01" />
                </svg>
            </div>
            <div class="native-confirm-copy">
                <h2 id="recovery-dialog-title" class="hos-modal-title">恢复未保存修改</h2>
                <div class="recovery-message"><strong id="recovery-message-title">检测到刷新前的编辑内容</strong>
                    <p id="recovery-message-detail">这些修改尚未保存到仪表盘。可以继续编辑，或丢弃并使用上次已保存的内容。</p>
                </div>
            </div>
        </div>
        <div class="settings-form">
            <div class="dialog-actions">
                <button id="recovery-download" type="button" hidden>下载未保存副本</button>
                <button id="recovery-discard" type="button">丢弃修改</button>
                <button id="recovery-restore" class="primary" type="button">恢复修改</button>
            </div>
        </div>
    </dialog>

    <dialog id="dashboard-font-dialog" class="settings-dialog dashboard-font-dialog"
        aria-labelledby="dashboard-font-title">
        <div class="dialog-heading">
            <div><span>FONT LIBRARY</span>
                <h2 id="dashboard-font-title">管理字体</h2>
            </div><button class="icon-button" type="button" data-close aria-label="关闭字体管理">&times;</button>
        </div>
        <div class="dashboard-font-body">
            <div class="dashboard-font-upload">
                <div><strong>上传本地字体</strong>
                    <p>TTF、OTF、WOFF、WOFF2 · 单个文件最大 32 MB</p>
                </div><button class="primary" type="button" data-font-upload>上传字体</button><input type="file"
                    accept=".ttf,.otf,.woff,.woff2" aria-label="选择字体文件" hidden>
            </div>
            <p class="dashboard-font-note">请确认你有权将此字体用于 HomeOS 页面展示。字体选择随当前仪表盘保存。</p>
            <div class="settings-message dashboard-font-message" role="status" aria-live="polite" hidden></div>
            <section class="dashboard-font-preview" aria-label="字体预览">
                <div class="dashboard-font-section-heading"><strong>字体预览</strong><span data-preview-name>跟随设备</span>
                </div>
                <div class="dashboard-font-sample">客厅 · 回家模式<br>Living Room　08:36　23.5°C</div>
            </section>
            <section>
                <div class="dashboard-font-section-heading"><strong>内置字体</strong><span>8 款 · SIL OFL 1.1</span></div>
                <div class="dashboard-font-builtin-headings"><span>中文字体</span><span>英文与数字</span></div>
                <div class="dashboard-font-list" data-font-source="builtin"></div>
            </section>
            <section>
                <div class="dashboard-font-section-heading"><strong>已上传字体</strong><span data-upload-count>0 款</span>
                </div>
                <div class="dashboard-font-list" data-font-source="user"></div>
            </section>
        </div>
    </dialog>

    <dialog id="global-log-dialog" class="settings-dialog global-log-dialog" aria-labelledby="global-log-title">
        <div class="dialog-heading">
            <div><span>GLOBAL LOG</span>
                <h2 id="global-log-title">全局日志</h2>
            </div>
            <button id="global-log-close" class="icon-button" type="button" aria-label="关闭全局日志">×</button>
        </div>
        <div class="global-log-body">
            <div class="global-log-toolbar">
                <label class="global-log-query">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="10.5" cy="10.5" r="7.5" />
                        <path d="m16 16 5 5" />
                    </svg>
                    <input id="global-log-search" type="search" aria-label="搜索日志" maxlength="128"
                        placeholder="搜索内容、事件 ID 或请求 ID" autocomplete="off">
                </label>
                <div class="global-log-switch" role="group" aria-label="异常筛选">
                    <button id="global-log-all" type="button" aria-pressed="true">全部</button>
                    <button id="global-log-faults" type="button" aria-pressed="false">只看异常</button>
                </div>
                <button id="global-log-refresh" type="button">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M20 11a8 8 0 1 0-2 6M20 4v7h-7" />
                    </svg>
                    刷新
                </button>
                <button id="global-log-toggle" type="button" aria-expanded="false" aria-controls="global-log-filters">更多筛选</button>
            </div>
            <div class="global-log-filters" id="global-log-filters" hidden>
                <select id="global-log-type" aria-label="事件类型">
                    <option value="">全部事件类型</option>
                </select>
                <select id="global-log-source" aria-label="日志来源">
                    <option value="">全部来源</option>
                </select>
                <select id="global-log-time" aria-label="时间范围">
                    <option value="">全部时间</option>
                    <option value="1">最近一小时</option>
                    <option value="24">最近一天</option>
                    <option value="168">最近七天</option>
                </select>
                <select id="global-log-level" aria-label="日志级别">
                    <option value="">全部级别</option>
                    <option value="error">错误</option>
                    <option value="warning">警告</option>
                    <option value="success">成功</option>
                    <option value="info">信息</option>
                </select>
                <select id="global-log-category" aria-label="日志分类">
                    <option value="">全部分类</option>
                </select>
            </div>
            <div id="global-log-banner" class="global-log-banner" tabindex="-1" hidden>
                <strong id="global-log-scope" aria-live="polite"></strong>
                <button id="global-log-return" type="button">返回全部日志</button>
            </div>
            <div class="global-log-meta">
                <span id="global-log-status" role="status">正在读取全局日志…</span>
                <span id="global-log-auto"></span>
            </div>
            <div class="global-log-scroll" id="global-log-scroll" tabindex="0" role="region" aria-label="日志记录">
                <div id="global-log-list" class="global-log-list"></div>
                <button id="global-log-more" type="button" hidden>加载更多</button>
            </div>
            <div class="global-log-manual" id="global-log-manual" hidden>
                <label for="global-log-text">浏览器未允许自动复制，请手动复制选中的内容</label>
                <button id="global-log-dismiss" type="button">收起</button>
                <textarea id="global-log-text" readonly rows="4"></textarea>
            </div>
            <div class="global-log-actions">
                <div class="global-log-export">
                    <select id="global-log-format" aria-label="导出格式">
                        <option value="txt">文本 TXT</option>
                        <option value="jsonl">结构化 JSONL</option>
                    </select>
                    <button id="global-log-export" type="button">导出日志</button>
                    <button id="global-log-copy" type="button">复制筛选结果</button>
                </div>
                <button id="global-log-clear" class="danger-quiet" type="button">清空日志</button>
            </div>
        </div>
    </dialog>
</template>
