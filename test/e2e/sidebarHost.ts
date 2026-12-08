/** 侧边栏探针的根元素：样式表按 `.zah-sidebar` 生效，默认挪到视口外不影响其它用例。 */
export function createSidebarHost(
  doc: Document,
  options: { width?: number; unstyled?: boolean } = {},
): HTMLElement {
  const host = doc.createElement("div");
  host.className = "zah-sidebar";
  if (options.unstyled) return host;
  const width = options.width ?? 372;
  host.style.cssText = `position:fixed;top:0;left:-2000px;width:${width}px;height:600px;`;
  return host;
}
