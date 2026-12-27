"""Departments, positions and who may see which contract and which project.

Rules
- Admins, and members of a department marked "see all contracts", see every contract.
- A contract assigned to one or more departments is visible to members of those departments.
- A contract with no department is company-wide: everyone can see it.
- New uploads default to the uploader's department.
- Projects (with their budget and archived files) follow the same rules through project_departments. Contract and project
  are checked separately: seeing a project does not open its contracts, and the other way round.
"""
from fastapi import HTTPException

from . import db

def department(dept_id):
    if not dept_id:
        return None
    return db.q("SELECT * FROM departments WHERE id=?", (dept_id,), one=True)


def sees_all(user) -> bool:
    if user["role"] == "admin":
        return True
    d = department(user.get("department_id"))
    return bool(d and d["see_all"])


def visible_sql(user, alias="contracts"):
    """SQL condition (and args) limiting a query on the contracts table to what this user may see."""
    if sees_all(user):
        return "1=1", []
    cond = (f"(NOT EXISTS (SELECT 1 FROM contract_departments cd WHERE cd.contract_id={alias}.id)"
            f" OR EXISTS (SELECT 1 FROM contract_departments cd WHERE cd.contract_id={alias}.id AND cd.department_id=?))")
    return cond, [user.get("department_id") or -1]


def can_view(user, cid) -> bool:
    cond, args = visible_sql(user, "c")
    return bool(db.q(f"SELECT 1 FROM contracts c WHERE c.id=? AND {cond}", [cid] + args, one=True))


def visible_ids(user):
    cond, args = visible_sql(user, "c")
    return [r["id"] for r in db.q(f"SELECT c.id FROM contracts c WHERE {cond}", args)]


def departments_of(cid):
    return db.q("SELECT d.id, d.name FROM contract_departments cd JOIN departments d ON d.id=cd.department_id "
                "WHERE cd.contract_id=? ORDER BY d.name", (cid,))


def departments_map(ids):
    """{contract_id: [{"id","name"}...]} for many contracts at once."""
    out = {i: [] for i in ids}
    if not ids:
        return out
    marks = ",".join("?" * len(ids))
    for r in db.q(f"SELECT cd.contract_id cid, d.id, d.name FROM contract_departments cd "
                  f"JOIN departments d ON d.id=cd.department_id WHERE cd.contract_id IN ({marks}) ORDER BY d.name", ids):
        out[r["cid"]].append({"id": r["id"], "name": r["name"]})
    return out


def set_departments(cid, dept_ids):
    dept_ids = sorted({int(x) for x in dept_ids or []})
    for d in dept_ids:
        if not department(d):
            raise HTTPException(400, f"Department {d} not found")
    with db._lock, db.connect() as c:
        c.execute("DELETE FROM contract_departments WHERE contract_id=?", (cid,))
        for d in dept_ids:
            c.execute("INSERT INTO contract_departments (contract_id, department_id) VALUES (?,?)", (cid, d))
        c.commit()
    return dept_ids


def assign_default(cid, user):
    """New uploads belong to the uploader's department (company-wide if the uploader has none)."""
    if user.get("department_id") and department(user["department_id"]):
        set_departments(cid, [user["department_id"]])


def require_view(user, cid):
    if not can_view(user, cid):
        raise HTTPException(404, "Contract not found")


# ---------------- projects ----------------
def projects_sql(user, alias="projects"):
    """SQL condition limiting a query on the projects table to what this user may see. No arguments: the only value
    is the department id, an integer."""
    if sees_all(user):
        return "1=1"
    did = int(user.get("department_id") or -1)
    return (f"(NOT EXISTS (SELECT 1 FROM project_departments pd WHERE pd.project_id={alias}.id)"
            f" OR EXISTS (SELECT 1 FROM project_departments pd WHERE pd.project_id={alias}.id AND pd.department_id={did}))")


def project_ids(user):
    return {r["id"] for r in db.q(f"SELECT id FROM projects WHERE {projects_sql(user)}")}


def project_departments(pid=None):
    """{project_id: [{"id","name"}...]} for one project or all."""
    out = {}
    for r in db.q("SELECT pd.project_id pid, d.id, d.name FROM project_departments pd JOIN departments d ON d.id=pd.department_id "
                  + ("WHERE pd.project_id=? " if pid else "") + "ORDER BY d.name", (pid,) if pid else ()):
        out.setdefault(r["pid"], []).append({"id": r["id"], "name": r["name"]})
    return out


def check_project_departments(user, raw):
    """Department ids from a request. People limited to their department must keep it, or they would lose the project."""
    try:
        ids = sorted({int(x) for x in raw or []})
    except (TypeError, ValueError):
        raise HTTPException(400, "Invalid department")
    for d in ids:
        if not department(d):
            raise HTTPException(400, f"Department {d} not found")
    if ids and not sees_all(user) and user.get("department_id") not in ids:
        raise HTTPException(400, "所属部门须包含您所在的部门 / The departments must include your own")
    return ids


def set_project_departments(pid, ids):
    with db._lock, db.connect() as c:
        c.execute("DELETE FROM project_departments WHERE project_id=?", (pid,))
        c.executemany("INSERT INTO project_departments (project_id, department_id) VALUES (?,?)", [(pid, d) for d in ids])
        c.commit()
