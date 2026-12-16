// 智能防截断：仅分页模式注入，导出结束后无条件移除，避免污染原页面
// 注意：函数通过 fn.toString() 注入目标页面执行，内部禁止引用外部闭包变量。
function w2pInjectSmartBreak(styleId, cssText) {
  let styleEl = document.getElementById(styleId);
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = styleId;
    (document.head || document.documentElement).appendChild(styleEl);
  }
  styleEl.textContent = cssText;
  return true;
}

function w2pCleanupSmartBreak(styleId) {
  const styleEl = document.getElementById(styleId);
  if (styleEl) styleEl.remove();
  return true;
}
