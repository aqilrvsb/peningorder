/**
 * PeningOrder -> AL KAUSSAR sheet proxy (used by the kaussar-sheet-sync edge function).
 * Hard guards: writes only rows >= 7 and columns A..M. Never rows 1-6 (summary box + header),
 * never column N (Finance) or O. Every call needs the shared secret (Script Properties: SECRET).
 * Values are written RAW (never parsed): text stays text, numbers stay numbers.
 * New rows are appended INTO the "TRACKING ORDER" table, then its filter is re-applied so it covers them.
 * A write block may carry `trk`: it is written only if column C of its row still holds that tracking.
 *
 * Source of truth for the Apps Script project "PeningOrder - Kaussar Sheet Proxy" (owner's Google account).
 * After editing here: paste into the editor, save, Deploy > Manage deployments > Edit > New version > Deploy
 * (the /exec URL stays the same). Test with target:'test' (the private copy) first.
 */
var SHEET_ID = '1NzczfMZzUDHHkHNNX_LncT5TkCTI844Qt4RL2WWEzvo';
var TEST_SHEET_ID = '13So56kZhmvFiuvVlGqEuL5FrfmEgX2jvsaAtAWVsPmc'; // private copy for end-to-end tests (target: 'test')
var CUR_ID = SHEET_ID;
var FIRST_DATA_ROW = 7;
var LAST_COL = 13; // M

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function sheet_(tab) {
  var name = String(tab || '2026');
  if (!/^\d{4}$/.test(name)) throw new Error('bad tab');
  var sh = SpreadsheetApp.openById(CUR_ID).getSheetByName(name);
  if (!sh) throw new Error('no tab ' + name);
  return sh;
}

function lastDataRow_(sh) {
  var last = sh.getLastRow();
  if (last < FIRST_DATA_ROW) return FIRST_DATA_ROW - 1;
  var vals = sh.getRange(FIRST_DATA_ROW, 1, last - FIRST_DATA_ROW + 1, 3).getDisplayValues();
  for (var i = vals.length - 1; i >= 0; i--) {
    if (vals[i][0] !== '' || vals[i][1] !== '' || vals[i][2] !== '') return FIRST_DATA_ROW + i;
  }
  return FIRST_DATA_ROW - 1;
}

function checkBlock_(row, col, values) {
  if (!Array.isArray(values) || !values.length || !Array.isArray(values[0])) throw new Error('bad values');
  var w = values[0].length;
  values.forEach(function (r) {
    if (!Array.isArray(r) || r.length !== w) throw new Error('ragged values');
    r.forEach(function (v) { if (typeof v !== 'string' && typeof v !== 'number') throw new Error('value must be text or number'); });
  });
  if (!(row >= FIRST_DATA_ROW)) throw new Error('row ' + row + ' is protected');
  if (!(col >= 1) || col + w - 1 > LAST_COL) throw new Error('columns outside A..M');
}

function a1_(row, col) { return String.fromCharCode(64 + col) + row; }

function sheetMeta_(sh, fields) {
  var api = Sheets.Spreadsheets.get(CUR_ID, { fields: 'sheets(properties(sheetId,title)' + (fields ? ',' + fields : '') + ')' });
  return api.sheets.filter(function (x) { return x.properties.title === sh.getName(); })[0];
}

function table_(sh) {
  var s = sheetMeta_(sh, 'tables(tableId,name,range)');
  var t = (s.tables || []).filter(function (x) { return x.range.startRowIndex === FIRST_DATA_ROW - 2; })[0];
  if (!t) throw new Error('table with its header on row 6 not found');
  return { sheetId: s.properties.sheetId, tableId: t.tableId, endRow: t.range.endRowIndex };
}

function cell_(v) {
  return typeof v === 'number' ? { userEnteredValue: { numberValue: v } } : { userEnteredValue: { stringValue: v } };
}

// Fresh display values of one column, rows 7..lastRow, straight from the Sheets API (not SpreadsheetApp's cache).
function colVals_(sh, colIndex0, lastRow) {
  if (lastRow < FIRST_DATA_ROW) return [];
  var r = Sheets.Spreadsheets.Values.get(CUR_ID, "'" + sh.getName() + "'!" + a1_(FIRST_DATA_ROW, colIndex0 + 1) + ':' + a1_(lastRow, colIndex0 + 1),
    { valueRenderOption: 'FORMATTED_VALUE' });
  var out = [];
  for (var i = 0; i < lastRow - FIRST_DATA_ROW + 1; i++) { var x = (r.values || [])[i]; out.push(String(x && x[0] != null ? x[0] : '')); }
  return out;
}

// A filter "by values" only hides what it listed when it was last applied: rows appended later stay visible
// (Susu Ajwa 2026-12-06: the Table's E filter shows RM299.00 only). Re-apply it, hiding every value that was
// not visible before the append, so the owner's filtered view stays as it was.
function refilter_(sh, bf, lastBefore, lastAfter, endRow) {
  if (!bf || !bf.filterSpecs || !bf.filterSpecs.length) return { done: false, why: 'no basic filter' };
  var added = [];
  var specs = bf.filterSpecs.map(function (fs) {
    var hv = fs.filterCriteria && fs.filterCriteria.hiddenValues;
    if (!hv || !hv.length) return fs;
    var hidden = {};
    hv.forEach(function (v) { hidden[v] = 1; });
    var visible = {};
    colVals_(sh, fs.columnIndex, lastBefore).forEach(function (v) { if (!hidden[v]) visible[v] = 1; });
    var next = hv.slice();
    colVals_(sh, fs.columnIndex, lastAfter).forEach(function (v) {
      if (!visible[v] && !hidden[v]) { hidden[v] = 1; next.push(v); added.push(v); }
    });
    var c = JSON.parse(JSON.stringify(fs.filterCriteria));
    c.hiddenValues = next;
    return { columnIndex: fs.columnIndex, filterCriteria: c };
  });
  // 1) SpreadsheetApp's Filter (works for a Table-backed filter; setting a column's criteria re-applies it).
  try {
    SpreadsheetApp.flush();
    var flt = sh.getFilter();
    if (!flt) throw new Error('getFilter() = null');
    specs.forEach(function (fs) {
      var hv2 = fs.filterCriteria && fs.filterCriteria.hiddenValues;
      if (!hv2 || !hv2.length) return;
      flt.setColumnFilterCriteria(fs.columnIndex + 1, SpreadsheetApp.newFilterCriteria().setHiddenValues(hv2).build());
    });
    return { done: true, how: 'app', hiddenAdded: added };
  } catch (e1) {
    // 2) Sheets API setBasicFilter (the Table's own filter is tableId-bound).
    var f = { filterSpecs: specs };
    if (bf.sortSpecs) f.sortSpecs = bf.sortSpecs;
    if (bf.tableId) f.tableId = bf.tableId;
    else {
      var rg = JSON.parse(JSON.stringify(bf.range));
      if (rg.endRowIndex !== undefined && rg.endRowIndex < endRow) rg.endRowIndex = endRow;
      f.range = rg;
    }
    Sheets.Spreadsheets.batchUpdate({ requests: [{ setBasicFilter: { filter: f } }] }, CUR_ID);
    return { done: true, how: 'api', hiddenAdded: added, appError: String((e1 && e1.message) || e1) };
  }
}

function doPost(e) {
  try {
    var req = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('SECRET');
    if (!secret || req.secret !== secret) return out_({ ok: false, error: 'auth' });
    CUR_ID = req.target === 'test' ? TEST_SHEET_ID : SHEET_ID;
    var sh = sheet_(req.tab);
    if (req.op === 'read') {
      var last = sh.getLastRow();
      var res = { ok: true, lastRow: last, lastDataRow: lastDataRow_(sh), tableEnd: table_(sh).endRow };
      res.values = last >= 1 ? sh.getRange(1, 1, last, 15).getDisplayValues() : [];
      return out_(res);
    }
    if (req.op === 'filterinfo') { // read-only diagnosis
      var m = sheetMeta_(sh, 'basicFilter,filterViews,tables');
      var lr = sh.getLastRow(), hiddenRows = [];
      if (lr >= FIRST_DATA_ROW) {
        var g = Sheets.Spreadsheets.get(CUR_ID, { ranges: ["'" + sh.getName() + "'!A" + FIRST_DATA_ROW + ':A' + lr], fields: 'sheets(data(startRow,rowMetadata(hiddenByFilter)))' });
        var d = ((g.sheets || [])[0] || {}).data || [];
        ((d[0] || {}).rowMetadata || []).forEach(function (rm, i) { if (rm.hiddenByFilter) hiddenRows.push(FIRST_DATA_ROW + i); });
      }
      return out_({ ok: true, basicFilter: m.basicFilter || null, filterViews: m.filterViews || [], tables: m.tables || [], hiddenRows: hiddenRows });
    }
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      if (req.op === 'write') {
        var blocks = req.blocks || [];
        blocks.forEach(function (b) { checkBlock_(b.row, b.col, b.values); });
        // A block with trk is written only if its row still holds that tracking in C (rows may move between
        // the caller's read and this write: a sort, an inserted row).
        var skipped = [];
        var checks = blocks.filter(function (b) { return b.trk; });
        if (checks.length) {
          var rows = checks.map(function (b) { return b.row; });
          var lo = Math.min.apply(null, rows), hi = Math.max.apply(null, rows);
          var cv = Sheets.Spreadsheets.Values.get(CUR_ID, "'" + sh.getName() + "'!C" + lo + ':C' + hi, { valueRenderOption: 'FORMATTED_VALUE' }).values || [];
          blocks = blocks.filter(function (b) {
            if (!b.trk) return true;
            var found = String(((cv[b.row - lo] || [])[0]) || '').trim();
            if (found === String(b.trk).trim()) return true;
            skipped.push({ row: b.row, trk: b.trk, found: found });
            return false;
          });
        }
        if (!blocks.length) return out_({ ok: true, blocks: 0, skipped: skipped });
        Sheets.Spreadsheets.Values.batchUpdate({
          valueInputOption: 'RAW',
          data: blocks.map(function (b) {
            return { range: "'" + sh.getName() + "'!" + a1_(b.row, b.col) + ':' + a1_(b.row + b.values.length - 1, b.col + b.values[0].length - 1), values: b.values };
          })
        }, CUR_ID);
        return out_({ ok: true, blocks: blocks.length, skipped: skipped });
      }
      if (req.op === 'refilter') { // re-apply the Table filter as it stands (no data change)
        var ld = lastDataRow_(sh);
        return out_({ ok: true, refilter: refilter_(sh, sheetMeta_(sh, 'basicFilter').basicFilter, ld, ld, table_(sh).endRow) });
      }
      if (req.op === 'append') {
        var lastData = lastDataRow_(sh);
        var t = table_(sh);
        if (t.endRow !== lastData) throw new Error('table ends at row ' + t.endRow + ' but data ends at row ' + lastData);
        checkBlock_(lastData + 1, 1, req.rows);
        var bf = sheetMeta_(sh, 'basicFilter').basicFilter;
        Sheets.Spreadsheets.batchUpdate({ requests: [{ appendCells: {
          sheetId: t.sheetId, tableId: t.tableId, fields: 'userEnteredValue',
          rows: req.rows.map(function (r) { return { values: r.map(cell_) }; })
        } }] }, CUR_ID);
        var end = table_(sh).endRow;
        var rf;
        try { rf = refilter_(sh, bf, lastData, lastData + req.rows.length, end); } catch (fe) { rf = { done: false, why: String((fe && fe.message) || fe) }; }
        return out_({ ok: true, firstRow: lastData + 1, count: req.rows.length, tableEnd: end, lastDataRow: lastDataRow_(sh), refilter: rf });
      }
    } finally {
      lock.releaseLock();
    }
    return out_({ ok: false, error: 'unknown op' });
  } catch (err) {
    return out_({ ok: false, error: String((err && err.message) || err) });
  }
}
