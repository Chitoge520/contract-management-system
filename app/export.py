"""Excel export: an overview that can be read on one screen, then payments, price items and the remaining details.
One language per file (the language of the page). The number in the first column is the same on every sheet."""
import io
import json
from datetime import date, datetime

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from . import db, payments, relations

ZH = {"type": {"software": "软件/开发", "purchase": "采购", "lease": "租赁", "service": "服务", "other": "其他"},
      "status": {"queued": "排队中", "reading": "识别文字中", "extracting": "AI 分析中", "review": "待复核", "confirmed": "已确认", "failed": "处理失败"},
      "life": {"draft": "待签署", "active": "履行中", "completed": "已完成", "terminated": "已终止"},
      "mode": {"one_time": "一次性", "monthly": "按月", "quarterly": "按季", "yearly": "按年", "staged": "分阶段", "per_order": "按次"},
      "match": {"exact": "一致", "close": "待核对", "none": "未匹配", "manual": "人工核对"},
      "yes": "是", "no": "否", "new": "新签", "renewal": "续签", "nth": "第 {n} 次续签", "supplement": "补充协议"}
EN = {"type": {"software": "Software / IT", "purchase": "Purchase", "lease": "Lease", "service": "Service", "other": "Other"},
      "status": {"queued": "Queued", "reading": "Reading text", "extracting": "AI extracting", "review": "To review", "confirmed": "Confirmed", "failed": "Failed"},
      "life": {"draft": "Not signed", "active": "In force", "completed": "Completed", "terminated": "Terminated"},
      "mode": {"one_time": "One payment", "monthly": "Monthly", "quarterly": "Quarterly", "yearly": "Yearly", "staged": "In stages", "per_order": "Per order"},
      "match": {"exact": "Same name", "close": "To check", "none": "Not found", "manual": "Checked"},
      "yes": "Yes", "no": "No", "new": "New", "renewal": "Renewal", "nth": "Renewal no. {n}", "supplement": "Supplement"}
_BAD = ("=", "+", "-", "@", "\t", "\r")
_LINE = Side(style="thin", color="D9DEE5")
AMOUNT, DAY = "#,##0.00", "yyyy-mm-dd"


def _day(v):
    try:
        return date.fromisoformat(v[:10]) if v else None
    except (TypeError, ValueError):
        return v


def _safe(v):
    """Text from contracts must never become an Excel formula."""
    return "'" + v if isinstance(v, str) and v.startswith(_BAD) else v


def _sheet(wb, title, cols, rows, freeze):
    """cols: [(heading, width, kind)], kind: "" text / "n" amount / "i" number / "d" date / "c" centred text."""
    ws = wb.create_sheet(title)
    ws.append([c[0] for c in cols])
    for r in rows:
        ws.append([_safe(v) for v in r])
    border = Border(bottom=_LINE)
    for i, (_h, width, _k) in enumerate(cols):
        ws.column_dimensions[get_column_letter(i + 1)].width = width
    for c in ws[1]:
        c.font, c.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="1F3A5F")
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[1].height = 32
    for row in ws.iter_rows(min_row=2):
        for c in row:
            kind = cols[c.column - 1][2]
            c.border = border
            c.alignment = Alignment(horizontal={"n": "right", "i": "center", "d": "center", "c": "center"}.get(kind, "left"),
                                    vertical="center", wrap_text=kind in ("", "c"))
            if kind in ("n", "d"):
                c.number_format = AMOUNT if kind == "n" else DAY
    ws.freeze_panes = freeze
    ws.auto_filter.ref = ws.dimensions
    ws.page_setup.orientation, ws.page_setup.paperSize, ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = "landscape", 9, 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = "1:1"
    return ws


def _paid(nodes, currency):
    """Paid so far: a number in the contract's currency, or text if other currencies were paid as well."""
    sums = {}
    for p in nodes:
        if payments.is_paid(p):
            cur = (p["currency"] or "").upper()
            sums[cur] = round(sums.get(cur, 0) + p["paid_amount"], 2)
    if not sums or set(sums) == {(currency or "").upper()}:
        return next(iter(sums.values()), 0)
    return "\n".join(f"{c} {v:,.2f}" for c, v in sorted(sums.items()))


def build(rows, user, lang, projects, with_payments):
    """rows: contracts (all columns). projects: {id: name} the user may see, None without the projects module."""
    zh = lang != "en"
    T, L = (ZH if zh else EN), (lambda a, b: a if zh else b)
    listed = {x["id"]: x["name"] for x in db.q("SELECT id, name FROM suppliers")}
    rows = relations.add_days(user, [dict(r) for r in rows], payments.today())
    wb = Workbook()
    wb.remove(wb.active)
    main, pays, items, more = [], [], [], []
    for n, r in enumerate(rows, 1):
        d = json.loads(r["data_json"]) if r.get("data_json") else {}
        title = (r["title_zh"] or r["title"] if zh else r["title"] or r["title_zh"]) or r["file_name"]
        party = listed.get(r["supplier_id"]) or r["party_b"]
        ident = [n, r["contract_no"], title, party]
        signing = T["supplement"] if r["relation"] == "supplement" else \
            T["nth"].format(n=r["renewal_no"]) if r["signing_kind"] == "renewal" and r["renewal_no"] else T.get(r["signing_kind"])
        mode = T["mode"].get(r["payment_mode"])
        if mode and r["period_amount"]:
            mode += f"\n{r['period_amount']:,.2f}" + (f" × {r['period_count']}" if r["period_count"] else "")
        todo = [x for x, on in (
            (L("供应商待核对", "Check supplier"), r["supplier_match"] == "close"),
            (L("未匹配供应商", "Supplier not found"), r["supplier_match"] == "none"),
            (L("缺签署日期", "No signing date"), not r["signing_date"]),
            (L("缺服务期限", "No service period"), not (r["start_date"] and r["end_date"])),
            (L("缺合同总额", "No total"), r["total_amount"] is None and not r["open_ended"])) if on]
        nodes = payments.for_contract(r["id"]) if with_payments else []
        main.append(ident[:3] + ([(projects or {}).get(r["project_id"])] if projects is not None else []) + [
            party, T["type"].get(r["contract_type"]), signing, _day(r["start_date"]), _day(r["end_date"]), r["days_left"],
            r["currency"], r["total_amount"], mode, {1: T["yes"], 0: T["no"]}.get(r["open_ended"])]
            + ([_paid(nodes, r["currency"]) if nodes else None, f"{sum(1 for p in nodes if payments.is_paid(p))} / {len(nodes)}" if nodes else None] if with_payments else [])
            + [T["life"].get(r["lifecycle_status"] or "active"), T["status"].get(r["status"]), L("、", ", ").join(todo)])
        for p in nodes:
            state = payments.STATE_TEXT[p["state"]].split(" ", 1)
            pays.append(ident + [p["seq"], (p["trigger_zh"] or p["trigger_en"]) if zh else (p["trigger_en"] or p["trigger_zh"]),
                                 p["percentage"], p["currency"], p["amount"], _day(p["due_date"]), state[0 if zh else -1],
                                 p["paid_amount"], _day(p["paid_date"]), len(p["files"]), p["recorded_by"], p["note"], p["due_rule"]])
        for it in db.q("SELECT * FROM line_items WHERE contract_id=? ORDER BY seq", (r["id"],)):
            items.append(ident + [it["seq"], (it["name_zh"] or it["name"]) if zh else (it["name"] or it["name_zh"]), it["quantity"], it["unit"],
                                  it["currency"], it["unit_price"], it["amount"], it["category"],
                                  it["name"] if zh else it["name_zh"], it["description"], it["page"]])
        a = d.get("amount") or {}
        more.append(ident[:3] + [d.get("summary_zh") if zh else d.get("summary_en") or d.get("summary_zh"), r["title"] if zh else r["title_zh"],
                    r["party_a"], r["party_b"], T["match"].get(r["supplier_match"]), _day(r["signing_date"]), _day(r["effective_date"]),
                    r["service_days"], (d.get("basic") or {}).get("term_text"), r["price_cap"], a.get("settlement_currency"),
                    a.get("tax_note"), r["notes"], r["uploaded_by"], _day(r["uploaded_at"]), r["confirmed_by"], _day(r["confirmed_at"]), r["file_name"]])

    no, ref, name, sup = (L("序号", "No."), 6, "i"), (L("合同号", "Contract no."), 17, ""), (L("合同名称", "Title"), 32, ""), (L("供应商", "Supplier"), 26, "")
    ws = _sheet(wb, L("合同总览", "Overview"), [no, ref, name] + ([(L("所属项目", "Project"), 30, "")] if projects is not None else []) + [
        sup, (L("合同类型", "Type"), 11, "c"), (L("签约类型", "Signing"), 12, "c"), (L("服务开始", "From"), 12, "d"), (L("服务结束", "To"), 12, "d"),
        (L("剩余天数", "Days left"), 9, "i"), (L("币种", "Currency"), 8, "c"), (L("合同总额", "Total"), 16, "n"),
        (L("付款方式", "Payment"), 17, "c"), (L("开口合同", "Open-ended"), 9, "c")]
        + ([(L("已付金额", "Paid"), 16, "n"), (L("付款进度", "Payments made"), 10, "c")] if with_payments else [])
        + [(L("合同状态", "Contract status"), 10, "c"), (L("复核状态", "Review"), 10, "c"), (L("待补充或核对", "To complete"), 24, "")], main, "D2")
    for col in ws.iter_cols(min_row=2, min_col=ws.max_column, max_col=ws.max_column):
        for c in col:
            c.font = Font(color="B45309")
    if with_payments:
        _sheet(wb, L("付款计划", "Payments"), [no, ref, name, sup, (L("期次", "Node"), 6, "i"), (L("付款条件", "Condition"), 34, ""), (L("比例 %", "%"), 8, "i"),
               (L("币种", "Currency"), 8, "c"), (L("计划金额", "Planned"), 15, "n"), (L("计划日期", "Due"), 12, "d"), (L("付款状态", "Status"), 11, "c"),
               (L("实付金额", "Paid"), 15, "n"), (L("付款日期", "Paid on"), 12, "d"), (L("凭证数", "Proofs"), 8, "i"), (L("登记人", "Recorded by"), 11, "c"),
               (L("备注", "Note"), 24, ""), (L("付款期限（合同原文）", "Due rule in the contract"), 40, "")], pays, "D2")
    _sheet(wb, L("金额明细", "Price items"), [no, ref, name, sup, (L("明细序号", "Item no."), 8, "i"), (L("项目", "Item"), 34, ""), (L("数量", "Qty"), 9, "i"), (L("单位", "Unit"), 10, "c"),
           (L("币种", "Currency"), 8, "c"), (L("单价", "Unit price"), 14, "n"), (L("金额", "Amount"), 15, "n"), (L("类别", "Category"), 20, ""),
           (L("英文名称", "Chinese name"), 34, ""), (L("说明", "Description"), 50, ""), (L("页码", "Page"), 7, "i")], items, "D2")
    _sheet(wb, L("其他信息", "Details"), [no, ref, name, (L("合同摘要", "Summary"), 70, ""), (L("英文名称", "Chinese title"), 32, ""), (L("甲方", "Party A"), 28, ""),
           (L("乙方（合同原文）", "Party B as written"), 30, ""), (L("供应商匹配", "Supplier match"), 11, "c"), (L("签署日期", "Signed"), 12, "d"), (L("生效日期", "Effective"), 12, "d"),
           (L("服务总天数", "Service days"), 9, "i"), (L("期限（合同原文）", "Term as written"), 44, ""), (L("金额上限", "Price cap"), 14, "n"), (L("结算币种", "Settled in"), 9, "c"),
           (L("税费说明", "Tax"), 30, ""), (L("备注", "Notes"), 30, ""), (L("上传人", "Uploaded by"), 11, "c"), (L("上传日期", "Uploaded"), 12, "d"),
           (L("复核人", "Reviewed by"), 11, "c"), (L("复核日期", "Reviewed"), 12, "d"), (L("文件名", "File"), 40, "")], more, "D2")
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf, L("合同台账", "contracts") + f"_{datetime.now():%Y%m%d_%H%M}.xlsx"


def payment_list(records):
    """The payment records of a project as an Excel file (bytes), for the project archive."""
    wb = Workbook()
    wb.remove(wb.active)
    _sheet(wb, "付款记录", [("序号", 6, "i"), ("合同号", 17, ""), ("合同名称", 34, ""), ("期次", 6, "i"), ("付款条件", 36, ""), ("币种", 8, "c"),
           ("计划金额", 15, "n"), ("实付金额", 15, "n"), ("付款日期", 12, "d"), ("付款状态", 11, "c"), ("登记人", 11, "c"), ("备注", 26, ""), ("附件", 44, "")],
           [[n, r["contract_no"], r["title_zh"] or r["title"] or r["contract_file"], r["seq"], r["trigger_zh"] or r["trigger_en"], r["currency"],
             r["amount"], r["paid_amount"], _day(r["paid_date"]), payments.STATE_TEXT[r["state"]].split(" ", 1)[0], r["recorded_by"], r["note"],
             "\n".join(f["file_name"] for f in r["files"])] for n, r in enumerate(records, 1)], "D2")
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
