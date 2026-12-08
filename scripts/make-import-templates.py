"""Rebuild the Excel import templates in assets/ (standard library only).

    python scripts/make-import-templates.py

Each workbook has a "Data" sheet (frozen header row, a tip and, where it helps,
a dropdown on every column) and a "How to use" sheet. When an import column or
rule changes in js/import-rules.js or js/child-import-rules.js, change it here
too, re-run, and update the matching assets/import-*.csv header.
"""
import os, sys, zipfile
from xml.sax.saxutils import escape

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets')

def col(i):
    s = ''
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s

def attr(s):
    return escape(s, {'"': '&quot;'})

# kind: list | whole | decimal | None ; strict=False lets other values through with a warning
def C(header, required, width, tip, kind=None, values=None, lo=None, hi=None, text=False, strict=False, example=''):
    return dict(header=header, required=required, width=width, tip=tip, kind=kind,
                values=values, lo=lo, hi=hi, text=text, strict=strict, example=example)

SAMPLES = dict(
    file='import-template.xlsx', what='sample', rows=1000, tab='Samples',
    cols=[
        C('stssn.id', True, 18, 'Initials + date + sequence, e.g. ABC20240612-01. Only the STSSN: no sides, notes or network IDs. Start with * to keep an unusual legacy ID exactly as written.', text=True, example='ABC20240612-01'),
        C('species', True, 10, 'cc Loggerhead, cm Green, dc Leatherback, ei Hawksbill, lk Kemp\'s ridley, u Unknown. The common name also works. Blank = u.', 'list', ['cc', 'cm', 'dc', 'ei', 'lk', 'u'], example='lk'),
        C('sex', False, 8, 'f, m or u. Female / Male / Unknown also work. Blank = u.', 'list', ['f', 'm', 'u'], example='f'),
        C('strand.date', False, 12, 'Full date, e.g. 6/12/2024. Leave blank if the day is unknown: the page can fill it from the STSSN.', example='6/12/2024'),
        C('state', False, 8, 'Two-letter state code, e.g. FL.', example='FL'),
        C('strand.SCL', False, 11, 'Straight carapace length, cm (2 to 250).', 'decimal', lo=2, hi=250, example='32.4'),
        C('strand.CCL', False, 11, 'Curved carapace length, cm (2 to 250).', 'decimal', lo=2, hi=250, example='34.1'),
        C('strand.SCW', False, 11, 'Straight carapace width, cm (1 to 200).', 'decimal', lo=1, hi=200),
        C('decomposition', False, 14, 'Decomposition code, a whole number 0 to 5.', 'whole', lo=0, hi=5),
        C('collaborator', False, 18, 'Who provided the sample. Text; commas are fine.'),
        C('gamm.id', False, 12, 'GAMM ID, if any.', text=True),
        C('humerus sampled', False, 16, 'Which humerus was sampled: left, right, left & right or unknown.', 'list', ['left', 'right', 'left & right', 'unknown'], example='left'),
        C('rings.consensus', False, 15, 'Consensus ring count, a whole number 0 to 150.', 'whole', lo=0, hi=150),
        C('annulus.consensus', False, 17, 'Consensus annulus, a number 0 to 100.', 'decimal', lo=0, hi=100),
        C('humerus.diameter', False, 16, 'Humerus diameter, a number 0 to 200.', 'decimal', lo=0, hi=200),
        C('consensus.image', False, 30, 'Dropbox link to the consensus image FILE (right-click > Copy link). Several links: separate with ;. Blank = no image.'),
        C('image.folder', False, 30, 'Dropbox link to the FOLDER the image is in. Only saved together with a consensus.image link.'),
        C('other.id', False, 22, 'Stranding-network IDs (VAQS..., DT23-...). Several: separate with ; (not commas). Only ever added, never removed.', text=True),
    ],
    notes=[
        'An STSSN already in the database is refused unless you tick "Update existing samples". With it ticked, only filled cells are written: a blank cell never erases anything.',
        'Images: the dry run checks every Dropbox link opens. After the import the page copies each image into secure storage. Keep the page open until it says done.',
        'Columns the importer doesn\'t know are listed as "Not imported" and skipped, so extra columns of your own are fine.',
    ],
)

READINGS = dict(
    file='import-age-readings.xlsx', what='age reading', rows=1000, tab='Age readings',
    cols=[
        C('stssn.id', True, 18, 'The sample\'s STSSN. It must already be in the database.', text=True, example='ABC20240612-01'),
        C('reader', False, 26, 'The reader\'s email or full name, as on their account. Blank = you. Each reader needs an account.'),
        C('rings', True, 8, 'Ring count, a whole number 0 or more.', 'whole', lo=0, hi=1000, example='7'),
        C('annulus', True, 9, 'Annulus, a number 0 or more.', 'decimal', lo=0, hi=100000, example='12.5'),
        C('note', False, 40, 'Optional. Saved as a note on the sample, linked to this reading.'),
    ],
    notes=[
        'One reading per reader per sample. A reader who already has a reading for that sample is refused unless you tick "Update existing readings".',
        'Import the samples first: an STSSN not in the database is refused, and an alternate ID is refused with the STSSN to use instead.',
    ],
)

EXTRAS = dict(
    file='import-extra-samples.xlsx', what='extra sample', rows=2000, tab='Extra samples',
    cols=[
        C('stssn.id', True, 18, 'The sample\'s STSSN. It must already be in the database.', text=True, example='ABC20240612-01'),
        C('sample.type', True, 18, 'What was kept: sia_section, bone_ends, skeleto_section, extra_whole_bone, muscle, epidermis, barnacle or other.', 'list',
          ['sia_section', 'bone_ends', 'skeleto_section', 'extra_whole_bone', 'muscle', 'epidermis', 'barnacle', 'other'], example='sia_section'),
        C('location', True, 16, 'Where it is stored, e.g. LK.DB.1.2.', text=True, example='LK.DB.1.2'),
        C('side', False, 8, 'left or right (L / R also work). Blank if not applicable.', 'list', ['left', 'right']),
        C('processed', False, 10, 'y, n or blank.', 'list', ['y', 'n']),
    ],
    notes=[
        'Instead of this layout you can import the lab\'s inventory sheet as it is: stssn.id plus columns such as bone ends, skeleto section, SIA section, muscle, epidermis, barnacle. Each filled cell becomes one extra sample stored at the location in the cell.',
        'An extra sample already recorded (same STSSN, type, location and side) is refused, so importing the same sheet twice adds nothing.',
        'Import the samples first: an STSSN not in the database is refused.',
    ],
)

STYLES = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="4">
<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="14"/><name val="Calibri"/><family val="2"/></font>
<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>
</fonts>
<fills count="4">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF1F5C4A"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE8F0EC"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>
<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="3" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>'''

HEAD, TEXT, WRAP, TITLE, THEAD, BOLDWRAP = 1, 2, 3, 4, 5, 6

def cell(ref, value, style=0):
    s = f' s="{style}"' if style else ''
    if value == '' or value is None:
        return f'<c r="{ref}"{s}/>'
    return f'<c r="{ref}"{s} t="inlineStr"><is><t xml:space="preserve">{escape(str(value))}</t></is></c>'

def data_sheet(spec):
    cols = spec['cols']
    last = spec['rows'] + 1
    widths = ''.join(f'<col min="{i+1}" max="{i+1}" width="{c["width"]}" customWidth="1"'
                     + (f' style="{TEXT}"' if c['text'] else '') + '/>' for i, c in enumerate(cols))
    header = ''.join(cell(f'{col(i)}1', c['header'], HEAD) for i, c in enumerate(cols))
    dvs = []
    for i, c in enumerate(cols):
        rng = f'{col(i)}1:{col(i)}{last}'
        title = (c['header'] + (' (required)' if c['required'] else ''))[:32]
        common = f'showInputMessage="1" promptTitle="{attr(title)}" prompt="{attr(c["tip"][:255])}" sqref="{rng}"'
        if c['kind'] == 'list':
            f1 = '"' + ','.join(c['values']) + '"'
            style = '' if c['strict'] else ' errorStyle="warning"'
            dvs.append(f'<dataValidation type="list"{style} allowBlank="1" showErrorMessage="1" '
                       f'errorTitle="Not in the list" error="{attr("Expected one of: " + ", ".join(c["values"]) + ". Click Yes to keep your value anyway.")}" '
                       f'{common}><formula1>{escape(f1)}</formula1></dataValidation>')
        elif c['kind'] in ('whole', 'decimal'):
            rng2 = f'{col(i)}2:{col(i)}{last}'
            dvs.append(f'<dataValidation type="none" allowBlank="1" {common.replace(rng, col(i) + "1")}/>')
            dvs.append(f'<dataValidation type="{c["kind"]}" errorStyle="warning" operator="between" allowBlank="1" showErrorMessage="1" '
                       f'errorTitle="Check the value" error="{attr(c["tip"][:200] + " Click Yes to keep it anyway.")}" '
                       f'showInputMessage="1" promptTitle="{attr(title)}" prompt="{attr(c["tip"][:255])}" sqref="{rng2}">'
                       f'<formula1>{c["lo"]}</formula1><formula2>{c["hi"]}</formula2></dataValidation>')
        else:
            dvs.append(f'<dataValidation type="none" allowBlank="1" {common}/>')
    return f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0" tabSelected="1"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>{widths}</cols>
<sheetData><row r="1">{header}</row></sheetData>
<dataValidations count="{len(dvs)}">{''.join(dvs)}</dataValidations>
<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
</worksheet>'''

def help_sheet(spec):
    rows = []
    def add(a='', b='', c='', sa=0, sb=0, sc=0):
        rows.append((a, b, c, sa, sb, sc))
    what = spec['what']
    add(f'RamirezDB import template: {spec["tab"].lower()}', sa=TITLE)
    add()
    add('How to use it', sa=BOLDWRAP)
    for n, s in enumerate([
        f'Fill in the Data sheet, one {what} per row. Keep the header row exactly as it is. Click any cell to see what goes in that column.',
        'Save the Data sheet: File > Save As > CSV UTF-8 (Comma delimited) (*.csv). Excel warns that only the current sheet is saved: that is expected, click OK. Plain "CSV" garbles accented letters.',
        f'On the website: Import > {spec["tab"]} > choose the CSV file. Every problem is listed with its row. Fix it here, save as CSV again and choose the file again.',
        'Click Dry run (the database checks every row and saves nothing), then Import. All rows are saved, or none are.',
        'Write down the batch number it reports, with the file name: it is how an import is found or undone.',
    ], 1):
        add(f'{n}. {s}', sa=WRAP)
    add(f'At most {spec["rows"]} rows per file. Split bigger sheets and import each part.', sa=WRAP)
    add()
    add('Column', 'Required', 'What to enter', THEAD, THEAD, THEAD)
    for c in spec['cols']:
        tip = c['tip'] + (f' Example: {c["example"]}' if c['example'] else '')
        add(c['header'], 'yes' if c['required'] else '', tip, BOLDWRAP, WRAP, WRAP)
    add()
    add('Good to know', sa=BOLDWRAP)
    for s in spec['notes']:
        add(s, sa=WRAP)
    add()
    add('Full guide: docs/import.md in the RamirezDB repository.', sa=WRAP)

    out = []
    for r, (a, b, c, sa, sb, sc) in enumerate(rows, 1):
        cells = cell(f'A{r}', a, sa)
        if b or c or sb:
            cells += cell(f'B{r}', b, sb) + cell(f'C{r}', c, sc)
        prose = a and not b and not c
        chars, width = (len(a), 125) if prose else (len(c), 98)
        lines = max(1, -(-chars // width))
        ht = 20 if sa == TITLE else 15 * lines
        out.append(f'<row r="{r}" ht="{ht}" customHeight="1">{cells}</row>')
    # Prose rows (only column A) span A:C so they wrap across the sheet.
    merges = [f'A{r}:C{r}' for r, (a, b, c, *_ ) in enumerate(rows, 1) if a and not b and not c]
    return f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols><col min="1" max="1" width="20" customWidth="1"/><col min="2" max="2" width="10" customWidth="1"/><col min="3" max="3" width="80" customWidth="1"/></cols>
<sheetData>{''.join(out)}</sheetData>
<mergeCells count="{len(merges)}">{''.join(f'<mergeCell ref="{m}"/>' for m in merges)}</mergeCells>
<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>
</worksheet>'''

def build(spec):
    files = {
        '[Content_Types].xml': '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>''',
        '_rels/.rels': '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>''',
        'xl/workbook.xml': '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<bookViews><workbookView activeTab="0"/></bookViews>
<sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="How to use" sheetId="2" r:id="rId2"/></sheets>
</workbook>''',
        'xl/_rels/workbook.xml.rels': '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>''',
        'xl/styles.xml': STYLES,
        'xl/worksheets/sheet1.xml': data_sheet(spec),
        'xl/worksheets/sheet2.xml': help_sheet(spec),
    }
    path = f'{OUT}/{spec["file"]}'
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, body in files.items():
            z.writestr(name, body)
    print('wrote', path)

for s in (SAMPLES, READINGS, EXTRAS):
    build(s)
