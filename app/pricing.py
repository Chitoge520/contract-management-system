"""How a contract is paid, and what follows from it for the total.

data["amount"] holds: payment_mode, open_ended (total not fixed at signing), period_amount and period_count for monthly /
quarterly / yearly fees, price_cap (upper limit), total_amount. The arithmetic is done here, not by the AI."""
from datetime import date, timedelta

MODES = ("one_time", "monthly", "quarterly", "yearly", "staged", "per_order")
MONTHS = {"monthly": 1, "quarterly": 3, "yearly": 12}     # periodic modes and the months of one period
MODE_TEXT = {"one_time": "一次性 One-time", "monthly": "按月 Monthly", "quarterly": "按季 Quarterly", "yearly": "按年 Yearly",
             "staged": "分阶段 Staged", "per_order": "按次 Per order"}
MAX_PERIODS = 600


def _num(v):
    from .db import to_float
    f = to_float(v)
    return f if f is not None and f == f and f > 0 else None


def _day(v):
    try:
        return date.fromisoformat(v) if isinstance(v, str) and len(v) == 10 else None
    except ValueError:
        return None


def add_months(d, n):
    """First day of the month n months after d."""
    m = d.year * 12 + d.month - 1 + n
    return date(m // 12, m % 12 + 1, 1)


def periods_between(start, end, mode):
    """Number of whole periods from start to end (both included), or None if it is not a whole number."""
    a, b = _day(start), _day(end)
    if not a or not b or b <= a or mode not in MONTHS:
        return None
    b += timedelta(days=1)
    if a.day != b.day:
        return None
    n = (b.year - a.year) * 12 + b.month - a.month
    return n // MONTHS[mode] if n and n % MONTHS[mode] == 0 else None


def clean(data, from_ai=False):
    """Bring data["amount"] into order, in place. For a periodic fee the total is fee x number of periods, unless a
    different total is given. from_ai: a "total" that is only the fee of one period is dropped if the number is unknown."""
    a = data.get("amount")
    if not isinstance(a, dict) or not any(k in a for k in ("payment_mode", "open_ended", "period_amount", "period_count", "price_cap")):
        return
    a["payment_mode"] = mode = a.get("payment_mode") if a.get("payment_mode") in MODES else None
    a["open_ended"] = a.get("open_ended") if isinstance(a.get("open_ended"), bool) else None
    a["price_cap"] = _num(a.get("price_cap"))
    if mode not in MONTHS:
        a["period_amount"] = a["period_count"] = None
        return
    a["period_amount"] = fee = _num(a.get("period_amount"))
    n = _num(a.get("period_count"))
    n = int(n) if n and n == int(n) and n <= MAX_PERIODS else None
    if n is None and fee:
        b = data.get("basic") or {}
        n = periods_between(b.get("start_date"), b.get("end_date"), mode)
    a["period_count"] = n
    total = _num(a.get("total_amount"))
    if fee and (total is None or abs(total - fee) < 0.005):
        if n:
            a["total_amount"] = round(fee * n, 2)
        elif from_ai:
            a["total_amount"] = None


def schedule(data):
    """Payment terms to track: for a periodic fee one per period, if the contract names no other amounts; otherwise the
    terms of the contract."""
    terms = [t for t in (data.get("payment_terms") or []) if isinstance(t, dict)]
    a = data.get("amount") or {}
    mode, fee, n = a.get("payment_mode"), _num(a.get("period_amount")), a.get("period_count")
    if mode not in MONTHS or not fee or not isinstance(n, int) or not 1 <= n <= 120:
        return terms
    if any(_num(t.get("percentage")) or (_num(t.get("amount")) and abs(_num(t["amount"]) - fee) >= 0.005) for t in terms):
        return terms
    first = terms[0] if terms else {}
    start = _day((data.get("basic") or {}).get("start_date"))
    out = []
    for i in range(n):
        at = ""
        if start:
            d = add_months(start, i * MONTHS[mode])
            at = f"{d:%Y}" if mode == "yearly" else f"{d:%Y-%m}"
        out.append({"seq": i + 1, "trigger": f"Instalment {i + 1} of {n}" + (f" ({at})" if at else ""),
                    "trigger_zh": f"第 {i + 1}/{n} 期" + (f"（{at}）" if at else ""), "percentage": None, "amount": fee,
                    "due_rule": first.get("due_rule"), "page": first.get("page")})
    return out
