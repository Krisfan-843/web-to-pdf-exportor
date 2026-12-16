import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
let checked = 0;

function expect(condition, message) {
  checked++;
  if (!condition) failures.push(message);
}

function read(relativePath) {
  return readFileSync(path.join(ROOT, relativePath), "utf8");
}

function readJson(relativePath) {
  try {
    return JSON.parse(read(relativePath));
  } catch (error) {
    failures.push(`${relativePath}: invalid JSON (${error.message})`);
    return null;
  }
}

function walk(relativeDir, predicate) {
  const out = [];
  const directory = path.join(ROOT, relativeDir);
  if (!existsSync(directory)) return out;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (["node_modules", ".git", ".cache"].includes(entry.name)) continue;
    const relative = path.posix.join(relativeDir, entry.name);
    if (entry.isDirectory()) out.push(...walk(relative, predicate));
    else if (predicate(relative)) out.push(relative);
  }
  return out;
}

function sameKeys(a, b) {
  return a.length === b.length && a.every((key) => b.includes(key));
}

function hexLuminance(hex) {
  const channels = hex.match(/[0-9a-f]{2}/gi).map((value) => {
    const srgb = parseInt(value, 16) / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastOnWhite(hex) {
  const luminance = hexLuminance(hex);
  return (1.05) / (luminance + 0.05);
}

// 1. JavaScript syntax: extension sources, tooling, and tests.
const pageScriptFiles = walk("page-scripts", (file) => file.endsWith(".js"));
const jsFiles = [
  ...readdirSync(ROOT).filter((name) => name.endsWith(".js") || name.endsWith(".mjs")),
  ...pageScriptFiles,
  ...walk("scripts", (file) => /\.(?:mjs|js)$/.test(file)),
  ...walk("test", (file) => /\.(?:mjs|js)$/.test(file))
].sort();
for (const file of jsFiles) {
  const result = spawnSync(process.execPath, ["--check", path.join(ROOT, file)], { encoding: "utf8" });
  expect(result.status === 0, `${file}: JavaScript syntax error\n${result.stderr.trim()}`);
}

// 2. JSON and Manifest V3 metadata.
const manifest = readJson("manifest.json");
const pkg = readJson("package.json");
expect(readJson("package-lock.json") !== null, "package-lock.json must be valid JSON");
expect(manifest?.manifest_version === 3, "manifest.json must use Manifest V3");
expect(Number(manifest?.minimum_chrome_version) >= 116, "manifest.json must declare minimum_chrome_version 116 or newer");
for (const script of ["test", "lint", "pack", "test:install-browser"]) {
  expect(typeof pkg?.scripts?.[script] === "string", `package.json is missing the ${script} script`);
}
if (manifest) {
  const resources = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    ...Object.values(manifest.icons || {}),
    ...Object.values(manifest.action?.default_icon || {}),
    "offscreen.html"
  ].filter(Boolean);
  for (const resource of resources) {
    expect(existsSync(path.join(ROOT, resource)), `manifest/resource does not exist: ${resource}`);
  }
}

// 3. Locale bundles (_locales) and in-page UI translations (shared.js).
const localeDirs = readdirSync(path.join(ROOT, "_locales"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const localeMessages = new Map();
for (const locale of localeDirs) {
  const messages = readJson(`_locales/${locale}/messages.json`);
  if (!messages) continue;
  localeMessages.set(locale, messages);
  for (const [key, entry] of Object.entries(messages)) {
    expect(typeof entry?.message === "string" && entry.message.trim().length > 0, `_locales/${locale}: ${key} has no message`);
    if (entry?.placeholders !== undefined) {
      expect(entry.placeholders && typeof entry.placeholders === "object", `_locales/${locale}: ${key} has invalid placeholders`);
    }
  }
}
const englishLocale = localeMessages.get("en");
if (englishLocale) {
  const baseKeys = Object.keys(englishLocale).sort();
  for (const [locale, messages] of localeMessages) {
    expect(sameKeys(Object.keys(messages).sort(), baseKeys), `_locales/${locale}: keys differ from en`);
  }
  for (const [, token] of read("manifest.json").matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
    expect(Boolean(englishLocale[token]?.message), `manifest.json references missing locale key ${token}`);
  }
}

const sharedContext = {};
vm.createContext(sharedContext);
vm.runInContext(
  `${read("shared.js")}\n;globalThis.__check = { I18N, SUPPORTED_LANGS };`,
  sharedContext,
  { filename: "shared.js" }
);
const i18n = sharedContext.__check.I18N;
const supportedLangs = sharedContext.__check.SUPPORTED_LANGS;
const englishKeys = Object.keys(i18n.en).sort();
expect(sameKeys(Object.keys(i18n).sort(), [...supportedLangs].sort()), "shared.js I18N languages must match SUPPORTED_LANGS");
for (const lang of supportedLangs) {
  const messages = i18n[lang];
  expect(Boolean(messages), `shared.js I18N is missing language ${lang}`);
  if (!messages) continue;
  expect(sameKeys(Object.keys(messages).sort(), englishKeys), `shared.js I18N ${lang}: keys differ from en`);
  for (const key of englishKeys) {
    expect(typeof messages[key] === "string" && messages[key].trim().length > 0, `shared.js I18N ${lang}.${key} must be a non-empty string`);
  }
}
const popupHtml = read("popup.html");
const popupKeys = [...popupHtml.matchAll(/data-i18n="([^"]+)"/g)].map((match) => match[1]);
expect(popupKeys.length > 0, "popup.html should declare data-i18n labels");
for (const key of popupKeys) {
  expect(Boolean(i18n.en[key]), `popup.html references missing UI translation key ${key}`);
}

// 4. Popup accessibility basics from the review.
const statusTag = popupHtml.match(/<[^>]*\bid="status"[^>]*>/)?.[0] || "";
expect(/\baria-live="polite"/.test(statusTag), "popup status must be announced (aria-live=polite)");
expect(/\brole="status"/.test(statusTag), "popup status should have role=status");
const hintRule = popupHtml.match(/\.hint\s*\{([^}]*)\}/)?.[1] || "";
const hintColor = hintRule.match(/(?:^|;)\s*color:\s*#([0-9a-f]{6})\b/i)?.[1];
const hintSize = Number(hintRule.match(/font-size:\s*(\d+)px/)?.[1] || 0);
expect(Boolean(hintColor), "popup .hint should declare an opaque hex color");
if (hintColor) {
  expect(contrastOnWhite(hintColor) >= 4.5, `popup .hint text contrast is ${contrastOnWhite(hintColor).toFixed(2)}:1 (needs 4.5:1)`);
}
expect(hintSize >= 12, "popup .hint text should be at least 12px");

// 5. Local HTML resources and privacy boundary (no network calls in extension code).
for (const htmlFile of ["popup.html", "offscreen.html"]) {
  const html = read(htmlFile);
  for (const match of html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)) {
    expect(existsSync(path.join(ROOT, match[1])), `${htmlFile}: missing local script ${match[1]}`);
  }
}
const extensionSources = [
  "background.js",
  "offscreen.js",
  "popup.js",
  "shared.js",
  ...pageScriptFiles
].map((file) => [file, read(file)]);
for (const [file, source] of extensionSources) {
  expect(!/\b(?:fetch|XMLHttpRequest|WebSocket|sendBeacon)\s*\(/.test(source), `${file}: unexpected network API usage`);
}

// 6. Every CDP command, importScripts target, and offscreen protocol action used by background.js stays valid.
const backgroundSource = read("background.js");
for (const match of backgroundSource.matchAll(/importScripts\(([^)]*)\)/g)) {
  const importedFiles = [...match[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
  expect(importedFiles.length > 0, "background.js: importScripts() should list local files");
  for (const importedFile of importedFiles) {
    expect(existsSync(path.join(ROOT, importedFile)), `background.js: missing importScripts target ${importedFile}`);
  }
}
const cdpCommands = new Set(
  [...backgroundSource.matchAll(/\bsend\(\s*["']([A-Z][\w.]*)["']/g)].map((match) => match[1])
);
expect(cdpCommands.has("Page.printToPDF"), "background.js: expected Page.printToPDF usage in send()");
expect(cdpCommands.has("IO.close"), "background.js: expected IO.close usage in send()");
for (const doc of ["README.md", "README.zh-CN.md", "index.md"]) {
  const text = read(doc);
  for (const command of cdpCommands) {
    expect(text.includes(command), `${doc}: CDP command disclosure is missing ${command}`);
  }
}
const offscreenHandlers = new Set(
  [...read("offscreen.js").matchAll(/^\s{2}([A-Za-z]+)\([^)]*\)\s*\{/gm)].map((match) => match[1])
);
const offscreenActions = new Set(
  [...backgroundSource.matchAll(/\baction:\s*"([A-Za-z]+)"/g)].map((match) => match[1])
);
offscreenActions.delete("exportProgress");
expect(offscreenActions.size >= 6, "background.js: expected the offscreen transfer protocol actions");
for (const action of offscreenActions) {
  expect(offscreenHandlers.has(action), `offscreen.js has no handler for background action ${action}`);
}

// 7. Housekeeping for local browser/tooling caches and release archives.
const ignore = read(".gitignore");
for (const pattern of ["node_modules/", ".cache/", "*.zip", ".DS_Store", "dist/"]) {
  expect(ignore.split(/\r?\n/).includes(pattern), `.gitignore should ignore ${pattern}`);
}
expect(existsSync(path.join(ROOT, ".github", "workflows", "ci.yml")), "missing CI workflow .github/workflows/ci.yml");

if (failures.length > 0) {
  console.error(`✖ ${failures.length} check(s) failed (${checked} run):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`✓ ${checked} static checks passed (syntax, manifest, locales, docs, accessibility, privacy boundary).`);
