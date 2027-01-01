/** 行操作「⋯」菜单的全局协调：同一时刻只开一个，点外面 / Esc / 滚动都关掉。 */

export interface RowMenuHandle {
  root: HTMLElement;
  isOpen: () => boolean;
  open: () => void;
  close: (options?: { restoreFocus?: boolean }) => void;
}

const handles: RowMenuHandle[] = [];
let installed = false;
let activeHandle: RowMenuHandle | null = null;
let menuSeq = 0;

/** 每个行菜单一个稳定 id，供 aria-controls 指向浮层（组件内 setup 每实例都会重跑，计数器必须放模块级）。 */
export function nextRowMenuId(): string {
  menuSeq += 1;
  return `row-menu-pop-${menuSeq}`;
}

/** 打开/关闭时登记当前展开的菜单，关闭事件只需处理这一个句柄，不必遍历全部行。 */
export function setRowMenuVisible(handle: RowMenuHandle, visible: boolean): void {
  if (visible) activeHandle = handle;
  else if (activeHandle === handle) activeHandle = null;
}

function closeOpenMenu(options: { restoreFocus?: boolean } = {}): void {
  const handle = activeHandle;
  if (!handle) return;
  activeHandle = null;
  if (handles.includes(handle)) handle.close(options);
}

export function registerRowMenu(handle: RowMenuHandle): () => void {
  handles.push(handle);
  if (handles.length === 1) install();
  if (handle.isOpen()) activeHandle = handle;
  return () => {
    const index = handles.indexOf(handle);
    if (index >= 0) handles.splice(index, 1);
    if (activeHandle === handle) activeHandle = null;
    if (handles.length === 0) uninstall();
  };
}

function onDocumentClick(event: MouseEvent): void {
  const target = event.target;
  if (target instanceof Element) {
    const toggle = target.closest("[data-menu-toggle]");
    if (toggle) {
      const root = toggle.closest(".menu") as HTMLElement | null;
      const handle = root ? handles.find((item) => item.root === root) : undefined;
      if (!handle) return;
      const wasOpen = handle.isOpen();
      closeOpenMenu();
      if (!wasOpen) handle.open();
      return;
    }
  }
  closeOpenMenu();
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  // Esc 是「取消」：焦点要回到触发按钮，不能丢在页面顶部。
  closeOpenMenu({ restoreFocus: true });
}

function onDocumentScroll(): void {
  closeOpenMenu();
}

function onWindowResize(): void {
  closeOpenMenu();
}

function install(): void {
  if (installed) return;
  installed = true;
  document.addEventListener("click", onDocumentClick, true);
  document.addEventListener("keydown", onDocumentKeydown);
  document.addEventListener("scroll", onDocumentScroll, { passive: true, capture: true });
  window.addEventListener("resize", onWindowResize, { passive: true });
}

function uninstall(): void {
  if (!installed) return;
  installed = false;
  document.removeEventListener("click", onDocumentClick, true);
  document.removeEventListener("keydown", onDocumentKeydown);
  document.removeEventListener("scroll", onDocumentScroll, { capture: true });
  window.removeEventListener("resize", onWindowResize);
}
