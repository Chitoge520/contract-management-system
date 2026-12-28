/* Contract Register — Vue 3 + Element Plus, no build step */
const { createApp, reactive, ref, computed, watch, onMounted, onBeforeUnmount, provide, inject, nextTick, toRef } = Vue;
const { ElMessage, ElMessageBox } = ElementPlus;

// ---------- shared state ----------
const store = reactive({
  portalUrl: '',
  lang: (() => { try { return localStorage.getItem('cms_lang') || 'zh'; } catch (e) { return 'zh'; } })(),
  route: { name: 'list', id: null, query: {} },
  user: null, needsSetup: false, authChecked: false, pendingCount: 0,
  vw: window.innerWidth,
});
window.addEventListener('resize', () => { store.vw = window.innerWidth; });
function t(k, vars) {
  let s = (I18N[store.lang] && I18N[store.lang][k]) || I18N.zh[k] || k;
  if (vars) for (const v in vars) s = s.replace('{' + v + '}', vars[v]);
  return s;
}
const TYPES = ['software', 'purchase', 'lease', 'service', 'other'];
const STATUSES = ['queued', 'reading', 'extracting', 'review', 'confirmed', 'failed'];
const SIGNINGS = ['new', 'renewal'];
const RELATIONS = ['renewal', 'supplement'];
const PAY_MODES = ['one_time', 'monthly', 'quarterly', 'yearly', 'staged', 'per_order'];
const PERIODIC = ['monthly', 'quarterly', 'yearly'];
const LIFECYCLES = ['draft', 'active', 'completed', 'terminated'];
const WORKING = ['queued', 'reading', 'extracting'];
const ROLES = ['admin', 'editor', 'viewer'];
const ACTIONS = ['modules', 'relation', 'supplier', 'supplier_add', 'supplier_update', 'supplier_delete', 'supplier_import', 'project_archive_download', 'project', 'project_create', 'project_update', 'project_delete', 'project_stages', 'project_file_add', 'project_file_delete', 'project_file_download', 'payment_add', 'payment_update', 'payment_delete', 'payment_file_add', 'payment_file_delete', 'register', 'user_approve', 'user_reject', 'ai_question', 'upload', 'departments', 'dept_create', 'dept_update', 'dept_modules', 'dept_delete', 'role_create', 'role_update', 'role_delete', 'extracted', 'extract_failed', 'edit', 'confirm', 'unconfirm', 'reextract', 'reread', 'delete',
  'lifecycle_status', 'notes', 'login', 'logout', 'download', 'login_failed', 'setup', 'user_create', 'user_update', 'password_change', 'settings', 'export', 'backup'];
// permission check: 'admin' = administrators; otherwise a permission key such as 'contract.upload'
const can = p => !!store.user && (p === 'admin' ? store.user.role === 'admin' : (store.user.permissions || []).includes(p));

function fmt(n, cur) {
  if (n === null || n === undefined || n === '' || isNaN(Number(n))) return '';
  const s = Number(n).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return cur ? cur + ' ' + s : s;
}
function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return isNaN(x) ? null : x;
}
// password rule shown while typing; the server checks the same (auth.validate_password)
function pwRules(pw) {
  pw = pw || '';
  return { len: pw.length >= 10, upper: /[A-Z]/.test(pw), lower: /[a-z]/.test(pw), digit: /\d/.test(pw),
           symbol: /[^A-Za-z0-9\s]/.test(pw), nospace: !/\s/.test(pw) };
}
function pwOk(pw) { const r = pwRules(pw); return r.len && r.upper && r.lower && r.digit && r.symbol && r.nospace; }
const PwRules = {
  mixins: [], props: ['pw'],
  setup(props) { const r = computed(() => pwRules(props.pw)); return { r, t }; },
  template: `<div class="rules">
    <span class="rule" :class="{ ok: r.len }">{{ r.len ? '✓' : '•' }} {{ t('ruleLen') }}</span>
    <span class="rule" :class="{ ok: r.upper }">{{ r.upper ? '✓' : '•' }} {{ t('ruleUpper') }}</span>
    <span class="rule" :class="{ ok: r.lower }">{{ r.lower ? '✓' : '•' }} {{ t('ruleLower') }}</span>
    <span class="rule" :class="{ ok: r.digit }">{{ r.digit ? '✓' : '•' }} {{ t('ruleDigit') }}</span>
    <span class="rule" :class="{ ok: r.symbol }">{{ r.symbol ? '✓' : '•' }} {{ t('ruleSymbol') }}</span>
    <span v-if="!r.nospace" class="rule bad">✗ {{ t('ruleNoSpace') }}</span>
  </div>`,
};
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
// Highlighted text built from template nodes (auto-escaped) — no v-html for content from contracts or users.
function hlParts(text, words, redact) {
  text = text == null ? '' : String(text);
  const pats = (words || []).filter(Boolean).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (redact) pats.unshift('\\[REDACTED\\]');
  if (!pats.length) return [{ t: text }];
  const re = new RegExp(pats.join('|'), 'gi');
  const out = []; let last = 0; let m;
  while ((m = re.exec(text)) !== null) {
    if (!m[0]) { re.lastIndex++; continue; }
    if (m.index > last) out.push({ t: text.slice(last, m.index) });
    out.push(redact && m[0] === '[REDACTED]' ? { t: m[0], r: true } : { t: m[0], m: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ t: text.slice(last) });
  return out;
}
const HL = {
  props: { text: [String, Number], words: Array, redact: Boolean },
  setup(props) { return { parts: computed(() => hlParts(props.text, props.words, props.redact)) }; },
  template: `<span><template v-for="(p, i) in parts" :key="i"><mark v-if="p.m">{{ p.t }}</mark><span v-else-if="p.r" class="redacted">{{ p.t }}</span><template v-else>{{ p.t }}</template></template></span>`,
};
async function api(path, opts = {}) {
  const o = Object.assign({}, opts);
  if (o.json !== undefined) { o.body = JSON.stringify(o.json); delete o.json; }
  // the server accepts changes only as JSON (security standard); bodyless POST/PUT/DELETE send it too
  if (o.method && o.method !== 'GET' && !(o.body instanceof FormData)) o.headers = Object.assign({ 'Content-Type': 'application/json' }, o.headers || {});
  const r = await fetch(path, o);
  if (r.status === 401 && !path.startsWith('/api/auth/')) { store.user = null; throw new Error(t('loginTitle')); }
  if (r.status === 403 && store.user && store.user.must_change_password) throw new Error(t('mustChangePw'));
  if (!r.ok) {
    let msg = r.status + '';
    try { const j = await r.json(); msg = j.detail || JSON.stringify(j); } catch (e) {}
    throw new Error(msg);
  }
  return r.json();
}
function statusTag(s) {
  return { review: 'warning', confirmed: 'success', failed: 'danger', queued: 'info', reading: 'primary', extracting: 'primary' }[s] || 'info';
}
function go(name, id, query) {
  let h = name === 'list' ? '#/' : name === 'detail' ? '#/c/' + id : name === 'project' ? '#/p/' + id : name === 'ai' ? '#/ai' + (id ? '/' + id : '') : '#/' + name;
  if (query) h += '?' + new URLSearchParams(query).toString();
  location.hash = h;
}
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [h, qs] = raw.split('?');
  const query = Object.fromEntries(new URLSearchParams(qs || ''));
  const m = h.match(/^c\/(\d+)/);
  if (m) return { name: 'detail', id: Number(m[1]), query };
  const mp = h.match(/^p\/(\d+)/);
  if (mp) return { name: 'project', id: Number(mp[1]), query };
  const ma = h.match(/^ai(?:\/(\d+))?/);
  if (ma) return { name: 'ai', id: ma[1] ? Number(ma[1]) : null, query };
  for (const n of ['dashboard', 'audit', 'users', 'settings', 'payments', 'projects', 'suppliers']) if (h.startsWith(n)) return { name: n, id: null, query };
  return { name: 'list', id: null, query };
}
// Filters of a list stay set when the user opens an entry and comes back. A link that brings its own filters starts afresh.
// f: reactive object with the filters, page: ref. Call it before the watchers that react to f are created.
const kept = new Map();
function keepFilters(name, f, page) {
  const start = { ...f }, id = (store.user ? store.user.id : 0) + name, query = store.route.query || {};
  const own = Object.keys(f).filter(k => k in query);
  if (own.length) own.forEach(k => { f[k] = query[k]; });
  else if (kept.has(id)) { const o = kept.get(id); Object.assign(f, o.f); page.value = o.page; }
  const blank = v => (v === undefined || v === null ? '' : v);
  const changed = () => Object.keys(start).filter(k => blank(f[k]) !== blank(start[k]));
  function sync() {
    kept.set(id, { f: { ...f }, page: page.value });
    if (store.route.name !== name) return;
    const p = new URLSearchParams(); changed().filter(k => !Array.isArray(f[k])).forEach(k => p.set(k, blank(f[k])));
    const h = (name === 'list' ? '#/' : '#/' + name) + (p.toString() ? '?' + p : '');   // so that the browser's back button restores them, too
    if (location.hash !== h) history.replaceState(null, '', h);
  }
  watch([() => ({ ...f }), page], sync); sync();
  return { filterOn: computed(() => changed().length > 0), clearFilters() { Object.assign(f, start); } };
}
const back = { name: 'list', id: null };   // where the "back" button of a contract leads
function goBack() { go(back.name, back.id); }
function pathLabel(path) {
  // "line_items[2].amount" -> "金额明细 #3 · 金额"
  const parts = path.split('.');
  const out = [];
  parts.forEach((p, i) => {
    const m = p.match(/^([a-z_]+)(?:\[(\d+)\])?$/i);
    if (!m) { out.push(p); return; }
    const key = m[1];
    let label = i === 0 ? t('f_' + key) : FIELD_LABELS[key] ? t(FIELD_LABELS[key]) : key;
    if (label === 'f_' + key) label = key;
    out.push(m[2] !== undefined ? label + ' #' + (Number(m[2]) + 1) : label);
  });
  return out.join(' · ');
}
const FIELD_LABELS = { contract_no: 'contractNo', title: 'title', title_zh: 'title', party_a: 'partyA', party_b: 'partyB',
  signing_date: 'signingDate', effective_date: 'effectiveDate', start_date: 'startDate', end_date: 'endDate', term_text: 'termText',
  signing_kind: 'signingKind', renewal_no: 'renewalNo', governing_law: 'governingLaw', dispute_resolution: 'dispute', currency: 'currency', settlement_currency: 'settlement',
  payment_mode: 'payMode', open_ended: 'openEnded', period_amount: 'periodAmount', period_count: 'periodCount', price_cap: 'priceCap',
  total_amount: 'totalAmount', amount: 'amount', name: 'item', name_zh: 'itemZh', description: 'desc', category: 'category',
  quantity: 'qty', unit: 'unit', unit_price: 'unitPrice', page: 'page', trigger: 'trigger', trigger_zh: 'trigger',
  percentage: 'percent', due_rule: 'due', conditions: 'conditions', deadline_rule: 'deadlineRule', deadline_date: 'deadlineDate',
  deliverables: 'deliverables', period: 'wPeriod', start_rule: 'wStart', content: 'wContent', rule: 'pRule', cap: 'pCap',
  topic: 'topic', topic_zh: 'topic', section: 'section', label: 'label', label_zh: 'label', value: 'value', tax_note: 'taxNote',
  exchange_rate_rule: 'fxRule', total_amount_text: 'totalText', party_a_address: 'addrA', party_b_address: 'addrB' };
function showVal(v) { return typeof v === 'boolean' ? t(v ? 'isYes' : 'isNo') : PAY_MODES.includes(v) ? t('pm_' + v) : v === null || v === undefined || v === '' ? '—' : (typeof v === 'object' ? JSON.stringify(v) : String(v)); }
function who(name) { return name || t('system'); }
// service period: 2026-01-01 至 2028-12-31
function periodOf(r) {
  const m = v => (/^\d{4}-\d{2}/.test(v || '') ? v.slice(0, 10) : '');
  const a = m(r.start_date), b = m(r.end_date);
  return a && b ? t('periodRange', { a, b }) : a ? t('periodFrom', { a }) : b ? t('periodTo', { b }) : '';
}
// "每月 70,400 × 12" for a recurring fee
function feeOf(r) {
  return PERIODIC.includes(r.payment_mode) && r.period_amount ? t('per_' + r.payment_mode) + ' ' + fmt(r.period_amount) + (r.period_count ? ' × ' + r.period_count : '') : '';
}
// days left until the end date in force; '' where no reminder is due
function daysLeftOf(r) {
  const n = r.days_left;
  return n === null || n === undefined ? '' : n < 0 ? t('expiredDays', { n: -n }) : n === 0 ? t('expToday') : t('daysLeft', { n });
}
function signingOf(r) {
  if (r.relation === 'supplement') return t('k_supplement');
  if (r.signing_kind === 'renewal') return r.renewal_no ? t('renewalN', { n: r.renewal_no }) : t('k_renewal');
  return r.signing_kind === 'new' ? t('k_new') : '';
}
const roleNames = reactive({});
function roleName(key) { return ['admin', 'editor', 'viewer'].includes(key) ? t('r_' + key) : (roleNames[key] || key); }

const mixin = { methods: { t, fmt, statusTag, can, who, periodOf, signingOf, daysLeftOf, feeOf, projectOpts, facetOf, facetList, facetProjects, supplierOpen }, computed: { lang() { return store.lang; }, vw() { return store.vw; } } };

// ---------- small components ----------
const PageRef = {
  mixins: [mixin], props: ['p'],
  setup() { return { openPage: inject('openPage', () => {}) }; },
  template: `<button v-if="p" class="pg" type="button" @click.stop="openPage(p)" :title="t('page') + ' ' + p">p.{{ p }}</button>`,
};

const ChangeTable = {
  mixins: [mixin], props: { changes: Array },
  setup() { return { pathLabel, showVal }; },
  template: `
  <el-table :data="changes" size="small" border class="change-table">
    <el-table-column :label="t('field')" min-width="180"><template #default="{ row }">{{ pathLabel(row.path) }}</template></el-table-column>
    <el-table-column :label="t('oldValue')" min-width="160"><template #default="{ row }"><span class="old-val">{{ showVal(row.old) }}</span></template></el-table-column>
    <el-table-column :label="t('newValue')" min-width="160"><template #default="{ row }"><span class="new-val">{{ showVal(row.new) }}</span></template></el-table-column>
  </el-table>`,
};

const AuditDetail = {
  mixins: [mixin], components: { ChangeTable }, props: { row: Object },
  setup(props) {
    const open = ref(false);
    const summary = computed(() => {
      const r = props.row, d = r.detail;
      if (!d) return '';
      if (r.action === 'edit') return (d.changes || []).length + ' ' + t('changes');
      if (r.action === 'lifecycle_status') return t('l_' + (d.old || 'active')) + ' → ' + t('l_' + d.new);
      if (r.action === 'notes') return showVal(d.new);
      if (r.action === 'user_create') return d.username + ' (' + roleName(d.role) + (d.department ? ' · ' + d.department : '') + ')';
      if (r.action === 'register') return d.name + ' · ' + d.username + ' · ' + t('employeeNo') + ' ' + d.employee_no + (d.ip ? ' · IP ' + d.ip : '');
      if (r.action === 'user_approve') return d.username + ' → ' + roleName(d.role) + (d.department ? ' · ' + d.department : '');
      if (r.action === 'user_reject') return d.username + ' · ' + t('employeeNo') + ' ' + d.employee_no;
      if (r.action === 'user_update') return d.username + ': ' + Object.entries(d.changes || {}).map(([k, v]) =>
        k === 'role' ? t('role') + ' ' + roleName(v[0]) + '→' + roleName(v[1]) :
        k === 'department' ? t('department') + ' ' + (v[0] || '—') + '→' + (v[1] || '—') :
        k === 'position' ? t('position') + ' ' + (v[0] || '—') + '→' + (v[1] || '—') :
        k === 'employee_no' ? t('employeeNo') + ' ' + (v[0] || '—') + '→' + (v[1] || '—') :
        k === 'active' ? (v[1] ? t('enabled') : t('disabled')) : k === 'password' ? t('resetPw') :
        k === 'modules_off' ? t('modulesOffLabel') + ' ' + ((v[1] || []).map(m => t('mod_' + m)).join('、') || '—') : k).join(', ');
      if (r.action === 'payment_update') return d.payment + ': ' + Object.entries(d.changes || {}).map(([k, v]) =>
        k === 'status' ? t('ps_' + v[0]) + '→' + t('ps_' + v[1]) : t('pf_' + k) + ' ' + (v[0] ?? '—') + '→' + (v[1] ?? '—')).join(', ');
      if (r.action === 'payment_add' || r.action === 'payment_delete') return d.payment;
      if (r.action === 'dept_modules') return d.name + ': ' + ((d.off || []).length ? t('modulesDeptOff', { m: d.off.map(k => t('mod_' + k)).join('、') }) : t('modulesAllOn'));
      if (r.action === 'modules') return (d.off || []).length ? t('modulesNowOff', { m: d.off.map(k => t('mod_' + k)).join('、') }) : t('modulesAllOn');
      if (r.action === 'project') return (d.old || t('noProject')) + ' → ' + (d.new || t('noProject'));
      if (r.action === 'project_create') return d.name + (d.code ? ' · ' + d.code : '') + ((d.departments || []).length ? ' · ' + d.departments.join('、') : '') + (d.budget ? ' · ' + t('budget') + ' ' + fmt(d.budget, d.currency) : '');
      if (r.action === 'project_archive_download') return d.project + ' · ' + t('nFiles', { n: d.files });
      if (r.action === 'relation') return d.relation ? t('k_' + d.relation) + ' → ' + d.to : t('relNone') + (d.old ? '（' + d.old + '）' : '');
      if (r.action === 'supplier' && d.old === d.new) return t('supChecked') + (d.new || t('supOutside'));
      if (r.action === 'supplier') return (d.old || t('noSupplier')) + ' → ' + (d.new || t('noSupplier'));
      if (r.action === 'supplier_add' || r.action === 'supplier_delete') return d.name;
      if (r.action === 'supplier_update') return d.name + ': ' + (d.fields || []).map(k => t('sf_' + k)).join('、');
      if (r.action === 'supplier_import') return d.file + ' · ' + t('supImported', { a: d.added, u: d.updated });
      if (r.action === 'project_delete') return d.name + (d.contracts ? ' · ' + t('projectDeletedContracts', { n: d.contracts }) : '');
      if (r.action === 'project_update') return d.name + ': ' + Object.keys(d.changes || {}).map(k => k === 'departments'
        ? t('department') + ' ' + d.changes[k].map(v => (v || []).join('、') || t('companyWide')).join(' → ') : t('pj_' + k)).join(', ');
      if (r.action === 'payment_file_add' || r.action === 'payment_file_delete') return d.payment + ' · ' + d.file;
      if (r.action === 'project_file_add' || r.action === 'project_file_delete') return d.project + ' · ' + d.stage + ' · ' + d.file;
      if (r.action === 'project_file_download') return d.project + ' · ' + d.file;
      if (r.action === 'project_stages') return (d.order || []).join(' → ');
      if (r.action === 'extracted') return (d.model || '') + (d.items != null ? ' · ' + d.items + ' items' : '');
      if (r.action === 'extract_failed') return d.error;
      if (r.action === 'upload' || r.action === 'delete') return d.file === r.contract_label ? '' : d.file;
      if (r.action === 'export') return d.contracts + ' contracts';
      if (r.action === 'login') return d.ip ? 'IP ' + d.ip : '';
      if (r.action === 'login_failed') return (d.username ? t('employeeNo') + ' ' + d.username : '') + (d.ip ? ' · IP ' + d.ip : '');
      if (r.action === 'settings') return Object.keys(d).join(', ');
      if (r.action === 'departments') return ((d.old || []).join('、') || t('companyWide')) + ' → ' + ((d.new || []).join('、') || t('companyWide'));
      if (r.action === 'dept_create' || r.action === 'dept_delete' || r.action === 'role_create' || r.action === 'role_delete') return d.name;
      if (r.action === 'dept_update') return (d.name || []).filter((x, i, a) => a.indexOf(x) === i).join(' → ') + (d.see_all && d.see_all[0] !== d.see_all[1] ? ' · ' + t('seeAll') + ': ' + (d.see_all[1] ? '✓' : '✗') : '');
      if (r.action === 'role_update') return d.name + (d.added && d.added.length ? ' +' + d.added.map(p => t('p_' + p)).join('、') : '') + (d.removed && d.removed.length ? ' −' + d.removed.map(p => t('p_' + p)).join('、') : '');
      return '';
    });
    return { open, summary };
  },
  template: `
  <div>
    <span class="muted">{{ summary }}</span>
    <template v-if="row.action === 'edit' && row.detail && (row.detail.changes || []).length">
      <el-button link type="primary" size="small" @click="open = !open">{{ t('viewChanges') }}</el-button>
      <div v-if="open" class="mt-s">
        <div v-if="row.detail.reopened" class="risk small">{{ t('reopenedNote') }}</div>
        <ChangeTable :changes="row.detail.changes" />
      </div>
    </template>
  </div>`,
};

// Drop-down for lists that keep growing: search and pages. options: [{ value, label, sub }].
// remote: the parent does the searching (@search) and replaces the options.
const PICK_SIZE = 8;
const PickSelect = {
  mixins: [mixin], emits: ['update:modelValue', 'search'], inheritAttrs: false,
  props: { modelValue: [String, Number, Array], options: Array, multiple: Boolean, remote: Boolean, allowCreate: Boolean, placeholder: String, emptyValue: { default: null } },
  setup(props, { emit }) {
    const q = ref(''); const page = ref(1); const known = new Map();   // labels of selected entries that a remote search no longer returns
    const isSel = v => props.multiple ? (props.modelValue || []).includes(v) : props.modelValue === v;
    const hits = computed(() => {
      const words = props.remote ? [] : q.value.toLowerCase().split(/\s+/).filter(Boolean);
      return (props.options || []).filter(o => { const s = (o.label + ' ' + (o.sub || '')).toLowerCase(); return words.every(w => s.includes(w)); });
    });
    const pages = computed(() => Math.max(1, Math.ceil(hits.value.length / PICK_SIZE)));
    const shown = computed(() => hits.value.slice((page.value - 1) * PICK_SIZE, page.value * PICK_SIZE));
    // selected entries of other pages stay in the list, hidden, so that the box can show their names
    const hidden = computed(() => {
      (props.options || []).forEach(o => known.set(o.value, o));
      const sel = props.multiple ? props.modelValue || [] : [props.modelValue];
      return sel.filter(v => known.has(v) && !shown.value.some(o => o.value === v)).map(v => known.get(v));
    });
    function onFilter(v) {
      q.value = (v || '').trim(); page.value = 1;
      if (props.remote) emit('search', q.value);
      else if (!q.value && !props.multiple) { const i = hits.value.findIndex(o => isSel(o.value)); if (i > 0) page.value = Math.floor(i / PICK_SIZE) + 1; }
    }
    watch(pages, n => { if (page.value > n) page.value = n; });
    function turn(n) { page.value = Math.min(pages.value, Math.max(1, page.value + n)); }
    function update(v) { emit('update:modelValue', props.multiple ? v : v === undefined || v === null || v === '' ? props.emptyValue : v); }
    return { q, page, hits, pages, shown, hidden, onFilter, turn, update };
  },
  template: `<el-select v-bind="$attrs" :model-value="modelValue === '' ? null : modelValue" @update:model-value="update" :multiple="multiple" filterable clearable :filter-method="onFilter"
      :allow-create="allowCreate" :default-first-option="allowCreate" :placeholder="placeholder" :no-data-text="t('noOptions')" :no-match-text="t('noOptions')" popper-class="pick-pop">
    <el-option v-for="o in shown" :key="o.value" :value="o.value" :label="o.label"><div class="pick-name" :title="o.label">{{ o.label }}</div><div v-if="o.sub" class="muted small pick-sub">{{ o.sub }}</div></el-option>
    <el-option v-for="o in hidden" :key="o.value" :value="o.value" :label="o.label" disabled class="pick-hidden" />
    <template v-if="pages > 1 || (!hits.length && hidden.length && !allowCreate)" #footer><div class="pick-foot" @mousedown.prevent>
      <span class="muted small">{{ hits.length ? t('nOptions', { n: hits.length }) : t('noOptions') }}</span>
      <span v-if="pages > 1" class="pick-turn"><button type="button" :disabled="page === 1" :aria-label="t('prevPage')" :title="t('prevPage')" @click="turn(-1)"><el-icon><ArrowLeft /></el-icon></button>
        <span class="num small">{{ page }} / {{ pages }}</span>
        <button type="button" :disabled="page === pages" :aria-label="t('nextPage')" :title="t('nextPage')" @click="turn(1)"><el-icon><ArrowRight /></el-icon></button></span></div></template></el-select>`,
};
function projectOpts(list, none) {   // none: entry for contracts without a project, for filters
  return (none ? [{ value: 'none', label: t('noProject') }] : []).concat((list || []).map(p => ({ value: none ? String(p.id) : p.id, label: p.name, sub: p.code || '' })));
}

// the supplier of this contract still has to be checked by a person
function supplierOpen(r) { return !WORKING.includes(r.status) && (r.supplier_match === 'close' || r.supplier_match === 'none'); }
// linked filters: the choices the server still offers (see /api/contracts/facets), and the one that is selected
function facetOf(list, offered, chosen) { return offered ? list.filter(x => offered.includes(x) || x === chosen) : list; }
function facetList(offered, chosen) { const l = offered || []; return !chosen || l.includes(chosen) ? l : [chosen].concat(l); }
function facetProjects(fc, all, chosen) {
  if (!fc.projects) return [];
  const own = chosen && chosen !== 'none' && !fc.projects.some(p => String(p.id) === String(chosen)) ? all.filter(p => String(p.id) === String(chosen)) : [];
  const l = projectOpts(own.concat(fc.projects), true);
  return fc.no_project || chosen === 'none' ? l : l.slice(1);
}

// contract picker: options come from /api/contracts/options
const ContractPick = {
  mixins: [mixin], components: { PickSelect }, props: { modelValue: Number, options: Array, exclude: Number }, emits: ['update:modelValue'],
  setup(props) {
    const list = computed(() => (props.options || []).filter(o => o.id !== props.exclude).map(o => ({ value: o.id,
      label: (store.lang === 'zh' ? (o.title_zh || o.title) : (o.title || o.title_zh)) || o.file_name,
      sub: [o.contract_no, o.party_b, o.signing_date].filter(Boolean).join(' · ') })));
    return { list };
  },
  template: `<PickSelect :model-value="modelValue" @update:model-value="v => $emit('update:modelValue', v)" :options="list" :placeholder="t('pickContract')" style="width:100%" />`,
};

// ---------- inputs with restrictions ----------
// kind: date | num (any number) | pos (>= 0) | pct (0-100) | int (whole number >= 1) | currency (3-letter code)
// modules that can be closed (company-wide, per role, per person); the contract ledger is always open
const MODULES = [
  { key: 'projects', perm: 'module.projects' }, { key: 'suppliers', perm: 'module.suppliers' }, { key: 'payments', perm: 'module.payments' },
  { key: 'ai', perm: 'ai.use' }, { key: 'audit', perm: 'audit.view' },
];
const MODULE_PERMS = MODULES.map(m => m.perm);
const CURRENCIES = ['CNY', 'USD', 'EUR', 'ILS', 'HKD', 'GBP', 'JPY', 'SGD', 'AED', 'CHF', 'AUD', 'CAD'];
const FieldInput = {
  mixins: [mixin],
  props: { modelValue: null, kind: String, placeholder: String, append: String, size: String, noFuture: Boolean },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    const numVal = computed(() => {
      const v = props.modelValue;
      if (v === null || v === undefined || v === '') return null;
      const x = typeof v === 'number' ? v : Number(String(v).replace(/[^0-9.\-]/g, ''));
      return isNaN(x) ? null : x;
    });
    const dateVal = computed(() => /^\d{4}-\d{2}-\d{2}$/.test(props.modelValue || '') ? props.modelValue : null);
    const legacyText = computed(() => props.kind === 'date' && props.modelValue && !dateVal.value ? props.modelValue : '');
    function setNum(v) { emit('update:modelValue', v === undefined || v === null || Number.isNaN(v) ? null : v); }
    function setCurrency(v) {
      const c = String(v || '').trim().toUpperCase();
      if (c && !/^[A-Z]{3}$/.test(c)) { ElMessage.error(t('currencyRule')); return; }
      emit('update:modelValue', c || null);
    }
    const limits = computed(() => ({
      num: { min: -1e13, max: 1e13 }, pos: { min: 0, max: 1e13 }, pct: { min: 0, max: 100 }, int: { min: 1, max: 100000, step: 1, precision: 0 },
    }[props.kind] || {}));
    return { numVal, dateVal, legacyText, setNum, setCurrency, limits, CURRENCIES, emit };
  },
  template: `
  <el-date-picker v-if="kind === 'date'" :model-value="dateVal" @update:model-value="v => emit('update:modelValue', v || null)"
    type="date" value-format="YYYY-MM-DD" :placeholder="legacyText || placeholder || 'YYYY-MM-DD'" :size="size" clearable style="width:100%"
    :disabled-date="noFuture ? (d => d > new Date()) : undefined" />
  <el-select v-else-if="kind === 'currency'" :model-value="modelValue || ''" @update:model-value="setCurrency" filterable allow-create
    default-first-option clearable :placeholder="placeholder || t('currency')" :size="size" style="width:100%">
    <el-option v-for="c in CURRENCIES" :key="c" :value="c" :label="c" /></el-select>
  <div v-else-if="['num', 'pos', 'pct', 'int'].includes(kind)" class="num-field">
    <el-input-number :model-value="numVal" @update:model-value="setNum" :min="limits.min" :max="limits.max" :step="limits.step || 1"
      :precision="limits.precision" :controls="kind === 'int'" controls-position="right" :value-on-clear="null"
      :placeholder="placeholder" :size="size" style="width:100%" />
    <span v-if="kind === 'pct' || append" class="num-append">{{ kind === 'pct' ? '%' : append }}</span>
  </div>
  <el-input v-else :model-value="modelValue" @update:model-value="v => emit('update:modelValue', v)" :placeholder="placeholder" :size="size" />`,
};

const DataTable = {
  mixins: [mixin], components: { PageRef, FieldInput },
  props: { rows: Array, cols: Array, editing: Boolean, emptyText: String, highlightIndex: { type: Number, default: -1 } },
  emits: ['add', 'remove'],
  computed: {
    shownCols() {
      if (this.editing) return this.cols.filter(c => !c.viewOnly);
      return this.cols.filter(c => !c.editOnly && (!c.optional || (this.rows || []).some(r => r[c.key] !== null && r[c.key] !== undefined && r[c.key] !== '')));
    },
  },
  methods: { rowClass({ rowIndex }) { return rowIndex === this.highlightIndex ? 'hit-row' : ''; } },
  template: `
  <div>
    <el-table :data="rows" border size="small" :empty-text="emptyText || '—'" style="width:100%" :row-class-name="rowClass">
      <el-table-column v-for="c in shownCols" :key="c.key + (c.type||'')" :label="c.label" :width="c.width" :min-width="c.min"
        :align="c.type === 'num' ? 'right' : 'left'">
        <template #default="{ row }">
          <template v-if="editing">
            <FieldInput v-if="c.input || c.type === 'page'" v-model="row[c.key]" :kind="c.input || 'int'" size="small" />
            <el-input v-else-if="c.type === 'long'" v-model="row[c.key]" type="textarea" :autosize="{minRows:1,maxRows:5}" />
            <el-input v-else v-model="row[c.key]" />
          </template>
          <PageRef v-else-if="c.type === 'page'" :p="row[c.key]" />
          <span v-else-if="c.type === 'num'" class="num">{{ fmt(row[c.key]) }}</span>
          <div v-else-if="c.type === 'item'"><div class="t-title">{{ row.name }}</div>
            <div class="small" v-if="row.name_zh">{{ row.name_zh }}</div>
            <div class="muted small" v-if="row.category && row.category !== row.name">{{ row.category }}</div></div>
          <span v-else class="cell-text">{{ row[c.key] }}</span>
        </template>
      </el-table-column>
      <el-table-column v-if="editing" width="56" align="center">
        <template #default="{ $index }">
          <el-button link type="danger" @click="$emit('remove', $index)"><el-icon><Delete /></el-icon></el-button>
        </template>
      </el-table-column>
    </el-table>
    <el-button v-if="editing" class="add-row" size="small" @click="$emit('add')"><el-icon><Plus /></el-icon>{{ t('addRow') }}</el-button>
  </div>`,
};

// ---------- one login per browsing session ----------
// sessionStorage lives as long as the tab (it survives a reload, not closing the tab). A tab that opens
// without the flag asks the other open tabs of the system; if none answers, the old login is ended.
const TAB_ID = Math.random().toString(36).slice(2);
const tabChannel = window.BroadcastChannel ? new BroadcastChannel('cms_tabs') : null;
function tabAlive() { try { return sessionStorage.getItem('cms_alive') === '1'; } catch (e) { return false; } }
function markTabAlive(on) { try { on ? sessionStorage.setItem('cms_alive', '1') : sessionStorage.removeItem('cms_alive'); } catch (e) {} }
if (tabChannel) tabChannel.onmessage = e => {
  if (e.data && e.data.ping && e.data.from !== TAB_ID && tabAlive()) tabChannel.postMessage({ here: true, to: e.data.from });
};
function otherTabOpen() {
  return new Promise(resolve => {
    if (!tabChannel) return resolve(false);
    const ch = new BroadcastChannel('cms_tabs');
    const done = v => { clearTimeout(timer); ch.close(); resolve(v); };
    const timer = setTimeout(() => done(false), 400);
    ch.onmessage = e => { if (e.data && e.data.here && e.data.to === TAB_ID) done(true); };
    ch.postMessage({ ping: true, from: TAB_ID });
  });
}

// ---------- login / setup ----------
const AuthView = {
  mixins: [mixin], components: { PwRules },
  setup() {
    // mode: login | register | done (registration submitted); first run uses the setup form
    const mode = ref('login');
    const f = reactive({ account: '', password: '', password2: '', display_name: '', employee_no: '', captcha: '' });
    const busy = ref(false);
    const cap = reactive({ id: '', image: '' });
    async function loadCaptcha() {
      f.captcha = '';
      try { Object.assign(cap, await api('/api/auth/captcha')); } catch (e) { ElMessage.error(e.message); }
    }
    onMounted(() => { if (!store.needsSetup) loadCaptcha(); });
    const rules = computed(() => ({
      pw: pwOk(f.password),
      same: !!f.password && f.password === f.password2,
      emp: /^[A-Za-z0-9-]{1,32}$/.test(f.employee_no.trim()),
    }));
    const isForm = computed(() => store.needsSetup || mode.value === 'register');
    const formOk = computed(() => {
      const r = rules.value;
      return r.pw && r.same && r.emp && !!f.display_name.trim();
    });
    function reset() { Object.assign(f, { account: '', password: '', password2: '', display_name: '', employee_no: '', captcha: '' }); }
    function switchTo(m) { mode.value = m; reset(); if (m !== 'done') loadCaptcha(); }
    async function submit() {
      if (isForm.value && !formOk.value) { ElMessage.error(t('fixForm')); return; }
      if (!store.needsSetup && !f.captcha.trim()) { ElMessage.error(t('captchaPh')); return; }
      busy.value = true;
      try {
        if (store.needsSetup) {
          const r = await api('/api/auth/setup', { method: 'POST', json: { password: f.password, display_name: f.display_name, employee_no: f.employee_no.trim() } });
          store.user = r.user; store.needsSetup = false;
        } else if (mode.value === 'register') {
          await api('/api/auth/register', { method: 'POST', json: { password: f.password, password2: f.password2, display_name: f.display_name, employee_no: f.employee_no.trim(), captcha_id: cap.id, captcha: f.captcha } });
          mode.value = 'done';
        } else {
          const r = await api('/api/auth/login', { method: 'POST', json: { account: f.account.trim(), password: f.password, captcha_id: cap.id, captcha: f.captcha } });
          store.user = r.user;
        }
      } catch (e) { ElMessage.error(e.message); if (!store.needsSetup) loadCaptcha(); }  // a captcha works only once
      busy.value = false;
    }
    function toggleLang() { store.lang = store.lang === 'zh' ? 'en' : 'zh'; try { localStorage.setItem('cms_lang', store.lang); } catch (e) {} }
    return { mode, f, busy, rules, isForm, formOk, submit, switchTo, store, toggleLang, cap, loadCaptcha };
  },
  template: `
  <div class="auth-page">
    <a v-if="store.portalUrl" class="portal-link portal-link-auth" :href="store.portalUrl" :title="t('portalTitle')"><el-icon><ArrowLeft /></el-icon><span>{{ t('portalBack') }}</span></a>
    <div class="auth-card">
      <div class="brand auth-brand"><div class="brand-mark" aria-hidden="true"></div>
        <div><div class="brand-name dark">{{ t('appName') }}</div><div class="brand-sub">SIPG Bayport</div></div></div>

      <template v-if="mode === 'done' && !store.needsSetup">
        <el-result icon="success" :title="t('regDoneTitle')" :sub-title="t('regDoneText')">
          <template #extra><el-button type="primary" @click="switchTo('login')">{{ t('backToLogin') }}</el-button></template>
        </el-result>
      </template>

      <template v-else>
        <h1>{{ store.needsSetup ? t('setupTitle') : mode === 'register' ? t('registerTitle') : t('loginTitle') }}</h1>
        <p v-if="store.needsSetup" class="note">{{ t('setupText') }}</p>
        <p v-else-if="mode === 'register'" class="note">{{ t('registerText') }}</p>
        <el-form label-position="top" @submit.prevent="submit">
          <el-form-item v-if="!isForm" :label="t('employeeNo')">
            <el-input v-model="f.account" autocomplete="username" autofocus maxlength="32" :placeholder="t('loginAccountPh')" />
            <div class="rule">{{ t('loginHint') }}</div>
          </el-form-item>
          <template v-if="isForm">
            <el-form-item :label="t('displayName')"><el-input v-model="f.display_name" maxlength="40" /></el-form-item>
            <el-form-item :label="t('employeeNo')">
              <el-input v-model="f.employee_no" maxlength="32" :placeholder="t('employeeNoPh')" autocomplete="username" />
              <div class="rule">• {{ t('empIsAccount') }}</div>
              <div class="rule" :class="{ ok: rules.emp, bad: f.employee_no && !rules.emp }">{{ rules.emp ? '✓' : '•' }} {{ t('ruleEmployeeNo') }}</div>
            </el-form-item>
          </template>
          <el-form-item :label="t('password')">
            <el-input v-model="f.password" type="password" show-password :autocomplete="isForm ? 'new-password' : 'current-password'" />
            <PwRules v-if="isForm" :pw="f.password" />
          </el-form-item>
          <el-form-item v-if="isForm" :label="t('passwordAgain')">
            <el-input v-model="f.password2" type="password" show-password autocomplete="new-password" />
            <div v-if="f.password2" class="rule" :class="{ ok: rules.same, bad: !rules.same }">{{ rules.same ? '✓ ' + t('pwSame') : '✗ ' + t('pwMismatch') }}</div>
          </el-form-item>
          <el-form-item v-if="!store.needsSetup" :label="t('captcha')">
            <div class="captcha-row">
              <el-input v-model="f.captcha" maxlength="4" autocomplete="off" :placeholder="t('captchaPh')" />
              <img v-if="cap.image" :src="cap.image" class="captcha-img" :alt="t('captcha')" :title="t('captchaRefresh')" @click="loadCaptcha" />
            </div>
          </el-form-item>
          <el-button type="primary" size="large" class="w100" :loading="busy" native-type="submit" :disabled="isForm && !formOk">
            {{ store.needsSetup ? t('setupBtn') : mode === 'register' ? t('submitRegister') : t('login') }}</el-button>
        </el-form>
        <div class="auth-foot">
          <template v-if="!store.needsSetup">
            <span v-if="mode === 'login'" class="muted">{{ t('noAccount') }} <a href="#" @click.prevent="switchTo('register')">{{ t('registerBtn') }}</a></span>
            <span v-else class="muted">{{ t('haveAccount') }} <a href="#" @click.prevent="switchTo('login')">{{ t('backToLogin') }}</a></span>
          </template>
          <button class="lang-link" type="button" @click="toggleLang">{{ t('lang') }}</button>
        </div>
      </template>
    </div>
  </div>`,
};

// ---------- search results grouped by contract ----------
const SearchResults = {
  mixins: [mixin], components: { HL }, props: { rows: Array, q: String },
  setup(props) {
    function titleOf(r) { return (store.lang === 'zh' ? (r.title_zh || r.title) : (r.title || r.title_zh)) || r.file_name; }
    const words = computed(() => (props.q || '').split(/\s+/).filter(Boolean));
    function open(r, query) { go('detail', r.id, Object.assign({ q: props.q }, query || {})); }
    function empty(h) { return !h || (!h.items.length && !h.terms.length && !h.page_total); }
    return { titleOf, words, open, empty };
  },
  template: `
  <div class="results">
    <div class="muted mb-s">{{ t('resultsFor', { n: rows.length }) }}</div>
    <div v-for="r in rows" :key="r.id" class="result">
      <div class="result-head" @click="open(r)">
        <div class="result-title">
          <span class="mono-ish" v-if="r.contract_no">{{ r.contract_no }}</span>
          <b><HL :text="titleOf(r)" :words="words" /></b>
        </div>
        <div class="meta-row">
          <HL :text="r.party_b || ''" :words="words" />
          <el-tag v-if="r.contract_type" type="info" effect="plain" size="small">{{ t('t_' + r.contract_type) }}</el-tag>
          <el-tag :type="statusTag(r.status)" size="small">{{ t('s_' + r.status) }}</el-tag>
          <span class="num" v-if="r.total_amount != null">{{ fmt(r.total_amount, r.currency) }}</span>
        </div>
      </div>
      <div class="hit-group" v-if="r.hits.items.length">
        <div class="hit-label">{{ t('hitItems') }} ({{ r.hits.items.length }})</div>
        <div v-for="it in r.hits.items" :key="'i' + it.index" class="hit" @click="open(r, { tab: 'amounts', item: it.index, p: it.page || '' })">
          <div class="hit-main"><HL :text="it.name" :words="words" /><span class="muted small" v-if="it.name_zh"> · <HL :text="it.name_zh" :words="words" /></span>
            <div class="muted small" v-if="it.description"><HL :text="it.description" :words="words" /></div></div>
          <span class="num hit-amt">{{ fmt(it.amount, it.currency || r.currency) }}</span>
          <span class="pg" v-if="it.page">p.{{ it.page }}</span>
        </div>
      </div>
      <div class="hit-group" v-if="r.hits.terms.length">
        <div class="hit-label">{{ t('hitTerms') }} ({{ r.hits.terms.length }})</div>
        <div v-for="(x, i) in r.hits.terms.slice(0, 5)" :key="'t' + i" class="hit" @click="open(r, { tab: x.tab, p: x.page || '' })">
          <div class="hit-main"><b><HL :text="x.kind.startsWith('summary') || x.kind.startsWith('scope') ? t('f_' + x.kind) : x.title" :words="words" /></b>
            <div class="muted small"><HL :text="x.text" :words="words" /></div></div>
          <span class="pg" v-if="x.page">p.{{ x.page }}</span>
        </div>
      </div>
      <div class="hit-group" v-if="r.hits.page_total">
        <div class="hit-label">{{ t('hitPages') }} · {{ t('pagesMatched', { n: r.hits.page_total }) }}</div>
        <div v-for="p in r.hits.pages" :key="'p' + p.page" class="hit" @click="open(r, { tab: 'source', p: p.page })">
          <div class="hit-main small"><HL :text="p.text" :words="words" /></div>
          <span class="pg">p.{{ p.page }}</span>
        </div>
      </div>
      <div class="hit-group muted small" v-if="empty(r.hits)">{{ t('nameHit') }}</div>
    </div>
  </div>`,
};

// ---------- list view ----------
const ListView = {
  mixins: [mixin], components: { SearchResults, ContractPick, PickSelect },
  setup() {
    const rows = ref([]); const stats = ref({ by_status: {}, parties: [], years: [], count: 0 }); const facets = ref({});
    const loading = ref(true); const showUpload = ref(false); const uploader = ref(null);
    const up = reactive({ total: 0, done: 0, created: 0 });
    const f = reactive({ q: '', type: '', party: '', year: '', status: '', lifecycle: '', signing: '', dept: '', project: '', supplier: '', pay_mode: '', open_ended: '' });
    const projects = ref([]);
    api('/api/projects').then(r => { projects.value = r.projects; }).catch(() => {});
    const depts = ref([]);
    api('/api/departments').then(r => { depts.value = r; }).catch(() => {});
    const page = ref(1); const total = ref(0);
    const { filterOn, clearFilters } = keepFilters('list', f, page);
    const pageSize = ref((() => { try { return Number(localStorage.getItem('cms_page_size')) || 20; } catch (e) { return 20; } })());
    // only the filters that are set: a cleared select is undefined, which must not be sent as the text "undefined"
    function filterParams() {
      const p = new URLSearchParams();
      for (const k in f) if (f[k] !== undefined && f[k] !== null && String(f[k]).trim() !== '') p.set(k, f[k]);
      return p;
    }
    let timer = null, debounce = null, seq = 0;
    async function load() {
      const my = ++seq;
      const p = filterParams(); p.set('page', page.value); p.set('page_size', pageSize.value);
      try {
        const [r, s, fc] = await Promise.all([api('/api/contracts?' + p.toString()), api('/api/stats'), api('/api/contracts/facets?' + filterParams().toString())]);
        if (my !== seq) return;
        if (!r.rows.length && r.total && page.value > 1) { page.value = Math.ceil(r.total / pageSize.value); return load(); }
        rows.value = r.rows; total.value = r.total; stats.value = s; facets.value = fc;
      } catch (e) { ElMessage.error(e.message); }
      loading.value = false;
      clearTimeout(timer);
      if (rows.value.some(r => WORKING.includes(r.status))) timer = setTimeout(load, 3000);
    }
    function firstPage() { page.value = 1; load(); }
    watch(() => [f.type, f.party, f.year, f.status, f.lifecycle, f.signing, f.dept, f.project, f.supplier, f.pay_mode, f.open_ended], firstPage);
    watch(() => f.q, () => { clearTimeout(debounce); debounce = setTimeout(firstPage, 300); });
    function onPage(n) { page.value = n; load(); window.scrollTo(0, 0); }
    function onPageSize(n) { pageSize.value = n; try { localStorage.setItem('cms_page_size', n); } catch (e) {} firstPage(); }
    onMounted(load);
    onBeforeUnmount(() => clearTimeout(timer));
    const filtered = computed(() => !!(f.q || f.type || f.party || f.year || f.status || f.lifecycle || f.signing || f.dept || f.project || f.supplier || f.pay_mode || f.open_ended));
    const searching = computed(() => !!f.q.trim());
    const working = computed(() => WORKING.reduce((a, s) => a + (stats.value.by_status[s] || 0), 0));

    // upload dialog: count files, close automatically when every file has finished
    function onChange(file) { if (file.status === 'ready') up.total++; }
    function finishOne() {
      up.done++;
      if (up.done >= up.total) {
        if (up.created) ElMessage.success(t('uploaded_ok', { n: up.created }));
        setTimeout(() => { showUpload.value = false; uploader.value && uploader.value.clearFiles(); Object.assign(up, { total: 0, done: 0, created: 0 }); }, 400);
        load();
      }
    }
    function onUploaded(res) {
      (res.duplicates || []).forEach(d => ElMessage.warning(t('duplicate', { f: d.file })));
      (res.rejected || []).forEach(x => ElMessage.error({ message: typeof x === 'string' ? t('uploadRejected', { f: x }) : x.file + '：' + x.reason,
        duration: 10000, showClose: true }));
      up.created += (res.created || []).length;
      finishOne();
    }
    function onUploadError(err) {
      let msg = String(err && err.message || err);
      try { msg = JSON.parse(msg).detail || msg; } catch (e) {}
      ElMessage.error(msg); finishOne();
    }
    // new contracts can go into a project and be linked with an earlier or main contract
    const link = reactive({ project_id: null, relation: '', parent_id: null, open_ended: '' }); const options = ref([]);
    const linkReady = computed(() => !link.relation || !!link.parent_id);
    const uploadData = computed(() => ({ project_id: link.project_id || '', relation: link.relation || '', parent_id: link.relation && link.parent_id || '', open_ended: link.open_ended }));
    function openUpload() {
      Object.assign(link, { project_id: null, relation: '', parent_id: null, open_ended: '' }); showUpload.value = true;
      api('/api/contracts/options').then(r => { options.value = r; }).catch(() => {});
    }
    function pickParent(id) {   // the project of the earlier contract, unless another one was chosen
      link.parent_id = id;
      const o = options.value.find(x => x.id === id);
      if (o && o.project_id && !link.project_id) link.project_id = o.project_id;
    }
    const supplierName = ref('');
    if (f.supplier) api('/api/suppliers').then(r => { supplierName.value = (r.find(s => String(s.id) === String(f.supplier)) || {}).name || ''; }).catch(() => {});
    function onDialogClosed() { uploader.value && uploader.value.clearFiles(); Object.assign(up, { total: 0, done: 0, created: 0 }); }

    // every contract that matches the filters, on all pages
    function exportXlsx() { const p = filterParams(); p.set('lang', store.lang); location.href = '/api/export.xlsx?' + p.toString(); }
    function titleOf(r) { return (store.lang === 'zh' ? (r.title_zh || r.title) : (r.title || r.title_zh)) || r.file_name; }
    return { filterOn, clearFilters, projects, depts, facets, rows, stats, f, loading, filtered, page, pageSize, total, onPage, onPageSize, searching, working, showUpload, uploader, up, onChange, onUploaded, onUploadError,
      onDialogClosed, exportXlsx, titleOf, link, options, linkReady, uploadData, openUpload, pickParent, supplierName, RELATIONS, PAY_MODES, TYPES, SIGNINGS, STATUSES, LIFECYCLES, WORKING, go };
  },
  template: `
  <div>
    <div class="ph">
      <div><h1>{{ t('contracts') }}</h1><div class="sub">{{ t('contractsSub') }}</div></div>
      <div class="actions">
        <el-button v-if="can('contract.export')" @click="exportXlsx" :disabled="!rows.length"><el-icon><Download /></el-icon>{{ t('export') }}</el-button>
        <el-button v-if="can('contract.upload')" type="primary" @click="openUpload"><el-icon><Upload /></el-icon>{{ t('upload') }}</el-button>
      </div>
    </div>

    <div class="ledger" v-if="stats.count">
      <div><div class="k">{{ t('total') }}</div><div class="v">{{ stats.count }}</div></div>
      <div><div class="k">{{ t('toReview') }}</div><div class="v amber">{{ stats.by_status.review || 0 }}</div></div>
      <div><div class="k">{{ t('s_confirmed') }}</div><div class="v">{{ stats.by_status.confirmed || 0 }}</div></div>
      <div v-if="working"><div class="k">{{ t('processing') }}</div><div class="v">{{ working }}</div></div>
    </div>

    <div class="filters">
      <el-input v-model="f.q" :placeholder="t('search')" clearable class="grow" size="large"><template #prefix><el-icon><Search /></el-icon></template></el-input>
      <el-select v-model="f.type" :placeholder="t('type')" clearable style="width:140px">
        <el-option v-for="x in facetOf(TYPES, facets.type, f.type)" :key="x" :value="x" :label="t('t_' + x)" /></el-select>
      <el-select v-model="f.signing" :placeholder="t('signingKind')" clearable style="width:120px">
        <el-option v-for="x in facetOf(SIGNINGS.concat('supplement'), facets.signing, f.signing)" :key="x" :value="x" :label="t('k_' + x)" /></el-select>
      <el-select v-model="f.pay_mode" :placeholder="t('payMode')" clearable style="width:120px">
        <el-option v-for="x in facetOf(PAY_MODES, facets.pay_mode, f.pay_mode)" :key="x" :value="x" :label="t('pm_' + x)" /></el-select>
      <el-select v-model="f.open_ended" :placeholder="t('openEnded')" clearable style="width:120px">
        <el-option v-for="x in facetOf(['1', '0'], facets.open_ended, f.open_ended)" :key="x" :value="x" :label="t(x === '1' ? 'openYes' : 'openNo')" /></el-select>
      <PickSelect v-model="f.party" empty-value="" :options="facetList(facets.party, f.party).map(x => ({ value: x, label: x }))" :placeholder="t('party')" style="width:220px" />
      <el-select v-model="f.year" :placeholder="t('year')" clearable style="width:110px">
        <el-option v-for="x in facetList(facets.year, f.year)" :key="x" :value="x" :label="x" /></el-select>
      <el-select v-model="f.status" :placeholder="t('status')" clearable style="width:130px">
        <el-option v-for="x in facetOf(STATUSES, facets.status, f.status)" :key="x" :value="x" :label="t('s_' + x)" /></el-select>
      <el-select v-if="depts.length" v-model="f.dept" :placeholder="t('department')" clearable style="width:150px">
        <el-option v-if="facetOf(['none'], facets.dept, f.dept).length" value="none" :label="t('companyWide')" />
        <el-option v-for="d in depts.filter(x => facetOf([String(x.id)], facets.dept, f.dept).length)" :key="d.id" :value="String(d.id)" :label="d.name" /></el-select>
      <el-select v-model="f.lifecycle" :placeholder="t('lifecycle')" clearable style="width:130px">
        <el-option v-for="x in facetOf(LIFECYCLES, facets.lifecycle, f.lifecycle)" :key="x" :value="x" :label="t('l_' + x)" /></el-select>
      <PickSelect v-if="projects.length" v-model="f.project" empty-value="" :options="facetProjects(facets, projects, f.project)" :placeholder="t('project')" style="width:200px" />
      <el-button v-if="filterOn" link type="primary" @click="clearFilters">{{ t('clearFilters') }}</el-button>
    </div>

    <div v-if="f.supplier" class="mb"><el-tag closable @close="f.supplier = ''">{{ t('supplier') }}：{{ supplierName }}</el-tag></div>
    <SearchResults v-if="searching && rows.length" :rows="rows" :q="f.q" />
    <div v-else class="panel" v-loading="loading">
      <el-table v-if="rows.length" :data="rows" @row-click="r => go('detail', r.id)" row-class-name="click" style="width:100%">
        <el-table-column :label="t('year')" width="66">
          <template #default="{ row }"><span class="num">{{ row.year || '—' }}</span></template></el-table-column>
        <el-table-column :label="t('contractNo')" :width="vw >= 1500 ? 145 : 136">
          <template #default="{ row }"><span class="mono-ish">{{ row.contract_no || '—' }}</span></template></el-table-column>
        <el-table-column :label="t('title')" :min-width="vw >= 1500 ? 200 : 170">
          <template #default="{ row }">
            <div class="t-title">{{ titleOf(row) }}</div>
            <div v-if="row.project_name" class="proj-line"><el-icon><FolderOpened /></el-icon>{{ row.project_name }}</div>
            <div class="muted small" v-if="WORKING.includes(row.status)">{{ row.progress }}</div>
          </template></el-table-column>
        <el-table-column v-if="vw >= 1640" :label="t('type')" width="104">
          <template #default="{ row }"><el-tag v-if="row.contract_type" type="info" effect="plain" size="small">{{ t('t_' + row.contract_type) }}</el-tag></template></el-table-column>
        <el-table-column :label="t('signingKind')" width="106">
          <template #default="{ row }"><el-tag v-if="signingOf(row)" :type="row.signing_kind === 'renewal' ? 'primary' : 'info'" effect="plain" size="small">{{ signingOf(row) }}</el-tag>
            <span v-else class="muted">—</span></template></el-table-column>
        <el-table-column :label="t('servicePeriod')" width="134">
          <template #default="{ row }"><div class="num period">{{ periodOf(row) || '—' }}</div>
            <div v-if="row.service_days" class="small num muted">{{ t('totalDays', { n: row.service_days }) }}</div>
            <div v-if="daysLeftOf(row)" class="small num" :class="row.days_left < 0 ? 'danger' : row.days_left <= 30 ? 'amber' : ''">{{ daysLeftOf(row) }}</div></template></el-table-column>
        <el-table-column :label="t('partyB')" :min-width="vw >= 1500 ? 160 : 130">
          <template #default="{ row }"><div class="party-cell" :title="row.party_name">{{ row.party_name }}</div>
            <el-tag v-if="supplierOpen(row)" type="warning" effect="plain" size="small">{{ t(row.supplier_match === 'close' ? 'supToCheck' : 'supNotFound') }}</el-tag></template></el-table-column>
        <el-table-column v-if="depts.length && vw >= 1680" :label="t('department')" min-width="110">
          <template #default="{ row }">
            <template v-if="(row.departments || []).length"><el-tag v-for="d in row.departments" :key="d.id" size="small" effect="plain" class="mr-xs">{{ d.name }}</el-tag></template>
            <span v-else class="muted small">{{ t('companyWide') }}</span>
          </template></el-table-column>
        <el-table-column :label="t('totalAmount')" width="165" align="right">
          <template #default="{ row }"><span v-if="row.total_amount != null" class="money"><span class="cur">{{ row.currency }}</span> <span class="amt">{{ fmt(row.total_amount) }}</span></span>
            <div v-if="feeOf(row)" class="small num muted">{{ feeOf(row) }}</div>
            <div v-if="row.price_cap" class="small num muted">{{ t('capOf', { v: fmt(row.price_cap, row.currency) }) }}</div>
            <el-tag v-if="row.open_ended" size="small" type="warning" effect="plain">{{ t('openYes') }}</el-tag></template></el-table-column>
        <el-table-column v-if="can('module.payments')" :label="t('payProgress')" width="90">
          <template #default="{ row }"><template v-if="row.payments">
            <span :class="{ danger: row.payments.overdue }">{{ row.payments.paid }}/{{ row.payments.total }}</span>
            <el-tag v-if="row.payments.overdue" type="danger" size="small" effect="plain" class="ml-xs">{{ t('payOverdue') }}</el-tag>
            <el-tag v-if="row.payments.incomplete" type="warning" size="small" effect="plain" class="ml-xs">{{ t('ps_incomplete') }}</el-tag>
          </template></template></el-table-column>
        <el-table-column v-if="vw >= 1600" :label="t('signingDate')" width="105">
          <template #default="{ row }">{{ row.signing_date || row.effective_date || '—' }}</template></el-table-column>
        <el-table-column :label="t('status')" width="96" :fixed="vw >= 640 ? 'right' : false">
          <template #default="{ row }"><el-tag :type="statusTag(row.status)" size="small">{{ t('s_' + row.status) }}</el-tag></template></el-table-column>
        <el-table-column v-if="vw >= 1780" :label="t('reviewedBy')" width="90">
          <template #default="{ row }"><span class="muted">{{ row.confirmed_by || '' }}</span></template></el-table-column>
      </el-table>
      <el-empty v-else-if="!loading && filtered" :description="t('noMatch')" />
      <div v-else-if="!loading" class="empty-state">
        <h2>{{ t('emptyTitle') }}</h2><p>{{ t('emptyText') }}</p>
        <el-button v-if="can('contract.upload')" type="primary" size="large" @click="openUpload"><el-icon><Upload /></el-icon>{{ t('upload') }}</el-button>
      </div>
    </div>

    <div class="pager" v-if="total > 0">
      <el-pagination background :current-page="page" :page-size="pageSize" :page-sizes="[20, 50, 100]" :total="total"
        :layout="vw < 640 ? 'total, prev, pager, next' : vw < 1024 ? 'total, sizes, prev, pager, next' : 'total, sizes, prev, pager, next, jumper'"
        :pager-count="vw < 640 ? 5 : 7" :size="vw < 640 ? 'small' : 'default'" @current-change="onPage" @size-change="onPageSize" />
    </div>

    <el-dialog v-model="showUpload" :title="t('uploadTitle')" width="560px" @closed="onDialogClosed">
      <el-form label-width="84px" label-position="left" class="link-form" @submit.prevent>
        <el-form-item v-if="can('module.projects')" :label="t('project')"><PickSelect v-model="link.project_id" :options="projectOpts(projects)" :placeholder="t('noProject')" style="width:100%" /></el-form-item>
        <el-form-item :label="t('relation')"><el-radio-group v-model="link.relation">
          <el-radio-button value="">{{ t('relNone') }}</el-radio-button><el-radio-button v-for="x in RELATIONS" :key="x" :value="x">{{ t('k_' + x) }}</el-radio-button></el-radio-group></el-form-item>
        <el-form-item v-if="link.relation" :label="t('rel_' + link.relation)" required><ContractPick :model-value="link.parent_id" :options="options" @update:model-value="pickParent" /></el-form-item>
        <el-form-item :label="t('openEnded')"><el-radio-group v-model="link.open_ended"><el-radio-button value="">{{ t('byAi') }}</el-radio-button>
          <el-radio-button value="1">{{ t('isYes') }}</el-radio-button><el-radio-button value="0">{{ t('isNo') }}</el-radio-button></el-radio-group></el-form-item>
      </el-form>
      <el-upload ref="uploader" drag multiple action="/api/contracts" name="files" accept=".pdf,.docx,.txt" :data="uploadData" :disabled="!linkReady" :class="{ 'up-off': !linkReady }"
        :on-change="onChange" :on-success="onUploaded" :on-error="onUploadError">
        <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
        <div class="el-upload__text">{{ t('uploadHint') }}</div>
        <template #tip><div class="el-upload__tip">{{ up.total && up.done < up.total ? t('uploadingN', { n: up.total - up.done }) : t('uploadTip') }}</div></template>
      </el-upload>
    </el-dialog>
  </div>`,
};

// ---------- payments ----------
const PAY_FIELDS = { seq: null, trigger_zh: '', trigger_en: '', percentage: null, amount: null, currency: '', due_rule: '',
  due_date: '', status: 'pending', paid_amount: null, paid_date: '', note: '' };
function todayStr() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function payOverdue(p, today) { return p.status !== 'paid' && p.due_date && p.due_date < (today || todayStr()); }
// paid / incomplete (marked paid but amount, date or currency missing) / overdue / pending — same rule as the server
function payState(p, today) {
  if (p.state) return p.state;
  if (p.status === 'paid') return (num(p.paid_amount) > 0 && p.paid_date && p.currency) ? 'paid' : 'incomplete';
  return payOverdue(p, today) ? 'overdue' : 'pending';
}
const PAY_TAG = { paid: 'success', incomplete: 'warning', overdue: 'danger', pending: 'info' };
function payLabel(p) { return (store.lang === 'zh' ? (p.trigger_zh || p.trigger_en) : (p.trigger_en || p.trigger_zh)) || '—'; }
function fileSize(n) { return n == null ? '' : n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1024 / 1024).toFixed(1) + ' MB'; }
function sumsByCurrency(rows, key) {
  const out = {};
  rows.forEach(r => { const v = num(r[key]); if (v !== null) { const c = r.currency || ''; out[c] = (out[c] || 0) + v; } });
  return Object.entries(out).map(([c, v]) => fmt(Math.round(v * 100) / 100, c)).join(' + ') || '—';
}

// record dialog, shared by the contract page and the tracking page
const PaymentDialog = {
  mixins: [mixin], components: { FieldInput }, props: ['modelValue', 'payment', 'contractId', 'currency'], emits: ['update:modelValue', 'saved'],
  setup(props, { emit }) {
    const f = reactive({ ...PAY_FIELDS }); const saving = ref(false); const files = ref([]); const pid = ref(null);
    const uploader = ref(null);
    watch(() => props.modelValue, open => {
      if (!open) return;
      const p = props.payment || {};
      Object.keys(PAY_FIELDS).forEach(k => { f[k] = p[k] !== undefined && p[k] !== null ? p[k] : PAY_FIELDS[k]; });
      if (!p.id && !f.currency) f.currency = props.currency || '';
      pid.value = p.id || null; files.value = (p.files || []).slice();
    });
    function setPaid(v) {
      f.status = v;
      if (v === 'paid') {
        if ((f.paid_amount === null || f.paid_amount === '') && num(f.amount) > 0) f.paid_amount = num(f.amount);
        if (!f.paid_date) f.paid_date = todayStr();
        if (!f.currency) f.currency = props.currency || '';
      }
    }
    function problems() {
      if (f.status !== 'paid') return [];
      const out = [];
      if (!(num(f.paid_amount) > 0)) out.push(t('payPaidAmount'));
      if (!f.paid_date) out.push(t('payPaidDate'));
      if (!f.currency) out.push(t('currency'));
      return out;
    }
    async function save() {
      const missing = problems();
      if (missing.length) { ElMessage.error(t('payNeed', { f: missing.join('、') })); return; }
      if (f.status === 'paid' && f.paid_date > todayStr()) { ElMessage.error(t('payNoFuture')); return; }
      saving.value = true;
      try {
        const body = { ...f };
        const r = pid.value ? await api('/api/payments/' + pid.value, { method: 'PUT', json: body })
          : await api('/api/contracts/' + props.contractId + '/payments', { method: 'POST', json: body });
        ElMessage.success(t('saved'));
        if (!pid.value) { pid.value = r.id; emit('saved'); return; }  // stay open so proof can be uploaded
        emit('saved'); emit('update:modelValue', false);
      } catch (e) { ElMessage.error(e.message); }
      saving.value = false;
    }
    function onUploaded(res) { files.value.push(...res); emit('saved'); }
    function onUploadError(err) {
      let msg = String(err && err.message || err);
      try { msg = JSON.parse(msg).detail || msg; } catch (e) {}
      ElMessage.error(msg);
    }
    async function removeFile(fl) {
      try { await ElMessageBox.confirm(t('payFileDeleteConfirm'), { type: 'warning' }); } catch (e) { return; }
      try { await api('/api/payment-files/' + fl.id, { method: 'DELETE' }); files.value = files.value.filter(x => x.id !== fl.id); emit('saved'); }
      catch (e) { ElMessage.error(e.message); }
    }
    async function removeNode() {
      try { await ElMessageBox.confirm(t('payDeleteConfirm'), { type: 'warning' }); } catch (e) { return; }
      try { await api('/api/payments/' + pid.value, { method: 'DELETE' }); emit('saved'); emit('update:modelValue', false); }
      catch (e) { ElMessage.error(e.message); }
    }
    return { f, saving, files, pid, uploader, setPaid, save, onUploaded, onUploadError, removeFile, removeNode, fileSize, emit };
  },
  template: `
  <el-dialog :model-value="modelValue" @update:model-value="v => emit('update:modelValue', v)" :title="pid ? t('payEditTitle') : t('payNewTitle')" width="640px" append-to-body @closed="saving = false">
    <el-form label-width="130px" label-position="left" class="pay-form" @submit.prevent>
      <div class="pay-status-row">
        <el-radio-group :model-value="f.status" @update:model-value="setPaid" size="large">
          <el-radio-button value="pending">{{ t('ps_pending') }}</el-radio-button>
          <el-radio-button value="paid">{{ t('ps_paid') }}</el-radio-button>
        </el-radio-group>
      </div>
      <template v-if="f.status === 'paid'">
        <el-form-item :label="t('payPaidAmount')" required><FieldInput v-model="f.paid_amount" kind="pos" :append="f.currency" /></el-form-item>
        <el-form-item :label="t('payPaidDate')" required><FieldInput v-model="f.paid_date" kind="date" no-future /></el-form-item>
        <el-form-item :label="t('currency')" required><FieldInput v-model="f.currency" kind="currency" /></el-form-item>
      </template>
      <el-form-item :label="t('payNote')"><el-input v-model="f.note" type="textarea" :autosize="{ minRows: 1, maxRows: 4 }" /></el-form-item>
      <el-divider content-position="left">{{ t('payNodeInfo') }}</el-divider>
      <el-form-item :label="t('paySeq')"><div style="width:140px"><FieldInput v-model="f.seq" kind="int" /></div></el-form-item>
      <el-form-item :label="t('payConditionZh')"><el-input v-model="f.trigger_zh" /></el-form-item>
      <el-form-item :label="t('payConditionEn')"><el-input v-model="f.trigger_en" /></el-form-item>
      <div class="pay-grid">
        <el-form-item :label="t('payPct')"><FieldInput v-model="f.percentage" kind="pct" /></el-form-item>
        <el-form-item :label="t('payPlanned')"><FieldInput v-model="f.amount" kind="pos" :append="f.currency" /></el-form-item>
      </div>
      <div class="pay-grid">
        <el-form-item v-if="f.status !== 'paid'" :label="t('currency')"><FieldInput v-model="f.currency" kind="currency" /></el-form-item>
        <el-form-item :label="t('payDue')"><FieldInput v-model="f.due_date" kind="date" /></el-form-item>
      </div>
      <el-form-item :label="t('payDueRule')"><el-input v-model="f.due_rule" /></el-form-item>
      <el-divider content-position="left">{{ t('payProof') }}</el-divider>
      <div v-if="!pid" class="muted small">{{ t('paySaveFirst') }}</div>
      <template v-else>
        <div v-for="fl in files" :key="fl.id" class="proof-row">
          <el-icon><Paperclip /></el-icon>
          <a :href="'/api/payment-files/' + fl.id" target="_blank" rel="noopener">{{ fl.file_name }}</a>
          <span class="muted small">{{ fileSize(fl.size) }} · {{ fl.uploaded_by }} · {{ (fl.uploaded_at || '').slice(0, 16) }}</span>
          <a class="muted small" :href="'/api/payment-files/' + fl.id + '?download=1'">{{ t('download') }}</a>
          <el-button link type="danger" size="small" @click="removeFile(fl)"><el-icon><Delete /></el-icon></el-button>
        </div>
        <el-upload ref="uploader" drag multiple :action="'/api/payments/' + pid + '/files'" name="files" :show-file-list="false"
          accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx" :on-success="onUploaded" :on-error="onUploadError" class="proof-upload">
          <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
          <div class="el-upload__text">{{ t('payProofHint') }}</div>
        </el-upload>
      </template>
    </el-form>
    <template #footer>
      <el-button v-if="pid" type="danger" plain class="fl" @click="removeNode">{{ t('payDelete') }}</el-button>
      <el-button @click="emit('update:modelValue', false)">{{ t('close') }}</el-button>
      <el-button type="primary" :loading="saving" @click="save">{{ t('save') }}</el-button>
    </template>
  </el-dialog>`,
};

// payment execution on the contract page
const PaymentPanel = {
  mixins: [mixin], components: { PageRef, PaymentDialog },
  props: { contractId: [Number, String], currency: String, working: Boolean, embedded: Boolean },
  emits: ['changed'],
  setup(props, { emit }) {
    const rows = ref([]); const today = ref(todayStr()); const loading = ref(true);
    const dlg = ref(false); const current = ref(null);
    async function load() {
      try { const r = await api('/api/contracts/' + props.contractId + '/payments'); rows.value = r.rows; today.value = r.today; }
      catch (e) { ElMessage.error(e.message); }
      loading.value = false;
    }
    onMounted(load);
    async function saved() { await load(); emit('changed'); }
    const compact = computed(() => props.embedded && store.vw < 1500);  // inside the tracking page: fewer, narrower columns
    // phones, and the tracking page below 1200 px: status, dates and amounts stacked under the condition
    const stacked = computed(() => store.vw < 640 || (props.embedded && store.vw < 1200));
    watch(() => props.working, (now, before) => { if (before && !now) load(); });  // AI finished: nodes may have changed
    const paid = computed(() => rows.value.filter(r => payState(r, today.value) === 'paid'));
    const overdue = computed(() => rows.value.filter(r => payState(r, today.value) === 'overdue').length);
    const incomplete = computed(() => rows.value.filter(r => payState(r, today.value) === 'incomplete').length);
    function open(p) { current.value = p; dlg.value = true; }
    return { rows, today, loading, dlg, current, paid, overdue, incomplete, open, load, saved, compact, stacked, payOverdue, payState, PAY_TAG, payLabel, sumsByCurrency };
  },
  template: `
  <div :class="embedded ? 'pay-embedded' : 'card'" v-loading="loading">
    <div class="card-head">
      <div v-if="!embedded"><h2>{{ t('payExec') }}</h2><div class="muted small">{{ t('payExecSub') }}</div></div><div v-else></div>
      <el-button v-if="can('payment.record')" size="small" @click="open(null)"><el-icon><Plus /></el-icon>{{ t('payAdd') }}</el-button>
    </div>
    <div v-if="rows.length && !embedded" class="pay-sum">
      <div><div class="k">{{ t('payProgress') }}</div><div class="v">{{ paid.length }} / {{ rows.length }}</div></div>
      <div><div class="k">{{ t('payPlannedTotal') }}</div><div class="v num">{{ sumsByCurrency(rows, 'amount') }}</div></div>
      <div><div class="k">{{ t('payPaidTotal') }}</div><div class="v num">{{ sumsByCurrency(paid, 'paid_amount') }}</div></div>
      <div v-if="overdue"><div class="k">{{ t('payOverdue') }}</div><div class="v danger">{{ overdue }}</div></div>
      <div v-if="incomplete"><div class="k">{{ t('ps_incomplete') }}</div><div class="v warn">{{ incomplete }}</div></div>
    </div>
    <el-table v-if="rows.length" :data="rows" size="small" style="width:100%" :row-class-name="({ row }) => payOverdue(row, today) ? 'row-overdue' : ''">
      <el-table-column :label="t('paySeq')" :width="vw < 640 ? 40 : 56" prop="seq" />
      <el-table-column :label="t('payCondition')" :min-width="stacked ? 140 : 200">
        <template #default="{ row }">
          <div>{{ payLabel(row) }} <PageRef :p="row.page" /></div>
          <div class="muted small" v-if="row.due_rule">{{ row.due_rule }}</div>
          <div class="muted small" v-if="row.percentage != null && compact">{{ t('payPct') }} {{ row.percentage }}%</div>
          <div class="muted small" v-if="row.note">{{ t('payNote') }}：{{ row.note }}</div>
          <div v-if="stacked" class="pay-phone">
            <div><el-tag :type="PAY_TAG[payState(row, today)]" size="small">{{ t('ps_' + payState(row, today)) }}</el-tag>
              <span v-if="row.due_date" class="ml-xs" :class="{ danger: payOverdue(row, today) }">{{ row.due_date }}</span></div>
            <div v-if="row.amount != null"><span class="muted small">{{ t('payPlanned') }}</span>
              <span class="money"><span class="cur">{{ row.currency }}</span> <span class="amt">{{ fmt(row.amount) }}</span></span></div>
            <div v-if="row.status === 'paid'"><span class="muted small">{{ t('payPaid') }}</span>
              <span class="money"><span class="cur">{{ row.currency }}</span> <span class="amt">{{ row.paid_amount != null ? fmt(row.paid_amount) : '—' }}</span></span>
              <span class="muted small"> {{ row.paid_date }}</span></div>
            <div v-for="fl in row.files" :key="fl.id" class="proof-link"><a :href="'/api/payment-files/' + fl.id" target="_blank" rel="noopener"><el-icon><Paperclip /></el-icon>{{ fl.file_name }}</a></div>
          </div>
        </template></el-table-column>
      <template v-if="!stacked">
      <el-table-column v-if="!compact" :label="t('payPct')" width="70" align="right"><template #default="{ row }">{{ row.percentage != null ? row.percentage + '%' : '' }}</template></el-table-column>
      <el-table-column :label="t('payPlanned')" width="150" align="right"><template #default="{ row }"><span v-if="row.amount != null" class="money"><span class="cur">{{ row.currency }}</span> <span class="amt">{{ fmt(row.amount) }}</span></span></template></el-table-column>
      <el-table-column :label="t('payDue')" width="110"><template #default="{ row }"><span :class="{ danger: payOverdue(row, today) }">{{ row.due_date || '—' }}</span></template></el-table-column>
      <el-table-column :label="t('payStatus')" width="100">
        <template #default="{ row }">
          <el-tag :type="PAY_TAG[payState(row, today)]" size="small">{{ t('ps_' + payState(row, today)) }}</el-tag>
        </template></el-table-column>
      <el-table-column :label="t('payPaid')" width="150">
        <template #default="{ row }"><template v-if="row.status === 'paid'">
          <div><span v-if="row.paid_amount != null" class="money"><span class="cur">{{ row.currency }}</span> <span class="amt">{{ fmt(row.paid_amount) }}</span></span><span v-if="row.paid_amount == null">—</span></div><div class="muted small">{{ row.paid_date || '—' }}</div></template></template></el-table-column>
      <el-table-column :label="t('payProofShort')" :width="compact ? 64 : 150" :align="compact ? 'center' : 'left'">
        <template #default="{ row }">
          <template v-if="!compact"><div v-for="fl in row.files" :key="fl.id" class="proof-link"><a :href="'/api/payment-files/' + fl.id" target="_blank" rel="noopener" :title="fl.file_name"><el-icon><Paperclip /></el-icon>{{ fl.file_name }}</a></div></template>
          <el-popover v-else-if="row.files.length" trigger="click" placement="left" :width="260">
            <template #reference><el-button link size="small" @click.stop><el-icon><Paperclip /></el-icon>{{ row.files.length }}</el-button></template>
            <div v-for="fl in row.files" :key="fl.id" class="proof-link wide"><a :href="'/api/payment-files/' + fl.id" target="_blank" rel="noopener">{{ fl.file_name }}</a></div>
          </el-popover>
        </template></el-table-column>
      </template>
      <el-table-column v-if="can('payment.record')" width="76" align="center" fixed="right">
        <template #default="{ row }"><el-button size="small" :type="row.status === 'paid' ? '' : 'primary'" plain @click="open(row)">{{ t('payRecord') }}</el-button></template></el-table-column>
    </el-table>
    <div v-else-if="!loading" class="muted small pay-empty">{{ working ? t('payWaitAI') : t('payNone') }}</div>
    <PaymentDialog v-model="dlg" :payment="current" :contract-id="contractId" :currency="currency" @saved="saved" />
  </div>`,
};

// payment tracking, one row per contract; expand a row to see and record its payment nodes
const PaymentsView = {
  mixins: [mixin], components: { PaymentPanel, PickSelect },
  setup() {
    const f = reactive({ status: 'pending', q: '', year: '', project: '' });
    const rows = ref([]); const total = ref(0); const page = ref(1); const pageSize = ref(20); const today = ref(todayStr());
    const loading = ref(true); const facets = ref({}); const expanded = ref([]); const table = ref(null); const projects = ref([]);
    const { filterOn, clearFilters } = keepFilters('payments', f, page);
    api('/api/projects').then(r => { projects.value = r.projects; }).catch(() => {});
    let debounce = null, seq = 0;
    async function load(keepOrder) {
      const my = ++seq;
      const p = new URLSearchParams({ page: page.value, page_size: pageSize.value, status: f.status });
      if (f.q) p.set('q', f.q);
      if (f.year) p.set('year', f.year);
      if (f.project) p.set('project', f.project);
      try {
        const [r, fc] = await Promise.all([api('/api/payments/contracts?' + p.toString()), api('/api/payments/facets?' + p.toString())]);
        if (my !== seq) return;
        if (!r.rows.length && r.total && page.value > 1) { page.value = Math.ceil(r.total / pageSize.value); return load(); }
        let list = r.rows;
        if (keepOrder === true) {  // after recording a payment: update the figures, don't make the open contract jump
          const pos = new Map(rows.value.map((x, i) => [x.contract_id, i]));
          list = [...list].sort((a, b) => (pos.has(a.contract_id) ? pos.get(a.contract_id) : 1e9) - (pos.has(b.contract_id) ? pos.get(b.contract_id) : 1e9));
        }
        rows.value = list; total.value = r.total; today.value = r.today; facets.value = fc;
      } catch (e) { ElMessage.error(e.message); }
      loading.value = false;
    }
    function refresh() { load(true); }
    function firstPage() { page.value = 1; expanded.value = []; load(); }
    watch(() => [f.status, f.year, f.project], firstPage);
    watch(() => f.q, () => { clearTimeout(debounce); debounce = setTimeout(firstPage, 300); });
    onMounted(load);
    function contractTitle(r) { return (store.lang === 'zh' ? (r.title_zh || r.title) : (r.title || r.title_zh)) || ''; }
    function onPage(n) { page.value = n; expanded.value = []; load(); window.scrollTo(0, 0); }
    function toggle(row) { table.value && table.value.toggleRowExpansion(row); }
    function onExpand(row, list) { expanded.value = list.map(r => r.contract_id); }
    return { filterOn, clearFilters, f, rows, total, page, pageSize, today, loading, facets, projects, expanded, table, load, refresh, contractTitle, onPage, toggle, onExpand, go };
  },
  template: `
  <div>
    <div class="ph"><div><h1>{{ t('navPayments') }}</h1><div class="sub">{{ t('paymentsSub') }}</div></div></div>
    <div class="filters">
      <el-radio-group v-model="f.status">
        <el-radio-button value="pending">{{ t('pc_pending') }}</el-radio-button>
        <el-radio-button value="overdue">{{ t('ps_overdue') }}</el-radio-button>
        <el-radio-button value="due30">{{ t('payDue30') }}</el-radio-button>
        <el-radio-button value="incomplete">{{ t('ps_incomplete') }}</el-radio-button>
        <el-radio-button value="paid">{{ t('pc_paid') }}</el-radio-button>
        <el-radio-button value="">{{ t('payAll') }}</el-radio-button>
      </el-radio-group>
      <el-input v-model="f.q" :placeholder="t('paySearch')" clearable class="grow"><template #prefix><el-icon><Search /></el-icon></template></el-input>
      <el-select v-model="f.year" :placeholder="t('year')" clearable style="width:110px"><el-option v-for="y in facetList(facets.year, f.year)" :key="y" :value="y" :label="y" /></el-select>
      <PickSelect v-if="projects.length" v-model="f.project" empty-value="" :options="facetProjects(facets, projects, f.project)" :placeholder="t('project')" style="width:200px" />
      <el-button v-if="filterOn" link type="primary" @click="clearFilters">{{ t('clearFilters') }}</el-button>
    </div>
    <div class="panel" v-loading="loading">
      <el-table v-if="rows.length" ref="table" :data="rows" row-key="contract_id" style="width:100%" class="pay-contracts"
        :expand-row-keys="expanded" @expand-change="onExpand" @row-click="toggle" row-class-name="click">
        <el-table-column type="expand" width="36">
          <template #default="{ row }">
            <PaymentPanel :contract-id="row.contract_id" :currency="row.currency" embedded @changed="refresh" />
          </template>
        </el-table-column>
        <el-table-column :label="t('payContract')" min-width="220">
          <template #default="{ row }">
            <a href="javascript:void 0" class="mono-ish" @click.stop="go('detail', row.contract_id, { tab: 'payments' })">{{ row.contract_no || ('#' + row.contract_id) }}</a>
            <div class="t-title">{{ contractTitle(row) }}</div>
            <div class="muted small">{{ row.party_b }}</div>
            <div v-if="row.project_name" class="proj-line"><el-icon><FolderOpened /></el-icon>{{ row.project_name }}</div>
            <div v-if="vw < 640" class="pay-phone">
              <div><span class="muted small">{{ t('payProgress') }}</span> <b>{{ row.paid }} / {{ row.nodes }}</b></div>
              <div v-for="x in row.totals" :key="x.currency"><span class="muted small">{{ t('payUnpaid') }}</span>
                <span class="money" :class="{ danger: row.overdue && x.unpaid > 0 }"><span class="cur">{{ x.currency }}</span> <span class="amt">{{ fmt(x.unpaid) }}</span></span></div>
              <div v-if="row.next_due"><span class="muted small">{{ t('payNextDue') }}</span> <span :class="{ danger: row.next_due < today }">{{ row.next_due }}</span></div>
              <div class="pay-flags">
                <el-tag v-if="row.overdue" type="danger" size="small" effect="plain">{{ t('ps_overdue') }} {{ row.overdue }}</el-tag>
                <el-tag v-if="row.incomplete" type="warning" size="small" effect="plain">{{ t('ps_incomplete') }} {{ row.incomplete }}</el-tag>
              </div>
            </div>
          </template></el-table-column>
        <template v-if="vw >= 640">
        <el-table-column :label="t('payProgress')" width="120">
          <template #default="{ row }">
            <div class="num">{{ row.paid }} / {{ row.nodes }}</div>
            <el-progress :percentage="Math.round(100 * row.paid / Math.max(1, row.nodes))" :show-text="false" :stroke-width="5"
              :status="row.paid === row.nodes ? 'success' : ''" />
          </template></el-table-column>
        <el-table-column v-if="vw >= 1200" :label="t('payPlannedTotal')" width="160" align="right">
          <template #default="{ row }"><div v-for="x in row.totals" :key="x.currency" class="money"><span class="cur">{{ x.currency }}</span> <span class="amt">{{ fmt(x.planned) }}</span></div></template></el-table-column>
        <el-table-column v-if="vw >= 1200" :label="t('payPaidTotal')" width="160" align="right">
          <template #default="{ row }"><div v-for="x in row.totals" :key="x.currency" class="money"><span class="cur">{{ x.currency }}</span> <span class="amt">{{ fmt(x.paid) }}</span></div></template></el-table-column>
        <el-table-column :label="t('payUnpaid')" width="160" align="right">
          <template #default="{ row }"><div v-for="x in row.totals" :key="x.currency" class="money" :class="{ danger: row.overdue && x.unpaid > 0 }"><span class="cur">{{ x.currency }}</span> <span class="amt">{{ fmt(x.unpaid) }}</span></div></template></el-table-column>
        <el-table-column :label="t('payNextDue')" width="130">
          <template #default="{ row }">
            <span v-if="row.next_due" :class="{ danger: row.next_due < today }">{{ row.next_due }}</span>
            <span v-else class="muted">—</span>
            <div class="pay-flags">
              <el-tag v-if="row.overdue" type="danger" size="small" effect="plain">{{ t('ps_overdue') }} {{ row.overdue }}</el-tag>
              <el-tag v-if="row.incomplete" type="warning" size="small" effect="plain">{{ t('ps_incomplete') }} {{ row.incomplete }}</el-tag>
              <el-tag v-if="row.paid === row.nodes" type="success" size="small" effect="plain">{{ t('pc_paid') }}</el-tag>
            </div>
          </template></el-table-column>
        </template>
      </el-table>
      <el-empty v-else-if="!loading" :description="t('payNoneFound')" />
    </div>
    <div class="pager" v-if="total > 0">
      <el-pagination background :current-page="page" :page-size="pageSize" :total="total" layout="total, prev, pager, next"
        :pager-count="vw < 640 ? 5 : 7" :size="vw < 640 ? 'small' : 'default'" @current-change="onPage" />
    </div>
  </div>`,
};

// ---------- projects ----------
// budget execution: paid amounts in the budget's currency against the budget; other currencies are listed, never converted
const BudgetBar = {
  mixins: [mixin], props: ['p'],
  setup(props) {
    const spent = computed(() => { const x = (props.p.spent || []).find(s => s.currency === props.p.budget_currency); return x ? x.total : 0; });
    const others = computed(() => (props.p.spent || []).filter(s => s.currency !== props.p.budget_currency));
    const pct = computed(() => props.p.budget ? 100 * spent.value / props.p.budget : 0);
    const pctText = computed(() => (pct.value > 0 && pct.value < 0.1 ? '<0.1' : String(Math.floor(pct.value * 10) / 10)) + '%');
    const over = computed(() => Math.round((spent.value - props.p.budget) * 100) / 100);
    return { spent, others, pct, pctText, over, fmt };
  },
  template: `
  <div v-if="p.budget" class="budget">
    <template v-if="p.spent">
      <div class="num">{{ fmt(spent, p.budget_currency) }} <span class="muted">/&nbsp;{{ fmt(p.budget) }}</span></div>
      <div class="budget-bar"><el-progress :percentage="Math.min(100, pct)" :show-text="false" :stroke-width="6" :status="over > 0 ? 'exception' : ''" :aria-label="t('budgetExec') + ' ' + pctText" /><span class="num" :class="{ danger: over > 0 }">{{ pctText }}</span></div>
      <div class="small" :class="over > 0 ? 'danger' : 'muted'">{{ over > 0 ? t('budgetOver', { v: fmt(over, p.budget_currency) }) : t('budgetLeft', { v: fmt(-over, p.budget_currency) }) }}</div>
      <div v-if="others.length" class="small warn">{{ t('budgetOther', { v: others.map(o => fmt(o.total, o.currency)).join(' + ') }) }}</div>
    </template>
    <div v-else class="num">{{ fmt(p.budget, p.budget_currency) }}</div>
  </div>
  <span v-else class="muted">—</span>`,
};
// month range "YYYY-MM": one picker with two panels, two single pickers on phones
const MonthRange = {
  mixins: [mixin], props: { from: String, to: String }, emits: ['change'],
  setup(props, { emit }) {
    const y = new Date().getFullYear();
    const shortcuts = [y + 1, y, y - 1, y - 2].map(n => ({ text: String(n), value: () => [new Date(n, 0, 1), new Date(n, 11, 1)] }));
    const value = computed(() => (props.from && props.to ? [props.from, props.to] : null));
    return { shortcuts, value, set: (a, b) => emit('change', a || '', b || '') };
  },
  template: `
  <el-date-picker v-if="vw >= 760" type="monthrange" :model-value="value" @update:model-value="v => set(v && v[0], v && v[1])" value-format="YYYY-MM" format="YYYY-MM"
    unlink-panels clearable :shortcuts="shortcuts" :range-separator="t('rangeTo')" :start-placeholder="t('startMonth')" :end-placeholder="t('endMonth')" />
  <div v-else class="month-two">
    <el-date-picker type="month" :model-value="from || null" @update:model-value="v => set(v, to)" value-format="YYYY-MM" format="YYYY-MM" clearable :placeholder="t('startMonth')" />
    <span class="muted">{{ t('rangeTo') }}</span>
    <el-date-picker type="month" :model-value="to || null" @update:model-value="v => set(from, v)" value-format="YYYY-MM" format="YYYY-MM" clearable :placeholder="t('endMonth')" />
  </div>`,
};
function projectPeriod(p) { return p.start_month ? p.start_month + ' ' + t('rangeTo') + ' ' + p.end_month : ''; }
// departments of a project: shown only where the company uses departments
const ProjectDepts = {
  mixins: [mixin], props: { p: Object },
  template: `<div class="proj-depts"><el-icon><OfficeBuilding /></el-icon>
    <template v-if="(p.departments || []).length"><el-tag v-for="d in p.departments" :key="d.id" size="small" effect="plain">{{ d.name }}</el-tag></template>
    <span v-else class="muted small">{{ t('companyWide') }}</span></div>`,
};
// "continues" / "continued by" links between projects
const ProjectLinks = {
  mixins: [mixin], props: { p: Object },
  template: `<div v-if="p.parent || p.parent_hidden || (p.children || []).length" class="proj-links small">
    <span v-if="p.parent">{{ t('projectParent') }}：<a :href="'#/p/' + p.parent.id" @click.stop>{{ p.parent.name }}</a></span>
    <span v-else-if="p.parent_hidden">{{ t('projectParent') }}：<span class="muted">{{ t('projectOfOtherDept') }}</span></span>
    <span v-if="(p.children || []).length">{{ t('projectNext') }}：<template v-for="(x, i) in p.children" :key="x.id"><template v-if="i">、</template><a :href="'#/p/' + x.id" @click.stop>{{ x.name }}</a></template></span></div>`,
};
const ProjectsView = {
  mixins: [mixin], components: { BudgetBar, FieldInput, ProjectDepts, ProjectLinks, MonthRange, PickSelect },
  setup() {
    const rows = ref([]); const without = ref(0); const loading = ref(true);
    const span = reactive({ q: '', it: '', from: '', to: '' }); const q = toRef(span, 'q'); const itOnly = toRef(span, 'it');
    const { filterOn, clearFilters } = keepFilters('projects', span, ref(1));
    const dlg = ref(false); const busy = ref(false); const form = reactive({ id: null, name: '', code: '', note: '', budget: null, budget_currency: '', department_ids: [], start_month: '', end_month: '', parent_id: null, parent_hidden: false, is_it: null });
    const depts = ref([]);
    api('/api/departments').then(r => { depts.value = r; }).catch(() => {});
    async function load() {
      try { const r = await api('/api/projects'); rows.value = r.projects; without.value = r.without_project; }
      catch (e) { ElMessage.error(e.message); }
      loading.value = false;
    }
    onMounted(load);
    const shown = computed(() => {
      const k = q.value.trim().toLowerCase();
      // period filter: projects whose period overlaps the chosen months; projects without a period are left out
      return rows.value.filter(p => (!k || (p.name + ' ' + (p.code || '') + ' ' + (p.note || '')).toLowerCase().includes(k))
        && (!itOnly.value || (itOnly.value === '1' ? p.is_it === 1 : p.is_it !== 1))
        && (!(span.from || span.to) || (p.start_month && (!span.to || p.start_month <= span.to) && (!span.from || p.end_month >= span.from))));
    });
    function openNew() { Object.assign(form, { id: null, name: '', code: '', note: '', budget: null, budget_currency: '', start_month: '', end_month: '', parent_id: null, parent_hidden: false, is_it: null,
      department_ids: store.user.department_id ? [store.user.department_id] : [] }); dlg.value = true; }
    function openEdit(p) { Object.assign(form, { id: p.id, name: p.name, code: p.code || '', note: p.note || '', budget: p.budget, budget_currency: p.budget_currency || '',
      start_month: p.start_month || '', end_month: p.end_month || '', parent_id: p.parent_id || null, parent_hidden: !!p.parent_hidden, is_it: p.is_it === null ? null : !!p.is_it, department_ids: (p.departments || []).map(d => d.id) }); dlg.value = true; }
    async function save() {
      if (!form.name.trim()) { ElMessage.error(t('projectNameNeeded')); return; }
      if (form.is_it === null) { ElMessage.error(t('isItNeeded')); return; }
      if (!form.start_month !== !form.end_month) { ElMessage.error(t('periodBoth')); return; }
      const budget = num(form.budget);
      if (budget !== null && !form.budget_currency) { ElMessage.error(t('budgetCurrencyNeeded')); return; }
      busy.value = true;
      try {
        const body = { name: form.name, code: form.code, note: form.note, budget, budget_currency: budget === null ? null : form.budget_currency,
          department_ids: form.department_ids, start_month: form.start_month || null, end_month: form.end_month || null };
        body.is_it = form.is_it;
        if (!form.parent_hidden) body.parent_id = form.parent_id || null;
        if (form.id) await api('/api/projects/' + form.id, { method: 'PUT', json: body });
        else await api('/api/projects', { method: 'POST', json: body });
        dlg.value = false; ElMessage.success(t('saved')); load();
      } catch (e) { ElMessage.error(e.message); }
      busy.value = false;
    }
    async function remove(p) {
      try { await ElMessageBox.confirm(t('projectDeleteConfirm', { n: p.name, c: p.contracts }), { type: 'warning' }); } catch (e) { return; }
      try { await api('/api/projects/' + p.id, { method: 'DELETE' }); ElMessage.success(t('deleted')); load(); }
      catch (e) { ElMessage.error(e.message); }
    }
    // stage list (administrators): rename, reorder, add, remove
    const stDlg = ref(false); const stRows = ref([]); const stBusy = ref(false);
    async function openStages() {
      try { stRows.value = (await api('/api/project-stages')).map(s => ({ id: s.id, name: s.name })); stDlg.value = true; }
      catch (e) { ElMessage.error(e.message); }
    }
    function moveStage(i, d) { const r = stRows.value; const j = i + d; if (j < 0 || j >= r.length) return; [r[i], r[j]] = [r[j], r[i]]; }
    async function saveStages() {
      stBusy.value = true;
      try { await api('/api/project-stages', { method: 'PUT', json: { stages: stRows.value } }); stDlg.value = false; ElMessage.success(t('saved')); }
      catch (e) { ElMessage.error(e.message); }
      stBusy.value = false;
    }
    return { filterOn, clearFilters, itOnly, span, projectPeriod, depts, rows, without, loading, q, shown, dlg, busy, form, openNew, openEdit, save, remove, go,
      stDlg, stRows, stBusy, openStages, moveStage, saveStages };
  },
  template: `
  <div>
    <div class="ph">
      <div><h1>{{ t('navProjects') }}</h1><div class="sub">{{ t('projectsSub') }}</div></div>
      <div class="actions">
        <el-button v-if="can('admin')" @click="openStages"><el-icon><Setting /></el-icon>{{ t('stageSettings') }}</el-button>
        <el-button v-if="can('project.manage')" type="primary" @click="openNew"><el-icon><Plus /></el-icon>{{ t('newProject') }}</el-button>
      </div>
    </div>
    <div class="filters"><el-input v-model="q" :placeholder="t('projectSearch')" clearable class="grow"><template #prefix><el-icon><Search /></el-icon></template></el-input>
      <el-select v-model="itOnly" :placeholder="t('isIt')" clearable style="width:140px"><el-option value="1" :label="t('itYes')" /><el-option value="0" :label="t('itNo')" /></el-select>
      <div class="period-filter"><span class="muted">{{ t('projectPeriod') }}</span><MonthRange :from="span.from" :to="span.to" @change="(a, b) => { span.from = a; span.to = b; }" /></div>
      <el-button v-if="filterOn" link type="primary" @click="clearFilters">{{ t('clearFilters') }}</el-button></div>
    <div class="panel" v-loading="loading">
      <el-table v-if="shown.length" :data="shown" style="width:100%" @row-click="p => go('project', p.id)" :row-class-name="({ row }) => row.accepted ? 'click row-accepted-' + row.accepted : 'click'">
        <el-table-column :label="t('project')" min-width="180">
          <template #default="{ row }"><a class="t-title" :href="'#/p/' + row.id" @click.stop>{{ row.name }}</a> <el-tag v-if="row.is_it" size="small" effect="plain">{{ t('itYes') }}</el-tag> <el-tag v-if="row.accepted" :type="row.accepted === 'full' ? 'success' : 'warning'" effect="dark" size="small">{{ t('accepted_' + row.accepted) }}</el-tag>
            <div class="muted small" v-if="row.code || row.note">{{ [row.code, row.note].filter(Boolean).join(' · ') }}</div>
            <div v-if="row.start_month" class="small num">{{ projectPeriod(row) }}</div>
            <ProjectLinks :p="row" />
            <ProjectDepts v-if="depts.length" :p="row" />
            <BudgetBar v-if="vw < 900 && row.budget" :p="row" class="mt-xs" /></template></el-table-column>
        <el-table-column :label="t('contractCount')" :width="lang === 'en' ? 100 : 80" align="right">
          <template #default="{ row }"><span class="num" :class="{ muted: !row.contracts }">{{ row.contracts }}</span></template></el-table-column>
        <el-table-column v-if="vw >= 900" :label="t('archivedFiles')" :width="lang === 'en' ? 70 : 90" align="right">
          <template #default="{ row }"><span class="num" :class="{ muted: !row.files }">{{ row.files }}</span></template></el-table-column>
        <el-table-column v-if="vw >= 900" :label="t('projectValue')" width="140" align="right">
          <template #default="{ row }"><div v-for="v in row.values" :key="v.currency" class="money"><span class="cur">{{ v.currency }}</span> <span class="amt">{{ fmt(v.total) }}</span></div>
            <span v-if="!row.values.length" class="muted">—</span></template></el-table-column>
        <el-table-column v-if="vw >= 900" :label="can('module.payments') ? t('budgetExec') : t('budget')" width="220">
          <template #default="{ row }"><BudgetBar :p="row" /></template></el-table-column>
        <el-table-column v-if="can('module.payments')" :label="t('payProgress')" width="100">
          <template #default="{ row }"><template v-if="row.nodes">
            <div class="num" :class="{ danger: row.overdue }">{{ row.paid }} / {{ row.nodes }}</div>
            <el-progress :percentage="Math.round(100 * row.paid / row.nodes)" :show-text="false" :stroke-width="5" :status="row.paid === row.nodes ? 'success' : ''" />
            <el-tag v-if="row.overdue" type="danger" size="small" effect="plain" class="mt-xs">{{ t('ps_overdue') }} {{ row.overdue }}</el-tag>
          </template><span v-else class="muted">—</span></template></el-table-column>
        <el-table-column :width="vw >= 640 ? 276 : 100" align="right">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click.stop="go('list', null, { project: row.id })">{{ t('projectContracts') }}</el-button>
            <el-button v-if="can('module.payments')" link type="primary" size="small" @click.stop="go('payments', null, { project: row.id, status: '' })">{{ t('navPayments') }}</el-button>
            <template v-if="can('project.manage')">
              <el-button link size="small" @click.stop="openEdit(row)">{{ t('edit') }}</el-button>
              <el-button link type="danger" size="small" @click.stop="remove(row)">{{ t('remove') }}</el-button>
            </template>
          </template></el-table-column>
      </el-table>
      <el-empty v-else-if="!loading" :description="q || itOnly ? t('noMatch') : span.from || span.to ? t('noProjectInPeriod') : t('noProjects')" />
    </div>
    <p v-if="without" class="note mt-s"><a href="#" @click.prevent="go('list', null, { project: 'none' })">{{ t('withoutProject', { n: without }) }}</a></p>
    <el-dialog v-model="dlg" :title="form.id ? t('editProject') : t('newProject')" width="460px">
      <el-form label-width="96px" label-position="left" @submit.prevent="save">
        <el-form-item :label="t('projectName')" required><el-input v-model="form.name" maxlength="100" /></el-form-item>
        <el-form-item :label="t('projectCode')"><el-input v-model="form.code" maxlength="50" :placeholder="t('optional')" /></el-form-item>
        <el-form-item :label="t('isIt')" required><el-radio-group v-model="form.is_it"><el-radio :value="true">{{ t('isYes') }}</el-radio><el-radio :value="false">{{ t('isNo') }}</el-radio></el-radio-group></el-form-item>
        <el-form-item :label="t('projectParent')"><span v-if="form.parent_hidden" class="muted">{{ t('projectOfOtherDept') }}</span>
          <PickSelect v-else v-model="form.parent_id" :options="projectOpts(rows.filter(x => x.id !== form.id))" :placeholder="t('optional')" style="width:100%" /></el-form-item>
        <el-form-item :label="t('projectPeriod')"><MonthRange :from="form.start_month" :to="form.end_month" @change="(a, b) => { form.start_month = a; form.end_month = b; }" /></el-form-item>
        <el-form-item v-if="depts.length" :label="t('department')"><el-select v-model="form.department_ids" multiple :placeholder="t('companyWide')" style="width:100%">
          <el-option v-for="d in depts" :key="d.id" :value="d.id" :label="d.name" /></el-select>
          <div class="muted small">{{ t('projectDeptHelp') }}</div></el-form-item>
        <el-form-item :label="t('budget')"><div class="budget-form"><FieldInput v-model="form.budget" kind="pos" :placeholder="t('optional')" />
          <FieldInput v-model="form.budget_currency" kind="currency" /></div>
          <div class="muted small">{{ t('budgetHelp') }}</div></el-form-item>
        <el-form-item :label="t('projectNote')"><el-input v-model="form.note" type="textarea" :autosize="{ minRows: 2, maxRows: 5 }" maxlength="500" :placeholder="t('optional')" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="dlg = false">{{ t('cancel') }}</el-button><el-button type="primary" :loading="busy" @click="save">{{ t('save') }}</el-button></template>
    </el-dialog>
    <el-dialog v-model="stDlg" :title="t('stageSettings')" width="480px">
      <p class="note">{{ t('stageSettingsHelp') }}</p>
      <div v-for="(s, i) in stRows" :key="s.id || 'n' + i" class="stage-row">
        <span class="muted num">{{ i + 1 }}</span>
        <el-input v-model="s.name" maxlength="30" />
        <el-button link :disabled="i === 0" @click="moveStage(i, -1)" :title="t('moveUp')"><el-icon><ArrowUp /></el-icon></el-button>
        <el-button link :disabled="i === stRows.length - 1" @click="moveStage(i, 1)" :title="t('moveDown')"><el-icon><ArrowDown /></el-icon></el-button>
        <el-button link type="danger" :disabled="stRows.length === 1" @click="stRows.splice(i, 1)" :title="t('remove')"><el-icon><Delete /></el-icon></el-button>
      </div>
      <el-button class="mt-s" @click="stRows.push({ name: '' })"><el-icon><Plus /></el-icon>{{ t('addStage') }}</el-button>
      <template #footer><el-button @click="stDlg = false">{{ t('cancel') }}</el-button><el-button type="primary" :loading="stBusy" @click="saveStages">{{ t('save') }}</el-button></template>
    </el-dialog>
  </div>`,
};

// ---------- suppliers ----------
const SUP_FIELDS = ['name', 'former_names', 'category', 'contact_name', 'phone', 'email', 'tax_no', 'note'];
const SuppliersView = {
  mixins: [mixin],
  setup() {
    const rows = ref([]); const loading = ref(true); const page = ref(1); const size = 50;
    const f = reactive({ q: '', state: 'active', id: '' });   // id: one supplier, opened from a contract
    const q = toRef(f, 'q'); const state = toRef(f, 'state');
    const { filterOn, clearFilters } = keepFilters('suppliers', f, page);
    const dlg = ref(false); const busy = ref(false); const form = reactive({}); const file = ref(null); const result = ref(null); const importing = ref(false);
    async function load() {
      try { rows.value = await api('/api/suppliers'); } catch (e) { ElMessage.error(e.message); }
      loading.value = false;
    }
    onMounted(load);
    const shown = computed(() => {
      const w = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      if (f.id) return rows.value.filter(s => String(s.id) === String(f.id));
      return rows.value.filter(s => (state.value === 'linked' ? s.contracts : state.value === 'all' || !!s.active === (state.value === 'active'))
        && w.every(x => SUP_FIELDS.some(k => (s[k] || '').toLowerCase().includes(x))));
    });
    watch([q, state], () => { page.value = 1; f.id = ''; });
    const paged = computed(() => shown.value.slice((page.value - 1) * size, page.value * size));
    function open(s) { Object.assign(form, { id: s ? s.id : null, active: s ? !!s.active : true, contracts: s ? s.contracts : 0 }); SUP_FIELDS.forEach(k => { form[k] = s && s[k] || ''; }); dlg.value = true; }
    async function save() {
      if (!form.name.trim()) { ElMessage.error(t('supNameNeeded')); return; }
      busy.value = true;
      try {
        const body = {}; SUP_FIELDS.forEach(k => { body[k] = form[k]; });
        if (form.id) await api('/api/suppliers/' + form.id, { method: 'PUT', json: { ...body, active: form.active } });
        else await api('/api/suppliers', { method: 'POST', json: body });
        dlg.value = false; ElMessage.success(t('saved')); load();
      } catch (e) { ElMessage.error(e.message); }
      busy.value = false;
    }
    async function remove() {
      try { await ElMessageBox.confirm(t('supDeleteConfirm', { n: form.name }), { type: 'warning' }); } catch (e) { return; }
      try { await api('/api/suppliers/' + form.id, { method: 'DELETE' }); dlg.value = false; ElMessage.success(t('deleted')); load(); }
      catch (e) { ElMessage.error(e.message); }
    }
    async function onFile(ev) {
      const f = ev.target.files[0]; ev.target.value = '';
      if (!f) return;
      importing.value = true;
      try {
        const fd = new FormData(); fd.append('file', f);
        const r = await fetch('/api/suppliers/import', { method: 'POST', body: fd });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.detail || r.statusText);
        result.value = j; load();
      } catch (e) { ElMessage.error(e.message); }
      importing.value = false;
    }
    return { filterOn, clearFilters, rows, loading, q, state, page, size, shown, paged, dlg, busy, form, file, result, importing, open, save, remove, onFile, go, SUP_FIELDS };
  },
  template: `
  <div>
    <div class="ph"><div><h1>{{ t('navSuppliers') }}</h1></div>
      <div class="actions" v-if="can('supplier.manage')">
        <input ref="file" type="file" accept=".xlsx" hidden @change="onFile">
        <el-button :loading="importing" @click="file.click()"><el-icon><Upload /></el-icon>{{ t('supImport') }}</el-button>
        <el-button type="primary" @click="open(null)"><el-icon><Plus /></el-icon>{{ t('supNew') }}</el-button></div></div>
    <div class="filters"><el-input v-model="q" :placeholder="t('supSearch')" clearable class="grow"><template #prefix><el-icon><Search /></el-icon></template></el-input>
      <el-select v-model="state" style="width:140px" :aria-label="t('status')"><el-option v-for="x in ['active', 'linked', 'inactive', 'all']" :key="x" :value="x" :label="t('sup_' + x)" /></el-select>
      <el-button v-if="filterOn" link type="primary" @click="clearFilters">{{ t('clearFilters') }}</el-button></div>
    <div class="panel" v-loading="loading">
      <el-table v-if="shown.length" :data="paged" style="width:100%">
        <el-table-column :label="t('supplier')" min-width="200"><template #default="{ row }"><div class="t-title">{{ row.name }}</div>
          <div v-if="row.former_names" class="muted small">{{ t('sf_former_names') }}：{{ row.former_names.split('\\n').join('、') }}</div>
          <el-tag v-if="!row.active" type="info" size="small">{{ t('sup_inactive') }}</el-tag>
          <div v-if="vw < 900" class="muted small">{{ row.category }}</div></template></el-table-column>
        <el-table-column v-if="vw >= 900" :label="t('sf_category')" min-width="170"><template #default="{ row }"><span class="pre">{{ row.category || '—' }}</span></template></el-table-column>
        <el-table-column v-if="vw >= 700" :label="t('sf_contact_name')" min-width="120"><template #default="{ row }"><span class="pre">{{ row.contact_name || '—' }}</span></template></el-table-column>
        <el-table-column v-if="vw >= 900" :label="t('sf_phone')" width="182"><template #default="{ row }"><span class="pre num">{{ row.phone || '—' }}</span></template></el-table-column>
        <el-table-column v-if="vw >= 1200" :label="t('sf_email')" min-width="190"><template #default="{ row }"><span class="pre">{{ row.email || '—' }}</span></template></el-table-column>
        <el-table-column :label="t('contractCount')" width="100" align="right"><template #default="{ row }">
          <a v-if="row.contracts" class="num" :href="'#/?supplier=' + row.id">{{ t('viewN', { n: row.contracts }) }}</a><span v-else class="num muted">0</span></template></el-table-column>
        <el-table-column v-if="can('supplier.manage')" width="70" align="right"><template #default="{ row }"><el-button link type="primary" size="small" @click="open(row)">{{ t('edit') }}</el-button></template></el-table-column>
      </el-table>
      <el-empty v-else-if="!loading" :description="rows.length ? t('noMatch') : t('supNone')" />
    </div>
    <div v-if="shown.length" class="pager"><el-pagination background v-model:current-page="page" :page-size="size" :total="shown.length" :layout="vw < 640 ? 'total, prev, next' : 'total, prev, pager, next'" /></div>
    <el-dialog v-model="dlg" :title="form.id ? t('supEdit') : t('supNew')" width="520px">
      <el-form label-width="96px" label-position="left" @submit.prevent="save">
        <el-form-item v-for="k in SUP_FIELDS" :key="k" :label="t('sf_' + k)" :required="k === 'name'">
          <el-input v-model="form[k]" :type="['name', 'tax_no'].includes(k) ? 'text' : 'textarea'" :autosize="{ minRows: 1, maxRows: 4 }" /></el-form-item>
        <el-form-item v-if="form.id" :label="t('status')"><el-switch v-model="form.active" :active-text="t('sup_active')" :inactive-text="t('sup_inactive')" /></el-form-item>
      </el-form>
      <template #footer><el-button v-if="form.id && !form.contracts" type="danger" plain class="fl" @click="remove">{{ t('remove') }}</el-button>
        <el-button @click="dlg = false">{{ t('cancel') }}</el-button><el-button type="primary" :loading="busy" @click="save">{{ t('save') }}</el-button></template>
    </el-dialog>
    <el-dialog :model-value="!!result" @update:model-value="result = null" :title="t('supImport')" width="520px">
      <template v-if="result"><p>{{ t('supResult', { r: result.rows, a: result.added, u: result.updated, l: result.linked }) }}</p>
        <div v-if="result.joined.length" class="mb-s"><b>{{ t('supJoined') }}</b><div>{{ result.joined.join('、') }}</div></div>
        <div v-if="result.same_tax.length" class="mb-s"><b>{{ t('supSameTax') }}</b><div v-for="(x, i) in result.same_tax" :key="i">{{ x.join(' / ') }}</div></div>
        <div v-if="result.bad_tax.length"><b>{{ t('supBadTax') }}</b><div>{{ result.bad_tax.join('、') }}</div></div></template>
      <template #footer><el-button type="primary" @click="result = null">{{ t('close') }}</el-button></template>
    </el-dialog>
  </div>`,
};

// ---------- dashboard ----------
const DashboardView = {
  mixins: [mixin], components: { BudgetBar },
  setup() {
    const d = ref(null); const projects = ref(null); const loading = ref(true); const failed = ref('');
    async function load() {
      try {
        const [a, b] = await Promise.all([api('/api/dashboard'), can('module.projects') ? api('/api/projects') : null]);
        d.value = a; projects.value = b && b.projects;
        if (!a.totals.some(x => x.currency === metric.value)) metric.value = 'count';
        if (!a.expiry.soon.count && a.expiry.expired.count) tab.value = 'expired';
      } catch (e) { failed.value = e.message; }
      loading.value = false;
    }
    onMounted(load);
    function titleOf(r) { return (store.lang === 'zh' ? (r.title_zh || r.title) : (r.title || r.title_zh)) || r.file_name; }

    // expiry
    const tab = ref('soon'); const days = ref(90);
    const soonCount = computed(() => d.value.soon_days.filter(n => n <= days.value).length);
    const expiryRows = computed(() => tab.value === 'soon' ? d.value.expiry.soon.rows.filter(r => r.days <= days.value) : d.value.expiry[tab.value].rows);
    const expiryTotal = computed(() => tab.value === 'soon' ? soonCount.value : d.value.expiry[tab.value].count);

    // budget: highest share first
    const pct = p => { const s = (p.spent || []).find(x => x.currency === p.budget_currency); return (s ? s.total : 0) / p.budget; };
    const budgets = computed(() => (projects.value || []).filter(p => p.budget).sort((a, b) => pct(b) - pct(a)));
    const noBudget = computed(() => (projects.value || []).filter(p => !p.budget).length);
    const over = computed(() => budgets.value.filter(p => pct(p) > 1).length);

    // statistics: one dimension, one measure (number of contracts, or the amount in one currency)
    const dim = ref('type'); const metric = ref('count');
    const DIMS = ['type', 'year', 'dept', 'party'];
    function label(g) {
      if (dim.value === 'type') return g.key ? t('t_' + g.key) : t('unknown');
      if (dim.value === 'dept') return g.key === 'none' ? t('companyWide') : g.label;
      return g.label || t('unknown');
    }
    const bars = computed(() => {
      const all = d.value.groups[dim.value].map(g => ({ key: g.key, label: label(g), v: metric.value === 'count' ? g.count : g.amounts[metric.value] || 0 })).filter(g => g.v);
      if (dim.value !== 'year') all.sort((a, b) => b.v - a.v);
      let out = all;
      if (all.length > 10) {
        const rest = all.slice(9);
        out = all.slice(0, 9).concat({ key: '', rest: true, label: t('othersN', { n: rest.length }), v: Math.round(rest.reduce((s, g) => s + g.v, 0) * 100) / 100 });
      }
      const max = Math.max(...out.map(g => g.v), 1);
      return out.map(g => ({ ...g, w: Math.max(0.5, 100 * g.v / max), text: metric.value === 'count' ? String(g.v) : fmt(g.v, metric.value) }));
    });
    function openBar(g) { go('list', null, { [dim.value]: dim.value === 'party' ? g.label : g.key }); }
    return { d, projects, loading, failed, titleOf, tab, days, soonCount, expiryRows, expiryTotal, budgets, noBudget, over, dim, metric, DIMS, bars, openBar, go };
  },
  template: `
  <div v-loading="loading" class="dash">
    <div class="ph"><div><h1>{{ t('navDashboard') }}</h1><div class="sub" v-if="d">{{ t('dashSub', { d: d.today }) }}</div></div></div>
    <el-alert v-if="failed" type="error" :closable="false" show-icon :title="failed" />
    <template v-if="d">
      <div class="ledger">
        <div><div class="k">{{ t('total') }}</div><div class="v">{{ d.count }}</div></div>
        <div><div class="k">{{ t('l_active') }}</div><div class="v">{{ d.active }}</div></div>
        <div><div class="k">{{ t('expireIn', { n: 90 }) }}</div><div class="v" :class="{ amber: d.soon_days.some(n => n <= 90) }">{{ d.soon_days.filter(n => n <= 90).length }}</div></div>
        <div><div class="k">{{ t('expiredOpen') }}</div><div class="v" :class="{ danger: d.expiry.expired.count }">{{ d.expiry.expired.count }}</div></div>
        <div v-if="projects"><div class="k">{{ t('overBudgetProjects') }}</div><div class="v" :class="{ danger: over }">{{ over }}</div></div>
        <div v-for="x in d.totals.slice(0, 3)" :key="x.currency"><div class="k">{{ t('totalAmount') }}（{{ x.currency }}）</div><div class="v">{{ fmt(x.total) }}</div></div>
      </div>

      <div class="dash-grid" :class="{ one: !projects }">
        <section class="card">
          <div class="dash-head"><h2>{{ t('expiryTitle') }}</h2>
            <el-select v-if="tab === 'soon'" v-model="days" size="small" style="width:110px" :aria-label="t('expiryTitle')">
              <el-option v-for="n in [30, 90, 180]" :key="n" :value="n" :label="t('withinDays', { n })" /></el-select></div>
          <el-radio-group v-model="tab" size="small" class="mb-s">
            <el-radio-button value="soon">{{ t('expSoon') }} {{ soonCount }}</el-radio-button>
            <el-radio-button value="expired">{{ t('expExpired') }} {{ d.expiry.expired.count }}</el-radio-button>
            <el-radio-button value="no_end">{{ t('expNoEnd') }} {{ d.expiry.no_end.count }}</el-radio-button>
          </el-radio-group>
          <ul v-if="expiryRows.length" class="dash-list">
            <li v-for="r in expiryRows" :key="r.id">
              <div class="dash-main"><a class="t-title" :href="'#/c/' + r.id">{{ titleOf(r) }}</a>
                <div class="muted small">{{ [r.contract_no, r.party_b].filter(Boolean).join(' · ') }}</div></div>
              <div class="dash-side" v-if="r.end_date && r.days !== undefined"><div class="num">{{ r.end_date }}</div>
                <div class="small num" :class="r.days < 0 ? 'danger' : r.days <= 30 ? 'amber' : 'muted'">{{ r.days < 0 ? t('expiredDays', { n: -r.days }) : r.days === 0 ? t('expToday') : t('daysLeft', { n: r.days }) }}</div></div>
            </li>
          </ul>
          <el-empty v-else :description="t('expNone')" :image-size="50" />
          <div v-if="expiryTotal > expiryRows.length" class="muted small mt-xs">{{ t('shownOf', { a: expiryRows.length, b: expiryTotal }) }}</div>
        </section>

        <section v-if="projects" class="card">
          <div class="dash-head"><h2>{{ can('module.payments') ? t('budgetExec') : t('budget') }}</h2></div>
          <ul v-if="budgets.length" class="dash-list">
            <li v-for="p in budgets" :key="p.id"><div class="dash-main"><a class="t-title" :href="'#/p/' + p.id">{{ p.name }}</a>
              <BudgetBar :p="p" class="mt-xs" /></div></li>
          </ul>
          <el-empty v-else :description="t('noBudgets')" :image-size="50" />
          <div v-if="noBudget" class="small mt-xs"><a href="#/projects">{{ t('projectsNoBudget', { n: noBudget }) }}</a></div>
        </section>
      </div>

      <section class="card">
        <div class="dash-head"><h2>{{ t('statsTitle') }}</h2>
          <div class="dash-ctl">
            <el-radio-group v-model="dim" size="small"><el-radio-button v-for="x in DIMS" :key="x" :value="x">{{ t('dim_' + x) }}</el-radio-button></el-radio-group>
            <el-select v-model="metric" size="small" style="width:150px" :aria-label="t('statsTitle')">
              <el-option value="count" :label="t('contractCount')" />
              <el-option v-for="x in d.totals" :key="x.currency" :value="x.currency" :label="t('amount') + '（' + x.currency + '）'" /></el-select>
          </div></div>
        <div v-if="bars.length" class="bars">
          <div v-for="g in bars" :key="g.key + g.label" class="bar-row">
            <a v-if="g.key" href="#" class="bar-name" :title="g.label" @click.prevent="openBar(g)">{{ g.label }}</a>
            <span v-else class="bar-name muted" :title="g.label">{{ g.label }}</span>
            <div class="bar-track" :title="g.label + '：' + g.text"><div class="bar-fill" :class="{ rest: g.rest }" :style="{ width: g.w + '%' }"></div></div>
            <span class="num bar-val">{{ g.text }}</span>
          </div>
        </div>
        <el-empty v-else :description="t('noStats')" :image-size="50" />
        <div v-if="dim === 'dept'" class="muted small mt-s">{{ t('deptStatsNote') }}</div>
      </section>
    </template>
  </div>`,
};

// ---------- project archive by stage ----------
const ProjectArchiveView = {
  mixins: [mixin], components: { BudgetBar, ProjectDepts, ProjectLinks }, props: ['id'],
  setup(props) {
    const p = ref(null); const stages = ref([]); const files = ref([]); const loading = ref(true);
    const cur = ref(Number(store.route.query.stage) || null);
    const depts = ref([]);
    api('/api/departments').then(r => { depts.value = r; }).catch(() => {});
    async function load() {
      try {
        const r = await api('/api/projects/' + props.id + '/archive');
        p.value = r.project; stages.value = r.stages; files.value = r.files; pays.value = r.payments; settle.value = r.settlement_stage;
        if (!stages.value.some(s => s.id === cur.value)) cur.value = stages.value.length ? stages.value[0].id : null;
      } catch (e) { ElMessage.error(e.message); }
      loading.value = false;
    }
    onMounted(load);
    const shown = computed(() => files.value.filter(f => f.stage_id === cur.value));
    const curName = computed(() => (stages.value.find(s => s.id === cur.value) || {}).name || '');
    const pays = ref([]); const settle = ref(null);   // payment records, shown in the settlement stage
    const records = computed(() => settle.value ? pays.value : []);
    function count(sid) { return files.value.filter(f => f.stage_id === sid).length + (sid === settle.value ? pays.value.length : 0); }
    const allFiles = computed(() => files.value.concat(...records.value.map(r => r.files)));
    function titleOf(r) { return (store.lang === 'zh' ? (r.title_zh || r.title) : (r.title || r.title_zh)) || r.contract_file; }
    const ups = ref([]);   // uploads in progress: { uid, name, pct }
    function beforeUpload(f) {
      if (f.size > 500 * 1024 * 1024) { ElMessage.error(t('archiveTooBig', { n: f.name })); return false; }
      ups.value.push({ uid: f.uid, name: f.name, pct: 0 });
    }
    function onProgress(ev, f) { const u = ups.value.find(x => x.uid === f.uid); if (u) u.pct = Math.floor(ev.percent || 0); }
    function endUpload(f) { ups.value = ups.value.filter(x => x.uid !== f.uid); }
    function onUploaded(res, f) { endUpload(f); files.value.push(...res); }
    function onUploadError(err, f) {
      endUpload(f);
      let msg = String(err && err.message || err);
      try { msg = JSON.parse(msg).detail || msg; } catch (e) {}
      ElMessage.error(msg);
    }
    async function remove(f) {
      try { await ElMessageBox.confirm(t('archiveDeleteConfirm', { n: f.file_name }), { type: 'warning' }); } catch (e) { return; }
      try { await api('/api/project-files/' + f.id, { method: 'DELETE' }); files.value = files.value.filter(x => x.id !== f.id); ElMessage.success(t('deleted')); }
      catch (e) { ElMessage.error(e.message); }
    }
    return { settle, records, allFiles, titleOf, PAY_TAG, projectPeriod, depts, p, stages, files, loading, cur, shown, curName, count, ups, beforeUpload, onProgress, onUploaded, onUploadError, remove, fileSize, go };
  },
  template: `
  <div v-loading="loading">
    <div class="ph">
      <div><el-button link @click="go('projects')"><el-icon><ArrowLeft /></el-icon>{{ t('navProjects') }}</el-button>
        <h1>{{ p ? p.name : '' }}</h1><div class="sub" v-if="p && (p.code || p.note)">{{ [p.code, p.note].filter(Boolean).join(' · ') }}</div>
        <div v-if="p && p.start_month" class="small">{{ t('projectPeriod') }}：<span class="num">{{ projectPeriod(p) }}</span></div>
        <div v-if="p && (p.is_it || p.accepted)"><el-tag v-if="p.is_it" size="small" effect="plain">{{ t('itYes') }}</el-tag> <el-tag v-if="p.accepted" :type="p.accepted === 'full' ? 'success' : 'warning'" effect="dark" size="small">{{ t('accepted_' + p.accepted) }}</el-tag></div>
        <ProjectLinks v-if="p" :p="p" />
        <ProjectDepts v-if="p && depts.length" :p="p" /></div>
      <div class="actions"><el-button v-if="p && (files.length || records.length)" tag="a" :href="'/api/projects/' + p.id + '/archive.zip'"><el-icon><Download /></el-icon>{{ t('arcDownloadAll', { n: allFiles.length, s: fileSize(allFiles.reduce((x, f) => x + (f.size || 0), 0)) }) }}</el-button>
        <el-button v-if="p" @click="go('list', null, { project: p.id })">{{ t('projectContracts') }}</el-button></div>
    </div>
    <div v-if="p && p.budget" class="card budget-card"><h2>{{ p.spent ? t('budgetExec') : t('budget') }}</h2><BudgetBar :p="p" /></div>
    <h2 class="sec">{{ t('stageArchive') }}</h2>
    <div class="stage-chips" role="tablist">
      <button v-for="s in stages" :key="s.id" type="button" role="tab" class="stage-chip" :class="{ on: s.id === cur }" :aria-selected="s.id === cur" @click="cur = s.id">
        {{ s.name }} · {{ count(s.id) }}</button>
    </div>
    <div class="panel">
      <div v-if="can('project.manage') && cur" class="archive-upload">
        <el-upload drag multiple :action="'/api/projects/' + id + '/stages/' + cur + '/files'" name="files" :show-file-list="false"
          accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip,.rar,.7z,.msg,.eml"
          :before-upload="beforeUpload" :on-progress="onProgress" :on-success="onUploaded" :on-error="onUploadError">
          <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
          <div class="el-upload__text">{{ t('archiveUploadHint', { s: curName }) }}</div>
          <template #tip><div class="el-upload__tip">{{ t('archiveUploadTip') }}</div></template>
        </el-upload>
        <div v-for="u in ups" :key="u.uid" class="up-row"><span class="up-name">{{ u.name }}</span>
          <el-progress :percentage="u.pct" :stroke-width="6" :show-text="false" />
          <span class="muted small num">{{ u.pct < 100 ? u.pct + '%' : t('archiveProcessing') }}</span></div>
      </div>
      <template v-if="cur === settle && records.length">
        <div class="arc-head"><b>{{ t('arcPayments') }}</b><span class="muted small">{{ t('arcPaymentsTip') }}</span></div>
        <el-table :data="records" style="width:100%" class="mb">
          <el-table-column :label="t('arcPayment')" min-width="230"><template #default="{ row }">
            <a class="t-title" :href="'#/c/' + row.contract_id + '?tab=payments'">{{ titleOf(row) }}</a>
            <div class="small muted">{{ [row.contract_no, t('arcNode', { n: row.seq })].filter(Boolean).join(' · ') }}</div>
            <div class="small">{{ lang === 'zh' ? (row.trigger_zh || row.trigger_en) : (row.trigger_en || row.trigger_zh) }}</div>
            <div v-if="vw < 760" class="small"><span class="cur">{{ row.currency }}</span> {{ row.paid_amount != null ? fmt(row.paid_amount) : '—' }} · {{ row.paid_date || '—' }}</div></template></el-table-column>
          <el-table-column v-if="vw >= 760" :label="t('payPaid')" width="160" align="right"><template #default="{ row }">
            <span v-if="row.paid_amount != null" class="money"><span class="cur">{{ row.currency }}</span> <span class="amt">{{ fmt(row.paid_amount) }}</span></span><span v-else class="muted">—</span></template></el-table-column>
          <el-table-column v-if="vw >= 760" :label="t('arcPaidOn')" width="130"><template #default="{ row }"><span class="num">{{ row.paid_date || '—' }}</span></template></el-table-column>
          <el-table-column v-if="vw >= 760" :label="t('payStatus')" width="90"><template #default="{ row }"><el-tag :type="PAY_TAG[row.state]" size="small">{{ t('ps_' + row.state) }}</el-tag></template></el-table-column>
          <el-table-column :label="t('payProofShort')" :min-width="vw >= 760 ? 200 : 120"><template #default="{ row }">
            <div v-for="fl in row.files" :key="fl.id" class="proof-link wide"><a :href="'/api/payment-files/' + fl.id" target="_blank" rel="noopener"><el-icon><Paperclip /></el-icon>{{ fl.file_name }}</a></div>
            <span v-if="!row.files.length" class="muted small">{{ t('arcNoProof') }}</span></template></el-table-column>
        </el-table>
        <div v-if="shown.length" class="arc-head"><b>{{ t('arcUploaded') }}</b></div>
      </template>
      <el-table v-if="shown.length" :data="shown" style="width:100%">
        <el-table-column :label="t('arcFile')" min-width="240">
          <template #default="{ row }"><a :href="'/api/project-files/' + row.id" target="_blank" rel="noopener" class="t-title">{{ row.file_name }}</a></template></el-table-column>
        <el-table-column v-if="vw >= 560" :label="t('arcSize')" width="90" align="right"><template #default="{ row }">{{ fileSize(row.size) }}</template></el-table-column>
        <el-table-column v-if="vw >= 760" :label="t('arcBy')" width="120" prop="uploaded_by" />
        <el-table-column v-if="vw >= 760" :label="t('arcAt')" width="150"><template #default="{ row }">{{ (row.uploaded_at || '').slice(0, 16) }}</template></el-table-column>
        <el-table-column :width="lang === 'en' ? 160 : 130" align="right">
          <template #default="{ row }"><div class="row-acts">
            <a class="act-link" :href="'/api/project-files/' + row.id + '?download=1'">{{ t('arcDownload') }}</a>
            <el-button v-if="can('project.manage')" link type="danger" size="small" @click="remove(row)">{{ t('remove') }}</el-button>
          </div></template></el-table-column>
      </el-table>
      <el-empty v-else-if="!loading && !(cur === settle && records.length)" :description="t('archiveEmpty')" :image-size="60" />
    </div>
  </div>`,
};

// ---------- PDF viewer (PDF.js, served from /static/vendor/pdfjs) ----------
const PDFJS = '/static/vendor/pdfjs/';
let pdfjsReady = null;
function loadPdfjs() {
  if (!pdfjsReady) {
    pdfjsReady = (async () => {
      const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = PDFJS + 'pdf_viewer.css'; document.head.appendChild(css);
      const lib = await import(PDFJS + 'pdf.min.mjs');
      globalThis.pdfjsLib = lib;   // pdf_viewer.mjs reads it
      lib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
      return { lib, ui: await import(PDFJS + 'pdf_viewer.mjs') };
    })();
    pdfjsReady.catch(() => { pdfjsReady = null; });
  }
  return pdfjsReady;
}
const PdfViewer = {
  mixins: [mixin], props: { url: String, page: Number, jump: Number },   // jump changes with every "go to page"
  setup(props) {
    const box = ref(null); const pagesEl = ref(null);
    const total = ref(0); const cur = ref(1); const scale = ref(100); const loading = ref(true);
    const native = ref(false);   // the browser is too old for PDF.js: use its own viewer
    const error = ref(''); const q = ref(''); const found = ref(null);
    let task = null, viewer = null, bus = null, ro = null, gone = false, fit = true, width = 0;
    async function open() {
      let js;
      try { js = await loadPdfjs(); } catch (e) { console.warn('PDF.js', e); native.value = true; loading.value = false; return; }
      if (gone) return;
      try {
        task = js.lib.getDocument({ url: props.url, cMapUrl: PDFJS + 'cmaps/', cMapPacked: true, standardFontDataUrl: PDFJS + 'standard_fonts/',
          wasmUrl: PDFJS + 'wasm/', useWasm: false });
        const doc = await task.promise;
        if (gone) return;
        bus = new js.ui.EventBus();
        const links = new js.ui.PDFLinkService({ eventBus: bus, externalLinkTarget: js.ui.LinkTarget.BLANK });
        const finder = new js.ui.PDFFindController({ eventBus: bus, linkService: links });
        viewer = new js.ui.PDFViewer({ container: box.value, viewer: pagesEl.value, eventBus: bus, linkService: links, findController: finder,
          annotationMode: js.lib.AnnotationMode.ENABLE, annotationEditorMode: js.lib.AnnotationEditorType.DISABLE, removePageBorders: true });
        links.setViewer(viewer);
        bus.on('pagesinit', () => { viewer.currentScaleValue = 'page-width'; loading.value = false; toPage(props.page); });
        bus.on('pagechanging', e => { cur.value = e.pageNumber; });
        bus.on('scalechanging', e => { scale.value = Math.round(e.scale * 100); });
        const count = e => { found.value = e.matchesCount || null; };
        bus.on('updatefindmatchescount', count); bus.on('updatefindcontrolstate', count);
        total.value = doc.numPages;
        viewer.setDocument(doc); links.setDocument(doc);
        // keep the page at the width of the panel while that is what the person chose
        ro = new ResizeObserver(() => {
          const w = box.value ? box.value.clientWidth : 0;
          if (w && w !== width && viewer.pagesCount) { width = w; if (fit) viewer.currentScaleValue = 'page-width'; else viewer.update(); }
        });
        ro.observe(box.value);
      } catch (e) {
        if (gone) return;
        console.warn('PDF', e); loading.value = false;
        error.value = e && e.name === 'PasswordException' ? t('pdfPassword') : t('pdfFailed');
      }
    }
    function toPage(n) {
      if (!viewer || !viewer.pagesCount) return;
      viewer.scrollPageIntoView({ pageNumber: Math.min(Math.max(Number(n) || 1, 1), total.value) });
    }
    function zoom(d) { fit = false; if (d > 0) viewer.increaseScale(); else viewer.decreaseScale(); }
    function fitWidth() { fit = true; viewer.currentScaleValue = 'page-width'; }
    function search(again, back) {
      if (!bus) return;
      if (!q.value.trim()) { found.value = null; bus.dispatch('findbarclose', {}); return; }
      bus.dispatch('find', { source: null, type: again ? 'again' : '', query: q.value.trim(), caseSensitive: false, entireWord: false,
        highlightAll: true, findPrevious: !!back, matchDiacritics: false });
    }
    let last = '';
    function onEnter(e) { const same = q.value.trim() === last; last = q.value.trim(); search(same, e.shiftKey); }
    watch(q, v => { if (!v) { last = ''; search(); } });
    watch(() => props.jump, () => toPage(props.page));
    onMounted(open);
    onBeforeUnmount(() => { gone = true; if (ro) ro.disconnect(); if (viewer) viewer.setDocument(null); if (task) task.destroy(); });
    return { box, pagesEl, total, cur, scale, loading, native, error, q, found, toPage, zoom, fitWidth, search, onEnter };
  },
  template: `
  <iframe v-if="native" :key="jump" :src="url + '#page=' + page + '&view=FitH'" title="PDF"></iframe>
  <div v-else class="pdfv">
    <div class="pdfv-bar">
      <template v-if="total">
        <span class="pdfv-group">
          <el-button link size="small" :disabled="cur <= 1" @click="toPage(cur - 1)" :title="t('prevPage')" :aria-label="t('prevPage')"><el-icon><ArrowUp /></el-icon></el-button>
          <el-button link size="small" :disabled="cur >= total" @click="toPage(cur + 1)" :title="t('nextPage')" :aria-label="t('nextPage')"><el-icon><ArrowDown /></el-icon></el-button>
          <input class="pdfv-page num" type="text" inputmode="numeric" :value="cur" :aria-label="t('page')" @change="e => { toPage(e.target.value); e.target.value = cur; }"><span class="num muted">/ {{ total }}</span>
        </span>
        <span class="pdfv-group">
          <el-button link size="small" @click="zoom(-1)" :title="t('zoomOut')" :aria-label="t('zoomOut')"><el-icon><ZoomOut /></el-icon></el-button>
          <span class="num pdfv-scale">{{ scale }}%</span>
          <el-button link size="small" @click="zoom(1)" :title="t('zoomIn')" :aria-label="t('zoomIn')"><el-icon><ZoomIn /></el-icon></el-button>
          <el-button link size="small" type="primary" @click="fitWidth">{{ t('fitWidth') }}</el-button>
        </span>
        <span class="pdfv-group pdfv-find">
          <el-input v-model="q" size="small" clearable :placeholder="t('pdfFind')" @keyup.enter="onEnter"><template #prefix><el-icon><Search /></el-icon></template></el-input>
          <template v-if="q && found"><span class="num muted">{{ found.total ? found.current + ' / ' + found.total : t('pdfNoHit') }}</span>
            <el-button link size="small" :disabled="!found.total" @click="search(true, true)" :title="t('pdfPrev')" :aria-label="t('pdfPrev')"><el-icon><ArrowUp /></el-icon></el-button>
            <el-button link size="small" :disabled="!found.total" @click="search(true)" :title="t('pdfNext')" :aria-label="t('pdfNext')"><el-icon><ArrowDown /></el-icon></el-button></template>
        </span>
      </template>
      <a class="pdfv-open" :href="url" target="_blank" rel="noopener">{{ t('openNewWindow') }}</a>
    </div>
    <div class="pdfv-body" v-loading="loading">
      <div ref="box" class="pdfv-scroll" tabindex="0"><div ref="pagesEl" class="pdfViewer"></div></div>
      <el-empty v-if="error" class="pdfv-error" :description="error" :image-size="60" />
    </div>
  </div>`,
};

// ---------- detail view ----------
const DetailView = {
  mixins: [mixin], components: { PageRef, DataTable, AuditDetail, PaymentPanel, FieldInput, HL, PdfViewer, ContractPick, PickSelect },
  props: ['id'],
  setup(props) {
    const query = store.route.query || {};
    const c = ref(null); const draft = ref(null); const editing = ref(false);
    const tab = ref(['overview', 'amounts', 'payments', 'terms', 'source', 'history'].includes(query.tab) ? query.tab : 'overview');
    const showPdf = ref((() => { try { return localStorage.getItem('cms_pdf') !== '0'; } catch (e) { return true; } })());
    const pdfPage = ref(Number(query.p) || 1); const pdfKey = ref(0);
    const hitItem = ref(query.item !== undefined && query.item !== '' ? Number(query.item) : -1);
    const pages = ref([]); const srcMode = ref('masked'); const find = ref(query.tab === 'source' ? (query.q || '') : ''); const saving = ref(false);
    const historyRows = ref([]);
    const deptDlg = ref(false); const deptSel = ref([]); const allDepts = ref([]);
    const projDlg = ref(false); const projSel = ref(null); const allProjects = ref([]); const projSaving = ref(false);
    async function openProject() {
      try { allProjects.value = (await api('/api/projects')).projects; } catch (e) { ElMessage.error(e.message); return; }
      projSel.value = c.value.project ? c.value.project.id : null; projDlg.value = true;
    }
    async function saveProject() {
      projSaving.value = true;
      try {
        let pid = projSel.value;
        if (typeof pid === 'string' && pid.trim()) {  // a new name typed in the box: create the project first
          pid = (await api('/api/projects', { method: 'POST', json: { name: pid.trim() } })).id;
        }
        c.value = await api('/api/contracts/' + props.id + '/project', { method: 'PUT', json: { project_id: pid || null } });
        projDlg.value = false; ElMessage.success(t('saved'));
      } catch (e) { ElMessage.error(e.message); }
      projSaving.value = false;
    }
    // link with an earlier contract (renewal) or the main contract (supplement); supplier
    const relDlg = ref(false); const relForm = reactive({ relation: '', parent_id: null }); const relOptions = ref([]); const relBusy = ref(false);
    async function openRelation() {
      try { relOptions.value = await api('/api/contracts/options'); } catch (e) { ElMessage.error(e.message); return; }
      Object.assign(relForm, { relation: c.value.relation || '', parent_id: c.value.parent_id || null }); relDlg.value = true;
    }
    async function saveRelation() {
      if (relForm.relation && !relForm.parent_id) { ElMessage.error(t('pickContract')); return; }
      relBusy.value = true;
      try {
        await api('/api/contracts/' + props.id + '/relation', { method: 'PUT', json: { relation: relForm.relation || null, parent_id: relForm.relation ? relForm.parent_id : null } });
        relDlg.value = false; ElMessage.success(t('saved')); await load();
      } catch (e) { ElMessage.error(e.message); }
      relBusy.value = false;
    }
    function famTitle(r) { return (store.lang === 'zh' ? (r.title_zh || r.title) : (r.title || r.title_zh)) || r.file_name; }
    function famChange(r) {   // price of a renewal compared with the contract before it, same currency only
      const p = r.relation === 'renewal' && c.value.family.find(x => x.id === r.parent_id);
      if (!p || !p.total_amount || r.total_amount == null || (p.currency || '').toUpperCase() !== (r.currency || '').toUpperCase()) return '';
      const x = Math.round(1000 * (r.total_amount - p.total_amount) / p.total_amount) / 10;
      return (x > 0 ? '+' : '') + x + '%';
    }
    const supDlg = ref(false); const supSel = ref(null); const allSuppliers = ref([]);
    async function openSupplier() {
      try { allSuppliers.value = await api('/api/suppliers'); } catch (e) { ElMessage.error(e.message); return; }
      supSel.value = c.value.supplier ? c.value.supplier.id : null; supDlg.value = true;
    }
    async function pickSupplier(id) { supSel.value = id; await saveSupplier(); }
    async function saveSupplier() {
      try { c.value = await api('/api/contracts/' + props.id + '/supplier', { method: 'PUT', json: { supplier_id: supSel.value || null } }); supDlg.value = false; ElMessage.success(t('saved')); }
      catch (e) { ElMessage.error(e.message); }
    }
    async function openDept() {
      allDepts.value = await api('/api/departments');
      deptSel.value = (c.value.departments || []).map(d => d.id); deptDlg.value = true;
    }
    async function askAI() {
      try { const cv = await api('/api/ai/conversations', { method: 'POST', json: { contract_ids: [Number(props.id)] } }); go('ai', cv.id); }
      catch (e) { ElMessage.error(e.message); }
    }
    async function saveDept() {
      try {
        c.value.departments = await api('/api/contracts/' + props.id + '/departments', { method: 'PUT', json: { department_ids: deptSel.value } });
        deptDlg.value = false; ElMessage.success(t('saved'));
      } catch (e) { ElMessage.error(e.message); }
    }
    let timer = null;
    const pdfRef = ref(null);
    watch(showPdf, v => { try { localStorage.setItem('cms_pdf', v ? '1' : '0'); } catch (e) {} });
    function scrollTextTo(p) {  // Word / text contracts: show the cited part of the extracted text
      nextTick(() => {
        const box = pdfRef.value && pdfRef.value.querySelector('.text-preview');
        const el = box && box.querySelector('#tp-' + p);
        if (el) box.scrollTo({ top: el.offsetTop - box.offsetTop - 8, behavior: 'smooth' });  // scroll the panel only
      });
    }
    function openPage(p) {
      showPdf.value = true; pdfPage.value = p; pdfKey.value++;
      if (window.innerWidth < 1100) nextTick(() => pdfRef.value && pdfRef.value.scrollIntoView({ behavior: 'smooth' }));
      if (!isPdf.value) { if (!pages.value.length) loadPages().then(() => scrollTextTo(p)); else scrollTextTo(p); }
    }
    provide('openPage', openPage);
    async function load() {
      try { c.value = await api('/api/contracts/' + props.id); } catch (e) { ElMessage.error(e.message); return; }
      if (!isPdf.value && !pages.value.length && !WORKING.includes(c.value.status)) {
        loadPages().then(() => { if (query.p) scrollTextTo(Number(query.p)); }).catch(() => {});
      }
      clearTimeout(timer);
      if (WORKING.includes(c.value.status)) timer = setTimeout(load, 3000);
    }
    async function loadPages() { pages.value = await api('/api/contracts/' + props.id + '/pages'); }
    async function loadHistory() { historyRows.value = await api('/api/contracts/' + props.id + '/history'); }
    watch(tab, v => { if (v === 'source' && !pages.value.length) loadPages(); if (v === 'history') loadHistory(); }, { immediate: true });
    onMounted(async () => {
      await load();
      if (hitItem.value >= 0) setTimeout(() => { const el = document.querySelector('.hit-row'); el && el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 300);
    });
    onBeforeUnmount(() => clearTimeout(timer));

    const d = computed(() => (editing.value ? draft.value : c.value && c.value.data) || null);
    const isPdf = computed(() => c.value && /\.pdf$/i.test(c.value.file_name));
    const cur = computed(() => d.value && d.value.amount && d.value.amount.currency || '');
    const title = computed(() => {
      if (!c.value) return '';
      const b = (d.value && d.value.basic) || {};
      return (store.lang === 'zh' ? (b.title_zh || b.title) : (b.title || b.title_zh)) || c.value.file_name;
    });
    const subTitle = computed(() => {
      const b = (d.value && d.value.basic) || {};
      return store.lang === 'zh' ? (b.title_zh ? b.title : '') : (b.title ? b.title_zh : '');
    });
    const recon = computed(() => {
      if (!d.value) return null;
      const items = d.value.line_items || [];
      const sum = items.reduce((a, it) => a + (num(it.amount) || 0), 0);
      // the price list of a recurring fee is for one period; that of an open-ended contract has no total to match
      const a = d.value.amount || {}; const fee = PERIODIC.includes(a.payment_mode) && num(a.period_amount) !== null;
      const total = fee ? num(a.period_amount) : num(a.total_amount);
      if (!items.length || total === null || (a.open_ended && !fee)) return null;
      const diff = Math.round((total - sum) * 100) / 100;
      return { sum, total, diff, fee, mode: a.payment_mode, ok: Math.abs(diff) < 0.01 };
    });

    function ensure(x) {
      x.basic = x.basic || {}; x.amount = x.amount || {}; x.warranty = x.warranty || {};
      ['line_items', 'payment_terms', 'milestones', 'penalties', 'key_clauses', 'type_specific', 'attachments', 'risk_notes_zh'].forEach(k => { x[k] = x[k] || []; });
      return x;
    }
    let editBase = null;   // modification time when editing started: the server refuses the save if someone saved in between
    function startEdit() { draft.value = ensure(JSON.parse(JSON.stringify(c.value.data || {}))); editBase = c.value.updated_at; editing.value = true; }
    function calcTotal() {   // recurring fee: total = fee x periods
      const a = draft.value.amount; const f = num(a.period_amount), n = num(a.period_count);
      if (PERIODIC.includes(a.payment_mode) && f && n) a.total_amount = Math.round(f * n * 100) / 100;
    }
    function cancelEdit() { editing.value = false; draft.value = null; }
    async function save() {
      saving.value = true;
      try {
        c.value = await api('/api/contracts/' + props.id, { method: 'PUT', json: { data: draft.value, base_updated_at: editBase } });
        editing.value = false; draft.value = null; ElMessage.success(t('saved'));
        if (tab.value === 'history') loadHistory();
      } catch (e) { ElMessage.error(e.message); }
      saving.value = false;
    }
    async function setMeta(k, v) {
      try { c.value = await api('/api/contracts/' + props.id, { method: 'PUT', json: { [k]: v } }); if (editing.value) editBase = c.value.updated_at; ElMessage.success(t('saved')); }
      catch (e) { ElMessage.error(e.message); }
    }
    async function confirmReview() {
      if (editing.value) await save();
      if (can('module.suppliers') && supplierOpen(c.value)) {
        try { await ElMessageBox.confirm(t('supConfirmAnyway'), t('confirm'), { type: 'warning', confirmButtonText: t('confirmAnyway'), cancelButtonText: t('cancel') }); } catch (e) { return; }
      }
      try { c.value = await api('/api/contracts/' + props.id + '/confirm', { method: 'POST' }); ElMessage.success(t('confirmed')); }
      catch (e) { ElMessage.error(e.message); }
    }
    async function unconfirm() { c.value = await api('/api/contracts/' + props.id + '/unconfirm', { method: 'POST' }); }
    async function onMore(cmd) {
      if (cmd === 'download') { location.href = '/api/contracts/' + props.id + '/file?download=1'; return; }
      if (cmd === 'delete') {
        try { await ElMessageBox.confirm(t('delConfirm'), t('del'), { type: 'warning', confirmButtonText: t('del'), cancelButtonText: t('no') }); } catch (e) { return; }
        await api('/api/contracts/' + props.id, { method: 'DELETE' }); ElMessage.success(t('deleted')); go('list'); return;
      }
      if (c.value.data) {
        try { await ElMessageBox.confirm(t('reextractConfirm'), t(cmd === 'read' ? 'reread' : 'reextract'), { type: 'warning', confirmButtonText: t('yes'), cancelButtonText: t('no') }); } catch (e) { return; }
      }
      await api('/api/contracts/' + props.id + '/reprocess?stage=' + cmd, { method: 'POST' });
      ElMessage.success(t('queued')); editing.value = false; pages.value = []; load();
    }
    function addRow(key, tmpl) { draft.value[key].push(Object.assign({}, tmpl)); }
    function removeRow(key, i) { draft.value[key].splice(i, 1); }

    const cols = computed(() => ({
      items: [
        { key: 'name', label: t('item'), min: 190, type: 'item', viewOnly: true },
        { key: 'category', label: t('category'), min: 140, type: 'long', editOnly: true },
        { key: 'name', label: t('item'), min: 170, type: 'long', editOnly: true },
        { key: 'name_zh', label: t('itemZh'), min: 120, editOnly: true },
        { key: 'description', label: t('desc'), min: 240, type: 'long' },
        { key: 'quantity', label: t('qty'), width: 100, type: 'num', input: 'pos', optional: true },
        { key: 'unit', label: t('unit'), width: 70, optional: true },
        { key: 'unit_price', label: t('unitPrice'), width: 130, type: 'num', input: 'pos', optional: true },
        { key: 'amount', label: t('amount'), width: 140, type: 'num', input: 'num' },
        { key: 'page', label: t('page'), width: 96, type: 'page' },
      ],
      pay: [
        { key: 'seq', label: t('seq'), width: 90, input: 'int' },
        { key: store.lang === 'zh' ? 'trigger_zh' : 'trigger', label: t('trigger'), min: 180, type: 'long' },
        { key: 'percentage', label: t('percent'), width: 110, type: 'num', input: 'pct' },
        { key: 'amount', label: t('amount'), width: 140, type: 'num', input: 'pos' },
        { key: 'due_rule', label: t('due'), min: 160, type: 'long' },
        { key: 'conditions', label: t('conditions'), min: 120, type: 'long', optional: true },
        { key: 'page', label: t('page'), width: 96, type: 'page' },
      ],
      ms: [
        { key: store.lang === 'zh' ? 'name_zh' : 'name', label: t('mName'), min: 160, type: 'long' },
        { key: 'deadline_rule', label: t('deadlineRule'), min: 220, type: 'long' },
        { key: 'deadline_date', label: t('deadlineDate'), width: 150, input: 'date', optional: true },
        { key: 'deliverables', label: t('deliverables'), min: 140, type: 'long' },
        { key: 'page', label: t('page'), width: 96, type: 'page' },
      ],
      pen: [
        { key: store.lang === 'zh' ? 'type_zh' : 'type', label: t('pType'), min: 120 },
        { key: 'rule', label: t('pRule'), min: 240, type: 'long' },
        { key: 'cap', label: t('pCap'), min: 120, type: 'long' },
        { key: 'page', label: t('page'), width: 96, type: 'page' },
      ],
      clauses: [
        { key: store.lang === 'zh' ? 'topic_zh' : 'topic', label: t('topic'), width: 130 },
        { key: 'section', label: t('section'), width: 70, optional: true },
        { key: store.lang === 'zh' ? 'summary_zh' : 'summary_en', label: t('clauseSummary'), min: 280, type: 'long' },
        { key: 'page', label: t('page'), width: 96, type: 'page' },
      ],
      ts: [
        { key: store.lang === 'zh' ? 'label_zh' : 'label', label: t('label'), width: 170 },
        { key: 'value', label: t('value'), min: 260, type: 'long' },
        { key: 'page', label: t('page'), width: 96, type: 'page' },
      ],
    }));
    const basicFields = computed(() => [
      ['contract_no', 'contractNo'], ['title', 'title'], ['title_zh', 'title'], ['party_a', 'partyA'], ['party_b', 'partyB'],
      ['signing_date', 'signingDate'], ['effective_date', 'effectiveDate'], ['effective_date_rule', 'effRule'],
      ['start_date', 'startDate'], ['end_date', 'endDate'], ['term_text', 'termText'],
      ['governing_law', 'governingLaw'], ['dispute_resolution', 'dispute'], ['party_a_address', 'addrA'], ['party_b_address', 'addrB'],
    ]);
    const FIELD_KIND = { signing_date: 'date', effective_date: 'date', start_date: 'date', end_date: 'date',
      currency: 'currency', settlement_currency: 'currency', total_amount: 'pos' };
    const amountFields = [['currency', 'currency'], ['settlement_currency', 'settlement'], ['total_amount', 'totalAmount'],
      ['total_amount_text', 'totalText'], ['tax_note', 'taxNote'], ['exchange_rate_rule', 'fxRule']];

    const findWords = computed(() => find.value.trim() ? [find.value.trim()] : []);
    const shownPages = computed(() => {
      const q = find.value.trim().toLowerCase();
      return pages.value.filter(p => !q || (srcMode.value === 'masked' ? p.redacted_text : p.text).toLowerCase().includes(q));
    });

    return { c, d, draft, editing, tab, showPdf, pdfPage, pdfKey, pdfRef, pages, srcMode, find, saving, isPdf, cur, title, subTitle, recon,
      startEdit, calcTotal, PAY_MODES, PERIODIC, cancelEdit, save, setMeta, confirmReview, unconfirm, onMore, addRow, removeRow, cols, basicFields, amountFields,
      findWords, shownPages, openPage, go, goBack, FIELD_KIND, TYPES, SIGNINGS, LIFECYCLES, WORKING, store, hitItem, historyRows, deptDlg, deptSel, allDepts, openDept, saveDept, askAI,
      projDlg, projSel, allProjects, projSaving, openProject, saveProject,
      RELATIONS, relDlg, relForm, relOptions, relBusy, openRelation, saveRelation, famTitle, famChange, supDlg, supSel, allSuppliers, openSupplier, saveSupplier, pickSupplier };
  },
  template: `
  <div v-if="c">
    <div class="ph detail-head">
      <div class="head-left">
        <el-button link @click="goBack"><el-icon><ArrowLeft /></el-icon>{{ t('back') }}</el-button>
        <h1>{{ title }}</h1>
        <div class="sub" v-if="subTitle">{{ subTitle }}</div>
        <div class="meta-row">
          <span v-if="d && d.basic && d.basic.contract_no" class="mono-ish">{{ d.basic.contract_no }}</span>
          <el-tag v-if="c.contract_type" type="info" effect="plain" size="small">{{ t('t_' + c.contract_type) }}</el-tag>
          <el-tag v-if="signingOf(c)" :type="c.signing_kind === 'renewal' ? 'primary' : 'info'" effect="plain" size="small">{{ signingOf(c) }}</el-tag>
          <el-tag v-if="c.payment_mode" type="info" effect="plain" size="small">{{ t('pm_' + c.payment_mode) }}</el-tag>
          <el-tag v-if="c.open_ended" type="warning" effect="plain" size="small">{{ t('openYes') }}</el-tag>
          <el-tag :type="statusTag(c.status)" size="small">{{ t('s_' + c.status) }}</el-tag>
          <span v-if="c.page_count">{{ c.page_count }} {{ t('pages') }}<template v-if="c.ocr_pages"> · {{ c.ocr_pages }} {{ t('ocrPages') }}</template></span>
        </div>
        <div class="meta-row people">
          <span v-if="can('module.projects')" class="dept-line"><el-icon><FolderOpened /></el-icon>
            <a v-if="c.project" href="#" @click.prevent="go('project', c.project.id)">{{ c.project.name }}</a>
            <span v-else class="muted">{{ c.project_hidden ? t('projectOfOtherDept') : t('noProject') }}</span>
            <el-button v-if="can('contract.edit') && !c.project_hidden" link type="primary" size="small" @click="openProject">{{ t('changeProject') }}</el-button>
          </span>
          <span v-if="can('module.suppliers')" class="dept-line"><el-icon><Shop /></el-icon>
            <a v-if="c.supplier" href="#" @click.prevent="go('suppliers', null, { id: c.supplier.id })">{{ c.supplier.name }}</a>
            <span v-else class="muted">{{ t('noSupplier') }}</span>
            <el-button v-if="can('contract.edit')" link type="primary" size="small" @click="openSupplier">{{ t('changeSupplier') }}</el-button>
          </span>
          <span class="dept-line"><el-icon><Connection /></el-icon>
            <template v-if="c.relation"><span>{{ t('rel_' + c.relation) }}：</span>
              <template v-for="r in c.family" :key="r.id"><a v-if="r.id === c.parent_id" :href="'#/c/' + r.id">{{ famTitle(r) }}</a></template>
              <span v-if="c.parent_hidden" class="muted">{{ t('contractOfOtherDept') }}</span></template>
            <span v-else class="muted">{{ t('relNone') }}</span>
            <el-button v-if="can('contract.edit') && !c.parent_hidden && !WORKING.includes(c.status)" link type="primary" size="small" @click="openRelation">{{ t('changeRelation') }}</el-button>
          </span>
          <span class="dept-line"><el-icon><OfficeBuilding /></el-icon>
            <template v-if="(c.departments || []).length"><el-tag v-for="d in c.departments" :key="d.id" size="small" effect="plain">{{ d.name }}</el-tag></template>
            <el-tag v-else size="small" type="success" effect="plain">{{ t('companyWide') }}</el-tag>
            <el-button v-if="can('contract.assign_dept')" link type="primary" size="small" @click="openDept">{{ t('changeDept') }}</el-button>
          </span>
          <span v-if="c.uploaded_by">{{ t('uploadedBy') }}：{{ c.uploaded_by }} <span class="muted">{{ (c.uploaded_at || '').slice(0, 16) }}</span></span>
          <span v-if="c.updated_by">{{ t('updatedBy') }}：{{ c.updated_by }}</span>
          <span v-if="c.confirmed_by" class="ok">{{ t('reviewedBy') }}：{{ c.confirmed_by }} <span class="muted">{{ (c.confirmed_at || '').slice(0, 16) }}</span></span>
        </div>
      </div>
      <div class="actions">
        <el-button v-if="can('ai.use') && c.data" @click="askAI"><el-icon><ChatDotRound /></el-icon>{{ t('askAI') }}</el-button>
        <el-button @click="showPdf = !showPdf" :type="showPdf ? '' : 'primary'" plain>
          <el-icon><Document /></el-icon>{{ showPdf ? t('hidePdf') : t('showPdf') }}</el-button>
        <el-select :model-value="c.lifecycle_status || 'active'" @change="v => setMeta('lifecycle_status', v)" style="width:120px" :disabled="!can('contract.edit')">
          <el-option v-for="x in LIFECYCLES" :key="x" :value="x" :label="t('l_' + x)" />
        </el-select>
        <template v-if="c.data">
          <template v-if="can('contract.edit')">
            <template v-if="editing">
              <el-button @click="cancelEdit">{{ t('cancel') }}</el-button>
              <el-button type="primary" :loading="saving" @click="save">{{ t('save') }}</el-button>
            </template>
            <el-button v-else @click="startEdit" :disabled="WORKING.includes(c.status)"><el-icon><Edit /></el-icon>{{ t('edit') }}</el-button>
          </template>
          <el-button v-if="c.status === 'review' && can('contract.review')" type="success" @click="confirmReview"><el-icon><Check /></el-icon>{{ t('confirm') }}</el-button>
          <el-button v-if="c.status === 'confirmed' && can('contract.review')" @click="unconfirm">{{ t('unconfirm') }}</el-button>
        </template>
        <el-dropdown trigger="click" @command="onMore">
          <el-button><el-icon><MoreFilled /></el-icon></el-button>
          <template #dropdown><el-dropdown-menu>
            <el-dropdown-item v-if="can('contract.reprocess')" command="extract" :disabled="WORKING.includes(c.status)">{{ t('reextract') }}</el-dropdown-item>
            <el-dropdown-item v-if="can('contract.reprocess')" command="read" :disabled="WORKING.includes(c.status)">{{ t('reread') }}</el-dropdown-item>
            <el-dropdown-item v-if="can('contract.download')" command="download">{{ t('download') }}</el-dropdown-item>
            <el-dropdown-item v-if="can('contract.delete')" command="delete" divided :disabled="WORKING.includes(c.status)"><span class="danger">{{ t('del') }}</span></el-dropdown-item>
          </el-dropdown-menu></template>
        </el-dropdown>
      </div>
    </div>

    <el-alert v-if="WORKING.includes(c.status)" type="info" :closable="false" show-icon class="mb"
      :title="t('processingNow') + '：' + t('s_' + c.status) + (c.progress ? ' — ' + c.progress : '')" />
    <el-alert v-if="c.status === 'failed'" type="error" :closable="false" show-icon class="mb" :title="t('failedTitle')" :description="c.error" />
    <el-alert v-if="c.status === 'review' && !editing && (can('contract.review') || can('contract.edit'))" type="warning" :closable="false" show-icon class="mb" :title="t('reviewTip')" />
    <el-alert v-if="!editing && supplierOpen(c)" type="warning" :closable="false" show-icon class="mb sup-alert">
      <template #title>{{ c.supplier_match === 'close' && c.supplier ? t('supCloseTip', { a: c.party_b || '—', b: c.supplier.name }) : t(c.supplier_match === 'close' ? 'supToCheck' : 'supNoneTip', { a: c.party_b || '—' }) }}</template>
      <div v-if="can('module.suppliers') && can('contract.edit')" class="sup-acts">
        <el-button v-if="c.supplier_match === 'close' && c.supplier" size="small" type="primary" @click="pickSupplier(c.supplier.id)">{{ t('supIsThis') }}</el-button>
        <el-button v-for="s in c.supplier_candidates || []" :key="s.id" size="small" @click="pickSupplier(s.id)">{{ s.name }}</el-button>
        <el-button size="small" @click="openSupplier">{{ t('supPickOther') }}</el-button>
        <el-button size="small" @click="pickSupplier(null)">{{ t('supOutside') }}</el-button></div></el-alert>
    <el-alert v-if="editing && c.status === 'confirmed'" type="warning" :closable="false" show-icon class="mb" :title="t('reReviewTip')" />

    <div class="detail" :class="{ nopdf: !showPdf }">
      <div class="detail-main">
        <el-tabs v-model="tab">
          <el-tab-pane :label="t('tabOverview')" name="overview">
            <template v-if="d">
              <div class="card">
                <h2>{{ t('summary') }}</h2>
                <template v-if="editing">
                  <el-input v-model="draft.summary_zh" type="textarea" :autosize="{minRows:3}" class="mb" />
                  <el-input v-model="draft.summary_en" type="textarea" :autosize="{minRows:3}" />
                </template>
                <p v-else class="prose">{{ store.lang === 'zh' ? (d.summary_zh || d.summary_en) : (d.summary_en || d.summary_zh) }}</p>
                <h2 class="mt">{{ t('scope') }}</h2>
                <template v-if="editing">
                  <el-input v-model="draft.scope_zh" type="textarea" :autosize="{minRows:2}" class="mb" />
                  <el-input v-model="draft.scope_en" type="textarea" :autosize="{minRows:2}" />
                </template>
                <p v-else class="prose">{{ store.lang === 'zh' ? (d.scope_zh || d.scope_en) : (d.scope_en || d.scope_zh) }}</p>
              </div>
              <div class="card" v-if="(c.family.length > 1 || c.family_hidden) && !editing">
                <h2>{{ t('familyTitle') }}</h2>
                <ul class="fam">
                  <li v-for="r in c.family" :key="r.id" :class="{ sup: r.relation === 'supplement', on: r.id === c.id }">
                    <div class="dash-main"><span v-if="r.id === c.id" class="fam-on">{{ famTitle(r) }}</span><a v-else class="t-title" :href="'#/c/' + r.id">{{ famTitle(r) }}</a>
                      <div class="fam-sub"><el-tag v-if="signingOf(r)" size="small" effect="plain" :type="r.relation ? 'primary' : 'info'">{{ signingOf(r) }}</el-tag>
                        <span v-if="r.id === c.id" class="muted">{{ t('thisContract') }}</span>
                        <span v-if="r.contract_no" class="mono-ish">{{ r.contract_no }}</span><span v-if="r.start_date || r.end_date" class="num">{{ periodOf(r).replace('\\n', ' ') }}</span></div></div>
                    <div class="dash-side"><span v-if="r.total_amount != null" class="money"><span class="cur">{{ r.currency }}</span> <span class="amt">{{ fmt(r.total_amount) }}</span></span>
                      <div v-if="famChange(r)" class="small num muted">{{ t('vsPrevious') }} {{ famChange(r) }}</div></div>
                  </li>
                </ul>
                <div v-if="c.family_hidden" class="muted small mt-xs">{{ t('familyHidden', { n: c.family_hidden }) }}</div>
              </div>
              <div class="card" v-if="(d.risk_notes_zh || []).length && !editing">
                <h2>{{ t('risks') }}</h2>
                <div class="risk" v-for="(r, i) in d.risk_notes_zh" :key="i">{{ r }}</div>
              </div>
              <div class="card">
                <h2>{{ t('basicInfo') }}</h2>
                <div class="grid">
                  <div class="f" v-if="editing">
                    <div class="k">{{ t('contractType') }}</div>
                    <el-select v-model="draft.contract_type" style="width:100%"><el-option v-for="x in TYPES" :key="x" :value="x" :label="t('t_' + x)" /></el-select>
                  </div>
                  <div class="f" v-if="editing || signingOf(c)">
                    <div class="k">{{ t('signingKind') }}</div>
                    <el-select v-if="editing" v-model="draft.basic.signing_kind" clearable @change="v => { if (v !== 'renewal') draft.basic.renewal_no = null; }" style="width:100%">
                      <el-option v-for="x in SIGNINGS" :key="x" :value="x" :label="t('k_' + x)" /></el-select>
                    <div v-else class="v">{{ signingOf(c) }}</div>
                  </div>
                  <div class="f" v-if="editing && draft.basic.signing_kind === 'renewal'">
                    <div class="k">{{ t('renewalNo') }}</div>
                    <el-input-number v-model="draft.basic.renewal_no" :min="1" :max="99" :precision="0" :value-on-clear="null" controls-position="right" style="width:100%" />
                  </div>
                  <template v-for="[k, l] in basicFields" :key="k"><div class="f" v-show="editing || (d.basic && d.basic[k])">
                    <div class="k">{{ t(l) }}<template v-if="k === 'title_zh'"> (中文)</template></div>
                    <FieldInput v-if="editing" v-model="draft.basic[k]" :kind="FIELD_KIND[k]" />
                    <div v-else class="v">{{ d.basic && d.basic[k] }}</div>
                  </div>
                  <div class="f" v-if="k === 'end_date' && !editing && (c.service_days || daysLeftOf(c))">
                    <div class="k">{{ t('serviceDays') }}</div>
                    <div class="v num"><span v-if="c.service_days">{{ t('nDays', { n: c.service_days }) }}</span><template v-if="daysLeftOf(c)"><span v-if="c.service_days">，</span><span :class="c.days_left < 0 ? 'danger' : c.days_left <= 30 ? 'amber' : ''">{{ daysLeftOf(c) }}</span></template>
                      <div v-if="c.end_moved" class="muted small">{{ t('endMoved', { d: c.end_moved }) }}</div></div>
                  </div>
                  </template>
                </div>
              </div>
              <div class="card" v-if="editing || (d.type_specific || []).length">
                <h2>{{ t('typeSpecific') }}</h2>
                <DataTable :rows="d.type_specific" :cols="cols.ts" :editing="editing"
                  @add="addRow('type_specific', {})" @remove="i => removeRow('type_specific', i)" />
              </div>
              <div class="card">
                <h2>{{ t('notes') }}</h2>
                <el-input :model-value="c.notes" @change="v => setMeta('notes', v)" @update:model-value="v => c.notes = v"
                  type="textarea" :autosize="{minRows:2}" :placeholder="t('notesPh')" :disabled="!can('contract.edit')" />
                <div class="muted small mt-xs" v-if="c.status === 'confirmed'">{{ t('notesNoReReview') }}</div>
              </div>
            </template>
          </el-tab-pane>

          <el-tab-pane :label="t('tabAmounts')" name="amounts">
            <template v-if="d">
              <div v-if="recon" class="recon" :class="recon.ok ? 'match' : 'mismatch'">
                <div><div class="k">{{ t('itemsSum') }} ({{ (d.line_items || []).length }})</div><div class="v"><span class="cur">{{ cur }}</span> <span class="amt">{{ fmt(recon.sum) }}</span></div></div>
                <div><div class="k">{{ recon.fee ? t('feeFor_' + recon.mode) : t('contractTotal') }}</div><div class="v"><span class="cur">{{ cur }}</span> <span class="amt">{{ fmt(recon.total) }}</span></div></div>
                <div class="diff"><div class="k">{{ recon.fee ? t(recon.ok ? 'matchedFee' : 'unmatchedFee') : t(recon.ok ? 'matched' : 'unmatched') }}</div><div class="v"><template v-if="recon.ok">✓</template><template v-else><span class="cur">{{ cur }}</span> <span class="amt">{{ fmt(recon.diff) }}</span></template></div></div>
              </div>
              <div class="card">
                <h2>{{ t('totalAmount') }} <PageRef :p="d.amount && d.amount.page" /></h2>
                <div class="grid">
                  <div class="f" v-if="editing || (d.amount && d.amount.payment_mode)"><div class="k">{{ t('payMode') }}</div>
                    <el-select v-if="editing" v-model="draft.amount.payment_mode" clearable :value-on-clear="null" @change="calcTotal" style="width:100%"><el-option v-for="x in PAY_MODES" :key="x" :value="x" :label="t('pm_' + x)" /></el-select>
                    <div v-else class="v">{{ t('pm_' + d.amount.payment_mode) }}</div></div>
                  <div class="f" v-if="editing || (d.amount && d.amount.open_ended != null)"><div class="k">{{ t('openEnded') }}</div>
                    <el-radio-group v-if="editing" v-model="draft.amount.open_ended"><el-radio :value="true">{{ t('isYes') }}</el-radio><el-radio :value="false">{{ t('isNo') }}</el-radio></el-radio-group>
                    <div v-else class="v">{{ t(d.amount.open_ended ? 'isYes' : 'isNo') }}</div></div>
                  <template v-if="d.amount && PERIODIC.includes(d.amount.payment_mode)">
                    <div class="f" v-for="k in ['period_amount', 'period_count']" :key="k" v-show="editing || d.amount[k] != null"><div class="k">{{ k === 'period_amount' ? t('feeFor_' + d.amount.payment_mode) : t('periodCount') }}</div>
                      <FieldInput v-if="editing" :model-value="draft.amount[k]" @update:model-value="v => { draft.amount[k] = v; calcTotal(); }" :kind="k === 'period_amount' ? 'pos' : 'int'" />
                      <div v-else class="v num">{{ fmt(d.amount[k]) }}</div></div></template>
                  <div class="f" v-if="editing || (d.amount && d.amount.price_cap != null)"><div class="k">{{ t('priceCap') }}</div>
                    <FieldInput v-if="editing" v-model="draft.amount.price_cap" kind="pos" /><div v-else class="v num">{{ fmt(d.amount.price_cap) }}</div></div>
                  <div class="f" v-for="[k, l] in amountFields" :key="k" v-show="editing || (d.amount && d.amount[k] != null && d.amount[k] !== '')">
                    <div class="k">{{ t(l) }}</div>
                    <FieldInput v-if="editing" v-model="draft.amount[k]" :kind="FIELD_KIND[k]" />
                    <div v-else class="v" :class="{ 'big-num': k === 'total_amount' }">{{ k === 'total_amount' ? fmt(d.amount[k]) : d.amount[k] }}</div>
                  </div>
                </div>
              </div>
              <div class="card">
                <h2>{{ t('lineItems') }}</h2>
                <DataTable :rows="d.line_items" :cols="cols.items" :editing="editing" :highlight-index="hitItem"
                  @add="addRow('line_items', { currency: cur })" @remove="i => removeRow('line_items', i)" />
              </div>
            </template>
          </el-tab-pane>

          <el-tab-pane :label="t('tabPayments')" name="payments">
            <template v-if="d">
              <PaymentPanel v-if="!editing && can('module.payments')" :contract-id="c.id" :currency="cur" :working="WORKING.includes(c.status)" />
              <div class="card"><h2>{{ t('payments') }} <span class="muted" v-if="cur">{{ cur }}</span> <span class="muted small">· {{ t('payAiTermsNote') }}</span></h2>
                <DataTable :rows="d.payment_terms" :cols="cols.pay" :editing="editing"
                  @add="addRow('payment_terms', { seq: (draft.payment_terms.length + 1) })" @remove="i => removeRow('payment_terms', i)" /></div>
              <div class="card"><h2>{{ t('milestones') }}</h2>
                <DataTable :rows="d.milestones" :cols="cols.ms" :editing="editing"
                  @add="addRow('milestones', {})" @remove="i => removeRow('milestones', i)" /></div>
            </template>
          </el-tab-pane>

          <el-tab-pane :label="t('tabTerms')" name="terms">
            <template v-if="d">
              <div class="card"><h2>{{ t('warranty') }} <PageRef :p="d.warranty && d.warranty.page" /></h2>
                <div class="grid">
                  <div class="f" v-for="[k, l] in [['period','wPeriod'],['start_rule','wStart'],['content','wContent']]" :key="k">
                    <div class="k">{{ t(l) }}</div>
                    <el-input v-if="editing" v-model="draft.warranty[k]" />
                    <div v-else class="v">{{ (d.warranty && d.warranty[k]) || '—' }}</div>
                  </div>
                </div></div>
              <div class="card"><h2>{{ t('penalties') }}</h2>
                <DataTable :rows="d.penalties" :cols="cols.pen" :editing="editing"
                  @add="addRow('penalties', {})" @remove="i => removeRow('penalties', i)" /></div>
              <div class="card"><h2>{{ t('keyClauses') }}</h2>
                <DataTable :rows="d.key_clauses" :cols="cols.clauses" :editing="editing"
                  @add="addRow('key_clauses', {})" @remove="i => removeRow('key_clauses', i)" /></div>
              <div class="card" v-if="(d.attachments || []).length"><h2>{{ t('attachments') }}</h2>
                <div v-for="(a, i) in d.attachments" :key="i" class="att"><b>{{ a.name }}</b> <PageRef :p="a.page" /><div class="muted">{{ a.summary_zh }}</div></div></div>
            </template>
          </el-tab-pane>

          <el-tab-pane :label="t('tabSource')" name="source">
            <el-alert type="success" :closable="false" show-icon class="mb" :title="t('maskedNote', { n: c.redaction_count || 0 })" />
            <div class="filters">
              <el-radio-group v-model="srcMode">
                <el-radio-button value="masked">{{ t('masked') }}</el-radio-button>
                <el-radio-button value="original">{{ t('original') }}</el-radio-button>
              </el-radio-group>
              <el-input v-model="find" :placeholder="t('findInText')" clearable style="max-width:280px"><template #prefix><el-icon><Search /></el-icon></template></el-input>
            </div>
            <div v-for="p in shownPages" :key="p.page_no">
              <div class="page-head"><PageRef :p="p.page_no" /><el-tag v-if="p.is_ocr" size="small" type="info">{{ t('ocr') }}</el-tag></div>
              <div class="page-text"><HL :text="srcMode === 'masked' ? p.redacted_text : p.text" :words="findWords" redact /></div>
            </div>
          </el-tab-pane>

          <el-tab-pane v-if="can('admin')" :label="t('tabHistory')" name="history">
            <el-empty v-if="!historyRows.length" :description="t('noHistory')" />
            <el-timeline v-else class="history">
              <el-timeline-item v-for="h in historyRows" :key="h.id" :timestamp="h.ts" placement="top"
                :type="h.action === 'confirm' ? 'success' : h.action === 'edit' ? 'warning' : h.action === 'extract_failed' ? 'danger' : 'primary'">
                <div class="hist-line"><b>{{ who(h.username) }}</b> {{ t('a_' + h.action) }}</div>
                <AuditDetail :row="h" />
              </el-timeline-item>
            </el-timeline>
          </el-tab-pane>
        </el-tabs>
      </div>

      <div class="pdf" v-show="showPdf" ref="pdfRef">
        <div class="pdf-bar"><span>{{ isPdf ? t('pdfTitle') : t('textTitle') + ' · p.' + pdfPage }}</span>
          <el-button link size="small" @click="showPdf = false"><el-icon><Close /></el-icon></el-button></div>
        <PdfViewer v-if="isPdf" :key="c.id" :url="'/api/contracts/' + c.id + '/file'" :page="pdfPage" :jump="pdfKey" />
        <div v-else class="text-preview">
          <div class="tp-note muted small">{{ t('textPreviewNote') }}
            <a v-if="can('contract.download')" :href="'/api/contracts/' + c.id + '/file?download=1'">{{ t('downloadOriginal') }}</a></div>
          <div v-for="p in pages" :key="p.page_no" :id="'tp-' + p.page_no" class="tp-page" :class="{ 'tp-hit': p.page_no === pdfPage }">
            <div v-if="pages.length > 1" class="page-head"><span class="pg">p.{{ p.page_no }}</span></div>
            <div class="page-text"><HL :text="p.redacted_text" :words="findWords" redact /></div>
          </div>
          <el-empty v-if="!pages.length" :description="WORKING.includes(c.status) ? t('processingNow') : t('noText')" />
        </div>
      </div>
    </div>
    <el-dialog v-model="projDlg" :title="t('changeProject')" width="460px">
      <PickSelect v-model="projSel" :options="projectOpts(allProjects)" :allow-create="can('project.manage')" :placeholder="t('noProject')" style="width:100%" />
      <p class="note mt-s">{{ can('project.manage') ? t('projectPickHelpCreate') : t('projectPickHelp') }}</p>
      <template #footer><el-button @click="projDlg = false">{{ t('cancel') }}</el-button><el-button type="primary" :loading="projSaving" @click="saveProject">{{ t('save') }}</el-button></template>
    </el-dialog>
    <el-dialog v-model="relDlg" :title="t('changeRelation')" width="500px">
      <el-form label-width="84px" label-position="left" @submit.prevent>
        <el-form-item :label="t('relation')"><el-radio-group v-model="relForm.relation"><el-radio-button value="">{{ t('relNone') }}</el-radio-button>
          <el-radio-button v-for="x in RELATIONS" :key="x" :value="x">{{ t('k_' + x) }}</el-radio-button></el-radio-group></el-form-item>
        <el-form-item v-if="relForm.relation" :label="t('rel_' + relForm.relation)" required><ContractPick v-model="relForm.parent_id" :options="relOptions" :exclude="c.id" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="relDlg = false">{{ t('cancel') }}</el-button><el-button type="primary" :loading="relBusy" @click="saveRelation">{{ t('save') }}</el-button></template>
    </el-dialog>
    <el-dialog v-model="supDlg" :title="t('changeSupplier')" width="460px">
      <PickSelect v-model="supSel" :options="allSuppliers.filter(x => x.active || x.id === supSel).map(s => ({ value: s.id, label: s.name }))" :placeholder="t('noSupplier')" style="width:100%" />
      <template #footer><el-button @click="supDlg = false">{{ t('cancel') }}</el-button><el-button type="primary" @click="saveSupplier">{{ t('save') }}</el-button></template>
    </el-dialog>
    <el-dialog v-model="deptDlg" :title="t('changeDept')" width="460px">
      <el-select v-model="deptSel" multiple style="width:100%" :placeholder="t('companyWide')">
        <el-option v-for="d in allDepts" :key="d.id" :value="d.id" :label="d.name" />
      </el-select>
      <p class="note mt-s">{{ t('deptHelp') }}</p>
      <template #footer><el-button @click="deptDlg = false">{{ t('cancel') }}</el-button><el-button type="primary" @click="saveDept">{{ t('save') }}</el-button></template>
    </el-dialog>
  </div>`,
};

// ---------- audit view ----------
const AuditView = {
  mixins: [mixin], components: { AuditDetail },
  setup() {
    const rows = ref([]); const total = ref(0); const loading = ref(true); const page = ref(1); const size = 50;
    const f = reactive({ user_q: '', action: '', range: null });
    const { filterOn, clearFilters } = keepFilters('audit', f, page);
    async function load() {
      loading.value = true;
      const p = { user_q: f.user_q, action: f.action, limit: size, offset: (page.value - 1) * size };
      if (f.range && f.range[0]) p.date_from = f.range[0];
      if (f.range && f.range[1]) p.date_to = f.range[1];
      try { const r = await api('/api/audit?' + new URLSearchParams(p).toString()); rows.value = r.rows; total.value = r.total; }
      catch (e) { ElMessage.error(e.message); }
      loading.value = false;
    }
    let debounce = null;
    watch(() => [f.action, f.range], () => { page.value = 1; load(); });
    function setRange(i, v) {  // phone layout: "from" and "to" are picked separately; either one alone also filters
      const r = [...(f.range || [null, null])]; r[i] = v || null;
      f.range = r[0] || r[1] ? (r[0] && r[1] && r[0] > r[1] ? [r[1], r[0]] : r) : null;
    }
    watch(() => f.user_q, () => { clearTimeout(debounce); debounce = setTimeout(() => { page.value = 1; load(); }, 300); });
    watch(page, load);
    onMounted(load);
    return { filterOn, clearFilters, rows, total, loading, page, size, f, ACTIONS, go, setRange };
  },
  template: `
  <div>
    <div class="ph"><div><h1>{{ t('auditTitle') }}</h1><div class="sub">{{ t('auditSub') }}</div></div></div>
    <div class="filters">
      <el-input v-model="f.user_q" :placeholder="t('user')" clearable style="width:180px"><template #prefix><el-icon><User /></el-icon></template></el-input>
      <el-select v-model="f.action" :placeholder="t('allActions')" clearable style="width:180px">
        <el-option v-for="a in ACTIONS" :key="a" :value="a" :label="t('a_' + a)" /></el-select>
      <el-date-picker v-if="vw >= 640" v-model="f.range" type="daterange" value-format="YYYY-MM-DD" :start-placeholder="t('dateFrom')" :end-placeholder="t('dateTo')" style="width:280px" />
      <div v-else class="date-pair">
        <el-date-picker :model-value="(f.range || [])[0]" @update:model-value="v => setRange(0, v)" type="date" value-format="YYYY-MM-DD" :placeholder="t('dateFrom')" />
        <el-date-picker :model-value="(f.range || [])[1]" @update:model-value="v => setRange(1, v)" type="date" value-format="YYYY-MM-DD" :placeholder="t('dateTo')" />
      </div>
      <el-button v-if="filterOn" link type="primary" @click="clearFilters">{{ t('clearFilters') }}</el-button>
    </div>
    <div class="panel" v-loading="loading">
      <el-table :data="rows" style="width:100%" :empty-text="t('noHistory')">
        <el-table-column :label="t('time')" width="190"><template #default="{ row }"><span class="num">{{ row.ts }}</span></template></el-table-column>
        <el-table-column :label="t('user')" width="120"><template #default="{ row }">{{ who(row.username) }}</template></el-table-column>
        <el-table-column :label="t('action')" width="150"><template #default="{ row }">
          <el-tag size="small" :type="row.action === 'confirm' ? 'success' : row.action === 'edit' ? 'warning' : ['delete','extract_failed','login_failed'].includes(row.action) ? 'danger' : 'info'" effect="plain">{{ t('a_' + row.action) }}</el-tag></template></el-table-column>
        <el-table-column :label="t('target')" min-width="200"><template #default="{ row }">
          <a v-if="row.contract_id && row.action !== 'delete'" href="#" @click.prevent="go('detail', row.contract_id, { tab: 'history' })">{{ row.contract_label || ('#' + row.contract_id) }}</a>
          <span v-else class="muted">{{ row.contract_label }}</span></template></el-table-column>
        <el-table-column :label="t('details')" min-width="320"><template #default="{ row }"><AuditDetail :row="row" /></template></el-table-column>
      </el-table>
    </div>
    <el-pagination v-if="total > size" class="pager" layout="prev, pager, next, total" :total="total" :page-size="size" v-model:current-page="page" />
  </div>`,
};

// ---------- users / roles / departments (admin) ----------
const UsersView = {
  mixins: [mixin], components: { PwRules },
  setup() {
    const tab = ref(['users', 'pending', 'roles', 'modules', 'depts'].includes(store.route.query.tab) ? store.route.query.tab : 'users');
    watch(() => store.route.query.tab, v => { if (['users', 'pending', 'roles', 'modules', 'depts'].includes(v)) tab.value = v; });
    const modules = ref([]);
    async function loadModules() { try { modules.value = (await api('/api/modules')).modules; } catch (e) { ElMessage.error(e.message); } }
    onMounted(loadModules);
    async function setModule(key, on) {
      const off = modules.value.filter(m => (m.key === key ? !on : !m.enabled)).map(m => m.key);
      try { modules.value = (await api('/api/modules', { method: 'PUT', json: { disabled: off } })).modules; ElMessage.success(t('saved'));
        const s = await api('/api/auth/state'); store.user = s.user; }   // my own menu follows
      catch (e) { ElMessage.error(e.message); }
    }
    const actionPerms = computed(() => perms.value.filter(p => !MODULE_PERMS.includes(p)));
    const users = ref([]); const roles = ref([]); const perms = ref([]); const depts = ref([]); const loading = ref(true);
    const pending = ref([]);
    async function loadAll() {
      loading.value = true;
      try {
        const [u, r, d, p] = await Promise.all([api('/api/users'), api('/api/roles'), api('/api/departments'), api('/api/users/pending')]);
        users.value = u; roles.value = r.roles; perms.value = r.permissions; depts.value = d; pending.value = p;
        store.pendingCount = p.length;
        r.roles.forEach(x => { roleNames[x.key] = x.name; });
      } catch (e) { ElMessage.error(e.message); }
      loading.value = false;
    }
    onMounted(loadAll);
    const positions = computed(() => [...new Set(users.value.map(u => u.position).filter(Boolean))]);
    function suggestPositions(q, cb) { cb(positions.value.filter(p => !q || p.includes(q)).map(value => ({ value }))); }

    // ---- users ----
    const dlg = ref(false); const busy = ref(false);
    const blank = { id: null, username: '', display_name: '', employee_no: '', role: 'viewer', department_id: null, position: '', active: true,
      password: '', ai_daily_questions: null, ai_daily_tokens: null, modules_off: [] };
    const form = reactive(Object.assign({}, blank));
    function openNew() { Object.assign(form, blank); dlg.value = true; }
    function openEdit(u) {
      Object.assign(form, blank, { id: u.id, username: u.username, display_name: u.display_name, employee_no: u.employee_no || '', role: u.role,
        department_id: u.department_id, position: u.position || '', active: !!u.active,
        ai_daily_questions: u.ai_daily_questions, ai_daily_tokens: u.ai_daily_tokens, modules_off: [...(u.modules_off || [])] });
      dlg.value = true;
    }
    async function submit() {
      busy.value = true;
      const body = { display_name: form.display_name, employee_no: form.employee_no.trim(), role: form.role, department_id: form.department_id || null,
        position: form.position || null, ai_daily_questions: form.ai_daily_questions, ai_daily_tokens: form.ai_daily_tokens,
        modules_off: form.role === 'admin' ? [] : form.modules_off };
      try {
        if (form.id) {
          body.active = form.active;
          if (form.password) body.password = form.password;
          await api('/api/users/' + form.id, { method: 'PUT', json: body });
        } else {
          await api('/api/users', { method: 'POST', json: Object.assign(body, { password: form.password }) });
        }
        dlg.value = false; ElMessage.success(t('saved')); loadAll();
      } catch (e) { ElMessage.error(e.message); }
      busy.value = false;
    }

    // ---- registration requests ----
    const apDlg = ref(false); const ap = reactive({ id: null, username: '', display_name: '', employee_no: '', role: 'viewer', department_id: null, position: '' });
    function openApprove(u) { Object.assign(ap, { id: u.id, username: u.username, display_name: u.display_name, employee_no: u.employee_no, role: 'viewer', department_id: null, position: '' }); apDlg.value = true; }
    async function approve() {
      try {
        await api('/api/users/' + ap.id + '/approve', { method: 'POST', json: { role: ap.role, department_id: ap.department_id || null, position: ap.position || null } });
        apDlg.value = false; ElMessage.success(t('approved')); loadAll();
      } catch (e) { ElMessage.error(e.message); }
    }
    async function reject(u) {
      try { await ElMessageBox.confirm(t('rejectConfirm', { n: u.display_name + ' (' + u.username + ')' }), t('reject'), { type: 'warning', confirmButtonText: t('reject'), cancelButtonText: t('no') }); } catch (e) { return; }
      try { await api('/api/users/' + u.id + '/reject', { method: 'POST' }); ElMessage.success(t('rejected')); loadAll(); } catch (e) { ElMessage.error(e.message); }
    }

    // ---- roles: permission matrix, every tick saves immediately ----
    const roleDlg = ref(false); const roleForm = reactive({ key: null, name: '', copyFrom: 'viewer' });
    function newRole() { Object.assign(roleForm, { key: null, name: '', copyFrom: 'viewer' }); roleDlg.value = true; }
    function renameRole(r) { Object.assign(roleForm, { key: r.key, name: r.name }); roleDlg.value = true; }
    async function saveRole() {
      try {
        if (roleForm.key) await api('/api/roles/' + roleForm.key, { method: 'PUT', json: { name: roleForm.name } });
        else {
          const src = roles.value.find(r => r.key === roleForm.copyFrom);
          await api('/api/roles', { method: 'POST', json: { name: roleForm.name, permissions: src ? src.permissions : [] } });
        }
        roleDlg.value = false; ElMessage.success(t('saved')); loadAll();
      } catch (e) { ElMessage.error(e.message); }
    }
    async function togglePerm(r, p, on) {
      const next = on ? r.permissions.concat([p]) : r.permissions.filter(x => x !== p);
      try { const res = await api('/api/roles/' + r.key, { method: 'PUT', json: { permissions: next } }); r.permissions = res.permissions; ElMessage.success(t('saved')); }
      catch (e) { ElMessage.error(e.message); }
    }
    async function roleCmd(r, cmd) {
      if (cmd === 'rename') return renameRole(r);
      try { await ElMessageBox.confirm(t('deleteRoleConfirm', { n: r.name }), t('remove'), { type: 'warning', confirmButtonText: t('remove'), cancelButtonText: t('no') }); } catch (e) { return; }
      try { await api('/api/roles/' + r.key, { method: 'DELETE' }); ElMessage.success(t('deleted')); loadAll(); } catch (e) { ElMessage.error(e.message); }
    }

    // ---- departments ----
    const deptDlg = ref(false); const deptForm = reactive({ id: null, name: '', see_all: false });
    function newDept() { Object.assign(deptForm, { id: null, name: '', see_all: false }); deptDlg.value = true; }
    function editDept(d) { Object.assign(deptForm, { id: d.id, name: d.name, see_all: !!d.see_all }); deptDlg.value = true; }
    async function saveDept() {
      try {
        if (deptForm.id) await api('/api/departments/' + deptForm.id, { method: 'PUT', json: { name: deptForm.name, see_all: deptForm.see_all } });
        else await api('/api/departments', { method: 'POST', json: { name: deptForm.name, see_all: deptForm.see_all } });
        deptDlg.value = false; ElMessage.success(t('saved')); loadAll();
      } catch (e) { ElMessage.error(e.message); }
    }
    async function toggleSeeAll(d, v) {
      try { await api('/api/departments/' + d.id, { method: 'PUT', json: { see_all: v } }); d.see_all = v ? 1 : 0; ElMessage.success(t('saved')); }
      catch (e) { ElMessage.error(e.message); }
    }
    async function toggleDeptModule(d, key, on) {
      const off = on ? (d.modules_off || []).filter(k => k !== key) : (d.modules_off || []).concat([key]);
      try { d.modules_off = (await api('/api/departments/' + d.id + '/modules', { method: 'PUT', json: { modules_off: off } })).modules_off; ElMessage.success(t('saved')); }
      catch (e) { ElMessage.error(e.message); }
    }
    async function deleteDept(d) {
      try { await ElMessageBox.confirm(t('deleteDeptConfirm', { n: d.name }), t('remove'), { type: 'warning', confirmButtonText: t('remove'), cancelButtonText: t('no') }); } catch (e) { return; }
      try { await api('/api/departments/' + d.id, { method: 'DELETE' }); ElMessage.success(t('deleted')); loadAll(); } catch (e) { ElMessageBox.alert(e.message, t('remove'), { type: 'warning' }); }
    }
    return { modules, setModule, actionPerms, MODULES, tab, users, pending, apDlg, ap, openApprove, approve, reject, roles, perms, depts, loading, dlg, busy, form, openNew, openEdit, submit, suggestPositions,
      roleDlg, roleForm, newRole, saveRole, togglePerm, roleCmd, deptDlg, deptForm, newDept, editDept, saveDept, toggleSeeAll, toggleDeptModule, deleteDept, store, roleName, go };
  },
  template: `
  <div class="users">
    <div class="ph"><div><h1>{{ t('navUsers') }}</h1><div class="sub">{{ t('usersSub') }}</div></div>
      <div class="actions">
        <el-button v-if="tab === 'users'" type="primary" @click="openNew"><el-icon><Plus /></el-icon>{{ t('addUser') }}</el-button>
        <el-button v-if="tab === 'roles'" type="primary" @click="newRole"><el-icon><Plus /></el-icon>{{ t('addRole') }}</el-button>
        <el-button v-if="tab === 'depts'" type="primary" @click="newDept"><el-icon><Plus /></el-icon>{{ t('addDept') }}</el-button>
      </div></div>
    <el-tabs v-model="tab" v-loading="loading" @tab-change="name => { if (store.route.query.tab !== name) go('users', null, { tab: name }); }">
      <el-tab-pane :label="t('tabUsers')" name="users">
        <div class="panel">
          <el-table :data="users" style="width:100%">
            <el-table-column :label="t('loginEmployeeNo')" min-width="120"><template #default="{ row }">
              <span v-if="row.employee_no" class="mono-ish">{{ row.employee_no }}</span>
              <el-tooltip v-else :content="t('noEmpTip', { u: row.username })"><el-tag type="warning" size="small" effect="plain">{{ t('noEmp') }}</el-tag></el-tooltip>
            </template></el-table-column>
            <el-table-column :label="t('displayName')" min-width="110"><template #default="{ row }">{{ row.display_name }}
              <el-tooltip v-if="(row.modules_off || []).length" :content="t('modulesOffList', { m: row.modules_off.map(k => t('mod_' + k)).join('、') })">
                <el-tag size="small" type="info" effect="plain" class="ml-xs">{{ t('modulesOffN', { n: row.modules_off.length }) }}</el-tag></el-tooltip></template></el-table-column>
            <el-table-column :label="t('department')" min-width="120"><template #default="{ row }">{{ row.department_name || '—' }}</template></el-table-column>
            <el-table-column :label="t('position')" min-width="110"><template #default="{ row }">{{ row.position || '—' }}</template></el-table-column>
            <el-table-column :label="t('role')" width="120"><template #default="{ row }">
              <el-tag size="small" :type="row.role === 'admin' ? 'danger' : row.role === 'editor' ? 'warning' : 'info'">{{ roleName(row.role) }}</el-tag></template></el-table-column>
            <el-table-column :label="t('active')" width="80"><template #default="{ row }">
              <span :class="row.active ? 'ok' : 'muted'">{{ row.active ? t('enabled') : t('disabled') }}</span></template></el-table-column>
            <el-table-column :label="t('lastLogin')" width="170"><template #default="{ row }"><span class="num muted">{{ row.last_login || '—' }}</span></template></el-table-column>
            <el-table-column width="80" align="right"><template #default="{ row }">
              <el-button link type="primary" @click="openEdit(row)">{{ t('edit') }}</el-button></template></el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane name="pending">
        <template #label><span>{{ t('tabPending') }}</span><el-badge v-if="pending.length" :value="pending.length" class="tab-badge" /></template>
        <p class="note">{{ t('pendingHelp') }}</p>
        <div class="panel">
          <el-table :data="pending" style="width:100%" :empty-text="t('noPending')">
            <el-table-column :label="t('loginEmployeeNo')" min-width="120"><template #default="{ row }"><span class="mono-ish">{{ row.employee_no }}</span></template></el-table-column>
            <el-table-column :label="t('displayName')" prop="display_name" min-width="110" />
            <el-table-column :label="t('appliedAt')" width="170"><template #default="{ row }"><span class="num muted">{{ row.created_at }}</span></template></el-table-column>
            <el-table-column width="170" align="right"><template #default="{ row }">
              <el-button size="small" type="success" @click="openApprove(row)">{{ t('approve') }}</el-button>
              <el-button size="small" type="danger" plain @click="reject(row)">{{ t('reject') }}</el-button></template></el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane :label="t('tabRoles')" name="roles">
        <p class="note">{{ t('rolesHelp') }}</p>
        <div class="panel">
          <el-table :data="actionPerms" style="width:100%" class="perm-matrix">
            <el-table-column :label="t('permission')" min-width="220" fixed>
              <template #default="{ row }"><div>{{ t('p_' + row) }}</div><div class="muted small">{{ t('pd_' + row) }}</div></template></el-table-column>
            <el-table-column v-for="r in roles" :key="r.key" min-width="120" align="center">
              <template #header>
                <div class="role-head">
                  <span>{{ roleName(r.key) }}</span>
                  <el-dropdown v-if="r.key !== 'admin'" trigger="click" @command="cmd => roleCmd(r, cmd)">
                    <el-icon class="role-more"><MoreFilled /></el-icon>
                    <template #dropdown><el-dropdown-menu>
                      <el-dropdown-item command="rename">{{ t('rename') }}</el-dropdown-item>
                      <el-dropdown-item v-if="!r.builtin" command="delete" divided><span class="danger">{{ t('remove') }}</span></el-dropdown-item>
                    </el-dropdown-menu></template>
                  </el-dropdown>
                </div>
                <div class="muted small">{{ t('nUsers', { n: r.users }) }}</div>
              </template>
              <template #default="{ row }">
                <el-checkbox :model-value="r.permissions.includes(row)" :disabled="r.key === 'admin'" @change="v => togglePerm(r, row, v)" />
              </template>
            </el-table-column>
          </el-table>
        </div>
        <p class="note mt-s">{{ t('adminOnlyHelp') }}</p>
      </el-tab-pane>

      <el-tab-pane :label="t('tabModules')" name="modules">
        <p class="note">{{ t('modulesHelp') }}</p>
        <div class="card">
          <h2>{{ t('modulesCompany') }}</h2>
          <div class="muted small mb">{{ t('modulesCompanyHelp') }}</div>
          <div v-for="m in modules" :key="m.key" class="module-row">
            <div><div class="t-title">{{ t('mod_' + m.key) }}</div><div class="muted small">{{ t('modd_' + m.key) }}</div></div>
            <el-switch :model-value="m.enabled" @change="v => setModule(m.key, v)" :active-text="m.enabled ? t('modOn') : t('modOff')" />
          </div>
        </div>
        <div class="card">
          <h2>{{ t('modulesByRole') }}</h2>
          <div class="muted small mb">{{ t('modulesByRoleHelp') }}</div>
          <el-table :data="MODULES" style="width:100%" class="perm-matrix">
            <el-table-column :label="t('module')" min-width="200" fixed>
              <template #default="{ row }"><div>{{ t('mod_' + row.key) }}</div>
                <div v-if="modules.find(m => m.key === row.key && !m.enabled)" class="small warn">{{ t('modOffCompany') }}</div></template></el-table-column>
            <el-table-column v-for="r in roles" :key="r.key" min-width="110" align="center">
              <template #header><div>{{ roleName(r.key) }}</div><div class="muted small">{{ t('nUsers', { n: r.users }) }}</div></template>
              <template #default="{ row }">
                <el-checkbox :model-value="r.permissions.includes(row.perm)" :disabled="r.key === 'admin'" @change="v => togglePerm(r, row.perm, v)" />
              </template>
            </el-table-column>
          </el-table>
        </div>
        <div class="card">
          <h2>{{ t('modulesByDept') }}</h2>
          <div class="muted small mb">{{ t('modulesByDeptHelp') }}</div>
          <el-table :data="MODULES" style="width:100%" class="perm-matrix" :empty-text="t('noDepts')">
            <el-table-column :label="t('module')" min-width="200" fixed>
              <template #default="{ row }"><div>{{ t('mod_' + row.key) }}</div>
                <div v-if="modules.find(m => m.key === row.key && !m.enabled)" class="small warn">{{ t('modOffCompany') }}</div></template></el-table-column>
            <el-table-column v-for="d in depts" :key="d.id" min-width="110" align="center">
              <template #header><div>{{ d.name }}</div><div class="muted small">{{ t('nUsers', { n: d.users }) }}</div></template>
              <template #default="{ row }">
                <el-checkbox :model-value="!(d.modules_off || []).includes(row.key)" @change="v => toggleDeptModule(d, row.key, v)" />
              </template>
            </el-table-column>
          </el-table>
          <div class="muted small mt-s">{{ t('modulesPersonHelp') }}</div>
        </div>
      </el-tab-pane>

      <el-tab-pane :label="t('tabDepts')" name="depts">
        <p class="note">{{ t('deptsHelp') }}</p>
        <div class="panel">
          <el-table :data="depts" style="width:100%" :empty-text="t('noDepts')">
            <el-table-column :label="t('department')" prop="name" min-width="160" />
            <el-table-column :label="t('seeAll')" width="160"><template #default="{ row }">
              <el-switch :model-value="!!row.see_all" @change="v => toggleSeeAll(row, v)" /></template></el-table-column>
            <el-table-column :label="t('members')" width="90" align="right"><template #default="{ row }">{{ row.users }}</template></el-table-column>
            <el-table-column :label="t('contractCount')" width="90" align="right"><template #default="{ row }">{{ row.contracts }}</template></el-table-column>
            <el-table-column width="140" align="right"><template #default="{ row }">
              <el-button link type="primary" @click="editDept(row)">{{ t('edit') }}</el-button>
              <el-button link type="danger" @click="deleteDept(row)">{{ t('remove') }}</el-button></template></el-table-column>
          </el-table>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="dlg" :title="form.id ? t('editUser') : t('addUser')" width="520px">
      <el-form label-width="110px" label-position="left" @submit.prevent="submit">
        <el-form-item :label="t('displayName')"><el-input v-model="form.display_name" /></el-form-item>
        <el-form-item :label="t('employeeNo')"><el-input v-model="form.employee_no" maxlength="32" :placeholder="t('employeeNoPh')" />
          <div class="rule">• {{ t('empIsAccount') }}</div></el-form-item>
        <el-form-item :label="t('department')">
          <el-select v-model="form.department_id" clearable :placeholder="t('noDept')" style="width:100%">
            <el-option v-for="d in depts" :key="d.id" :value="d.id" :label="d.name" /></el-select></el-form-item>
        <el-form-item :label="t('position')">
          <el-autocomplete v-model="form.position" :fetch-suggestions="suggestPositions" clearable style="width:100%" :placeholder="t('positionPh')" /></el-form-item>
        <el-form-item :label="t('role')">
          <el-select v-model="form.role" style="width:100%" :disabled="form.id === store.user.id">
            <el-option v-for="r in roles" :key="r.key" :value="r.key" :label="roleName(r.key)" /></el-select></el-form-item>
        <el-form-item v-if="form.id" :label="t('active')"><el-switch v-model="form.active" :disabled="form.id === store.user.id" /></el-form-item>
        <el-form-item :label="form.id ? t('resetPw') : t('password')">
          <el-input v-model="form.password" type="password" show-password autocomplete="new-password" :placeholder="form.id ? t('resetPwPh') : t('pwRule')" />
          <PwRules v-if="form.password || !form.id" :pw="form.password" />
          <div class="rule">• {{ t('pwMustChangeNote') }}</div></el-form-item>
        <el-form-item :label="t('aiQuota')">
          <div class="quota-row">
            <el-input-number v-model="form.ai_daily_questions" :min="0" :max="10000" :controls="false" :placeholder="t('useDefault')" />
            <span class="muted small">{{ t('questionsPerDay') }}</span>
            <el-input-number v-model="form.ai_daily_tokens" :min="0" :max="100000000" :step="10000" :controls="false" :placeholder="t('useDefault')" />
            <span class="muted small">{{ t('tokensPerDay') }}</span>
          </div></el-form-item>
        <el-form-item v-if="form.role !== 'admin'" :label="t('modulesOffLabel')">
          <el-checkbox-group v-model="form.modules_off" class="module-checks">
            <el-checkbox v-for="m in MODULES" :key="m.key" :value="m.key">{{ t('mod_' + m.key) }}</el-checkbox>
          </el-checkbox-group>
          <div class="rule">• {{ t('modulesOffHelp') }}</div>
        </el-form-item>
      </el-form>
      <template #footer><el-button @click="dlg = false">{{ t('cancel') }}</el-button><el-button type="primary" :loading="busy" @click="submit">{{ t('save') }}</el-button></template>
    </el-dialog>

    <el-dialog v-model="apDlg" :title="t('approveTitle')" width="480px">
      <p class="note">{{ ap.display_name }} · {{ t('employeeNo') }} {{ ap.employee_no }}</p>
      <el-form label-width="96px" label-position="left">
        <el-form-item :label="t('role')">
          <el-select v-model="ap.role" style="width:100%"><el-option v-for="r in roles" :key="r.key" :value="r.key" :label="roleName(r.key)" /></el-select></el-form-item>
        <el-form-item :label="t('department')">
          <el-select v-model="ap.department_id" clearable :placeholder="t('noDept')" style="width:100%">
            <el-option v-for="d in depts" :key="d.id" :value="d.id" :label="d.name" /></el-select></el-form-item>
        <el-form-item :label="t('position')"><el-autocomplete v-model="ap.position" :fetch-suggestions="suggestPositions" clearable style="width:100%" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="apDlg = false">{{ t('cancel') }}</el-button><el-button type="success" @click="approve">{{ t('approveBtn') }}</el-button></template>
    </el-dialog>

    <el-dialog v-model="roleDlg" :title="roleForm.key ? t('rename') : t('addRole')" width="420px">
      <el-form label-width="96px" label-position="left" @submit.prevent="saveRole">
        <el-form-item :label="t('roleName')"><el-input v-model="roleForm.name" :placeholder="t('roleNamePh')" /></el-form-item>
        <el-form-item v-if="!roleForm.key" :label="t('copyFrom')">
          <el-select v-model="roleForm.copyFrom" style="width:100%">
            <el-option v-for="r in roles" :key="r.key" :value="r.key" :label="roleName(r.key)" /></el-select></el-form-item>
      </el-form>
      <template #footer><el-button @click="roleDlg = false">{{ t('cancel') }}</el-button><el-button type="primary" @click="saveRole">{{ t('save') }}</el-button></template>
    </el-dialog>

    <el-dialog v-model="deptDlg" :title="deptForm.id ? t('editDept') : t('addDept')" width="420px">
      <el-form label-width="96px" label-position="left" @submit.prevent="saveDept">
        <el-form-item :label="t('department')"><el-input v-model="deptForm.name" :placeholder="t('deptNamePh')" /></el-form-item>
        <el-form-item :label="t('seeAll')"><el-switch v-model="deptForm.see_all" /><span class="muted small ml-s">{{ t('seeAllHelp') }}</span></el-form-item>
      </el-form>
      <template #footer><el-button @click="deptDlg = false">{{ t('cancel') }}</el-button><el-button type="primary" @click="saveDept">{{ t('save') }}</el-button></template>
    </el-dialog>
  </div>`,
};

// ---------- AI assistant ----------
// AI answers: Markdown turned into Vue nodes (text is never inserted as HTML; raw HTML in an answer is dropped).
// Citations like [#12 p.3] become links to the contract page.
function unent(s) {
  return String(s || '').replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (m, e) =>
    ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ' }[e]));
}
const MdView = {
  props: { text: String, cites: Array },
  setup(props) {
    const h = Vue.h;
    function citeNodes(text) {
      const labels = {};
      (props.cites || []).forEach(c => { labels[c.id] = c.label; });
      const out = []; const re = /\[#(\d+)(?:\s*p\.?\s*(\d+))?\]/g; let last = 0; let m;
      while ((m = re.exec(text)) !== null) {
        if (m.index > last) out.push(text.slice(last, m.index));
        const id = m[1]; const pg = m[2];
        out.push(h('a', { class: 'cite', href: '#/c/' + id + (pg ? '?p=' + pg : ''),
          onClick: e => { e.preventDefault(); go('detail', id, pg ? { p: pg } : null); } },
          (labels[id] || ('#' + id)) + (pg ? ' p.' + pg : '')));
        last = m.index + m[0].length;
      }
      if (last < text.length) out.push(text.slice(last));
      return out;
    }
    function inline(toks) {
      const out = [];
      (toks || []).forEach(tk => {
        switch (tk.type) {
          case 'text': case 'escape':
            if (tk.tokens && tk.tokens.length) out.push(...inline(tk.tokens)); else out.push(...citeNodes(unent(tk.text))); break;
          case 'strong': out.push(h('strong', inline(tk.tokens))); break;
          case 'em': out.push(h('em', inline(tk.tokens))); break;
          case 'del': out.push(h('del', inline(tk.tokens))); break;
          case 'codespan': out.push(h('code', unent(tk.text))); break;
          case 'br': out.push(h('br')); break;
          case 'link':
            if (/^https?:\/\//i.test(tk.href || '')) out.push(h('a', { href: tk.href, target: '_blank', rel: 'noopener noreferrer' }, inline(tk.tokens)));
            else out.push(...inline(tk.tokens));
            break;
          case 'image': out.push(unent(tk.text || '')); break;
          case 'html': break;   // raw HTML is not shown
          default: if (tk.tokens) out.push(...inline(tk.tokens)); else if (tk.text) out.push(unent(tk.text));
        }
      });
      return out;
    }
    function blocks(toks) {
      const out = [];
      (toks || []).forEach(tk => {
        switch (tk.type) {
          case 'space': case 'html': break;
          case 'paragraph': out.push(h('p', inline(tk.tokens))); break;
          case 'heading': out.push(h('h' + Math.min(6, Math.max(1, tk.depth)), inline(tk.tokens))); break;
          case 'code': out.push(h('pre', h('code', tk.text))); break;
          case 'blockquote': out.push(h('blockquote', blocks(tk.tokens))); break;
          case 'hr': out.push(h('hr')); break;
          case 'list':
            out.push(h(tk.ordered ? 'ol' : 'ul', tk.ordered && tk.start > 1 ? { start: tk.start } : {},
              tk.items.map(it => h('li', blocks(it.tokens)))));
            break;
          case 'table':
            out.push(h('table', [
              h('thead', h('tr', tk.header.map(c => h('th', inline(c.tokens))))),
              h('tbody', tk.rows.map(r => h('tr', r.map(c => h('td', inline(c.tokens)))))),
            ]));
            break;
          case 'text': out.push(h('p', tk.tokens ? inline(tk.tokens) : citeNodes(unent(tk.text)))); break;
          default: if (tk.tokens) out.push(h('p', inline(tk.tokens)));
        }
      });
      return out;
    }
    return () => h('div', { class: 'md' }, blocks(window.marked.lexer(props.text || '', { gfm: true, breaks: true })));
  },
};
function stepText(s) {
  if (!s) return '';
  if (s.kind === 'search') return t('st_search', { q: s.text || t('all'), n: s.count == null ? '?' : s.count });
  if (s.kind === 'contract') return t('st_contract', { id: s.contract_id });
  if (s.kind === 'text') return t('st_text', { q: s.text || '', n: s.count == null ? '?' : s.count });
  if (s.kind === 'pages') return t('st_pages', { id: s.contract_id, p: (s.pages || []).join(', ') });
  if (s.kind === 'payments') return t('st_payments', { n: s.count == null ? '?' : s.count });
  if (s.kind === 'items') return t('st_items', { q: s.text || t('all'), n: s.count == null ? '?' : s.count });
  return s.kind;
}
function dayGroup(ts) {
  const d = new Date((ts || '').replace(' ', 'T')); const now = new Date();
  const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 86400000);
  return days <= 0 ? 'g_today' : days === 1 ? 'g_yesterday' : days < 7 ? 'g_week' : days < 30 ? 'g_month' : 'g_older';
}

const AIView = {
  mixins: [mixin], components: { MdView, PickSelect },
  props: ['id'],
  setup(props) {
    const convs = ref([]); const search = ref(''); const conv = ref(null); const messages = ref([]);
    const input = ref(''); const busy = ref(false); const usage = ref(null); const scopePick = ref([]); const scopeOptions = ref([]);
    const scroller = ref(null); let controller = null; let debounce = null;
    async function loadConvs() {
      try { convs.value = await api('/api/ai/conversations?q=' + encodeURIComponent(search.value)); } catch (e) { ElMessage.error(e.message); }
    }
    async function loadUsage() { try { usage.value = await api('/api/ai/usage'); } catch (e) {} }
    async function openConv(id) {
      if (!id) { conv.value = null; messages.value = []; return; }
      try { const c = await api('/api/ai/conversations/' + id); conv.value = c; messages.value = c.messages; scrollDown(); }
      catch (e) { ElMessage.error(e.message); go('ai'); }
    }
    watch(search, () => { clearTimeout(debounce); debounce = setTimeout(loadConvs, 300); });
    let justCreated = null;  // conversation created on this page: keep the streaming messages, don't reload
    watch(() => props.id, id => { if (id && id === justCreated) return; openConv(id); });
    onMounted(() => { loadConvs(); loadUsage(); openConv(props.id); });
    onBeforeUnmount(() => { if (controller) controller.abort(); });
    const groups = computed(() => {
      const out = {};
      convs.value.forEach(c => { const g = dayGroup(c.updated_at); (out[g] = out[g] || []).push(c); });
      return ['g_today', 'g_yesterday', 'g_week', 'g_month', 'g_older'].filter(g => out[g]).map(g => ({ key: g, items: out[g] }));
    });
    function scrollDown() { nextTick(() => { const el = scroller.value; if (el) el.scrollTop = el.scrollHeight; }); }
    let scopeSeq = 0;
    async function searchContracts(q) {
      const my = ++scopeSeq;   // a slow earlier answer must not replace a later one
      try { const r = await api('/api/contracts?q=' + encodeURIComponent(q || '')); if (my === scopeSeq) scopeOptions.value = r; } catch (e) {}
    }
    function newChat() { go('ai'); conv.value = null; messages.value = []; scopePick.value = []; input.value = ''; sideOpen.value = false; }
    const sideOpen = ref(false);  // narrow screens: the conversation list slides in over the chat
    watch(() => props.id, () => { sideOpen.value = false; });

    async function send(text) {
      const q = (text || input.value).trim();
      if (!q || busy.value) return;
      let c = conv.value;
      if (!c) {
        try { c = await api('/api/ai/conversations', { method: 'POST', json: { contract_ids: scopePick.value } }); }
        catch (e) { ElMessage.error(e.message); return; }
        conv.value = Object.assign(c, { messages: [] }); justCreated = c.id;
        history.replaceState(null, '', '#/ai/' + c.id); store.route = parseHash();
      }
      input.value = '';
      messages.value.push({ role: 'user', content: q });
      const ans = reactive({ role: 'assistant', content: '', steps: [], citations: [], status: 'streaming' });
      messages.value.push(ans); scrollDown();
      busy.value = true; controller = new AbortController();
      try {
        const r = await fetch('/api/ai/conversations/' + c.id + '/messages', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: q }), signal: controller.signal });
        if (!r.ok) {
          let msg = r.status + ''; try { msg = (await r.json()).detail || msg; } catch (e) {}
          ans.status = 'error'; ans.content = msg; messages.value.splice(messages.value.length - 2, 1);
          throw new Error(msg);
        }
        const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
            const line = chunk.split('\n').find(l => l.startsWith('data: '));
            if (!line) continue;
            const ev = JSON.parse(line.slice(6));
            if (ev.type === 'delta') { ans.content += ev.text; scrollDown(); }
            else if (ev.type === 'step') ans.steps.push(ev.step);
            else if (ev.type === 'error') { ans.error = ev.message; }
            else if (ev.type === 'done') { ans.citations = ev.citations; ans.status = ev.status; ans.id = ev.message_id; }
          }
        }
        if (ans.status === 'streaming') ans.status = 'done';
      } catch (e) {
        if (e.name === 'AbortError') ans.status = 'stopped';
        else ElMessage.error(e.message);
      } finally {
        busy.value = false; controller = null; scrollDown(); loadUsage();
        await loadConvs();
        const fresh = conv.value && convs.value.find(x => x.id === conv.value.id);
        if (fresh) conv.value.title = fresh.title;
      }
    }
    function stop() { if (controller) controller.abort(); }
    function onKey(e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } }
    function onAnswerClick(e) {
      const a = e.target.closest('.cite'); if (!a) return;
      go('detail', a.dataset.cid, a.dataset.page ? { p: a.dataset.page } : null);
    }
    async function copy(m) { try { await navigator.clipboard.writeText(m.content); ElMessage.success(t('copied')); } catch (e) {} }
    async function rename(c) {
      let v; try { v = (await ElMessageBox.prompt(t('renameChat'), t('rename'), { inputValue: c.title, confirmButtonText: t('save'), cancelButtonText: t('cancel') })).value; } catch (e) { return; }
      await api('/api/ai/conversations/' + c.id, { method: 'PUT', json: { title: v } }); loadConvs();
      if (conv.value && conv.value.id === c.id) conv.value.title = v;
    }
    async function remove(c) {
      try { await ElMessageBox.confirm(t('deleteChatConfirm'), t('remove'), { type: 'warning', confirmButtonText: t('remove'), cancelButtonText: t('no') }); } catch (e) { return; }
      await api('/api/ai/conversations/' + c.id, { method: 'DELETE' }); loadConvs();
      if (conv.value && conv.value.id === c.id) newChat();
    }
    function onConvCmd(c, cmd) { if (cmd === 'rename') rename(c); if (cmd === 'delete') remove(c); }
    const examples = computed(() => [t('ex1'), t('ex2'), t('ex3'), t('ex4')]);
    return { sideOpen, convs, search, conv, messages, input, busy, usage, scopePick, scopeOptions, scroller, groups, newChat, send, stop,
      onKey, onAnswerClick, copy, onConvCmd, searchContracts, examples, stepText, go, store };
  },
  template: `
  <div class="ai">
    <div v-if="sideOpen" class="ai-backdrop" @click="sideOpen = false"></div>
    <aside class="ai-side" :class="{ open: sideOpen }">
      <el-button type="primary" class="w100" @click="newChat"><el-icon><Plus /></el-icon>{{ t('newChat') }}</el-button>
      <el-input v-model="search" :placeholder="t('searchChats')" clearable class="mt-s"><template #prefix><el-icon><Search /></el-icon></template></el-input>
      <div class="conv-list">
        <template v-for="g in groups" :key="g.key">
          <div class="conv-group">{{ t(g.key) }}</div>
          <div v-for="c in g.items" :key="c.id" class="conv" :class="{ on: conv && conv.id === c.id }" @click="sideOpen = false; go('ai', c.id)">
            <span class="conv-title">{{ c.title }}</span>
            <el-icon v-if="c.scope" class="conv-scope" :title="c.scope.map(s => s.label).join(', ')"><Paperclip /></el-icon>
            <el-dropdown trigger="click" @command="cmd => onConvCmd(c, cmd)" @click.stop>
              <el-icon class="conv-more" @click.stop><MoreFilled /></el-icon>
              <template #dropdown><el-dropdown-menu>
                <el-dropdown-item command="rename">{{ t('rename') }}</el-dropdown-item>
                <el-dropdown-item command="delete" divided><span class="danger">{{ t('remove') }}</span></el-dropdown-item>
              </el-dropdown-menu></template>
            </el-dropdown>
          </div>
        </template>
        <div v-if="!convs.length" class="muted small conv-empty">{{ search ? t('noMatch') : t('noChats') }}</div>
      </div>
      <div v-if="usage" class="usage-line">{{ t('usageToday', { q: usage.used.questions, ql: usage.limits.questions }) }}
        <el-progress :percentage="Math.min(100, Math.round(100 * usage.used.tokens / Math.max(1, usage.limits.tokens)))" :show-text="false" :stroke-width="4" /></div>
    </aside>

    <section class="ai-main">
      <div class="ai-head">
        <div class="ai-narrow-tools">
          <el-button size="small" @click="sideOpen = true" :title="t('chatHistory')"><el-icon><Expand /></el-icon><span>{{ t('chatHistory') }}</span></el-button>
          <el-button size="small" type="primary" plain @click="newChat" :title="t('newChat')"><el-icon><Plus /></el-icon></el-button>
        </div>
        <div class="ai-title">{{ conv ? conv.title : t('aiTitle') }}</div>
        <div class="ai-scope">
          <template v-if="conv && conv.scope"><el-icon><Paperclip /></el-icon>
            <el-tag v-for="s in conv.scope" :key="s.id" size="small" effect="plain" class="clickable" @click="go('detail', s.id)">{{ s.label }}</el-tag></template>
          <span v-else-if="conv" class="muted small">{{ t('scopeAll') }}</span>
        </div>
      </div>

      <div class="ai-scroll" ref="scroller" @click="onAnswerClick">
        <div v-if="!messages.length" class="ai-welcome">
          <h2>{{ t('aiWelcome') }}</h2>
          <p class="note">{{ t('aiWelcomeText') }}</p>
          <div v-if="!conv" class="scope-pick">
            <PickSelect v-model="scopePick" multiple remote @search="searchContracts" :options="scopeOptions.map(c => ({ value: c.id, label: (c.contract_no ? c.contract_no + ' · ' : '') + (c.title_zh || c.title || c.file_name) }))"
              :placeholder="t('scopePickPh')" style="width:100%" />
          </div>
          <div class="examples">
            <button v-for="(e, i) in examples" :key="i" type="button" class="example" @click="send(e)">{{ e }}</button>
          </div>
        </div>

        <div v-for="(m, i) in messages" :key="m.id || ('tmp' + i)" class="msg" :class="m.role">
          <div v-if="m.role === 'user'" class="bubble">{{ m.content }}</div>
          <div v-else class="answer">
            <div v-if="m.steps && m.steps.length" class="steps">
              <details :open="m.status === 'streaming'">
                <summary>{{ m.status === 'streaming' && !m.content ? t('thinking') : t('consulted', { n: m.steps.length }) }}</summary>
                <ul><li v-for="(s, j) in m.steps" :key="j">{{ stepText(s) }}</li></ul>
              </details>
            </div>
            <div v-else-if="m.status === 'streaming' && !m.content" class="muted small thinking">{{ t('thinking') }}</div>
            <MdView :text="m.content" :cites="m.citations" />
            <span v-if="m.status === 'streaming' && m.content" class="caret"></span>
            <div v-if="m.status === 'stopped'" class="muted small">— {{ t('stopped') }}</div>
            <div v-if="m.status === 'error' || m.error" class="err small">{{ m.error || m.content }}</div>
            <div v-if="m.status !== 'streaming' && m.content" class="msg-tools">
              <el-button link size="small" @click.stop="copy(m)"><el-icon><DocumentCopy /></el-icon>{{ t('copy') }}</el-button>
            </div>
          </div>
        </div>
      </div>

      <div class="composer">
        <el-input v-model="input" type="textarea" :autosize="{ minRows: 1, maxRows: 6 }" :placeholder="t('askPh')" @keydown="onKey" :disabled="busy" />
        <el-button v-if="!busy" type="primary" :disabled="!input.trim()" @click="send()"><el-icon><Promotion /></el-icon></el-button>
        <el-button v-else type="danger" plain @click="stop"><el-icon><VideoPause /></el-icon>{{ t('stop') }}</el-button>
      </div>
      <div class="composer-note muted small">{{ t('aiDisclaimer') }}</div>
    </section>
  </div>`,
};

// ---------- settings view ----------
const SettingsView = {
  mixins: [mixin],
  setup() {
    const cfg = reactive({ provider: '', base_url: '', model: '', api_key: '', max_tokens: 8192,
      chat_model: '', ai_daily_questions: 100, ai_daily_tokens: 500000, ai_global_daily_tokens: 5000000, ai_per_minute: 6 });
    const aiUsage = ref(null);
    async function loadAiUsage() { try { aiUsage.value = await api('/api/ai/usage/all'); } catch (e) {} }
    const providers = ref({}); const keySet = ref(false); const keyMask = ref(''); const testing = ref(false); const saving = ref(false);
    async function load() {
      const r = await api('/api/settings');
      providers.value = r.providers;
      Object.assign(cfg, { provider: r.config.provider, base_url: r.config.base_url, model: r.config.model, max_tokens: r.config.max_tokens, api_key: '',
        chat_model: r.config.chat_model || '', ai_daily_questions: r.config.ai_daily_questions, ai_daily_tokens: r.config.ai_daily_tokens,
        ai_global_daily_tokens: r.config.ai_global_daily_tokens, ai_per_minute: r.config.ai_per_minute });
      loadAiUsage();
      keySet.value = r.config.api_key_set; keyMask.value = r.config.api_key;
    }
    onMounted(load);
    function onProvider(p) {
      const x = providers.value[p];
      if (x && x.base_url) { cfg.base_url = x.base_url; cfg.model = x.model; }
    }
    function payload() { return Object.assign({}, cfg, { api_key: cfg.api_key || '__keep__', max_tokens: Number(cfg.max_tokens) || 8192 }); }
    async function save() {
      saving.value = true;
      try { await api('/api/settings', { method: 'PUT', json: payload() }); ElMessage.success(t('saved')); await load(); }
      catch (e) { ElMessage.error(e.message); }
      saving.value = false;
    }
    async function test() {
      testing.value = true;
      const r = await api('/api/settings/test', { method: 'POST', json: payload() });
      testing.value = false;
      if (r.ok) ElMessage.success(t('testOk')); else ElMessageBox.alert(r.error, t('testFail'), { type: 'error' });
    }
    return { cfg, providers, keySet, keyMask, testing, saving, onProvider, save, test, aiUsage, fmt };
  },
  template: `
  <div class="settings">
    <div class="ph"><div><h1>{{ t('settingsTitle') }}</h1></div></div>
    <div class="card">
      <h2>{{ t('aiModel') }}</h2>
      <el-form label-width="140px" label-position="left">
        <el-form-item :label="t('provider')">
          <el-select v-model="cfg.provider" @change="onProvider" style="width:100%">
            <el-option v-for="(p, k) in providers" :key="k" :value="k" :label="p.label" /></el-select></el-form-item>
        <el-form-item :label="t('baseUrl')"><el-input v-model="cfg.base_url" /></el-form-item>
        <el-form-item :label="t('model')"><el-input v-model="cfg.model" placeholder="deepseek-chat / qwen-plus / qwen-max" /></el-form-item>
        <el-form-item :label="t('apiKey')">
          <el-input v-model="cfg.api_key" type="password" show-password :placeholder="keySet ? keyMask + '  (' + t('apiKeySet') + ')' : 'sk-...'" /></el-form-item>
        <el-form-item :label="t('maxTokens')"><el-input-number v-model="cfg.max_tokens" :min="1024" :max="393216" :step="8192" />
          <span class="muted small ml-s">{{ t('maxTokensHelp') }}</span></el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="saving" @click="save">{{ t('save') }}</el-button>
          <el-button :loading="testing" @click="test">{{ t('test') }}</el-button>
        </el-form-item>
      </el-form>
    </div>
    <div class="card">
      <h2>{{ t('aiAssistant') }}</h2>
      <el-form label-width="190px" label-position="left">
        <el-form-item :label="t('chatModel')"><el-input v-model="cfg.chat_model" :placeholder="t('chatModelPh')" /></el-form-item>
        <el-form-item :label="t('qDaily')"><el-input-number v-model="cfg.ai_daily_questions" :min="0" :max="10000" /></el-form-item>
        <el-form-item :label="t('tDaily')"><el-input-number v-model="cfg.ai_daily_tokens" :min="0" :max="100000000" :step="50000" /></el-form-item>
        <el-form-item :label="t('tGlobal')"><el-input-number v-model="cfg.ai_global_daily_tokens" :min="0" :max="1000000000" :step="500000" /></el-form-item>
        <el-form-item :label="t('qMinute')"><el-input-number v-model="cfg.ai_per_minute" :min="1" :max="100" /></el-form-item>
        <el-form-item><el-button type="primary" :loading="saving" @click="save">{{ t('save') }}</el-button>
          <span class="muted small ml-s">{{ t('quotaHelp') }}</span></el-form-item>
      </el-form>
      <template v-if="aiUsage">
        <h2 class="mt">{{ t('aiUsageTitle') }} <span class="muted">{{ t('globalToday', { u: fmt(aiUsage.global_today), l: fmt(aiUsage.global_limit) }) }}</span></h2>
        <el-table :data="aiUsage.users" size="small" border>
          <el-table-column :label="t('user')" min-width="120"><template #default="{ row }">{{ row.display_name || row.username }}</template></el-table-column>
          <el-table-column :label="t('qToday')" width="120" align="right"><template #default="{ row }">{{ row.q_today }} / {{ row.limits.questions }}</template></el-table-column>
          <el-table-column :label="t('tToday')" width="170" align="right"><template #default="{ row }">{{ fmt(row.t_today) }} / {{ fmt(row.limits.tokens) }}</template></el-table-column>
          <el-table-column :label="t('qMonth')" width="110" align="right"><template #default="{ row }">{{ row.q_month }}</template></el-table-column>
          <el-table-column :label="t('tMonth')" width="130" align="right"><template #default="{ row }">{{ fmt(row.t_month) }}</template></el-table-column>
        </el-table>
      </template>
    </div>
    <div class="card"><h2>{{ t('privacyTitle') }}</h2><p class="note">{{ t('privacyText') }}</p></div>
    <div class="card"><h2>{{ t('backupTitle') }}</h2><p class="note">{{ t('backupText') }}</p>
      <el-button tag="a" href="/api/backup"><el-icon><Download /></el-icon>{{ t('backupBtn') }}</el-button></div>
  </div>`,
};

// ---------- root ----------
const Root = {
  mixins: [mixin],
  components: { DashboardView, SuppliersView, AuthView, ListView, DetailView, AuditView, UsersView, SettingsView, AIView, PaymentsView, ProjectsView, ProjectArchiveView, PwRules },
  setup() {
    const epLocale = computed(() => store.lang === 'zh' ? ElementPlusLocaleZhCn : ElementPlusLocaleEn);
    function sync() {
      const r = parseHash(), old = store.route;
      if (r.name === 'detail' && old && old.name !== 'detail') { back.name = old.name; back.id = old.id; }
      store.route = r; window.scrollTo(0, 0);
    }
    window.addEventListener('hashchange', sync); sync();
    async function checkAuth() {
      try {
        const s = await api('/api/auth/state');
        if (s.user && !tabAlive() && !(await otherTabOpen())) {  // reopened after every page was closed
          await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
          s.user = null;
        }
        store.user = s.user; store.needsSetup = s.needs_setup; store.portalUrl = s.portal_url || '';
      }
      catch (e) { store.user = null; }
      store.authChecked = true;
    }
    onMounted(checkAuth);
    watch(() => store.user && store.user.id, id => markTabAlive(!!id));
    async function pollPending() {
      if (store.user && store.user.role === 'admin') {
        try { store.pendingCount = (await api('/api/users/pending/count')).count; } catch (e) {}
      }
    }
    watch(() => store.user && store.user.id, pollPending);
    const pendingTimer = setInterval(pollPending, 60000);
    // modules or permissions changed by an administrator take effect in open pages within a minute
    async function refreshMe() {
      if (!store.user) return;
      try { const st = await api('/api/auth/state'); if (st.user) store.user = st.user; } catch (e) {}
    }
    const meTimer = setInterval(refreshMe, 60000);
    onBeforeUnmount(() => { clearInterval(pendingTimer); clearInterval(meTimer); });
    function toggleLang() {
      store.lang = store.lang === 'zh' ? 'en' : 'zh';
      try { localStorage.setItem('cms_lang', store.lang); } catch (e) {}
      document.documentElement.lang = store.lang === 'zh' ? 'zh-CN' : 'en';
    }
    async function logout() { await api('/api/auth/logout', { method: 'POST' }); store.user = null; go('list'); }
    const pwDlg = ref(false); const pw = reactive({ old_password: '', new_password: '', again: '' });
    const forced = computed(() => !!(store.user && store.user.must_change_password));
    watch(forced, v => { if (v) pwDlg.value = true; }, { immediate: true });
    async function changePw() {
      if (pw.new_password !== pw.again) { ElMessage.error(t('pwMismatch')); return; }
      if (!pwOk(pw.new_password)) { ElMessage.error(t('pwRuleFail')); return; }
      try {
        await api('/api/auth/password', { method: 'POST', json: pw });
        pwDlg.value = false; Object.assign(pw, { old_password: '', new_password: '', again: '' });  // sign in again
        ElMessage.success(t('pwChangedRelogin')); store.user = null; go('list');
      }
      catch (e) { ElMessage.error(e.message); }
    }
    function onUserCmd(cmd) { if (cmd === 'logout') logout(); if (cmd === 'pw') pwDlg.value = true; if (cmd === 'lang') toggleLang(); }
    const active = computed(() => store.route.name === 'detail' ? 'list' : store.route.name === 'project' ? 'projects' : store.route.name);
    const allowed = computed(() => {
      const n = store.route.name;
      if ((n === 'users' || n === 'settings') && !can('admin')) return false;
      if (n === 'audit' && !(can('admin') && can('audit.view'))) return false;
      if (n === 'ai' && !can('ai.use')) return false;
      if (n === 'projects' && !can('module.projects')) return false;
      if (n === 'payments' && !can('module.payments')) return false;
      return true;
    });
    return { store, epLocale, toggleLang, active, go, onUserCmd, pwDlg, pw, changePw, allowed, forced };
  },
  template: `
  <el-config-provider :locale="epLocale">
    <template v-if="store.authChecked">
      <AuthView v-if="!store.user" />
      <div v-else class="shell" :class="{ 'shell-ai': store.route.name === 'ai' }">
        <aside class="nav">
          <a v-if="store.portalUrl" class="portal-link" :href="store.portalUrl" :title="t('portalTitle')"><el-icon><ArrowLeft /></el-icon><span>{{ t('portalBack') }}</span></a>
          <div class="brand"><div class="brand-mark" aria-hidden="true"></div>
            <div><div class="brand-name">{{ t('appName') }}</div><div class="brand-sub">SIPG Bayport</div></div></div>
          <el-menu :default-active="active" @select="k => go(k)" background-color="transparent" text-color="#C9D3DD" active-text-color="#ffffff" class="nav-menu">
            <el-menu-item index="dashboard"><el-icon><DataLine /></el-icon><span>{{ t('navDashboard') }}</span></el-menu-item>
            <el-menu-item index="list"><el-icon><Tickets /></el-icon><span>{{ t('navContracts') }}</span></el-menu-item>
            <el-menu-item v-if="can('module.projects')" index="projects"><el-icon><FolderOpened /></el-icon><span>{{ t('navProjects') }}</span></el-menu-item>
            <el-menu-item v-if="can('module.suppliers')" index="suppliers"><el-icon><Shop /></el-icon><span>{{ t('navSuppliers') }}</span></el-menu-item>
            <el-menu-item v-if="can('module.payments')" index="payments"><el-icon><Wallet /></el-icon><span>{{ t('navPayments') }}</span></el-menu-item>
            <el-menu-item v-if="can('ai.use')" index="ai"><el-icon><ChatDotRound /></el-icon><span>{{ t('navAI') }}</span></el-menu-item>
            <el-menu-item v-if="can('admin') && can('audit.view')" index="audit"><el-icon><Notebook /></el-icon><span>{{ t('navAudit') }}</span></el-menu-item>
            <el-menu-item v-if="can('admin')" index="users"><el-icon><User /></el-icon><span>{{ t('navUsers') }}</span>
              <el-badge v-if="store.pendingCount" :value="store.pendingCount" class="nav-badge" /></el-menu-item>
            <el-menu-item v-if="can('admin')" index="settings"><el-icon><Setting /></el-icon><span>{{ t('navSettings') }}</span></el-menu-item>
          </el-menu>
          <div class="nav-foot">
            <el-dropdown trigger="click" @command="onUserCmd" placement="top-start" class="w100">
              <button class="me" type="button">
                <span class="avatar">{{ (store.user.display_name || store.user.username).slice(0, 1).toUpperCase() }}</span>
                <span class="me-text"><span class="me-name">{{ store.user.display_name || store.user.username }}</span>
                  <span class="me-role">{{ t('r_' + store.user.role) }}</span></span>
                <el-icon class="me-more"><ArrowUp /></el-icon>
              </button>
              <template #dropdown><el-dropdown-menu>
                <el-dropdown-item command="pw">{{ t('changePw') }}</el-dropdown-item>
                <el-dropdown-item command="lang">{{ t('lang') }}</el-dropdown-item>
                <el-dropdown-item command="logout" divided>{{ t('logout') }}</el-dropdown-item>
              </el-dropdown-menu></template>
            </el-dropdown>
            <div class="foot-actions">
              <button type="button" @click="toggleLang"><el-icon><Switch /></el-icon>{{ t('lang') }}</button>
              <button type="button" @click="onUserCmd('logout')"><el-icon><SwitchButton /></el-icon>{{ t('logout') }}</button>
            </div>
          </div>
        </aside>
        <main class="main" :class="{ 'main-ai': store.route.name === 'ai' }">
          <template v-if="forced"></template>
          <template v-else-if="allowed">
            <ListView v-if="store.route.name === 'list'" :key="'l' + JSON.stringify(store.route.query)" />
            <DashboardView v-else-if="store.route.name === 'dashboard'" />
            <DetailView v-else-if="store.route.name === 'detail'" :id="store.route.id" :key="'d' + store.route.id + JSON.stringify(store.route.query)" />
            <AuditView v-else-if="store.route.name === 'audit'" />
            <PaymentsView v-else-if="store.route.name === 'payments'" :key="'pay' + (store.route.query.project || '')" />
            <ProjectsView v-else-if="store.route.name === 'projects'" />
            <SuppliersView v-else-if="store.route.name === 'suppliers'" />
            <ProjectArchiveView v-else-if="store.route.name === 'project'" :id="store.route.id" :key="'p' + store.route.id" />
            <AIView v-else-if="store.route.name === 'ai'" :id="store.route.id" />
            <UsersView v-else-if="store.route.name === 'users'" />
            <SettingsView v-else-if="store.route.name === 'settings'" />
          </template>
          <el-result v-else icon="warning" :title="'403'" />
        </main>
        <el-dialog v-model="pwDlg" :title="t('changePw')" width="440px" :show-close="!forced" :close-on-click-modal="!forced" :close-on-press-escape="!forced">
          <el-alert v-if="forced" type="warning" :closable="false" show-icon :title="t('mustChangePw')" class="mb-s" />
          <el-form label-position="top">
            <el-form-item :label="t('oldPw')"><el-input v-model="pw.old_password" type="password" show-password /></el-form-item>
            <el-form-item :label="t('newPw')"><el-input v-model="pw.new_password" type="password" show-password /><PwRules :pw="pw.new_password" /></el-form-item>
            <el-form-item :label="t('passwordAgain')"><el-input v-model="pw.again" type="password" show-password @keyup.enter="changePw" /></el-form-item>
          </el-form>
          <template #footer><el-button v-if="!forced" @click="pwDlg = false">{{ t('cancel') }}</el-button>
            <el-button v-else @click="onUserCmd('logout')">{{ t('logout') }}</el-button>
            <el-button type="primary" @click="changePw">{{ t('save') }}</el-button></template>
        </el-dialog>
      </div>
    </template>
  </el-config-provider>`,
};

const app = createApp(Root);
app.use(ElementPlus);
for (const [name, comp] of Object.entries(ElementPlusIconsVue)) app.component(name, comp);
app.mount('#app');
