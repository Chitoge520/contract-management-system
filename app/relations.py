"""Links between contracts: a contract renews an earlier one, or is a supplementary agreement to a main contract.
contracts.relation = renewal / supplement, contracts.parent_id = the earlier or main contract."""
import json

from fastapi import HTTPException

from . import access, auth, db

KINDS = ("renewal", "supplement")
_COLS = ("id, parent_id, relation, contract_no, title, title_zh, file_name, party_b, signing_kind, renewal_no, signing_date, "
         "start_date, end_date, currency, total_amount, status, uploaded_at")


def check(user, relation, parent_id, cid=None):
    """(relation, parent id) from a request, or (None, None) for no link."""
    if not relation and not parent_id:
        return None, None
    if relation not in KINDS or not parent_id:
        raise HTTPException(400, "请选择关联方式和关联的合同 / Choose both the kind of link and the contract")
    try:
        pid = int(parent_id)
    except (TypeError, ValueError):
        raise HTTPException(400, "Invalid contract")
    parent = db.q("SELECT id, relation, parent_id FROM contracts WHERE id=?", (pid,), one=True)
    if not parent or not access.can_view(user, pid):
        raise HTTPException(404, "关联的合同不存在或无权查看 / Contract not found")
    if parent["relation"] == "supplement":
        raise HTTPException(400, "不能关联到补充协议，请选择其主合同 / Choose the main contract, not a supplementary agreement")
    if cid is not None:
        if relation == "supplement" and db.q("SELECT 1 FROM contracts WHERE parent_id=?", (cid,), one=True):
            raise HTTPException(400, "该合同下已有续签或补充协议，不能改为补充协议 / "
                                     "Other contracts are linked to this one, so it cannot become a supplementary agreement")
        up = pid
        while up:      # the chain above the parent must not contain this contract
            if up == cid:
                raise HTTPException(400, "不能关联到自己或自己的后续合同 / A contract cannot follow itself")
            r = db.q("SELECT parent_id FROM contracts WHERE id=?", (up,), one=True)
            up = r and r["parent_id"]
    return relation, pid


def apply_signing(cid):
    """A contract linked as a renewal is a renewal; its number follows the earlier contract if none is known.
    Called when the link is set and again after the AI has read the contract."""
    r = db.q("SELECT relation, parent_id, data_json, signing_kind, renewal_no FROM contracts WHERE id=?", (cid,), one=True)
    if not r or r["relation"] != "renewal" or not r["parent_id"] or not r["data_json"]:
        return
    data = json.loads(r["data_json"])
    old = json.loads(r["data_json"])
    basic = data.setdefault("basic", {})
    p = db.q("SELECT signing_kind, renewal_no FROM contracts WHERE id=?", (r["parent_id"],), one=True)
    basic["signing_kind"] = "renewal"
    if not basic.get("renewal_no"):
        basic["renewal_no"] = 1 if p["signing_kind"] == "new" else p["renewal_no"] + 1 if p["renewal_no"] else None
    changes = auth.diff(old, data)
    if changes:
        db.save_data(cid, data)
        auth.log(None, "edit", cid, {"changes": changes, "reopened": False})


def family(user, cid):
    """All contracts linked with this one, directly or not, in order: each contract, its supplementary agreements, then
    its renewals. ([rows], number of linked contracts this user may not see)"""
    rows, todo = {}, [cid]
    while todo:
        marks = ",".join("?" * len(todo))
        found = db.q(f"SELECT {_COLS} FROM contracts WHERE id IN ({marks}) OR parent_id IN ({marks}) "
                     f"OR id IN (SELECT parent_id FROM contracts WHERE id IN ({marks}))", todo * 3)
        todo = [r["id"] for r in found if r["id"] not in rows]
        rows.update({r["id"]: r for r in found if r["id"] not in rows})
    if len(rows) < 2:
        return [], 0
    out, seen = [], set()

    def add(r):
        if r["id"] in seen:
            return
        seen.add(r["id"])
        out.append(r)
        kids = [k for k in rows.values() if k["parent_id"] == r["id"]]
        for k in sorted(kids, key=lambda k: (k["relation"] != "supplement", k["signing_date"] or k["start_date"] or k["uploaded_at"] or "", k["id"])):
            add(k)

    for r in sorted(rows.values(), key=lambda r: r["id"]):
        if r["parent_id"] not in rows:
            add(r)
    shown = [r for r in out if access.can_view(user, r["id"])]
    ids = {r["id"] for r in shown}
    for r in shown:
        r["parent_hidden"] = bool(r["parent_id"]) and r["parent_id"] not in ids
        if r["parent_hidden"]:
            r["parent_id"] = None
    return shown, len(out) - len(shown)
