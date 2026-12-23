/*
 * Athlevo Business — reading a CSV or Excel (.xlsx) file in the browser.
 *
 * The file never leaves the browser as a file: only the columns the founder matched are sent to be
 * checked. No library: a CSV reader, and a small .xlsx reader (a zip of XML files) that takes the
 * first sheet's values. Formulas are never run; their last saved value is read.
 */
(function (global) {
  "use strict";

  function parseCsv(text) {
    var s = String(text).replace(/^\uFEFF/, "");
    // The delimiter is the one used most in the first line, outside quotes.
    var first = s.split(/\r?\n/)[0].replace(/"[^"]*"/g, ""), delim = ",", best = -1;
    [",", ";", "\t"].forEach(function (d) { var n = first.split(d).length; if (n > best) { best = n; delim = d; } });
    var rows = [], row = [], cell = "", quoted = false;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (quoted) {
        if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"' && cell === "") quoted = true;
      else if (c === delim) { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += c;
    }
    if (quoted) throw new Error("A quoted cell in this file is never closed. Export it again as CSV.");
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function entities(t) {
    return String(t).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, function (m, e) {
      var n = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase()];
      if (n) return n;
      return String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    });
  }
  var MAX_UNPACKED = 40 * 1024 * 1024;
  async function unzip(buffer) {
    var v = new DataView(buffer), end = -1, dec = new TextDecoder();
    for (var i = v.byteLength - 22; i >= 0 && i > v.byteLength - 66000; i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
    if (end < 0) throw new Error("This is not an Excel .xlsx file. Save it as .xlsx or CSV.");
    var count = v.getUint16(end + 10, true), at = v.getUint32(end + 16, true), files = {};
    for (var n = 0; n < count; n++) {
      var name = dec.decode(new Uint8Array(buffer, at + 46, v.getUint16(at + 28, true)));
      files[name] = { method: v.getUint16(at + 10, true), size: v.getUint32(at + 20, true), offset: v.getUint32(at + 42, true) };
      at += 46 + v.getUint16(at + 28, true) + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    }
    return async function read(name) {
      var f = files[name];
      if (!f) return null;
      var start = f.offset + 30 + v.getUint16(f.offset + 26, true) + v.getUint16(f.offset + 28, true);
      var bytes = new Uint8Array(buffer, start, f.size);
      if (f.method === 0) return dec.decode(bytes);
      if (f.method !== 8) throw new Error("This Excel file could not be read. Save it as CSV.");
      var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader(), parts = [], total = 0;
      for (;;) {
        var chunk = await stream.read();
        if (chunk.done) break;
        total += chunk.value.length;
        if (total > MAX_UNPACKED) { stream.cancel(); throw new Error("This Excel file is too large. Save the sheet you need as CSV."); }
        parts.push(chunk.value);
      }
      return new Blob(parts).text();
    };
  }
  function attr(tag, name) { var m = new RegExp("(?:^|\\s)" + name + '="([^"]*)"').exec(tag); return m ? entities(m[1]) : null; }
  function texts(xml) {
    var out = "";
    // Furigana-style hints (rPh) are not part of the value.
    xml.replace(/<rPh[\s\S]*?<\/rPh>/g, "").replace(/<t(?:\s[^>]*[^\/>])?>([\s\S]*?)<\/t>/g, function (m, t) { out += entities(t); return m; });
    return out;
  }
  function dayOf(serial, from1904) {
    var n = Math.floor(serial) + (from1904 ? 1462 : 0);
    return new Date(Date.UTC(1899, 11, 30) + n * 86400000).toISOString().slice(0, 10);
  }
  async function parseXlsx(buffer) {
    var read = await unzip(buffer);
    var book = await read("xl/workbook.xml"), rels = await read("xl/_rels/workbook.xml.rels");
    if (!book || !rels) throw new Error("This is not an Excel .xlsx file. Save it as .xlsx or CSV.");
    var sheets = book.match(/<sheet\s[^>]*>/g) || [], first = sheets.filter(function (s) { return !/state="(very)?hidden"/i.test(s); })[0] || sheets[0];
    if (!first) throw new Error("This Excel file has no sheet.");
    var rid = attr(first, "r:id"), target = null;
    (rels.match(/<Relationship\s[^>]*>/g) || []).forEach(function (r) { if (attr(r, "Id") === rid) target = attr(r, "Target"); });
    var xml = await read(target && target.charAt(0) === "/" ? target.slice(1) : "xl/" + target);
    if (!xml) throw new Error("The first sheet could not be read. Save it as CSV.");
    var shared = [], strings = await read("xl/sharedStrings.xml");
    if (strings) (strings.match(/<si>[\s\S]*?<\/si>|<si\s*\/>/g) || []).forEach(function (s) { shared.push(texts(s)); });
    // Which cell styles are dates: Excel stores a date as a day number and only its format says so.
    var styles = await read("xl/styles.xml") || "", custom = {}, isDate = [];
    (styles.match(/<numFmt\s[^>]*>/g) || []).forEach(function (f) { custom[attr(f, "numFmtId")] = (attr(f, "formatCode") || "").replace(/"[^"]*"|\[[^\]]*\]|\\./g, ""); });
    var xfs = (/<cellXfs[\s\S]*?<\/cellXfs>/.exec(styles) || [""])[0].match(/<xf\s[^>]*>/g) || [];
    xfs.forEach(function (x) { var id = attr(x, "numFmtId"), n = Number(id); isDate.push((n >= 14 && n <= 17) || n === 22 || (custom[id] != null && /[dy]/i.test(custom[id]))); });
    var from1904 = /date1904="(1|true)"/.test(book), rows = [];
    (xml.match(/<row(?:\s[^>]*?)?(?:\/>|>[\s\S]*?<\/row>)/g) || []).forEach(function (rowXml) {
      var out = [];
      (rowXml.match(/<c(?:\s[^>]*?)?(?:\/>|>[\s\S]*?<\/c>)/g) || []).forEach(function (c) {
        var tag = /^<c[^>]*>/.exec(c)[0], ref = attr(tag, "r"), col = out.length;
        if (ref) { col = 0; ref.replace(/[^A-Z]/g, "").split("").forEach(function (l) { col = col * 26 + l.charCodeAt(0) - 64; }); col--; }
        if (col > 200) return;
        var type = attr(tag, "t"), m = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(c), value = m ? entities(m[1]) : "";
        if (type === "s") value = shared[Number(value)] || "";
        else if (type === "inlineStr") value = texts(c);
        else if (type === "e") value = "";
        else if (!type || type === "n") { if (value !== "" && isDate[Number(attr(tag, "s") || 0)]) value = dayOf(Number(value), from1904); }
        while (out.length < col) out.push("");
        out[col] = value;
      });
      rows.push(out);
    });
    return rows;
  }

  /** The header row and the rows below it. Report titles above the header and empty rows are left out. */
  function table(rows) {
    var filled = rows.map(function (r) { return r.map(function (c) { return String(c == null ? "" : c).trim(); }); });
    var width = function (r) { return r.filter(Boolean).length; };
    var widest = Math.max.apply(null, [0].concat(filled.slice(0, 20).map(width)));
    var head = filled.findIndex(function (r) { return width(r) >= Math.max(2, widest * 0.6); });
    if (head < 0) throw new Error("No column names were found in this file.");
    var headers = filled[head].map(function (n, i) { return n || "Column " + (i + 1); }), body = [];
    filled.slice(head + 1).forEach(function (r, i) { if (width(r)) body.push({ line: head + i + 2, cells: r }); });
    if (!body.length) throw new Error("This file has column names but no rows.");
    return { headers: headers, rows: body };
  }

  var FIELDS = {
    payments: [
      { key: "date", label: "Date received", need: true, match: /^(date|paid at|paid on|payment date|date paid|date received|transaction date|created)/ },
      { key: "client_name", label: "Client name", match: /^(client|name|customer|athlete|full name|payer|sender)/ },
      { key: "client_email", label: "Client email", match: /e-?mail/ },
      { key: "amount", label: "Amount received", need: true, match: /^(amount|total|paid|gross|price|payment$)/ },
      { key: "type", label: "Payment or refund", match: /^(type|payment or refund)/ },
      { key: "fee", label: "Processing fee", match: /fee/ },
      { key: "tax", label: "Tax included", match: /^(tax|vat)/ },
      { key: "method", label: "Payment method", match: /^(method|payment method|channel|mode|bank)/ },
      { key: "reference", label: "Reference number", match: /(reference|ref ?(no|#|num)|transaction id|payment id|receipt)/ },
      { key: "category", label: "Category", match: /^(category|product)/ },
      { key: "currency", label: "Currency", match: /^currency/ },
      { key: "note", label: "Note", match: /^(note|remark|comment)/ }],
    periods: [
      { key: "client_name", label: "Client name", match: /^(client|name|customer|athlete|full name)/ },
      { key: "client_email", label: "Client email", match: /e-?mail/ },
      { key: "billing_period", label: "Billing period", need: true, match: /^(billing|frequency|cycle|interval|term)/ },
      { key: "price", label: "Agreed price for the period", match: /(price|rate|amount|fee)/ },
      { key: "period_start", label: "Start date", need: true, match: /(start|from|begin)/ },
      { key: "period_end", label: "End date", match: /(end|until|expir|paid through|^to$)/ },
      { key: "plan", label: "Plan", match: /^(plan|tier|program|package)/ },
      { key: "trial", label: "Free trial", match: /trial/ },
      { key: "outcome", label: "Outcome (cancelled or renewed)", match: /^(outcome|status|renew)/ },
      { key: "reason", label: "Reason for leaving", match: /reason/ },
      { key: "currency", label: "Currency", match: /^currency/ },
      { key: "note", label: "Note", match: /^(note|remark|comment)/ }],
    ad_spend: [
      { key: "date", label: "Date or start date", need: true, match: /^(day|date|reporting starts|start)/ },
      { key: "date_to", label: "End date", match: /^(reporting ends|end|date to)/ },
      { key: "campaign", label: "Campaign name", need: true, match: /^campaign( name)?$/ },
      { key: "campaign_id", label: "Campaign ID", match: /^campaign id/ },
      { key: "amount", label: "Amount spent", need: true, match: /(amount spent|^spend|^cost$|^amount)/ },
      { key: "account", label: "Ad account", match: /^(account|ad account)/ },
      { key: "platform", label: "Platform", match: /^platform$/ },
      { key: "currency", label: "Currency", match: /^currency/ }]
  };
  /** Field → column number, each column used once. The founder confirms or changes it. */
  function guess(kind, headers) {
    var used = {}, map = {};
    FIELDS[kind].forEach(function (f) {
      var i = headers.findIndex(function (n, idx) { return !used[idx] && f.match.test(n.toLowerCase().replace(/[_]+/g, " ").trim()); });
      map[f.key] = i;
      if (i >= 0) used[i] = true;
    });
    // Meta writes the currency in the column's own name: "Amount spent (USD)".
    if (kind === "ad_spend" && map.amount >= 0) { var m = /\(([A-Z]{3})\)/.exec(headers[map.amount]); if (m) map._currency = m[1]; }
    return map;
  }
  function toRows(kind, data, map) {
    return data.rows.map(function (r) {
      var out = {};
      FIELDS[kind].forEach(function (f) { if (map[f.key] >= 0) out[f.key] = r.cells[map[f.key]] || ""; });
      if (map._currency && !out.currency) out.currency = map._currency;
      return out;
    });
  }
  async function readFile(file) {
    if (file.size > 8 * 1024 * 1024) throw new Error("This file is larger than 8 MB. Split it or save only the sheet you need.");
    if (/\.xls$/i.test(file.name)) throw new Error("This is the old Excel format. Save it as .xlsx or CSV.");
    return table(/\.xlsx$/i.test(file.name) ? await parseXlsx(await file.arrayBuffer()) : parseCsv(await file.text()));
  }

  global.AthlevoBusinessSheet = { parseCsv: parseCsv, parseXlsx: parseXlsx, table: table, guess: guess, toRows: toRows, readFile: readFile, FIELDS: FIELDS };
})(typeof window !== "undefined" ? window : globalThis);
