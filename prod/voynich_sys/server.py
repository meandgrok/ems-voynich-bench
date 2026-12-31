#!/usr/bin/env python3
"""EMS Voynich Bench - local loopback server.

Read-only source data lives in <rom>/base (Yale MS 408 IIIF manifest index and the
ZL / EVA transcription). Folio images are copied from Yale on first open and kept
in <rom>/cache/. Her notes and vellum drawings live in <rom>/store/ as plain
markdown + YAML files, in the EMS desk rosedoc shape.
"""
from __future__ import annotations

import json
import os
import re
import sys
import threading
import time
import urllib.request
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

sys.dont_write_bytecode = True

SYS = Path(__file__).resolve().parent
ROM = SYS.parents[1]
BASE = ROM / "base"
CACHE = ROM / "cache"
STORE = ROM / "store"
PORT = int(os.environ.get("EVB_PORT", "43164"))
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) EMS-Voynich-Bench/1.0"

SECTIONS = [
    ("all", "All"),
    ("herbal", "Herbal"),
    ("astro", "Astronomical / Zodiac"),
    ("bio", "Biological"),
    ("cosmo", "Cosmological"),
    ("pharma", "Pharmaceutical"),
    ("recipes", "Recipes"),
    ("foldouts", "Foldouts"),
    ("binding", "Binding"),
]
SECTION_NAME = dict(SECTIONS)
FRAGMENT_KINDS = ["hypothesis", "translation", "comparison", "visual", "botanical", "cipher", "question", "consideration", "note"]

WRITE_LOCK = threading.RLock()
FETCH_LOCKS: dict[str, threading.Lock] = {}
FETCH_LOCKS_GUARD = threading.Lock()


def _skins_dir(start: Path) -> Path:
    env = os.environ.get("DECK_BUILTIN_SKINS", "").strip()
    if env:
        cand = Path(os.path.expandvars(os.path.expanduser(env)))
        if (cand / "dsc_serve.py").is_file() or (cand / "dsc-load.js").is_file():
            return cand
    for p in [start, *start.resolve().parents]:
        for rel in (
            (".mypi", "skins"),
            ("skins",),
            ("_hostdata", "skins"),
            ("Maker_CC", "ROM_DECK", "skins"),
            ("vendor", "skins"),
        ):
            cand = p.joinpath(*rel)
            if (cand / "dsc_serve.py").is_file() or (cand / "dsc-load.js").is_file():
                return cand
    return Path()


def _rom_version() -> str:
    try:
        man = json.loads((ROM / "rom.manifest").read_text(encoding="utf-8-sig"))
        return str(man.get("version") or "")
    except (OSError, ValueError):
        return ""


_SK = _skins_dir(SYS)
if _SK.is_dir() and str(_SK) not in sys.path:
    sys.path.insert(0, str(_SK))
try:
    import dsc_serve as _dsc_serve
except ImportError:
    _dsc_serve = None


# ------------------------------------------------------------------ tiny YAML (our own files only)
def yq(v) -> str:
    return json.dumps("" if v is None else str(v), ensure_ascii=False)


def yunq(raw: str) -> str:
    raw = raw.strip()
    if raw.startswith('"'):
        try:
            return str(json.loads(raw))
        except json.JSONDecodeError:
            return raw.strip('"')
    return raw


def ylist(raw: str) -> list[str]:
    raw = raw.strip()
    if raw.startswith("[") and raw.endswith("]"):
        inner = raw[1:-1].strip()
        if not inner:
            return []
        return [yunq(x) for x in re.findall(r'"(?:[^"\\]|\\.)*"|[^,]+', inner)]
    return []


def atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    os.replace(tmp, path)


# ------------------------------------------------------------------ base data
def load_folios() -> list[dict]:
    out: list[dict] = []
    cur: dict | None = None
    for line in (BASE / "folios.yaml").read_text(encoding="utf-8").splitlines():
        if line.startswith("  - id:"):
            cur = {"id": yunq(line.split(":", 1)[1])}
            out.append(cur)
        elif cur is not None and line.startswith("    ") and ":" in line:
            k, v = line.strip().split(":", 1)
            k = k.strip()
            if k in ("n", "width", "height"):
                cur[k] = int(v.strip() or 0)
            elif k == "foldout":
                cur[k] = v.strip() == "true"
            elif k == "pages":
                cur[k] = ylist(v)
            else:
                cur[k] = yunq(v)
    return out


def load_transcription() -> tuple[dict, list[str]]:
    pages: dict[str, dict] = {}
    order: list[str] = []
    page = None
    line = None
    for raw in (BASE / "transcription.yaml").read_text(encoding="utf-8").splitlines():
        if raw.startswith("  - page:"):
            page = {"page": yunq(raw.split(":", 1)[1]), "vars": {}, "lines": []}
            pages[page["page"]] = page
            order.append(page["page"])
            line = None
        elif page is None:
            continue
        elif raw.startswith("    vars:"):
            page["vars"] = dict(re.findall(r"\$(\w)=(\S+)", yunq(raw.split(":", 1)[1])))
        elif raw.startswith("      - n:"):
            line = {"n": yunq(raw.split(":", 1)[1]), "locus": "", "kind": "", "at": "", "words": [], "seps": [], "raw": ""}
            page["lines"].append(line)
        elif line is not None and raw.startswith("        "):
            k, v = raw.strip().split(":", 1)
            v = yunq(v)
            if k == "words":
                for tok in v.split():
                    if tok.endswith(","):
                        line["words"].append(tok[:-1])
                        line["seps"].append(",")
                    else:
                        line["words"].append(tok)
                        line["seps"].append(".")
                if line["seps"]:
                    line["seps"][-1] = ""
            elif k in ("locus", "kind", "at", "raw"):
                line[k] = v
    return pages, order


FOLIOS = load_folios()
FOLIO_BY_ID = {f["id"]: f for f in FOLIOS}
def load_word_boxes() -> tuple[dict, int]:
    p = BASE / "word_boxes.json"
    if not p.is_file():
        return {}, 10000
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        return raw.get("folios") or {}, int(raw.get("scale") or 10000)
    except (OSError, ValueError):
        return {}, 10000


PAGES, PAGE_ORDER = load_transcription()
WORD_BOXES, WORD_BOXES_SCALE = load_word_boxes()
PAGE_TO_FOLIO: dict[str, str] = {}
for f in FOLIOS:
    for p in f.get("pages", []):
        PAGE_TO_FOLIO.setdefault(p, f["id"])

# concordance: word -> [(page, line n, position)]
CONC: dict[str, list[tuple[str, str, int]]] = {}
TOTAL_WORDS = 0
for p in PAGE_ORDER:
    for ln in PAGES[p]["lines"]:
        for i, w in enumerate(ln["words"]):
            CONC.setdefault(w, []).append((p, ln["n"], i))
            TOTAL_WORDS += 1

# words per canvas, for search
FOLIO_WORDS: dict[str, set] = {}
for f in FOLIOS:
    s: set = set()
    for p in f.get("pages", []):
        for ln in PAGES.get(p, {}).get("lines", []):
            s.update(ln["words"])
    FOLIO_WORDS[f["id"]] = s


def folio_public(f: dict) -> dict:
    d = {k: f.get(k) for k in ("id", "n", "label", "section", "foldout", "pages", "width", "height")}
    d["section_name"] = SECTION_NAME.get(f.get("section"), f.get("section"))
    d["saved"] = image_path(f["id"], "full").is_file()
    d["thumb_saved"] = image_path(f["id"], "thumb").is_file()
    d["has_notes"] = any((STORE / k).is_dir() and any((STORE / k).glob(f["id"] + "*.rosedoc")) for k in ("folio",))
    return d


# ------------------------------------------------------------------ images
def image_path(fid: str, kind: str) -> Path:
    return CACHE / ("folios" if kind == "full" else "thumbs") / (fid + ".jpg")


def fetch_lock(key: str) -> threading.Lock:
    with FETCH_LOCKS_GUARD:
        return FETCH_LOCKS.setdefault(key, threading.Lock())


def ensure_image(fid: str, kind: str) -> tuple[Path | None, str]:
    """Return (path, source). source: disk | yale | missing | offline."""
    f = FOLIO_BY_ID.get(fid)
    if not f:
        return None, "missing"
    dest = image_path(fid, kind)
    if dest.is_file() and dest.stat().st_size > 0:
        return dest, "disk"
    with fetch_lock(fid + ":" + kind):
        if dest.is_file() and dest.stat().st_size > 0:
            return dest, "disk"
        url = f["image"] if kind == "full" else f["thumb"]
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "image/*,*/*"})
            with urllib.request.urlopen(req, timeout=90) as r:
                data = r.read()
                ctype = r.headers.get("Content-Type", "")
            if not data.startswith(b"\xff\xd8") and "image" not in ctype:
                return None, "offline"
            dest.parent.mkdir(parents=True, exist_ok=True)
            tmp = dest.with_name(dest.name + ".part")
            tmp.write_bytes(data)
            os.replace(tmp, dest)
            return dest, "yale"
        except Exception:
            return None, "offline"


# ------------------------------------------------------------------ bulk download job
class Bulk:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.thread: threading.Thread | None = None
        self.state = "idle"  # idle | running | paused | done | cancelled
        self.total = 0
        self.done = 0
        self.failed: list[str] = []
        self.current = ""
        self.include_thumbs = True
        self.pause = threading.Event()
        self.cancel = threading.Event()
        self.started = ""

    def status(self) -> dict:
        saved = sum(1 for f in FOLIOS if image_path(f["id"], "full").is_file())
        return {"state": self.state, "total": self.total, "done": self.done, "failed": list(self.failed),
                "current": self.current, "saved": saved, "canvases": len(FOLIOS), "started": self.started}

    def start(self) -> dict:
        with self.lock:
            if self.state == "paused":
                self.pause.clear()
                self.state = "running"
                return self.status()
            if self.state == "running":
                return self.status()
            todo = [f["id"] for f in FOLIOS if not image_path(f["id"], "full").is_file()
                    or (self.include_thumbs and not image_path(f["id"], "thumb").is_file())]
            self.total = len(todo)
            self.done = 0
            self.failed = []
            self.pause.clear()
            self.cancel.clear()
            self.started = datetime.now().isoformat(timespec="seconds")
            if not todo:
                self.state = "done"
                return self.status()
            self.state = "running"
            self.thread = threading.Thread(target=self.run, args=(todo,), daemon=True)
            self.thread.start()
            return self.status()

    def run(self, todo: list[str]) -> None:
        for fid in todo:
            while self.pause.is_set() and not self.cancel.is_set():
                time.sleep(0.2)
            if self.cancel.is_set():
                self.state = "cancelled"
                self.current = ""
                return
            self.current = fid
            ok = True
            if self.include_thumbs:
                p, _ = ensure_image(fid, "thumb")
                ok = ok and p is not None
            p, _ = ensure_image(fid, "full")
            ok = ok and p is not None
            if not ok:
                self.failed.append(fid)
            self.done += 1
            time.sleep(0.35)  # gentle on Yale
        self.current = ""
        self.state = "done"

    def do_pause(self) -> dict:
        if self.state == "running":
            self.pause.set()
            self.state = "paused"
        return self.status()

    def do_cancel(self) -> dict:
        if self.state in ("running", "paused"):
            self.cancel.set()
            self.pause.clear()
        return self.status()


BULK = Bulk()


# ------------------------------------------------------------------ store: notes (rosedocs) and vellum drawings
def slugify(text: str, cap: int = 60) -> str:
    s = re.sub(r"[^a-z0-9?]+", "-", (text or "").lower()).strip("-")
    return (s[:cap].strip("-")) or "untitled"


def note_location(kind: str, ref: dict) -> tuple[str, str, str, str] | None:
    """Return (folder kind, slug, cite, title) for a note target."""
    if kind == "word":
        w = str(ref.get("word") or "").strip()
        if not w or len(w) > 60:
            return None
        slug = slugify(w)
        return "word", slug, "^EVB-W." + slug.upper().replace("-", "_"), "EVA word " + w
    if kind == "line":
        page = str(ref.get("page") or "")
        n = str(ref.get("n") or "")
        if page not in PAGES or not re.fullmatch(r"[\w]+", n or "x"):
            return None
        slug = slugify(page) + "-l" + slugify(n)
        return "line", slug, "^EVB-" + page.upper() + ".L" + n.upper(), page + " line " + n
    if kind == "folio":
        fid = str(ref.get("folio") or "")
        if fid not in FOLIO_BY_ID:
            return None
        return "folio", slugify(fid), "^EVB-" + fid.upper().replace("-", "."), "Folio " + FOLIO_BY_ID[fid]["label"]
    if kind == "region":
        fid = str(ref.get("folio") or "")
        rid = str(ref.get("id") or "")
        if fid not in FOLIO_BY_ID or not re.fullmatch(r"[a-z0-9]{1,24}", rid):
            return None
        return "region", slugify(fid) + "-" + rid, "^EVB-" + fid.upper().replace("-", ".") + ".R" + rid.upper(), "Region " + rid + " on " + FOLIO_BY_ID[fid]["label"]
    return None


def read_fragments(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    text = path.read_text(encoding="utf-8")
    if text.startswith("---"):
        end = text.find("\n---", 3)
        if end >= 0:
            text = text[end + 4:]
    text = text.strip()
    if not text:
        return []
    if not re.search(r"(?m)^### ", text):
        return [{"kind": "note", "text": text}]
    out = []
    for part in re.split(r"(?m)^### ", text):
        part = part.strip()
        if not part:
            continue
        head, _, rest = part.partition("\n")
        out.append({"kind": head.strip().lower() or "note", "text": rest.strip()})
    return out


def note_get(kind: str, ref: dict) -> dict | None:
    loc = note_location(kind, ref)
    if not loc:
        return None
    folder_kind, slug, cite, title = loc
    folder = STORE / folder_kind / (slug + ".rosedoc")
    frags = read_fragments(folder / "file.md")
    return {"kind": kind, "ref": ref, "cite": cite, "title": title, "fragments": frags,
            "path": str(folder.relative_to(ROM)).replace("\\", "/"), "exists": folder.is_dir()}


def note_put(kind: str, ref: dict, fragments: list[dict]) -> dict | None:
    loc = note_location(kind, ref)
    if not loc:
        return None
    folder_kind, slug, cite, title = loc
    folder = STORE / folder_kind / (slug + ".rosedoc")
    clean = []
    for fr in fragments or []:
        k = str(fr.get("kind") or "note").strip().lower()
        k = re.sub(r"[^a-z ]", "", k)[:30] or "note"
        t = str(fr.get("text") or "").replace("\r\n", "\n").strip()
        if t:
            clean.append({"kind": k, "text": t})
    with WRITE_LOCK:
        if not clean:
            if folder.is_dir():
                for child in folder.iterdir():
                    child.unlink()
                folder.rmdir()
            return note_get(kind, ref)
        folder.mkdir(parents=True, exist_ok=True)
        now = int(time.time())
        ry = folder / "rosedoc.yaml"
        created = now
        crate = "crate." + os.urandom(8).hex().upper()
        if ry.is_file():
            for row in ry.read_text(encoding="utf-8").splitlines():
                if row.startswith("created:"):
                    try:
                        created = int(row.split(":", 1)[1].strip())
                    except ValueError:
                        pass
                if row.startswith("crate:"):
                    crate = row.split(":", 1)[1].strip()
        y = ["rosedoc: 1", "crate: " + crate, "title: " + yq(title), "created: " + str(created),
             "kind: " + folder_kind, "cite: " + yq(cite), "evb:", "  kind: " + yq(kind)]
        for k, v in (ref or {}).items():
            if re.fullmatch(r"[a-z_]+", str(k)):
                y.append("  " + str(k) + ": " + yq(v))
        y.append("  pen: " + yq("voynich"))
        atomic_write(ry, "\n".join(y) + "\n")
        body = ["---", "---", ""]
        for fr in clean:
            body.append("### " + fr["kind"])
            body.append(fr["text"])
            body.append("")
        atomic_write(folder / "file.md", "\n".join(body))
        if not (folder / "meta.yaml").is_file():
            atomic_write(folder / "meta.yaml", "io:\n  fields:\n    - { type: input, label: cites, value: " + yq(cite) + " }\nab:\n  fields: []\ndx:\n  fields: []\ntps:\n  stamps:\n    - { id: created-" + str(created) + ", title: created, at: " + str(created) + ", grain: day }\n")
        if not (folder / "cu-tags.yaml").is_file():
            atomic_write(folder / "cu-tags.yaml", "next: 1\nthoughts: []\n")
        if not (folder / "cabinet.notes").is_file():
            atomic_write(folder / "cabinet.notes", "")
    return note_get(kind, ref)


def notes_index() -> dict:
    """Which targets carry notes: for marking words/lines/regions, with a short preview (first 3 fragments + count) for the hover card."""
    out = {"word": [], "line": [], "folio": [], "region": []}
    for k in out:
        d = STORE / k
        if not d.is_dir():
            continue
        for folder in d.glob("*.rosedoc"):
            ry = folder / "rosedoc.yaml"
            frags = read_fragments(folder / "file.md")
            if not ry.is_file() or not frags:
                continue
            ref = {}
            in_evb = False
            for row in ry.read_text(encoding="utf-8").splitlines():
                if row.startswith("evb:"):
                    in_evb = True
                    continue
                if in_evb and row.startswith("  ") and ":" in row:
                    kk, vv = row.strip().split(":", 1)
                    ref[kk.strip()] = yunq(vv)
            ref["count"] = len(frags)
            ref["preview"] = [{"kind": f["kind"], "text": f["text"] if len(f["text"]) <= 220 else f["text"][:217].rstrip() + "…"} for f in frags[:3]]
            out[k].append(ref)
    return out


def vellum_path(fid: str) -> Path:
    return STORE / "vellum" / (slugify(fid) + ".yaml")


def vellum_get(fid: str) -> dict:
    p = vellum_path(fid)
    items: list[dict] = []
    if p.is_file():
        cur = None
        for row in p.read_text(encoding="utf-8").splitlines():
            if row.startswith("  - id:"):
                cur = {"id": yunq(row.split(":", 1)[1])}
                items.append(cur)
            elif cur is not None and row.startswith("    ") and ":" in row:
                k, v = row.strip().split(":", 1)
                k = k.strip()
                v = v.strip()
                if k in ("points",):
                    try:
                        cur[k] = json.loads(v)
                    except json.JSONDecodeError:
                        cur[k] = []
                elif k in ("x", "y", "w", "h", "width", "size"):
                    try:
                        cur[k] = float(v)
                    except ValueError:
                        cur[k] = 0
                else:
                    cur[k] = yunq(v)
    return {"folio": fid, "items": items, "path": str(p.relative_to(ROM)).replace("\\", "/")}


def num(v) -> str:
    try:
        f = float(v)
    except (TypeError, ValueError):
        f = 0.0
    return str(int(f)) if f == int(f) else ("%.1f" % f)


def vellum_put(fid: str, items: list[dict]) -> dict:
    p = vellum_path(fid)
    with WRITE_LOCK:
        if not items:
            if p.is_file():
                p.unlink()
            return vellum_get(fid)
        out = ["# EMS Voynich Bench - vellum drawings for " + fid + " (folio image pixel coordinates)",
               "folio: " + yq(fid),
               "width: " + str(FOLIO_BY_ID[fid].get("width") or 0),
               "height: " + str(FOLIO_BY_ID[fid].get("height") or 0),
               "updated: " + yq(datetime.now().isoformat(timespec="seconds")),
               "items:"]
        for it in items:
            t = str(it.get("type") or "")
            if t not in ("ink", "highlight", "box", "label"):
                continue
            iid = re.sub(r"[^a-z0-9]", "", str(it.get("id") or ""))[:24] or os.urandom(4).hex()
            out.append("  - id: " + yq(iid))
            out.append("    type: " + t)
            if t in ("ink", "highlight"):
                pts = [[round(float(a), 1), round(float(b), 1)] for a, b in (it.get("points") or []) if isinstance(a, (int, float)) and isinstance(b, (int, float))]
                out.append("    color: " + yq(it.get("color") or "#1a1410"))
                out.append("    width: " + num(it.get("width") or 3))
                out.append("    points: " + json.dumps(pts, separators=(",", ":")))
            elif t == "box":
                for k in ("x", "y", "w", "h"):
                    out.append("    " + k + ": " + num(it.get(k)))
                out.append("    color: " + yq(it.get("color") or "#8a2818"))
                out.append("    label: " + yq(it.get("label") or ""))
                if it.get("word"):
                    out.append("    word: " + yq(str(it.get("word")).strip()))
            elif t == "label":
                out.append("    x: " + num(it.get("x")))
                out.append("    y: " + num(it.get("y")))
                out.append("    color: " + yq(it.get("color") or "#1a1410"))
                out.append("    size: " + num(it.get("size") or 48))
                out.append("    text: " + yq(it.get("text") or ""))
        atomic_write(p, "\n".join(out) + "\n")
    return vellum_get(fid)


def vellum_index() -> list[str]:
    d = STORE / "vellum"
    return sorted(p.stem for p in d.glob("*.yaml")) if d.is_dir() else []


# ------------------------------------------------------------------ per-folio contrast and brightness
def valid_paper_settings(contrast, brightness) -> bool:
    return (type(contrast) is int and 50 <= contrast <= 250
            and type(brightness) is int and 50 <= brightness <= 200)


def paper_settings_get() -> dict:
    p = STORE / "paper-settings.json"
    with WRITE_LOCK:
        if not p.exists():
            return {}
        data = json.loads(p.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("invalid paper settings")
        return {fid: {"contrast": v["contrast"], "brightness": v["brightness"]}
                for fid, v in data.items()
                if fid in FOLIO_BY_ID and isinstance(v, dict)
                and valid_paper_settings(v.get("contrast"), v.get("brightness"))}


PAPER_REVISIONS: dict[tuple[str, str], int] = {}


def paper_settings_put(fid: str, contrast: int, brightness: int, client=None, revision=None) -> dict:
    p = STORE / "paper-settings.json"
    with WRITE_LOCK:
        key = (client, fid)
        tracked = isinstance(client, str) and type(revision) is int
        if tracked and revision <= PAPER_REVISIONS.get(key, -1):
            return paper_settings_get().get(fid, {"contrast": 100, "brightness": 100})
        try:
            data = paper_settings_get()
        except ValueError:
            # Keep a damaged file for recovery instead of overwriting it.
            backup = p.with_name("paper-settings.damaged-" + str(time.time_ns()) + ".json")
            p.replace(backup)
            data = {}
        value = {"contrast": contrast, "brightness": brightness}
        if contrast == 100 and brightness == 100:
            data.pop(fid, None)
        else:
            data[fid] = value
        atomic_write(p, json.dumps(data, indent=2, ensure_ascii=False) + "\n")
        if tracked:
            PAPER_REVISIONS[key] = revision
        return value


# ------------------------------------------------------------------ concordance
def concordance(word: str, exclude_page: str = "", exclude_n: str = "") -> dict:
    hits = CONC.get(word, [])
    rows = []
    folios = set()
    for p, n, i in hits:
        fid = PAGE_TO_FOLIO.get(p, "")
        folios.add(fid)
        ln = next((l for l in PAGES[p]["lines"] if l["n"] == n), None)
        rows.append({"page": p, "n": n, "i": i, "folio": fid,
                     "folio_label": FOLIO_BY_ID[fid]["label"] if fid in FOLIO_BY_ID else p,
                     "line": " ".join(ln["words"]) if ln else "",
                     "here": p == exclude_page and n == exclude_n})
    return {"word": word, "count": len(hits), "folios": len([f for f in folios if f]), "rows": rows}


def search(q: str) -> dict:
    q = (q or "").strip().lower()
    if not q:
        return {"q": q, "folios": [], "word": None}
    fq = q.replace(" ", "")
    folios = []
    for f in FOLIOS:
        lab = f["label"].lower()
        keys = {f["id"].lower(), lab, "f" + lab.replace(" ", "")} | {p.lower() for p in f.get("pages", [])}
        if fq in keys or any(k.startswith(fq) for k in keys if len(fq) >= 2):
            folios.append(f["id"])
    word = None
    if q in CONC:
        word = concordance(q)
        for fid in [PAGE_TO_FOLIO.get(p) for p, _, _ in CONC[q]]:
            if fid and fid not in folios:
                folios.append(fid)
    else:
        near = sorted(w for w in CONC if w.startswith(q))[:12]
        if near:
            word = {"word": q, "count": 0, "folios": 0, "rows": [], "near": near}
    order = {f["id"]: f["n"] for f in FOLIOS}
    folios.sort(key=lambda x: order.get(x, 999))
    return {"q": q, "folios": folios, "word": word}


# ------------------------------------------------------------------ HTTP
TYPES = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".ttf": "font/ttf", ".txt": "text/plain; charset=utf-8",
         ".jpg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml", ".yaml": "text/yaml; charset=utf-8"}


class Handler(BaseHTTPRequestHandler):
    server_version = "EMSVoynichBench/1.0"

    def log_message(self, fmt: str, *args) -> None:
        return

    def send_bytes(self, code: int, raw: bytes, ctype: str, extra: dict | None = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def send_json(self, code: int, payload) -> None:
        self.send_bytes(code, json.dumps(payload, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", {"Cache-Control": "no-store"})

    def read_body(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except json.JSONDecodeError:
            return {}

    def file(self, path: Path, cache: str = "no-cache") -> None:
        if not path.is_file():
            self.send_error(404)
            return
        self.send_bytes(200, path.read_bytes(), TYPES.get(path.suffix.lower(), "application/octet-stream"), {"Cache-Control": cache})

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        url = urlparse(self.path)
        qs = parse_qs(url.query)
        path = unquote(url.path)
        if _dsc_serve is not None and path.startswith("/skins/") and _dsc_serve.try_serve(self, path, start=_SK if _SK.is_dir() else SYS):
            return
        if path in ("/", "/index.html"):
            return self.file(SYS / "index.html")
        if path in ("/app.js", "/app.css"):
            return self.file(SYS / path[1:])
        if path.startswith("/assets/"):
            # Rosewood cartridge art and the shared action-icon sprite (posh HIG pass)
            rel = path[len("/assets/"):]
            parts = rel.split("/")
            if rel and all(re.fullmatch(r"[A-Za-z0-9_.-]+", x) and x not in (".", "..") for x in parts):
                target = SYS / "assets" / rel
                if target.suffix.lower() in (".png", ".svg"):
                    self.file(target)
                    return
        if path.startswith("/fonts/"):
            name = Path(path).name
            return self.file(SYS / "fonts" / name, "max-age=86400")
        if path == "/skins/current":
            # same-origin stand-in for the Deck launcher's /skins/current, so a standalone
            # browser never makes a cross-origin request (no CORS console error).
            try:
                req = urllib.request.Request("http://127.0.0.1:43170/skins/current", headers={"Accept": "application/json"})
                with urllib.request.urlopen(req, timeout=2) as r:
                    return self.send_bytes(200, r.read(), "application/json; charset=utf-8", {"Cache-Control": "no-store"})
            except Exception:
                return self.send_json(200, {"ok": False})
        if path == "/favicon.ico":
            return self.send_bytes(204, b"", "image/x-icon")
        if path == "/api/health":
            return self.send_json(200, {"ok": True, "rom": "EMS-VOYNICH-BENCH", "sku": "elle.evb", "port": PORT, "version": _rom_version(), "skins_found": _SK.is_dir()})
        if path == "/api/paper-settings":
            try:
                return self.send_json(200, {"folios": paper_settings_get()})
            except (OSError, ValueError):
                return self.send_json(500, {"error": "could not read paper settings"})
        if path == "/api/folios":
            try:
                prefs, prefs_error = paper_settings_get(), False
            except (OSError, ValueError):
                prefs, prefs_error = {}, True
            return self.send_json(200, {"paper_settings": prefs, "paper_settings_error": prefs_error,
                                        "folios": [folio_public(f) for f in FOLIOS], "sections": SECTIONS,
                                        "stats": {"canvases": len(FOLIOS), "eva_pages": len(PAGE_ORDER), "words": TOTAL_WORDS, "vocab": len(CONC)},
                                        "vellum": vellum_index(), "notes": notes_index()})
        if path == "/api/folio":
            fid = (qs.get("id") or [""])[0]
            f = FOLIO_BY_ID.get(fid)
            if not f:
                return self.send_json(404, {"error": "no such folio"})
            pages = []
            for p in f.get("pages", []):
                pg = PAGES.get(p)
                if pg:
                    pages.append({"page": p, "vars": pg["vars"], "lines": pg["lines"]})
            d = folio_public(f)
            d["transcription"] = pages
            d["vellum"] = vellum_get(fid)
            d["word_boxes"] = WORD_BOXES.get(fid, [])
            d["word_boxes_scale"] = WORD_BOXES_SCALE
            return self.send_json(200, d)
        if path == "/api/concordance":
            w = (qs.get("word") or [""])[0].strip()
            return self.send_json(200, concordance(w, (qs.get("page") or [""])[0], (qs.get("n") or [""])[0]))
        if path == "/api/search":
            return self.send_json(200, search((qs.get("q") or [""])[0]))
        if path == "/api/note":
            kind = (qs.get("kind") or [""])[0]
            ref = {k: v[0] for k, v in qs.items() if k != "kind"}
            d = note_get(kind, ref)
            return self.send_json(200 if d else 400, d or {"error": "bad note target"})
        if path == "/api/notes":
            return self.send_json(200, notes_index())
        if path == "/api/vellum":
            fid = (qs.get("folio") or [""])[0]
            if fid not in FOLIO_BY_ID:
                return self.send_json(404, {"error": "no such folio"})
            return self.send_json(200, vellum_get(fid))
        if path == "/api/download/status":
            return self.send_json(200, BULK.status())
        m = re.fullmatch(r"/(img|thumb)/([a-z0-9\-]+)\.jpg", path)
        if m:
            kind = "full" if m.group(1) == "img" else "thumb"
            p, src = ensure_image(m.group(2), kind)
            if p is None:
                return self.send_json(404 if src == "missing" else 503, {"error": src})
            return self.file(p, "max-age=3600")
        self.send_error(404)

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        if path == "/api/download/start":
            return self.send_json(200, BULK.start())
        if path == "/api/download/pause":
            return self.send_json(200, BULK.do_pause())
        if path == "/api/download/cancel":
            return self.send_json(200, BULK.do_cancel())
        self.send_error(404)

    def do_PUT(self) -> None:
        path = urlparse(self.path).path
        if path == "/api/paper-settings":
            try:
                n = int(self.headers.get("Content-Length") or 0)
                if n <= 0 or n > 4096:
                    raise ValueError("bad body")
                body = json.loads(self.rfile.read(n).decode("utf-8"))
                if not isinstance(body, dict):
                    raise ValueError("bad body")
            except ValueError:
                return self.send_json(400, {"error": "bad paper settings"})
            fid = body.get("folio")
            if not isinstance(fid, str) or fid not in FOLIO_BY_ID:
                return self.send_json(404, {"error": "no such folio"})
            contrast, brightness = body.get("contrast"), body.get("brightness")
            if not valid_paper_settings(contrast, brightness):
                return self.send_json(400, {"error": "contrast must be 50-250 and brightness 50-200, in whole numbers"})
            try:
                saved = paper_settings_put(fid, contrast, brightness, body.get("client"), body.get("revision"))
            except (OSError, ValueError):
                return self.send_json(500, {"error": "could not save paper settings"})
            return self.send_json(200, {"folio": fid, **saved})
        body = self.read_body()
        if path == "/api/note":
            d = note_put(str(body.get("kind") or ""), body.get("ref") or {}, body.get("fragments") or [])
            return self.send_json(200 if d else 400, d or {"error": "bad note target"})
        if path == "/api/vellum":
            fid = str(body.get("folio") or "")
            if fid not in FOLIO_BY_ID:
                return self.send_json(404, {"error": "no such folio"})
            return self.send_json(200, vellum_put(fid, body.get("items") or []))
        self.send_error(404)


def main() -> None:
    for need in (BASE / "folios.yaml", BASE / "transcription.yaml"):
        if not need.is_file():
            raise SystemExit("missing " + str(need) + " - run python tools/build_base.py")
    CACHE.mkdir(parents=True, exist_ok=True)
    host = os.environ.get("EVB_HOST", "127.0.0.1")
    httpd = ThreadingHTTPServer((host, PORT), Handler)
    print("EMS Voynich Bench - http://127.0.0.1:" + str(PORT) + "/", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()

