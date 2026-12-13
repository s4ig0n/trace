# trace: Devpost submission

**Track:** Safety & Accessibility

**Tagline:** A private, local-first evidence workspace for people documenting online harassment and technology-facilitated abuse.

**Live demo:** https://trace-henna-beta.vercel.app/
**Source code:** https://github.com/s4ig0n/trace

---

## What problem are you trying to solve?

Women and girls are disproportionately targeted by online harassment, stalking, threats, impersonation and image-based abuse. When it happens, the person being targeted is usually the one left to collect the evidence: screenshots spread across a camera roll, messages that may be deleted, and a sequence of events they have to reconstruct from memory. When they finally go to the police, a platform, a school or a lawyer, the material is often disorganized, missing context, or full of private details they never meant to share.

## Why is this problem important?

Good documentation is often what decides whether a report is taken seriously, whether content is removed, or whether a protective order is granted. But the usual tools, like cloud drives, notes apps and chat threads, were not designed for sensitive evidence. They can upload files to third parties, mix original files with edits, and make it hard to show that a file has not changed since it was saved. Survivors should not have to trade their privacy for a usable record.

## How does your solution work?

trace runs entirely in the browser, with no account, no analytics and no cloud database.

1. **Create a case** and import images, video, audio or PDFs.
2. **Preserve originals.** Each file is stored unchanged on the device (IndexedDB), and a SHA-256 fingerprint is recorded so later changes can be detected.
3. **Add context** such as the source, the date first seen, the account involved and private notes. This context is kept separate from the file itself.
4. **Review authenticity signals.** trace reads safe EXIF/XMP fields (GPS disabled), flags inconsistencies such as editing software or impossible timestamps, and offers an on-device error level analysis view. Each is labeled as a prompt for review, never a verdict.
5. **Build a timeline** of what happened, in your own words, linked to the evidence.
6. **Redact** faces, names or addresses on image working copies, without ever touching the original.
7. **Export** a PDF report with embedded image exhibits and a signable U.S. declaration template for authenticating electronic records, plus a ZIP package with a `manifest.json` of freshly calculated hashes. Private notes are excluded by default, so the user decides exactly what leaves the device.

After the first visit it also works offline as an installable PWA. trace deliberately never claims to "verify truth". It records integrity, not intent or authenticity.

## What technologies did you use?

- React 19 + TypeScript, built with Vite
- IndexedDB (via `idb`) for on-device storage of original files as Blobs
- Web Crypto API for SHA-256 hashing
- `exifr` for limited local metadata reading
- `pdf-lib` and `JSZip` for in-browser report and package generation
- HTML canvas for image redaction
- `vite-plugin-pwa` / Workbox for offline support
- Vitest, Testing Library and fake-indexeddb for automated tests
- Deployed on Vercel

**Acknowledgement:** trace was built with the assistance of Claude Code and Codex, under human direction. Open-source libraries are listed above and in the repository README.

## What challenges did you face?

- **Privacy without a backend.** Every feature (hashing, metadata parsing, PDF and ZIP generation) had to run on the user's device so that evidence is never uploaded.
- **Keeping originals untouched.** We had to design the data model so that notes, redactions and working copies are always stored separately from the original file and can never overwrite it.
- **Hashing large files.** Web Crypto has no streaming SHA-256, so we read files in chunks to keep the UI responsive, and documented the memory limits for very large videos.
- **Being honest about limits.** We had to word the interface carefully so it never implies that a hash or metadata proves who created something, or that it is true.

- **Catching a redaction leak.** While preparing the demo we found that the report could fall back to the unredacted image after moving between steps. We fixed it so redacted copies are loaded for every exhibit and the newest one is used.

## What would you improve or add in the future?

- Location-aware links to local support services, hotlines and legal aid
- Encrypted portable backups and optional cross-device sync
- Full C2PA content-credential validation
- Redaction for PDFs, video and audio
- Streaming hashes for very large files
- Independent security and accessibility audits, and testing with advocates and survivors
