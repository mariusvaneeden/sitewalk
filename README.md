# SiteWalk

Offline iPad web app for security site visits: PDF drawings, Apple Pencil markup,
security symbols, photo pins, findings, and a Word (.docx) report.

## Run / host
It is a static site (no server code). Host the folder on any HTTPS static host,
e.g. GitHub Pages. On the iPad open the URL in Safari → Share → Add to Home Screen.

After changing any file run `node tools/build-sw.mjs` so the offline cache updates.

## Using it
- Projects screen: New project → pick PDF drawings from Files.
- Fingers pan / pinch-zoom. Apple Pencil draws (Pen, Highlight, Eraser).
- Photo: tap Photo, tap the spot on the drawing → camera opens → photo is pinned there.
- Note: tap the drawing to drop a numbered pin; pick a category, write with Pencil or type.
- Symbol: pick from the palette (or the recent list) and tap to place. Select tool drags items.
- Findings: list of everything, filter by category, tap to jump to it.
- Report: builds a Word document with cover, summary, findings + photos, device count,
  and the marked-up drawings. Share → Save to Files / Mail / Word.
- ⋯ menu: project info, symbol size, defaults, back up project (.zip).
  Import a backup from the Projects screen.

Everything is stored on the device only. Back up projects you need to keep.
