/* TIM Management Tool — data model: enums, defaults, normalisation, validation. */
(function (root, factory) {
  const util = (typeof module === 'object' && module.exports) ? require('./util.js') : root.TIM.util;
  const mod = factory(util);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else { root.TIM = root.TIM || {}; root.TIM.schema = mod; }
})(typeof self !== 'undefined' ? self : this, function (util) {
  'use strict';

  const SCHEMA_ID = 'tim-db';
  // 2: db.contacts (聯絡人) + project.preps (備料). 3: db.released (已發行 TIM kept after no project uses it).
  // A tool older than the file opens it read-only and never writes, so a browser still running the previous
  // version cannot drop the records it does not know.
  const SCHEMA_VERSION = 3;

  const STAGES = ['Proto', 'EVT', 'DVT', 'PVT', 'MP'];

  const PRODUCT_TYPES = [
    { v: 'sub6', label: 'Sub-6' },
    { v: 'mmwave', label: 'mmWave' },
  ];

  /** Location sets offered for new projects (Settings default and the 新增專案 dialog). */
  const LOCATION_PRESETS = [
    { v: 'both', label: 'Bottom Case + Top Case', names: ['Bottom Case', 'Top Case'] },
    { v: 'bottom', label: 'Bottom Case', names: ['Bottom Case'] },
    { v: 'top', label: 'Top Case', names: ['Top Case'] },
  ];
  /** Preset key for a list of names, or '' when it is not one of the presets. */
  function locationPresetOf(names) {
    const k = (names || []).join('|');
    const f = LOCATION_PRESETS.find(x => x.names.join('|') === k);
    return f ? f.v : '';
  }

  const PROJECT_STATUS = [
    { v: 'active', label: '進行中' },
    { v: 'on_hold', label: '暫停' },
    { v: 'closed', label: '結案' },
  ];

  const ITEM_STATUS = [
    { v: 'draft', label: '草稿' },
    { v: 'review', label: '審查中' },
    { v: 'released', label: '已發行' },
    { v: 'obsolete', label: '停用' },
  ];

  /** "Used On" categories. Colours follow the Thermal Test Report Builder (RF blue, DIGI green, PWR orange). */
  const CATEGORIES = [
    { v: 'RF', label: 'RF', color: '#2563EB' },
    { v: 'DIGI', label: 'DIGI', color: '#16A34A' },
    { v: 'PWR', label: 'PWR', color: '#EA580C' },
    { v: 'DDR', label: 'DDR', color: '#0891B2' },
    { v: 'OPT', label: 'OPT', color: '#9333EA' },
    { v: 'Other', label: 'Other', color: '#64748B' },
  ];
  const CATEGORY_ALIASES = {
    RF: 'RF', 'R.F': 'RF', RADIO: 'RF',
    DIGI: 'DIGI', DIGITAL: 'DIGI', DIG: 'DIGI', DGT: 'DIGI', BB: 'DIGI', BASEBAND: 'DIGI',
    PWR: 'PWR', POWER: 'PWR', PSU: 'PWR', DCDC: 'PWR', 'DC-DC': 'PWR',
    DDR: 'DDR', MEM: 'DDR', MEMORY: 'DDR', DRAM: 'DDR',
    OPT: 'OPT', OPTIC: 'OPT', OPTICAL: 'OPT', SFP: 'OPT', OPTICS: 'OPT',
    OTHER: 'Other', OTHERS: 'Other',
  };

  /**
   * TIM forms: "sheet" items have L×W×T; "dispense" items have an amount + bond line.
   * parts: dispensed materials that come as one-part or two-part (A/B) products — the material
   * library asks which (劑型) only for these.
   */
  const TIM_TYPES = [
    { v: 'pad', label: 'Thermal Pad', zh: '導熱墊片', form: 'sheet' },
    { v: 'absorber', label: 'Absorber Pad', zh: '吸波導熱墊', form: 'sheet' },
    { v: 'gap_filler', label: 'Gap Filler', zh: '點膠導熱填隙', form: 'dispense', parts: true },
    { v: 'gel', label: 'Thermal Gel', zh: '導熱凝膠', form: 'dispense' },
    { v: 'putty', label: 'Thermal Putty', zh: '導熱泥', form: 'dispense', parts: true },
    { v: 'grease', label: 'Thermal Grease', zh: '導熱膏', form: 'dispense' },
    { v: 'pcm', label: 'Phase Change', zh: '相變化材料', form: 'sheet' },
    { v: 'graphite', label: 'Graphite Sheet', zh: '石墨片', form: 'sheet' },
    { v: 'tape', label: 'Thermal Tape', zh: '導熱膠帶', form: 'sheet' },
    { v: 'other', label: 'Other', zh: '其他', form: 'sheet' },
  ];

  const SOURCE_STATUS = [
    { v: 'unknown', label: '待確認' },
    { v: 'candidate', label: '候選' },
    { v: 'sample', label: '送樣' },
    { v: 'testing', label: '驗證中' },
    { v: 'qualified', label: '已承認' },
    { v: 'rejected', label: '不採用' },
  ];

  const AVL_STATUS = [
    { v: 'approved', label: '已承認' },
    { v: 'qualifying', label: '承認中' },
    { v: 'not_approved', label: '未承認' },
    { v: 'eol', label: 'EOL' },
  ];

  /** 劑型 of a Gap Filler / Thermal Putty material. */
  const PARTS = [
    { v: 'one_part', label: '單劑型（1-part）', short: '單劑' },
    { v: 'two_part', label: '雙劑型（2-part）', short: '雙劑' },
  ];

  /**
   * Units of a component's allowable load (耐壓). Pressure units convert straight to psi; force units are
   * spread over the contact area (min(pad, component top)) first.
   */
  const P_UNITS = [
    { v: 'psi', kind: 'pressure', toPsi: 1 },
    { v: 'kPa', kind: 'pressure', toPsi: 1 / 6.894757 },
    { v: 'MPa', kind: 'pressure', toPsi: 145.0377 },
    { v: 'kgf/cm²', kind: 'pressure', toPsi: 14.22334 },
    { v: 'N', kind: 'force', toN: 1 },
    { v: 'kgf', kind: 'force', toN: 9.80665 },
    { v: 'lbf', kind: 'force', toN: 4.448222 },
  ];

  /**
   * 受壓類型 of a covered component: whether its allowable load (耐壓) is checked. Solder balls creep under a
   * sustained load, a bare die cracks, a cavity / lid / shield deforms → checked; E-PAD / QFN / LGA / leaded parts
   * spread the load over a low, wide joint → the pressure is shown but not judged. '' (未指定) = checked when 耐壓 is filled.
   */
  const LOAD_TYPES = [
    { v: 'bga', label: 'BGA / CSP（錫球）', short: 'BGA', check: true, why: '錫球長時間受壓會潛變（creep），加上溫度循環易疲勞' },
    { v: 'bare_die', label: '裸晶 / 無蓋 flip-chip', short: '裸晶', check: true, why: 'die 直接受壓，可能裂開或崩角' },
    { v: 'cavity', label: '空腔 / 有蓋 / 遮蔽罩', short: '空腔/有蓋', check: true, why: 'air-cavity、SAW / BAW、晶振、遮蔽罩模組的蓋子可能被壓變形' },
    { v: 'epad', label: 'E-PAD / QFN / LGA / 引腳', short: 'E-PAD', check: false, why: '焊點低而寬，負載由本體與大面積焊墊分散；壓力只顯示、不判定' },
  ];
  const loadType = v => LOAD_TYPES.find(x => x.v === v) || null;

  const K_METHODS = ['ASTM D5470', 'ISO 22007-2 (Hot Disk)', 'ASTM E1461 (Laser Flash)', 'Other / 未註明'];
  const HARDNESS_SCALES = ['Shore 00', 'Shore A', 'Shore C', 'Asker C'];
  const SILICONE = [
    { v: 'silicone', label: '矽系' },
    { v: 'low_volatile', label: '低揮發矽' },
    { v: 'silicone_free', label: '非矽系' },
  ];
  const UL94 = ['V-0', 'V-1', 'V-2', 'HB', 'N/A'];
  const CURRENCIES = ['USD', 'TWD', 'CNY', 'JPY', 'EUR'];
  const VALIDATION_RESULT = [
    { v: 'ok', label: 'OK' },
    { v: 'ng', label: 'NG' },
  ];
  const CHANGE_KINDS = [
    { v: 'edit', label: '修改' },
    { v: 'add', label: '新增' },
    { v: 'remove', label: '刪除' },
    { v: 'manual', label: '手動紀錄' },
    { v: 'ecn', label: 'ECN' },
    { v: 'baseline', label: '基準' },
    { v: 'import', label: '匯入' },
  ];

  /** Item palette for placement map pads. Red is deliberately excluded (reserved for errors). */
  const ITEM_COLORS = [
    '#2FA84F', '#2D8CFF', '#F28C28', '#8E5BD9', '#13A8A8', '#C99A00',
    '#D9469E', '#6E8B1E', '#3F51B5', '#A0522D', '#00ACC1', '#B0761E',
  ];
  /** Location colours; the first two match the existing Excel (green bottom case, light orange top case). */
  const LOCATION_COLORS = ['#00B050', '#FFD966', '#9DC3E6', '#C9A0DC', '#8FD3C8', '#BFBFBF'];

  // Records merged one by one when several people save the shared database (merge.js / store.js / sync.js).
  const RECORD_KINDS = ['projects', 'materials', 'contacts', 'released'];
  const DELETED_KEY = { projects: 'deletedProjects', materials: 'deletedMaterials', contacts: 'deletedContacts', released: 'deletedReleased' };
  const RECORD_PREFIX = { projects: 'prj', materials: 'mat', contacts: 'org', released: 'rel' };
  const RECORD_NAME_KEY = { projects: 'name', materials: 'model', contacts: 'name', released: 'pn' };   // gets the "(衝突副本 …)" suffix

  // TIM 備料 (project.preps): need-date modes; contacts (db.contacts) are factories / suppliers shared by all projects
  const PREP_NEED_MODES = [
    { v: 'date', label: '指定日期' }, { v: 'days', label: '幾天內' }, { v: 'asap', label: '越快越好' }, { v: 'proc', label: '依流程' },
  ];
  const PREP_DAYS = [3, 5, 7, 14, 30];
  const ORG_KINDS = [{ v: 'factory', label: '工廠' }, { v: 'supplier', label: '供應商' }];

  const DEFAULT_SETTINGS = {
    default_locations: ['Bottom Case', 'Top Case'],
    prep_purposes: ['EVT 組裝', 'DVT 組裝', 'PVT 組裝', '熱測試樣品', '重工'],   // 備料「用途」choices
    prep_proc: '依對方作業流程',                                                  // 需求日期「依流程」wording
    prep_cols: null,                                                               // 備料預設欄位 (null = built-in default)
    // Minimum compression (contact) by TIM type when the item has no manual value. Over-compression is judged
    // by pressure (material pressure–deflection curve vs the component's allowable load), not by a % limit.
    generic_comp: { pad: { min: 10 }, absorber: { min: 10 }, pcm: null, graphite: null, tape: null, other: null },
    pressure_warn_pct: 80, // % of a component's allowable pressure → Warning (above 100 % → Fail)
    currency: 'USD',
  };

  /** Human labels for item fields (change log, diff, export). */
  const FIELD_LABELS = {
    item_no: 'Item', location_id: 'Location', used_on: 'Used On', status: '狀態',
    material_id: '材料連結', vendor: 'Vendor', model: 'Model', tim_type: '型態',
    size: 'Size', 'size.l': 'L', 'size.w': 'W', 'size.t': 'T', shape_note: '外形備註',
    dispense: '點膠量', qty: "Q'ty", delta_pn: 'Delta P/N', vendor_pn: 'Vendor P/N',
    fabricator: '裁切加工廠', drawing_no: '裁切圖號', covered: '覆蓋元件',
    gap: '設計間隙', comp_override: '最小壓縮率', sources: '2nd source',
    gap_design: '設計間距', 'gap_design.nom': '設計間距 nom', 'gap_design.plus': '間距公差 +', 'gap_design.minus': '間距公差 −', gap_manual: '間隙手動輸入', gap_flat: '間距基準',
    sourcing_note: '供應策略', price: '單價', moq: 'MOQ', lead_time_wk: '交期 (週)',
    validation: '驗證', note: '備註', links: '連結', color: '標註顏色',
    'gap.nom': '間隙 nom', 'gap.min': '間隙 min', 'gap.max': '間隙 max',
    'price.unit': '單價', 'price.currency': '幣別',
    'dispense.amount': '點膠量', 'dispense.unit': '點膠量單位', 'dispense.blt': 'BLT',
    'validation.coverage_pct': '壓痕覆蓋率', 'validation.result': '驗證判定', 'validation.date': '驗證日期',
    'validation.note': '驗證備註', 'validation.image_id': '驗證照片',
    status_p: '專案狀態',
    // project fields
    name: '案名', code: '專案代碼', product_type: '產品類型', customer: '客戶', stage: 'Stage',
    owner: '熱流負責人', me_owner: '機構負責人', description: '備註', locations: 'Location',
  };

  function labelOf(list, v) {
    const f = list.find(x => x.v === v);
    return f ? f.label : (v || '');
  }

  /** "Sub-6" / "mmWave" / "" */
  function productTypeLabel(v) { const f = PRODUCT_TYPES.find(x => x.v === v); return f ? f.label : ''; }
  /** "code · type · customer" line shown under project names. */
  function projectSubline(p) { return [p.code, productTypeLabel(p.product_type), p.customer].filter(Boolean).join(' · '); }

  function timType(v) { return TIM_TYPES.find(t => t.v === v) || TIM_TYPES[0]; }
  function isDispense(v) { return timType(v).form === 'dispense'; }
  /** Does this TIM type have a 劑型 (one-part / two-part)? */
  function hasParts(v) { return !!timType(v).parts; }
  /** "Gap Filler · 雙劑" — the type of a material with its 劑型 when set. */
  function materialTypeText(m) {
    const t = timType(m && m.tim_type);
    const p = t.parts && PARTS.find(x => x.v === m.parts);
    return p ? t.label + ' · ' + p.short : t.label;
  }
  function categoryColor(v) {
    const c = CATEGORIES.find(x => x.v === v);
    return c ? c.color : '#64748B';
  }
  function normalizeCategory(s) {
    const k = util.toHalfWidth(String(s || '')).trim().toUpperCase().replace(/\s+/g, '');
    if (!k) return null;
    return CATEGORY_ALIASES[k] || CATEGORY_ALIASES[k.replace(/[^A-Z0-9-]/g, '')] || String(s).trim();
  }

  // ───────────────────────── factories ─────────────────────────

  function newDb() {
    return {
      schema: SCHEMA_ID, schema_version: SCHEMA_VERSION, rev: 0, updated_at: util.nowIso(),
      projects: {}, materials: {}, contacts: {}, released: {}, images: {}, settings: util.clone(DEFAULT_SETTINGS),
    };
  }

  /** A factory / supplier with its people (shared by all projects). */
  function newContactOrg(fields) {
    const now = util.nowIso();
    return Object.assign({
      id: util.uid('org'), rev: 0, created_at: now, updated_at: now,
      kind: 'supplier', name: '', brands: [], is_default: false, people: [], note: '',
    }, fields || {});
  }
  /** role: 'to' (收件者) | 'cc' (副本) — preselected in 備料 emails; 'pm' — the organisation's PM, listed but not sent by default. */
  const CONTACT_ROLES = [{ v: 'to', label: '收件者' }, { v: 'cc', label: '副本' }, { v: 'pm', label: 'PM' }];
  function newContactPerson(fields) {
    return Object.assign({ id: util.uid('per'), name: '', title: '', email: '', phone: '', role: 'to' }, fields || {});
  }
  /**
   * A 備料單 of a project. lines: { [item id]: { off, src: '' (auto) | 'factory' | 'supplier', org: organisation id (a choice) } };
   * route: { 'factory' | 's:<BRAND>': organisation id } — another organisation than the default one;
   * pick: { [organisation id]: { to: [emails], cc: [emails] } } — recipients changed from the contacts' defaults;
   * mailed: emails generated (frozen content, prep.compose), newest last.
   */
  function newPrep(fields) {
    const now = util.nowIso();
    return Object.assign({
      id: util.uid('prp'), no: '', created_at: now, created_by: '', updated_at: now,
      status: 'draft', sets: 1, purpose: '', need: { mode: 'days', days: 7, date: '' },
      cols: null, lines: {}, route: {}, pick: {}, mailed: [],
    }, fields || {});
  }

  function newLocation(name, idx) {
    return { id: util.uid('loc'), name: name || 'Location', color: LOCATION_COLORS[(idx || 0) % LOCATION_COLORS.length] };
  }

  function newProject(fields, user, settings) {
    const now = util.nowIso();
    const locNames = (settings && settings.default_locations && settings.default_locations.length)
      ? settings.default_locations : DEFAULT_SETTINGS.default_locations;
    const p = {
      id: util.uid('prj'), rev: 0, created_at: now, updated_at: now,
      created_by: user || '', updated_by: user || '',
      name: '', code: '', product_type: '', customer: '', stage: 'EVT', status: 'active',
      owner: user || '', me_owner: '', description: '',
      locations: locNames.map((n, i) => newLocation(n, i)),
      items: [], views: [], changelog: [], baselines: [],
    };
    return Object.assign(p, fields || {});
  }

  function newItem(fields) {
    const it = {
      id: util.uid('itm'), item_no: '', location_id: null, used_on: [], status: 'draft',
      material_id: null, vendor: '', model: '', tim_type: 'pad',
      size: { l: null, w: null, t: null }, shape_note: '',
      dispense: { amount: null, unit: 'g', blt: null },
      qty: null, delta_pn: '', vendor_pn: '', fabricator: '', drawing_no: '',
      covered: [], gap: { nom: null, min: null, max: null }, comp_override: null,
      // 設計間距: heat-sink pedestal → component top at the component's nominal height (the gap given to ME),
      // ± mechanical tolerance. With it the gap is derived per component, adding the component height
      // tolerance (covered[].h_*), unless gap_manual. Several components: each sits under its own pedestal at
      // this gap, unless gap_flat (one flat pedestal over all of them: the gap is for the tallest, the shorter
      // ones add the height difference).
      gap_design: { nom: null, plus: null, minus: null }, gap_manual: false, gap_flat: false,
      sources: [], sourcing_note: '',
      price: { unit: null, currency: '' }, moq: null, lead_time_wk: null,
      validation: { coverage_pct: null, result: '', date: '', note: '', image_id: null },
      note: '', links: [], color: null,
    };
    return Object.assign(it, fields || {});
  }

  // power_w / top_pct of earlier databases (used by the removed thermal estimate) are kept as stored, not shown.
  function newCovered(fields) {
    return Object.assign({ id: util.uid('cov'), part: '', refdes: '', qty: 1, cat: '', pkg_l: null, pkg_w: null,
      h_min: null, h_nom: null, h_max: null,   // component height (package drawing min / nom / max), mm
      p_allow: null, p_unit: 'psi',            // allowable load on the component top (pressure or force, see P_UNITS)
      load_type: '',                           // 受壓類型 (LOAD_TYPES): '' = 未指定 → checked when p_allow is filled
      note: '' }, fields || {});
  }

  function newSource(fields) {
    return Object.assign({ id: util.uid('src'), vendor: '', model: '', mpn: '', delta_pn: '', status: 'unknown', note: '' }, fields || {});
  }

  function newMaterial(fields) {
    const now = util.nowIso();
    const m = {
      id: util.uid('mat'), rev: 0, created_at: now, updated_at: now,
      vendor: '', model: '', tim_type: 'pad', parts: '',   // parts: 劑型, Gap Filler / Thermal Putty only
      k: null, k_method: '', impedance: null, impedance_cond: '',
      hardness: null, hardness_scale: 'Shore 00', density: null, color: '',
      temp_min: null, temp_max: null,
      dielectric_kv_mm: null, volume_resistivity: '', dk: null, dk_freq: '', absorber_freq: '',
      ul94: '', silicone: '', outgassing: '',
      comp_rec_min: null, comp_rec_max: null, thickness_options: '',
      thickness_tol_pct: null,   // ± % (sheet materials): the pressure check uses the thickest pad
      shelf_life_months: null, storage: '',
      rohs: null, reach: null, halogen_free: null,
      datasheet_url: '', datasheet_rev: '',   // legacy (link field removed; shown read-only when set)
      datasheets: [],        // uploaded files: [{ path (below the Datasheets folder), name, size, at, by }], newest first
      price_ref: '', moq: null, lead_time_wk: null,
      // Deflection vs pressure (規格書曲線): one curve per thickness, points [pressure psi, deflection %]
      pressure_curves: [], curve_note: '',
      avl_status: 'approved', note: '',
    };
    return Object.assign(m, fields || {});
  }

  function newView(fields) {
    return Object.assign({
      id: util.uid('view'), name: '', location_id: null, image_id: null, img_w: 0, img_h: 0,
      calib: null,
      style: { label_inside: true, leader_color: '#FACC15', fill_opacity: 0.85, font_scale: 1, show_scale: true },
      shapes: [], callouts: [],
    }, fields || {});
  }

  function newShape(fields) {
    return Object.assign({ id: util.uid('shp'), item_id: null, cx: 0.5, cy: 0.5, w: 0.05, h: 0.05, rot: 0, size_mode: 'item', ref: '', note: '' }, fields || {});
  }

  function newCallout(fields) {
    return Object.assign({ id: util.uid('cal'), item_id: null, x: 0.5, y: 0.5, targets: null, text: '' }, fields || {});
  }

  // ───────────────────────── normalisation ─────────────────────────

  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const numOrNull = v => util.num(v);
  const str = v => (v === null || v === undefined) ? '' : String(v);

  /** Nominal height of a covered component (h_nom, else the middle of min / max, else either); null if none. */
  function nominalHeight(c) {
    const n = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const lo = n(c.h_min), mid = n(c.h_nom), hi = n(c.h_max);
    if (mid !== null) return mid;
    if (lo !== null && hi !== null) return Math.round((lo + hi) / 2 * 1e4) / 1e4;
    return lo !== null ? lo : hi;
  }

  function normalizeItem(it) {
    const d = newItem({ id: it && it.id ? it.id : undefined });
    const o = Object.assign(d, isObj(it) ? it : {});
    if (!o.id) o.id = util.uid('itm');
    o.item_no = str(o.item_no);
    o.used_on = Array.isArray(o.used_on) ? o.used_on.filter(Boolean).map(String) : (o.used_on ? [String(o.used_on)] : []);
    o.size = Object.assign({ l: null, w: null, t: null }, isObj(o.size) ? o.size : {});
    ['l', 'w', 't'].forEach(k => { o.size[k] = numOrNull(o.size[k]); });
    o.dispense = Object.assign({ amount: null, unit: 'g', blt: null }, isObj(o.dispense) ? o.dispense : {});
    o.dispense.amount = numOrNull(o.dispense.amount); o.dispense.blt = numOrNull(o.dispense.blt);
    o.qty = numOrNull(o.qty);
    o.covered = (Array.isArray(o.covered) ? o.covered : []).map(c => {
      const n = newCovered(isObj(c) ? c : {});
      n.qty = numOrNull(n.qty);
      n.pkg_l = numOrNull(n.pkg_l); n.pkg_w = numOrNull(n.pkg_w);
      n.h_min = numOrNull(n.h_min); n.h_nom = numOrNull(n.h_nom); n.h_max = numOrNull(n.h_max);
      n.p_allow = numOrNull(n.p_allow);
      if (!P_UNITS.some(u => u.v === n.p_unit)) n.p_unit = 'psi';
      if (!loadType(n.load_type)) n.load_type = '';
      n.part = str(n.part); n.refdes = str(n.refdes);
      return n;
    });
    o.gap = Object.assign({ nom: null, min: null, max: null }, isObj(o.gap) ? o.gap : {});
    ['nom', 'min', 'max'].forEach(k => { o.gap[k] = numOrNull(o.gap[k]); });
    o.gap_design = Object.assign({ nom: null, plus: null, minus: null }, isObj(o.gap_design) ? o.gap_design : {});
    ['nom', 'plus', 'minus'].forEach(k => { o.gap_design[k] = numOrNull(o.gap_design[k]); });
    // earlier format: mech = PCB → pedestal height. Same gaps as 設計間距 = height − tallest component (nom).
    if (isObj(o.mech)) {
      const H = numOrNull(o.mech.nom);
      const ref = o.covered.map(nominalHeight).filter(v => v !== null);
      if (H !== null && o.gap_design.nom === null && ref.length) {
        o.gap_design = { nom: Math.round((H - Math.max.apply(null, ref)) * 1e4) / 1e4, plus: numOrNull(o.mech.plus), minus: numOrNull(o.mech.minus) };
        o.gap_flat = true;   // one pedestal height for every component
      }
    }
    delete o.mech;
    o.gap_manual = o.gap_manual === true;
    o.gap_flat = o.gap_flat === true;
    if (o.comp_override && isObj(o.comp_override)) {
      o.comp_override = { min: numOrNull(o.comp_override.min), max: numOrNull(o.comp_override.max) };
    } else o.comp_override = null;
    o.sources = (Array.isArray(o.sources) ? o.sources : []).map(s => newSource(isObj(s) ? s : {}));
    o.price = Object.assign({ unit: null, currency: '' }, isObj(o.price) ? o.price : {});
    o.price.unit = numOrNull(o.price.unit);
    o.validation = Object.assign({ coverage_pct: null, result: '', date: '', note: '', image_id: null }, isObj(o.validation) ? o.validation : {});
    o.validation.coverage_pct = numOrNull(o.validation.coverage_pct);
    o.links = Array.isArray(o.links) ? o.links.filter(isObj) : [];
    if (!TIM_TYPES.some(t => t.v === o.tim_type)) o.tim_type = 'pad';
    if (!ITEM_STATUS.some(s => s.v === o.status)) o.status = 'draft';
    return o;
  }

  function normalizeView(v) {
    const o = Object.assign(newView({ id: v && v.id ? v.id : undefined }), isObj(v) ? v : {});
    o.style = Object.assign(newView().style, isObj(o.style) ? o.style : {});
    o.shapes = (Array.isArray(o.shapes) ? o.shapes : []).map(s => newShape(isObj(s) ? s : {}));
    o.callouts = (Array.isArray(o.callouts) ? o.callouts : []).map(c => newCallout(isObj(c) ? c : {}));
    if (o.calib && !(isObj(o.calib) && Number.isFinite(o.calib.mm) && o.calib.mm > 0)) o.calib = null;
    return o;
  }

  function normalizeProject(p) {
    const o = Object.assign(newProject({ id: p && p.id ? p.id : undefined }), isObj(p) ? p : {});
    if (!o.id) o.id = util.uid('prj');
    o.rev = Number.isFinite(o.rev) ? o.rev : 0;
    if (!PRODUCT_TYPES.some(t => t.v === o.product_type)) o.product_type = '';
    o.locations = (Array.isArray(o.locations) ? o.locations : []).filter(isObj).map((l, i) =>
      Object.assign(newLocation('', i), l, { id: l.id || util.uid('loc') }));
    o.items = (Array.isArray(o.items) ? o.items : []).map(normalizeItem);
    // Every item must point at an existing location.
    if (o.items.some(it => !o.locations.find(l => l.id === it.location_id))) {
      if (!o.locations.length) o.locations.push(newLocation('Location', 0));
      o.items.forEach(it => { if (!o.locations.find(l => l.id === it.location_id)) it.location_id = o.locations[0].id; });
    }
    o.views = (Array.isArray(o.views) ? o.views : []).map(normalizeView);
    o.changelog = Array.isArray(o.changelog) ? o.changelog.filter(isObj) : [];
    o.baselines = Array.isArray(o.baselines) ? o.baselines.filter(isObj) : [];
    o.preps = (Array.isArray(o.preps) ? o.preps : []).filter(isObj).map(normalizePrep);
    if (!STAGES.includes(o.stage)) o.stage = o.stage || 'EVT';
    return o;
  }

  function normalizePrep(x) {
    const o = Object.assign(newPrep(), x);
    if (!o.id) o.id = util.uid('prp');
    o.status = o.status === 'mailed' ? 'mailed' : 'draft';
    o.sets = Number.isFinite(o.sets) && o.sets > 0 ? Math.round(o.sets) : 1;
    o.purpose = str(o.purpose);
    o.need = Object.assign({ mode: 'days', days: 7, date: '' }, isObj(o.need) ? o.need : {});
    if (!PREP_NEED_MODES.some(m => m.v === o.need.mode)) o.need.mode = 'days';
    o.cols = Array.isArray(o.cols) ? o.cols.filter(k => typeof k === 'string') : null;
    o.lines = isObj(o.lines) ? o.lines : {};
    o.route = isObj(o.route) ? o.route : {};
    o.pick = isObj(o.pick) ? o.pick : {};
    o.mailed = Array.isArray(o.mailed) ? o.mailed.filter(isObj) : [];
    return o;
  }

  function normalizeContactOrg(x) {
    const o = Object.assign(newContactOrg(), isObj(x) ? x : {});
    if (!o.id) o.id = util.uid('org');
    o.rev = Number.isFinite(o.rev) ? o.rev : 0;
    o.kind = o.kind === 'factory' ? 'factory' : 'supplier';
    o.name = str(o.name);
    o.brands = (Array.isArray(o.brands) ? o.brands : []).map(str).filter(Boolean);
    o.is_default = o.kind === 'factory' && !!o.is_default;
    o.people = (Array.isArray(o.people) ? o.people : []).filter(isObj).map(p => {
      const q = Object.assign(newContactPerson(), p);
      if (!q.id) q.id = util.uid('per');
      q.name = str(q.name); q.title = str(q.title); q.email = str(q.email).trim(); q.phone = str(q.phone).trim();
      q.role = CONTACT_ROLES.some(r => r.v === q.role) ? q.role : 'to';
      return q;
    });
    o.note = str(o.note);
    return o;
  }

  /**
   * 已發行 TIM archive (db.released): a Delta P/N no project uses any more, as it last was (released.js).
   * item: the part's own attributes (material link, vendor / model / type, size / dispense, Vendor P/N, 2nd source,
   * price…); k: the linked material's k then; uses: where it was used last.
   */
  function normalizeReleased(x) {
    const o = Object.assign({ id: util.uid('rel'), rev: 0, created_at: '', updated_at: '', pn: '', item: {}, k: null, uses: [], archived_by: '' }, isObj(x) ? x : {});
    if (!o.id) o.id = util.uid('rel');
    o.rev = Number.isFinite(o.rev) ? o.rev : 0;
    o.pn = str(o.pn).trim();
    o.item = isObj(o.item) ? o.item : {};
    o.k = numOrNull(o.k);
    o.uses = (Array.isArray(o.uses) ? o.uses : []).filter(isObj);
    o.archived_by = str(o.archived_by);
    return o;
  }

  function normalizeMaterial(m) {
    const o = Object.assign(newMaterial({ id: m && m.id ? m.id : undefined }), isObj(m) ? m : {});
    ['k', 'impedance', 'hardness', 'density', 'temp_min', 'temp_max', 'dielectric_kv_mm', 'dk',
      'comp_rec_min', 'comp_rec_max', 'thickness_tol_pct', 'shelf_life_months', 'moq', 'lead_time_wk'].forEach(k => { o[k] = numOrNull(o[k]); });
    if (!TIM_TYPES.some(t => t.v === o.tim_type)) o.tim_type = 'pad';
    if (!hasParts(o.tim_type) || !PARTS.some(x => x.v === o.parts)) o.parts = '';
    o.pressure_curves = normalizeCurves(o.pressure_curves);
    o.curve_note = str(o.curve_note);
    o.datasheets = Array.isArray(o.datasheets) ? o.datasheets.filter(d => isObj(d) && typeof d.path === 'string' && d.path)
      .map(d => ({ path: d.path, name: String(d.name || d.path.split('/').pop()), size: numOrNull(d.size), at: d.at || '', by: d.by || '' })) : [];
    o.rev = Number.isFinite(o.rev) ? o.rev : 0;
    return o;
  }

  /** Pressure curves → [{ t (mm), points: [[psi, %], …] sorted by pressure }], invalid entries dropped. */
  function normalizeCurves(list) {
    return (Array.isArray(list) ? list : []).filter(isObj).map(c => ({
      t: numOrNull(c.t),
      points: (Array.isArray(c.points) ? c.points : []).filter(Array.isArray)
        .map(p => [numOrNull(p[0]), numOrNull(p[1])]).filter(p => p[0] !== null && p[1] !== null && p[0] >= 0)
        .sort((a, b) => a[0] - b[0]),
    })).filter(c => c.t !== null && c.t > 0 && c.points.length);
  }

  /** Validate an object loaded from disk. Never "repairs" a foreign file into an empty skeleton. */
  function validateDb(obj) {
    if (!isObj(obj)) return { ok: false, error: '檔案內容不是 JSON 物件' };
    if (obj.schema !== SCHEMA_ID) {
      if (obj.thermal_reports) return { ok: false, error: '這是 Thermal Test Report Builder 的資料庫，不是 TIM 資料庫' };
      return { ok: false, error: '不是 TIM 資料庫檔案（缺少 schema: "tim-db"）' };
    }
    if (!Number.isFinite(obj.schema_version) || obj.schema_version > SCHEMA_VERSION) {
      return { ok: false, error: '資料庫版本 ' + obj.schema_version + ' 比此工具新，請更新工具後再開啟' };
    }
    if (!isObj(obj.projects) || !isObj(obj.materials)) return { ok: false, error: '資料庫結構不完整（projects / materials）' };
    return { ok: true };
  }

  /** Fill defaults / migrate an already-validated DB in place and return it. */
  function normalizeDb(db) {
    db.rev = Number.isFinite(db.rev) ? db.rev : 0;
    db.images = isObj(db.images) ? db.images : {};
    db.settings = Object.assign(util.clone(DEFAULT_SETTINGS), isObj(db.settings) ? db.settings : {});
    db.settings.generic_comp = Object.assign(util.clone(DEFAULT_SETTINGS.generic_comp), isObj(db.settings.generic_comp) ? db.settings.generic_comp : {});
    Object.keys(db.projects).forEach(id => { db.projects[id] = normalizeProject(Object.assign({}, db.projects[id], { id })); });
    Object.keys(db.materials).forEach(id => { db.materials[id] = normalizeMaterial(Object.assign({}, db.materials[id], { id })); });
    db.contacts = isObj(db.contacts) ? db.contacts : {};
    Object.keys(db.contacts).forEach(id => { db.contacts[id] = normalizeContactOrg(Object.assign({}, db.contacts[id], { id })); });
    db.released = isObj(db.released) ? db.released : {};
    Object.keys(db.released).forEach(id => { db.released[id] = normalizeReleased(Object.assign({}, db.released[id], { id })); });
    db.schema_version = SCHEMA_VERSION;
    return db;
  }

  /** All image ids referenced by a project (views + validation photos). */
  function projectImageIds(p) {
    const ids = [];
    (p.views || []).forEach(v => { if (v.image_id) ids.push(v.image_id); });
    (p.items || []).forEach(it => { if (it.validation && it.validation.image_id) ids.push(it.validation.image_id); });
    return ids;
  }

  return {
    SCHEMA_ID, SCHEMA_VERSION, STAGES, PRODUCT_TYPES, LOCATION_PRESETS, locationPresetOf, PROJECT_STATUS, ITEM_STATUS, CATEGORIES, TIM_TYPES,
    SOURCE_STATUS, AVL_STATUS, PARTS, P_UNITS, LOAD_TYPES, loadType, K_METHODS, HARDNESS_SCALES, SILICONE, UL94, CURRENCIES,
    VALIDATION_RESULT, CHANGE_KINDS, ITEM_COLORS, LOCATION_COLORS, DEFAULT_SETTINGS, FIELD_LABELS,
    RECORD_KINDS, DELETED_KEY, RECORD_PREFIX, RECORD_NAME_KEY, PREP_NEED_MODES, PREP_DAYS, ORG_KINDS, CONTACT_ROLES,
    newContactOrg, newContactPerson, newPrep, normalizePrep, normalizeContactOrg, normalizeReleased,
    labelOf, productTypeLabel, projectSubline, timType, isDispense, hasParts, materialTypeText, categoryColor, normalizeCategory,
    newDb, newLocation, newProject, newItem, newCovered, newSource, newMaterial, newView, newShape, newCallout,
    normalizeItem, normalizeView, normalizeProject, normalizeMaterial, normalizeCurves, normalizeDb, validateDb, projectImageIds,
  };
});
