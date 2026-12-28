"""Users, login sessions, roles and the audit log."""
import hashlib
import hmac
import json
import secrets
from datetime import datetime, timedelta

from fastapi import Depends, HTTPException, Request

from . import db

SESSION_COOKIE = "cms_session"
SESSION_HOURS = 12      # a login never lasts longer than this
IDLE_MINUTES = 30       # signed out after this long without any request (no page of the system open)
# Every action an administrator can grant or withhold per role.
PERMISSIONS = [
    # modules: which parts of the system a role can open (see MODULES)
    "module.projects",       # projects page, project of a contract
    "module.suppliers",      # suppliers page
    "module.payments",       # payment tracking: payment nodes, payment records and proof files
    "contract.upload",       # upload contracts
    "contract.edit",         # edit extracted data, notes, contract status
    "contract.review",       # confirm / undo review
    "contract.reprocess",    # re-read text / re-run AI extraction
    "contract.assign_dept",  # change which departments a contract belongs to
    "contract.delete",       # delete contracts
    "contract.download",     # download the original file
    "contract.export",       # export to Excel
    "payment.record",        # record payment of a payment node, add / remove proof files
    "project.manage",        # create, rename and delete projects
    "supplier.manage",       # add, change, import suppliers; see their tax numbers
    "ai.use",                # use the AI assistant
    "audit.view",            # view the audit log
]
BUILTIN_ROLES = {
    "admin": ("管理员", PERMISSIONS),
    "editor": ("编辑", ["contract.upload", "contract.edit", "contract.review", "contract.reprocess",
                        "contract.assign_dept", "contract.download", "contract.export", "payment.record", "project.manage", "ai.use",
                        "module.projects", "module.payments", "module.suppliers", "supplier.manage",
                        "audit.view"]),
    "viewer": ("只读", ["module.projects", "module.payments", "module.suppliers", "contract.download", "contract.export", "ai.use", "audit.view"]),
}
# Modules that can be closed company-wide, per role or per person. The contract ledger is the core and always open.
# A module counts only if all three allow it; actions that belong to a closed module are removed too.
MODULES = {"projects": "module.projects", "suppliers": "module.suppliers", "payments": "module.payments", "ai": "ai.use", "audit": "audit.view"}
MODULE_ACTIONS = {"project.manage": "module.projects", "payment.record": "module.payments", "supplier.manage": "module.suppliers"}

def init():
    """Make sure the built-in roles exist (tables: see schema.py)."""
    with db._lock, db.connect() as c:
        for key, (name, perms) in BUILTIN_ROLES.items():
            if not c.execute("SELECT 1 FROM roles WHERE key=?", (key,)).fetchone():
                c.execute("INSERT INTO roles (key, name, permissions, builtin, created_at) VALUES (?,?,?,1,?)",
                          (key, name, json.dumps(perms), db.now()))
        c.commit()


# ---------------- roles & permissions ----------------
def role(key):
    r = db.q("SELECT * FROM roles WHERE key=?", (key,), one=True)
    if r:
        r["permissions"] = PERMISSIONS if key == "admin" else [p for p in json.loads(r["permissions"]) if p in PERMISSIONS]
    return r


def roles():
    out = db.q("SELECT * FROM roles ORDER BY builtin DESC, created_at")
    for r in out:
        r["permissions"] = PERMISSIONS if r["key"] == "admin" else [p for p in json.loads(r["permissions"]) if p in PERMISSIONS]
        r["users"] = db.q("SELECT count(*) n FROM users WHERE role=?", (r["key"],), one=True)["n"]
    return out


def disabled_modules():
    """Modules switched off for the whole company (Settings → module management)."""
    from . import llm
    return [m for m in (llm.load_config().get("modules_disabled") or []) if m in MODULES]


def modules_list(raw):
    try:
        return [m for m in json.loads(raw or "[]") if m in MODULES]
    except (TypeError, ValueError):
        return []


def user_modules_off(user):
    return modules_list(user.get("modules_off"))


def dept_modules_off(user):
    """Modules switched off for the user's department (Module management → per department)."""
    if not user.get("department_id"):
        return []
    d = db.q("SELECT modules_off FROM departments WHERE id=?", (user["department_id"],), one=True)
    return modules_list(d["modules_off"]) if d else []


def perms_of(user):
    if user.get("role") == "admin":
        perms = list(PERMISSIONS)
        off = set(disabled_modules())                      # admins are only limited by the company-wide switches
    else:
        r = role(user.get("role"))
        perms = list(r["permissions"]) if r else []
        off = set(disabled_modules()) | set(dept_modules_off(user)) | set(user_modules_off(user))
    closed = {MODULES[m] for m in off}
    perms = [p for p in perms if p not in closed]
    return [p for p in perms if MODULE_ACTIONS.get(p) is None or MODULE_ACTIONS[p] in perms]


def modules_of(user):
    perms = perms_of(user)
    return [m for m, p in MODULES.items() if p in perms]


# ---------------- passwords ----------------
def hash_password(pw: str) -> str:
    salt = secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), salt.encode(), 200_000).hex()
    return f"pbkdf2${salt}${h}"


_DUMMY_HASH = None


def dummy_check(pw: str):
    """Spend the same time as a real password check, so a wrong account name cannot be told from a wrong password."""
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = hash_password(secrets.token_urlsafe(12))
    check_password(pw or "", _DUMMY_HASH)
    return False


def check_password(pw: str, stored: str) -> bool:
    try:
        _, salt, h = stored.split("$")
    except ValueError:
        return False
    calc = hashlib.pbkdf2_hmac("sha256", pw.encode("utf-8"), salt.encode(), 200_000).hex()
    return hmac.compare_digest(calc, h)


PASSWORD_MIN = 10
PASSWORD_RULE = ("密码至少 10 位，且必须同时包含大写字母、小写字母、数字和符号 / Password needs at least 10 characters "
                 "with upper-case and lower-case letters, digits and symbols")


def validate_password(pw: str, old_hash: str = None):
    """Password strength (intranet and internet standards together): 10+ characters with upper case, lower case,
    digits and symbols; a new password must differ from the current one."""
    import re
    if not pw or len(pw) < PASSWORD_MIN or len(pw) > 128 or not re.search(r"[A-Z]", pw) or not re.search(r"[a-z]", pw) \
            or not re.search(r"\d", pw) or not re.search(r"[^A-Za-z0-9]", pw) or re.search(r"\s", pw):
        raise HTTPException(400, PASSWORD_RULE)
    if old_hash and check_password(pw, old_hash):
        raise HTTPException(400, "新密码不能与原密码相同 / The new password must differ from the current one")


# ---------------- field rules ----------------
import re as _re
USERNAME_RE = _re.compile(r"^[A-Za-z0-9]{3,32}$")
EMPLOYEE_NO_RE = _re.compile(r"^[A-Za-z0-9-]{1,32}$")


def validate_username(name: str):
    if not USERNAME_RE.match(name or ""):
        raise HTTPException(400, "用户名只能包含英文字母和数字，长度 3-32 位，不能有空格或特殊字符 / "
                                 "Username: 3-32 letters or digits only, no spaces or symbols")
    if db.q("SELECT 1 FROM users WHERE lower(username)=lower(?)", (name,), one=True):
        raise HTTPException(400, "用户名已被使用 / Username already taken")


def normalize_employee_no(no):
    return (no or "").strip()


def validate_employee_no(no: str, exclude_user_id=None):
    if not EMPLOYEE_NO_RE.match(no or ""):
        raise HTTPException(400, "工号必填，只能包含字母、数字和“-”，最长 32 位 / "
                                 "Employee ID is required: letters, digits and '-' only, max 32")
    row = db.q("SELECT id FROM users WHERE lower(employee_no)=lower(?)", (no,), one=True)
    if row and row["id"] != exclude_user_id:
        raise HTTPException(400, "该工号已存在 / This employee ID already exists")


# ---------------- users ----------------
def public_user(u):
    if not u:
        return None
    out = {k: u.get(k) for k in ("id", "username", "display_name", "role", "active", "created_at", "last_login",
                                  "department_id", "position", "ai_daily_questions", "ai_daily_tokens",
                                  "employee_no", "status")}
    out["must_change_password"] = bool(u.get("must_change_password"))
    dept = db.q("SELECT name, see_all FROM departments WHERE id=?", (u.get("department_id"),), one=True) \
        if u.get("department_id") else None
    out["department_name"] = dept["name"] if dept else None
    r = role(u.get("role"))
    out["role_name"] = r["name"] if r else u.get("role")
    out["permissions"] = perms_of(u)
    out["modules"] = modules_of(u)
    out["modules_off"] = user_modules_off(u)
    out["sees_all"] = u.get("role") == "admin" or bool(dept and dept["see_all"])
    return out


def user_count():
    return db.q("SELECT count(*) n FROM users", one=True)["n"]


def _username_from_employee_no(employee_no):
    """People sign in with their employee ID; the internal user name is derived from it (kept unique)."""
    base, n = employee_no, 1
    name = base
    while db.q("SELECT 1 FROM users WHERE lower(username)=lower(?)", (name,), one=True):
        n += 1
        name = f"{base}-{n}"
    return name


def create_user(username, password, role="viewer", display_name=None, employee_no=None, status="active",
                must_change=False):
    employee_no = normalize_employee_no(employee_no)
    validate_employee_no(employee_no)
    username = (username or "").strip()
    if username:  # still accepted from older clients / scripts
        validate_username(username)
    else:
        username = _username_from_employee_no(employee_no)
    if not db.q("SELECT 1 FROM roles WHERE key=?", (role,), one=True):
        raise HTTPException(400, "Invalid role")
    validate_password(password)
    display_name = (display_name or "").strip()
    if len(display_name) > 50:
        raise HTTPException(400, "姓名不能超过 50 个字 / Name: 50 characters at most")
    uid = db.ex("INSERT INTO users (username, display_name, password_hash, role, active, created_at, employee_no, status, "
                "must_change_password) VALUES (?,?,?,?,1,?,?,?,?)",
                (username, display_name or username, hash_password(password), role, db.now(), employee_no, status,
                 1 if must_change else 0))
    return db.q("SELECT * FROM users WHERE id=?", (uid,), one=True)


def find_login(account):
    """The user who signs in with this employee ID (any letter case). The employee ID always wins; the old user name
    still works as long as it is nobody's employee ID, so people who are used to it are not locked out."""
    account = (account or "").strip()
    if not account:
        return None
    return db.q("SELECT * FROM users WHERE lower(employee_no)=lower(?)", (account,), one=True) \
        or db.q("SELECT * FROM users WHERE lower(username)=lower(?)", (account,), one=True)


# ---------------- sessions ----------------
def new_session(user_id):
    token = secrets.token_urlsafe(32)
    exp = _ts(datetime.now() + timedelta(hours=SESSION_HOURS))
    db.ex("INSERT INTO sessions (token, user_id, created_at, expires_at, last_seen) VALUES (?,?,?,?,?)",
          (token, user_id, db.now(), exp, db.now()))
    db.ex("DELETE FROM sessions WHERE expires_at < ? OR coalesce(last_seen, created_at) < ?", (db.now(), _idle_cutoff()))
    return token


def _ts(dt):
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _idle_cutoff():
    return _ts(datetime.now() - timedelta(minutes=IDLE_MINUTES))


def end_session(token):
    db.ex("DELETE FROM sessions WHERE token=?", (token,))


# a person whose password was set by an administrator can only reach these until they change it
PASSWORD_CHANGE_PATHS = {"/api/auth/state", "/api/auth/password", "/api/auth/logout"}


def current_user(request: Request):
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        row = db.q("SELECT u.*, s.last_seen AS session_last_seen FROM sessions s JOIN users u ON u.id=s.user_id "
                   "WHERE s.token=? AND s.expires_at>=? AND coalesce(s.last_seen, s.created_at)>=? "
                   "AND u.active=1 AND u.status='active'", (token, db.now(), _idle_cutoff()), one=True)
        if row:
            if row.get("must_change_password") and request.url.path not in PASSWORD_CHANGE_PATHS:
                raise HTTPException(403, "请先修改初始密码 / Please change your password first")
            # an open page keeps polling, which keeps the login alive; write at most once a minute
            if (row.pop("session_last_seen") or "") < _ts(datetime.now() - timedelta(seconds=60)):
                db.ex("UPDATE sessions SET last_seen=? WHERE token=?", (db.now(), token))
            return row
    raise HTTPException(401, "请先登录 / Please sign in")


def require(perm):
    """Dependency: 'admin' = administrators only; otherwise a permission from PERMISSIONS."""
    def dep(user=Depends(current_user)):
        ok = user["role"] == "admin" if perm == "admin" else perm in perms_of(user)
        if not ok:
            raise HTTPException(403, "没有权限，请联系管理员 / Permission denied")
        return user
    return dep


# ---------------- audit ----------------
def contract_label(cid):
    r = db.q("SELECT contract_no, title, file_name FROM contracts WHERE id=?", (cid,), one=True)
    if not r:
        return None
    return r["contract_no"] or r["title"] or r["file_name"]


def log(user, action, contract_id=None, detail=None, label=None):
    from .security import current_ip
    db.ex("INSERT INTO audit_log (ts, user_id, username, action, contract_id, contract_label, detail, ip) "
          "VALUES (?,?,?,?,?,?,?,?)",
          (db.now(), user["id"] if user else None,
           (user.get("display_name") or user.get("username")) if user else None,
           action, contract_id, label or (contract_label(contract_id) if contract_id else None),
           json.dumps(detail, ensure_ascii=False) if detail is not None else None, current_ip.get()))


def _flatten(obj, prefix="", out=None):
    out = {} if out is None else out
    if isinstance(obj, dict):
        for k, v in obj.items():
            _flatten(v, f"{prefix}.{k}" if prefix else k, out)
    elif isinstance(obj, list):
        if not obj:
            out[prefix] = []
        for i, v in enumerate(obj):
            _flatten(v, f"{prefix}[{i}]", out)
    else:
        out[prefix] = obj
    return out


def _norm(v):
    if v is None or v == "" or v == []:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip()
    try:
        return float(s.replace(",", "")) if s.replace(",", "").replace(".", "", 1).lstrip("-").isdigit() else s
    except ValueError:
        return s


def diff(old, new, limit=300):
    """Field-level changes between two extraction dicts: [{path, old, new}]."""
    a, b = _flatten(old or {}), _flatten(new or {})
    changes = []
    for path in sorted(set(a) | set(b), key=lambda p: (p.split("[")[0], p)):
        if _norm(a.get(path)) != _norm(b.get(path)):
            changes.append({"path": path, "old": a.get(path), "new": b.get(path)})
            if len(changes) >= limit:
                break
    return changes
