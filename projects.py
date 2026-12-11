"""Where each book's files live.

Every book is a self-contained folder under projects/ (or the folder named by the BOOK_PROJECTS
environment variable):

  projects/<name>/
    photos/        your originals: put photos and videos here (only read, never modified)
    imports/       copies of files dropped into the designer
    masters/       full resolution, upright, sRGB JPEGs (used for the print PDF)
    previews/      1600 px copies (designer)       thumbs/   480 px copies (photo tray)
    proxies/       720p H.264 copies of videos     stills/   frames grabbed from videos
    print-cache/   photos cropped for print        backups/  snapshots of project.json
    Lulu Upload/   the exported PDFs and preflight report
    project.json   the book's layout, text and settings
    media.json     every photo/video with its size and date (written by prepare.py)

Everything except photos/, imports/ and project.json can be rebuilt.
"""
import os
import re
from pathlib import Path

CODE = Path(__file__).resolve().parent
HOME = Path(os.environ.get("BOOK_PROJECTS") or CODE / "projects")
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9 _.()&'-]{0,79}")
LAST = HOME / ".last-opened"


class Project:
    def __init__(self, name: str):
        if not valid_name(name):
            raise ValueError(f"Not a valid book name: {name!r} (use letters, numbers, spaces, - _ . ( ) & ')")
        self.name = name
        self.dir = HOME / name
        self.photos = self.dir / "photos"
        self.imports = self.dir / "imports"
        self.masters = self.dir / "masters"
        self.previews = self.dir / "previews"
        self.thumbs = self.dir / "thumbs"
        self.proxies = self.dir / "proxies"
        self.stills = self.dir / "stills"
        self.cache = self.dir / "print-cache"
        self.backups = self.dir / "backups"
        self.output = self.dir / "Lulu Upload"
        self.project_json = self.dir / "project.json"
        self.media_json = self.dir / "media.json"

    def exists(self) -> bool:
        return self.dir.is_dir()

    def __repr__(self):
        return f"Project({self.name!r})"


def valid_name(name: str) -> bool:
    return bool(NAME.fullmatch(name or "")) and not name.endswith((".", " ")) and ".." not in name


def get(name: str) -> Project:
    p = Project(name)
    if not p.exists():
        raise FileNotFoundError(f"No book called {name!r} in {HOME}")
    return p


def create(name: str) -> Project:
    p = Project(name.strip())
    if p.exists():
        raise FileExistsError(f"A book called {p.name!r} already exists")
    p.photos.mkdir(parents=True)
    p.imports.mkdir()
    return p


def all_projects() -> list[Project]:
    if not HOME.is_dir():
        return []
    return [Project(d.name) for d in sorted(HOME.iterdir(), key=lambda d: d.name.lower())
            if d.is_dir() and valid_name(d.name)]


def remember(p: Project):
    HOME.mkdir(parents=True, exist_ok=True)
    LAST.write_text(p.name, encoding="utf-8")


def last_opened() -> Project | None:
    try:
        return get(LAST.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None


def from_args(args: list[str]) -> Project:
    """The book named on the command line, else the last one opened, else the only one there is."""
    if args:
        return get(args[0])
    if (p := last_opened()):
        return p
    found = all_projects()
    if len(found) == 1:
        return found[0]
    names = ", ".join(p.name for p in found) or f"none yet: create one in the designer or make a folder in {HOME}"
    raise SystemExit(f"Which book? Give its name as the first argument. Books: {names}")
