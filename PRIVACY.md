# Privacy policy: Browser Tools for S/4HANA

*Last updated: 29 December 2026*

Browser Tools for S/4HANA (also published as "SAP Browser Tools") is a browser extension that works
inside SAP S/4HANA Cloud tabs where the user is already signed in. This page explains what it reads,
where that goes, and what it keeps.

## Summary

The extension does not send any data to the developer or to any third party. It has no server, no
analytics and no advertising. Everything it reads stays on the user's own PC, in the user's own SAP
system, or in the user's own Outlook mailbox.

## What it reads and why

| Data | Where it comes from | What it is used for |
|---|---|---|
| Windows user name and computer name | The optional helper program on the same PC (`127.0.0.1`) | Written into an empty reference field of the SAP document the user saves ("who saved"), only when the User ID stamp feature is on |
| Scanned pages | The helper program on the same PC | Attached to the SAP document through SAP's own upload, only when the user clicks Upload with the Scanner feature on |
| Billing document PDFs, document numbers and types, customer names and email addresses | The user's SAP system, through the user's own signed-in session | Saved to the user's Downloads folder and attached to a draft email in the user's own Outlook on the web, only when the user asks for it |
| Customer return item fields | The SAP page open on the screen | Blank fields are filled in the open form when the user clicks Fill return items; the user saves |
| A scan token | The helper program on the same PC | Lets the extension use the helper; kept in memory only |

## What it stores

- The on/off switches for each feature, in the browser's extension storage.
- The PDFs of the last download, in the browser's extension storage on the PC, until the next download
  replaces them. They are used only to attach them to the email draft.

Nothing is stored anywhere else, and nothing is shared or sold.

## What it does not do

- It never sends an email: it only opens a draft for the user to check and send.
- It never saves, posts or releases anything in SAP by itself.
- It does not read other websites. It runs only on S/4HANA Cloud pages, Outlook on the web and the
  local helper.

## Contact

Questions: open an issue at https://github.com/geethgunathilaka/sap-browser-tools/issues
