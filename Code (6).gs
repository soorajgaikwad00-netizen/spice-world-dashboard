/**
 * SpiceWorld Team — Dashboard Generator (Apps Script backend)
 * ---------------------------------------------------------------------------
 * Serves Index.html as a web app and feeds it data from the linked Google
 * Sheet, so the dashboard fills itself in on open with no upload step.
 *
 * Client-facing functions (called via google.script.run):
 *   fetchDefault()            -> the sheet in DEFAULT_SHEET_ID
 *   fetchSpreadsheet(urlOrId) -> any other sheet the user pastes in
 *   pollRevision(idOrNull)    -> {stamp} only, for cheap change detection
 *
 * All three return a plain object: {ok:true, id, name, stamp, sheets:[{name, aoa}]}
 * or {ok:false, error:'…'}. Never throws at the client.
 */

/* The sheet the dashboard loads on open. Replace to point somewhere else. */
var DEFAULT_SHEET_ID = '1KeUcDvP2eTCfarc1w9LgxB6nsHFuGxL5xGacqgWBaUA';

/* Guard rails: a runaway sheet should fail loudly, not time the request out. */
var MAX_CELLS = 400000;     // across all tabs
var MAX_ROWS_PER_SHEET = 20000;
var CACHE_TTL = 600;        // seconds
var CHUNK = 90 * 1024;      // CacheService caps a single value at 100KB

/* ---------------------------------------------------------------------------
 * Web app entry point
 * ------------------------------------------------------------------------- */
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('SpiceWorld Team — Dashboard Generator')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/* ---------------------------------------------------------------------------
 * Public API
 * ------------------------------------------------------------------------- */
function fetchDefault() {
  return readSpreadsheet_(DEFAULT_SHEET_ID);
}

function fetchSpreadsheet(urlOrId) {
  var id = extractId_(urlOrId);
  if (!id) return { ok: false, error: 'That does not look like a Google Sheets link or ID.' };
  return readSpreadsheet_(id);
}

/**
 * Returns just the last-modified stamp. Cheap enough to call on a timer:
 * one Drive metadata read rather than a full sheet read.
 *
 * Caveat worth knowing: the stamp moves when a person or a script edits the
 * file. It does NOT move when a volatile formula (IMPORTRANGE, NOW, GOOGLEFINANCE)
 * recalculates on its own, because Drive sees no edit. If the sheet is fed by
 * IMPORTRANGE, set FORCE_HASH below and the poll switches to a value checksum,
 * which catches everything at the cost of reading the sheet each time.
 */
var FORCE_HASH = false;

function pollRevision(idOrNull) {
  var id = idOrNull ? extractId_(idOrNull) : DEFAULT_SHEET_ID;
  try {
    if (FORCE_HASH) return { ok: true, stamp: valueHash_(id) };
    return { ok: true, stamp: String(DriveApp.getFileById(id).getLastUpdated().getTime()) };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
}

/* ---------------------------------------------------------------------------
 * Reading
 * ------------------------------------------------------------------------- */
function readSpreadsheet_(id) {
  try {
    var stamp;
    try {
      stamp = String(DriveApp.getFileById(id).getLastUpdated().getTime());
    } catch (e) {
      stamp = String(Date.now());     // no Drive access: skip caching, still read
    }

    var cached = cacheGet_(cacheKey_(id, stamp));
    if (cached) {
      var hit = JSON.parse(cached);
      hit.cached = true;
      return hit;
    }

    var ss = SpreadsheetApp.openById(id);
    var tz = ss.getSpreadsheetTimeZone() || Session.getScriptTimeZone();
    var out = { ok: true, id: id, name: ss.getName(), stamp: stamp, sheets: [], skipped: [] };
    var cells = 0;

    ss.getSheets().forEach(function (sh) {
      if (sh.isSheetHidden()) { out.skipped.push(sh.getName() + ' (hidden)'); return; }
      var rng = sh.getDataRange();
      var rowCount = Math.min(rng.getNumRows(), MAX_ROWS_PER_SHEET);
      var colCount = rng.getNumColumns();
      if (rowCount < 2 || colCount < 1) { out.skipped.push(sh.getName() + ' (empty)'); return; }

      cells += rowCount * colCount;
      if (cells > MAX_CELLS) { out.skipped.push(sh.getName() + ' (over cell limit)'); return; }

      var values = sh.getRange(1, 1, rowCount, colCount).getValues();
      out.sheets.push({ name: sh.getName(), aoa: serialise_(values, tz) });
    });

    if (!out.sheets.length) {
      return { ok: false, error: 'That spreadsheet has no readable tabs (' + out.skipped.join(', ') + ').' };
    }

    cachePut_(cacheKey_(id, stamp), JSON.stringify(out));
    return out;

  } catch (err) {
    var msg = String(err && err.message || err);
    if (/not found|Requested entity|do not have permission/i.test(msg)) {
      msg = 'Cannot open that spreadsheet. Check the ID, and make sure the account running this web app has at least view access.';
    }
    return { ok: false, error: msg };
  }
}

/**
 * Dates are the one type that survives google.script.run badly, so they leave
 * as ISO strings. Everything else (number, string, boolean) passes through, and
 * the client engine parses ISO happily.
 */
function serialise_(values, tz) {
  return values.map(function (row) {
    return row.map(function (v) {
      if (v instanceof Date) {
        var h = v.getHours(), m = v.getMinutes(), s = v.getSeconds();
        return (h || m || s)
          ? Utilities.formatDate(v, tz, "yyyy-MM-dd'T'HH:mm:ss")
          : Utilities.formatDate(v, tz, 'yyyy-MM-dd');
      }
      if (v === null || v === undefined) return '';
      return v;
    });
  });
}

/* A checksum over every value, for sheets driven by volatile formulas. */
function valueHash_(id) {
  var ss = SpreadsheetApp.openById(id), parts = [];
  ss.getSheets().forEach(function (sh) {
    if (sh.isSheetHidden()) return;
    parts.push(sh.getName());
    parts.push(sh.getDataRange().getValues().join('\u0001'));
  });
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, parts.join('\u0002'));
  return bytes.map(function (b) { return ((b & 0xFF) + 0x100).toString(16).slice(1); }).join('');
}

/* ---------------------------------------------------------------------------
 * Chunked cache — a parsed workbook comfortably exceeds the 100KB value cap,
 * so the payload is split and an index key records how many pieces there are.
 * ------------------------------------------------------------------------- */
function cacheKey_(id, stamp) { return 'ss:' + id + ':' + stamp; }

function cachePut_(key, str) {
  try {
    var c = CacheService.getScriptCache(), parts = [], i = 0;
    while (i < str.length) { parts.push(str.slice(i, i + CHUNK)); i += CHUNK; }
    if (parts.length > 40) return;                  // too big to be worth caching
    var map = { };
    parts.forEach(function (p, ix) { map[key + ':' + ix] = p; });
    map[key + ':n'] = String(parts.length);
    c.putAll(map, CACHE_TTL);
  } catch (e) { /* caching is an optimisation, never a requirement */ }
}

function cacheGet_(key) {
  try {
    var c = CacheService.getScriptCache();
    var n = parseInt(c.get(key + ':n'), 10);
    if (!n) return null;
    var keys = [];
    for (var i = 0; i < n; i++) keys.push(key + ':' + i);
    var got = c.getAll(keys), out = '';
    for (var j = 0; j < n; j++) {
      var piece = got[key + ':' + j];
      if (piece == null) return null;               // partial expiry: treat as a miss
      out += piece;
    }
    return out;
  } catch (e) { return null; }
}

/* ---------------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------------- */
function extractId_(urlOrId) {
  var s = String(urlOrId || '').trim();
  if (!s) return null;
  var m = s.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (m) return m[1];
  if (/^[a-zA-Z0-9-_]{25,}$/.test(s)) return s;
  return null;
}

/** Run once from the editor to confirm access and see what the client will get. */
function testRead() {
  var res = fetchDefault();
  if (!res.ok) { Logger.log('FAILED: ' + res.error); return; }
  Logger.log('Opened "%s" (stamp %s)', res.name, res.stamp);
  res.sheets.forEach(function (s) {
    Logger.log('  %s — %s rows x %s cols | header: %s',
      s.name, s.aoa.length, (s.aoa[0] || []).length, (s.aoa[0] || []).slice(0, 6).join(' | '));
  });
  if (res.skipped.length) Logger.log('  skipped: %s', res.skipped.join(', '));
}
