const els = {
  lang: document.getElementById("lang"),
  singlePage: document.getElementById("singlePage"),
  paperSize: document.getElementById("paperSize"),
  orientation: document.getElementById("orientation"),
  margin: document.getElementById("margin"),
  scale: document.getElementById("scale"),
  printBackground: document.getElementById("printBackground"),
  saveAs: document.getElementById("saveAs"),
  headerFooter: document.getElementById("headerFooter"),
  preloadLazy: document.getElementById("preloadLazy")
};

const exportBtn = document.getElementById("exportBtn");
const statusEl = document.getElementById("status");

const PAGINATED_KEYS = ["paperSize", "orientation", "margin", "scale"];
const PROGRESS_KEYS = {
  preloading: "statusPreloading",
  preparing: "statusPreparing",
  rendering: "statusRendering",
  saving: "statusSaving"
};

let activeExportTabId = null;

function setStatus(text, type = "") {
  statusEl.textContent = text;
  statusEl.className = type;
}

function currentLang() {
  return els.lang.value || "auto";
}

function collectForm() {
  return {
    lang: currentLang(),
    singlePage: els.singlePage.checked,
    paperSize: els.paperSize.value,
    orientation: els.orientation.value,
    margin: els.margin.value,
    scale: els.scale.value,
    printBackground: els.printBackground.checked,
    saveAs: els.saveAs.checked,
    headerFooter: els.headerFooter.checked,
    preloadLazy: els.preloadLazy.checked
  };
}

function applyForm(form) {
  const f = { ...DEFAULT_FORM, ...(form || {}) };
  els.lang.value = f.lang;
  els.singlePage.checked = f.singlePage;
  els.paperSize.value = f.paperSize;
  els.orientation.value = f.orientation;
  els.margin.value = f.margin;
  els.scale.value = f.scale;
  els.printBackground.checked = f.printBackground;
  els.saveAs.checked = f.saveAs;
  els.headerFooter.checked = f.headerFooter;
  els.preloadLazy.checked = f.preloadLazy;
}

function saveForm() {
  chrome.storage.sync.set({ savedForm: collectForm() }).catch(() => {});
}

function applyLanguage(langPref) {
  const resolved = resolveLang(langPref);
  document.documentElement.lang = resolved;
  document.documentElement.dir = resolved === "ar" ? "rtl" : "ltr";
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n, langPref);
  });
}

function syncPaginatedOptions() {
  const collapsed = els.singlePage.checked;
  const container = document.getElementById("paginatedOptions");
  if (container) container.classList.toggle("collapsed", collapsed);
  PAGINATED_KEYS.forEach((key) => {
    els[key].disabled = collapsed;
  });
}

Object.values(els).forEach((el) => el.addEventListener("change", saveForm));
els.lang.addEventListener("change", () => applyLanguage(currentLang()));
els.singlePage.addEventListener("change", syncPaginatedOptions);
// 初始化即同步一次：HTML 默认 singlePage 勾选，配合 #paginatedOptions 默认的
// collapsed/disabled，避免异步读取 storage 前分页选项先展开闪一下。
syncPaginatedOptions();

chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.action !== "exportProgress") return;
  if (activeExportTabId === null || message.tabId !== activeExportTabId) return;
  const key = PROGRESS_KEYS[message.stage];
  if (key) setStatus(t(key, currentLang()));
});

applyLanguage("auto");

chrome.storage.sync
  .get("savedForm")
  .then(({ savedForm }) => {
    applyForm(savedForm);
    applyLanguage(currentLang());
    syncPaginatedOptions();
  })
  .catch(() => {});

exportBtn.addEventListener("click", async () => {
  exportBtn.disabled = true;
  setStatus(t("statusRendering", currentLang()));

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab || !tab.id) {
      throw new Error(t("errNoTab", currentLang()));
    }

    if (!tab.url || RESTRICTED_URL.test(tab.url)) {
      throw new Error(t("errRestricted", currentLang()));
    }

    activeExportTabId = tab.id;
    saveForm();

    const response = await chrome.runtime.sendMessage({
      action: "exportPDF",
      tabId: tab.id,
      tabTitle: tab.title,
      options: formToOptions(collectForm())
    });

    if (response && response.success) {
      setStatus(
        response.autoSplit
          ? `${t("statusSuccessAutoSplit", currentLang())}${response.filename}`
          : `${t("statusSuccess", currentLang())}${response.filename}`,
        "success"
      );
    } else {
      throw new Error(response?.error || t("errExportFailed", currentLang()));
    }
  } catch (err) {
    setStatus(`${t("statusError", currentLang())}${err.message}`, "error");
  } finally {
    activeExportTabId = null;
    exportBtn.disabled = false;
  }
});
