"""Build working copies of a book's photos/videos and write its media.json.

  python prepare.py "<book name>"

Originals in projects/<book>/photos/ are only read, never modified. Files dropped into the designer
are copied to imports/ and processed the same way.
  masters/   full resolution, upright, sRGB JPEG (used for the print PDF)
  previews/  1600 px long edge (used by the designer)
  thumbs/    480 px long edge (photo tray)
  proxies/   720p H.264 copies of the videos so any browser can scrub them
Safe to re-run: existing files are skipped. The designer runs this for you ("Rescan photos").
"""
import json
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import projects
from projects import Project

IMAGE_EXT = {".jpg", ".jpeg", ".heic", ".heif", ".png", ".webp"}
VIDEO_EXT = {".mp4", ".mov"}

# Phones often record HDR (HLG/PQ); tonemap to normal SDR colour for proxies and stills
TONEMAP = ("zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,"
           "zscale=t=bt709:m=bt709:r=tv,format=yuv420p")
NAME_DATE = re.compile(r"(?:PXL|IMG|VID)_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})")


def ffmpeg():
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def run(cmd):
    subprocess.run(cmd, check=True, capture_output=True)


def media_id(path: Path, taken: set) -> str:
    base = re.sub(r"[^A-Za-z0-9_.-]", "_", path.stem)
    mid = base if base not in taken else f"{base}_{path.suffix[1:].lower()}"
    taken.add(mid)
    return mid


def exif(path: Path) -> dict:
    out = subprocess.run(
        ["magick", "identify", "-format",
         "%[EXIF:DateTimeOriginal]|%[EXIF:DateTime]", f"{path}[0]"],
        capture_output=True, text=True).stdout.strip()
    dto, dt = (out.split("|") + ["", ""])[:2]
    return {"dto": dto.strip(), "dt": dt.strip()}


def iso(exif_date: str) -> str | None:
    m = re.match(r"(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})", exif_date or "")
    return f"{m[1]}-{m[2]}-{m[3]}T{m[4]}:{m[5]}:{m[6]}" if m else None


def date_for(path: Path) -> dict:
    """Camera date, else a date in the file name (PXL_/IMG_/VID_yyyymmdd_hhmmss), else the file's EXIF date.
    Undated photos (e.g. film scans) get no date; set one in the designer."""
    e = exif(path) if path.suffix.lower() in IMAGE_EXT else {"dto": "", "dt": ""}
    if (d := iso(e["dto"])):
        return {"date": d, "precision": "day", "source": "camera"}
    if (m := NAME_DATE.search(path.stem)):
        return {"date": f"{m[1]}-{m[2]}-{m[3]}T{m[4]}:{m[5]}:{m[6]}", "precision": "day", "source": "filename"}
    if (d := iso(e["dt"])):
        return {"date": d, "precision": "day", "source": "file"}
    return {"date": None, "precision": "day", "source": "none"}


def size_of(path: Path) -> tuple[int, int]:
    w, h = subprocess.run(["magick", "identify", "-format", "%w %h", str(path)],
                          capture_output=True, text=True).stdout.split()
    return int(w), int(h)


def build_image(proj: Project, src: Path, mid: str) -> dict:
    master = proj.masters / f"{mid}.jpg"
    if not master.exists():
        run(["magick", f"{src}[0]", "-auto-orient", "-colorspace", "sRGB", "-background", "white", "-flatten",
             "-strip", "-quality", "95", str(master)])
    for folder, px, q in ((proj.previews, 1600, 82), (proj.thumbs, 480, 78)):
        out = folder / f"{mid}.jpg"
        if not out.exists():
            run(["magick", str(master), "-resize", f"{px}x{px}>", "-quality", str(q), str(out)])
    w, h = size_of(master)
    return {"id": mid, "kind": "photo", "original": src.name, "w": w, "h": h, **where(proj, src), **date_for(src)}


def build_video(proj: Project, src: Path, mid: str) -> dict:
    probe = subprocess.run([ffmpeg(), "-i", str(src)], capture_output=True, text=True).stderr
    hdr = "arib-std-b67" in probe or "smpte2084" in probe
    tm = TONEMAP + "," if hdr else ""
    proxy = proj.proxies / f"{mid}.mp4"
    if not proxy.exists():
        run([ffmpeg(), "-y", "-i", str(src), "-vf", tm + "scale=-2:720", "-c:v", "libx264", "-preset", "veryfast",
             "-crf", "24", "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart", str(proxy)])
    poster = proj.thumbs / f"{mid}.jpg"
    if not poster.exists():
        run([ffmpeg(), "-y", "-ss", "1", "-i", str(src), "-frames:v", "1", "-vf", tm + "scale=480:-2", str(poster)])
    dur = re.search(r"Duration: (\d+):(\d+):([\d.]+)", probe)
    seconds = int(dur[1]) * 3600 + int(dur[2]) * 60 + float(dur[3]) if dur else 0
    return {"id": mid, "kind": "video", "original": src.name, "duration": seconds, "hdr": hdr,
            **where(proj, src), **date_for(src)}


def where(proj: Project, src: Path) -> dict:
    return {"folder": "imports"} if src.parent == proj.imports else {}


def source_path(proj: Project, item: dict) -> Path:
    return (proj.imports if item.get("folder") == "imports" else proj.photos) / item["original"]


def make_dirs(proj: Project):
    for d in (proj.photos, proj.imports, proj.masters, proj.previews, proj.thumbs, proj.proxies, proj.stills):
        d.mkdir(parents=True, exist_ok=True)


def prepare(proj: Project, log=print) -> dict:
    make_dirs(proj)
    files = sorted(p for p in proj.photos.iterdir() if p.is_file()) + \
        sorted(p for p in proj.imports.iterdir() if p.is_file())
    taken: set = set()
    jobs = [(p, media_id(p, taken)) for p in files if p.suffix.lower() in IMAGE_EXT | VIDEO_EXT]
    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = [pool.submit(build_video if p.suffix.lower() in VIDEO_EXT else build_image, proj, p, mid)
                   for p, mid in jobs]
        items = []
        for i, f in enumerate(futures, 1):
            items.append(f.result())
            if i % 25 == 0:
                log(f"  {i}/{len(futures)}")
    # stills grabbed from videos aren't files in the photo folder; keep them
    old = json.loads(proj.media_json.read_text(encoding="utf-8")) if proj.media_json.exists() else {"photos": []}
    stills = [p for p in old["photos"] if p.get("source") == "video-still"]
    media = {"photos": [m for m in items if m["kind"] == "photo"] + stills,
             "videos": [m for m in items if m["kind"] == "video"]}
    proj.media_json.write_text(json.dumps(media, indent=1), encoding="utf-8")
    undated = [m["original"] for m in media["photos"] if not m["date"]]
    log(f"{proj.name}: {len(media['photos'])} photos, {len(media['videos'])} videos. Undated: {undated}")
    return media


if __name__ == "__main__":
    prepare(projects.from_args(sys.argv[1:]))
