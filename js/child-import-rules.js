// CSV import of age readings and extra samples: header mapping and per-cell
// checks. No DOM and no network, so it can be tested on its own.
// js/pages/import-child.js does the parsing and UI; the database re-checks
// everything (import_age_readings / import_extra_samples, 0010).

import { normHeader, checkCell } from './import-rules.js';

export const MAX_ROWS = { readings: 1000, extras: 2000 }; // match the rpcs

// Long layout: one row per child record.
export const KINDS = {
  readings: {
    title: 'Age readings',
    noun: 'age reading',
    rpc: 'import_age_readings',
    hasUpdate: true,
    template: 'assets/import-age-readings.csv',
    columns: [
      { key: 'stssn',   label: 'stssn.id', aliases: ['stssn', 'stssnid', 'id', 'sample', 'fieldid'] },
      { key: 'reader',  label: 'reader',   aliases: ['reader', 'readby', 'user', 'readeremail', 'email', 'name'] },
      { key: 'rings',   label: 'rings',    aliases: ['rings', 'lags', 'ringcount', 'nrings'] },
      { key: 'annulus', label: 'annulus',  aliases: ['annulus', 'annulusdiameter', 'annulusdiam'] },
      { key: 'note',    label: 'note',     aliases: ['note', 'notes', 'comment', 'comments'] },
    ],
    required: ['stssn', 'rings', 'annulus'],
  },
  extras: {
    title: 'Extra samples',
    noun: 'extra sample',
    rpc: 'import_extra_samples',
    hasUpdate: false,
    template: 'assets/import-extra-samples.csv',
    columns: [
      { key: 'stssn',       label: 'stssn.id',    aliases: ['stssn', 'stssnid', 'id', 'sample', 'fieldid'] },
      { key: 'sample_type', label: 'sample.type', aliases: ['sampletype', 'type'] },
      { key: 'location',    label: 'location',    aliases: ['location', 'loc', 'box', 'storage'] },
      { key: 'side',        label: 'side',        aliases: ['side'] },
      { key: 'processed',   label: 'processed',   aliases: ['processed'] },
    ],
    required: ['stssn', 'sample_type', 'location'],
  },
};

// Wide layout, as in the lab's inventory sheets (LK_Inventory): one column per
// sample type, and the cell holds where it's stored (e.g. LK.DB.1.2). Each
// non-blank cell becomes one extra sample. Types match the values already in
// extra_sample where there is one.
export const WIDE_TYPES = {
  boneends:       'bone_ends',
  skeletosection: 'skeleto_section',
  siasection:     'sia_section',
  extrawholebone: 'extra_whole_bone',
  wholebone:      'extra_whole_bone',
  muscle:         'muscle',
  epidermis:      'epidermis',
  barnacle:       'barnacle',
  otherspecify:   'other',
  other:          'other',
};

const MAX_LEN = { stssn: 25, sample_type: 45, location: 45, side: 45, reader: 200, note: 5000 };

function keyFor(kind, header) {
  const n = normHeader(header);
  for (const c of KINDS[kind].columns) {
    if (n === normHeader(c.label) || n === normHeader(c.key) || c.aliases.includes(n)) return c.key;
  }
  return null;
}

export const labelOf = (kind, key) =>
  KINDS[kind].columns.find((c) => c.key === key)?.label ?? key;

// Index of the header row: the first of the top 10 rows with an STSSN column.
export function findHeaderRow(table, kind) {
  for (let i = 0; i < Math.min(10, table.length); i++) {
    if (table[i].some((h) => keyFor(kind, h) === 'stssn')) return i;
  }
  return 0;
}

// Returns { rows: [{ row, cells: {key: {raw, value, error?, warning?, fixed?}} }],
//           layout, ignored, fatal, errorCount, warningCount, fixCount, notices }
// Extras in the wide layout give one row per filled cell; `row` stays the
// spreadsheet row, so several rows can share a number.
export function checkChildRows(kind, headers, records, today = new Date(), firstRow = 2) {
  const out = { rows: [], ignored: [], fatal: [], notices: [], errorCount: 0, warningCount: 0, fixCount: 0 };
  const map = headers.map((h) => keyFor(kind, h));

  const wideCols = kind === 'extras'
    ? headers.map((h, i) => (map[i] ? null : WIDE_TYPES[normHeader(h)] ? [i, WIDE_TYPES[normHeader(h)], h] : null)).filter(Boolean)
    : [];
  const hasLongType = map.includes('sample_type') || map.includes('location');
  out.layout = kind === 'extras' && !hasLongType && wideCols.length ? 'wide' : 'long';

  if (!map.includes('stssn')) out.fatal.push('No STSSN column. The first header row must include "stssn.id".');
  if (out.layout === 'long') {
    for (const req of KINDS[kind].required) {
      if (!map.includes(req)) out.fatal.push(`Missing the "${labelOf(kind, req)}" column. Start from the template.`);
    }
  }
  const dupes = map.filter((k, i) => k && map.indexOf(k) !== i);
  for (const k of new Set(dupes)) out.fatal.push(`Two columns both mean "${labelOf(kind, k)}". Remove one.`);
  if (out.fatal.length) return out;

  headers.forEach((h, i) => {
    if (map[i]) return;
    if (out.layout === 'wide' && wideCols.some(([j]) => j === i)) return;
    if (String(h ?? '').trim()) out.ignored.push({ header: h, why: 'not a column of this import' });
  });
  if (out.layout === 'wide') {
    out.notices.push(`Inventory layout: each filled cell under ${wideCols.map(([, , h]) => `"${h}"`).join(', ')} becomes one extra sample, with the cell as its location.`);
  }

  const seen = new Map(); // duplicate detection inside the file
  records.forEach((rec, r) => {
    const rowNo = firstRow + r;
    const base = {};
    map.forEach((key, i) => { if (key) base[key] = String(rec[i] ?? ''); });
    if (Object.values(base).every((v) => !v.trim()) && !wideCols.some(([i]) => String(rec[i] ?? '').trim())) return;

    const variants = out.layout === 'wide'
      ? wideCols.filter(([i]) => String(rec[i] ?? '').trim())
          .map(([i, type]) => ({ ...base, sample_type: type, location: String(rec[i]) }))
      : [base];
    for (const v of variants) {
      const cells = {};
      for (const [key, raw] of Object.entries(v)) cells[key] = checkChildCell(kind, key, raw, today);
      const sig = kind === 'readings'
        ? `${cells.stssn.value}|${(cells.reader?.value ?? '').toLowerCase()}`
        : [cells.stssn.value, cells.sample_type?.value, cells.location?.value, cells.side?.value ?? '']
            .map((x) => String(x ?? '').toLowerCase()).join('|');
      if (cells.stssn.value && !cells.stssn.error) {
        if (seen.has(sig)) {
          const target = kind === 'readings' ? 'reader' : 'location';
          cells[target] = { ...(cells[target] ?? { raw: '', value: '' }),
            error: `Same ${KINDS[kind].noun} as row ${seen.get(sig)}.` };
        } else seen.set(sig, rowNo);
      }
      out.rows.push({ row: rowNo, cells });
    }
  });

  for (const row of out.rows) {
    for (const c of Object.values(row.cells)) {
      if (c.error) out.errorCount++;
      else if (c.warning) out.warningCount++;
      if (c.fixed) out.fixCount++;
    }
  }
  if (!out.rows.length) out.fatal.push('The file has headers but no rows.');
  if (out.rows.length > MAX_ROWS[kind]) {
    out.fatal.push(`At most ${MAX_ROWS[kind]} ${KINDS[kind].noun}s per import; this file has ${out.rows.length}. Split it.`);
  }
  return out;
}

export function checkChildCell(kind, key, rawIn, today = new Date()) {
  const raw = String(rawIn ?? '');
  const t = raw.trim();
  const cell = { raw, value: t };
  const required = KINDS[kind].required.includes(key);
  if (!t) {
    if (required) cell.error = 'Required.';
    return cell;
  }
  if (MAX_LEN[key] && t.length > MAX_LEN[key]) {
    cell.error = `Too long: at most ${MAX_LEN[key]} characters.`;
    return cell;
  }
  switch (key) {
    case 'stssn': {
      // The samples import's own STSSN rules and auto-fixes.
      const c = checkCell('stssn', t, today);
      return { raw, ...c };
    }
    case 'rings': {
      const n = Number(t);
      if (!Number.isInteger(n) || n < 0) cell.error = 'A whole number, 0 or more.';
      else { cell.value = n; if (n > 150) cell.warning = 'Unusually many rings. Check the value.'; }
      break;
    }
    case 'annulus': {
      const n = Number(t);
      if (!Number.isFinite(n) || n < 0) cell.error = 'A number, 0 or more.';
      else cell.value = n;
      break;
    }
    case 'processed': {
      const v = t.toLowerCase();
      const map = { y: 'y', yes: 'y', n: 'n', no: 'n' };
      if (!(v in map)) cell.error = 'y, n or blank.';
      else { cell.value = map[v]; if (cell.value !== t) cell.fixed = 'Shortened to y/n.'; }
      break;
    }
    case 'side': {
      const v = t.toLowerCase();
      if (v === 'l') { cell.value = 'left'; cell.fixed = 'L → left.'; }
      else if (v === 'r') { cell.value = 'right'; cell.fixed = 'R → right.'; }
      break;
    }
    default:
  }
  return cell;
}

// The rpc payload: [{ _row, key: value }]. Blank optional cells are left out.
export function toChildPayload(rows) {
  return rows.map((r) => {
    const o = { _row: r.row };
    for (const [k, c] of Object.entries(r.cells)) {
      if (c.value !== '' && c.value !== null && c.value !== undefined) o[k] = c.value;
    }
    return o;
  });
}

export const childTemplateCsv = (kind) =>
  KINDS[kind].columns.map((c) => c.label).join(',') + '\r\n';
