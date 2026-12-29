// Uploads a package to an EXISTING Chrome Web Store item and submits it for review (API v2).
//   node tools/cws-publish.mjs <zip>
// Needs: CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN, CWS_PUBLISHER_ID, CWS_ITEM_ID.
// The first version must be uploaded by hand in the Developer Dashboard (the API cannot create items).
import fs from 'node:fs';

const env = (k) => { const v = (process.env[k] || '').trim(); if (!v) { console.error(`Missing ${k}`); process.exit(1); } return v; };
const zip = process.argv[2];
if (!zip || !fs.existsSync(zip)) { console.error('Usage: node tools/cws-publish.mjs <zip>'); process.exit(1); }

const API = 'https://chromewebstore.googleapis.com';
const item = `publishers/${env('CWS_PUBLISHER_ID')}/items/${env('CWS_ITEM_ID')}`;

async function call(method, url, token, body, type) {
  const r = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(type ? { 'Content-Type': type } : {}) }, body });
  const text = await r.text();
  let j = {}; try { j = JSON.parse(text); } catch (e) {}
  if (!r.ok) { console.error(`${method} ${url.replace(API, '')} -> HTTP ${r.status}\n${text}`); process.exit(1); }
  return j;
}

// 1. Access token from the refresh token
const t = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id: env('CWS_CLIENT_ID'), client_secret: env('CWS_CLIENT_SECRET'), refresh_token: env('CWS_REFRESH_TOKEN'), grant_type: 'refresh_token' })
});
const tj = await t.json().catch(() => ({}));
if (!t.ok || !tj.access_token) { console.error(`Could not get an access token (HTTP ${t.status}): ${tj.error || ''} ${tj.error_description || ''}`); process.exit(1); }
const token = tj.access_token;

// 2. Upload
let up = await call('POST', `${API}/upload/v2/${item}:upload`, token, fs.readFileSync(zip), 'application/zip');
let state = up.uploadState;
for (let i = 0; state === 'IN_PROGRESS' && i < 30; i++) {
  await new Promise((r) => setTimeout(r, 10000));
  state = (await call('GET', `${API}/v2/${item}:fetchStatus`, token)).lastAsyncUploadState;
}
if (state !== 'SUCCEEDED') { console.error(`Upload did not succeed: ${state}\n${JSON.stringify(up)}`); process.exit(1); }
console.log(`Uploaded version ${up.crxVersion || '(processing)'}`);

// 3. Submit for review; it goes live by itself once Google approves it
const pub = await call('POST', `${API}/v2/${item}:publish`, token, JSON.stringify({ publishType: 'DEFAULT_PUBLISH' }), 'application/json');
console.log(`Submitted: ${pub.state || 'unknown state'}`);
for (const w of (pub.warningInfo && pub.warningInfo.warnings) || []) console.log(`Warning: ${w.reason} ${w.description || ''}`);
