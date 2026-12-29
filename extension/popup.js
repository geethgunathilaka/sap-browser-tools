const $ = (id) => document.getElementById(id);
const SAP = /^https:\/\/[^/]+\.s4hana\.(cloud\.sap|ondemand\.com)\//;

function say(text, bad) { $('status').innerHTML = ''; const d = document.createElement('div'); d.className = 'msg' + (bad ? ' err' : ''); d.textContent = text; $('status').append(d); }

async function sapTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !SAP.test(tab.url || '')) { say('Open the SAP Manage Billing Documents tab first, then press the button there.', true); return null; }
  const client = (tab.url.match(/sap-client=(\d{3})/) || [])[1] || '100';
  return { tab, client };
}

// Runs in the page's own world: read the ticked rows of the list table.
function readTicked() {
  try {
    const Element = (window.sap && sap.ui && sap.ui.require && sap.ui.require('sap/ui/core/Element')) || (window.sap && sap.ui.core && sap.ui.core.Element);
    const reg = Element && Element.registry;
    if (!reg) return { ok: false, err: 'SAP screen not ready' };
    const out = new Set();
    reg.forEach((el) => {
      if (typeof el.getSelectedContexts !== 'function') return;
      try { for (const c of el.getSelectedContexts() || []) { const v = c && c.getProperty && c.getProperty('BillingDocument'); if (v) out.add(String(v)); } } catch (e) {}
    });
    return { ok: true, nums: [...out] };
  } catch (e) { return { ok: false, err: String(e) }; }
}

async function start(nums, s) {
  if (!chrome.downloads) { say('Chrome is still running the old version. Go to chrome://extensions and click the reload arrow on "Credit Note Downloader", then try again.', true); return; }
  if (!nums.length) { say('Nothing ticked. Tick the documents in the list (the boxes on the left), then press the button again.', true); return; }
  if (nums.length > 100) { say(`${nums.length} ticked. Please do 100 or fewer at a time.`, true); return; }
  waitRun = String(Date.now());
  say('Starting download of ' + nums.length + ' PDF' + (nums.length === 1 ? '' : 's') + '...');
  try { await chrome.runtime.sendMessage({ type: 'download', tabId: s.tab.id, client: s.client, nums, runId: waitRun }); }
  catch (e) { say('The extension did not answer (' + e.message + '). Reload it at chrome://extensions and try again.', true); return; }
  show();
}

$('go').onclick = async () => {
  say('Reading the ticked rows...');
  const s = await sapTab(); if (!s) return;
  let res;
  try {
    const all = (await chrome.scripting.executeScript({ target: { tabId: s.tab.id, allFrames: true }, world: 'MAIN', func: readTicked })).map((x) => x.result);
    res = all.find((x) => x && x.ok && x.nums.length) || all.find((x) => x && x.ok) || all[0];
  } catch (e) { res = { ok: false, err: String(e) }; }
  if (!res || !res.ok) { say('Could not read the ticked rows: ' + ((res && res.err) || 'no answer') + '. Use "type numbers instead" below.', true); return; }
  start(res.nums, s);
};

$('go2').onclick = async () => {
  const s = await sapTab(); if (!s) return;
  start([...new Set($('nums').value.match(/\d{6,10}/g) || [])], s);
};

$('folder').onclick = () => chrome.runtime.sendMessage({ type: 'showFolder' });

$('mail').onclick = async () => {
  const { job } = await chrome.storage.local.get('job');
  const list = (job && job.done) || [];
  const meta = (job && job.meta) || {};
  const uniq = (a) => [...new Set(a.filter(Boolean))];
  const payers = uniq(list.map((n) => meta[n] && meta[n].payerName));
  const types = uniq(list.map((n) => meta[n] && meta[n].typeText));
  const typeTxt = types.length ? types.join(' & ') : 'Billing documents';
  const who = payers.length === 1 ? payers[0] : payers.length > 1 ? payers.length + ' customers' : '';
  const subject = (who ? who + ' - ' : '') + typeTxt + (list.length === 1 ? ' ' + list[0] : ' (' + list.length + ' documents)');
  const groups = types.length > 1 ? types.map((t) => t + ':\n' + list.filter((n) => meta[n] && meta[n].typeText === t).map((n) => '- ' + n).join('\n')).join('\n\n') : list.map((n) => '- ' + n).join('\n');
  const body = 'Dear Sir/Madam,\n\nPlease find attached the following ' + (types.length === 1 ? types[0].toLowerCase() : 'document') + (list.length === 1 ? '' : 's') + (payers.length === 1 ? ' for ' + payers[0] : '') + ':\n' + groups + '\n\nThank you.';
  const emails = uniq(list.map((n) => meta[n] && meta[n].email));
  const to = payers.length === 1 ? emails.join(';') : '';
  await chrome.storage.local.set({ mail: { state: 'opening' } });
  chrome.runtime.sendMessage({ type: 'mail', subject, body, to });
  if (payers.length > 1) { say('These documents are for ' + payers.length + ' different customers (' + payers.join(', ') + '), so the To box is left empty. Send each customer a separate email so nobody sees another customer\'s documents.', true); return; }
  if (!to) { say('No email address for ' + (payers[0] || 'this customer') + ' in SAP, so type the recipient yourself. Opening Outlook and attaching the PDFs...'); return; }
  say('To: ' + to + ' (from SAP). Opening Outlook and attaching ' + list.length + ' PDF' + (list.length === 1 ? '' : 's') + '... Check the draft and press Send yourself.'); return;
  say('Opening Outlook and attaching ' + list.length + ' PDF' + (list.length === 1 ? '' : 's') + '... Check the draft, add the recipient and press Send yourself.');
};

let waitRun = null;
async function show() {
  const { job } = await chrome.storage.local.get('job');
  // Just pressed Download: keep checking until this run has started.
  if (waitRun && (!job || job.runId !== waitRun)) { setTimeout(show, 300); return; }
  if (!job) return;
  const lines = [];
  if (job.running) lines.push(`Downloading ${job.done.length + job.failed.length + 1} of ${job.total} (${job.current})...`);
  else lines.push(`Finished: ${job.done.length} of ${job.total} saved.`);
  if (job.done.length) lines.push(`Folder: Downloads\\${job.folder}`);
  for (const f of job.failed) lines.push(`Not saved ${f.n}: ${f.err}`);
  say(lines.join('\n'), !job.running && job.failed.length > 0);
  $('after').hidden = job.running || !job.done.length;
  const { mail } = await chrome.storage.local.get('mail');
  if (mail && mail.state === 'done') {
    const d = document.createElement('div'); d.className = 'msg' + (mail.ok ? '' : ' err');
    d.textContent = mail.ok ? `Email: ${mail.attached} of ${mail.total} PDFs attached (${mail.how}).` : 'Email: ' + mail.err;
    $('status').append(d);
  }
  if (job.running) setTimeout(show, 500); else waitRun = null;
}
show();

window.addEventListener('unhandledrejection', (e) => say('Error: ' + ((e.reason && e.reason.message) || e.reason), true));
window.addEventListener('error', (e) => say('Error: ' + e.message, true));

// ---- feature switches ----
const DEF = { scan: true, stamp: true, mailer: true, returns: true };
$('ver').textContent = chrome.runtime.getManifest().version;
chrome.storage.local.get('features', ({ features }) => {
  const f = Object.assign({}, DEF, features || {});
  for (const k of Object.keys(DEF)) {
    const box = $('f-' + k); box.checked = f[k];
    box.onchange = async () => { const cur = Object.assign({}, DEF, (await chrome.storage.local.get('features')).features || {}); cur[k] = box.checked; await chrome.storage.local.set({ features: cur }); paint(cur); };
  }
  paint(f);
});
function paint(f) { $('mailer').hidden = !f.mailer; }
