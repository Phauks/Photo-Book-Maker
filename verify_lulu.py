"""Preflight: check an interior PDF and a cover PDF against Lulu's requirements.

  python verify_lulu.py interior.pdf cover.pdf [hardcover|paperback]

Checks (from the Lulu Book Creation Guide, "Interior/Cover File Specifications"):
  * page size: interior 11.25 x 8.75 in (trim + 0.125 in bleed); cover (23.75 + spine) x 10.25 in for
    hardcover, (22.25 + spine) x 8.75 in for paperback
  * page count: 24-800 interior pages (32+ for paperback); cover is a single page; spine matches the page count
  * every image is 300-600 PPI as placed
  * every font is embedded
  * no transparency (soft masks, partial opacity, blend modes)
  * all text sits inside the safety margin (and the gutter on the binding side)
  * no password/security, no annotations
"""
import re
import sys
from pathlib import Path

import fitz  # PyMuPDF

import lulu

PT = 72.0
SIZE_TOL = 0.01      # inches
PPI_TOL = 0.5        # rounding slack when an image is placed at fractional points
TEXT_TOL = 0.02      # inches


def _fonts(doc, page, problems, where):
    for xref, ext, ftype, basefont, *_ in page.get_fonts(full=True):
        if ext == "n/a" or ftype == "Type3":
            problems.append(f"{where}: font '{basefont}' is not embedded ({ftype})")


def _images(page, problems, where):
    worst = None
    for info in page.get_image_info(xrefs=True):
        x0, y0, x1, y1 = info["bbox"]
        w_in, h_in = (x1 - x0) / PT, (y1 - y0) / PT
        if w_in < 0.05 or h_in < 0.05:
            continue
        ppi = min(info["width"] / w_in, info["height"] / h_in)
        worst = ppi if worst is None else min(worst, ppi)
        if ppi < lulu.PPI_MIN - PPI_TOL or ppi > lulu.PPI_MAX + PPI_TOL:
            problems.append(f"{where}: image at {ppi:.0f} PPI (needs {lulu.PPI_MIN}-{lulu.PPI_MAX})")
    return worst


def _transparency(doc, problems, label):
    """Scan every PDF object for the things that make a file 'unflattened'."""
    found = set()
    for xref in range(1, doc.xref_length()):
        try:
            src = doc.xref_object(xref, compressed=False)
        except Exception:
            continue
        for key in ("ca", "CA"):
            for val in re.findall(rf"/{key}\s+([\d.]+)", src):
                if float(val) < 0.999:
                    found.add(f"partial opacity (/{key} {val})")
        if re.search(r"/SMask\s+\d+\s+0\s+R", src) or re.search(r"/SMask\s*<<", src):
            found.add("soft mask")
        bm = re.findall(r"/BM\s*/(\w+)", src)
        if any(b not in ("Normal", "Compatible") for b in bm):
            found.add("blend mode " + ",".join(sorted(set(bm))))
    problems += [f"{label}: transparency found: {f}" for f in sorted(found)]


def _text_outside(page, boxes, problems, where):
    """boxes: list of allowed (x, y, w, h) in inches; every text span must fit inside one of them."""
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            for span in line["spans"]:
                if not span["text"].strip():
                    continue
                x0, y0, x1, y1 = (v / PT for v in span["bbox"])
                # glyph boxes include line-height padding; shrink vertically to the font size
                pad = max(0.0, ((y1 - y0) - span["size"] / PT) / 2)
                y0, y1 = y0 + pad, y1 - pad
                if not any(bx - TEXT_TOL <= x0 and x1 <= bx + bw + TEXT_TOL and
                           by - TEXT_TOL <= y0 and y1 <= by + bh + TEXT_TOL for bx, by, bw, bh in boxes):
                    problems.append(f"{where}: text '{span['text'][:30]}' is outside the safety margin")


def _common(doc, problems, label):
    if doc.is_encrypted or doc.needs_pass:
        problems.append(f"{label}: file is password-protected")
    for i, page in enumerate(doc):
        if list(page.annots()) or page.first_link:
            problems.append(f"{label} page {i + 1}: contains links or annotations")


def verify_interior(path: Path, binding: str = "hardcover") -> dict:
    problems, notes = [], []
    doc = fitz.open(path)
    n = doc.page_count
    _common(doc, problems, "Interior")
    lo = lulu.BINDINGS[binding]["min_pages"]
    if not lo <= n <= lulu.MAX_PAGES:
        problems.append(f"Interior: {n} pages ({binding} needs {lo}-{lulu.MAX_PAGES})")
    _transparency(doc, problems, "Interior")
    worst = None
    for i, page in enumerate(doc):
        where = f"Interior page {i + 1}"
        w, h = page.rect.width / PT, page.rect.height / PT
        if abs(w - lulu.PAGE_W) > SIZE_TOL or abs(h - lulu.PAGE_H) > SIZE_TOL:
            problems.append(f"{where}: {w:.3f} x {h:.3f} in (needs {lulu.PAGE_W} x {lulu.PAGE_H})")
        _fonts(doc, page, problems, where)
        p = _images(page, problems, where)
        worst = p if worst is None or (p is not None and p < worst) else worst
        if n >= lulu.MIN_PAGES:
            _text_outside(page, [lulu.page_safe_box(i + 1, n)], problems, where)
    notes.append(f"{n} pages at {lulu.PAGE_W} x {lulu.PAGE_H} in; lowest image resolution "
                 f"{worst:.0f} PPI" if worst else f"{n} pages")
    if n % 2:
        notes.append("Odd page count: Lulu will add a blank page at the end")
    _file_size(path, problems, "Interior")
    return {"file": str(path), "pages": n, "problems": problems, "notes": notes,
            "size_mb": round(path.stat().st_size / 1e6, 1)}


def verify_cover(path: Path, interior_pages: int, binding: str = "hardcover") -> dict:
    problems, notes = [], []
    doc = fitz.open(path)
    _common(doc, problems, "Cover")
    if doc.page_count != 1:
        problems.append(f"Cover: {doc.page_count} pages (must be one spread page)")
    try:
        want_w, want_h = lulu.cover_size(interior_pages, binding)
        zones = lulu.cover_zones(interior_pages, binding)
        spine = lulu.spine_width(interior_pages, binding)
    except ValueError as e:
        problems.append(f"Cover: {e}")
        return {"file": str(path), "problems": problems, "notes": notes}
    page = doc[0]
    w, h = page.rect.width / PT, page.rect.height / PT
    if abs(w - want_w) > SIZE_TOL or abs(h - want_h) > SIZE_TOL:
        problems.append(f"Cover: {w:.3f} x {h:.3f} in (needs {want_w:.3f} x {want_h} in for "
                        f"{interior_pages} pages, spine {spine} in)")
    _fonts(doc, page, problems, "Cover")
    worst = _images(page, problems, "Cover")
    _transparency(doc, problems, "Cover")
    _text_outside(page, [zones["back_safe"], zones["front_safe"], zones["spine_safe"]], problems, "Cover")
    notes.append(f"{lulu.BINDINGS[binding]['label']}: {w:.3f} x {h:.3f} in, spine {spine} in for {interior_pages} pages"
                 + (f"; lowest image resolution {worst:.0f} PPI" if worst else ""))
    _file_size(path, problems, "Cover")
    return {"file": str(path), "problems": problems, "notes": notes,
            "size_mb": round(path.stat().st_size / 1e6, 1)}


def _file_size(path: Path, problems: list, where: str):
    mb, limit = path.stat().st_size / 1e6, lulu.MAX_UPLOAD_MB[where.lower()]
    if mb > limit:
        problems.append(f"{where}: file is {mb:.1f} MB; Lulu only accepts {where.lower()} files up to {limit} MB")


def verify(interior: Path | None, cover: Path | None, binding: str = "hardcover", pages: int | None = None) -> dict:
    """Check either file or both. Checking only the cover needs the interior page count (pages)."""
    out = {}
    if interior:
        out["interior"] = verify_interior(Path(interior), binding)
        pages = out["interior"]["pages"]
    if cover:
        out["cover"] = verify_cover(Path(cover), pages, binding)
    out["ok"] = not any(part["problems"] for part in out.values())
    return out


def format_report(r: dict) -> str:
    lines = ["LULU PREFLIGHT: " + ("PASS, ready to upload" if r["ok"] else "FAIL, fix the problems below"), ""]
    for label, part in (("Interior", r.get("interior")), ("Cover", r.get("cover"))):
        if part is None:
            continue
        lines.append(f"{label}: {Path(part['file']).name} ({part.get('size_mb', '?')} MB)")
        lines += [f"  - {n}" for n in part["notes"]]
        lines += [f"  ✗ {p}" for p in part["problems"][:50]]
        if len(part["problems"]) > 50:
            lines.append(f"  … and {len(part['problems']) - 50} more")
        if not part["problems"]:
            lines.append("  ✓ size, fonts, image resolution, transparency, safety margins all OK")
        lines.append("")
    if "interior" in r:
        lines.append("Upload the interior PDF as the book file" + (" and the cover PDF as the cover." if "cover" in r else "."))
    else:
        lines.append("Upload the cover PDF as the cover (use “Upload your cover” on Lulu).")
    return "\n".join(lines)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) not in (3, 4):
        sys.exit(__doc__)
    report = verify(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3] if len(sys.argv) == 4 else "hardcover")
    print(format_report(report))
    sys.exit(0 if report["ok"] else 1)
