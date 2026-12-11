"""Lulu print specs for an 11 x 8.5 in landscape book, as a casewrap hardcover or a perfect-bound paperback.

Sources (Lulu's free "US Letter Landscape" template pack and Book Creation Guide, from lulu.com):
  Book Creation Guide PDF (spine and gutter tables, file specifications)
  Cover Templates/Hardcover/ (24 x 10.25 in at 0.25 in spine)
  Cover Templates/Paperback/ (22.382 x 8.75 in at 32 pages)
All measurements are inches. The interior file is the same for both bindings.
"""

TRIM_W, TRIM_H = 11.0, 8.5
BLEED = 0.125
PAGE_W, PAGE_H = TRIM_W + 2 * BLEED, TRIM_H + 2 * BLEED  # 11.25 x 8.75 interior PDF page

SAFETY = 0.5             # minimum distance from trim to text/important content
MIN_PAGES, MAX_PAGES = 24, 800
PPI_MIN, PPI_MAX = 300, 600
TARGET_PPI = 304        # export resolution: headroom so browser pixel-snapping never drops below 300
MAX_UPLOAD_MB = {"interior": 2000, "cover": 100}  # Lulu's upload limits: 2 GB interior, 100 MB cover

# Hardcover casewrap cover, measured from Lulu's guides PNG (7200 x 3075 px at 300 dpi)
COVER_H = 10.25
COVER_WRAP = 0.625       # board wrap + bleed on the outer edges (top, bottom, left, right)
COVER_SAFE = 1.25        # safe area starts 1.25 in from the outer edges
COVER_HINGE = 0.4375     # hinge groove next to each side of the spine
COVER_SPINE_SAFE_GAP = 0.625  # back/front safe areas end 0.625 in from the spine edge
COVER_BASE_W = 23.75     # total width minus spine width

# Hardcover spine table (guide p.13): (max pages, spine inches)
SPINE_TABLE = [
    (23, None), (84, 0.25), (140, 0.5), (168, 0.625), (194, 0.688), (222, 0.75),
    (250, 0.813), (278, 0.875), (306, 0.938), (334, 1.0), (360, 1.063),
]

# Paperback perfect bound, measured from Lulu's guides PNG (6715 x 2625 px at 300 dpi):
# 0.125 in bleed all round, safety 0.5 in inside the trim, safe areas stop 0.5 in from the spine, no hinge.
# Spine (guide p.13): pages / 444 + 0.06 in; minimum 32 pages.
PAPERBACK_SPINE_PER_PAGE, PAPERBACK_SPINE_BASE = 1 / 444, 0.06

BINDINGS = {
    "hardcover": {"label": "Hardcover casewrap", "min_pages": MIN_PAGES, "cover_h": COVER_H, "cover_wrap": COVER_WRAP,
                  "cover_safe": COVER_SAFE, "cover_hinge": COVER_HINGE, "cover_spine_safe_gap": COVER_SPINE_SAFE_GAP,
                  "cover_base_w": COVER_BASE_W},
    "paperback": {"label": "Paperback perfect bound", "min_pages": 32, "cover_h": PAGE_H, "cover_wrap": BLEED,
                  "cover_safe": BLEED + SAFETY, "cover_hinge": 0.0, "cover_spine_safe_gap": SAFETY,
                  "cover_base_w": 2 * TRIM_W + 2 * BLEED},
}

# Gutter table (guide p.8): (max pages, total inside margin)
GUTTER_TABLE = [(60, 0.5), (150, 0.625), (400, 1.0), (600, 1.125), (10**9, 1.25)]


def spine_width(pages: int, binding: str = "hardcover") -> float:
    if binding == "paperback":
        if pages < BINDINGS["paperback"]["min_pages"]:
            raise ValueError(f"Paperback needs at least {BINDINGS['paperback']['min_pages']} pages (got {pages})")
        return round(pages * PAPERBACK_SPINE_PER_PAGE + PAPERBACK_SPINE_BASE, 3)
    for max_pages, width in SPINE_TABLE:
        if pages <= max_pages:
            if width is None:
                raise ValueError(f"Hardcover needs at least {MIN_PAGES} pages (got {pages})")
            return width
    raise ValueError(f"Spine table in the Lulu guide stops at 360 pages (got {pages}); "
                     "get the exact cover template from Lulu's pricing calculator")


def inside_margin(pages: int) -> float:
    for max_pages, margin in GUTTER_TABLE:
        if pages <= max_pages:
            return margin
    raise AssertionError("unreachable")


def cover_size(pages: int, binding: str = "hardcover") -> tuple[float, float]:
    b = BINDINGS[binding]
    return b["cover_base_w"] + spine_width(pages, binding), b["cover_h"]


def cover_zones(pages: int, binding: str = "hardcover") -> dict:
    """Rectangles (x, y, w, h) on the cover spread."""
    b = BINDINGS[binding]
    s = spine_width(pages, binding)
    w, h = cover_size(pages, binding)
    mid, safe, gap = w / 2, b["cover_safe"], b["cover_spine_safe_gap"]
    safe_h = h - 2 * safe
    return {
        "size": (w, h),
        "spine": (mid - s / 2, 0, s, h),
        "back_panel": (0, 0, mid - s / 2, h),
        "front_panel": (mid + s / 2, 0, mid - s / 2, h),
        "back_safe": (safe, safe, mid - s / 2 - gap - safe, safe_h),
        "front_safe": (mid + s / 2 + gap, safe, w - safe - (mid + s / 2 + gap), safe_h),
        "spine_safe": (mid - s / 2 + 0.0625, safe, max(s - 0.125, 0), safe_h),
    }


def page_safe_box(page_number: int, pages: int) -> tuple[float, float, float, float]:
    """Safe text area on an interior PDF page (bleed-box coordinates).
    Page 1 is a right-hand page, so odd pages have the binding on the left."""
    inner = inside_margin(pages)
    right_hand = page_number % 2 == 1
    left = BLEED + (inner if right_hand else SAFETY)
    right = BLEED + (SAFETY if right_hand else inner)
    return left, BLEED + SAFETY, PAGE_W - left - right, PAGE_H - 2 * (BLEED + SAFETY)


def specs_for_client(binding: str = "hardcover") -> dict:
    """The tables and constants app/book.js needs, as plain JSON (single source of truth)."""
    b = BINDINGS[binding]
    spec = {
        "binding": binding, "label": b["label"],
        "page": {"w": PAGE_W, "h": PAGE_H, "bleed": BLEED, "safety": SAFETY},
        "minPages": b["min_pages"],
        "gutterTable": GUTTER_TABLE[:-1] + [(10**6, GUTTER_TABLE[-1][1])],
        "spineTable": SPINE_TABLE,
        "coverBaseW": b["cover_base_w"], "coverH": b["cover_h"], "coverSafe": b["cover_safe"],
        "coverSpineSafeGap": b["cover_spine_safe_gap"], "coverWrap": b["cover_wrap"], "coverHinge": b["cover_hinge"],
        "ppi": {"min": PPI_MIN, "max": PPI_MAX, "target": TARGET_PPI},
    }
    if binding == "paperback":
        spec["spineFormula"] = {"perPage": PAPERBACK_SPINE_PER_PAGE, "base": PAPERBACK_SPINE_BASE}
    return spec
