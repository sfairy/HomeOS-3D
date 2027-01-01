<script setup lang="ts">
/** creator 对话框壳（缩放 / 灯组 / 楼层 / 导出预设 / 材质 / 导出流程 / 退出与保存冲突）。改动约束：元素 id 属于对外契约，重命名/删除必须同步 `@/studio/dashboard-editor/**` 里的取值方。 */
</script>

<template>
    <dialog id="scale-dialog" class="scale-dialog" aria-labelledby="scale-dialog-title">
        <form id="scale-form" method="dialog"> <button id="scale-close" class="dialog-close" type="button"
                aria-label="关闭">×</button> <span class="dialog-index">02 · SCALE REFERENCE</span>
            <h2 id="scale-dialog-title">这条参考线实际有多长？</h2>
            <p>请填写图纸上这段距离的真实尺寸。之后墙长、窗宽和家具大小都会按这个比例计算。</p>
            <div class="measurement-preview"><span id="reference-pixels">0 px</span><i>→</i><label><input
                        id="reference-meters" type="number" min="0.1" max="100" step="0.01" value="3"> 米</label></div>
            <div class="dialog-actions"><button id="scale-cancel" type="button">重新画线</button><button
                    class="primary-action" type="submit">确认比例</button></div>
        </form>
    </dialog>

    <!-- 设置灯组所属区域：区域来自 HA，只能从已有区域中选择。 -->
    <dialog id="light-group-area-dialog" class="scale-dialog light-group-rename-dialog" aria-labelledby="light-group-area-title">
        <form id="light-group-area-form" method="dialog"> <button id="light-group-area-close" class="dialog-close"
                type="button" aria-label="关闭">×</button> <span class="dialog-index">LIGHT GROUP AREA</span>
            <h2 id="light-group-area-title">设置区域</h2>
            <p>为“<strong id="light-group-area-name"></strong>”选择所属区域，选择“未分类”可移出区域。</p> <label
                class="light-group-rename-field">所属区域<select id="light-group-area-select"></select></label>
            <div class="dialog-actions"><button id="light-group-area-cancel" type="button">取消</button><button
                    class="primary-action" type="submit">确认</button></div>
        </form>
    </dialog>

    <dialog id="light-group-rename-dialog" class="scale-dialog light-group-rename-dialog" aria-labelledby="light-group-rename-title">
        <form id="light-group-rename-form" method="dialog"> <button id="light-group-rename-close" class="dialog-close"
                type="button" aria-label="关闭">×</button> <span class="dialog-index">LIGHT GROUP</span>
            <h2 id="light-group-rename-title">重命名灯组</h2>
            <p>输入新的灯组名称，组内灯具不会发生变化。</p> <label class="light-group-rename-field">灯组名称<input id="light-group-rename-input"
                    maxlength="24" autocomplete="off" required></label>
            <div class="dialog-actions"><button id="light-group-rename-cancel" type="button">取消</button><button
                    class="primary-action" type="submit">确认</button></div>
        </form>
    </dialog>

    <dialog id="floor-rename-dialog" class="scale-dialog light-group-rename-dialog" aria-labelledby="floor-rename-title">
        <form id="floor-rename-form" method="dialog"> <button id="floor-rename-close" class="dialog-close" type="button"
                aria-label="关闭">×</button> <span class="dialog-index">FLOOR</span>
            <h2 id="floor-rename-title">重命名楼层</h2>
            <p>名称会用于楼层列表、视角和多层导出。</p> <label class="light-group-rename-field">楼层名称<input id="floor-rename-input"
                    maxlength="24" autocomplete="off" required></label>
            <div class="dialog-actions"><button id="floor-rename-cancel" type="button">取消</button><button
                    class="primary-action" type="submit">确认</button></div>
        </form>
    </dialog>

    <!-- 删除楼层确认：删除不可撤销，必须先让用户看到楼层名再确认。 -->
    <dialog id="floor-delete-dialog" class="scale-dialog floor-delete-dialog" aria-labelledby="floor-delete-title">
        <form id="floor-delete-form" method="dialog">
            <div class="native-confirm-main">
                <div class="native-confirm-icon is-danger" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
                        <path d="M12 8v4" /><path d="M12 16h.01" />
                    </svg>
                </div>
                <div class="native-confirm-copy">
                    <h2 id="floor-delete-title" class="hos-modal-title">删除这个楼层？</h2>
                    <p>确定删除“<strong id="floor-delete-name"></strong>”吗？这一层的绘图数据不会保留，此操作无法撤销。</p>
                </div>
                <button id="floor-delete-close" class="native-confirm-close" type="button" aria-label="关闭删除楼层提示">×</button>
            </div>
            <div class="dialog-actions"><button id="floor-delete-cancel" type="button">取消</button><button
                    id="floor-delete-confirm" class="floor-delete-confirm" type="submit">删除楼层</button></div>
        </form>
    </dialog>

    <!-- 删除导出存档确认：只删保存的视角与设置，不动楼层与户型。 -->
    <dialog id="export-preset-delete-dialog" class="scale-dialog floor-delete-dialog" aria-labelledby="export-preset-delete-title">
        <form id="export-preset-delete-form" method="dialog">
            <div class="native-confirm-main">
                <div class="native-confirm-icon is-danger" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
                        <path d="M12 8v4" /><path d="M12 16h.01" />
                    </svg>
                </div>
                <div class="native-confirm-copy">
                    <h2 id="export-preset-delete-title" class="hos-modal-title">删除这个导出存档？</h2>
                    <p>确定删除“<strong id="export-preset-delete-name"></strong>”吗？只会删除保存的导出视角和设置，不会删除楼层或户型。</p>
                </div>
                <button id="export-preset-delete-close" class="native-confirm-close" type="button" aria-label="关闭删除存档提示">×</button>
            </div>
            <div class="dialog-actions"><button id="export-preset-delete-cancel" type="button">取消</button><button
                    id="export-preset-delete-confirm" class="floor-delete-confirm" type="submit">删除存档</button></div>
        </form>
    </dialog>

    <!-- 灯光性能提示：同时开启较多灯时提醒一次，避免用户以为是卡顿。 -->
    <dialog id="drawing-light-notice-dialog" class="scale-dialog export-notice-dialog"
        aria-labelledby="drawing-light-notice-title">
        <form method="dialog">
            <div class="native-confirm-main">
                <div class="native-confirm-icon is-warning" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
                        <path d="M12 9v4M12 17h.01" />
                    </svg>
                </div>
                <div class="native-confirm-copy">
                    <h2 id="drawing-light-notice-title" class="hos-modal-title">灯光开启较多</h2>
                    <p>同时开启较多灯光可能导致卡顿，建议配置完成后关闭，需要时再开启。</p>
                    <div class="export-notice-summary"><span>当前已开启</span><strong id="drawing-light-notice-count"></strong>
                    </div>
                </div>
                <button class="native-confirm-close" type="submit" aria-label="关闭灯光性能提示">×</button>
            </div>
            <div class="dialog-actions"><button class="primary-action" type="submit" data-initial-focus>知道了</button></div>
        </form>
    </dialog>

    <!-- 自定义 · 上传说明：额度行由 `decoration-library.ts` 按服务端上限填。 -->
    <dialog id="decoration-upload-dialog" class="scale-dialog decoration-upload-dialog"
        aria-labelledby="decoration-upload-title">
        <form method="dialog">
            <button class="dialog-close" type="submit" aria-label="关闭上传说明">×</button>
            <h2 id="decoration-upload-title">上传说明</h2>
            <p>请上传静态 GLB 2.0 模型。贴图须内嵌为 PNG 或 JPEG。</p>
            <p id="decoration-limits" class="decoration-limits" hidden></p>
            <div class="dialog-actions"><button class="primary-action" type="submit" data-initial-focus>知道了</button></div>
        </form>
    </dialog>

    <dialog id="export-preset-rename-dialog" class="scale-dialog light-group-rename-dialog" aria-labelledby="export-preset-rename-title">
        <form id="export-preset-rename-form" method="dialog"> <button id="export-preset-rename-close"
                class="dialog-close" type="button" aria-label="关闭">×</button> <span class="dialog-index">EXPORT
                PRESET</span>
            <h2 id="export-preset-rename-title">重命名导出存档</h2>
            <p>可以按楼层命名，例如“一层视角”或“二层顶视”。</p> <label class="light-group-rename-field">存档名称<input
                    id="export-preset-rename-input" maxlength="24" autocomplete="off" required></label>
            <div class="dialog-actions"><button id="export-preset-rename-cancel" type="button">取消</button><button
                    class="primary-action" type="submit">确认</button></div>
        </form>
    </dialog>

    <dialog id="studio-exit-dialog" class="scale-dialog export-notice-dialog studio-exit-dialog"
        aria-labelledby="studio-exit-title">
        <form method="dialog">
            <div class="native-confirm-main">
                <div class="native-confirm-icon is-danger" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
                        <path d="M12 8v4" /><path d="M12 16h.01" />
                    </svg>
                </div>
                <div class="native-confirm-copy">
                    <h2 id="studio-exit-title" class="hos-modal-title">退出户型绘制？</h2>
                    <p id="studio-exit-message" role="status"></p>
                </div>
                <button id="studio-exit-close" class="native-confirm-close" type="button" aria-label="继续编辑">×</button>
            </div>
            <div class="dialog-actions">
                <button id="studio-exit-discard" class="native-confirm-danger" type="button">不保存并退出</button>
                <button id="studio-exit-continue" type="button" data-initial-focus>继续编辑</button>
                <button id="studio-exit-save" class="primary-action" type="button">保存并退出</button>
            </div>
        </form>
    </dialog>

    <dialog id="save-conflict-dialog" class="scale-dialog export-notice-dialog save-conflict-dialog" aria-labelledby="save-conflict-title">
        <form method="dialog">
            <div class="native-confirm-main">
                <div class="native-confirm-icon is-warning" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
                        <path d="M12 9v4M12 17h.01" />
                    </svg>
                </div>
                <div class="native-confirm-copy">
                    <h2 id="save-conflict-title" class="hos-modal-title">其他页面已经修改了户型</h2>
                    <p>为避免覆盖另一处修改，自动保存已暂停。请选择加载服务器版本，或明确使用当前页面覆盖。</p>
                    <div class="export-notice-summary"><span>当前页面内容</span><strong>仍保留，尚未丢失</strong></div>
                </div>
            </div>
            <div class="dialog-actions">
                <button id="save-conflict-load" type="button">加载服务器版本</button>
                <button id="save-conflict-overwrite" class="native-confirm-warning" type="button">使用当前页面覆盖</button>
            </div>
        </form>
    </dialog>

    <dialog id="light-property-apply-dialog" class="scale-dialog light-group-rename-dialog light-property-apply-dialog"
        aria-labelledby="light-property-apply-title">
        <form id="light-property-apply-form" method="dialog"> <button id="light-property-apply-close"
                class="dialog-close" type="button" aria-label="关闭">×</button> <span class="dialog-index">APPLY TO
                LIGHTS</span>
            <h2 id="light-property-apply-title">应用灯光属性</h2>
            <p><strong id="light-property-apply-value"></strong> 将应用到下方选中的灯具，其他属性不会改变。</p>
            <section class="light-property-targets">
                <div class="light-property-targets-heading"><strong>应用到灯具</strong><span
                        id="light-property-selection-count"></span><button id="light-property-toggle-all"
                        type="button">取消全选</button></div>
                <div id="light-property-target-list" class="light-property-target-list"></div>
            </section>
            <div class="dialog-actions"><button id="light-property-apply-cancel" type="button">取消</button><button
                    class="primary-action" type="submit">应用所选</button></div>
        </form>
    </dialog>

    <dialog id="material-preset-dialog" class="scale-dialog light-group-rename-dialog" aria-labelledby="material-preset-title">
        <form id="material-preset-form" method="dialog"> <button id="material-preset-close" class="dialog-close"
                type="button" aria-label="关闭">×</button> <span class="dialog-index">CUSTOM STYLE</span>
            <h2 id="material-preset-title">存为我的预设</h2>
            <p>把当前物件的整套配色与表面参数存成一个个人预设。之后在同类物件的「材质风格」里就能直接选用，换项目也还在。</p>
            <label class="light-group-rename-field">预设名称<input id="material-preset-name" maxlength="16"
                    autocomplete="off" required></label>
            <div class="dialog-actions"><button id="material-preset-cancel" type="button">取消</button><button
                    class="primary-action" type="submit">保存预设</button></div>
        </form>
    </dialog>

    <dialog id="material-apply-dialog" class="scale-dialog light-group-rename-dialog" aria-labelledby="material-apply-title">
        <form id="material-apply-form" method="dialog"> <button id="material-apply-close" class="dialog-close"
                type="button" aria-label="关闭">×</button> <span class="dialog-index">APPLY TO SAME MODEL</span>
            <h2 id="material-apply-title">应用到同类物件</h2>
            <p>会把当前物件的材质风格、逐槽颜色与表面参数复制给 <strong id="material-apply-count"></strong>，覆盖它们原有的材质改动。此操作可以用撤销回退。</p>
            <label class="material-apply-option"><input id="material-apply-include-hidden" type="checkbox"
                    checked><span>同时应用到其它楼层被隐藏的物件</span></label>
            <div class="dialog-actions"><button id="material-apply-cancel" type="button">取消</button><button
                    class="primary-action" type="submit">应用</button></div>
        </form>
    </dialog>

    <dialog id="export-overwrite-dialog" class="scale-dialog export-notice-dialog export-overwrite-dialog" aria-labelledby="export-overwrite-title">
        <form method="dialog">
            <div class="native-confirm-main">
                <div class="native-confirm-icon is-danger" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
                        <path d="M12 8v4" /><path d="M12 16h.01" />
                    </svg>
                </div>
                <div class="native-confirm-copy">
                    <h2 id="export-overwrite-title" class="hos-modal-title">同名导图已经存在</h2>
                    <p>导图“<strong id="export-overwrite-name"></strong>”已经保存在 NAS 中。覆盖会整体替换原文件夹，原来存在但本次未勾选的文件也会删除。</p>
                    <div class="export-notice-summary"><span>已有仪表盘引用</span><strong>同名图片将自动更新</strong></div>
                </div>
                <button id="export-overwrite-close" class="native-confirm-close" type="button" aria-label="关闭同名导图提示">×</button>
            </div>
            <div class="dialog-actions">
                <button id="export-overwrite-cancel" type="button">取消</button>
                <button id="export-overwrite-rename" type="button">修改名称</button>
                <button id="export-overwrite-confirm" class="native-confirm-danger" type="button">覆盖更新</button>
            </div>
        </form>
    </dialog>

    <dialog id="export-complete-dialog" class="scale-dialog export-notice-dialog export-complete-dialog"
        aria-labelledby="export-complete-title">
        <form method="dialog">
            <button id="export-complete-close" class="dialog-close" type="button" aria-label="关闭导图完成提示">×</button>
            <span class="dialog-index">EXPORT COMPLETE</span>
            <h2 id="export-complete-title" class="hos-modal-title">导图保存完成</h2>
            <p id="export-complete-message">导出的图片和数据已经保存到 NAS。</p>
            <div class="export-notice-summary"><span>保存位置</span><strong id="export-complete-path"></strong></div>
            <div class="dialog-actions">
                <button id="export-complete-confirm" class="primary-action" type="button">完成</button>
            </div>
        </form>
    </dialog>

    <dialog id="export-dialog" class="export-dialog" aria-labelledby="export-dialog-title">
        <div class="export-workspace">
            <header class="export-heading">
                <div class="export-heading-main">
                    <div class="export-heading-title">
                        <span class="dialog-index">EXPORT WORKSPACE</span>
                        <h2 id="export-dialog-title">导出3D户型图</h2>
                    </div>
                    <div class="export-heading-details">
                        <small class="export-heading-meta">
                            <span class="export-meta-chip">当前风格：<span id="export-scene-style"
                                    class="export-meta-value">默认风格</span></span>
                            <span class="export-meta-chip">导出包含临时隐藏物品</span>
                        </small>
                        <p class="export-heading-description">先确定图像比例，再拖动、缩放和旋转户型，所有导出层将使用完全相同的视角。</p>
                    </div>
                </div>
                <button id="export-close" type="button" aria-label="关闭导图工作区">×</button>
            </header>
            <aside class="export-controls">
                <div id="export-busy-notice" class="export-busy-notice" role="status" aria-live="polite" hidden>
                    <strong>请勿操作</strong><span>正在处理导图，请等待操作完成…</span></div>
                <section class="export-preset-section">
                    <div class="export-preset-heading"><strong>设置存档</strong>
                        <div class="export-preset-actions"><button id="export-preset-add"
                                type="button">新增</button><button id="export-preset-rename"
                                type="button">重命名</button><button id="export-preset-delete" type="button">删除</button>
                        </div>
                    </div>
                    <div id="export-preset-slots" class="export-preset-slots" role="tablist" aria-label="导出设置存档"> </div>
                </section>
                <section class="export-appearance-section">
                    <div class="export-section-heading"><strong>场景风格</strong><small>内置基底或我的自定义材质主题</small></div>
                    <label class="export-style-select-control"><select id="export-scene-style-select"
                            aria-label="导出场景风格">
                            <optgroup label="内置风格">
                                <option value="default">深蓝静境</option>
                                <option value="warm-wood">暖阳原木</option>
                                <option value="natural-wood">自然木语</option>
                            </optgroup>
                            <optgroup id="export-material-theme-options" label="我的自定义主题"></optgroup>
                        </select></label>
                    <label id="export-natural-phase-control" hidden>自然木语光影相位<hb-choice id="export-natural-phase"
                            aria-label="自然木语光影相位">
                            <option value="warm-sunlight">纸上林庭</option>
                            <option value="warm-dusk">暮林静影</option>
                        </hb-choice></label>
                </section>
                <section>
                    <div class="export-section-heading"><span>01</span>
                        <div><strong>输出尺寸</strong><small>HomeOS默认 · WebP · sRGB</small></div>
                    </div>
                    <div class="export-size-control-row">
                        <div class="export-size-fields"><label>宽度<input id="export-width" type="number" min="320"
                                    max="4096" step="1" value="1852"></label><i>×</i><label>高度<input id="export-height"
                                    type="number" min="320" max="4096" step="1" value="1293"></label></div><label
                            class="export-ratio-lock"><input id="export-lock-ratio" type="checkbox"
                                checked><span>锁定当前比例</span><output id="export-aspect-label">1852 :
                                1293</output></label>
                    </div>
                </section>
                <section class="export-composition-section">
                    <div class="export-section-heading export-composition-heading"><span>02</span>
                        <div><strong>户型构图</strong><small>楼层与相机</small></div><label
                            class="export-floor-select-control"><select id="export-floor-select"
                                aria-label="导出楼层"></select></label>
                    </div>
                    <div class="export-floor-fields"> <label id="export-floor-gap-control"
                            class="export-floor-gap-control" hidden><span>层间距</span><input id="export-floor-gap"
                                type="number" min="0" max="20" step="0.1" value="3"><i>m</i></label> </div>
                    <div class="export-camera-controls">
                        <div class="export-camera-row"><span>视角</span>
                            <div class="preview-view-switch" role="group" aria-label="导出相机视角"><button class="active"
                                    type="button" data-camera-view="free">自由</button><button type="button"
                                    data-camera-view="top">顶视</button><button id="rotate-top-view"
                                    data-camera-rotate-top type="button" title="将顶视顺时针旋转 90°"
                                    disabled>旋转90°</button></div><button id="export-open-base-lighting"
                                class="export-open-base-lighting" type="button">进阶设置</button>
                        </div>
                        <div class="export-camera-row"><span>投影</span>
                            <div class="preview-camera-switch" role="group" aria-label="导出相机投影"><button class="active"
                                    type="button" data-camera-mode="orthographic">正交</button><button type="button"
                                    data-camera-mode="perspective">透视</button></div><label class="camera-focal-control"
                                title="仅在透视模式下生效"><span>焦段</span><input id="camera-focal-length"
                                    data-camera-focal-length type="number" min="18" max="120" step="1" value="50"
                                    inputmode="numeric"><i>mm</i></label>
                        </div>
                    </div>
                    <div class="export-view-actions">
                        <div class="fixed-camera-actions export-fixed-camera-actions" role="group" aria-label="导图已存视角">
                            <button id="export-save-view" type="button" title="记录当前导图的角度、缩放和投影方式">保存视角</button><button
                                id="export-use-fixed" type="button" title="恢复当前导图已保存的视角"
                                disabled>恢复视角</button></div>
                    </div>
                </section>
                <section>
                    <div class="export-section-heading"><span>03</span>
                        <div><strong>文件夹名</strong><small>保存到 NAS data/exports</small></div><button id="export-package"
                            class="export-section-action primary-action" type="button">保存导图</button>
                    </div><label class="export-folder-field"><span>名称</span><input id="export-folder-name"
                            maxlength="60" autocomplete="off" placeholder="例如：一楼户型"></label>
                </section>
                <section>
                    <div class="export-section-heading"><span>04</span>
                        <div><strong>导出内容</strong><small>勾选需要保存的图片、设备图层和数据</small></div>
                    </div>
                    <ul id="export-file-list" class="export-file-list">
                        <li><label><input type="checkbox" data-export-file="background" name="export-file-background"
                                    checked><span>00底图.webp</span></label><small>背景与网格</small></li>
                        <li><label><input type="checkbox" data-export-file="backgroundWithPlan"
                                    name="export-file-backgroundWithPlan"
                                    checked><span>00底图带户型.webp</span></label><small>背景与关灯户型合成图</small></li>
                        <li><label><input type="checkbox" data-export-file="floorPlan" name="export-file-floorPlan"
                                    checked><span>00户型图.webp</span></label><small>透明背景户型、铭牌与描边</small></li>
                        <div id="export-group-files"></div>
                        <li><label><input type="checkbox" data-export-file="dataLights" name="export-file-dataLights"
                                    checked><span>lights.json</span></label><small>灯光配置</small></li>
                        <li><label><input type="checkbox" data-export-file="dataScene" name="export-file-dataScene"
                                    checked><span>scene.json</span></label><small>完整户型数据</small></li>
                    </ul>
                </section>
                <div class="export-footer">
                    <p id="export-status">准备保存到 NAS</p>
                </div>
            </aside>
            <main class="export-preview">
                <div id="export-preview-frame" class="export-preview-frame">
                    <div id="export-preview-stage" class="export-preview-stage"></div>
                    <div class="export-safe-area" aria-hidden="true"></div>
                    <div id="export-preset-empty-state" class="export-preset-empty-state" role="status" hidden>
                        <span>EMPTY PRESET</span><strong id="export-preset-empty-title">存档 02 尚未设置</strong>
                        <p>调整任意参数或移动画面后自动建立</p>
                    </div>
                </div>
                <div class="export-preview-meta"><span id="export-resolution-label">1852 × 1293
                        px</span><span>透明灯光层与底图严格对齐</span></div>
            </main>
        </div>
    </dialog>
    <!-- 应用户型：保存后引导用户选「2D 导图」还是「3D 交互控件」，并解释两种光影模式的区别 —— 这是用户在绘制页最后一步最容易迷路的地方。 -->
    <dialog id="apply-floorplan-dialog" class="scale-dialog apply-floorplan-dialog"
        aria-labelledby="apply-floorplan-title">
        <form method="dialog">
            <button class="dialog-close" type="submit" aria-label="关闭应用户型">×</button>
            <h2 id="apply-floorplan-title">应用户型</h2>
            <div class="apply-floorplan-branches">
                <section aria-labelledby="apply-floorplan-2d-title">
                    <h3 id="apply-floorplan-2d-title">2D 导图</h3>
                    <p>用标准光影导出户型底图和灯光图层，用于 2D 仪表盘。</p>
                    <button id="apply-floorplan-export" type="button" class="primary-action">打开导图</button>
                </section>
                <section aria-labelledby="apply-floorplan-3d-title">
                    <h3 id="apply-floorplan-3d-title">3D 交互控件</h3>
                    <p>保存户型后，在仪表盘添加「3D 交互」，载入户型并配置灯光和设备。</p>
                    <p class="apply-floorplan-mode-path">画面效果 → 灯光模式</p>
                    <dl>
                        <div>
                            <dt>标准光影</dt>
                            <dd>根据灯具的照射距离和光束角投光，呈现阴影。</dd>
                        </div>
                        <div>
                            <dt>轻量柔光</dt>
                            <dd>按柔光范围照亮，可单独调整灯具的覆盖区。</dd>
                        </div>
                    </dl>
                    <p>绘制页的 3D 实时预览也能切换这两种效果。</p>
                    <button id="apply-floorplan-interaction" type="button">返回仪表盘编辑器</button>
                </section>
            </div>
        </form>
    </dialog>
</template>
