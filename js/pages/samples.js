import { supabase } from '../supabase.js';
import { requireRole } from '../auth.js';
import { renderShell } from '../shell.js';
import { PAGE_SIZE } from '../config.js';
import { species, sex, date, num, blank } from '../format.js';
import { COLUMNS as IMPORT_COLUMNS } from '../import-rules.js';

// The sample list. Reads the sample_search view (0010): one row per sample,
// with has_reading, has_images and alt_ids. The view is security_invoker, so
// the same policies as `sample` decide who sees rows.
//
// Every filter, the sort and the page live in the URL, so a filtered list can
// be shared as a link, survives a reload, and the back button restores it.

// PostgREST caps one response (max rows, 1000 on Supabase). Anything that
// needs every row pages through with range() in steps of this size.
const CHUNK = 1000;

// Table columns. sort: the view column to order by.
const TABLE = [
  { label: 'STSSN',     sort: 'stssn' },
  { label: 'Species',   sort: 'species' },
  { label: 'Stranded',  sort: 'strand_date' },
  { label: 'Sex',       sort: 'sex' },
  { label: 'State',     sort: 'state' },
  { label: 'SCL',       sort: 'strand_scl', num: true },
  { label: 'Decomp.',   sort: 'decomposition', num: true },
  { label: 'Collaborator', sort: 'collaborator' },
  { label: 'Rings',     sort: 'rings_consensus', num: true },
  { label: 'Reading',   sort: 'has_reading' },
  { label: 'Image',     sort: 'has_images' },
];
const SORTABLE = new Set(TABLE.map((c) => c.sort));
const DEFAULT_SORT = { sort: 'strand_date', dir: 'desc' };

// Form fields that map one-to-one to URL parameters.
const FIELDS = ['q', 'species', 'sex', 'from', 'to', 'scl_min', 'scl_max', 'decomp',
                'bone', 'collab', 'reading', 'image'];

const LIST_SELECT = 'stssn, species, strand_date, sex, state, strand_scl, decomposition, '
  + 'collaborator, rings_consensus, has_reading, has_images';

const profile = await requireRole();
if (profile) {
  renderShell(profile);
  main();
}

function main() {
  const form = document.getElementById('filters');
  const table = document.getElementById('results');
  const body = table.querySelector('tbody');
  const headRow = document.getElementById('head');
  const statusEl = document.getElementById('status');
  const pager = document.getElementById('pager');
  const pagerLabel = document.getElementById('pager-label');
  const exportBtn = document.getElementById('export');
  const copyBtn = document.getElementById('copy-link');
  const stateList = document.getElementById('state-list');
  const stateSummary = document.getElementById('state-summary');

  let state = readUrl();
  let lastCount = 0;
  let loadSeq = 0;

  // ------------------------------------------------------------ URL state
  function readUrl() {
    const p = new URLSearchParams(location.search);
    const s = {};
    for (const f of FIELDS) s[f] = p.get(f) ?? '';
    s.state = p.getAll('state');
    s.sort = SORTABLE.has(p.get('sort')) ? p.get('sort') : DEFAULT_SORT.sort;
    s.dir = p.get('dir') === 'asc' ? 'asc' : p.get('dir') === 'desc' ? 'desc'
      : (s.sort === DEFAULT_SORT.sort ? DEFAULT_SORT.dir : 'asc');
    s.page = Math.max(0, (parseInt(p.get('p'), 10) || 1) - 1);
    return s;
  }

  function writeUrl(s, replace = false) {
    const p = new URLSearchParams();
    for (const f of FIELDS) if (s[f]) p.set(f, s[f]);
    for (const st of s.state) p.append('state', st);
    if (s.sort !== DEFAULT_SORT.sort || s.dir !== DEFAULT_SORT.dir) {
      p.set('sort', s.sort);
      p.set('dir', s.dir);
    }
    if (s.page) p.set('p', String(s.page + 1));
    const qs = p.toString();
    const url = `${location.pathname}${qs ? `?${qs}` : ''}`;
    if (url === `${location.pathname}${location.search}`) return;
    history[replace ? 'replaceState' : 'pushState'](null, '', url);
  }

  function fillForm(s) {
    for (const f of FIELDS) {
      const input = form.elements[f];
      if (!input) continue;
      // A value from a pasted link that isn't an option yet (bone values
      // arrive later) is kept and re-applied once the options load.
      input.value = s[f];
    }
    for (const box of stateList.querySelectorAll('input')) box.checked = s.state.includes(box.value);
    updateStateSummary();
  }

  function readForm() {
    const s = { ...state };
    for (const f of FIELDS) s[f] = (form.elements[f]?.value ?? '').trim();
    s.state = [...stateList.querySelectorAll('input:checked')].map((b) => b.value);
    s.page = 0;
    return s;
  }

  // ------------------------------------------------------------ the query
  // Escape for a value inside a PostgREST or=() tree: drop the characters
  // that delimit it. IDs never contain them.
  const treeSafe = (v) => v.replace(/[,()*"\\:]/g, ' ').trim();
  const likeSafe = (v) => v.replace(/[\\%_]/g, '\\$&');

  function applyFilters(query, s) {
    const groups = []; // or-groups; combined with and() below

    const q = treeSafe(s.q);
    if (q) groups.push(`stssn.ilike.*${q}*,alt_ids.ilike.*${q}*`);

    if (s.species) query = query.eq('species', s.species);
    if (s.sex) query = query.eq('sex', s.sex);

    if (s.state.length) {
      const codes = s.state.filter((v) => v !== '__none').map((v) => `"${treeSafe(v)}"`);
      const parts = [];
      if (codes.length) parts.push(`state.in.(${codes.join(',')})`);
      if (s.state.includes('__none')) parts.push('state.is.null', 'state.eq.""');
      groups.push(parts.join(','));
    }

    if (s.from) query = query.gte('strand_date', s.from);
    if (s.to) query = query.lte('strand_date', s.to);
    if (s.scl_min !== '' && !Number.isNaN(Number(s.scl_min))) query = query.gte('strand_scl', Number(s.scl_min));
    if (s.scl_max !== '' && !Number.isNaN(Number(s.scl_max))) query = query.lte('strand_scl', Number(s.scl_max));

    if (s.decomp === 'none') query = query.is('decomposition', null);
    else if (/^\d+$/.test(s.decomp)) query = query.eq('decomposition', Number(s.decomp));

    if (s.bone === 'none') groups.push('processed_bone.is.null,processed_bone.eq.""');
    else if (s.bone) query = query.eq('processed_bone', s.bone);

    if (s.collab) query = query.ilike('collaborator', `%${likeSafe(s.collab)}%`);
    if (s.reading) query = query.eq('has_reading', s.reading === 'yes');
    if (s.image) query = query.eq('has_images', s.image === 'yes');

    if (groups.length === 1) query = query.or(groups[0]);
    else if (groups.length > 1) query = query.or(`and(${groups.map((g) => `or(${g})`).join(',')})`);
    return query;
  }

  // Sort, then STSSN as a tiebreaker so paging is stable (no row shows up
  // on two pages, none is skipped).
  function applySort(query, s) {
    query = query.order(s.sort, { ascending: s.dir === 'asc', nullsFirst: false });
    if (s.sort !== 'stssn') query = query.order('stssn', { ascending: true });
    return query;
  }

  async function load() {
    const seq = ++loadSeq;
    statusEl.hidden = false;
    statusEl.textContent = 'Loading…';
    renderHead();

    let query = supabase.from('sample_search').select(LIST_SELECT, { count: 'exact' });
    query = applySort(applyFilters(query, state), state)
      .range(state.page * PAGE_SIZE, state.page * PAGE_SIZE + PAGE_SIZE - 1);
    const { data, count, error } = await query;
    if (seq !== loadSeq) return; // a newer load started

    exportBtn.hidden = true;
    copyBtn.hidden = false;
    if (error) {
      // A page past the end (e.g. an old link) comes back as 416.
      if (error.code === 'PGRST103' && state.page > 0) {
        state.page = 0;
        writeUrl(state, true);
        return load();
      }
      statusEl.textContent = 'Could not load samples. ' + error.message;
      table.hidden = true;
      pager.hidden = true;
      return;
    }
    lastCount = count ?? 0;
    if (!data.length) {
      statusEl.textContent = 'No samples match those filters.';
      table.hidden = true;
      pager.hidden = true;
      return;
    }

    body.replaceChildren(...data.map(renderRow));
    statusEl.textContent = `${lastCount} sample${lastCount === 1 ? '' : 's'} match.`;
    exportBtn.hidden = false;
    exportBtn.textContent = `Download CSV (${lastCount})`;
    table.hidden = false;
    pager.hidden = lastCount <= PAGE_SIZE;
    const first = state.page * PAGE_SIZE + 1;
    pagerLabel.textContent = `${first}–${first + data.length - 1} of ${lastCount}`;
    pager.querySelector('[data-page="prev"]').disabled = state.page === 0;
    pager.querySelector('[data-page="next"]').disabled = (state.page + 1) * PAGE_SIZE >= lastCount;
  }

  function renderRow(row) {
    const tr = document.createElement('tr');
    const link = document.createElement('a');
    link.href = `sample.html?id=${encodeURIComponent(row.stssn)}`;
    link.textContent = row.stssn;
    const cells = [
      link, species(row.species), date(row.strand_date), sex(row.sex),
      blank(row.state), num(row.strand_scl), blank(row.decomposition),
      blank(row.collaborator), blank(row.rings_consensus),
      row.has_reading ? 'Yes' : '—', row.has_images ? 'Yes' : '—',
    ];
    cells.forEach((value, i) => {
      const td = document.createElement('td');
      if (TABLE[i].num) td.className = 'num';
      td.append(value);
      tr.append(td);
    });
    return tr;
  }

  // Header buttons: click to sort by that column, click again to reverse.
  function renderHead() {
    headRow.replaceChildren(...TABLE.map((col) => {
      const th = document.createElement('th');
      if (col.num) th.className = 'num';
      const active = state.sort === col.sort;
      th.setAttribute('aria-sort', active ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sort';
      btn.textContent = col.label;
      const arrow = document.createElement('span');
      arrow.className = 'sort-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = active ? (state.dir === 'asc' ? '▲' : '▼') : '';
      btn.append(arrow);
      btn.addEventListener('click', () => {
        const dir = active ? (state.dir === 'asc' ? 'desc' : 'asc')
          : (col.sort === 'strand_date' ? 'desc' : 'asc');
        state = { ...state, sort: col.sort, dir, page: 0 };
        writeUrl(state);
        load();
      });
      th.append(btn);
      return th;
    }));
  }

  // ------------------------------------------------------------ CSV export
  // Every row matching the current filter and sort. One response is capped,
  // so this pages through with range() until a short page comes back. The
  // sample columns use the import template's headers, so an export can be
  // edited and imported again with "Update existing samples".
  const SAMPLE_KEYS = IMPORT_COLUMNS.map((c) => c.key).filter((k) => k !== 'raw_image' && k !== 'image_folder');
  const EXPORT_HEADERS = [
    ...SAMPLE_KEYS.map((k) => IMPORT_COLUMNS.find((c) => c.key === k).label),
    'alternate.ids', 'has.reading', 'has.image',
  ];

  async function exportCsv() {
    exportBtn.disabled = true;
    const rows = [];
    const expected = lastCount;
    try {
      for (let from = 0; ; from += CHUNK) {
        statusEl.textContent = `Preparing CSV: ${rows.length} of ${expected} rows…`;
        const query = applySort(applyFilters(
          supabase.from('sample_search').select([...SAMPLE_KEYS, 'alt_ids', 'has_reading', 'has_images'].join(', ')),
          state), state).range(from, from + CHUNK - 1);
        const { data, error } = await query;
        if (error) throw error;
        rows.push(...data);
        if (data.length < CHUNK) break;
      }
    } catch (error) {
      statusEl.textContent = 'The download failed: ' + error.message;
      exportBtn.disabled = false;
      return;
    }

    const lines = [EXPORT_HEADERS.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push([
        ...SAMPLE_KEYS.map((k) => r[k]),
        r.alt_ids, r.has_reading ? 'yes' : 'no', r.has_images ? 'yes' : 'no',
      ].map(csvCell).join(','));
    }
    // BOM so Excel opens it as UTF-8.
    const blob = new Blob(['\ufeff' + lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ramirezdb-samples-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);

    statusEl.textContent = rows.length === expected
      ? `${expected} sample${expected === 1 ? '' : 's'} match. Downloaded all ${rows.length} rows.`
      : `Downloaded ${rows.length} rows, but ${expected} matched when the list loaded. Someone may have changed the data meanwhile; reload and download again.`;
    exportBtn.disabled = false;
  }

  // Quote every text cell; neutralise cells Excel would run as a formula.
  function csvCell(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    let s = String(v);
    if (/^[=+@\t\r]/.test(s) || /^-[^0-9.]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  }

  // ------------------------------------------------------------ options
  // States and humerus-sampled values come from the data, so a new code shows
  // up without a code change. Paged for the same reason as the export.
  async function loadOptions() {
    const states = new Set();
    const bones = new Set();
    let anyNoState = false;
    for (let from = 0; ; from += CHUNK) {
      const { data, error } = await supabase.from('sample_search')
        .select('state, processed_bone').order('stssn').range(from, from + CHUNK - 1);
      if (error) return;
      for (const r of data) {
        if (r.state?.trim()) states.add(r.state.trim()); else anyNoState = true;
        if (r.processed_bone?.trim()) bones.add(r.processed_bone);
      }
      if (data.length < CHUNK) break;
    }

    const boxes = [...states].sort().map((code) => stateBox(code, code));
    if (anyNoState) boxes.push(stateBox('__none', 'Not recorded'));
    stateList.replaceChildren(...boxes);

    const boneSelect = form.elements.bone;
    for (const v of [...bones].sort()) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      boneSelect.append(opt);
    }
    fillForm(state);
  }

  function stateBox(value, label) {
    const wrap = document.createElement('label');
    wrap.className = 'check';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = value;
    box.checked = state.state.includes(value);
    box.addEventListener('change', updateStateSummary);
    wrap.append(box, ' ', label);
    return wrap;
  }

  function updateStateSummary() {
    const picked = [...stateList.querySelectorAll('input:checked')]
      .map((b) => (b.value === '__none' ? 'Not recorded' : b.value));
    stateSummary.textContent = picked.length === 0 ? 'Any'
      : picked.length <= 3 ? picked.join(', ') : `${picked.length} states`;
  }

  // ------------------------------------------------------------ wiring
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    document.getElementById('state-picker').open = false;
    state = readForm();
    writeUrl(state);
    load();
  });
  form.addEventListener('reset', () => {
    setTimeout(() => {
      for (const b of stateList.querySelectorAll('input')) b.checked = false;
      updateStateSummary();
      state = { ...readForm(), ...DEFAULT_SORT };
      writeUrl(state);
      load();
    }, 0);
  });
  pager.addEventListener('click', (event) => {
    const dir = event.target.dataset.page;
    if (!dir) return;
    state = { ...state, page: state.page + (dir === 'next' ? 1 : -1) };
    writeUrl(state);
    load();
    window.scrollTo({ top: 0 });
  });
  addEventListener('popstate', () => {
    state = readUrl();
    fillForm(state);
    load();
  });
  exportBtn.addEventListener('click', exportCsv);
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      copyBtn.textContent = 'Link copied';
    } catch {
      copyBtn.textContent = 'Copy the address bar';
    }
    setTimeout(() => { copyBtn.textContent = 'Copy link'; }, 2000);
  });

  fillForm(state);
  load();
  loadOptions();
}
