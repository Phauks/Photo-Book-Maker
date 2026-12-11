"""The preflight must pass a correct file and catch each kind of mistake Lulu rejects."""
import sys
from pathlib import Path

import fitz
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import lulu  # noqa: E402
import verify_lulu  # noqa: E402

FONT = Path("C:/Windows/Fonts/arial.ttf")
IN = 72


def pixmap(px, alpha=False):
    pm = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, px, px), alpha)
    pm.clear_with(200)
    return pm


def make_interior(path, pages=24, size=(lulu.PAGE_W, lulu.PAGE_H), ppi=300, text_at=None,
                  embed=True, alpha=False):
    doc = fitz.open()
    for n in range(1, pages + 1):
        page = doc.new_page(width=size[0] * IN, height=size[1] * IN)
        page.insert_image(fitz.Rect(2 * IN, 2 * IN, 3 * IN, 3 * IN), pixmap=pixmap(ppi, alpha))
        x, y = text_at or (lulu.page_safe_box(n, pages)[0] + 0.2, 4)
        if embed:
            page.insert_font(fontname="F0", fontfile=str(FONT))
            page.insert_text((x * IN, y * IN), "Hello", fontname="F0", fontsize=10)
        else:
            page.insert_text((x * IN, y * IN), "Hello", fontname="helv", fontsize=10)
    doc.save(path)
    return path


def make_cover(path, pages=24, width=None, text_x=None):
    w, h = lulu.cover_size(pages)
    doc = fitz.open()
    page = doc.new_page(width=(width or w) * IN, height=h * IN)
    page.insert_image(fitz.Rect(13 * IN, 2 * IN, 14 * IN, 3 * IN), pixmap=pixmap(300))
    page.insert_font(fontname="F0", fontfile=str(FONT))
    page.insert_text(((text_x or 14) * IN, 5 * IN), "Title", fontname="F0", fontsize=20)
    doc.save(path)
    return path


def problems(r):
    return r["interior"]["problems"] + r["cover"]["problems"]


def test_good_files_pass(tmp_path):
    r = verify_lulu.verify(make_interior(tmp_path / "i.pdf"), make_cover(tmp_path / "c.pdf"))
    assert problems(r) == []
    assert r["ok"]


@pytest.mark.parametrize("kwargs,expect", [
    ({"size": (11, 8.5)}, "needs 11.25 x 8.75"),            # forgot the bleed
    ({"ppi": 150}, "150 PPI"),                               # photo too low resolution
    ({"ppi": 900}, "900 PPI"),                               # over Lulu's 600 PPI limit
    ({"embed": False}, "not embedded"),                      # base-14 font, not embedded
    ({"alpha": True}, "transparency"),                       # image with alpha channel
    ({"text_at": (0.3, 4)}, "outside the safety margin"),    # text in the margin
    ({"pages": 70, "text_at": (0.7, 4)}, "Interior page 1: text"),  # 61+ pages: gutter is 0.625 in + bleed
    ({"pages": 20}, "hardcover needs 24"),                   # too short for hardcover
])
def test_interior_mistakes_are_caught(tmp_path, kwargs, expect):
    pages = kwargs.get("pages", 24)
    r = verify_lulu.verify(make_interior(tmp_path / "i.pdf", **kwargs),
                           make_cover(tmp_path / "c.pdf", pages=max(pages, 24)))
    assert not r["ok"]
    assert any(expect in p for p in problems(r)), problems(r)


def test_cover_with_wrong_spine_is_caught(tmp_path):
    # 24 pages needs a 0.25 in spine (24.0 in wide); a 0.5 in spine cover is wrong
    r = verify_lulu.verify(make_interior(tmp_path / "i.pdf"), make_cover(tmp_path / "c.pdf", width=24.25))
    assert any("needs 24.000" in p for p in r["cover"]["problems"]), r["cover"]["problems"]


def test_cover_text_over_spine_hinge_is_caught(tmp_path):
    r = verify_lulu.verify(make_interior(tmp_path / "i.pdf"), make_cover(tmp_path / "c.pdf", text_x=11.3))
    assert any("outside the safety margin" in p for p in r["cover"]["problems"])
