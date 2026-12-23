const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

/* ------------------------------------------------------------------ */
/* value helpers                                                       */
/* ------------------------------------------------------------------ */

// Parse unformatted numbers as decimal hours. Only explicit Excel duration
// formats (or an explicitly selected input unit) use day fractions.
function toHours(value, format = '', unit = 'hours') {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  if (value instanceof Date) return null; // Report durations must not be calendar dates.
  const text = String(value).trim();
  if (text.includes(':')) {
    const m = text.match(/^(\d{1,3}):([0-5]\d)(?::([0-5]\d(?:\.\d+)?))?$/);
    if (!m) return null;
    const h = +m[1]+(+m[2])/60+(+(m[3]||0))/3600;
    return h<=24?round(h,6):null;
  }
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const n=Number(text);
  const h=(unit==='excel'||/\[h+\]|h{1,2}:m{1,2}|m{1,2}:s{1,2}/i.test(format))?n*24:n;
  return Number.isFinite(h)&&h>=0&&h<=24?round(h,6):null;
}
function toPercent(value, format = '', unit = 'percent') {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const text=String(value).trim();
  if (!/^\d+(?:\.\d+)?\s*%?$/.test(text)) return null;
  let n=Number(text.replace(/%/g,'').trim());
  if (!text.includes('%') && (unit==='fraction'||format.includes('%'))) n*=100;
  return Number.isFinite(n)&&n>=0&&n<=100?round(n,4):null;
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
function toDateKey(value, order = 'DMY', date1904 = false) {
  const {validDate}=require('./policy');
  const checked=d=>validDate(d)?d:'';
  if (value === null || value === undefined || value === '') return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return checked(`${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`);
  }
  if (typeof value === 'number') {
    // Excel day serial: 1 = 1900-01-01, with the well-known 1900 leap bug.
    if (value < 20000 || value > 60000) return '';
    const ms = Math.round((value - 25569 + (date1904 ? 1462 : 0)) * 86400000);
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    return checked(`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`);
  }
  const text = String(value).trim();
  let m = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:T.*)?$/);
  if (m) return checked(`${m[1]}-${pad(m[2])}-${pad(m[3])}`);
  m = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/); // dd/mm/yyyy
  if (m) return checked(`${m[3]}-${pad(order==='MDY'?m[1]:m[2])}-${pad(order==='MDY'?m[2]:m[1])}`);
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
const TIME_HINTS = /(^time$|total time|^total worked$|hours|duration)/i;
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

// Hubstaff Daily Report exports use one duration column per calendar date,
// followed by Total worked and a period-level Activity percentage. Activity
// belongs to the work date only when the original header has exactly ONE date.
// Do not distribute a weekly percentage even if other dates have zero hours.
function findDailyMatrix(grid, value, format, options, date1904) {
  const dateShape=/^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})$/;
  for(let r=0;r<Math.min(grid.length,25);r++){
    const row=grid[r]||[];
    const labels=row.map(c=>String(c??'').trim());
    const member=labels.findIndex(c=>NAME_HINTS.test(c));
    if(member===-1||labels.some(c=>/^date$|^work date$|^day$/i.test(c)))continue;
    const columns=row.map((_,c)=>({c,v:value(r,c),z:format(r,c)})).filter(({v,z})=>
      typeof v==='string'&&dateShape.test(v.trim())||typeof v==='number'&&/[dy]/i.test(z)&&XLSX.SSF.is_date(z));
    if(!columns.length)continue;
    let mdy=false,dmy=false;
    for(const {v} of columns){
      const m=typeof v==='string'&&v.trim().match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
      if(m){if(+m[1]>12)dmy=true;if(+m[2]>12)mdy=true;}
    }
    if(mdy&&dmy)throw new Error('Daily report has inconsistent date formats. Use a single date format.');
    // Actual Hubstaff Daily Report has these exact headings and uses US date
    // order, including fully ambiguous weeks such as 01/02 through 01/08.
    const hubstaff=labels.some(c=>/^organization$/i.test(c))&&labels.some(c=>/^time zone$/i.test(c))&&labels.some(c=>/^total worked$/i.test(c));
    const order=mdy?'MDY':dmy?'DMY':hubstaff?'MDY':options.dateOrder||'DMY';
    const dates=columns.map(({c,v})=>({c,date:toDateKey(v,order,date1904)}));
    if(dates.some(d=>!d.date))throw new Error('Daily report contains an invalid date column.');
    if(new Set(dates.map(d=>d.date)).size!==dates.length)throw new Error('Daily report contains duplicate date columns.');
    const activityIdx=labels.findIndex(c=>/^(?:(?:average|avg\.?)\s+)?(?:activity|efficiency)(?:\s*(?:%|\(\s*%\s*\)|percent|percentage))?$/i.test(c));
    const totalIdx=labels.findIndex(c=>/^total worked$/i.test(c));
    const activityScope=activityIdx===-1?'unavailable':dates.length===1?'daily':'period';
    return {headerRow:r,nameIdx:member,dates,activityIdx,totalIdx,activityScope};
  }
  return null;
}
function parseDailyMatrix(grid,found,value,format,options,sheetName,sheetNames) {
  const minMembers=Math.max(Number(options.minMembersPerDay)||1,1);
  const peopleByDay=new Map(found.dates.map(({date})=>[date,new Map()]));
  let duplicatesIgnored=0;
  for(let r=found.headerRow+1;r<grid.length;r++){
    const name=String(grid[r]?.[found.nameIdx]??'').trim();
    if(!name||SKIP_NAMES.test(name))continue;
    const key=name.replace(/\s+/g,' ').toLowerCase();
    for(const {c,date} of found.dates){
      const raw=value(r,c),hours=toHours(raw,format(r,c),options.hourUnit);
      const people=peopleByDay.get(date);
      if(people.has(key)){
        duplicatesIgnored++;
        people.get(key).dataIssues.push('Duplicate member rows — verify report');
        continue;
      }
      const activityUnavailable=found.activityScope!=='daily';
      let activity=activityUnavailable?null:toPercent(value(r,found.activityIdx),format(r,found.activityIdx),options.activityUnit);
      const dataIssues=hours===null?['Missing or invalid working hours']:[];
      // Where supplied, the total must describe the same single-day duration.
      // If it contradicts the date column, hold the row rather than assigning
      // what could be a period-level activity percentage to that date.
      if(!activityUnavailable&&found.totalIdx!==-1&&hours!==null){
        const rawTotal=value(r,found.totalIdx);
        const total=toHours(rawTotal,format(r,found.totalIdx),options.hourUnit);
        if((total===null&&hours!==0)||(total!==null&&Math.abs(total-hours)>1/3600)){
          activity=null;dataIssues.push('Total worked does not match the date column');
        }
      }
      if(!activityUnavailable&&activity===null&&hours!==0)dataIssues.push('Missing or invalid activity');
      people.set(key,{name,hours,activity,activityUnavailable,absent:hours===0&&!dataIssues.length,
        timeText:hours===null?'':hoursToText(hours),dataIssues,
        blankDuration:raw==null||String(raw).trim()===''});
    }
  }
  const all=[...peopleByDay].map(([reportDate,people])=>({reportDate,rows:[...people.values()]}));
  const days=all.filter(d=>d.rows.length>=minMembers).sort((a,b)=>a.reportDate.localeCompare(b.reportDate));
  if(!days.length)throw new Error('Daily report contains no employee records.');
  return {sheetName,sheetNames,hasDateColumn:true,format:'daily-matrix',activityScope:found.activityScope,days,skipped:{thinDays:all.length-days.length,thinDayRows:all.filter(d=>d.rows.length<minMembers).reduce((n,d)=>n+d.rows.length,0),duplicatesIgnored,undatedRows:0}};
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
  const wb = Buffer.isBuffer(filePath) ? XLSX.read(filePath, { type: 'buffer', cellDates: false, raw: true, cellNF: true }) : XLSX.readFile(filePath, { cellDates: false, raw: true, cellNF: true });
  const sheetNames = options.sheet ? [options.sheet] : wb.SheetNames;

  for (const sheetName of sheetNames) {
    if (!wb.Sheets[sheetName]) continue;
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], {
      header: 1,
      blankrows: true,
      raw: true,
      defval: '',
    });
    const found = findHeader(grid);
    const sheet=wb.Sheets[sheetName];
    const origin=sheet['!ref']?XLSX.utils.decode_range(sheet['!ref']).s:{r:0,c:0};
    const cell=(r,c)=>sheet[XLSX.utils.encode_cell({r:r+origin.r,c:c+origin.c})];
    const format=(r,c)=>cell(r,c)?.z||'';
    const value=(r,c)=>cell(r,c)?.v??grid[r]?.[c];
    const matrix=findDailyMatrix(grid,value,format,options,wb.Workbook?.WBProps?.date1904===true);
    if(matrix)return parseDailyMatrix(grid,matrix,value,format,options,sheetName,wb.SheetNames);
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

      const dateKey = dateIdx === -1 ? '' : toDateKey(value(r,dateIdx), options.dateOrder, wb.Workbook?.WBProps?.date1904===true);
      if (dateIdx !== -1 && !dateKey) {
        undatedRows++;
        continue;
      }

      const hours = toHours(value(r,timeIdx),format(r,timeIdx),options.hourUnit);
      const activity = activityIdx === -1 ? null : toPercent(value(r,activityIdx),format(r,activityIdx),options.activityUnit);
      const dataIssues=[];
      if(hours===null)dataIssues.push('Missing or invalid working hours');
      if(activity===null)dataIssues.push('Missing or invalid activity');
      const key = name.trim().replace(/\s+/g,' ').toLowerCase();

      if (!days.has(dateKey)) days.set(dateKey, new Map());
      const people = days.get(dateKey);

      if (!people.has(key)) {
        people.set(key, {
          name,
          hours,
          activity,
          dataIssues,
          timeText:
            typeof row[timeIdx] === 'string' && String(row[timeIdx]).includes(':')
              ? String(row[timeIdx]).trim()
              : hours===null?'':hoursToText(hours),
        });
        continue;
      }

      if (mode === 'first') {
        duplicatesIgnored++;
        people.get(key).dataIssues.push('Duplicate member rows — verify report');
        continue;
      }

      const prev = people.get(key);
      prev.dataIssues.push(...dataIssues);
      if(prev.hours===null||hours===null||prev.activity===null||activity===null){
        prev.hours=null;prev.activity=null;prev.timeText='';
        prev.dataIssues.push('Invalid project-level data');continue;
      }
      const totalHours=prev.hours+hours;
      prev.activity=totalHours>0?round((prev.activity*prev.hours+activity*hours)/totalHours,4):null;
      prev.hours=totalHours<=24?round(totalHours,6):null;
      if(prev.hours===null||prev.activity===null)prev.dataIssues.push('Invalid total duration or activity');
      prev.timeText=prev.hours===null?'':hoursToText(prev.hours);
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
        sheetNames: wb.SheetNames,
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
    'Could not find a supported member/time table or dated daily report. Export Hubstaff "Daily Report" or "Time & activities" grouped by member and try again.'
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
