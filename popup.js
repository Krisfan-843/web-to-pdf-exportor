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

Object.values(els).forEach((el) => el.addEventListener("change", saveForm));
els.lang.addEventListener("change", () => applyLanguage(currentLang()));

applyLanguage("auto");

chrome.storage.sync
  .get("savedForm")
  .then(({ savedForm }) => {
    applyForm(savedForm);
    applyLanguage(currentLang());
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

    saveForm();

    const response = await chrome.runtime.sendMessage({
      action: "exportPDF",
      tabId: tab.id,
      tabTitle: tab.title,
      options: formToOptions(collectForm())
    });

    if (response && response.success) {
      setStatus(`${t("statusSuccess", currentLang())}${response.filename}`, "success");
    } else {
      throw new Error(response?.error || t("errExportFailed", currentLang()));
    }
  } catch (err) {
    setStatus(`${t("statusError", currentLang())}${err.message}`, "error");
  } finally {
    exportBtn.disabled = false;
  }
});
