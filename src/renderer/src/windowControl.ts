/** 面板/阅读窗口标题栏的通用窗口操作。 */
export function hideWindow(): void {
  void window.api.windowControl('hide')
}

export function closeWindow(): void {
  void window.api.windowControl('close')
}
