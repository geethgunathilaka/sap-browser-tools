// Adds a "Fill return items" button to Manage Customer Returns.
// Fills blank item fields only. Never changes Batch, never presses Save, Release or posting buttons.
(() => {
  // Switch from the extension popup (written on <html> by the page script): off = hide the button, no auto-fill.
  const enabled = () => document.documentElement.getAttribute('data-sap-tools-returns') !== 'off';
  const VALUES = [
    ['ReturnReason', 'MEX'],                  // EXPIRY
    ['CustRetItmFollowUpActivity', '0001'],   // Receive into Plant
    ['ReturnsRefundProcgMode', 'I'],          // Create Credit Memo
    ['ReturnsMaterialHasBeenReceived', true], // Product Received
    ['StorageLocation', '1103'],              // FG Trade Damage
    ['ReturnsRefundExtent', '100'],           // Refund Code: 100% Refund
  ];

  // Inspection Code follows the item's Storage Location (codes from SAP's Inspection Code list):
  // 1103 (FG Trade Damage) = Not OK (0002), 1139 = OK (0001). Other locations get Not OK (0002), as before.
  const INSPECTION_BY_LOCATION = { '1103': '0002', '1139': '0001' };
  async function inspectionFor(item, loc) { return INSPECTION_BY_LOCATION[loc] || '0002'; }

  const el = (tag, css, text) => {
    const n = document.createElement(tag);
    n.style.cssText = css;
    if (text) n.textContent = text;
    return n;
  };
  const BTN = 'font:bold 15px Arial;border:0;border-radius:8px;padding:12px 18px;cursor:pointer;';
  const root = el('div', 'position:fixed;right:16px;bottom:80px;z-index:2147483647;display:none;text-align:right;');
  const panel = el('div', 'display:none;background:#fff;color:#111;border:2px solid #0a6ed1;border-radius:10px;padding:14px;margin-bottom:8px;width:300px;max-height:50vh;overflow:auto;text-align:left;font:14px Arial;white-space:pre-line;box-shadow:0 4px 16px rgba(0,0,0,.4);');
  const main = el('button', BTN + 'background:#0a6ed1;color:#fff;', 'Fill return items');
  root.append(panel, main);
  document.body.append(root);

  let busy = false;
  const show = (text, buttons = []) => {
    panel.textContent = text;
    const row = el('div', 'margin-top:12px;display:flex;gap:8px;justify-content:flex-end;');
    buttons.forEach(([label, fn]) => {
      const b = el('button', BTN + 'background:#e5e5e5;color:#111;', label);
      b.onclick = fn;
      row.append(b);
    });
    panel.append(row);
    panel.style.display = 'block';
  };
  const close = () => { panel.style.display = 'none'; };

  const itemTable = () => {
    const Element = sap.ui.require('sap/ui/core/Element');
    return Element.registry.filter((c) => {
      try {
        return c.isA('sap.m.Table') && c.getDomRef().getClientRects().length > 0 &&
          c.getBinding('items').getPath() === '_Item';
      } catch (e) { return false; }
    })[0];
  };

  async function fill(table, orderNo) {
    busy = true;
    main.disabled = true;
    const failed = [];
    let filled = 0;
    try {
      const items = await table.getBinding('items').requestContexts(0, 1000);
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        show('Filling item ' + (i + 1) + ' of ' + items.length + '...\nPlease wait.');
        const no = await item.requestProperty('CustomerReturnItem');
        const batch = await item.requestProperty('Batch');
        try {
          let changed = false;
          for (const [field, value] of VALUES) {
            if (await item.requestProperty(field)) continue;
            await item.setProperty(field, value);
            changed = true;
          }
          if (!(await item.requestProperty('RetMatlInspResultCode'))) {
            const loc = await item.requestProperty('StorageLocation');
            try { await item.setProperty('RetMatlInspResultCode', await inspectionFor(item, loc)); changed = true; }
            catch (e) { failed.push('Item ' + no + ': Inspection left blank (' + e.message + ')'); }
          }
          if (changed) filled++;
          if ((await item.requestProperty('Batch')) !== batch) failed.push('Item ' + no + ': batch changed from ' + batch);
        } catch (e) {
          failed.push('Item ' + no + ': ' + e.message);
        }
      }
      show('PLEASE CHECK\n\nReturn ' + orderNo + '\nItems: ' + items.length + '\nFilled: ' + filled +
        (failed.length ? '\n\nProblems:\n' + failed.join('\n') : '') +
        '\n\nNothing has been saved or posted.', [['OK', close]]);
    } catch (e) {
      show('Stopped: ' + e.message + '\n\nNothing was saved or posted.', [['OK', close]]);
    }
    busy = false;
    main.disabled = false;
  }

  main.onclick = () => {
    if (busy) return;
    const table = window.sap && itemTable();
    if (!table) return show('1. Open your return\n2. Click Edit\n3. Click the Items tab\n4. Press this button again', [['OK', close]]);
    if (!table.getModel('ui')?.getProperty('/isEditable')) return show('Click Edit first, then press this button again.', [['OK', close]]);
    const orderNo = table.getBinding('items').getContext().getProperty('CustomerReturn');
    show('Return ' + orderNo + '\n\nBlank items will get:\nEXPIRY\nReceive into Plant\nCreate Credit Memo\nProduct Received\nFG Trade Damage (1103) if Location is blank\n100% Refund\nInspection by Location:\n  1103 = Not OK (0002)\n  1139 = OK (0001)\n\nUse for EXPIRY returns only.',
      [['Cancel', close], ['Fill', () => fill(table, orderNo)]]);
  };

  // While editing: when an item's Storage Location is changed to 1103 or 1139, set its Inspection.
  const seenLoc = new Map();
  setInterval(async () => {
    if (busy || !enabled() || !location.hash.startsWith('#CustomerReturn-manage') || !window.sap) return;
    let table;
    try { table = itemTable(); } catch (e) { return; }
    if (!table || !table.getModel('ui')?.getProperty('/isEditable')) { seenLoc.clear(); return; }
    for (const item of table.getBinding('items').getCurrentContexts() || []) {
      if (!item) continue;
      const loc = item.getProperty('StorageLocation') || '';
      const before = seenLoc.get(item.getPath());
      seenLoc.set(item.getPath(), loc);
      if (before === undefined || before === loc || (loc !== '1103' && loc !== '1139')) continue;
      try {
        const want = await inspectionFor(item, loc);
        if (item.getProperty('RetMatlInspResultCode') !== want) await item.setProperty('RetMatlInspResultCode', want);
      } catch (e) {
        show('Item ' + item.getProperty('CustomerReturnItem') + ': Location ' + loc + ' set, but Inspection was not changed (' + e.message + ').', [['OK', close]]);
      }
    }
  }, 1000);

  // Show the button only on the customer returns app.
  setInterval(() => {
    root.style.display = enabled() && location.hash.startsWith('#CustomerReturn-manage') ? 'block' : 'none';
  }, 1000);
})();
