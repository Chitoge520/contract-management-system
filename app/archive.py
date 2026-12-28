"""Project archive by stage: each project keeps documents per stage (project initiation, procurement, approval ...).

The stages are one list for all projects, maintained by administrators. These files are plain archive copies:
they are not read by the AI and do not touch contracts, which keep their own upload and review."""
import re
import secrets
import shutil
import zipfile
from datetime import datetime
from pathlib import Path

from fastapi import HTTPException

from . import db

DIR_NAME = "projects"                          # inside data/files
MAX_FILE_BYTES = 500 * 1024 * 1024             # one file; nginx has the matching limit for this address
MIN_FREE_BYTES = 5 * 1024 * 1024 * 1024        # uploads stop before the server's disk is full
CHUNK = 1024 * 1024
MAX_STAGES = 30
# extension -> media type for inline viewing (None = always downloaded)
TYPES = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
         ".webp": "image/webp", ".doc": None, ".docx": None, ".xls": None, ".xlsx": None, ".ppt": None,
         ".pptx": None, ".txt": None, ".csv": None, ".zip": None, ".rar": None, ".7z": None, ".msg": None,
         ".eml": None}
INLINE_TYPES = {"application/pdf", "image/png", "image/jpeg", "image/webp"}
DEFAULT_STAGES = ["立项", "询价采购", "上会审批", "合同签订", "项目实施", "验收", "结算"]
FILE_COLS = "id, project_id, stage_id, file_name, size, uploaded_by, uploaded_at"


def file_dir() -> Path:
    d = db.FILES_DIR / DIR_NAME
    d.mkdir(parents=True, exist_ok=True)
    return d


# ------------------------------------------------------------ stages
def stages():
    return db.q("SELECT id, name, sort FROM project_stages ORDER BY sort, id")


def stage(sid):
    s = db.q("SELECT id, name, sort FROM project_stages WHERE id=?", (sid,), one=True)
    if not s:
        raise HTTPException(404, "Stage not found")
    return s


def save_stages(items):
    """Replace the stage list: [{"id": 3, "name": "立项"}, {"name": "新阶段"}]; order = list order.
    A stage left out is removed, unless files are filed under it."""
    if not isinstance(items, list) or not items:
        raise HTTPException(400, "至少保留一个阶段 / Keep at least one stage")
    if len(items) > MAX_STAGES:
        raise HTTPException(400, f"阶段不能超过 {MAX_STAGES} 个 / At most {MAX_STAGES} stages")
    current = {s["id"]: s for s in stages()}
    names, keep = [], []
    for it in items:
        name = str((it or {}).get("name") or "").strip()[:30]
        if not name:
            raise HTTPException(400, "阶段名称不能为空 / Stage name required")
        if name.lower() in (n.lower() for n in names):
            raise HTTPException(400, f"阶段名称重复：{name} / Duplicate stage name")
        sid = it.get("id")
        if sid is not None and sid not in current:
            raise HTTPException(400, "阶段已被他人修改，请刷新后重试 / The stages changed; reload and try again")
        names.append(name)
        keep.append(sid)
    removed = [sid for sid in current if sid not in keep]
    for sid in removed:
        n = db.q("SELECT count(*) n FROM project_files WHERE stage_id=?", (sid,), one=True)["n"]
        if n:
            raise HTTPException(400, f"阶段「{current[sid]['name']}」下有 {n} 个文件，不能删除 / "
                                     f"Stage \"{current[sid]['name']}\" has {n} files and cannot be removed")
    changes = {"added": [], "renamed": [], "removed": [current[s]["name"] for s in removed]}
    with db.tx() as c:
        for sid in removed:
            c.execute("DELETE FROM project_stages WHERE id=?", (sid,))
        # names are unique: move kept stages out of the way first so a swap of two names does not collide
        for sid in keep:
            if sid is not None:
                c.execute("UPDATE project_stages SET name=? WHERE id=?", (f"\x00{sid}", sid))
        for i, (sid, name) in enumerate(zip(keep, names)):
            if sid is None:
                c.execute("INSERT INTO project_stages (name, sort) VALUES (?,?)", (name, i))
                changes["added"].append(name)
            else:
                c.execute("UPDATE project_stages SET name=?, sort=? WHERE id=?", (name, i, sid))
                if current[sid]["name"] != name:
                    changes["renamed"].append([current[sid]["name"], name])
    order_changed = [s["id"] for s in stages() if s["id"] in current] != [s for s in keep if s is not None]
    return {k: v for k, v in changes.items() if v}, order_changed


# ------------------------------------------------------------ files
def files_for(pid):
    return db.q(f"SELECT {FILE_COLS} FROM project_files WHERE project_id=? ORDER BY stage_id, id", (pid,))


def accepted(today):
    """{project_id: "full" | "partial"} for projects with a file in an acceptance stage (name says 验收 or acceptance).
    "partial": deliveries go on, because an open-ended contract is still in force and the project period has not ended."""
    return {r["project_id"]: "partial" if r["going_on"] else "full" for r in db.q(
        "SELECT p.id project_id, (p.end_month IS NULL OR p.end_month>=?) AND EXISTS (SELECT 1 FROM contracts c WHERE c.project_id=p.id "
        "AND c.open_ended=1 AND coalesce(c.lifecycle_status,'active') NOT IN ('completed','terminated')) going_on "
        "FROM projects p WHERE p.id IN (SELECT f.project_id FROM project_files f JOIN project_stages s ON s.id=f.stage_id "
        "WHERE s.name LIKE '%验收%' OR lower(s.name) LIKE '%acceptance%')", (today[:7],))}


def counts():
    """{project_id: number of archived files}"""
    return {r["project_id"]: r["n"] for r in db.q("SELECT project_id, count(*) n FROM project_files GROUP BY project_id")}


def add_file(pid, sid, file_name, source, user_name):
    """source: open binary file. Copied to the archive in chunks, so a large file never sits in memory."""
    ext = Path(file_name or "").suffix.lower()
    if ext not in TYPES:
        raise HTTPException(400, "不支持的文件类型。可上传 PDF、图片、Word、Excel、PowerPoint、文本、压缩包或邮件文件 / "
                                 "File type not allowed. Allowed: PDF, images, Word, Excel, PowerPoint, text, archives, e-mail")
    if shutil.disk_usage(file_dir()).free < MIN_FREE_BYTES + MAX_FILE_BYTES:
        raise HTTPException(507, "服务器磁盘空间不足，请联系管理员 / The server is low on disk space, contact the administrator")
    stored = f"{datetime.now():%Y%m%d%H%M%S}_{secrets.token_hex(8)}{ext}"
    path = file_dir() / stored
    size = 0
    try:
        with open(path, "wb") as out:
            while chunk := source.read(CHUNK):
                size += len(chunk)
                if size > MAX_FILE_BYTES:
                    raise HTTPException(400, "单个文件不能超过 500 MB / File larger than 500 MB")
                out.write(chunk)
        if not size:
            raise HTTPException(400, "文件是空的 / Empty file")
        fid = db.ex("INSERT INTO project_files (project_id, stage_id, file_name, stored_name, size, uploaded_by, uploaded_at) "
                    "VALUES (?,?,?,?,?,?,?)", (pid, sid, Path(file_name).name[:200], stored, size, user_name, db.now()))
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return db.q(f"SELECT {FILE_COLS} FROM project_files WHERE id=?", (fid,), one=True)


def get_file(fid):
    f = db.q("SELECT * FROM project_files WHERE id=?", (fid,), one=True)
    if not f:
        raise HTTPException(404, "File not found")
    return f


def delete_file(fid):
    f = get_file(fid)
    (file_dir() / f["stored_name"]).unlink(missing_ok=True)
    db.ex("DELETE FROM project_files WHERE id=?", (fid,))
    return f


def media_type(stored_name):
    return TYPES.get(Path(stored_name).suffix.lower())


# ------------------------------------------------------------ all files of a project as one ZIP
def safe_name(name, limit=150):
    """Name that Windows accepts as a file or folder, extension kept."""
    s = re.sub(r'[\x00-\x1f<>:"/\\|?*]', "_", str(name or "")).strip().rstrip(". ") or "_"
    if re.fullmatch(r"(con|prn|aux|nul|com\d|lpt\d)(\..*)?", s, re.I):
        s = "_" + s
    if len(s) > limit:
        ext = Path(s).suffix[:10]
        s = s[:limit - len(ext)].rstrip(". ") + ext
    return s


def settlement_stage():
    """Id of the stage that shows the payment records (name says 结算 or settlement); None if there is no such stage."""
    return next((s["id"] for s in stages() if "结算" in s["name"] or "settle" in s["name"].lower()), None)


def _payment_entries(folder, records):
    """Payment records in the ZIP: a list in Excel, and one folder with the proof files per record."""
    from . import export, payments
    out, used = [("%s/付款记录.xlsx" % folder, export.payment_list(records), db.now())], set()
    for r in records:
        name = r["contract_no"] or r["title_zh"] or r["title"] or r["contract_file"]
        sub = safe_name(f"付款_{name[:60]}_第{r['seq']}期" + (f"_{r['paid_date']}" if r["paid_date"] else ""), 100)
        base, n = sub, 1
        while sub.lower() in used:
            n += 1
            sub = f"{base} ({n})"
        used.add(sub.lower())
        for i, f in enumerate(r["files"], 1):
            path = payments.proof_dir() / payments.get_file(f["id"])["stored_name"]
            if not path.exists():
                raise HTTPException(500, f"服务器上缺少文件「{f['file_name']}」，请联系管理员 / File missing on the server: {f['file_name']}")
            file = safe_name(f["file_name"])
            if sum(safe_name(x["file_name"]).lower() == file.lower() for x in r["files"]) > 1:
                file = f"{i}_{file}"
            out.append((f"{folder}/{sub}/{file}", path, f["uploaded_at"]))
    return out


def zip_entries(pid, records=()):
    """[(path in the ZIP, path on disk, uploaded_at)]: one folder per stage, numbered in stage order. Files of the same
    name in a stage get (2), (3) ... records: payment records for the settlement stage. The second value can also be the
    content itself (bytes). Raises 404 if there is nothing to pack, or if a file is missing on the server."""
    rows = db.q("SELECT * FROM project_files WHERE project_id=? ORDER BY id", (pid,))
    settle = settlement_stage() if records else None
    if not rows and not settle:
        raise HTTPException(404, "该项目还没有归档文件 / This project has no archived files")
    out, used = [], set()
    for i, s in enumerate(stages(), 1):
        folder = f"{i:02d}_{safe_name(s['name'], 40)}"
        for f in (r for r in rows if r["stage_id"] == s["id"]):
            path = file_dir() / f["stored_name"]
            if not path.exists():
                raise HTTPException(500, f"服务器上缺少文件「{f['file_name']}」，请联系管理员 / File missing on the server: {f['file_name']}")
            base = safe_name(f["file_name"])
            stem, ext = Path(base).stem, Path(base).suffix
            name, n = base, 1
            while f"{folder}/{name}".lower() in used:
                n += 1
                name = f"{stem} ({n}){ext}"
            used.add(f"{folder}/{name}".lower())
            out.append((f"{folder}/{name}", path, f["uploaded_at"]))
        if s["id"] == settle:
            out += _payment_entries(folder, records)
    return out


class _Pipe:
    """Write-only target for zipfile that hands the bytes on instead of keeping them."""
    def __init__(self):
        self.parts = []

    def write(self, data):
        self.parts.append(bytes(data))
        return len(data)

    def flush(self):
        pass

    def take(self):
        data, self.parts = b"".join(self.parts), []
        return data


def zip_stream(entries):
    """The ZIP in pieces, made while it is sent: no copy on disk and only one piece in memory, whatever the size.
    Stored without compression, because PDF, Office and image files are compressed already."""
    pipe = _Pipe()
    with zipfile.ZipFile(pipe, "w", zipfile.ZIP_STORED) as z:
        for name, path, at in entries:
            try:
                when = datetime.fromisoformat(at).timetuple()[:6]
            except (TypeError, ValueError):
                when = datetime.now().timetuple()[:6]
            info = zipfile.ZipInfo(name, when)
            info.external_attr = 0o644 << 16
            if isinstance(path, bytes):
                z.writestr(info, path)
                yield pipe.take()
                continue
            with open(path, "rb") as src, z.open(info, "w", force_zip64=path.stat().st_size > 0x7000_0000) as dst:
                while chunk := src.read(CHUNK):
                    dst.write(chunk)
                    yield pipe.take()
            yield pipe.take()
    yield pipe.take()
