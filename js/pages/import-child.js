import Papa from 'https://esm.sh/papaparse@5.4.1';
import { supabase } from '../supabase.js';
import { requireRole } from '../auth.js';
import { renderShell } from '../shell.js';
import { KINDS, checkChildRows, toChildPayload, labelOf, findHeaderRow } from '../child-import-rules.js';

// CSV import of age readings or extra samples, keyed by STSSN. Same flow as
// the samples import: check in the browser, dry run, then commit; all rows or
// none. The rpcs (0010) are security invoker, so the insert policies decide.
const PREVIEW_CLEAN_ROWS = 50;

const TEXT = {
  readings: {
    intro: 'Add age readings for samples already in the database, one reading per row. '
      + 'Each row names the sample by STSSN and the reader by email or full name.',
    steps: [
      'Start from the <a href="assets/import-age-readings.xlsx" download>Excel template</a> (also as <a href="assets/import-age-readings.csv" download>CSV</a>): stssn.id, reader, rings, annulus, note.',
      '<strong>reader</strong>: the reader\'s email or full name, as on their account. Leave it blank for your own readings. Each reader needs an account.',
      '<strong>note</strong> is optional; it is saved as a note on the sample and linked to the reading.',
      'Save as <strong>CSV UTF-8</strong>, choose the file, run a dry run, then import. All rows are saved, or none are.',
    ],
  },
  extras: {
    intro: 'Record where extra samples (bone sections, tissue) are stored, for samples already in the database.',
    steps: [
      'Either one row per extra sample, from the <a href="assets/import-extra-samples.xlsx" download>Excel template</a> (also as <a href="assets/import-extra-samples.csv" download>CSV</a>): stssn.id, sample.type, location, side, processed (y/n).',
      'Or the lab\'s inventory layout (as in LK_Inventory): stssn.id plus columns such as <strong>bone ends, skeleto section, SIA section, muscle, epidermis, barnacle</strong>. Each filled cell is one extra sample, stored at the location in the cell. Other columns are ignored and listed.',
      'An extra sample already recorded for that STSSN (same type, location and side) is an error, so importing the same sheet twice adds nothing.',
      'Save as <strong>CSV UTF-8</strong>, choose the file, run a dry run, then import. All rows are saved, or none are.',
    ],
  },
};

const profile = await requireRole(['personnel', 'admin']);
const kind = new URLSearchParams(location.search).get('kind') === 'extras' ? 'extras' : 'readings';
if (profile) {
  renderShell(profile);
  main();
}


function main() {
  const spec = KINDS[kind];
  document.title = `Import ${spec.title.toLowerCase()} · RamirezDB`;
  document.getElementById('title').textContent = `Import ${spec.title.toLowerCase()}`;
  document.getElementById('intro').textContent = TEXT[kind].intro;
  document.getElementById('steps').innerHTML = TEXT[kind].steps.map((s) => `<li>${s}</li>`).join('');
  for (const a of document.querySelectorAll('.tabs a')) {
    if (a.dataset.kind === kind) a.setAttribute('aria-current', 'page');
  }
  document.getElementById('update-field').hidden = !spec.hasUpdate;

  const fileInput = document.getElementById('file');
  const updateBox = document.getElementById('update-existing');
  const dryBtn = document.getElementById('dry-run');
  const commitBtn = document.getElementById('commit');
  const statusEl = document.getElementById('status');
  const resultEl = document.getElementById('result');
  const summaryEl = document.getElementById('summary');
  const fatalEl = document.getElementById('fatal');
  const errorList = document.getElementById('errors');
  const errorSection = document.getElementById('errors-section');
  const previewSection = document.getElementById('preview-section');
  const table = document.getElementById('preview');

  let checked = null;
  let fileName = null;
  let dryRunPassed = false;

  fileInput.addEventListener('change', () => loadFile(fileInput.files[0]));
  updateBox.addEventListener('change', () => { dryRunPassed = false; if (checked) render([]); });
  dryBtn.addEventListener('click', () => send(true));
  commitBtn.addEventListener('click', () => send(false));

  async function loadFile(file) {
    reset();
    if (!file) return;
    fileName = file.name;
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (head[0] === 0x50 && head[1] === 0x4b) {
      return showFatal(['This is an Excel workbook, not a CSV. In Excel, open the sheet with your rows (the template's Data sheet), then File → Save As → "CSV UTF-8 (Comma delimited)" and choose that file.']);
    }
    const text = await file.text();
    if (text.includes('�')) {
      return showFatal(['The file isn\'t UTF-8. In Excel: File → Save As → "CSV UTF-8 (Comma delimited)", not plain "CSV".']);
    }
    const parsed = Papa.parse(text, { skipEmptyLines: 'greedy' });
    const fatal = parsed.errors.filter((e) => e.type !== 'Delimiter').slice(0, 5)
      .map((e) => `Row ${(e.row ?? 0) + 1}: ${e.message}`);
    if (fatal.length) return showFatal(['The file could not be read as CSV.', ...fatal]);
    if (!parsed.data.length) return showFatal(['The file is empty.']);

    const h = findHeaderRow(parsed.data, kind);
    const [headers, ...records] = parsed.data.slice(h);
    checked = checkChildRows(kind, headers, records, new Date(), h + 2);
    if (checked.fatal.length) { showFatal(checked.fatal); checked = null; return; }
    render([]);
  }

  function reset() {
    checked = null;
    fileName = null;
    dryRunPassed = false;
    fatalEl.hidden = true;
    resultEl.hidden = true;
    errorSection.hidden = true;
    previewSection.hidden = true;
    summaryEl.textContent = '';
    statusEl.textContent = '';
    dryBtn.disabled = true;
    commitBtn.disabled = true;
  }

  function showFatal(messages) {
    fatalEl.replaceChildren(...messages.map((m) => Object.assign(document.createElement('p'), { textContent: m })));
    fatalEl.hidden = false;
  }

  // serverErrors: [{ row, stssn, column, message }] from the rpc.
  function render(serverErrors) {
    const { rows, ignored, errorCount, warningCount } = checked;
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r.cells)))];
    keys.sort((a, b) => spec.columns.findIndex((c) => c.key === a) - spec.columns.findIndex((c) => c.key === b));

    const parts = [`${rows.length} ${spec.noun}${rows.length === 1 ? '' : 's'} in ${fileName}.`];
    if (ignored.length) parts.push(`Not imported: ${ignored.map((i) => `"${i.header}"`).join(', ')}.`);
    parts.push(...checked.notices);
    summaryEl.textContent = parts.join(' ');

    const items = [];
    for (const row of rows) {
      for (const [key, cell] of Object.entries(row.cells)) {
        if (cell.error) items.push(['error', row.row, key, cell.raw, cell.error]);
      }
    }
    for (const e of serverErrors) items.push(['error', e.row, e.column ?? null, e.stssn ?? '', e.message]);
    for (const row of rows) {
      for (const [key, cell] of Object.entries(row.cells)) {
        if (!cell.error && cell.warning) items.push(['warning', row.row, key, cell.raw, cell.warning]);
        if (!cell.error && cell.fixed) items.push(['fixed', row.row, key, cell.raw, `${cell.fixed} → ${cell.value}`]);
      }
    }
    errorList.replaceChildren(...items.map(([k, rowNo, key, raw, message]) => {
      const li = document.createElement('li');
      li.className = k === 'error' ? 'error' : 'warn';
      const where = key ? `Row ${rowNo}, ${labelOf(kind, key)}` : `Row ${rowNo}`;
      const label = k === 'error' ? 'Error' : k === 'warning' ? 'Warning' : 'Fixed';
      li.textContent = `${label} · ${where}${raw ? ` ("${String(raw).trim()}")` : ''}: ${message}`;
      return li;
    }));
    const totalErrors = errorCount + serverErrors.length;
    document.getElementById('errors-heading').textContent =
      `${totalErrors} error${totalErrors === 1 ? '' : 's'}, ${warningCount} warning${warningCount === 1 ? '' : 's'}`;
    errorSection.hidden = items.length === 0;

    // Preview
    const byRow = new Map();
    for (const e of serverErrors) {
      if (!byRow.has(e.row)) byRow.set(e.row, []);
      byRow.get(e.row).push(e);
    }
    const tr0 = document.createElement('tr');
    for (const label of ['Row', ...keys.map((k) => labelOf(kind, k))]) {
      tr0.append(Object.assign(document.createElement('th'), { textContent: label }));
    }
    table.tHead.replaceChildren(tr0);
    let clean = 0;
    const trs = [];
    for (const row of rows) {
      const srv = byRow.get(row.row) ?? [];
      const problem = srv.length || Object.values(row.cells).some((c) => c.error || c.warning || c.fixed);
      if (!problem && clean++ >= PREVIEW_CLEAN_ROWS) continue;
      const tr = document.createElement('tr');
      const n = Object.assign(document.createElement('td'), { textContent: row.row });
      if (srv.some((e) => !e.column)) n.className = 'cell-bad';
      tr.append(n);
      for (const key of keys) {
        const cell = row.cells[key] ?? { raw: '', value: '' };
        const td = document.createElement('td');
        td.textContent = cell.fixed && !cell.error ? `${String(cell.raw).trim()} → ${cell.value}` : String(cell.raw ?? '').trim();
        const s = srv.find((e) => e.column === key);
        if (cell.error || s) { td.className = 'cell-bad'; td.title = cell.error || s.message; }
        else if (cell.warning) { td.className = 'cell-warn'; td.title = cell.warning; }
        else if (cell.fixed) { td.className = 'cell-fixed'; td.title = cell.fixed; }
        tr.append(td);
      }
      trs.push(tr);
    }
    table.tBodies[0].replaceChildren(...trs);
    const hidden = Math.max(0, clean - PREVIEW_CLEAN_ROWS);
    document.getElementById('preview-note').textContent = hidden
      ? `Showing every row with a problem and the first ${PREVIEW_CLEAN_ROWS} clean rows (${hidden} more not shown).`
      : 'Showing every row.';
    previewSection.hidden = false;

    dryBtn.disabled = errorCount > 0;
    commitBtn.disabled = !dryRunPassed;
    statusEl.textContent = errorCount > 0
      ? 'Fix the errors in the spreadsheet, save it as CSV UTF-8 again, and choose it again.'
      : dryRunPassed ? 'Dry run passed. Nothing has been saved yet.'
      : 'Checks passed in the browser. Run a dry run to check against the database.';
  }

  async function send(dryRun) {
    if (!checked) return;
    dryBtn.disabled = true;
    commitBtn.disabled = true;
    fileInput.disabled = true;
    updateBox.disabled = true;
    resultEl.hidden = true;
    statusEl.textContent = dryRun ? 'Dry run…' : 'Importing…';

    const args = { rows: toChildPayload(checked.rows), dry_run: dryRun, file_name: fileName };
    if (spec.hasUpdate) args.update_existing = updateBox.checked;
    const { data, error } = await supabase.rpc(spec.rpc, args);

    fileInput.disabled = false;
    updateBox.disabled = false;
    if (error) {
      dryRunPassed = false;
      statusEl.textContent = error.code === '42501'
        ? 'Your account can\'t import. Only personnel and admins can.'
        : 'The import failed: ' + error.message;
      dryBtn.disabled = false;
      return;
    }
    if (!data.ok) {
      dryRunPassed = false;
      render(data.errors);
      statusEl.textContent = `The database found ${data.errors.length} problem${data.errors.length === 1 ? '' : 's'}. Nothing was saved.`;
      return;
    }
    const upd = data.updated ? `, ${data.updated} updated` : '';
    if (dryRun) {
      dryRunPassed = true;
      render([]);
      showResult(`Dry run passed: ${data.added} would be added${upd}. Nothing has been saved yet.`);
      return;
    }
    dryRunPassed = false;
    checked = null;
    dryBtn.disabled = true;
    commitBtn.disabled = true;
    showResult(`${data.added} added${upd}, batch #${data.batch}. Write the batch number down: it identifies this import if it ever needs undoing.`);
    statusEl.textContent = 'Done. Choose another file to import more.';
  }

  function showResult(text) {
    resultEl.textContent = text;
    resultEl.hidden = false;
  }
}
