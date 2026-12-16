import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 仅打包扩展运行时必需的白名单文件与目录，避免测试、脚本和隐藏文件进入商店压缩包
const WHITELIST_FILES = [
  "manifest.json",
  "background.js",
  "shared.js",
  "popup.html",
  "popup.js",
  "offscreen.html",
  "offscreen.js"
];
const WHITELIST_DIRS = [
  "page-scripts",
  "icons",
  "_locales"
];

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data, mtime } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const rawCrc = crc32(data);
    const compressed = deflateRawSync(data, { level: 9 });
    const useDeflate = compressed.length < data.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : data;
    const { dosTime, dosDate } = dosDateTime(mtime);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(rawCrc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(rawCrc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function collectFiles(relativeDir) {
  const out = [];
  const fullDir = path.join(ROOT, relativeDir);
  if (!existsSync(fullDir)) {
    throw new Error(`Missing required directory: ${relativeDir}`);
  }
  for (const entry of readdirSync(fullDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    const rel = path.posix.join(relativeDir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

const manifest = JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
if (!manifest.version || manifest.version !== pkg.version) {
  console.error(`✖ Version mismatch: manifest.json (${manifest.version}) !== package.json (${pkg.version})`);
  process.exit(1);
}

const check = spawnSync(process.execPath, [path.join(ROOT, "scripts", "check.mjs")], { stdio: "inherit" });
if (check.status !== 0) {
  process.exit(check.status ?? 1);
}

const files = [];
for (const file of WHITELIST_FILES) {
  if (!existsSync(path.join(ROOT, file))) {
    throw new Error(`Missing required file: ${file}`);
  }
  files.push(file);
}
for (const dir of WHITELIST_DIRS) {
  files.push(...collectFiles(dir));
}

const entries = files.map((rel) => {
  const abs = path.join(ROOT, rel);
  return {
    name: rel,
    data: readFileSync(abs),
    mtime: statSync(abs).mtime
  };
});

const distDir = path.join(ROOT, "dist");
mkdirSync(distDir, { recursive: true });
const outPath = path.join(distDir, `web-to-pdf-v${manifest.version}.zip`);
const zipBuffer = buildZip(entries);
writeFileSync(outPath, zipBuffer);

console.log(`✓ Packed ${entries.length} files into ${path.relative(ROOT, outPath)} (${(zipBuffer.length / 1024).toFixed(1)} KB):`);
for (const entry of entries) {
  console.log(`  - ${entry.name} (${entry.data.length} B)`);
}
