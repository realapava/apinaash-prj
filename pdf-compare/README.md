# PDF Compare — 100% local

Compare two PDFs **entirely on your device**. No uploads, no cloud, no backups. Safe for documents containing personal identification information (PII).

## Privacy

- **All processing runs in your browser.** File contents are read locally and never sent to any server.
- **No telemetry or analytics** on your documents.
- **Libraries (PDF.js, diff-match-patch)** are loaded from a CDN once; only the library code is fetched. Your PDF bytes stay in memory on your machine.
- For maximum control, you can run the app offline and serve the libraries from a local copy (see below).

## What it does

- **Side-by-side view**: Renders both PDFs and lets you flip pages.
- **Text diff**: Extracts text from both PDFs and shows a highlighted diff (additions and deletions).
- **Diff report**: Summary (page counts, whether text is identical) and a full-document text diff. You can download the report as an HTML file (generated in the browser; no upload).

## How to run

1. **From a local web server** (recommended so the PDF.js worker loads correctly):
   ```bash
   npx --yes serve .
   ```
   Then open the URL shown (e.g. `http://localhost:3000`) in your browser.

2. **Or** open `index.html` directly in your browser. If the worker fails (e.g. in some browsers with `file://`), use the local server above.

## Fully offline (optional)

To avoid loading anything from the internet:

1. Download [PDF.js](https://mozilla.github.io/pdf.js/getting_started/#download) (legacy build or standard + worker).
2. Save `pdf.min.js` and `pdf.worker.min.js` next to `index.html`.
3. In `index.html`, change the script and worker URLs to the local files, e.g.:
   - `src="pdf.min.js"`
   - In `app.js`, set `workerSrc = 'pdf.worker.min.js'`.
4. Use a local copy of [diff_match_patch](https://github.com/google/diff-match-patch) and point the script tag to it.

Then serve the folder with `npx serve .` (or any static server) and use the app without network access.

## License

Use and modify as you like. PDF.js and diff-match-patch have their own licenses (Apache 2.0 and Apache 2.0 respectively).
