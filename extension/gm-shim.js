// Provides the few Tampermonkey functions the userscript uses, so the same script runs as an extension.
(() => {
  window.SAP_TOOLS_EXTENSION = true; // the background adds the scan token; no token is kept in the page
  window.GM_xmlhttpRequest = (o) => {
    chrome.runtime.sendMessage({
      type: 'gm-fetch', url: o.url, method: o.method || 'GET', headers: o.headers || {},
      timeout: o.timeout || 0, binary: o.responseType === 'arraybuffer'
    }, (res) => {
      if (chrome.runtime.lastError || !res) { o.onerror && o.onerror(new Error('network')); return; }
      if (res.error === 'timeout') { o.ontimeout && o.ontimeout(); return; }
      if (res.error) { o.onerror && o.onerror(new Error(res.error)); return; }
      const r = { status: res.status, responseText: res.text || '' };
      if (res.b64 !== undefined) {
        const bin = atob(res.b64), u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        r.response = u8.buffer;
      }
      o.onload && o.onload(r);
    });
  };
  window.GM_getValue = (k, d) => { const v = localStorage.getItem('sapscan:' + k); return v === null ? d : JSON.parse(v); };
  window.GM_setValue = (k, v) => localStorage.setItem('sapscan:' + k, JSON.stringify(v));
  window.GM_registerMenuCommand = () => {};
})();
