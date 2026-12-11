"""Local server for the book designer. Run:  python server.py   then open http://127.0.0.1:8770
Only listens on this computer (127.0.0.1); photos never leave the machine.

  /                         redirects to the book list (app/projects.html)
  /app/...                  the designer's code
  /api/projects             list books (GET) or create one (POST {"name": ...})
  /p/<book>/api/...         one book's state, saving, imports, video stills, export
  /p/<book>/previews/...    that book's photos (also thumbs/, proxies/, print-cache/)
"""
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import threading
import time
import webbrowser
from datetime import datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

import lulu
import prepare
import projects
from projects import Project

CODE = projects.CODE
PORT = int(os.environ.get("BOOK_PORT", 8770))
SERVED = {"previews", "thumbs", "proxies", "print-cache"}  # the only folders of a book the browser may read
lock = threading.Lock()           # media.json / project.json writes
prepare_lock = threading.Lock()   # one photo scan at a time
export_state = {"running": False, "project": None, "log": [], "steps": [], "result": None, "now": 0}


def read_json(path, default=None):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else default


def write_json(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=1), encoding="utf-8")
    tmp.replace(path)


def read_media(proj: Project) -> dict:
    return read_json(proj.media_json, {"photos": [], "videos": []})


def save_project(proj: Project, data):
    with lock:
        proj.backups.mkdir(exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M")
        if proj.project_json.exists() and not (proj.backups / f"project-{stamp}.json").exists():
            shutil.copy2(proj.project_json, proj.backups / f"project-{stamp}.json")
            for old in sorted(proj.backups.glob("project-*.json"))[:-40]:
                old.unlink()
        write_json(proj.project_json, data)


def summary(proj: Project) -> dict:
    """What the book list shows for one book."""
    book = (read_json(proj.project_json) or {}).get("book", {})
    media = read_json(proj.media_json)
    on_disk = sum(1 for p in proj.photos.glob("*")
                  if p.suffix.lower() in prepare.IMAGE_EXT | prepare.VIDEO_EXT) if proj.photos.is_dir() else 0
    return {"name": proj.name, "title": book.get("title") or "", "subtitle": book.get("subtitle") or "",
            "cover": book.get("coverPhoto"), "prepared": media is not None,
            "photos": len(media["photos"]) if media else 0, "videos": len(media["videos"]) if media else 0,
            "filesInFolder": on_disk, "photosFolder": str(proj.photos),
            "modified": proj.project_json.stat().st_mtime if proj.project_json.exists() else None}


def open_folder(path: Path):
    path.mkdir(parents=True, exist_ok=True)
    if sys.platform == "win32":
        os.startfile(path)
    else:
        subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(path)])


def grab_still(proj: Project, video_id: str, t: float) -> dict:
    import imageio_ffmpeg
    media = read_media(proj)
    video = next(v for v in media["videos"] if v["id"] == video_id)
    src = prepare.source_path(proj, video)
    sid = f"{video_id}_t{int(round(t * 1000))}"
    still = proj.stills / f"{sid}.jpg"
    master = proj.masters / f"{sid}.jpg"
    prepare.make_dirs(proj)
    cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-ss", f"{t:.3f}", "-i", str(src), "-frames:v", "1", "-q:v", "1"]
    r = subprocess.run(cmd + (["-vf", prepare.TONEMAP] if video.get("hdr") else []) + [str(still)], capture_output=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.decode(errors="ignore")[-400:])
    subprocess.run(["magick", str(still), "-colorspace", "sRGB", "-quality", "95", str(master)], check=True)
    for folder, px, q in ((proj.previews, 1600, 82), (proj.thumbs, 480, 78)):
        subprocess.run(["magick", str(master), "-resize", f"{px}x{px}>", "-quality", str(q),
                        str(folder / f"{sid}.jpg")], check=True)
    w, h = map(int, subprocess.run(["magick", "identify", "-format", "%w %h", str(master)],
                                   capture_output=True, text=True).stdout.split())
    date = video.get("date")
    if date:
        date = (datetime.fromisoformat(date) + timedelta(seconds=t)).isoformat(timespec="seconds")
    photo = {"id": sid, "kind": "photo", "original": f"{video['original']} @ {t:.2f}s", "w": w, "h": h,
             "date": date, "precision": "day", "source": "video-still", "video": video_id, "t": t}
    with lock:
        media = read_media(proj)
        media["photos"] = [p for p in media["photos"] if p["id"] != sid] + [photo]
        write_json(proj.media_json, media)
    return photo


def import_file(proj: Project, name: str, rfile, length: int) -> dict:
    """Save a file dropped into the designer to imports/ and build its working copies."""
    name = Path(name).name
    ext = Path(name).suffix.lower()
    if ext not in prepare.IMAGE_EXT | prepare.VIDEO_EXT:
        raise ValueError(f"{name}: only photos (JPG, HEIC, PNG, WebP) and videos (MP4, MOV) can be added")
    prepare.make_dirs(proj)
    dest = proj.imports / re.sub(r"[^A-Za-z0-9_.() -]", "_", name)
    tmp = dest.with_name(dest.name + ".part")
    with open(tmp, "wb") as f:
        left = length
        while left > 0:
            chunk = rfile.read(min(left, 1 << 20))
            if not chunk:
                break
            f.write(chunk)
            left -= len(chunk)
    media = read_media(proj)
    key = "videos" if ext in prepare.VIDEO_EXT else "photos"
    same = dest.exists() and dest.stat().st_size == tmp.stat().st_size
    existing = next((m for m in media[key] if m.get("folder") == "imports" and m["original"] == dest.name), None)
    if same and existing:  # dropped the same file again
        tmp.unlink()
        return {**existing, "duplicate": True}
    n = 1
    while dest.exists():
        dest = dest.with_name(f"{Path(name).stem} ({n}){ext}")
        n += 1
    tmp.replace(dest)
    with lock:
        media = read_media(proj)
        taken = {m["id"] for m in media["photos"] + media["videos"]}
        mid = prepare.media_id(dest, set(taken))
        while mid in taken:  # e.g. the same name dropped twice
            mid += "_"
    item = (prepare.build_video if key == "videos" else prepare.build_image)(proj, dest, mid)
    with lock:
        media = read_media(proj)
        media[key].append(item)
        write_json(proj.media_json, media)
    return item


def run_export(proj: Project, base_url, docs=("interior", "cover")):
    import export
    export_state.update(running=True, project=proj.name, log=[], steps=[], result=None)
    try:
        export_state["result"] = export.run(proj, base_url, log=export_state["log"].append,
                                            steps_out=export_state["steps"], docs=docs)
    except Exception as e:  # report the failure to the designer instead of dying silently
        export_state["log"].append(f"Export failed: {e}")
        export_state["result"] = {"ok": False, "error": str(e)}
    finally:
        export_state["running"] = False


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(CODE), **kw)

    def log_message(self, fmt, *args):
        if "/api/" in str(args[0] if args else ""):
            sys.stderr.write("%s\n" % (fmt % args))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store" if "/api/" in self.path or "/app/" in self.path else "max-age=3600")
        super().end_headers()

    def send_json(self, data, status=200):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        return json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")

    def scoped(self) -> tuple[Project | None, str]:
        """(book, rest of the path) for /p/<book>/..., else (None, path). Unknown books raise."""
        path = urlparse(self.path).path
        m = re.match(r"^/p/([^/]+)(/.*)?$", path)
        if not m:
            return None, path
        return projects.get(unquote(m[1])), m[2] or "/"

    def translate_path(self, path):
        # static files: the code under /app/, and a book's image folders under /p/<book>/
        # Resolve ".." (also when %-encoded) before deciding, so no request can climb out of those folders.
        nowhere = str(CODE / "__not_served__")
        clean = posixpath.normpath(unquote(urlparse(path).path))
        if "\\" in clean or ":" in clean:  # Windows path tricks
            return nowhere
        if clean.startswith("/app/"):
            return super().translate_path(clean)
        m = re.match(r"^/p/([^/]+)/([^/]+)/[^/].*$", clean)
        if not m or m[2] not in SERVED or not projects.valid_name(m[1]):
            return nowhere
        proj = projects.Project(m[1])
        saved, self.directory = self.directory, str(proj.dir)
        try:
            return super().translate_path(clean[len(f"/p/{m[1]}"):])
        finally:
            self.directory = saved

    def list_directory(self, path):  # never list folders
        self.send_error(404)

    def guarded(self, handler):
        try:
            proj, rest = self.scoped()
        except (ValueError, FileNotFoundError) as e:
            return self.send_json({"error": str(e)}, 404)
        return handler(proj, rest)

    # ---------- GET ----------
    def do_GET(self):
        return self.guarded(self.get)

    def get(self, proj, path):
        if proj is None:
            if path == "/":
                self.send_response(302)
                self.send_header("Location", "/app/projects.html")
                return self.end_headers()
            if path == "/api/projects":
                last = projects.last_opened()
                return self.send_json({"home": str(projects.HOME), "last": last.name if last else None,
                                       "projects": [summary(p) for p in projects.all_projects()]})
            return super().do_GET()
        if path == "/api/state":
            projects.remember(proj)
            return self.send_json({"name": proj.name, "media": read_media(proj), "prepared": proj.media_json.exists(),
                                   "project": read_json(proj.project_json),
                                   "specs": {b: lulu.specs_for_client(b) for b in lulu.BINDINGS}})
        if path == "/api/export":
            export_state["now"] = time.time()  # lets the page time steps with the server's clock
            return self.send_json(export_state)
        if path.startswith("/proxies/") and "Range" in self.headers:
            return self.send_range(Path(self.translate_path(self.path)))
        return super().do_GET()

    def send_range(self, file: Path):
        # browsers need byte ranges to seek inside a video
        if not file.is_file():
            return self.send_error(404)
        size = file.stat().st_size
        m = re.match(r"bytes=(\d*)-(\d*)", self.headers["Range"])
        start = int(m[1]) if m and m[1] else 0
        end = min(int(m[2]) if m and m[2] else size - 1, size - 1)
        self.send_response(206)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        with open(file, "rb") as f:
            f.seek(start)
            self.wfile.write(f.read(end - start + 1))

    # ---------- PUT ----------
    def do_PUT(self):
        return self.guarded(self.put)

    def put(self, proj, path):
        if proj and path == "/api/project":
            save_project(proj, self.body())
            return self.send_json({"ok": True, "saved": time.time()})
        self.send_error(404)

    # ---------- POST ----------
    def do_POST(self):
        return self.guarded(self.post)

    def post(self, proj, path):
        if proj is None:
            if path == "/api/projects":
                try:
                    p = projects.create(str(self.body().get("name", "")))
                except (ValueError, FileExistsError) as e:
                    return self.send_json({"error": str(e)}, 400)
                return self.send_json(summary(p))
            return self.send_error(404)
        if path == "/api/spellcheck":
            try:
                import winspell
                texts = [str(t) for t in self.body().get("texts", [])]
                return self.send_json({"results": winspell.check(texts)})
            except Exception as e:
                return self.send_json({"error": f"Windows spell-check isn't available on this computer ({e})"}, 500)
        if path == "/api/prepare":  # scan the photos folder and build working copies (skips files already done)
            if not prepare_lock.acquire(blocking=False):
                return self.send_json({"error": "Photos are already being prepared; wait for that to finish"}, 409)
            try:
                media = prepare.prepare(proj, log=lambda s: sys.stderr.write(s + "\n"))
                return self.send_json({"ok": True, "photos": len(media["photos"]), "videos": len(media["videos"])})
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)
            finally:
                prepare_lock.release()
        if path == "/api/still":
            b = self.body()
            try:
                return self.send_json(grab_still(proj, b["video"], float(b["t"])))
            except Exception as e:
                return self.send_json({"error": str(e)}, 500)
        if path == "/api/import":
            name = parse_qs(urlparse(self.path).query).get("name", ["photo.jpg"])[0]
            try:
                return self.send_json(import_file(proj, name, self.rfile, int(self.headers.get("Content-Length", 0))))
            except Exception as e:
                return self.send_json({"error": str(e)}, 400)
        if path == "/api/export":
            if export_state["running"]:
                return self.send_json({"error": f"An export is already running (for “{export_state['project']}”)"}, 409)
            asked = parse_qs(urlparse(self.path).query).get("docs", ["interior,cover"])[0].split(",")
            docs = tuple(d for d in ("interior", "cover") if d in asked) or ("interior", "cover")
            # so the first poll never sees the last run's result
            export_state.update(running=True, project=proj.name, steps=[], result=None)
            threading.Thread(target=run_export, args=(proj, f"http://127.0.0.1:{PORT}", docs), daemon=True).start()
            return self.send_json({"started": True})
        if path == "/api/open-output":
            open_folder(proj.output)
            return self.send_json({"ok": True})
        if path == "/api/open-photos":
            open_folder(proj.photos)
            return self.send_json({"ok": True})
        self.send_error(404)


def serve(open_browser=True):
    # Python allows address reuse, which on Windows lets a second copy share the port with an old one
    # (requests then reach whichever copy Windows picks). Refuse to start instead.
    ThreadingHTTPServer.allow_reuse_address = False
    projects.HOME.mkdir(parents=True, exist_ok=True)
    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        print(f"The book designer is already running in another window (port {PORT}).")
        print("Close that black window first, then open the designer again.")
        if open_browser:
            webbrowser.open(f"http://127.0.0.1:{PORT}/")
        return
    url = f"http://127.0.0.1:{PORT}/"
    print(f"Book designer running at {url}  (close this window to stop it)")
    print(f"Books are kept in {projects.HOME}")
    if open_browser:
        threading.Timer(0.8, webbrowser.open, args=(url,)).start()
    httpd.serve_forever()


if __name__ == "__main__":
    serve(open_browser="--no-browser" not in sys.argv)
