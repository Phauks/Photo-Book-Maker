# Photo Book Maker

A local, browser-based designer for printed photo books, with a one-click export to print-ready PDFs for
[Lulu](https://www.lulu.com). It targets an 11 × 8.5 in landscape book in Premium Color, as a hardcover
(casewrap) or paperback (perfect bound).

Everything runs on your own computer (the server only listens on `127.0.0.1`); photos never leave the machine.

## Quick start

1. Install the requirements (below).
2. Double-click **Open Book Designer.bat** (Windows), or run `python server.py`. Your browser opens the book list.
3. **Create book**, give it a name, and put its photos and videos in the folder that opens
   (`projects/<name>/photos/`).
4. Click **Open**. The first time, working copies of the photos are made (about a second per photo).
   The designer lays the photos out by date, one chapter per season, and saves as you go.
5. Click **Export for Lulu** when you're done.

## Several books

Each book is a self-contained folder under `projects/` (set `BOOK_PROJECTS` to keep them somewhere else):

```
projects/<book>/
  photos/        your originals (only read, never modified)
  imports/       copies of files dropped into the designer
  project.json   the book's layout, text and settings (snapshots in backups/)
  media.json     every photo/video with its size and date
  Lulu Upload/   the exported PDFs and preflight report
  masters/ previews/ thumbs/ proxies/ stills/ print-cache/   working copies (rebuildable)
```

The book list (`‹ Books` in the designer) shows every book with its cover; the last one opened is outlined.
Books never share files, so two books can contain photos with the same file name.
`projects/` is in `.gitignore`: your books stay out of the repository.

## Using the designer

- **Pages:** click a photo to edit its description, date and crop; drag photos to swap them (also from the
  tray); drag from the tray to add. Layouts include one big photo beside two or three stacked ones.
- **Book tab:** title, subtitle, dedication heading, closing message (always the last page), chapter names,
  cover photos, page style and binding.
- **Chapters:** photos are grouped by season (Winter runs December to February). Add a chapter for a date
  range (e.g. a trip) with `chapterRules` in `project.json`: `{ "title": "Summer trip", "from": "2025-07-01", "to": "2025-07-14" }`,
  or use "Start a new chapter here" on any page.
- **Dates** come from the camera, else the file name (`PXL_`/`IMG_`/`VID_yyyymmdd_hhmmss`), else the file.
  Undated photos (film scans, screenshots) appear under "Needs a date" in the tray.
- **Check spelling (top bar):** checks every caption, chapter title and quote, and the title, dedication,
  closing and back cover text, using the dictionary built into Windows (`winspell.py`, nothing to install).
- **Add files:** drop photos/videos anywhere on the window (or "Add files…" in the tray). On a photo it
  replaces that photo; on a page it adds to that page; anywhere else it's placed by date. Or put files in
  the book's photos folder ("Photos folder") and click **Rescan**.
- **Page style (Book tab):** plain white, soft tint, bubbles, or both, coloured by each chapter's season.
- **Back cover:** a grid of photos from the book (12 picked automatically); "Add to back cover" on any photo.
- **Videos tab:** scrub a video, then "Grab this frame". Frames come from the original video at full
  resolution and are placed by date.
- **Export for Lulu:** writes `<title>-interior.pdf` and `<title>-cover.pdf` to the book's `Lulu Upload/`
  folder, then runs the preflight and saves `preflight-report.txt`. Lulu accepts interior files up to 2 GB
  and covers up to 100 MB; the export uses JPEG quality 92 unless a file would go over (then the best
  quality down to 70 that fits). "Only the cover" / "Only the interior" redo one file.
- **Binding:** hardcover casewrap (default) or paperback perfect bound. The interior is the same; the
  paperback cover is 8.75 in tall with a thinner spine (pages / 444 + 0.06 in) and needs 32+ pages.
  Paperback files are named `<title>-paperback-…pdf`.

Upload on Lulu: the interior PDF as the book file; the cover PDF via "Upload your cover".

## Command line

```
python server.py [--no-browser]                       # the designer (BOOK_PORT to change port 8770)
python prepare.py "<book>"                            # build working copies for a book
python export.py "<book>" [interior|cover]            # export without opening the designer
python verify_lulu.py interior.pdf cover.pdf [hardcover|paperback]
python -m pytest tests
```

Leave out `"<book>"` to use the last book opened in the designer.

## Files

| | |
|---|---|
| `server.py` | local web server: the book list, each book's API and files |
| `projects.py` | where each book's files live |
| `prepare.py` | builds `masters/` (full-res upright JPEGs), `previews/`, `thumbs/`, `proxies/` (browser-playable video) and `media.json` |
| `app/book.js` | page layouts and rendering, shared by the designer and the export, so the screen matches print |
| `app/designer.js` | the designer UI; `app/projects.html` is the book list |
| `export.py` | crops every photo to exactly what shows at 304 PPI, bakes caption shading into the pixels, prints PDFs with headless Chromium |
| `verify_lulu.py` | preflight: page/cover size, spine, 300–600 PPI, embedded fonts, no transparency, text inside safety margins |
| `lulu.py` | Lulu specs (from Lulu's Book Creation Guide and US Letter Landscape templates) |
| `winspell.py` | Windows spell-check API via ctypes |
| `tests/` | spec tables, a known-good PDF plus one broken PDF per rule the preflight must catch, and book isolation |

## Requirements

- Python 3.10+ with `playwright`, `PyMuPDF`, `Pillow`, `imageio-ffmpeg` (and `pytest` for the tests):
  `pip install -r requirements.txt`, then `python -m playwright install chromium`
- [ImageMagick 7](https://imagemagick.org) (`magick` on the PATH), built with HEIC support for iPhone photos
- Windows for spell-check (everything else is cross-platform; the tests use Arial from `C:/Windows/Fonts`)

## Credits

Interface and book text use [Inter](https://github.com/rsms/inter) (SIL Open Font License, `app/fonts/OFL.txt`).
Lulu specifications are summarised from Lulu's public Book Creation Guide; templates are not redistributed here.
