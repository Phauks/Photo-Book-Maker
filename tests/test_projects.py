"""Books live in separate folders, and the server only hands out a book's image folders."""
import json
import sys
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import projects  # noqa: E402
import server  # noqa: E402


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(projects, "HOME", tmp_path)
    monkeypatch.setattr(projects, "LAST", tmp_path / ".last-opened")
    return tmp_path


@pytest.mark.parametrize("name", ["Summer 2025", "Grandma's 80th", "Trip (Italy) & more", "a"])
def test_good_names(name):
    assert projects.valid_name(name)


@pytest.mark.parametrize("name", ["", "..", "../x", "a/b", "a\\b", ".hidden", "x..y", "trailing.", "trailing ",
                                  "con:x", "x" * 81])
def test_bad_names(name):
    assert not projects.valid_name(name)


def test_books_have_separate_folders(home):
    a, b = projects.create("Book A"), projects.create("Book B")
    assert a.photos == home / "Book A" / "photos" and a.photos.is_dir()
    assert a.output != b.output and a.cache != b.cache and a.project_json != b.project_json
    assert [p.name for p in projects.all_projects()] == ["Book A", "Book B"]
    with pytest.raises(FileExistsError):
        projects.create("Book A")


def test_from_args_uses_last_opened(home):
    projects.create("One"), projects.create("Two")
    with pytest.raises(SystemExit):
        projects.from_args([])  # two books, none opened yet: ambiguous
    projects.remember(projects.get("Two"))
    assert projects.from_args([]).name == "Two"
    assert projects.from_args(["One"]).name == "One"


@pytest.fixture
def base(home):
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}"
    httpd.shutdown()


def fetch(url, data=None, method=None):
    req = urllib.request.Request(url, data=json.dumps(data).encode() if data is not None else None, method=method)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def test_server_creates_and_lists_books(base, home):
    status, body = fetch(base + "/api/projects", {"name": "Holiday"}, "POST")
    assert status == 200 and json.loads(body)["name"] == "Holiday"
    assert fetch(base + "/api/projects", {"name": "../evil"}, "POST")[0] == 400
    listed = json.loads(fetch(base + "/api/projects")[1])
    assert [p["name"] for p in listed["projects"]] == ["Holiday"]
    state = json.loads(fetch(base + "/p/Holiday/api/state")[1])
    assert state["media"] == {"photos": [], "videos": []} and state["project"] is None


def test_server_saves_each_book_separately(base, home):
    for name in ("A", "B"):
        projects.create(name)
        fetch(base + f"/p/{name}/api/project", {"book": {"title": name}}, "PUT")
    assert json.loads((home / "A" / "project.json").read_text())["book"]["title"] == "A"
    assert json.loads((home / "B" / "project.json").read_text())["book"]["title"] == "B"


def test_server_only_serves_image_folders(base, home):
    p = projects.create("Mine")
    p.previews.mkdir()
    (p.previews / "x.jpg").write_bytes(b"jpeg")
    (p.dir / "project.json").write_text("{}")
    (p.photos / "original.jpg").write_bytes(b"secret")
    assert fetch(base + "/p/Mine/previews/x.jpg") == (200, b"jpeg")
    for path in ["/p/Mine/project.json", "/p/Mine/photos/original.jpg", "/p/Mine/previews/../project.json",
                 "/p/Mine/previews/%2e%2e/project.json", "/p/..%2fMine/project.json", "/p/Nope/previews/x.jpg",
                 "/server.py", "/projects/Mine/project.json", "/app/../projects/Mine/project.json",
                 "/app/%2e%2e/projects/Mine/project.json", "/app/..%5cprojects%5cMine%5cproject.json"]:
        assert fetch(base + path)[0] == 404, path
    assert fetch(base + "/app/index.html")[0] == 200
    assert fetch(base + "/app/")[0] == 404  # no folder listings
