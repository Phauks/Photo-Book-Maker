"""Export the book as Lulu-ready PDFs, then run the preflight checks.

  python export.py "<book name>" [interior|cover]   (starts its own server if the designer isn't running)

Output goes to  projects/<book>/Lulu Upload/ :  <title>-interior.pdf, <title>-cover.pdf, preflight-report.txt

How it stays inside Lulu's rules:
  * every photo is cropped server-side to exactly what shows on the page and resampled to 300 PPI,
    so the PDF never contains hidden pixels or images outside the 300-600 PPI window
  * the darkening behind white captions is baked into the photo pixels (no transparency in the PDF)
  * fonts are local files that Chromium embeds as subsets
"""
import io
import json
import math
import random
import re
import socket
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib.parse import quote

from PIL import Image

import lulu
import projects
import verify_lulu
from projects import Project

Image.MAX_IMAGE_PIXELS = None


def scrim(img: Image.Image) -> Image.Image:
    """Same gradient as .scrim in book.css: 50% black at the bottom, 18% at 26% height, 0 by 45%."""
    w, h = img.size
    stops = [(0.0, 0.5), (0.26, 0.18), (0.45, 0.0)]
    col = Image.new("L", (1, h))
    for y in range(h):
        f = 1 - (y + 0.5) / h  # distance from the bottom, 0..1
        a = 0.0
        for (f0, a0), (f1, a1) in zip(stops, stops[1:]):
            if f0 <= f <= f1:
                a = a0 + (a1 - a0) * (f - f0) / (f1 - f0)
        col.putpixel((0, y), round(a * 255))
    return Image.composite(Image.new("RGB", (w, h)), img, col.resize((w, h)))


# JPEG qualities to choose from, best first. The export uses the best one that keeps the PDF under
# Lulu's upload limit; 92 for a typical book, lower only for books with many large photos.
QUALITIES = (92, 90, 88, 86, 84, 82, 80, 78, 76, 74, 72, 70)


def image_budget(doc: str) -> int:
    """Bytes of photos that fit in Lulu's upload limit for this file. The photos are nearly the whole PDF
    (they're embedded as-is); leave room for the text, fonts and PDF structure."""
    return int(lulu.MAX_UPLOAD_MB[doc] * 0.92 * 1_000_000)


def crop_path(proj: Project, job: dict, quality: int) -> Path:
    return proj.cache / f"{job['key']}-q{quality}.jpg"


def render_crop(proj: Project, job: dict, quality: int = QUALITIES[0]) -> Path:
    out = crop_path(proj, job, quality)
    if out.exists():
        return out
    img = crop_image(proj, job)
    tmp = out.with_suffix(".tmp")
    img.save(tmp, "JPEG", quality=quality, dpi=(lulu.TARGET_PPI, lulu.TARGET_PPI), optimize=True)
    tmp.replace(out)
    for old in [proj.cache / f"{job['key']}.jpg", *proj.cache.glob(f"{job['key']}-q*.jpg")]:  # keep one version per crop
        if old != out:
            old.unlink(missing_ok=True)
    return out


def jpeg_size(img: Image.Image, quality: int) -> int:
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=quality, dpi=(lulu.TARGET_PPI, lulu.TARGET_PPI), optimize=True)
    return buf.tell()


def pick_quality(proj: Project, jobs: list, budget: int, limit_mb: int, log=print) -> int:
    """Best quality whose estimated total fits the budget, from a sample of the crops."""
    unique = list({j["key"]: j for j in jobs}.values())
    if not unique:
        return QUALITIES[0]
    sample = random.Random(0).sample(unique, min(30, len(unique)))
    with ThreadPoolExecutor(max_workers=6) as pool:
        sizes = list(pool.map(lambda j: [jpeg_size(im, q) for im in [crop_image(proj, j)] for q in QUALITIES], sample))
    # JPEG size grows with pixel count, so scale by area: a sample heavy in full-page photos
    # would otherwise overestimate (measured: within ~5% this way, ~35% high counting photos)
    pixels = lambda j: math.ceil(j["w"] * lulu.TARGET_PPI) * math.ceil(j["h"] * lulu.TARGET_PPI)
    scale = sum(map(pixels, unique)) / sum(map(pixels, sample))
    for i, q in enumerate(QUALITIES):
        estimate = sum(row[i] for row in sizes) * scale
        if estimate <= budget * 0.97:  # small margin; the real total is checked afterwards
            log(f"Photos: JPEG quality {q} (about {estimate / 1e6:.0f} MB of photos; Lulu's limit for this file is {limit_mb} MB)")
            return q
    log(f"Photos: JPEG quality {QUALITIES[-1]} (the lowest allowed); the file may still be over {limit_mb} MB")
    return QUALITIES[-1]


def crop_image(proj: Project, job: dict) -> Image.Image:
    src = Image.open(proj.masters / f"{job['photo']}.jpg").convert("RGB")
    if job.get("flip"):
        src = src.transpose(Image.Transpose.FLIP_LEFT_RIGHT)  # same as the scaleX(-1) preview
    iw, ih = src.size
    sw, sh, c = job["w"], job["h"], job["crop"]
    k = max(sw / iw, sh / ih) * c["z"]           # inches per source pixel (same math as Book.cropGeom)
    ox, oy = (sw - iw * k) * c["x"], (sh - ih * k) * c["y"]
    left, top = -ox / k, -oy / k
    box = (max(0, left), max(0, top), min(iw, left + sw / k), min(ih, top + sh / k))
    px = (math.ceil(sw * lulu.TARGET_PPI), math.ceil(sh * lulu.TARGET_PPI))
    img = src.crop(tuple(round(v) for v in box)).resize(px, Image.LANCZOS)
    if job["overlay"]:
        img = scrim(img)
    return img


def safe_name(title: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "-", title).strip("-") or "Book"


def server_url() -> str:
    from server import PORT, serve
    with socket.socket() as s:
        if s.connect_ex(("127.0.0.1", PORT)) != 0:
            threading.Thread(target=serve, kwargs={"open_browser": False}, daemon=True).start()
    return f"http://127.0.0.1:{PORT}"


class Steps:
    """The export's checklist. `steps` is shared with the designer (via server.py), which shows
    a tick, a spinner or a circle per step, a timer for the running one and a bar for photo prep."""

    def __init__(self, ids_labels, log, timings: Path):
        self.timings = timings  # how long each step took last time, so the designer can say what to expect
        try:
            before = json.loads(timings.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            before = {}
        self.log = log
        self.steps = [{"id": i, "label": label, "state": "todo", "expect": before.get(i)} for i, label in ids_labels]

    def get(self, sid):
        return next(s for s in self.steps if s["id"] == sid)

    def start(self, sid, label=None, total=None):
        s = self.get(sid)
        s.update(state="running", started=time.time(), done=0, total=total)
        if label:
            s["label"] = label
        self.log(s["label"] + "…")
        return s

    def finish(self, sid):
        s = self.get(sid)
        s.update(state="done", ended=time.time())

    def fail(self):
        for s in self.steps:
            if s["state"] == "running":
                s.update(state="failed", ended=time.time())

    def save_timings(self):
        times = {s["id"]: round(s["ended"] - s["started"], 1) for s in self.steps if s["state"] == "done"}
        self.timings.write_text(json.dumps(times, indent=1), encoding="utf-8")


def run(proj: Project, base_url: str | None = None, log=print, steps_out: list | None = None,
        docs: tuple = ("interior", "cover")) -> dict:
    """Write the PDFs named in docs (both by default; one to redo just the cover or just the interior)."""
    from playwright.sync_api import sync_playwright
    base_url = base_url or server_url()
    project = json.loads(proj.project_json.read_text(encoding="utf-8"))
    binding = project["book"].get("binding") or "hardcover"
    # paperback files get their own names so they never overwrite the hardcover ones
    name = safe_name(project["book"]["title"]) + ("-paperback" if binding == "paperback" else "")
    out = proj.output
    out.mkdir(parents=True, exist_ok=True)
    proj.cache.mkdir(parents=True, exist_ok=True)
    files = {"interior": out / f"{name}-interior.pdf", "cover": out / f"{name}-cover.pdf"}
    print_url = f"{base_url}/app/print.html?project={quote(proj.name)}"
    total = None
    st = Steps([("browser", "Starting the PDF engine")] + [
        (f"{step}-{doc}", label.format(doc=doc, file=files[doc].name))
        for doc in docs
        for step, label in (("layout", "Laying out the {doc}"),
                            ("photos", "Preparing the {doc} photos at full print resolution"),
                            ("load", "Placing the full-resolution photos on the pages"),
                            ("write", "Writing {file}"))
    ] + [("check", "Checking " + ("both files" if len(docs) == 2 else f"the {docs[0]}") + " against Lulu’s requirements")], log, proj.cache / "timings.json")
    if steps_out is not None:
        steps_out[:] = st.steps  # the designer polls this list while we work

    try:
        with sync_playwright() as pw:
            st.start("browser")
            browser = pw.chromium.launch()
            page = browser.new_page()
            st.finish("browser")
            for doc in docs:
                st.start(f"layout-{doc}")
                page.goto(f"{print_url}&doc={doc}&mode=measure")
                page.wait_for_function("window.__ready === true", timeout=180_000)
                jobs = page.evaluate("window.__result.jobs")
                total = page.evaluate("window.__result.total")
                if doc == "interior":
                    st.get("layout-interior")["label"] = f"Laying out the interior ({total} pages)"
                st.finish(f"layout-{doc}")

                s = st.start(f"photos-{doc}", total=len(jobs))
                budget = image_budget(doc)
                quality = pick_quality(proj, jobs, budget, lulu.MAX_UPLOAD_MB[doc], log=log)
                while True:
                    s["done"] = 0
                    with ThreadPoolExecutor(max_workers=6) as pool:
                        for _ in as_completed([pool.submit(render_crop, proj, j, quality) for j in jobs]):
                            s["done"] += 1
                    used = sum(crop_path(proj, j, quality).stat().st_size for j in {j["key"]: j for j in jobs}.values())
                    lower = [q for q in QUALITIES if q < quality]
                    if used <= budget or not lower:
                        break
                    log(f"Photos came to {used / 1e6:.0f} MB, over the budget; trying JPEG quality {lower[0]}")
                    quality = lower[0]
                st.finish(f"photos-{doc}")

                st.start(f"load-{doc}")
                page.goto(f"{print_url}&doc={doc}&mode=final&q={quality}")
                page.wait_for_function("window.__ready === true", timeout=300_000)
                broken = page.evaluate("window.__result.broken")
                if broken:
                    raise RuntimeError(f"{len(broken)} images failed to load, e.g. {broken[0]}")
                st.finish(f"load-{doc}")

                st.start(f"write-{doc}")
                page.pdf(path=str(files[doc]), prefer_css_page_size=True, print_background=True,
                         margin={"top": "0", "right": "0", "bottom": "0", "left": "0"})
                st.finish(f"write-{doc}")
            browser.close()

        st.start("check")
        report = verify_lulu.verify(files["interior"] if "interior" in docs else None,
                                    files["cover"] if "cover" in docs else None, binding, pages=total)
        st.finish("check")
    except Exception:
        st.fail()
        raise
    st.save_timings()
    text = verify_lulu.format_report(report)
    (out / "preflight-report.txt").write_text(text, encoding="utf-8")
    log(text)
    return {"ok": report["ok"], "pages": total, "spine": lulu.spine_width(total, binding),
            "binding": binding, "bindingLabel": lulu.BINDINGS[binding]["label"],
            "docs": list(docs), "files": {k: str(v) for k, v in files.items() if k in docs}, "report": report}


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    # python export.py "<book name>" [interior|cover]  (both when left out)
    args = sys.argv[1:]
    docs = tuple(a for a in args if a in ("interior", "cover")) or ("interior", "cover")
    result = run(projects.from_args([a for a in args if a not in ("interior", "cover")]), docs=docs)
    sys.exit(0 if result["ok"] else 1)
