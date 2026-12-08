# Importing from a spreadsheet

The **Import** page adds many samples, age readings or extra samples at once
from a spreadsheet. Each import saves every row or none, and gets a batch
number so it can be found and undone later.

## Steps

1. **Download the template** for what you're importing:
   [samples](../assets/import-template.xlsx),
   [age readings](../assets/import-age-readings.xlsx) or
   [extra samples](../assets/import-extra-samples.xlsx) (also linked on each
   Import tab). Click any cell to see what goes in that column. Your own sheet
   works too if its headers match the [columns](#sample-columns) below.
2. **Save as CSV UTF-8.** In Excel: File → Save As → **CSV UTF-8 (Comma
   delimited)**, with the Data sheet open. Excel warns that only one sheet is
   saved: click OK. Plain "CSV" garbles accented letters and is refused.
3. **Choose the file** on the Import page. Every problem is listed and
   highlighted. Fix it in the spreadsheet, save again, and choose the file
   again. Nothing is saved yet.
4. **Dry run.** The database checks every row, and still saves nothing.
5. **Import.** It reports something like "212 added, batch #451". Write the
   batch number down with the file name: it's how an import is found or undone.

At most 1000 rows per file (2000 for extra samples). Split bigger sheets.

## Samples

### Rules

- **One header row, one row per turtle.** Title rows above the headers are
  skipped.
- **`stssn.id` holds only the STSSN**: initials + date + sequence, such as
  `ABC20240612-01`. No sides, `-restained`, initials in brackets or `?`. A side
  goes in `humerus sampled`.
- **Stranding-network IDs** (VAQS…, ST2015-…) aren't STSSNs. Put them in
  `other.id`. If one is already known, the dry run names its STSSN.
- **Always fill `species`**, even on a single-species sheet. A blank cell saves
  the turtle as unknown.
- **`strand.date` must be a full date.** Leave it blank if the day isn't known;
  the page can fill it from the date in the STSSN.
- **Existing samples:** an STSSN already in the database is an error, so
  nothing is overwritten by accident. Tick **Update existing samples** to
  change them. Only filled cells are written; a blank cell never erases
  anything.
- **Images:** put the Dropbox link to the image file in `consensus.image`
  (right-click the file in Dropbox → Copy link) and its folder link in
  `image.folder`. Each image belongs to one turtle. After the import, the page
  copies the images into secure storage: **keep it open until it says done.**

### Automatic fixes

The page fixes common problems and shows each fix in green. Nothing is changed
silently.

| In the file | Saved as |
| --- | --- |
| `ABC990612-01` (two-digit year) | `ABC19990612-01` |
| `ABC240103_01` (underscore) | `ABC20240103-01` |
| `abc 240103-01` (space, lowercase) | `ABC20240103-01` |
| `Kemp's ridley`, `Female` | `lk`, `f` |
| `6/12/2024` | 2024-06-12 |
| `FL(FG)` | `FL` (with a warning) |

To keep an unusual legacy ID exactly as written, start it with `*`
(`*ABC-SPECIAL-01`).

### Sample columns

Headers are matched ignoring case, spaces and punctuation. `stssn.id` and
`species` are required.

| Header | Also accepted | What to enter |
| --- | --- | --- |
| stssn.id | STSSN, Field ID | The STSSN, e.g. `ABC20240612-01` |
| species | Sp, Species code | `cc`, `cm`, `dc`, `ei`, `lk`, `u`, or the common name |
| sex | Gender | `f`, `m`, `u`, or Female / Male / Unknown |
| strand.date | Strand date, Date | `6/12/2024` or `2024-06-12` |
| state | Strand state, St | Two-letter code, e.g. `FL` |
| strand.SCL | SCL, SCL (cm) | Straight carapace length, cm (2–250) |
| strand.CCL | CCL, CCL (cm) | Curved carapace length, cm (2–250) |
| strand.SCW | SCW, SCW (cm) | Straight carapace width, cm (1–200) |
| decomposition | Decomp, Condition code | Whole number, 0–5 |
| collaborator | Collector | Text |
| gamm.id | GAMM ID | Text |
| humerus sampled | Side, Processed bone | `left`, `right`, `left & right` or `unknown` |
| rings.consensus | Rings, LAGs | Whole number, 0–150 |
| annulus.consensus | Annulus | Number, 0–100 |
| humerus.diameter | Humerus diameter, HD | Number, 0–200 |
| consensus.image | Image link, Dropbox link | Dropbox link to the image file. Several: separate with `;` |
| image.folder | Dropbox folder | Dropbox link to its folder |
| other.id | Alternate ID, Network ID | Network IDs, separated by `;`. Only ever added, never removed |

Other columns, such as `bone.id`, `notes` or `entered by`, are listed as "Not
imported" and skipped.

## Age readings

Columns: `stssn.id` (required), `reader`, `rings` (required), `annulus`
(required), `note`.

- The sample must already be in the database. Import samples first.
- `reader` is the reader's email or full name, as on their account. Leave it
  blank for your own readings.
- One reading per reader per sample. To change existing readings, tick
  **Update existing readings**.

## Extra samples

Columns: `stssn.id`, `sample.type`, `location` (all required), `side`,
`processed` (y/n).

- The sample must already be in the database.
- **The lab's inventory sheets work as they are**: `stssn.id` plus columns
  such as `bone ends`, `skeleto section`, `SIA section`, `muscle`, `epidermis`,
  `barnacle`. Each filled cell becomes one extra sample, stored at the location
  written in the cell.
- An extra sample already recorded is refused, so importing the same sheet
  twice adds nothing.

## Editing in bulk

On **Samples**, **Download CSV** gives the listed samples (filters apply) as
samples, age readings, extra samples or notes, in the same format the Import
page reads. Edit the file and import it back with **Update existing samples**
or **Update existing readings** ticked. Extra samples already recorded are
refused, so send back only new rows. Notes can't be imported.

## Undoing an import

Ask an admin, with the batch number (see the
[admin guide](admin.md#undoing-an-import)).
