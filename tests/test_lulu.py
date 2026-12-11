import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import lulu  # noqa: E402


def test_interior_page_is_trim_plus_bleed():
    assert (lulu.PAGE_W, lulu.PAGE_H) == (11.25, 8.75)


@pytest.mark.parametrize("pages,spine", [(24, 0.25), (84, 0.25), (85, 0.5), (140, 0.5), (141, 0.625),
                                         (194, 0.688), (222, 0.75), (360, 1.063)])
def test_spine_table(pages, spine):
    assert lulu.spine_width(pages) == spine


def test_spine_rejects_too_few_pages():
    with pytest.raises(ValueError):
        lulu.spine_width(23)


def test_cover_matches_lulu_template():
    # Lulu's downloaded hardcover template is 24 x 10.25 in with a 0.25 in spine (24-84 pages)
    assert lulu.cover_size(40) == (24.0, 10.25)
    z = lulu.cover_zones(40)
    assert z["back_safe"] == (1.25, 1.25, 10.0, 7.75)
    assert z["front_safe"] == pytest.approx((12.75, 1.25, 10.0, 7.75))
    assert z["spine"] == (11.875, 0, 0.25, 10.25)


def test_cover_grows_with_spine():
    w, h = lulu.cover_size(120)
    assert (w, h) == (24.25, 10.25)
    z = lulu.cover_zones(120)
    assert z["front_safe"][0] + z["front_safe"][2] == pytest.approx(w - 1.25)


@pytest.mark.parametrize("pages,margin", [(40, 0.5), (61, 0.625), (150, 0.625), (151, 1.0)])
def test_gutter(pages, margin):
    assert lulu.inside_margin(pages) == margin


def test_safe_box_puts_gutter_on_binding_side():
    # page 1 is right-hand: binding on its left
    left, top, w, h = lulu.page_safe_box(1, 120)
    assert left == pytest.approx(0.125 + 0.625)
    assert left + w == pytest.approx(11.25 - 0.125 - 0.5)
    left2, _, w2, _ = lulu.page_safe_box(2, 120)
    assert left2 == pytest.approx(0.125 + 0.5)
    assert left2 + w2 == pytest.approx(11.25 - 0.125 - 0.625)


def test_paperback_cover_matches_lulu_template():
    # Lulu's paperback template is 22.382 x 8.75 in: two 11 in panels, 0.125 in bleed, a 32-page spine
    assert lulu.cover_size(32, "paperback") == (22.382, 8.75)
    z = lulu.cover_zones(32, "paperback")
    assert z["back_safe"] == pytest.approx((0.625, 0.625, 10.0, 7.5))
    assert z["front_safe"] == pytest.approx((11.757, 0.625, 10.0, 7.5))


@pytest.mark.parametrize("pages,spine", [(32, 0.132), (114, 0.317), (444, 1.06)])
def test_paperback_spine_formula(pages, spine):
    assert lulu.spine_width(pages, "paperback") == spine


def test_paperback_needs_32_pages():
    with pytest.raises(ValueError):
        lulu.spine_width(31, "paperback")
