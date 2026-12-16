// 单页长图模式页面注入函数集合
// 注意：所有函数均通过 fn.toString() 注入目标页面执行，内部禁止引用外部闭包变量。

// 第一阶段：归零滚动、解锁内部容器、冻结视口单位属性、标记固定/粘性定位元素并测量宽高
function w2pPrepareSinglePage() {
  // 在注入样式/改动 DOM 前锁定原始视口宽度，避免解锁祖先后屏幕外浮层把 scrollWidth 撑大
  const baseWidth = Math.max(window.innerWidth, document.documentElement.clientWidth || 0);
  window.__w2pBaseWidth = baseWidth;

  if (typeof window.__w2pSavedScrollY !== "number") {
    window.__w2pSavedScrollY = window.scrollY || document.documentElement.scrollTop || 0;
  }
  window.scrollTo({ top: 0, left: 0, behavior: "instant" });

  const STYLE_ID = "__w2p_single_page_style__";
  let styleEl = document.getElementById(STYLE_ID);
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = STYLE_ID;
    styleEl.textContent = `
      html, body {
        height: auto !important;
        max-height: none !important;
        min-height: 100% !important;
        overflow: visible !important;
        position: relative !important;
      }
      [data-w2p-unlocked="1"], [data-w2p-unlocked-ancestor="1"] {
        height: auto !important;
        max-height: none !important;
        overflow: visible !important;
        contain: none !important;
      }
      [data-w2p-unlocked-pos="1"] {
        bottom: auto !important;
      }
      [data-w2p-fixed="1"] {
        position: absolute !important;
      }
      [data-w2p-sticky="1"] {
        position: relative !important;
      }
    `;
    document.head.appendChild(styleEl);
  }

  const vh = window.innerHeight;
  const minContainerHeight = vh * 0.35;

  // 找出声明值依赖视口高度的属性（vh/svh/lvh/dvh/vmin/vmax 及经由 CSS 变量的
  // 间接引用）。计算样式只给 px，无法反推原单位；按匹配规则识别可以避免把
  // 普通 auto 高度的整页布局全部冻结，也便于覆盖 height、margin、gap、width
  // 等不止一种属性。
  const viewportUnitPattern = /(?:^|[^a-z-])-?[0-9]*[.]?[0-9]+(?:vh|svh|lvh|dvh|vmin|vmax)(?![a-z-])/i;
  const usesViewportUnit = (value) => viewportUnitPattern.test(value);
  const referencedVars = (value) => {
    const names = [];
    let index = 0;
    while ((index = value.indexOf("var(", index)) !== -1) {
      const start = index + 4;
      const end = value.indexOf(")", start);
      if (end === -1) break;
      names.push(value.slice(start, end).split(",")[0].trim());
      index = end + 1;
    }
    return names;
  };

  // 纯字体 CDN 样式表仅含 @font-face，不含视口布局规则，忽略其跨域读取异常
  const FONT_CDN_HOSTS = new Set([
    "fonts.googleapis.com",
    "fonts.gstatic.com",
    "use.typekit.net"
  ]);
  const isIgnoredFontStylesheet = (href) => {
    if (!href || typeof href !== "string") return false;
    try {
      const host = new URL(href, document.baseURI).hostname.toLowerCase();
      return FONT_CDN_HOSTS.has(host);
    } catch (_) {
      return false;
    }
  };

  // CSSStyleDeclaration 枚举会把 gap/margin 等简写展开为 longhand，且通过
  // getPropertyValue(longhand) 读不到由 var() 简写得到的值；直接解析序列化后的
  // cssText 才能保留声明中的真实属性名和值。
  const parseDeclarations = (cssText) => {
    const declarations = [];
    let start = 0;
    let depth = 0;
    let quote = "";
    for (let i = 0; i <= cssText.length; i++) {
      const ch = i < cssText.length ? cssText[i] : ";";
      if (quote) {
        if (ch.charCodeAt(0) === 92) {
          i++;
        } else if (ch === quote) {
          quote = "";
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "(") depth++;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      if (ch !== ";" || depth !== 0) continue;
      const part = cssText.slice(start, i);
      start = i + 1;
      const colon = part.indexOf(":");
      if (colon === -1) continue;
      const prop = part.slice(0, colon).trim();
      const value = part.slice(colon + 1).trim();
      if (prop && value) declarations.push([prop, value]);
    }
    return declarations;
  };

  // 伪元素选择器不能交给 querySelectorAll（会直接抛 SyntaxError），这里按顶层
  // 逗号拆开选择器列表，并把末尾的 ::before/::after 从宿主选择器中剥离。
  const splitSelectorList = (selector) => {
    const parts = [];
    let start = 0;
    let depth = 0;
    let quote = "";
    for (let i = 0; i <= selector.length; i++) {
      const ch = i < selector.length ? selector[i] : ",";
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
      if (ch === "," && depth === 0) {
        const part = selector.slice(start, i).trim();
        if (part) parts.push(part);
        start = i + 1;
      }
    }
    return parts;
  };
  const trailingPseudoPattern = /^(.*?)(::?(before|after))$/i;

  const collectedDeclarations = [];
  const ruleRecords = [];
  let hasUnreadableStyles = false;
  const visitRules = (rules, scopeRoot) => {
    for (const rule of Array.from(rules || [])) {
      if (rule.style && rule.selectorText) {
        const declarations = parseDeclarations(rule.style.cssText);
        for (const [prop, value] of declarations) {
          collectedDeclarations.push([prop, value]);
        }
        if (declarations.length > 0) ruleRecords.push([rule.selectorText, declarations, scopeRoot]);
      }
      if (rule.cssRules) {
        visitRules(rule.cssRules, scopeRoot);
      } else if (rule.styleSheet) {
        try {
          visitRules(rule.styleSheet.cssRules, scopeRoot);
        } catch (_) {
          if (!isIgnoredFontStylesheet(rule.styleSheet.href || rule.href)) {
            hasUnreadableStyles = true;
          }
        }
      }
    }
  };

  // 遍历开放 Shadow DOM，并让每张样式表只在它所属的 Document/ShadowRoot 内匹配。
  const openRoots = [document];
  for (let index = 0; index < openRoots.length; index++) {
    for (const el of openRoots[index].querySelectorAll("*")) {
      if (el.shadowRoot) openRoots.push(el.shadowRoot);
    }
  }
  const allElements = [];
  for (const root of openRoots) allElements.push(...root.querySelectorAll("*"));

  // ShadowRoot 不会继承文档里的标记规则，把同一份单页样式复制到每个开放的 shadow root。
  for (const root of openRoots) {
    if (root === document) continue;
    let shadowStyle = root.getElementById ? root.getElementById(STYLE_ID) : null;
    if (!shadowStyle) {
      shadowStyle = document.createElement("style");
      shadowStyle.id = STYLE_ID;
      root.appendChild(shadowStyle);
    }
    shadowStyle.textContent = styleEl ? styleEl.textContent : "";
  }

  // 上一次清理整体失败时可能留下伪元素锁定样式；重建前先清掉，避免旧属性值
  // 和本次计算混在一起。此时仍在原始视口下，vh 的当前计算值就是正确基准。
  for (const root of openRoots) {
    const stalePseudoStyle = root.getElementById ? root.getElementById("__w2p_viewport_pseudo_style__") : null;
    if (stalePseudoStyle) stalePseudoStyle.remove();
  }
  for (const el of allElements) {
    if (el.hasAttribute("data-w2p-vh-pseudo")) el.removeAttribute("data-w2p-vh-pseudo");
  }

  // adoptedStyleSheets（Constructable Stylesheets）不在 styleSheets 列表里，必须
  // 单独加入；每个 ShadowRoot 的 styleSheets/adoptedStyleSheets 也要分别扫描。
  for (const scopeRoot of openRoots) {
    const sheets = scopeRoot === document
      ? [...Array.from(document.styleSheets || []), ...Array.from(document.adoptedStyleSheets || [])]
      : [...Array.from(scopeRoot.styleSheets || []), ...Array.from(scopeRoot.adoptedStyleSheets || [])];
    for (const sheet of sheets) {
      try {
        visitRules(sheet.cssRules, scopeRoot);
      } catch (_) {
        // 跨域样式表没有 CORS 时 cssRules 会抛 SecurityError；排除纯字体 CDN 后
        // 才启用保守的 computed geometry 兜底，避免无谓锁定全页。
        if (!isIgnoredFontStylesheet(sheet.href)) {
          hasUnreadableStyles = true;
        }
      }
    }
  }

  const inlineDeclarations = [];
  for (const el of allElements) {
    for (const [prop, value] of parseDeclarations(el.style.cssText)) {
      inlineDeclarations.push([el, prop, value]);
      collectedDeclarations.push([prop, value]);
    }
  }

  const viewportVars = new Set();
  let varsChanged = true;
  while (varsChanged) {
    varsChanged = false;
    for (const [prop, value] of collectedDeclarations) {
      if (!prop.startsWith("--") || viewportVars.has(prop)) continue;
      if (usesViewportUnit(value) || referencedVars(value).some((name) => viewportVars.has(name))) {
        viewportVars.add(prop);
        varsChanged = true;
      }
    }
  }
  const usesViewportLayout = (value) =>
    usesViewportUnit(value) || referencedVars(value).some((name) => viewportVars.has(name));
  const viewportLockProps = new WeakMap();
  const addViewportProps = (el, declarations) => {
    let props = viewportLockProps.get(el);
    if (!props) viewportLockProps.set(el, (props = new Set()));
    for (const [prop, value] of declarations) {
      if (!prop.startsWith("--") && usesViewportLayout(value)) props.add(prop);
    }
  };
  const pseudoLockProps = new Map();
  const getPseudoPropSet = (el, pseudo) => {
    let byPseudo = pseudoLockProps.get(el);
    if (!byPseudo) pseudoLockProps.set(el, (byPseudo = new Map()));
    let props = byPseudo.get(pseudo);
    if (!props) byPseudo.set(pseudo, (props = new Set()));
    return props;
  };
  for (const [selector, declarations, scopeRoot] of ruleRecords) {
    if (!declarations.some(([prop, value]) => !prop.startsWith("--") && usesViewportLayout(value))) continue;
    for (const part of splitSelectorList(selector)) {
      const pseudoMatch = part.match(trailingPseudoPattern);
      if (pseudoMatch) {
        const hostSelector = pseudoMatch[1].trim();
        if (!hostSelector) continue;
        let hosts;
        try {
          hosts = scopeRoot.querySelectorAll(hostSelector);
        } catch (_) {
          continue;
        }
        const pseudo = "::" + pseudoMatch[3].toLowerCase();
        for (const el of hosts) {
          const props = getPseudoPropSet(el, pseudo);
          for (const [prop, value] of declarations) {
            if (!prop.startsWith("--") && usesViewportLayout(value)) props.add(prop);
          }
        }
      } else {
        let matches;
        try {
          matches = scopeRoot.querySelectorAll(part);
        } catch (_) {
          continue;
        }
        for (const el of matches) addViewportProps(el, declarations);
      }
    }
  }
  for (const [el, prop, value] of inlineDeclarations) {
    if (!prop.startsWith("--") && usesViewportLayout(value)) addViewportProps(el, [[prop, value]]);
  }

  // 跨域样式表无法读取规则时，对可见元素退回到“纵向布局 computed geometry”冻结。
  const FALLBACK_VIEWPORT_PROPS = [
    "width", "min-width", "max-width", "height", "min-height", "max-height",
    "top", "right", "bottom", "left",
    "margin-top", "margin-right", "margin-bottom", "margin-left",
    "padding-top", "padding-right", "padding-bottom", "padding-left",
    "gap", "row-gap", "column-gap", "flex-basis", "font-size", "line-height",
    "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
    "grid-template-columns", "grid-template-rows", "grid-auto-columns", "grid-auto-rows",
    "translate", "transform"
  ];
  const INLINE_SKIP_PROPS = new Set([
    "width", "min-width", "max-width", "height", "min-height", "max-height"
  ]);
  const isUsefulLockValue = (value) =>
    Boolean(value) && !["auto", "none", "normal", "0px", "0%", "0px 0px", "0px 0px 0px", "0px 0px 0px 0px"].includes(value);

  // 每个元素只保存一次完整 style 属性。按属性名逐项备份会在简写属性（如 margin/
  // padding）上丢失原有 longhand，特别是只有部分内联值或长写/简写优先级混合时。
  // 仅在 window 上不存在时初始化，避免重复 PREPARE 覆盖已保存的原值。
  const savedStyles = Array.isArray(window.__w2pSavedInlineStyles)
    ? window.__w2pSavedInlineStyles
    : (window.__w2pSavedInlineStyles = []);
  const savedStyleElements = new WeakSet();
  for (const record of savedStyles) {
    if (record && record.el) savedStyleElements.add(record.el);
  }
  const lockProp = (el, prop, value) => {
    if (!savedStyleElements.has(el)) {
      savedStyleElements.add(el);
      // 上一次清理整体失败时保留的是原始快照，不能再次保存已经锁定的当前值。
      savedStyles.push({ el, style: el.getAttribute("style") });
    }
    el.style.setProperty(prop, value, "important");
  };

  // 先完成全部样式读取，再统一写入内联样式/标记属性。否则循环内每次
  // setAttribute 都会让下一次 getComputedStyle 触发整页样式重算。
  const styleLocks = [];
  const geometryLocks = [];
  const fallbackGeometryLocks = [];
  const unlockedElements = [];
  const fixedElements = [];
  const stickyElements = [];
  const visibleFallbackHosts = [];
  let mainScroller = null;

  for (const el of allElements) {
    const isRoot = el === document.documentElement || el === document.body;
    const cs = getComputedStyle(el);

    if (hasUnreadableStyles) {
      const isHidden = cs.display === "none";
      const rect = isHidden ? null : el.getBoundingClientRect();
      const hasBox = Boolean(rect && (rect.width > 0 || rect.height > 0));
      if (!isHidden) {
        visibleFallbackHosts.push(el);
      }
      if (!isHidden && (isRoot || hasBox)) {
        const isInline = cs.display === "inline";
        for (const prop of FALLBACK_VIEWPORT_PROPS) {
          // html/body 的尺寸由单页样式统一接管，只对 margin 做保守冻结。
          if (isRoot && !prop.startsWith("margin")) continue;
          if (isInline && INLINE_SKIP_PROPS.has(prop)) continue;
          const value = cs.getPropertyValue(prop);
          if (isUsefulLockValue(value)) fallbackGeometryLocks.push([el, prop, value]);
        }
      }
    }

    if (parseFloat(cs.paddingBottom) > 0) {
      styleLocks.push([el, "padding-bottom", cs.paddingBottom]);
    }
    if (parseFloat(cs.paddingTop) > 0) {
      styleLocks.push([el, "padding-top", cs.paddingTop]);
    }
    // 只有声明值确实依赖视口高度的属性才进入 geometryLocks（height、margin、
    // top/bottom、gap 等都可以由样式扫描统一覆盖）。html/body 的 height、
    // max-height 与 min-height 由上面的单页样式覆盖，只允许继续冻结 margin。
    const viewportProps = viewportLockProps.get(el);
    if (viewportProps) {
      for (const prop of viewportProps) {
        if (isRoot && !prop.startsWith("margin")) continue;
        const value = cs.getPropertyValue(prop);
        if (!value || value === "auto" || value === "none" || value === "normal") continue;
        geometryLocks.push([el, prop, value]);
      }
    }
    if (isRoot) continue;
    if (parseFloat(cs.minHeight) > 0) {
      styleLocks.push([el, "min-height", cs.minHeight]);
    }

    const hasInnerScroll =
      (cs.overflowY === "auto" || cs.overflowY === "scroll" || cs.overflowY === "hidden") &&
      el.scrollHeight > el.clientHeight + 10 &&
      el.clientHeight >= minContainerHeight;

    if (hasInnerScroll) {
      unlockedElements.push(el);
      if (!mainScroller || el.scrollHeight > mainScroller.scrollHeight) mainScroller = el;
    }

    if (cs.position === "fixed") {
      const rect = el.getBoundingClientRect();
      // 识别贴顶且占满屏高的固定侧边栏（如 Canvas 左侧深色导航栏）
      // 同时要求可见且宽度符合侧边栏特征，避免把隐藏全屏上传层/滚动条标记层误判为侧边栏
      const isVisibleFixed =
        cs.display !== "none" && cs.visibility !== "hidden" && parseFloat(cs.opacity) > 0;
      const isSidebar = isVisibleFixed &&
        rect.height >= vh * 0.85 &&
        rect.top <= 10 &&
        rect.width >= 32 &&
        rect.width <= baseWidth * 0.35;
      fixedElements.push([el, isSidebar]);
    } else if (cs.position === "sticky") {
      stickyElements.push(el);
    }
  }

  // 仅解锁主滚动容器的祖先：Notion 外层框架带 overflow:hidden / height:100% / inset 定位，
  // 打印时按一页纸高度裁切，需连同祖先一起放开，否则第 2 页内容丢失。
  // 用独立属性标记祖先，不复用 data-w2p-unlocked，避免把屏幕外浮层也暴露出来撑宽页面。
  const ancestors = [];
  if (mainScroller) {
    const composedParent = (node) =>
      node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
    let cur = composedParent(mainScroller);
    while (cur && cur !== document.body && cur !== document.documentElement) {
      ancestors.push([cur, getComputedStyle(cur).position]);
      cur = composedParent(cur);
    }
  }

  // 被解锁的滚动元素与祖先会由注入规则放开 height/max-height/bottom，
  // 不能再给它们写内联 !important，否则会把刚放开的容器重新裁死。
  const heightUnlocked = new Set(unlockedElements);
  const bottomUnlocked = new Set();
  for (const [el] of ancestors) heightUnlocked.add(el);
  for (const [ancestor, position] of ancestors) {
    if (position === "absolute" || position === "fixed") bottomUnlocked.add(ancestor);
  }
  // w2pStretchSidebar 会在测量后用样式把全高固定侧栏拉到整页底部；
  // 若这里提前写入内联 height !important，会阻塞那次拉伸。
  for (const [el, isSidebar] of fixedElements) {
    if (isSidebar) heightUnlocked.add(el);
  }
  for (const el of allElements) {
    if (el.hasAttribute("data-w2p-unlocked") || el.hasAttribute("data-w2p-unlocked-ancestor")) {
      heightUnlocked.add(el);
    }
    if (el.hasAttribute("data-w2p-unlocked-pos")) bottomUnlocked.add(el);
  }
  for (const [el, prop, value] of [...geometryLocks, ...fallbackGeometryLocks]) {
    if ((prop === "height" || prop === "max-height") && heightUnlocked.has(el)) continue;
    if (prop === "bottom" && bottomUnlocked.has(el)) continue;
    styleLocks.push([el, prop, value]);
  }

  for (const [el, prop, value] of styleLocks) lockProp(el, prop, value);
  for (const el of unlockedElements) el.setAttribute("data-w2p-unlocked", "1");
  for (const [el, isSidebar] of fixedElements) {
    el.setAttribute("data-w2p-fixed", "1");
    if (isSidebar) el.setAttribute("data-w2p-fixed-sidebar", "1");
  }
  for (const el of stickyElements) el.setAttribute("data-w2p-sticky", "1");

  if (mainScroller) {
    for (const [ancestor, position] of ancestors) {
      ancestor.setAttribute("data-w2p-unlocked-ancestor", "1");
      if (position === "absolute" || position === "fixed") {
        ancestor.setAttribute("data-w2p-unlocked-pos", "1");
      }
    }
  }

  // 伪元素无法写内联 style，改为给宿主元素打标记并注入等值 !important 规则。
  // 跨域样式表读不到规则时，仅对非 display:none 的宿主上实际存在的 ::before/::after 走保守冻结。
  if (hasUnreadableStyles) {
    for (const el of visibleFallbackHosts) {
      for (const pseudo of ["::before", "::after"]) {
        const pcs = getComputedStyle(el, pseudo);
        if (pcs.content === "none" || pcs.content === "normal") continue;
        const props = getPseudoPropSet(el, pseudo);
        for (const prop of FALLBACK_VIEWPORT_PROPS) props.add(prop);
      }
    }
  }
  const pseudoLocks = [];
  for (const [el, byPseudo] of pseudoLockProps) {
    for (const [pseudo, props] of byPseudo) {
      const pcs = getComputedStyle(el, pseudo);
      for (const prop of props) {
        const value = pcs.getPropertyValue(prop);
        if (isUsefulLockValue(value)) pseudoLocks.push([el, pseudo, prop, value]);
      }
    }
  }
  if (pseudoLocks.length > 0) {
    const hostIds = new Map();
    const cssByRoot = new Map();
    let sequence = 0;
    for (const [el, pseudo, prop, value] of pseudoLocks) {
      let id = hostIds.get(el);
      if (!id) {
        id = String(++sequence);
        hostIds.set(el, id);
        el.setAttribute("data-w2p-vh-pseudo", id);
      }
      const rule = '[data-w2p-vh-pseudo="' + id + '"]' + pseudo + " { " + prop + ": " + value + " !important; }";
      const root = el.getRootNode ? el.getRootNode() : document;
      cssByRoot.set(root, (cssByRoot.get(root) || "") + rule);
    }
    for (const [root, css] of cssByRoot) {
      let pseudoStyleEl = root.getElementById ? root.getElementById("__w2p_viewport_pseudo_style__") : null;
      if (!pseudoStyleEl) {
        pseudoStyleEl = document.createElement("style");
        pseudoStyleEl.id = "__w2p_viewport_pseudo_style__";
        if (root === document) (document.head || document.documentElement).appendChild(pseudoStyleEl);
        else root.appendChild(pseudoStyleEl);
      }
      pseudoStyleEl.textContent = css;
    }
  }

  const doc = document.documentElement;
  const body = document.body;
  const maxWidth = baseWidth;
  let maxHeight = vh;

  const candidates = [doc, body, ...document.querySelectorAll('[data-w2p-unlocked="1"], main, #application, #wrapper, #main, #content')].filter(Boolean);
  for (const el of candidates) {
    maxHeight = Math.max(maxHeight, el.clientHeight || 0, el.scrollHeight || 0);
  }

  return { width: maxWidth, height: maxHeight, hasUnlockedScroller: Boolean(mainScroller) };
}

// 第二阶段（轻量）：视口撑高后按真实布局底边测量，而不是按最后一行文字裁切。
// 空 Hero 背景、min-height 区块、伪元素和 border 都由布局决定，文本节点无法代表它们。
function w2pMeasurePage() {
  const doc = document.documentElement;
  const body = document.body;
  const maxWidth = window.__w2pBaseWidth || window.innerWidth;
  let maxHeight = Math.max(window.innerHeight, doc.clientHeight || 0, doc.scrollHeight || 0);
  if (body) {
    maxHeight = Math.max(maxHeight, body.clientHeight || 0, body.scrollHeight || 0);
  }

  const candidates = [doc, body, ...document.querySelectorAll('[data-w2p-unlocked="1"], main, #application, #wrapper, #main, #content')].filter(Boolean);
  for (const el of candidates) {
    maxHeight = Math.max(maxHeight, el.clientHeight || 0, el.scrollHeight || 0);
  }
  return { width: maxWidth, height: maxHeight };
}

// 第二阶段：根据最终页面高度，将全高固定侧边栏拉伸至页面底部
function w2pStretchSidebar(fullHeight) {
  const HEIGHT_STYLE_ID = "__w2p_single_page_height__";
  const roots = [document];
  for (let index = 0; index < roots.length; index++) {
    for (const el of roots[index].querySelectorAll("*")) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
    }
  }
  let changed = false;
  // 没有全高固定侧边栏时不创建规则，否则会在单页末尾多出空白页。
  for (const root of roots) {
    if (!root.querySelector('[data-w2p-fixed-sidebar="1"]')) continue;
    let styleEl = root.getElementById ? root.getElementById(HEIGHT_STYLE_ID) : null;
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = HEIGHT_STYLE_ID;
      if (root === document) (document.head || document.documentElement).appendChild(styleEl);
      else root.appendChild(styleEl);
    }
    styleEl.textContent =
      "html, body { min-height: " + fullHeight + "px !important; }" +
      "[data-w2p-fixed-sidebar='1'] { height: " + fullHeight + "px !important; min-height: " +
      fullHeight + "px !important; bottom: auto !important; }";
    changed = true;
  }
  return changed;
}

// 单页未超限时固定 html/body 的尺寸，防止 Flex/Grid 主布局被打印分页引擎推到额外页面。
// height 必须与 max-height 一起设置：relative 偏移等只会扩大 scrollHeight，
// 若 body 自身盒高仍较小，overflow:hidden 会把这些合法内容直接裁掉。
// 额外 4px 覆盖 scrollHeight 的整数取整与亚像素溢出，仍小于纸张 0.3in 的安全余量。
function w2pClipSinglePage(fullHeight) {
  const CLIP_STYLE_ID = "__w2p_single_page_clip__";
  let styleEl = document.getElementById(CLIP_STYLE_ID);
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = CLIP_STYLE_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = `
    html, body {
      height: ${fullHeight + 4}px !important;
      max-height: ${fullHeight + 4}px !important;
      overflow: hidden !important;
      box-sizing: border-box !important;
    }
  `;
  return true;
}

// 导出完成后恢复页面原有样式与滚动位置
function w2pCleanupSinglePage() {
  const roots = [document];
  for (let index = 0; index < roots.length; index++) {
    for (const el of roots[index].querySelectorAll("*")) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
    }
  }
  const styleIds = [
    "__w2p_single_page_style__",
    "__w2p_single_page_height__",
    "__w2p_single_page_clip__",
    "__w2p_viewport_pseudo_style__"
  ];
  const markerAttrs = [
    "data-w2p-unlocked",
    "data-w2p-unlocked-ancestor",
    "data-w2p-unlocked-pos",
    "data-w2p-fixed",
    "data-w2p-fixed-sidebar",
    "data-w2p-sticky",
    "data-w2p-vh-pseudo"
  ];
  for (const root of roots) {
    for (const id of styleIds) {
      const styleEl = root.getElementById ? root.getElementById(id) : null;
      if (styleEl) styleEl.remove();
    }
    for (const el of root.querySelectorAll("*")) {
      for (const attr of markerAttrs) el.removeAttribute(attr);
    }
  }
  if (Array.isArray(window.__w2pSavedInlineStyles)) {
    for (const { el, style } of window.__w2pSavedInlineStyles) {
      if (!el) continue;
      if (typeof style === "string") el.setAttribute("style", style);
      else {
        // Chromium 在跨任务 CSSOM 修改后直接 removeAttribute("style") 可能留下空的
        // style="" 属性；先 setAttribute 清空再移除，才能恢复“原本没有该属性”的状态。
        el.setAttribute("style", "");
        el.removeAttribute("style");
      }
    }
    delete window.__w2pSavedInlineStyles;
  }
  delete window.__w2pBaseWidth;
  if (typeof window.__w2pSavedScrollY === "number") {
    window.scrollTo({ top: window.__w2pSavedScrollY, left: 0, behavior: "instant" });
    delete window.__w2pSavedScrollY;
  }
  return true;
}
