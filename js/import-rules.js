// CSV import: header mapping and per-cell checks. No DOM and no network, so
// it can be tested on its own. js/pages/import.js does the parsing and UI.
//
// The database re-checks everything that matters (0008_import.sql). These
// checks exist so the lab sees every problem at once, with the cell
// highlighted, instead of one server error at a time.

import { SPECIES, SEX } from './format.js';

// The template's headers, in order. They follow the lab's own inventory
// sheets (LK_Inventory.xlsx: stssn.id, strand.SCL, humerus sampled), so a
// sheet already in that style needs no renaming.
export const COLUMNS = [
  { key: 'stssn',             label: 'stssn.id' },
  { key: 'species',           label: 'species' },
  { key: 'sex',               label: 'sex' },
  { key: 'strand_date',       label: 'strand.date' },
  { key: 'state',             label: 'state' },
  { key: 'strand_scl',        label: 'strand.SCL' },
  { key: 'strand_ccl',        label: 'strand.CCL' },
  { key: 'strand_scw',        label: 'strand.SCW' },
  { key: 'decomposition',     label: 'decomposition' },
  { key: 'collaborator',      label: 'collaborator' },
  { key: 'gamm_id',           label: 'gamm.id' },
  { key: 'processed_bone',    label: 'humerus sampled' },
  { key: 'rings_consensus',   label: 'rings.consensus' },
  { key: 'annulus_consensus', label: 'annulus.consensus' },
  { key: 'humerus_diameter',  label: 'humerus.diameter' },
  // The consensus image, as Dropbox links (one image per row). They go to
  // consensus_image, not sample. No link means the lab has no image.
  { key: 'raw_image',         label: 'consensus.image' },
  { key: 'image_folder',      label: 'image.folder' },
  // Alternate IDs (stranding-network numbers), "; "-separated. They go to
  // alt_id; an import only ever adds them.
  { key: 'alt_ids',           label: 'other.id' },
];

// Several values in one cell (alternate IDs, image links) are separated by
// semicolons. Not spaces or commas: one alternate ID contains spaces.
export const LIST_SEP = '; ';
export const splitList = (v) => String(v ?? '').split(';').map((x) => x.trim()).filter(Boolean);

// Header spellings accepted for each column, compared after normalising
// (lowercase, letters and digits only), so "SCL (cm)", "scl_cm" and "SCL cm"
// are all the same. When the lab's own sheet uses a different header, add it
// here and to the table in docs/import.md.
const ALIASES = {
  stssn:             ['stssn', 'stssnid', 'stssnnumber', 'stssnno', 'fieldid'],
  species:           ['species', 'sp', 'speciescode'],
  sex:               ['sex', 'gender'],
  strand_date:       ['stranddate', 'date', 'datestranded', 'strandingdate'],
  state:             ['state', 'strandstate', 'st'],
  strand_scl:        ['strandscl', 'scl', 'sclcm', 'sclnt', 'sclntcm', 'straightcarapacelength',
                      'straightcarapacelengthcm'],
  strand_ccl:        ['strandccl', 'ccl', 'cclcm', 'cclnt', 'cclntcm', 'curvedcarapacelength',
                      'curvedcarapacelengthcm'],
  strand_scw:        ['strandscw', 'scw', 'scwcm', 'straightcarapacewidth', 'straightcarapacewidthcm'],
  decomposition:     ['decomposition', 'decomp', 'decompcode', 'decompositioncode', 'condition',
                      'conditioncode'],
  collaborator:      ['collaborator', 'collaborators', 'collector'],
  gamm_id:           ['gammid', 'gamm', 'gammnumber', 'gammno'],
  processed_bone:    ['processedbone', 'humerussampled', 'boneprocessed', 'humerusside', 'side'],
  rings_consensus:   ['ringsconsensus', 'rings', 'consensusrings', 'lags', 'lagsconsensus'],
  annulus_consensus: ['annulusconsensus', 'annulus', 'consensusannulus'],
  humerus_diameter:  ['humerusdiameter', 'humerusdiam', 'hd', 'humerusdiametermm'],
  raw_image:         ['consensusimage', 'consensusimagelink', 'consensusimageurl', 'imagelink',
                      'imageurl', 'image', 'rawimage', 'dropboxlink', 'dropboximage'],
  image_folder:      ['imagefolder', 'imagefolderlink', 'dropboxfolder', 'folder', 'folderlink'],
  alt_ids:           ['otherid', 'otherids', 'alternateid', 'alternateids', 'altid', 'altids',
                      'networkid', 'networkids'],
};

export const normHeader = (h) => String(h ?? '').replace(/^﻿/, '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Columns the lab's inventory sheets have that this importer does not read,
// and where that information lives instead. Listed by name on the page, so
// nobody assumes it was saved.
export const NOT_IMPORTED = {
  boneid:              'lab bone number, no database column',
  strandyear:          'use strand.date (a full date) instead',
  strandmo:            'use strand.date (a full date) instead',
  boneends:            'sample locations: import this sheet again under Import → Extra samples',
  skeletosection:      'sample locations: import this sheet again under Import → Extra samples',
  siasection:          'sample locations: import this sheet again under Import → Extra samples',
  muscle:              'sample locations: import this sheet again under Import → Extra samples',
  epidermis:           'sample locations: import this sheet again under Import → Extra samples',
  barnacle:            'sample locations: import this sheet again under Import → Extra samples',
  otherspecify:        'sample locations: import this sheet again under Import → Extra samples',
  wholebone:           'sample locations: import this sheet again under Import → Extra samples',
  extrawholebone:      'sample locations: import this sheet again under Import → Extra samples',
  notes:               'notes (note table), not imported yet',
  enteredby:           'recorded automatically: the signed-in importer',
  initialentrydate:    'recorded automatically in the audit log',
  modifiedon:          'recorded automatically in the audit log',
  consensusimagefound: 'a yes/no flag; put the Dropbox link itself in consensus.image',
  hasreading:          'worked out from the age readings; import those under Import → Age readings',
  hasimage:            'worked out from consensus.image',
};

const HEADER_TO_KEY = new Map();
for (const [key, list] of Object.entries(ALIASES)) {
  for (const alias of list) HEADER_TO_KEY.set(alias, key);
}
for (const { key, label } of COLUMNS) {
  HEADER_TO_KEY.set(normHeader(key), key);
  HEADER_TO_KEY.set(normHeader(label), key);
}

// Plausible ranges. Out of range is an error, because a value in the wrong
// unit (mm for cm) is the usual cause. Ranges marked CONFIRM are estimates the
// lab hasn't confirmed. Listed in docs/import.md; change both together.
export const RANGES = {
  strand_scl:        { min: 2,  max: 250, integer: false },  // hatchling to big leatherback
  strand_ccl:        { min: 2,  max: 250, integer: false },
  strand_scw:        { min: 1,  max: 200, integer: false },
  decomposition:     { min: 0,  max: 5,   integer: true  },  // CONFIRM: STSSN condition code
  rings_consensus:   { min: 0,  max: 150, integer: true  },  // CONFIRM
  annulus_consensus: { min: 0,  max: 100, integer: false },  // CONFIRM units
  humerus_diameter:  { min: 0,  max: 200, integer: false },  // CONFIRM units
};

const MAX_LEN = { stssn: 25, collaborator: 255, raw_image: 2083, image_folder: 2083, alt_id: 45 };

// Network IDs that turn up in the stssn.id column of the lab's sheets but are
// alternate IDs in the database: VAQS / VASC / VDGIF / DMF + year + number,
// ST + year (+ -number), or a bare number. A real STSSN starts with initials.
const ALT_ID_SHAPES = [/^VAQS\d/i, /^VASC\d/i, /^VDGIF\d/i, /^ST\d{4}/i, /^DMF\d/i, /^\d/];
export const MAX_ROWS = 1000; // must match max_rows in import_samples()
const EARLIEST_YEAR = 1950;

// Codes, plus the labels from format.js ("Loggerhead", "kemp's ridley").
const lettersOnly = (s) => s.toLowerCase().replace(/[^a-z]/g, '');
const SPECIES_IN = new Map();
for (const [code, label] of Object.entries(SPECIES)) {
  SPECIES_IN.set(code, code);
  SPECIES_IN.set(lettersOnly(label), code);
}
SPECIES_IN.set('unknown', 'u');
const SEX_IN = new Map();
for (const [code, label] of Object.entries(SEX)) {
  SEX_IN.set(code, code);
  SEX_IN.set(lettersOnly(label), code);
}

// Map the file's headers to columns. Returns
//   { map: [key|null per header], ignored: [header], fatal: [message] }
// Index of the header row: the first of the top 10 rows with an STSSN
// column. Lab sheets often have a title or group banner above the headers.
export function findHeaderRow(table) {
  for (let i = 0; i < Math.min(10, table.length); i++) {
    if (table[i].some((h) => HEADER_TO_KEY.get(normHeader(h)) === 'stssn')) return i;
  }
  return 0;
}

export function mapHeaders(headers) {
  const map = [];
  const ignored = [];
  const fatal = [];
  const firstAt = new Map();
  headers.forEach((h, i) => {
    const key = HEADER_TO_KEY.get(normHeader(h)) ?? null;
    if (key === null) {
      if (normHeader(h) !== '') {
        ignored.push({ header: h, why: NOT_IMPORTED[normHeader(h)] ?? 'not a database column' });
      }
      map.push(null);
      return;
    }
    if (firstAt.has(key)) {
      fatal.push(`Columns "${headers[firstAt.get(key)]}" and "${h}" both mean ${labelOf(key)}. Delete or rename one.`);
      map.push(null);
      return;
    }
    firstAt.set(key, i);
    map.push(key);
  });
  if (!firstAt.has('stssn')) {
    fatal.push('No stssn.id column. The first row must hold the column headers, one of them "stssn.id".');
  }
  // Inventory sheets are one species per file and often leave the column
  // out. Without it every new sample would be saved as unknown species.
  if (firstAt.size && !firstAt.has('species')) {
    fatal.push('No species column. Add a "species" column (e.g. lk on every row of a Kemp\'s ridley sheet).');
  }
  return { map, ignored, fatal };
}

export const labelOf = (key) => COLUMNS.find((c) => c.key === key)?.label ?? key;

// ISO 2024-06-12 or US 6/12/2024 -> '2024-06-12', or an error message.
export function parseDate(raw, today = new Date()) {
  let y, m, d;
  let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) [, y, m, d] = match.map(Number);
  else if ((match = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) [, m, d, y] = match.map(Number);
  else if (/^\d{1,2}\/\d{1,2}\/\d{2}$/.test(raw)) {
    return { error: 'Two-digit year. Use a four-digit year, e.g. 6/12/2024.' };
  } else {
    return { error: 'Not a date. Use 2024-06-12 or 6/12/2024.' };
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return { error: 'No such date (month/day out of range). Dates are month/day/year.' };
  }
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  if (dt.getTime() > todayUtc) return { error: 'Date is in the future.' };
  if (y < EARLIEST_YEAR) return { error: `Date is before ${EARLIEST_YEAR}.` };
  const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return { value: iso };
}

function parseNumber(raw, { min, max, integer }) {
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(raw)) return { error: 'Not a number.' };
  const n = Number(raw);
  if (integer && !Number.isInteger(n)) return { error: 'Must be a whole number.' };
  if (n < min || n > max) return { error: `Out of range (${min}–${max}). Check the units.` };
  return { value: raw.replace(/^\+/, '') };
}

// Check one cell. Returns { value } with the normalised value ('' = blank,
// not sent), and optionally { error } or { warning }.
// A well-formed STSSN: 2–4 initials, the stranding date as YYYYMMDD, and a
// 2–3 digit sequence number.
export const STSSN_RE = /^[A-Z]{2,4}(\d{4})(\d{2})(\d{2})-\d{2,3}$/;

// Automatic STSSN repairs, ported from the lab's IDdaterV2.py (A. Horstkamp,
// 2024):
//   * a leading * marks an exception: the * is dropped and nothing is changed
//   * underscores become dashes
//   * a two-digit year is expanded: ABC990612-01 -> ABC19990612-01, with
//     0–2 -> 20xx and 3–9 -> 19xx as in the original
// and, beyond the original:
//   * spaces are removed, but only when that leaves a well-formed STSSN
//     (the original removed every space, turning "… RIGHT" into "…RIGHT")
//   * lowercase initials are uppercased
// Unlike the original, which inserted the century by character position, a
// year is expanded only when the ID has exactly a six-digit date and the
// result is a real date, so ABC20240612-01 is never turned into
// ABC2020240612-01.
// Returns { value, fixes: [message], exception }.
export function fixStssn(raw, today = new Date()) {
  let v = String(raw ?? '').trim();
  if (v.startsWith('*')) return { value: v.slice(1).trim(), fixes: [], exception: true };
  const fixes = [];

  if (v.includes('_')) {
    v = v.replace(/_/g, '-');
    fixes.push('underscores → dashes');
  }
  const expand = (id) => {
    const m = id.match(/^([A-Z]{2,4})(\d{2})(\d{2})(\d{2})(-\d{2,3})?$/);
    if (!m) return null;
    const century = Number(m[2][0]) <= 2 ? '20' : '19';
    const iso = parseDate(`${century}${m[2]}-${m[3]}-${m[4]}`, today);
    if (iso.error) return null;
    return { id: `${m[1]}${century}${m[2]}${m[3]}${m[4]}${m[5] ?? ''}`, yy: m[2], year: century + m[2] };
  };
  if (/\s/.test(v)) {
    const squeezed = v.replace(/\s+/g, '');
    const up = squeezed.replace(/^[a-z]{2,4}(?=\d)/, (c) => c.toUpperCase());
    if (STSSN_RE.test(up) || STSSN_RE.test(expand(up)?.id ?? '')) {
      v = squeezed;
      fixes.push('spaces removed');
    }
  }
  const upInitials = v.replace(/^[a-z]{2,4}(?=\d)/, (s) => s.toUpperCase());
  if (upInitials !== v) {
    v = upInitials;
    fixes.push('initials uppercased');
  }
  const ex = expand(v);
  if (ex) {
    v = ex.id;
    fixes.push(`two-digit year ${ex.yy} → ${ex.year}`);
  }
  return { value: v, fixes, exception: false };
}

// The stranding date written in a well-formed STSSN, as ISO, or null.
export function dateFromStssn(id, today = new Date()) {
  const m = String(id).match(STSSN_RE);
  if (!m) return null;
  const r = parseDate(`${m[1]}-${m[2]}-${m[3]}`, today);
  return r.error ? null : r.value;
}

// Dropbox share links. A file link is /scl/fi/… (or the older /s/…); a
// folder link is /scl/fo/…. A file link must end in raw=1 to show as an
// image: the share dialog gives dl=0, which opens Dropbox's preview page.
const DROPBOX_FILE = /^https:\/\/(www\.)?dropbox\.com\/(scl\/fi|s)\//i;
const DROPBOX_FOLDER = /^https:\/\/(www\.)?dropbox\.com\/(scl\/fo|sh)\//i;

function checkLink(key, raw) {
  let url;
  try { url = new URL(raw); } catch { url = null; }
  if (!url || !/^https?:$/.test(url.protocol)) {
    return { value: raw, error: 'Not a link. Paste the full Dropbox link (https://www.dropbox.com/…).' };
  }
  if (raw.length > MAX_LEN[key]) return { value: raw, error: `Longer than ${MAX_LEN[key]} characters.` };
  if (key === 'image_folder') {
    return DROPBOX_FILE.test(raw)
      ? { value: raw, warning: 'This is a file link, not a folder link. The image itself goes in consensus.image.' }
      : { value: raw };
  }
  if (DROPBOX_FOLDER.test(raw)) {
    return { value: raw, error: 'This is a folder link. Put it in image.folder, and the link to the image file here.' };
  }
  // The file is copied from Dropbox into the private bucket, so only a
  // Dropbox file link can be used. Other images are uploaded on the sample page.
  if (!DROPBOX_FILE.test(raw)) {
    return { value: raw, error: "Not a Dropbox file link. Use the Dropbox link (right-click the file → Copy link), or upload the image on the sample's page." };
  }
  // st= is a per-share tracking token: two copies of one link differ only
  // there. It isn't needed to open the file, so it's dropped.
  if (url.searchParams.get('raw') === '1' && !url.searchParams.has('dl') && !url.searchParams.has('st')) {
    return { value: raw };
  }
  url.searchParams.delete('dl');
  url.searchParams.delete('st');
  url.searchParams.set('raw', '1');
  return { value: url.toString(), fixed: 'Tidied to the raw=1 form, so the image shows on the sample page.' };
}

// A cell may hold several links, "; "-separated (a sample with several
// images, as the export writes it). Each is checked; the first problem wins.
function checkLinks(key, raw) {
  const parts = splitList(raw);
  if (parts.length <= 1) return checkLink(key, parts[0] ?? raw);
  const results = parts.map((p) => checkLink(key, p));
  const value = results.map((r) => r.value).join(LIST_SEP);
  const bad = results.find((r) => r.error);
  if (bad) return { value: raw, error: bad.error };
  const warn = results.find((r) => r.warning);
  const fixed = results.some((r) => r.fixed) ? results.find((r) => r.fixed).fixed : undefined;
  return { value, ...(warn && { warning: warn.warning }), ...(fixed && { fixed }) };
}

// Two links to the same Dropbox file share everything before the "?".
export const linkKey = (link) => (DROPBOX_FILE.test(link) ? link.split('?')[0].toLowerCase() : link);

export function checkCell(key, rawIn, today) {
  const raw = String(rawIn ?? '').trim();

  if (key === 'stssn') {
    if (!raw) return { value: '', error: 'STSSN is required.' };
    const { value: id, fixes, exception } = fixStssn(raw, today);
    const fixed = fixes.length ? `Fixed: ${fixes.join(', ')}.` : undefined;
    const out = (extra) => ({ value: id, ...(fixed && { fixed }), ...extra });
    // A *-marked exception still can't break the database, but the format
    // rules below become warnings: the lab has said it's deliberate.
    const strict = (message) => out(exception
      ? { warning: `Kept as marked with *: ${message}` }
      : { error: message });

    if (id.length > MAX_LEN.stssn) return out({ error: `Longer than ${MAX_LEN.stssn} characters.` });
    if (/[\s()?]/.test(id)) {
      return out({ error: 'Spaces, brackets or "?" in the ID. Put only the STSSN here: a side goes in "humerus sampled", anything else in your notes.' });
    }
    if (/(-restained|-?left|-?right|\d[LR])$/i.test(id)) {
      return strict('The ID has a suffix (a side or "restained"). Remove it and put the side in "humerus sampled".');
    }
    if (ALT_ID_SHAPES.some((re) => re.test(id))) {
      return strict('This looks like a stranding-network ID (VAQS…, ST2015-…), not an STSSN. Use the turtle\'s STSSN; network IDs are kept as alternate IDs.');
    }
    if (/^XXX/i.test(id)) {
      return out({ warning: 'Placeholder initials (XXX). Fine if that is the real STSSN.' });
    }
    if (!STSSN_RE.test(id)) {
      return out(exception ? {} : { warning: 'Unusual STSSN format (expected e.g. ABC20240612-01). Mark it with a leading * if it is deliberate.' });
    }
    return out({});
  }
  if (raw === '') {
    if (key === 'strand_date') return { value: '', warning: 'No strand date.' };
    if (key === 'species') return { value: '', warning: 'No species: a new sample is saved as u (unknown).' };
    return { value: '' };
  }
  if (key === 'species') {
    const code = SPECIES_IN.get(raw.toLowerCase()) ?? SPECIES_IN.get(lettersOnly(raw));
    return code ? { value: code }
      : { value: raw, error: `Unknown species. Use ${Object.keys(SPECIES).join(', ')} or the common name.` };
  }
  if (key === 'sex') {
    const code = SEX_IN.get(raw.toLowerCase()) ?? SEX_IN.get(lettersOnly(raw));
    return code ? { value: code } : { value: raw, error: 'Sex must be f, m or u.' };
  }
  if (key === 'strand_date') {
    const r = parseDate(raw, today);
    return r.error ? { value: raw, error: r.error } : { value: r.value };
  }
  if (key === 'state') {
    const v = raw.toUpperCase();
    // FL(FG) / FL(FA), Florida Gulf or Atlantic coast. There is one state
    // column, so the qualifier is dropped, with a warning.
    const coast = v.match(/^([A-Z]{2})\s*\((.+)\)$/);
    if (coast) return { value: coast[1], warning: `Saved as ${coast[1]}; the "(${coast[2]})" qualifier isn't stored.` };
    return /^[A-Z]{1,2}$/.test(v) ? { value: v } : { value: raw, error: 'Use the two-letter state code, e.g. FL.' };
  }
  if (key === 'raw_image' || key === 'image_folder') return checkLinks(key, raw);
  if (key === 'alt_ids') {
    const ids = [...new Set(splitList(raw))];
    const long = ids.find((v) => v.length > MAX_LEN.alt_id);
    if (long) return { value: raw, error: `"${long}" is longer than ${MAX_LEN.alt_id} characters.` };
    const value = ids.join(LIST_SEP);
    return value === raw ? { value } : { value, fixed: 'Tidied the list of alternate IDs.' };
  }
  if (key in RANGES) {
    const r = parseNumber(raw, RANGES[key]);
    return r.error ? { value: raw, error: r.error } : { value: r.value };
  }
  if (MAX_LEN[key] && raw.length > MAX_LEN[key]) {
    return { value: raw, error: `Longer than ${MAX_LEN[key]} characters.` };
  }
  return { value: raw };
}

// Check every row. `records` are arrays of cells in header order; the first
// data row is spreadsheet row 2. Returns
//   { rows: [{ row, cells: {key: {raw, value, error?, warning?}} }],
//     errorCount, warningCount, fatal: [message] }
// options.fillDates: fill a blank strand.date from the date in the STSSN.
export function checkRows(headers, records, today = new Date(), firstRow = 2, options = {}) {
  const { fillDates = true } = options;
  const { map, ignored, fatal } = mapHeaders(headers);
  const keys = map.filter(Boolean);
  const rows = [];

  if (!fatal.length) {
    records.forEach((cells, i) => {
      const row = { row: i + firstRow, cells: {} };
      map.forEach((key, c) => {
        if (!key) return;
        const raw = cells[c] ?? '';
        row.cells[key] = { raw: String(raw), ...checkCell(key, raw, today) };
      });
      rows.push(row);
    });

    // The STSSN carries the stranding date. Fill blank dates from it (if
    // asked), and flag a date that disagrees with it.
    let filled = 0;
    for (const row of rows) {
      const id = row.cells.stssn;
      const fromId = id && !id.error ? dateFromStssn(id.value, today) : null;
      if (!fromId) continue;
      const sd = row.cells.strand_date;
      if (sd && sd.value && !sd.error) {
        if (sd.value !== fromId) sd.warning = `Differs from the date in the STSSN (${fromId}).`;
      } else if (fillDates && (!sd || sd.value === '')) {
        row.cells.strand_date = { raw: sd?.raw ?? '', value: fromId, fixed: 'Filled from the date in the STSSN.' };
        filled++;
      }
    }
    if (filled && !keys.includes('strand_date')) keys.splice(Math.min(3, keys.length), 0, 'strand_date');

    // Duplicate STSSNs within the file: flag every copy.
    const byId = new Map();
    for (const row of rows) {
      const id = row.cells.stssn?.value;
      if (!id) continue;
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(row);
    }
    for (const [, list] of byId) {
      if (list.length < 2) continue;
      const where = list.map((r) => r.row).join(', ');
      for (const row of list) {
        row.cells.stssn.error = `Duplicate STSSN in this file (rows ${where}).`;
        delete row.cells.stssn.warning;
      }
    }

    // An image link belongs to one turtle. The same link on two rows is
    // almost always a copy-paste slip, so every copy is an error.
    const byLink = new Map();
    for (const row of rows) {
      if (!row.cells.raw_image?.value || row.cells.raw_image.error) continue;
      for (const link of new Set(splitList(row.cells.raw_image.value).map(linkKey))) {
        if (!byLink.has(link)) byLink.set(link, []);
        byLink.get(link).push(row);
      }
    }
    for (const [, list] of byLink) {
      if (list.length < 2) continue;
      const where = [...new Set(list.map((r) => r.row))].join(', ');
      for (const row of list) {
        row.cells.raw_image.error = `The same image link is on rows ${where}. Each turtle needs its own image.`;
        delete row.cells.raw_image.warning;
      }
    }
    // A folder with no image link saves nothing.
    for (const row of rows) {
      const folder = row.cells.image_folder;
      if (folder?.value && !folder.error && !row.cells.raw_image?.value) {
        folder.warning = 'No consensus.image link on this row, so the folder is not saved.';
      }
    }

    if (rows.length === 0) fatal.push('The file has headers but no data rows.');
    if (rows.length > MAX_ROWS) {
      fatal.push(`${rows.length} rows. At most ${MAX_ROWS} per import: split the file into batches.`);
    }
  }

  let errorCount = 0;
  let warningCount = 0;
  let fixCount = 0;
  for (const row of rows) {
    for (const cell of Object.values(row.cells)) {
      if (cell.error) errorCount++;
      else if (cell.warning) warningCount++;
      if (cell.fixed) fixCount++;
    }
  }
  // File-level warnings: things missing from every row at once.
  const notices = [];
  const undated = rows.filter((r) => !r.cells.strand_date?.value).length;
  if (!fatal.length && keys.includes('strand_date') && undated && fillDates) {
    notices.push(`${undated} row${undated === 1 ? ' has' : 's have'} no strand date, even from the STSSN.`);
  }
  if (!fatal.length && !keys.includes('strand_date')) {
    notices.push(keys.length && ignored.some((i) => /^strand\W*(year|mo)/i.test(i.header))
      ? 'No strand.date column: strand.year and strand.mo are not imported, so new samples will have no strand date. Add a strand.date column with full dates where they are known.'
      : 'No strand.date column: new samples will have no strand date.');
  }
  return { keys, ignored, rows, errorCount, warningCount, fixCount, fatal, notices };
}

// What import_samples() receives: non-blank values only, plus the row number.
// Blank cells are left out, so on an update they never erase stored data, and
// on an insert species and sex fall back to 'u' in the database. A folder
// without an image link is dropped (it was warned about).
export function toPayload(rows) {
  return rows.map((row) => {
    const out = { _row: row.row };
    for (const [key, cell] of Object.entries(row.cells)) {
      if (cell.value !== '') out[key] = cell.value;
    }
    if (!out.raw_image) delete out.image_folder;
    return out;
  });
}

// The template file's contents: headers only. An example row would get
// imported by someone who forgot to delete it.
export const templateCsv = () => COLUMNS.map((c) => c.label).join(',') + '\r\n';
