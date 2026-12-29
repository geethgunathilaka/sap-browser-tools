# SAP Browser Tools

A Chrome/Edge extension plus a small Windows helper that make everyday work in SAP S/4HANA Cloud faster.
It runs **outside SAP**: nothing is installed or configured in SAP, and the tool has no SAP user,
password or connection of its own. It only works inside a browser tab where the user is already signed
in to SAP, so it can only see and do what that user's own SAP authorisations allow.

<img src="docs/popup.png" alt="The extension popup: feature switches for the scanner, user ID stamp and billing PDF mailer, and the Download ticked documents button" width="420">

## Features (each can be switched on or off in the popup)

1. **Scanner**: clicking **Upload** in an SAP Attachments section or dialog starts the scanner (through
   [NAPS2](https://www.naps2.com/)) and attaches the scanned PDF through SAP's normal upload.
2. **User ID stamp**: on **Save**, an empty reference field is filled with
   `windows-user|computer|yyMMddHHmm`, so documents saved under a shared SAP user can still be traced to
   a person and a PC. Fields that already hold a value are left alone.
3. **Return filler**: in *Manage Customer Returns*, with a return in Edit mode on the Items tab, a
   **Fill return items** button fills only the blank item fields (return reason, follow-up activity,
   refund, product received, storage location, inspection code). The Inspection Code follows the item's
   Storage Location, and changing the Location while editing updates it. It never changes Batch and never
   saves, releases or posts. The values are company-specific: edit the `VALUES` list and
   `INSPECTION_BY_LOCATION` at the top of `extension/filler.js` for your own SAP setup.
4. **Billing PDF mailer**: in *Manage Billing Documents*, tick invoices or credit notes and press
   **Download ticked documents**. The PDFs (the same ones as *Output > Open File*) are saved to one folder
   in Downloads, named by document number. **Open email with PDFs attached** then opens an Outlook on the
   web draft with the PDFs attached. The subject shows the customer and document type, and To is the
   payer's email from SAP. If the ticked documents belong to more than one customer, To is left empty.
   The draft is never sent automatically. This feature only reads from SAP.

## Parts

| Path | What it is |
|---|---|
| `extension/` | Manifest V3 extension: popup with the switches, the page script, the return filler (`filler.js`) and the mailer |
| `sap_scan_upload.user.js` | The page script (scanner + stamp). Also works as a Tampermonkey userscript |
| `helper/helper.ps1` | Local helper on `127.0.0.1:8765` (PowerShell): runs NAPS2, reports the Windows user and computer |
| `install.ps1` | Per-user installer: NAPS2, helper, start at sign-in, restart check, extension folder |
| `build.ps1` | Packs everything into one `dist\Install-SapScan.cmd` |
| `tools/build-store.mjs` | Builds the Chrome Web Store package `dist/store/browser-tools-<version>.zip` |
| `tools/cws-publish.mjs`, `.github/workflows/publish.yml` | Upload a new version to the Chrome Web Store automatically |
| `store/listing.md`, `PRIVACY.md` | Store listing text and the privacy policy |

## Install on a PC

1. Run `install.ps1` as the signed-in user (not "Run as administrator"):
   `powershell -ExecutionPolicy Bypass -File .\install.ps1`
   It installs NAPS2 if missing, copies the helper to `%LOCALAPPDATA%\SapScanHelper`, creates a random
   token, and registers a task that starts the helper at sign-in and restarts it within 5 minutes if it
   stops (started through `wscript`, so no window appears).
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick
   `%LOCALAPPDATA%\SapScanHelper\extension`. Do not load this repository's `extension/` folder directly:
   it lacks the page script, which the installer adds with the PC's token.
3. Refresh any open SAP tabs.

Check a PC at `http://127.0.0.1:8765/version`.

### From the Chrome Web Store instead

When the extension is published on the Chrome Web Store (name: *Browser Tools for S/4HANA*), run the
installer with the store item's ID. It then makes no unpacked folder, and the helper gives its scan
token only to that extension:

`powershell -ExecutionPolicy Bypass -File .\install.ps1 -StoreExtensionId <32-letter id>`

The store page opens; click **Add to Chrome**. Chrome updates the extension by itself. The helper is still
needed for the scanner and the user ID stamp; the return filler and the PDF mailer work without it.

## Publishing to the Chrome Web Store

1. `node tools/build-store.mjs` builds the package. Upload the first version by hand in the
   [Developer Dashboard](https://chrome.google.com/webstore/devconsole/) and fill the listing from
   `store/listing.md`. Choose **Unlisted** visibility.
2. For automatic uploads, create an OAuth client (Google Cloud: enable the *Chrome Web Store API*,
   OAuth consent screen *External* with yourself as a test user, client type *Web application*, redirect
   URI `https://developers.google.com/oauthplayground`). In the OAuth Playground, use your own client,
   authorise the scope `https://www.googleapis.com/auth/chromewebstore` with the account that owns the
   item, and exchange the code for a refresh token.
3. In this repository's *Settings > Secrets and variables > Actions*, add `CWS_CLIENT_ID`,
   `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`, `CWS_PUBLISHER_ID` (Dashboard > Account > Publisher
   settings) and `CWS_ITEM_ID` (the 32-letter ID of the item).
4. To release: raise `version` in `extension/manifest.json`, commit, then
   `git tag v<version> && git push origin v<version>`. The workflow builds the package, uploads it and
   submits it for review. Once Google approves it, Chrome updates every PC by itself.

## Auto-update (optional)

Off by default. To have every PC update itself from your own copy of this repository, set
`updateRepo` (`owner/repo`), `updatePath` and `updateBranch` in `install.ps1`, and give the installer a
read-only GitHub token. The helper then checks hourly and updates itself and the extension files.

## Security notes

- The helper listens on `127.0.0.1` only, and scans need the per-PC `X-Scan-Token`, so other web pages
  cannot start a scan.
- The store package contains no token. Its background asks the helper's `/token`, which answers only
  requests whose `Origin` is a browser extension (web pages cannot set that), and with
  `-StoreExtensionId` only that one extension. The token never enters the SAP page.
- The extension runs only on `*.s4hana.cloud.sap`, `*.s4hana.ondemand.com`, Outlook on the web and
  `127.0.0.1`.
- Never commit `scan-token.txt`, `updater-token.txt` or a built `dist\Install-SapScan.cmd`: the built
  installer contains the tokens. `.gitignore` excludes them.

## Limits

- Unpacked extensions need Developer mode, which company policy can block. The Chrome Web Store version
  avoids that; IT can also force-install it by its ID through Chrome policy.
- Every store update goes through Google's review, usually a few days.
- SAP screens change between releases. Field and button detection is by on-screen labels and may need
  adjusting for your system.
- The helper launcher uses VBScript, which Microsoft plans to remove from a future Windows version.

Author: Geeth Gunathilaka. Released under the MIT License (see `LICENSE`).
