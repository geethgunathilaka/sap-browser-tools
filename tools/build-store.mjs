// Builds the Chrome Web Store package: dist/store/browser-tools-<version>.zip
//   node tools/build-store.mjs
// The store copy differs from the unpacked one only in its name and short description
// (store rules: no trademark as the name, description at most 132 characters). No dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'extension');
const STORE_NAME = 'Browser Tools for S/4HANA';
const STORE_DESC = 'Scan into S/4HANA attachments, stamp who saved, fill return items and email billing PDFs. Each feature can be switched off.';

const fail = (m) => { console.error('build-store: ' + m); process.exit(1); };

// ---- collect files
const files = new Map(); // zip path -> Buffer
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name), r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walk(p, r);
    else if (!/^(\.|desktop\.ini$|Thumbs\.db$)/i.test(e.name)) files.set(r, fs.readFileSync(p));
  }
})(EXT, '');
// The page script lives at the repo root (shared with the Tampermonkey install).
files.set('sap_scan_upload.user.js', fs.readFileSync(path.join(ROOT, 'sap_scan_upload.user.js')));

// ---- store manifest
const m = JSON.parse(files.get('manifest.json').toString('utf8'));
m.name = STORE_NAME;
m.description = STORE_DESC;
if (m.action) m.action.default_title = STORE_NAME;
if (m.description.length > 132) fail('description is longer than 132 characters');
files.set('manifest.json', Buffer.from(JSON.stringify(m, null, 2) + '\n'));
files.set('popup.html', Buffer.from(files.get('popup.html').toString('utf8').split('SAP Browser Tools').join(STORE_NAME)));

// ---- checks: every file the manifest names exists, and no token is built in
const named = [m.background && m.background.service_worker, m.action && m.action.default_popup,
  ...Object.values(m.icons || {}), ...Object.values((m.action && m.action.default_icon) || {}),
  ...(m.content_scripts || []).flatMap((c) => c.js || [])].filter(Boolean);
for (const n of named) if (!files.has(n)) fail('manifest names a missing file: ' + n);
if (!/const PRESET_TOKEN = '';/.test(files.get('sap_scan_upload.user.js').toString('utf8'))) fail('a scan token is filled into sap_scan_upload.user.js');

// ---- write the zip (forward-slash paths, as the store requires)
const crcTable = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (b) => { let c = -1; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const local = [], central = [];
let offset = 0;
for (const [name, data] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const nameB = Buffer.from(name, 'utf8'), comp = zlib.deflateRawSync(data, { level: 9 }), crc = crc32(data);
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
  h.writeUInt16LE(0, 10); h.writeUInt16LE(0x21, 12); h.writeUInt32LE(crc, 14);
  h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nameB.length, 26); h.writeUInt16LE(0, 28);
  local.push(h, nameB, comp);
  const c = Buffer.alloc(46);
  c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
  c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20);
  c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nameB.length, 28); c.writeUInt32LE(offset, 42);
  central.push(c, nameB);
  offset += h.length + nameB.length + comp.length;
}
const cd = Buffer.concat(central), end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.size, 8); end.writeUInt16LE(files.size, 10);
end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
const outDir = path.join(ROOT, 'dist', 'store');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `browser-tools-${m.version}.zip`);
fs.writeFileSync(out, Buffer.concat([...local, cd, end]));
console.log(out);
console.log(`${files.size} files, version ${m.version}`);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `zip=${out}\nversion=${m.version}\n`);
