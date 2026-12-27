"""Supplier list: matching a contract's party B to a supplier, and importing the company's supplier workbook.

Tax numbers and contact details stay in this database: they are shown on the suppliers page only, never written to
the audit log and never sent to the AI service.
"""
import io
import re
import unicodedata

from fastapi import HTTPException

from . import db

FIELDS = {"name": 200, "former_names": 500, "category": 200, "contact_name": 300, "phone": 300, "email": 300,
          "tax_no": 60, "note": 500}
# legal forms and filler words that differ between a contract and the list ("PortumIT LTD" / "Portum IT Ltd.")
_FORMS = {"co", "ltd", "limited", "inc", "llc", "corp", "corporation", "company", "gmbh", "bv", "plc"}


# ---------------- names ----------------
def key(name):
    """Comparable form of a company name: no case, punctuation, spaces or legal form."""
    s = unicodedata.normalize("NFKC", str(name or "")).lower()
    return "".join(w for w in re.split(r"[\W_]+", s) if w and w not in _FORMS)


def _split_tail(text):
    """("Kaibour (Shanghai) Ltd.", "KAIBOUR (SHANGHAI) CO., LTD.") for "Kaibour (Shanghai) Ltd. (KAIBOUR (SHANGHAI) CO., LTD.)"."""
    s = unicodedata.normalize("NFKC", str(text or "")).strip()
    if not s.endswith(")"):
        return s, ""
    depth = 0
    for i in range(len(s) - 1, -1, -1):
        depth += (s[i] == ")") - (s[i] == "(")
        if depth == 0:
            return s[:i].strip(), s[i + 1:-1].strip()
    return s, ""


def _names(row):
    return [row["name"]] + [x for x in re.split(r"[\n;]+", row.get("former_names") or "") if x.strip()]


def _index(rows):
    """{key: set of supplier ids} over current and former names, with and without a remark in brackets at the end."""
    out = {}
    for r in rows:
        for n in _names(r):
            for k in {key(n), key(_split_tail(n)[0])}:
                if len(k) >= 3:
                    out.setdefault(k, set()).add(r["id"])
    return out


def match(text, index=None):
    """Supplier id for a party name, only if the name is the same and exactly one supplier has it; otherwise None."""
    if not text:
        return None
    if index is None:
        index = _index(db.q("SELECT id, name, former_names FROM suppliers"))
    head, tail = _split_tail(text)
    found = set()
    for k in {key(text), key(head), key(tail)}:
        found |= index.get(k, set())
    return found.pop() if len(found) == 1 else None


def link(cid, renamed=False):
    """Set the supplier of a contract from its party B, if none is set (or if party B was just changed)."""
    r = db.q("SELECT party_b, supplier_id FROM contracts WHERE id=?", (cid,), one=True)
    if not r or (r["supplier_id"] and not renamed):
        return
    sid = match(r["party_b"])
    if sid and sid != r["supplier_id"]:
        db.ex("UPDATE contracts SET supplier_id=? WHERE id=?", (sid, cid))


def link_missing():
    """After suppliers were added or renamed: contracts that have no supplier yet."""
    index = _index(db.q("SELECT id, name, former_names FROM suppliers"))
    n = 0
    for r in db.q("SELECT id, party_b FROM contracts WHERE supplier_id IS NULL AND party_b IS NOT NULL"):
        sid = match(r["party_b"], index)
        if sid:
            db.ex("UPDATE contracts SET supplier_id=? WHERE id=?", (sid, r["id"]))
            n += 1
    return n


# ---------------- one supplier ----------------
def get(sid):
    r = db.q("SELECT * FROM suppliers WHERE id=?", (sid,), one=True)
    if not r:
        raise HTTPException(404, "Supplier not found")
    return r


def _clean(field, v):
    if v is None:
        return None
    if not isinstance(v, str):
        raise HTTPException(400, f"Invalid {field}")
    lines = [" ".join(x.split()) for x in v.replace("\r", "\n").split("\n")]
    s = "\n".join(x for x in lines if x)
    if field == "name":
        s = " ".join(s.split())
    if len(s) > FIELDS[field]:
        raise HTTPException(400, f"内容过长（最多 {FIELDS[field]} 字） / Too long ({FIELDS[field]} characters at most)")
    return s or None


def _check_name(name, sid=None):
    if not name:
        raise HTTPException(400, "供应商名称不能为空 / Supplier name required")
    k = key(name) or name.lower()
    for r in db.q("SELECT id, name FROM suppliers"):
        if r["id"] != sid and (key(r["name"]) or r["name"].lower()) == k:
            raise HTTPException(400, f"已有同名供应商：{r['name']} / This supplier already exists: {r['name']}")


def create(body, who):
    v = {f: _clean(f, body.get(f)) for f in FIELDS}
    _check_name(v["name"])
    sid = db.ex(f"INSERT INTO suppliers ({', '.join(FIELDS)}, active, created_at, created_by, updated_at) "
                f"VALUES ({', '.join('?' * len(FIELDS))}, 1, ?, ?, ?)", (*v.values(), db.now(), who, db.now()))
    link_missing()
    return get(sid)


def update(sid, body):
    """(supplier, names of the changed fields)"""
    old = get(sid)
    v = {f: _clean(f, body[f]) for f in FIELDS if f in body}
    if "name" in v:
        _check_name(v["name"], sid)
    if "active" in body:
        v["active"] = 1 if body["active"] else 0
    changed = [f for f in v if v[f] != old[f]]
    if changed:
        db.ex(f"UPDATE suppliers SET {', '.join(f + '=?' for f in changed)}, updated_at=? WHERE id=?",
              (*[v[f] for f in changed], db.now(), sid))
        if {"name", "former_names"} & set(changed):
            link_missing()
    return get(sid), changed


def delete(sid):
    s = get(sid)
    n = db.q("SELECT count(*) n FROM contracts WHERE supplier_id=?", (sid,), one=True)["n"]
    if n:
        raise HTTPException(400, f"该供应商已关联 {n} 份合同，不能删除，可改为停用 / "
                                 f"{n} contracts belong to this supplier; deactivate it instead")
    db.ex("DELETE FROM suppliers WHERE id=?", (sid,))
    return s


# ---------------- workbook ----------------
HEADERS = {"name": ("supplier name", "供应商名称", "供应商"), "category": ("main supply material", "主要供应", "类别", "供应内容"),
           "contact_name": ("contact person name", "contact person", "联系人"), "phone": ("contact telephone", "telephone", "phone", "联系电话", "电话"),
           "email": ("contact email", "email", "邮箱"), "tax_no": ("company tax number", "tax number", "税号", "公司税号")}


def _cell(c):
    """(text that counts, crossed-out text) of a cell. Runs without their own font have the font of the cell."""
    from openpyxl.cell.rich_text import CellRichText, TextBlock
    v = c.value
    if v is None:
        return "", ""
    base = bool(c.font and c.font.strike)
    keep, gone = [], []
    for part in (v if isinstance(v, CellRichText) else [v]):
        if isinstance(part, TextBlock):
            struck, text = bool(part.font and part.font.strike), part.text
        else:
            struck, text = base, str(int(part)) if isinstance(part, float) and part == int(part) else str(part)
        (gone if struck else keep).append(text)
    tidy = lambda s: "\n".join(x for x in (" ".join(l.split()) for l in s.splitlines()) if x)
    out = [tidy("".join(x)) for x in (keep, gone)]
    return tuple(s if re.search(r"\w", s) else "" for s in out)   # "-------" means empty


def israeli_id_ok(s):
    """Check digit of a 9-digit Israeli company or personal number."""
    t = 0
    for i, ch in enumerate(s):
        n = int(ch) * (1 + i % 2)
        t += n if n < 10 else n - 9
    return t % 10 == 0


def parse(content):
    """Rows of the supplier workbook: [{field: text}], one per supplier. Crossed-out text is left out; a crossed-out
    name becomes the former name. Rows with the same company name are joined."""
    from openpyxl import load_workbook
    try:
        ws = load_workbook(io.BytesIO(content), rich_text=True).worksheets[0]
    except Exception:
        raise HTTPException(400, "无法读取该文件，请上传 .xlsx 文件 / Cannot read this file; upload an .xlsx file")
    cols, start = {}, 0
    for row in ws.iter_rows(min_row=1, max_row=min(ws.max_row, 10)):
        heads = {c.column: " ".join(str(c.value).split()).lower() for c in row if c.value is not None}
        cols = {f: next((col for col, h in heads.items() if h in names), None) for f, names in HEADERS.items()}
        if cols["name"]:
            start = row[0].row + 1
            break
    if not start:
        raise HTTPException(400, "未找到“Supplier name”列 / Column “Supplier name” not found")
    note_col = max(c for c in cols.values() if c) + 1
    out, by_key = [], {}
    for r in range(start, min(ws.max_row, start + 20000) + 1):
        get_ = lambda col: _cell(ws.cell(r, col)) if col else ("", "")
        name, former = get_(cols["name"])
        name = " ".join(name.split())
        if not name:
            continue
        item = {f: get_(cols[f])[0] for f in HEADERS}
        item["email"] = item["email"].replace("<", "").replace(">", "")
        item["name"], item["former_names"], item["note"] = name, " ".join(former.split()), get_(note_col)[0]
        if former and re.search(r"update.*name", item["note"], re.I):
            item["note"] = ""      # done: the crossed-out name is now the former name
        m = re.search(r"previously named\s+(.+)", item["note"], re.I)
        if m:
            item["former_names"] = "\n".join(x for x in (item["former_names"], m.group(1).strip()) if x)
            item["note"] = ""
        if re.fullmatch(r"\d{8}", item["tax_no"]) and israeli_id_ok("0" + item["tax_no"]):
            item["tax_no"] = "0" + item["tax_no"]     # Excel dropped the leading zero
        same = by_key.get(key(name) or name.lower())
        if same:
            for f in ("category", "contact_name", "phone", "email", "note"):
                have = same[f].split("\n") if same[f] else []
                same[f] = "\n".join(have + [x for x in item[f].split("\n") if x and x not in have])
            same["joined"] = same.get("joined", 1) + 1
            continue
        by_key[key(name) or name.lower()] = item
        out.append(item)
    if not out:
        raise HTTPException(400, "文件中没有供应商 / No suppliers in this file")
    return out


def import_rows(items, who):
    """Add new suppliers, update known ones (same current or former name). Empty cells never clear a value and nobody
    is removed. Returns counts and points to check; the points carry names only, no tax numbers."""
    added = updated = 0
    for it in items:
        for f in FIELDS:
            if len(it.get(f) or "") > FIELDS[f]:
                raise HTTPException(400, f"“{it['name'][:60]}”的内容过长 / Text too long for “{it['name'][:60]}”")
    with db.tx() as c:
        known = [dict(r) for r in c.execute("SELECT * FROM suppliers")]
        index = {}
        for r in known:
            for n in _names(r):
                index.setdefault(key(n) or n.lower(), r)
        for it in items:
            cur = next((index[k] for k in (key(n) or n.lower() for n in _names(it)) if k in index), None)
            if cur is None:
                c.execute(f"INSERT INTO suppliers ({', '.join(FIELDS)}, active, created_at, created_by, updated_at) "
                          f"VALUES ({', '.join('?' * len(FIELDS))}, 1, ?, ?, ?)",
                          (*[it.get(f) or None for f in FIELDS], db.now(), who, db.now()))
                added += 1
                continue
            new = {f: it[f] for f in FIELDS if it.get(f) and it[f] != cur[f]}
            if new:
                c.execute(f"UPDATE suppliers SET {', '.join(f + '=?' for f in new)}, updated_at=? WHERE id=?",
                          (*new.values(), db.now(), cur["id"]))
                updated += 1
    taxes = {}
    for it in items:
        if it["tax_no"]:
            taxes.setdefault(it["tax_no"], []).append(it["name"])
    return {"rows": sum(it.get("joined", 1) for it in items), "added": added, "updated": updated, "linked": link_missing(),
            "joined": [it["name"] for it in items if it.get("joined")],
            "same_tax": [names for names in taxes.values() if len(names) > 1],
            "bad_tax": [it["name"] for it in items if re.fullmatch(r"\d{9}", it["tax_no"]) and not israeli_id_ok(it["tax_no"])]}
