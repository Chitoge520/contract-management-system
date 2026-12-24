"""Project archive by stage: each project keeps documents per stage (project initiation, procurement, approval ...).

The stages are one list for all projects, maintained by administrators. These files are plain archive copies:
they are not read by the AI and do not touch contracts, which keep their own upload and review."""
import secrets
import shutil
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
