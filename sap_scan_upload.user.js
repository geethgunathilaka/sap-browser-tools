// ==UserScript==
// @name         SAP S/4HANA – scan & attach, and stamp who saved
// @namespace    factory-it
// @version      0.6.2
// @description  Click Upload -> scan with the local helper -> attach the PDF. On Save, stamp user|computer|time in the Reference.
// @updateURL    http://127.0.0.1:8765/userscript.user.js
// @downloadURL  http://127.0.0.1:8765/userscript.user.js
// @match        https://*.s4hana.cloud.sap/*
// @match        https://*.s4hana.ondemand.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      127.0.0.1
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  // Feature switches, set in the extension popup (all on unless turned off there).
  const FEATURES = { scan: true, stamp: true, returns: true };
  // The return filler runs in the page's own world and cannot read extension storage: tell it via <html>.
  const shareSwitches = () => { try { document.documentElement.setAttribute('data-sap-tools-returns', FEATURES.returns ? 'on' : 'off'); } catch (e) {} };
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get('features', (r) => { Object.assign(FEATURES, (r && r.features) || {}); shareSwitches(); });
      chrome.storage.onChanged.addListener((c) => { if (c.features) { Object.assign(FEATURES, c.features.newValue || {}); shareSwitches(); } });
    }
  } catch (e) {}

  // ===================== CONFIG (edit here if SAP changes) =====================
  const CONFIG = {
    helperUrl: 'http://127.0.0.1:8765',
    healthTimeoutMs: 1500,
    scanTimeoutMs: 150000,

    // true = show Upload / Rescan / Cancel after scanning (recommended: tax invoices)
    previewBeforeUpload: true,

    // Limit to certain apps by matching the URL hash, e.g. /BillingDocument-manage|PurchaseOrder-manage/i.
    // null = every SAP app on this site that has an Attachments section with an Upload button.
    appHashPattern: null,

    // The text of the button we hook (button label, any of these, case-insensitive)
    // 'upload' covers "Upload"/"Upload File"; the others cover "Add attachment", "Attach file", "Browse…", "Add file".
    // Do NOT add a bare 'attach': it would also match the "Attachments" tab and start a scan when it is clicked.
    uploadButtonTexts: ['upload', 'add attachment', 'attach file', 'add file', 'browse'],

    // How long to wait for the file name to appear in SAP's attachment list after each attach route.
    acceptWaitMs: 6000,

    // true = log (in the browser console, F12) every upload-looking click this script did NOT take over,
    // with the reason and the button HTML. Use it to fix a screen the script misses.
    debug: true,

    // Selector for clickable UI5 button-like elements. The click target is walked up to one of these.
    buttonSelector: 'button, .sapMBtn, .sapMUCButton, .sapUiFupBrowse, [role="button"], label',

    // The Upload button must be inside a container that contains one of these texts (Attachments section).
    // 'attachment' also matches "Attachments". Add more words here if an app names the section differently.
    sectionTexts: ['attachment'],
    // How far up (ancestors) to look for that section text
    sectionSearchDepth: 12,

    // File input: first match wins. Searched near the clicked button first, then on the whole page.
    fileInputSelectors: ['input[type="file"]'],

    // Document number used in the file name: first match wins. Falls back to a key in the URL
    // (e.g. BillingDocument='9000012345', PurchaseOrder='4500000012'), else "document".
    docNumberSelectors: [
      '[id*="objectPageHeader"] .sapUxAPObjectPageHeaderTitle',
      '.sapUxAPObjectPageHeaderTitle',
      '.sapUxAPObjectPageHeaderContent h1',
      '[id*="ObjectPageLayout"] .sapMTitle'
    ],
    docNumberRegex: /\b\d{6,12}\b/,

    // ---- Who-saved stamp ----
    // Shared SAP users: on Save the Windows user, computer name and time (Sri Lanka) are written as
    // "user|COMPUTER|yyMMddHHmm" into the document's Reference when it is empty. If the Reference already
    // holds something (a PO or supplier invoice number), or the stamp does not fit, it goes into a note /
    // header text field instead, so no real reference is ever overwritten.
    stampOnSave: true,
    // Buttons that save (exact text, case-insensitive). Ctrl+S is covered too.
    saveButtonTexts: ['save', 'post', 'create', 'submit', 'save and close', 'save & close'],
    // Field labels (exact, case-insensitive, without "*" or ":") taken as the Reference.
    referenceLabels: ['reference', 'customer reference', 'your reference', 'external reference', 'reference number', 'reference no.'],
    // Field labels used when the Reference is taken or too short for the stamp.
    noteLabels: ['header text', 'document header text', 'internal note', 'note', 'notes', 'remarks', 'comment', 'comments', 'text'],
    // Wait after filling the field before the real Save, so SAP has taken the value.
    stampSettleMs: 700
  };
  // ============================================================================

  let busy = false;
  let lastFileInput = null;

  const log = (...a) => console.log('[scan-upload]', ...a);

  // ---------- token (asked once, stored in Tampermonkey storage) ----------
  const PRESET_TOKEN = ''; // filled in by Install-SapScan.cmd
  function getToken(force) {
    let t = GM_getValue('scanToken', '');
    if (PRESET_TOKEN && !force) { t = PRESET_TOKEN; GM_setValue('scanToken', t); }
    if (!t || force) {
      t = (prompt('Scan helper token (from install.ps1 output / config.json):', t) || '').trim();
      GM_setValue('scanToken', t);
    }
    return t;
  }
  GM_registerMenuCommand('Set scan helper token', () => getToken(true));

  // ---------- helper calls ----------
  function gm(opts) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest(Object.assign({
        onload: resolve,
        onerror: () => reject(new Error('network')),
        ontimeout: () => reject(new Error('timeout'))
      }, opts));
    });
  }

  async function helperUp() {
    try {
      const r = await gm({ method: 'GET', url: CONFIG.helperUrl + '/health', timeout: CONFIG.healthTimeoutMs });
      return r.status === 200 && /OK/.test(r.responseText || '');
    } catch (e) { return false; }
  }

  // Returns {blob} or {error, message}
  async function scan() {
    // Inside the extension with no built-in token, the extension's background adds it.
    const inExt = typeof window.SAP_TOOLS_EXTENSION !== 'undefined' && !PRESET_TOKEN;
    const token = inExt ? '' : getToken(false);
    if (!token && !inExt) return { error: 'no_token', message: 'No scan token set.' };
    let r;
    try {
      r = await gm({
        method: 'GET', url: CONFIG.helperUrl + '/scan', responseType: 'arraybuffer',
        headers: token ? { 'X-Scan-Token': token } : {}, timeout: CONFIG.scanTimeoutMs
      });
    } catch (e) {
      return { error: 'helper', message: e.message === 'timeout' ? 'The scan timed out.' : 'Could not reach the scan helper.' };
    }
    if (r.status === 200) return { blob: new Blob([r.response], { type: 'application/pdf' }) };
    let j = {};
    try { j = JSON.parse(new TextDecoder().decode(r.response)); } catch (e) {}
    if (r.status === 401 && inExt) return { error: 'bad_token', message: 'The scan helper did not accept this extension. Run the installer again on this PC.' };
    if (r.status === 401) { GM_setValue('scanToken', ''); return { error: 'bad_token', message: 'Wrong scan token. You will be asked again on the next scan.' }; }
    return { error: j.error || 'failed', message: j.message || ('Scan failed (HTTP ' + r.status + ').') };
  }

  // ---------- page helpers ----------
  const norm = s => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();

  function isHooked() { return !CONFIG.appHashPattern || CONFIG.appHashPattern.test(location.hash + location.href); }

  // Returns { ctx } when this click is an attachment-upload click, else { reason } (used by the debug log).
  function findUploadContext(target) {
    if (!(target instanceof Element)) return { reason: "not an element" };

    // 1) The user's click may land directly on the (invisible) file input UI5 overlays on its button.
    const input = target.matches('input[type="file"]') ? target : null;
    const btn = input ? input : target.closest(CONFIG.buttonSelector);
    if (!btn) return { reason: "no button here" };

    // 2) Is it an upload button? Check own text / aria / tooltip, or the FileUploader wrapper's text.
    const wrap = btn.closest(".sapUiFup, .sapMUCButton, .sapMBtn") || btn;
    const label = norm(wrap.textContent) + " " + norm(wrap.getAttribute("aria-label")) + " " + norm(wrap.getAttribute("title"));
    if (!CONFIG.uploadButtonTexts.some(t => label.includes(t))) return { reason: "button text not in uploadButtonTexts", el: wrap };

    // 3) Is it inside an Attachments section, or an Attachments dialog/popup?
    const has = t => CONFIG.sectionTexts.some(s => (t || "").includes(s));
    let el = wrap, depth = 0, found = null;
    while (el && depth++ < CONFIG.sectionSearchDepth) {
      const head = el.querySelector && el.querySelector("h1,h2,h3,h4,.sapMTitle,.sapUxAPObjectPageSubSectionHeaderTitle,.sapMObjectPageSectionTitle,.sapMDialogTitle");
      if (has(norm(head && head.textContent)) || has(norm(el.id)) || has(norm(el.getAttribute && el.getAttribute("aria-label")))) { found = el; break; }
      // A dialog/popup is its own world: decide here, do not look at the page behind it.
      if (el.matches && el.matches("[role=\"dialog\"],[role=\"alertdialog\"],.sapMDialog,.sapMPopover")) break;
      el = el.parentElement;
    }
    if (!found) return { reason: "no Attachments heading/id/aria-label within " + CONFIG.sectionSearchDepth + " levels (sectionTexts)", el: wrap };

    return { ctx: { btn, wrap, input, section: found } };
  }

  // The file input that belongs to the button the user clicked. Pages can hold several (e.g. an Attachments
  // dialog on top of an object page that has its own), so never take "the first one on the page":
  // 1) the input the click landed on, 2) walk up from the button to the nearest ancestor that holds one,
  // 3) the attachments container found earlier, 4) the last one seen, 5) any on the page (last resort).
  function findFileInput(ctx) {
    const sels = CONFIG.fileInputSelectors.join(',');
    if (ctx.input && document.contains(ctx.input)) return ctx.input;
    for (let el = ctx.btn; el && el !== document.documentElement; el = el.parentElement) {
      const i = el.querySelector(sels);
      if (i) return i;
    }
    const near = ctx.section && ctx.section.querySelector(sels);
    if (near) return near;
    if (lastFileInput && document.contains(lastFileInput)) return lastFileInput;
    return document.querySelector(sels);
  }

  function docNumber() {
    for (const sel of CONFIG.docNumberSelectors) {
      const e = document.querySelector(sel);
      const m = e && (e.textContent || '').match(CONFIG.docNumberRegex);
      if (m) return m[0];
    }
    const h = decodeURIComponent(location.hash);
    const u = h.match(/[A-Za-z]+\s*=\s*'?(\d{6,})/);          // any key like Name='123456...'
    return u ? u[1] : 'document';
  }

  function stamp() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  // Route 1: put the file on SAP's <input type=file> and fire "change". Returns the File, or null.
  function attach(input, file) {
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    log('route 1 (file input change):', file.name, file.size, '| files on input now:', input.files.length, '| input:', input.outerHTML.slice(0, 300));
    return input.files.length === 1;
  }

  // Route 2: drop the file onto the upload area, like dragging it in. UploadSet listens for this.
  function dropFile(ctx, file) {
    const dlg = ctx.btn.closest('[role="dialog"],.sapMDialog');
    const targets = [ctx.section, dlg, ...document.querySelectorAll('.sapMUCDragDrop,[class*="UploadSet"],.sapMUCEmptyIndicator')]
      .filter((e, i, a) => e && a.indexOf(e) === i && document.contains(e));
    for (const t of targets) {
      const dt = new DataTransfer();
      dt.items.add(file);
      for (const type of ['dragenter', 'dragover', 'drop']) {
        t.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
      }
    }
    log('route 2 (drop) sent to', targets.length, 'element(s):', targets.map(t => t.className || t.tagName).join(' | ').slice(0, 300));
    return targets.length > 0;
  }

  // Did SAP take the file? Its name shows up in the page (the attachment list) once it has.
  function sapShowsFile(name, ms) {
    return new Promise(resolve => {
      const t0 = Date.now();
      (function poll() {
        if ((document.body.innerText || '').includes(name)) return resolve(true);
        if (Date.now() - t0 > ms) return resolve(false);
        setTimeout(poll, 300);
      })();
    });
  }

  function savePdf(file) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = file.name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  // ---------- overlay ----------
  function overlay(title, message, buttons, previewUrl) {
    return new Promise(resolve => {
      const host = document.createElement('div');
      host.setAttribute('data-sap-scan-overlay','1');
      host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;font-family:Arial,sans-serif';
      const box = document.createElement('div');
      box.style.cssText = 'background:#fff;border-radius:8px;padding:20px 24px;min-width:320px;max-width:' + (previewUrl ? '760px' : '440px') + ';box-shadow:0 8px 30px rgba(0,0,0,.4);color:#222';
      const h = document.createElement('div'); h.textContent = title; h.style.cssText = 'font-size:16px;font-weight:bold;margin-bottom:8px';
      const m = document.createElement('div'); m.textContent = message; m.style.cssText = 'font-size:14px;margin-bottom:14px;white-space:pre-wrap';
      box.append(h, m);
      if (previewUrl) {
        const f = document.createElement('iframe'); f.src = previewUrl;
        f.style.cssText = 'width:700px;height:60vh;border:1px solid #ccc;margin-bottom:14px'; box.append(f);
      }
      const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
      for (const b of buttons) {
        const e = document.createElement('button'); e.textContent = b.label;
        e.style.cssText = 'padding:6px 16px;border-radius:4px;border:1px solid #0a6ed1;cursor:pointer;font-size:14px;' +
          (b.primary ? 'background:#0a6ed1;color:#fff' : 'background:#fff;color:#0a6ed1');
        e.onclick = () => { host.remove(); resolve(b.value); };
        row.append(e);
      }
      box.append(row); host.append(box); document.body.append(host);
      host.close = () => host.remove();
      overlay.current = host;
    });
  }
  function closeOverlay() { if (overlay.current) { overlay.current.remove(); overlay.current = null; } }

  // ---------- main flow ----------
  async function handle(ctx) {
    if (busy) return;
    busy = true;
    try {
      if (!(await helperUp())) { fallback(ctx); return; }

      for (;;) {
        // Scanning... (no buttons while scanning)
        const wait = overlay('Scanning…', 'Pages are being scanned. Please wait.', []);
        const res = await scan();
        closeOverlay();

        if (res.error) {
          const choice = await overlay('Scan problem', res.message, [
            { label: 'Cancel', value: 'cancel' },
            { label: 'Use file dialog', value: 'dialog' },
            { label: 'Try again', value: 'retry', primary: true }
          ]);
          if (choice === 'retry') continue;
          if (choice === 'dialog') fallback(ctx);
          return;
        }

        let choice = 'upload', url = null;
        if (CONFIG.previewBeforeUpload) {
          url = URL.createObjectURL(res.blob);
          choice = await overlay('Check the scan', 'Size: ' + Math.round(res.blob.size / 1024) + ' KB. Attach this to ' + (docNumber() === 'document' ? 'this document' : 'document ' + docNumber()) + '?', [
            { label: 'Cancel', value: 'cancel' },
            { label: 'Rescan', value: 'rescan' },
            { label: 'Upload', value: 'upload', primary: true }
          ], url);
          URL.revokeObjectURL(url);
        }
        if (choice === 'rescan') continue;
        if (choice !== 'upload') return;

        const file = new File([res.blob], 'scan-' + docNumber() + '-' + stamp() + '.pdf', { type: 'application/pdf' });
        const input = findFileInput(ctx);
        let accepted = false;
        if (input && attach(input, file)) accepted = await sapShowsFile(file.name, CONFIG.acceptWaitMs);
        if (!accepted) {
          log('route 1 did not show the file in SAP; trying route 2');
          if (dropFile(ctx, file)) accepted = await sapShowsFile(file.name, CONFIG.acceptWaitMs);
        }
        if (!accepted) {
          // SAP did not take it. Do not lose the scan: offer to save it and open the normal file dialog.
          const c = await overlay('SAP did not accept the scan automatically',
            'Your scan is not lost. Click "Save PDF and attach manually": the PDF is saved to your Downloads folder as\n' + file.name + '\nand the normal file dialog opens, so you can pick that file.\n\n(If the attachment actually appears in SAP, choose "It is attached".)',
            [{ label: 'It is attached', value: 'ok' }, { label: 'Save PDF and attach manually', value: 'save', primary: true }]);
          if (c === 'save') { savePdf(file); fallback(ctx); }
        }
        return;
      }
    } finally { busy = false; }
  }

  // Let the normal file dialog open: re-click with our hook switched off.
  // The browser may refuse a programmatic dialog after a long wait, so the user's next real click also
  // passes through untouched for 15 seconds.
  let bypass = false, bypassUntil = 0;
  function fallback(ctx) {
    bypassUntil = Date.now() + 15000;
    bypass = true;
    try { (ctx.input || ctx.btn).click(); } finally { setTimeout(() => { bypass = false; }, 0); }
  }

  // ---------- debug: explain upload-looking clicks we did NOT take over ----------
  function debugMiss(target, found) {
    if (!CONFIG.debug || !(target instanceof Element)) return;
    const b = target.closest(CONFIG.buttonSelector) || target;
    if (!/upload|attach|browse|file/i.test((b.textContent || "") + (b.getAttribute("aria-label") || "") + (b.title || ""))) return;
    console.log("[scan-upload] NOT taken over:", found.reason, "\n", (found.el || b).outerHTML.slice(0, 500));
  }

  // ---------- hook ----------
  document.addEventListener('click', function (ev) {
    if (!FEATURES.scan) return;
    if (bypass || Date.now() < bypassUntil || !isHooked() || !ev.isTrusted) return;
    if (ev.target instanceof Element && ev.target.closest('[data-sap-scan-overlay]')) return;   // our own Upload/Cancel buttons
    const found = findUploadContext(ev.target);
    if (!found.ctx) { debugMiss(ev.target, found); return; }
    const ctx = found.ctx;
    if (ctx.input) lastFileInput = ctx.input;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    handle(ctx);   // busy flag swallows double clicks
  }, true);

  // Remember the newest file input in case UI5 re-renders and recreates it.
  new MutationObserver(() => {
    const i = document.querySelector(CONFIG.fileInputSelectors[0]);
    if (i) lastFileInput = i;
  }).observe(document.body, { childList: true, subtree: true });

  // ===================== WHO-SAVED STAMP =====================
  // The Windows user and computer come from the local helper (/version). If the helper is not
  // running, saving works as normal, just without a stamp. Nothing here may ever stop a save.
  let who = null, whoAt = 0;
  // Log here and in the helper's helper.log (no prompt: only when the token is already known).
  function report(...a) {
    log(...a);
    const tok = PRESET_TOKEN || GM_getValue('scanToken', '');
    const text = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ').slice(0, 1800);
    gm({ method: 'GET', url: CONFIG.helperUrl + '/log?m=' + encodeURIComponent(location.hash.slice(0, 80) + ' | ' + text), headers: tok ? { 'X-Scan-Token': tok } : {}, timeout: 3000 })
      .then(r => { if (r.status !== 204) console.log('[scan-upload] helper log refused:', r.status); }).catch(() => {});
  }
  function loadWho() {
    if (Date.now() - whoAt < 60000) return;
    whoAt = Date.now();
    gm({ method: 'GET', url: CONFIG.helperUrl + '/version', timeout: 3000 }).then(r => {
      try { const j = JSON.parse(r.responseText || '{}'); if (j.user && j.computer) who = { user: String(j.user), computer: String(j.computer) }; } catch (e) {}
    }).catch(() => {});
  }
  if (CONFIG.stampOnSave) loadWho();
  if (CONFIG.stampOnSave && window.top === window) setTimeout(() => report('stamp: script 0.5.5 running, who =', who), 4000);

  // yyMMddHHmm in Sri Lanka time
  function slNow() {
    const p = {};
    for (const x of new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Colombo', year: '2-digit', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date())) p[x.type] = x.value;
    return p.year + p.month + p.day + p.hour + p.minute;
  }
  const labelText = s => norm(s).replace(/[*:]/g, '').trim();
  const shown = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);

  // Label of an input: <label for=id>, aria-labelledby, or aria-label.
  function fieldLabels(el) {
    const out = [];
    const ids = [el.id, el.id && el.id.replace(/-inner$/, '')].filter(Boolean);
    for (const id of ids) for (const l of document.querySelectorAll('label[for="' + CSS.escape(id) + '"]')) out.push(labelText(l.textContent));
    for (const id of (el.getAttribute('aria-labelledby') || '').split(/\s+/)) {
      const l = id && document.getElementById(id);
      if (l) out.push(labelText(l.textContent));
    }
    if (el.getAttribute('aria-label')) out.push(labelText(el.getAttribute('aria-label')));
    return out;
  }
  const editable = el => el && /^(INPUT|TEXTAREA)$/.test(el.tagName) && (el.tagName === 'TEXTAREA' || !el.type || el.type === 'text') &&
    shown(el) && !el.readOnly && !el.disabled && !el.closest('[aria-readonly="true"],[aria-disabled="true"]');
  function editableFields(scope) {
    return [...scope.querySelectorAll('input:not([type]), input[type="text"], textarea')].filter(editable);
  }
  // Second way: find the label on screen, then the one input in the same form row.
  const ROW = '.sapUiFormElement, .sapUiFormCLElement, .sapUiAFLayoutItem, .sapUiFormResGridCont > div, [class*="FormElement"], .sapMVBox, .sapMHBox, .sapUiRespGridSpan';
  function byLabel(scope, names) {
    for (const lab of scope.querySelectorAll('label, .sapMLabel, .sapUiFormElementLbl, [id$="-label"]')) {
      if (!shown(lab) || !names.includes(labelText(lab.textContent))) continue;
      const fid = lab.getAttribute('for');
      let el = fid && document.getElementById(fid);
      if (el && !/^(INPUT|TEXTAREA)$/.test(el.tagName)) el = el.querySelector('input, textarea');
      if (editable(el)) return el;
      for (let row = lab.parentElement, i = 0; row && i < 6; row = row.parentElement, i++) {
        if (!row.matches(ROW)) continue;
        const labs = row.querySelectorAll('label, .sapMLabel').length;
        const ins = [...row.querySelectorAll('input, textarea')].filter(editable);
        if (labs === 1 && ins.length === 1) return ins[0];
        if (labs > 1) break;
      }
    }
    return null;
  }
  const maxLen = el => (el.maxLength && el.maxLength > 0 ? el.maxLength : 9999);
  const ours = v => /^[^|\s]+\|[^|\s]+\|\d{10}$/.test((v || '').trim());

  // Decide what to write where. Returns { el, value, where } or null when there is nothing to do.
  function planStamp(scope) {
    if (!who) return null;
    const fields = editableFields(scope);
    const find = names => fields.find(el => fieldLabels(el).some(t => names.includes(t))) || byLabel(scope, names);
    const ref = find(CONFIG.referenceLabels);
    const note = find(CONFIG.noteLabels);
    const s = who.user + '|' + who.computer + '|' + slNow();
    if (ref && !ref.value.trim() && s.length <= maxLen(ref)) return { el: ref, value: s, where: 'Reference' };
    if (note) {
      const v = note.value;
      if (note.tagName === 'TEXTAREA') return { el: note, value: v.trim() ? v.replace(/\s+$/, '') + '\n' + s : s, where: 'note' };
      if (!v.trim() && s.length <= maxLen(note)) return { el: note, value: s, where: 'note' };
      if ((v + ' ' + s).length <= maxLen(note)) return { el: note, value: v + ' ' + s, where: 'note' };
    }
    // Reference empty but short: keep as much as fits, user and time first.
    if (ref && !ref.value.trim()) {
      const t = '|' + slNow(), short = who.user.slice(0, Math.max(1, maxLen(ref) - t.length)) + t;
      return { el: ref, value: s.length <= maxLen(ref) ? s : short, where: 'Reference' };
    }
    return null;
  }

  function setField(el, value) {
    el.focus();
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
  }

  // Press a UI5 button the way SAP's own test tools do.
  function press(btn) {
    for (const t of ['mousedown', 'mouseup']) btn.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window }));
    btn.click();
  }

  function toast(text) {
    const t = document.createElement('div');
    t.setAttribute('data-sap-scan-overlay', '1');
    t.textContent = text;
    t.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;background:#1d2d3e;color:#fff;font:13px Arial,sans-serif;padding:8px 12px;border-radius:6px;box-shadow:0 4px 14px rgba(0,0,0,.3);pointer-events:none';
    document.body.append(t);
    setTimeout(() => t.remove(), 3500);
  }

  const isSaveButton = b => b && CONFIG.saveButtonTexts.includes(norm(b.textContent));
  const scopeOf = b => b.closest('[role="dialog"],[role="alertdialog"],.sapMDialog') || document;

  let stampPassing = false;
  // Fill the stamp, then press Save for real a moment later. Returns true when it took over.
  function stampThenSave(btn) {
    let plan = null;
    try { plan = planStamp(scopeOf(btn)); } catch (e) { report('stamp: plan failed', e); }
    if (!plan) {
      // Tell whoever opens F12 what we saw, so a screen we miss can be added.
      report('stamp: nothing stamped. who =', who, '| editable fields and their labels:',
        editableFields(scopeOf(btn)).slice(0, 40).map(el => (fieldLabels(el).join('/') || '(no label)') + ' = "' + el.value.slice(0, 20) + '"'));
      return false;
    }
    try { setField(plan.el, plan.value); } catch (e) { report('stamp: could not fill', e); return false; }
    report('stamp: filled', plan.where, '(' + (fieldLabels(plan.el).join('/') || plan.el.id) + ') =', plan.el.value);
    const el = plan.el;
    setTimeout(() => report('stamp: after save, field', document.contains(el) ? 'still on screen = "' + el.value + '"' : 'gone (page changed)'), 3000);
    toast('Saved by ' + plan.value.split('|').slice(0, 2).join(' on ') + ' (in ' + plan.where + ')');
    setTimeout(() => { stampPassing = true; try { press(btn); } finally { stampPassing = false; } }, CONFIG.stampSettleMs);
    return true;
  }

  document.addEventListener('click', function (ev) {
    if (!FEATURES.stamp || !CONFIG.stampOnSave || stampPassing || !ev.isTrusted || !(ev.target instanceof Element)) return;
    if (ev.target.closest('[data-sap-scan-overlay]')) return;
    const btn = ev.target.closest('button, .sapMBtn, [role="button"]');
    if (!isSaveButton(btn)) return;
    report('stamp: save button pressed:', norm(btn.textContent));
    if (!who) { report('stamp: no user/computer from the helper yet (is it running?)'); loadWho(); return; }
    if (stampThenSave(btn)) { ev.preventDefault(); ev.stopImmediatePropagation(); }
  }, true);

  // Ctrl+S saves in SAP Fiori: stamp first, then press the visible Save button.
  document.addEventListener('keydown', function (ev) {
    if (!FEATURES.stamp || !CONFIG.stampOnSave || stampPassing || !ev.isTrusted || !(ev.ctrlKey || ev.metaKey) || norm(ev.key) !== 's') return;
    if (!who) { loadWho(); return; }
    const btn = [...document.querySelectorAll('button, .sapMBtn')].find(b => shown(b) && isSaveButton(b) && !b.disabled);
    if (btn && stampThenSave(btn)) { ev.preventDefault(); ev.stopImmediatePropagation(); }
  }, true);

  log('loaded');
})();
