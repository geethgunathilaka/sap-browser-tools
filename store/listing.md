# Chrome Web Store listing (copy into the Developer Dashboard)

Package: `dist/store/browser-tools-<version>.zip`, built by `node tools/build-store.mjs`.

## Store listing tab

**Name** (from the package): Browser Tools for S/4HANA

**Summary** (from the package, max 132 characters):
Scan into S/4HANA attachments, stamp who saved, fill return items and email billing PDFs. Each feature can be switched off.

**Description:**

Everyday helpers for SAP S/4HANA Cloud in Chrome. Each one can be switched on or off in the popup.

- Scanner: click Upload in an Attachments section and the page is scanned and attached as a PDF.
  Needs the free Windows helper from the GitHub page.
- User ID stamp: when a document is saved under a shared SAP user, an empty reference field gets
  Windows user | computer | time, so every save can be traced to a person and a PC. Needs the helper.
- Return filler: in Manage Customer Returns, one button fills the blank item fields. It never saves.
- Billing PDF mailer: tick invoices or credit notes in Manage Billing Documents, download all their PDFs
  at once, and open an Outlook on the web draft with the PDFs attached. It never sends the email.

The extension works only inside the browser tab where you are already signed in to SAP, so it can only
do what your own SAP user is allowed to do. It has no SAP login of its own and sends no data to anyone.

Setup and source code: https://github.com/geethgunathilaka/sap-browser-tools

Not affiliated with or endorsed by SAP SE. SAP and S/4HANA are trademarks of SAP SE.

**Category:** Workflow & Planning (Productivity)
**Language:** English

**Screenshots:** at least one, 1280x800 or 640x400 (PNG or JPEG). `docs/popup.png` can be placed on a
1280x800 canvas; a screenshot from SAP must not show real customer data.

**Small promo tile:** 440x280 (optional).

## Privacy practices tab

**Single purpose:**
Helps users of SAP S/4HANA Cloud with routine document work in their own signed-in session: scanning
attachments, recording who saved a document, filling return items, and emailing billing PDFs.

**Permission justifications:**

- `storage`, `unlimitedStorage`: keeps the feature switches and the downloaded PDFs until they are
  attached to the email draft (PDF batches can be larger than the default limit).
- `downloads`: saves the billing document PDFs to the user's Downloads folder.
- `tabs`: finds the open SAP tab and opens the Outlook draft tab.
- `scripting`: reads which billing documents are ticked in the SAP list and attaches the PDFs in the
  Outlook draft.
- `alarms`: a periodic check used only by the self-hosted (unpacked) version; does nothing in the store version.
- Host `https://*.s4hana.cloud.sap/*`, `https://*.s4hana.ondemand.com/*`: the SAP pages the features work on.
- Host `https://outlook.office.com/*`, `https://outlook.office365.com/*`, `https://outlook.cloud.microsoft/*`:
  attaching the PDFs to the draft email.
- Host `http://127.0.0.1/*`: the optional helper program on the same PC (scanner, Windows user name).

**Remote code:** No. All code is in the package.

**Data usage:** tick "Personally identifiable information" (the Windows user name is written into SAP
documents) and "Website content" (billing PDFs and customer email addresses are read from SAP). Certify
that the data is not sold, not used for unrelated purposes and not used for creditworthiness.

**Privacy policy URL:**
https://github.com/geethgunathilaka/sap-browser-tools/blob/main/PRIVACY.md

## Distribution tab

Visibility: **Unlisted** (only people with the link can find it). Regions: all, or only your countries.
