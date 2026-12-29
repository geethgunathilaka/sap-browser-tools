// Talks to the local helper on behalf of the page script. Only 127.0.0.1 is allowed.
// A store install has no token in its files: the background gets it from the helper's /token
// (answered only to extensions) and keeps it out of the SAP page.
let helperToken = null;
async function getHelperToken(origin, fresh) {
  if (helperToken && !fresh) return helperToken;
  try {
    const r = await fetch(origin + '/token', { cache: 'no-store' });
    helperToken = r.ok ? ((await r.json()).token || null) : null;
  } catch (e) { helperToken = null; }
  return helperToken;
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'gm-fetch') return false;
  (async () => {
    try {
      const u = new URL(msg.url);
      if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1') { sendResponse({ error: 'blocked' }); return; }
      const ctl = new AbortController();
      const timer = msg.timeout ? setTimeout(() => ctl.abort(), msg.timeout) : null;
      let r;
      const headers = Object.assign({}, msg.headers || {});
      const needsToken = u.pathname === '/scan' && !headers['X-Scan-Token'];
      if (needsToken) { const t = await getHelperToken(u.origin, false); if (t) headers['X-Scan-Token'] = t; }
      try {
        r = await fetch(msg.url, { method: msg.method || 'GET', headers, signal: ctl.signal, cache: 'no-store' });
        if (needsToken && r.status === 401) {
          const t = await getHelperToken(u.origin, true);
          if (t) { headers['X-Scan-Token'] = t; r = await fetch(msg.url, { method: msg.method || 'GET', headers, signal: ctl.signal, cache: 'no-store' }); }
        }
      } finally { if (timer) clearTimeout(timer); }
      const buf = new Uint8Array(await r.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      const out = { status: r.status };
      if (msg.binary) out.b64 = btoa(bin); else out.text = new TextDecoder().decode(buf);
      sendResponse(out);
    } catch (e) {
      sendResponse({ error: e && e.name === 'AbortError' ? 'timeout' : 'network' });
    }
  })();
  return true; // async response
});

// ---- Self-update ----
// The local helper copies new versions of the script into this extension's folder from GitHub,
// but Chrome only uses them after the extension reloads. Every few minutes: if the script on disk
// is newer than the one Chrome loaded, reload the extension, but only while no SAP tab is open,
// so nobody loses work. At most once an hour, in case something keeps the versions apart.
const SAP_URLS = ["https://*.s4hana.cloud.sap/*","https://*.s4hana.ondemand.com/*"];
const HELPER = 'http://127.0.0.1:8765';

async function diskVersion() {
  try {
    const t = await (await fetch(chrome.runtime.getURL('sap_scan_upload.user.js'), { cache: 'no-store' })).text();
    const m = t.match(/@version\s+(\S+)/);
    return m ? m[1] : null;
  } catch (e) { return null; }
}
// What Chrome loaded: noted when the extension starts (browser start, install, reload).
async function noteLoaded() {
  if (!chrome.storage) return;
  await chrome.storage.local.set({ loadedVersion: await diskVersion() });
}
chrome.runtime.onStartup.addListener(noteLoaded);
chrome.runtime.onInstalled.addListener(noteLoaded);

async function checkForUpdate() {
  if (!chrome.storage || !chrome.tabs) return;
  if (chrome.runtime.getManifest().update_url) return; // installed from the Chrome Web Store: Chrome updates it
  // Without permission to see SAP tabs we cannot tell whether one is open: never reload then.
  const granted = chrome.runtime.getManifest().host_permissions || [];
  const urls = SAP_URLS.filter(u => granted.includes(u));
  if (!urls.length) return;
  let onDisk = null;
  try {
    const r = await fetch(HELPER + '/version', { cache: 'no-store' });
    onDisk = (await r.json()).extension_file || null;
  } catch (e) { return; }
  const { loadedVersion, lastReloadAt = 0 } = await chrome.storage.local.get(['loadedVersion', 'lastReloadAt']);
  if (!onDisk || !loadedVersion || onDisk === loadedVersion) return;
  if (Date.now() - lastReloadAt < 3600000) return;
  const sapTabs = await chrome.tabs.query({ url: urls });
  if (sapTabs.length) return; // try again later, when SAP is closed
  await chrome.storage.local.set({ lastReloadAt: Date.now() });
  chrome.runtime.reload();
}
if (chrome.alarms) {
  chrome.alarms.create('sapscan-update', { periodInMinutes: 5 });
  chrome.alarms.onAlarm.addListener(a => { if (a.name === 'sapscan-update') checkForUpdate(); });
}

// ===================== BILLING PDF MAILER =====================
// Ticked billing documents -> PDFs (read-only in SAP) -> Outlook web draft with real attachments. Never sends.
(() => {
const SERVICE = '/sap/opu/odata4/sap/ui_billingdocument_manage/srvd/sap/ui_billingdocument_manage/0001/';

async function setJob(job) { await chrome.storage.local.set({ job }); }

// Runs inside the SAP tab: fetch one PDF and hand it back as base64.
async function fetchPdfInTab(service, client, num) {
  let meta = null;
  try {
    const q = `${service}BillingDocument('${num}')?sap-client=${client}&$select=BillingDocumentType,PayerParty,PayerPartyName&$expand=_BillingDocumentType($select=BillingDocumentType_Text)`;
    const opt = { credentials: 'include', headers: { Accept: 'application/json' } };
    let r = await fetch(q + ',_Partner($select=PartnerFunction,Customer,EmailAddress)', opt);
    if (!r.ok) r = await fetch(q, opt);   // partner list not allowed: still get the names
    if (r.ok) { const j = await r.json(); meta = { type: j.BillingDocumentType || '', typeText: (j._BillingDocumentType && j._BillingDocumentType.BillingDocumentType_Text) || j.BillingDocumentType || '', payer: j.PayerParty || '', payerName: j.PayerPartyName || j.PayerParty || '' };
      // Payer's email: the payer partner (RG/PY), else bill-to (RE/BP), else any partner row for the payer customer.
      const parts = (j._Partner || []).filter((x) => x.EmailAddress);
      const rank = (x) => (/^(RG|PY)$/.test(x.PartnerFunction) ? 0 : /^(RE|BP)$/.test(x.PartnerFunction) ? 1 : x.Customer === j.PayerParty ? 2 : 9);
      const best = parts.filter((x) => rank(x) < 9).sort((a, c) => rank(a) - rank(c))[0];
      meta.email = best ? best.EmailAddress.trim() : ''; }
  } catch (e) {}
  const tries = [
    `${service}BillingDocument('${num}')/OutputBinaryData`,
    `${service}BillingDocument/${num}/OutputBinaryData`,
  ];
  let last = '';
  for (const path of tries) {
    try {
      const r = await fetch(`${path}?sap-client=${client}`, { credentials: 'include', headers: { Accept: 'application/pdf,*/*' } });
      const buf = new Uint8Array(await r.arrayBuffer());
      const head = String.fromCharCode(...buf.slice(0, 5));
      if (r.ok && head === '%PDF-') {
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return { ok: true, b64: btoa(bin), size: buf.length, meta };
      }
      last = `HTTP ${r.status} ${(r.headers.get('content-type') || '').split(';')[0]}`;
      if (!r.ok) {
        const txt = new TextDecoder().decode(buf.slice(0, 300));
        const m = txt.match(/"message"\s*:\s*"([^"]+)"/) || txt.match(/<message[^>]*>([^<]+)/);
        if (m) last += ` - ${m[1]}`;
      }
    } catch (e) { last = String(e); }
  }
  return { ok: false, err: last };
}

async function runDownload(tabId, client, nums, runId) {
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
  const folder = `SAP billing PDFs ${stamp}`;
  await chrome.storage.local.set({ files: [] });
  const files = [];
  const job = { runId, running: true, meta: {}, folder, total: nums.length, done: [], failed: [], lastId: null };
  await setJob(job);
  for (const n of nums) {
    job.current = n; await setJob(job);
    let res;
    try {
      const [out] = await chrome.scripting.executeScript({ target: { tabId }, func: fetchPdfInTab, args: [SERVICE, client, n] });
      res = out.result;
    } catch (e) { res = { ok: false, err: String(e) }; }
    if (res && res.ok) {
      try {
        job.lastId = await chrome.downloads.download({
          url: 'data:application/pdf;base64,' + res.b64,
          filename: `${folder}/${n}.pdf`, conflictAction: 'overwrite', saveAs: false,
        });
        job.done.push(n);
        if (res.meta) job.meta[n] = res.meta;
        files.push({ name: `${n}.pdf`, b64: res.b64 });
        await chrome.storage.local.set({ files });
      } catch (e) { job.failed.push({ n, err: 'save: ' + e }); }
    } else {
      job.failed.push({ n, err: (res && res.err) || 'no answer' });
    }
    await setJob(job);
  }
  job.running = false; job.current = null;
  await setJob(job);
}

// Runs inside the Outlook web compose page: add the PDFs as real attachments
// (the attachment strip, never the message body). Never presses Send.
async function attachInOutlook(files, folder) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const toFile = (f) => { const bin = atob(f.b64); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new File([a], f.name, { type: 'application/pdf' }); };
  const names = files.map((f) => f.name.toLowerCase());
  let box = null;
  for (let i = 0; i < 90 && !box; i++) { box = document.querySelector('div[role="textbox"][contenteditable="true"]'); if (!box) await sleep(500); }
  if (!box) return { ok: false, err: 'the Outlook draft did not open (are you signed in to Outlook on the web?)' };
  await sleep(2000);
  // Attachments outside the message body whose name is one of ours.
  const attached = () => { const seen = new Set(); for (const el of document.querySelectorAll('[title],[aria-label],span,div')) { if (box.contains(el)) continue; const t = ((el.getAttribute('title') || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.children.length ? '' : el.textContent || '')).toLowerCase(); for (const n of names) if (t.includes(n)) seen.add(n); } return seen.size; };
  const waitFor = async (sec) => { for (let i = 0; i < sec; i++) { await sleep(1000); if (attached() >= names.length) return true; } return attached() > 0; };
  const makeList = () => { const dt = new DataTransfer(); files.forEach((f) => dt.items.add(toFile(f))); return dt; };
  const feed = (input) => { input.files = makeList().files; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); };
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const notes = [];

  // 1. Outlook's own file box, if it is already on the page.
  const okFor = (i) => { const a = (i.getAttribute('accept') || '').toLowerCase(); return !a || /pdf|\*\/\*|application|\.\*/.test(a); };
  const allInputs = [...document.querySelectorAll('input[type=file]')];
  notes.push('file boxes: ' + (allInputs.map((i) => i.getAttribute('accept') || 'any').join(' | ') || 'none'));
  const inputs = allInputs.filter((i) => !box.contains(i) && okFor(i));
  for (const input of inputs) { feed(input); if (await waitFor(12)) return { ok: true, how: 'file box', attached: attached(), total: names.length }; }

  // 2. Press Attach > Browse this computer, and answer the file dialog ourselves.
  const proto = HTMLInputElement.prototype, oldClick = proto.click, oldPicker = proto.showPicker;
  let fed = false;
  const take = function () { if (this.type === 'file' && okFor(this)) { fed = true; setTimeout(() => feed(this), 0); return; } return oldClick.apply(this, arguments); };
  proto.click = take; if (oldPicker) proto.showPicker = take;
  try {
    const btns = () => [...document.querySelectorAll('button,[role=button],[role=menuitem]')].filter((e) => visible(e) && !box.contains(e));
    const label = (e) => ((e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('title') || '') + ' ' + (e.textContent || '')).trim();
    const attachBtn = btns().find((e) => /\battach/i.test(label(e)) && !/remove|delete/i.test(label(e)));
    notes.push('attach button ' + (attachBtn ? 'yes' : 'no'));
    if (attachBtn) {
      attachBtn.click();
      for (let i = 0; i < 10 && !fed; i++) {
        await sleep(400);
        const item = btns().find((e) => /browse this computer|this computer|this device|upload from|my computer|browse/i.test(label(e)));
        if (item) { item.click(); await sleep(600); break; }
      }
      if (fed && await waitFor(15)) return { ok: true, how: 'attach button', attached: attached(), total: names.length };
    }
  } finally { proto.click = oldClick; if (oldPicker) proto.showPicker = oldPicker; }
  // A file box may have been created by the Attach button without opening the dialog.
  const late = [...document.querySelectorAll('input[type=file]')].filter((i) => !box.contains(i) && okFor(i) && !inputs.includes(i));
  for (const input of late) { feed(input); if (await waitFor(12)) return { ok: true, how: 'new file box', attached: attached(), total: names.length }; }

  // 3. Drop onto the subject line (not the body): Outlook treats that as attachments.
  const subj = document.querySelector('input[aria-label*="subject" i],input[placeholder*="subject" i]');
  notes.push('subject ' + (subj ? 'yes' : 'no'));
  if (subj) {
    const r = subj.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const dt = makeList();
    subj.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    await sleep(500);
    const zone = document.elementFromPoint(x, y) || subj;
    if (!box.contains(zone)) {
      zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      if (await waitFor(15)) return { ok: true, how: 'drop on subject', attached: attached(), total: names.length };
    }
  }

  // Nothing worked: say where the files are, on the Outlook page itself.
  const bar = document.createElement('div');
  bar.textContent = 'Billing PDF Mailer could not attach the PDFs here. Drag them in from Downloads\\' + folder + ' (click to close)';
  bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;padding:10px 14px;background:#0A6ED1;color:#fff;font:14px system-ui;cursor:pointer';
  bar.onclick = () => bar.remove(); document.body.append(bar);
  return { ok: false, err: 'could not attach (' + notes.join(', ') + ')', attached: attached(), total: names.length };
}

async function openDraft(subject, body, to) {
  const { files = [] } = await chrome.storage.local.get('files');
  await chrome.storage.local.set({ mail: { state: 'opening', total: files.length } });
  const tab = await chrome.tabs.create({ url: 'https://outlook.office.com/mail/deeplink/compose?' + (to ? 'to=' + encodeURIComponent(to) + '&' : '') + 'subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body) });
  await new Promise((done) => { const t = setTimeout(done, 45000); chrome.tabs.onUpdated.addListener(function l(id, info) { if (id === tab.id && info.status === 'complete') { clearTimeout(t); chrome.tabs.onUpdated.removeListener(l); done(); } }); });
  let res;
  try { const [out] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: attachInOutlook, args: [files, ((await chrome.storage.local.get('job')).job || {}).folder || ''] }); res = out.result; }
  catch (e) { res = { ok: false, err: String(e.message || e) }; }
  await chrome.storage.local.set({ mail: { state: 'done', ...res } });
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.type === 'mail') { openDraft(msg.subject, msg.body, msg.to); reply({}); }
  if (msg.type === 'download') { runDownload(msg.tabId, msg.client, msg.nums, msg.runId); reply({ started: true }); }
  if (msg.type === 'showFolder') { chrome.storage.local.get('job').then(({ job }) => { if (job && job.lastId) chrome.downloads.show(job.lastId); }); reply({}); }
  return false;
});

})();
