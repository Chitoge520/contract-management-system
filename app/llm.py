"""LLM extraction through any OpenAI-compatible Chat Completions API (DeepSeek, Qwen/DashScope, etc.)."""
import json
import os
import re
import time
from pathlib import Path

import httpx

from .db import DATA_DIR

CONFIG_PATH = DATA_DIR / "config.json"

PROVIDERS = {
    "deepseek": {"label": "DeepSeek", "base_url": "https://api.deepseek.com/v1", "model": "deepseek-chat"},
    "qwen": {"label": "通义千问 Qwen (中国站)", "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
             "model": "qwen-plus"},
    "qwen_intl": {"label": "Qwen (International)", "base_url": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
                  "model": "qwen-plus"},
    "tokenhub": {"label": "腾讯云 TokenHub", "base_url": "https://tokenhub.tencentmaas.com/v1",
                 "model": "deepseek-v4.1-flash-1214"},
    "custom": {"label": "自定义 OpenAI 兼容 / Custom", "base_url": "", "model": ""},
}

DEFAULT_CONFIG = {"provider": "deepseek", "base_url": PROVIDERS["deepseek"]["base_url"],
                  "model": PROVIDERS["deepseek"]["model"], "api_key": "", "max_tokens": 8192, "timeout": 300,
                  # AI assistant
                  "chat_model": "",                  # empty = same as extraction model
                  "ai_daily_questions": 100,         # per user per day (users can have an override)
                  "ai_daily_tokens": 500000,         # per user per day
                  "ai_global_daily_tokens": 5000000, # whole system per day
                  "ai_per_minute": 6,                # per user per minute
                  "modules_disabled": []}            # modules switched off for everybody (auth.MODULES keys)

MAX_INPUT_CHARS = 180_000
MAX_OUTPUT_TOKENS = 393_216        # highest value accepted in Settings
RETRY_OUTPUT_TOKENS = 131_072      # allowance of the automatic second attempt after a cut-off answer
MAX_SECONDS = 1800                 # one answer, however long it keeps streaming


def _read_file():
    if CONFIG_PATH.exists():
        try:
            return json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


def _write_file(stored):
    tmp = CONFIG_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(stored, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, CONFIG_PATH)


def load_config():
    """Settings with the API key decrypted (for use inside the server only, never sent to the browser).
    The key is stored encrypted with the installation's secret (security.py); a plain key left by an older
    version is encrypted the first time the settings are read."""
    from . import security
    stored = _read_file()
    cfg = dict(DEFAULT_CONFIG)
    cfg.update(stored)
    key = stored.get("api_key") or ""
    if key and not security.is_encrypted(key):
        stored["api_key"] = security.encrypt(key)
        _write_file(stored)
    elif key:
        try:
            key = security.decrypt(key)
        except ValueError:
            key = ""   # secret key file replaced: the API key has to be entered again
    cfg["api_key"] = key
    return cfg


def check_base_url(url):
    """The model API is called by the server itself: https only, never localhost or internal addresses."""
    from . import security
    try:
        security.check_outbound_url(url)
    except ValueError as e:
        raise RuntimeError(str(e))


def save_config(new):
    from . import security
    cfg = load_config()
    old_url = cfg.get("base_url")
    for k in DEFAULT_CONFIG:
        if k in new and new[k] is not None:
            if k == "api_key" and new[k] == "__keep__":
                continue
            cfg[k] = new[k]
    try:
        cfg["max_tokens"] = min(MAX_OUTPUT_TOKENS, max(1024, int(cfg.get("max_tokens") or 8192)))
    except (TypeError, ValueError):
        cfg["max_tokens"] = DEFAULT_CONFIG["max_tokens"]
    if cfg.get("base_url") != old_url:
        check_base_url(cfg["base_url"])
    stored = dict(cfg)
    stored["api_key"] = security.encrypt(cfg.get("api_key") or "")
    _write_file(stored)
    return cfg


SYSTEM_PROMPT = """You are a meticulous contract analyst working for Party A's finance & audit team.
You read a contract (text extracted page by page; page boundaries are marked "===== PAGE n =====")
and return ONE JSON object that follows the schema below exactly. Rules:
- Use ONLY information stated in the contract. Never guess. Unknown -> null (or [] for lists).
- Amounts: plain numbers without thousand separators (e.g. 66000). Percentages as numbers (30 for 30%).
- Dates: "YYYY-MM-DD" only if a concrete date is written; otherwise null and describe the rule in the *_rule / text fields.
- start_date / end_date: the period the contract covers (service, maintenance, licence or lease period), not the delivery
  deadline. If only a month is written use its first / last day. If the contract gives a concrete start date and a duration
  (e.g. "36 months from 2026-01-01"), calculate end_date; the same if the period starts on the signing or effective date and
  that date is written. No concrete start -> null, and describe the period in term_text.
- signing_kind: "renewal" if the text says this contract renews, extends or continues an earlier contract between the
  parties (renewal, extension, prolongation, renewed term, reference to the previous agreement it follows); "new" if nothing
  in the text points to an earlier contract. A clause about a possible FUTURE renewal does not make it a renewal.
  renewal_no: which renewal it is (1 = first renewal), only if the text states it or lists the earlier contracts; else null.
- amount.payment_mode, how Party A pays Party B:
  "monthly" / "quarterly" / "yearly" = a recurring fee per period; "staged" = parts tied to stages or milestones (e.g. 30% /
  60% / 10%); "one_time" = one payment; "per_order" = paid separately for each order, delivery or call-off, e.g. consumables
  bought when needed, each purchase order invoiced on its own. null only if the contract does not say.
- amount.period_amount: for a recurring fee, the sum of ALL recurring fees for ONE period (two staff at 19,200 a month and
  one at 32,000 a month -> 70400). amount.period_count: number of periods in the contract term (12 months, monthly -> 12).
- amount.total_amount: the price of the WHOLE contract. NEVER put the fee of one month, quarter or year, a unit price or an
  hourly rate here. If only a recurring fee is stated, leave total_amount null and fill period_amount and period_count.
- amount.open_ended: true if the final price is not fixed at signing, because the quantity is open and payment follows actual
  orders, usage or hours (framework agreement, price list, call-off contract), also when there is an upper limit; false if the
  price is fixed, including a fixed fee per period for a fixed term.
- amount.price_cap: the upper limit if the contract sets one ("not exceeding", "up to a total of"); then total_amount is null
  unless a fixed price is stated as well.
- payment_terms: only payments from Party A to Party B. No withholding tax, meals, deductions or penalties.
- "page": the page number (from the PAGE markers) where the information appears.
- line_items: list EVERY priced item / service / module / goods line from the price table(s), in order, including
  each sub-module with its own price. If a row has no own price (merged/part of a group), still list it with amount null.
  Keep "name" and "description" in the contract's original language; add a concise Chinese "name_zh".
- Text marked [REDACTED] was masked on purpose (bank / tax data). Ignore it; never try to reconstruct it.
- Summaries: summary_zh in Simplified Chinese, summary_en in English, each 3-6 sentences, covering what is bought/provided,
  the price, the time frame and the most important obligations.
- contract_type: one of "software" (software/IT development or integration), "purchase" (goods/hardware/software licence
  purchase), "lease" (rental of assets/premises/equipment), "service" (services, maintenance, consulting, outsourcing), "other".
- type_specific: key facts specific to the contract type, e.g. lease: leased asset, lease term, rent & frequency, deposit,
  renewal/return terms; purchase: delivery place/terms (Incoterms), delivery date, quantities, acceptance, warranty;
  service: service scope, service period, service levels, billing basis; software: delivery period, deliverables, SLA levels.

JSON schema:
{
  "contract_type": "software|purchase|lease|service|other",
  "basic": {
    "contract_no": str|null, "title": str|null, "title_zh": str|null,
    "party_a": str|null, "party_a_address": str|null, "party_b": str|null, "party_b_address": str|null,
    "signing_date": str|null, "effective_date": str|null, "effective_date_rule": str|null,
    "start_date": str|null, "end_date": str|null, "term_text": str|null,
    "signing_kind": "new"|"renewal"|null, "renewal_no": int|null,
    "governing_law": str|null, "dispute_resolution": str|null, "language": str|null
  },
  "summary_zh": str, "summary_en": str,
  "scope_zh": str, "scope_en": str,
  "amount": {
    "currency": str|null, "settlement_currency": str|null, "total_amount": number|null,
    "payment_mode": "one_time"|"monthly"|"quarterly"|"yearly"|"staged"|"per_order"|null, "open_ended": bool|null,
    "period_amount": number|null, "period_count": int|null, "price_cap": number|null,
    "total_amount_text": str|null, "tax_note": str|null, "exchange_rate_rule": str|null, "page": int|null
  },
  "line_items": [
    {"category": str|null, "name": str, "name_zh": str|null, "description": str|null,
     "quantity": number|null, "unit": str|null, "unit_price": number|null, "amount": number|null,
     "currency": str|null, "page": int|null}
  ],
  "payment_terms": [
    {"seq": int, "trigger": str, "trigger_zh": str, "percentage": number|null, "amount": number|null,
     "due_rule": str|null, "conditions": str|null, "page": int|null}
  ],
  "milestones": [
    {"name": str, "name_zh": str|null, "deadline_rule": str|null, "deadline_date": str|null,
     "deliverables": str|null, "page": int|null}
  ],
  "warranty": {"period": str|null, "start_rule": str|null, "content": str|null, "page": int|null},
  "penalties": [
    {"type": str, "type_zh": str|null, "rule": str, "cap": str|null, "page": int|null}
  ],
  "key_clauses": [
    {"topic": str, "topic_zh": str, "section": str|null, "summary_en": str, "summary_zh": str, "page": int|null}
  ],
  "type_specific": [
    {"label": str, "label_zh": str, "value": str, "page": int|null}
  ],
  "attachments": [ {"name": str, "summary_zh": str|null, "page": int|null} ],
  "risk_notes_zh": [str]
}
key_clauses should cover (when present): term & termination, liability & limitation, confidentiality, IP,
force majeure, acceptance, SLA / maintenance response, governing law & disputes.
risk_notes_zh: short notes on anything Party A's finance/audit should pay attention to (e.g. blank signing date,
amounts in table not matching the total, unusual payment conditions)."""


def build_user_prompt(pages):
    parts = []
    for page_no, text in pages:
        parts.append(f"===== PAGE {page_no} =====\n{text.strip()}")
    body = "\n\n".join(parts)
    truncated = False
    if len(body) > MAX_INPUT_CHARS:
        body = body[:MAX_INPUT_CHARS]
        truncated = True
    return ("Extract the contract below into the JSON schema. Return JSON only.\n\n" + body), truncated


def _parse_json(content):
    content = content.strip()
    content = re.sub(r"^```(?:json)?\s*|\s*```$", "", content)
    try:
        return json.loads(content)
    except json.JSONDecodeError:
        start, end = content.find("{"), content.rfind("}")
        if start >= 0 and end > start:
            return json.loads(content[start:end + 1])
        raise


class OutputTruncated(RuntimeError):
    pass


def chat(messages, cfg=None, json_mode=True, max_tokens=None, extra=None):
    """One complete answer. Read as a stream, so that a long answer does not run into the time limit: `timeout` is
    the longest silence, not the whole answer. Raises OutputTruncated when the allowance is used up."""
    cfg = cfg or load_config()
    fake = os.environ.get("CMS_FAKE_LLM")
    if fake:  # test hook: return a canned response file
        return Path(fake).read_text(encoding="utf-8")
    if not cfg.get("api_key"):
        raise RuntimeError("未配置 API Key，请到“设置”页面填写 / API key not configured (Settings)")
    check_base_url(cfg["base_url"])
    url = cfg["base_url"].rstrip("/") + "/chat/completions"
    payload = {"model": cfg["model"], "messages": messages, "temperature": 0, "stream": True,
               "max_tokens": max_tokens or int(cfg.get("max_tokens") or 8192), **(extra or {})}
    if json_mode:
        payload["response_format"] = {"type": "json_object"}
    headers = {"Authorization": f"Bearer {cfg['api_key']}", "Content-Type": "application/json"}
    text, finish, done, started = [], None, False, time.monotonic()
    with httpx.Client(timeout=httpx.Timeout(float(cfg.get("timeout") or 300), connect=20), trust_env=True) as client:
        with client.stream("POST", url, json=payload, headers=headers) as r:
            if r.status_code >= 400:
                raise RuntimeError(f"LLM API error {r.status_code}: {r.read().decode('utf-8', 'ignore')[:500]}")
            for line in r.iter_lines():
                if time.monotonic() - started > MAX_SECONDS:
                    raise TimeoutError("answer took too long")
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    done = True
                    break
                try:
                    chunk = json.loads(data)
                except json.JSONDecodeError:
                    continue
                for ch in chunk.get("choices") or []:
                    finish = ch.get("finish_reason") or finish
                    text.append((ch.get("delta") or {}).get("content") or "")
    if finish == "length":
        raise OutputTruncated("合同内容较多，AI 输出超过长度上限，自动重试后仍未完成。请在“设置”中调大“最大输出 tokens” / "
                              "The AI answer exceeded the output limit; raise the max output tokens in Settings")
    if not finish and not done:
        raise httpx.RemoteProtocolError("the answer was interrupted")
    return "".join(text)


def chat_long(messages, cfg):
    """chat(), repeated with a larger allowance when the answer was cut off, the last time without the model's
    reasoning (it counts as output and can be longer than the answer)."""
    limit = int(cfg.get("max_tokens") or 8192)
    larger = max(limit, RETRY_OUTPUT_TOKENS)
    attempts = [(limit, None)] + ([(larger, None)] if larger > limit else []) + [(larger, {"thinking": {"type": "disabled"}})]
    cut = None
    for tokens, extra in attempts:
        try:
            return chat(messages, cfg, max_tokens=tokens, extra=extra)
        except OutputTruncated as e:
            cut = e
        except RuntimeError as e:
            if cut and "LLM API error 4" in str(e):   # this provider has a lower limit or no such switch
                continue
            raise
    raise cut


def extract_contract(pages):
    cfg = load_config()
    prompt, truncated = build_user_prompt(pages)
    content = chat_long([{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": prompt}], cfg)
    data = _parse_json(content)
    if truncated:
        data.setdefault("risk_notes_zh", []).append("合同文本过长，仅分析了前部分内容，请人工核对后续页。")
    return data, cfg.get("model")


def test_connection(cfg):
    content = chat([{"role": "user", "content": 'Reply with JSON {"ok": true}'}], cfg, json_mode=True, max_tokens=1000)
    return content


def chat_stream(messages, tools=None, cfg=None, max_tokens=4096, cancel=None):
    """Stream a chat completion. Yields ("content", text), ("tool_calls", [...]) once at the end if the model
    asked for tools, and ("usage", {"prompt_tokens", "completion_tokens"}) when the API reports it.
    `cancel` is a threading.Event; setting it stops reading (and closes the HTTP stream)."""
    cfg = cfg or load_config()
    if os.environ.get("CMS_FAKE_AGENT"):
        from .fake_agent import fake_stream
        yield from fake_stream(messages, tools, cancel)
        return
    if not cfg.get("api_key"):
        raise RuntimeError("未配置 API Key，请联系管理员在“设置”中填写 / API key not configured")
    check_base_url(cfg["base_url"])
    url = cfg["base_url"].rstrip("/") + "/chat/completions"
    payload = {"model": cfg.get("chat_model") or cfg["model"], "messages": messages, "temperature": 0.2,
               "max_tokens": max_tokens, "stream": True, "stream_options": {"include_usage": True}}
    if tools:
        payload["tools"] = tools
    headers = {"Authorization": f"Bearer {cfg['api_key']}", "Content-Type": "application/json"}
    calls = {}
    with httpx.Client(timeout=httpx.Timeout(float(cfg.get("timeout") or 300), connect=20), trust_env=True) as client:
        with client.stream("POST", url, json=payload, headers=headers) as r:
            if r.status_code >= 400:
                body = r.read().decode("utf-8", "ignore")
                raise RuntimeError(f"LLM API error {r.status_code}: {body[:400]}")
            for line in r.iter_lines():
                if cancel is not None and cancel.is_set():
                    return
                if not line or not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    chunk = json.loads(data)
                except json.JSONDecodeError:
                    continue
                if chunk.get("usage"):
                    yield "usage", chunk["usage"]
                for ch in chunk.get("choices") or []:
                    delta = ch.get("delta") or {}
                    if delta.get("content"):
                        yield "content", delta["content"]
                    for tc in delta.get("tool_calls") or []:
                        slot = calls.setdefault(tc.get("index", 0), {"id": None, "name": "", "arguments": ""})
                        if tc.get("id"):
                            slot["id"] = tc["id"]
                        fn = tc.get("function") or {}
                        if fn.get("name"):
                            slot["name"] += fn["name"]
                        if fn.get("arguments"):
                            slot["arguments"] += fn["arguments"]
    if calls:
        yield "tool_calls", [calls[k] for k in sorted(calls)]
