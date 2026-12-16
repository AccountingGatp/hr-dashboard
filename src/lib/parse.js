const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

/* ------------------------------------------------------------------ */
/* value helpers                                                       */
/* ------------------------------------------------------------------ */

// "8:11:22" -> 8.1894 | "8:11" -> 8.183 | 0.3549 (excel day fraction) -> 8.517
function toHours(value) {
  if (value === null || value === undefined || value === '') return 0;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    // A duration cell read as a date sits on the Excel epoch (1899-12-30), so
    // whole days past the epoch are hours too: 31:43:39 lands on 1900-01-01.
    const epoch = Date.UTC(1899, 11, 30);
    const days = Math.floor((Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) - epoch) / 86400000);
    return round(days * 24 + value.getHours() + value.getMinutes() / 60 + value.getSeconds() / 3600, 4);
  }
  if (typeof value === 'number') {
    // Excel stores durations as a fraction of a day. Anything under 2 is
    // treated as a day fraction; larger numbers are already hours.
    return value <= 2 ? round(value * 24, 4) : round(value, 4);
  }
  const text = String(value).trim();
  if (!text) return 0;
  if (text.includes(':')) {
    const parts = text.split(':').map((p) => parseFloat(p) || 0);
    const [h = 0, m = 0, s = 0] = parts;
    return round(h + m / 60 + s / 3600, 4);
  }
  const num = parseFloat(text.replace(/[^0-9.\-]/g, ''));
  if (Number.isNaN(num)) return 0;
  return num <= 2 ? round(num * 24, 4) : round(num, 4);
}

// "36%" -> 36 | 0.36 -> 36 | 36 -> 36
function toPercent(value) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return round(value <= 1 ? value * 100 : value, 2);
  const text = String(value).trim();
  const num = parseFloat(text.replace(/[^0-9.\-]/g, ''));
  if (Number.isNaN(num)) return 0;
  if (text.includes('%')) return round(num, 2);
  return round(num <= 1 ? num * 100 : num, 2);
}

// 8.1894 -> "8:11:22"
function hoursToText(hours) {
  const total = Math.round((Number(hours) || 0) * 3600);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Excel serial, Date, or text -> YYYY-MM-DD (or '' when it isn't a date). */
function toDateKey(value) {
  if (value === null || value === undefined || value === '') return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  if (typeof value === 'number') {
    // Excel day serial: 1 = 1900-01-01, with the well-known 1900 leap bug.
    if (value < 20000 || value > 60000) return '';
    const ms = Math.round((value - 25569) * 86400000);
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const text = String(value).trim();
  let m = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/); // dd/mm/yyyy
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return '';
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function round(n, d) {
  const f = Math.pow(10, d);
  return Math.round(n * f) / f;
}

/* ------------------------------------------------------------------ */
/* sheet -> rows                                                       */
/* ------------------------------------------------------------------ */

const NAME_HINTS = /(grouped by member|^member$|^name$|employee|team member|user)/i;
const TIME_HINTS = /(^time$|total time|hours|duration)/i;
const ACTIVITY_HINTS = /(activity|efficiency)/i;
const DATE_HINTS = /(^date$|work date|day)/i;
const PROJECT_HINTS = /(^project$|^task$|client)/i;

const SKIP_NAMES = /^(total|totals|grand total|grouped by member|member|name)$/i;

function findHeader(grid) {
  for (let r = 0; r < Math.min(grid.length, 25); r++) {
    const row = (grid[r] || []).map((c) => String(c ?? '').trim());
    const nameIdx = row.findIndex((c) => NAME_HINTS.test(c));
    // "TIME" appears twice in some exports (text and decimal) — the first wins.
    const timeIdx = row.findIndex((c) => TIME_HINTS.test(c));
    if (nameIdx !== -1 && timeIdx !== -1) {
      return {
        headerRow: r,
        nameIdx,
        timeIdx,
        activityIdx: row.findIndex((c) => ACTIVITY_HINTS.test(c)),
        dateIdx: row.findIndex((c) => DATE_HINTS.test(c)),
        projectIdx: row.findIndex((c) => PROJECT_HINTS.test(c)),
      };
    }
  }
  return null;
}

/**
 * Reads a Hubstaff export and returns one entry per day found.
 *
 * A file with no date column is a single day (the caller supplies the date).
 * A file with a date column is split into a day per date, which is how a
 * multi-day export or a historical log gets imported in one go.
 *
 * Options:
 *   sheet            read this sheet only, instead of hunting for the first match
 *   minMembersPerDay drop days holding fewer than this many people (a log with a
 *                    fill-down date column produces one bogus day per row)
 *   onDuplicate      'sum' adds a repeated person's time together and
 *                    time-weights their activity — right for project-level rows.
 *                    'first' keeps the first and ignores the rest — right for
 *                    member-level rows, where a repeat means a double paste.
 *                    Default: 'sum' when the sheet has a project column.
 */
function parseDays(filePath, options = {}) {
  const wb = Buffer.isBuffer(filePath) ? XLSX.read(filePath, { type: 'buffer', cellDates: false, raw: true }) : XLSX.readFile(filePath, { cellDates: false, raw: true });
  const sheetNames = options.sheet ? [options.sheet] : wb.SheetNames;

  for (const sheetName of sheetNames) {
    if (!wb.Sheets[sheetName]) continue;
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], {
      header: 1,
      blankrows: false,
      raw: true,
      defval: '',
    });
    const found = findHeader(grid);
    if (!found) continue;

    const { headerRow, nameIdx, timeIdx, activityIdx, dateIdx, projectIdx } = found;
    const mode = options.onDuplicate || (projectIdx !== -1 ? 'sum' : 'first');
    const minMembers = Math.max(Number(options.minMembersPerDay) || 1, 1);

    const days = new Map(); // dateKey -> Map(lowerName -> row)
    let duplicatesIgnored = 0;
    let undatedRows = 0;

    for (let r = headerRow + 1; r < grid.length; r++) {
      const row = grid[r] || [];
      const name = String(row[nameIdx] ?? '').trim();
      if (!name || SKIP_NAMES.test(name)) continue;

      const dateKey = dateIdx === -1 ? '' : toDateKey(row[dateIdx]);
      if (dateIdx !== -1 && !dateKey) {
        undatedRows++;
        continue;
      }

      const hours = toHours(row[timeIdx]);
      const activity = activityIdx === -1 ? 0 : toPercent(row[activityIdx]);
      const key = name.toLowerCase();

      if (!days.has(dateKey)) days.set(dateKey, new Map());
      const people = days.get(dateKey);

      if (!people.has(key)) {
        people.set(key, {
          name,
          hours,
          activity,
          timeText:
            typeof row[timeIdx] === 'string' && String(row[timeIdx]).includes(':')
              ? String(row[timeIdx]).trim()
              : hoursToText(hours),
        });
        continue;
      }

      if (mode === 'first') {
        duplicatesIgnored++;
        continue;
      }

      const prev = people.get(key);
      const totalHours = prev.hours + hours;
      prev.activity =
        totalHours > 0 ? round((prev.activity * prev.hours + activity * hours) / totalHours, 2) : prev.activity;
      prev.hours = round(totalHours, 4);
      prev.timeText = hoursToText(prev.hours);
    }

    const all = [...days.entries()].map(([reportDate, people]) => ({
      reportDate,
      rows: [...people.values()],
    }));
    const kept = all.filter((d) => d.rows.length >= minMembers);
    const dropped = all.filter((d) => d.rows.length < minMembers);

    if (kept.length) {
      return {
        sheetName,
        hasDateColumn: dateIdx !== -1,
        days: kept.sort((a, b) => String(a.reportDate).localeCompare(String(b.reportDate))),
        skipped: {
          thinDays: dropped.length,
          thinDayRows: dropped.reduce((s, d) => s + d.rows.length, 0),
          duplicatesIgnored,
          undatedRows,
        },
      };
    }
  }

  throw new Error(
    'Could not find a member/time table in this file. Export the Hubstaff "Time & activities" report grouped by member and try again.'
  );
}

/** Single-day convenience wrapper, kept for the ordinary daily upload. */
function parseReportFile(filePath, options = {}) {
  const result = parseDays(filePath, options);
  if (result.days.length === 1) return { sheetName: result.sheetName, rows: result.days[0].rows };
  // Several days in one file: hand back the newest so old callers stay sane.
  const newest = result.days[result.days.length - 1];
  return { sheetName: result.sheetName, rows: newest.rows };
}

/** Pulls the work day out of the Hubstaff filename, else falls back to yesterday. */
function guessReportDate(fileName) {
  const match = String(fileName || '').match(/(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.REPORT_TIMEZONE || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const d = new Date(today + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Reads the shipped seed file with plain fs, used only on a first, empty database.
 * Accepts either the 3-column seed format (name,email,exclude) or a raw Hubstaff
 * export, where only the member name is available.
 */
function readSeedMembers() {
  const seedPath = path.join(__dirname, '..', '..', 'seed', 'initial-members.csv');
  if (!fs.existsSync(seedPath)) return [];

  const lines = fs.readFileSync(seedPath, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];

  const header = splitCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  const nameIdx = header.findIndex((h) => NAME_HINTS.test(h) || h === 'name');
  const emailIdx = header.findIndex((h) => h.includes('email'));
  // The two per-email-type columns are matched first so the plain "exclude"
  // column below cannot swallow them.
  const excludeActivityIdx = header.findIndex(
    (h) => h.includes('excludeactivity') || h.includes('exclude activity') || h.includes('excludeefficiency')
  );
  const excludeHoursIdx = header.findIndex((h) => h.includes('excludehours') || h.includes('exclude hours'));
  const excludeIdx = header.findIndex(
    (h) => (h.includes('exclude') || h.includes('skip')) && h !== header[excludeActivityIdx] && h !== header[excludeHoursIdx]
  );

  return lines
    .slice(1)
    .map((line) => {
      const cells = splitCsvLine(line);
      const name = String(cells[nameIdx === -1 ? 0 : nameIdx] || '').trim();
      const email = emailIdx === -1 ? '' : String(cells[emailIdx] || '').trim();
      return {
        name,
        email,
        // The "HR" row is a tracker, not a person, so it defaults to skipped.
        exclude: truthy(cells[excludeIdx], excludeIdx) || /^hr$/i.test(name),
        excludeActivity: truthy(cells[excludeActivityIdx], excludeActivityIdx),
        excludeHours: truthy(cells[excludeHoursIdx], excludeHoursIdx),
      };
    })
    .filter((m) => m.name && !SKIP_NAMES.test(m.name));
}

/** A CSV cell counts as "yes" when it reads true / yes / y / 1. */
function truthy(cell, idx) {
  if (idx === -1 || cell === undefined) return false;
  const v = String(cell).trim().toLowerCase();
  return v === 'true' || v === 'yes' || v === 'y' || v === '1';
}

function splitCsvLine(line) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (ch === ',' && !quoted) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

module.exports = {
  parseDays,
  parseReportFile,
  guessReportDate,
  readSeedMembers,
  toHours,
  toPercent,
  toDateKey,
  hoursToText,
};
