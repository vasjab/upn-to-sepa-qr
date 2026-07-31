/*
 * xml.js — ISO 20022 pain.001 (SEPA Credit Transfer Initiation) -> payment list.
 *
 * Takes the XML file an e-banking / accounting package exports ("nalog za
 * plačilo", SEPA batch, pain.001.001.xx) and returns one payment record per
 * <CdtTrfTxInf>, shaped like the objects convert.js already consumes — so the
 * same EPC QR builder, validation and UI work unchanged.
 *
 * Pure and DOM-free: it ships its own small XML reader instead of DOMParser so
 * the exact same code runs in the browser and under `node test.js`. The reader
 * is deliberately strict — it throws on malformed markup rather than guessing,
 * and refuses DOCTYPE outright (no entity expansion, ever).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./convert.js'));
  else root.SEPAXML = factory(root.UPN2EPC);
})(typeof self !== 'undefined' ? self : this, function (A) {
  'use strict';

  // ---- small helpers -------------------------------------------------------

  function collapse(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function err(msg, code) {
    var e = new Error(msg);
    e.code = code || 'NOT_XML';
    return e;
  }

  // ---- minimal XML reader --------------------------------------------------

  var NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

  function decodeEntities(s) {
    if (s.indexOf('&') === -1) return s; // fast path — most text has no entities
    return s.replace(/&(#[Xx][0-9A-Fa-f]+|#[0-9]+|[A-Za-z]+);/g, function (whole, body) {
      if (body.charAt(0) === '#') {
        var hex = body.charAt(1) === 'x' || body.charAt(1) === 'X';
        var cp = parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
        if (!isFinite(cp) || cp < 0 || cp > 0x10FFFF) return whole;
        try { return String.fromCodePoint(cp); } catch (e) { return whole; }
      }
      return NAMED_ENTITIES[body] != null ? NAMED_ENTITIES[body] : whole;
    });
  }

  // "urn:ns:Foo" style prefixes carry no meaning for us — pain.001 files come
  // both with and without a prefix, so everything is matched on the local name.
  function localName(qname) {
    var i = qname.indexOf(':');
    return i === -1 ? qname : qname.slice(i + 1);
  }

  // Find the '>' that closes a tag, skipping any that sit inside an attribute
  // value (e.g. <Nm attr="a>b">).
  function findTagEnd(src, start) {
    var quote = 0;
    for (var i = start + 1; i < src.length; i++) {
      var c = src.charCodeAt(i);
      if (quote) { if (c === quote) quote = 0; continue; }
      if (c === 34 || c === 39) { quote = c; continue; }
      if (c === 62) return i;
    }
    return -1;
  }

  function parseAttrs(s) {
    var attrs = {};
    if (!s) return attrs;
    var re = /([A-Za-z_:][-\w.:]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    var m;
    while ((m = re.exec(s))) {
      attrs[localName(m[1])] = decodeEntities(m[2] != null ? m[2] : m[3]);
    }
    return attrs;
  }

  // Parse an XML document into { name, attrs, children, text } nodes and return
  // the root element. `text` holds only the element's own character data.
  function parseXml(text) {
    var src = String(text == null ? '' : text);
    if (src.charCodeAt(0) === 0xFEFF) src = src.slice(1); // strip BOM

    // No DTDs: we never resolve external entities, and refusing the construct
    // outright keeps billion-laughs-style payloads out of the parser entirely.
    if (/<!DOCTYPE/i.test(src)) {
      throw err('This XML declares a DOCTYPE, which this converter does not accept.', 'NOT_XML');
    }

    var stack = [];
    var root = null;
    var i = 0;
    var n = src.length;

    while (i < n) {
      var lt = src.indexOf('<', i);
      if (lt === -1) break;
      if (lt > i && stack.length) {
        stack[stack.length - 1].text += decodeEntities(src.slice(i, lt));
      }

      if (src.substr(lt, 4) === '<!--') {
        var ce = src.indexOf('-->', lt + 4);
        if (ce === -1) throw err('Malformed XML: a comment is never closed.');
        i = ce + 3;
        continue;
      }
      if (src.substr(lt, 9) === '<![CDATA[') {
        var de = src.indexOf(']]>', lt + 9);
        if (de === -1) throw err('Malformed XML: a CDATA section is never closed.');
        if (stack.length) stack[stack.length - 1].text += src.slice(lt + 9, de); // verbatim
        i = de + 3;
        continue;
      }

      var gt = findTagEnd(src, lt);
      if (gt === -1) throw err('Malformed XML: a tag is never closed.');
      var raw = src.slice(lt + 1, gt);
      i = gt + 1;

      if (raw.charAt(0) === '?' || raw.charAt(0) === '!') continue; // <?xml?>, declarations

      if (raw.charAt(0) === '/') {
        var closing = localName(raw.slice(1).trim());
        var open = stack.pop();
        if (!open || open.name !== closing) {
          throw err('Malformed XML: </' + closing + '> does not close ' +
            (open ? '<' + open.name + '>' : 'any open element') + '.');
        }
        continue;
      }

      var selfClosing = raw.charAt(raw.length - 1) === '/';
      if (selfClosing) raw = raw.slice(0, -1);
      var split = raw.search(/[\s/]/);
      var qname = split === -1 ? raw : raw.slice(0, split);
      if (!qname) throw err('Malformed XML: an element has no name.');

      var node = {
        name: localName(qname),
        attrs: parseAttrs(split === -1 ? '' : raw.slice(split)),
        children: [],
        text: ''
      };

      if (stack.length) stack[stack.length - 1].children.push(node);
      else if (!root) root = node;
      else throw err('Malformed XML: more than one root element.');

      if (!selfClosing) stack.push(node);
    }

    if (stack.length) throw err('Malformed XML: <' + stack[stack.length - 1].name + '> is never closed.');
    if (!root) throw err('That file does not contain any XML.');
    return root;
  }

  // ---- tree accessors ------------------------------------------------------

  function kids(node, name) {
    var out = [];
    if (!node) return out;
    for (var i = 0; i < node.children.length; i++) {
      if (node.children[i].name === name) out.push(node.children[i]);
    }
    return out;
  }

  function kid(node, name) {
    var k = kids(node, name);
    return k.length ? k[0] : null;
  }

  // Walk a chain of child names, e.g. path(tx, ['CdtrAcct','Id','IBAN']).
  function path(node, names) {
    var cur = node;
    for (var i = 0; i < names.length && cur; i++) cur = kid(cur, names[i]);
    return cur;
  }

  function deepAll(node, name, out) {
    out = out || [];
    if (!node) return out;
    for (var i = 0; i < node.children.length; i++) {
      var c = node.children[i];
      if (c.name === name) out.push(c);
      else deepAll(c, name, out); // don't recurse into a match (no nesting in pain.001)
    }
    return out;
  }

  function deepFirst(node, name) {
    var all = deepAll(node, name);
    return all.length ? all[0] : null;
  }

  function txt(node) {
    return node ? collapse(node.text) : '';
  }

  function textsOf(nodes) {
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var t = txt(nodes[i]);
      if (t) out.push(t);
    }
    return out;
  }

  // ---- amount parsing ------------------------------------------------------

  // ISO 20022 amounts are plain decimals with a '.' separator and up to 5
  // fraction digits ("4208.16"). Parsed digit-by-digit so no float rounding can
  // move a cent; returns integer cents, or null when unusable.
  function amountToCents(raw) {
    var s = String(raw == null ? '' : raw).replace(/\s/g, '');
    if (!/^\d{1,15}(\.\d{1,5})?$/.test(s)) return null;
    var parts = s.split('.');
    var whole = parts[0];
    var frac = parts[1] || '';
    if (whole.replace(/^0+/, '').length > 10) return null; // > 9,999,999,999 — not a real SEPA amount
    var cents = parseInt(whole, 10) * 100;
    if (frac.length <= 2) {
      cents += parseInt((frac + '00').slice(0, 2), 10);
    } else {
      cents += parseInt(frac.slice(0, 2), 10) + (parseInt(frac.charAt(2), 10) >= 5 ? 1 : 0);
    }
    if (!isFinite(cents) || cents < 0 || cents > 99999999999) return null; // EPC ceiling
    return cents;
  }

  // ---- pain.001 extraction -------------------------------------------------

  // A reference we can present as-is in the reference slot: Slovenian SIxx
  // models and ISO 11649 RF references. Anything else is free text and goes
  // into the note, untouched, rather than being mangled into a "reference".
  function looksLikeReference(s) {
    return /^(SI\d{2}|RF\d{2})/i.test(String(s || '').replace(/\s+/g, ''));
  }

  function readRemittance(tx) {
    var rmt = kid(tx, 'RmtInf');
    var out = { reference: '', note: '' };
    if (!rmt) return out;

    var notes = [];
    var strd = kids(rmt, 'Strd');
    for (var i = 0; i < strd.length; i++) {
      var ref = txt(path(strd[i], ['CdtrRefInf', 'Ref']));
      if (ref) {
        if (!out.reference && looksLikeReference(ref)) out.reference = ref;
        else notes.push(ref);
      }
      textsOf(kids(strd[i], 'AddtlRmtInf')).forEach(function (t) { notes.push(t); });
    }
    textsOf(kids(rmt, 'Ustrd')).forEach(function (t) { notes.push(t); });

    out.note = collapse(notes.join(' '));
    return out;
  }

  // Street + city for a party. pain.001.001.03 uses free-form <AdrLine>s
  // (first = street, rest = city); .09 uses structured StrtNm/BldgNb/PstCd/TwnNm.
  // The UPN QR form has a street line and a city line, so this maps onto it.
  function readAddress(party) {
    var adr = kid(party, 'PstlAdr');
    if (!adr) return { street: '', city: '' };
    var lines = textsOf(kids(adr, 'AdrLine'));
    if (lines.length) {
      return { street: lines[0] || '', city: collapse(lines.slice(1).join(' ')) };
    }
    return {
      street: collapse(txt(kid(adr, 'StrtNm')) + ' ' + txt(kid(adr, 'BldgNb'))),
      city: collapse(txt(kid(adr, 'PstCd')) + ' ' + txt(kid(adr, 'TwnNm')))
    };
  }

  function readTransaction(tx, group, index) {
    var amtNode = path(tx, ['Amt', 'InstdAmt']) || path(tx, ['Amt', 'EqvtAmt', 'Amt']);
    var amountRaw = txt(amtNode);
    var currency = collapse((amtNode && (amtNode.attrs.Ccy || amtNode.attrs.ccy)) || '').toUpperCase();
    var amountCents = amountToCents(amountRaw);

    var rmt = readRemittance(tx);
    var endToEnd = txt(path(tx, ['PmtId', 'EndToEndId']));
    if (/^NOTPROVIDED$/i.test(endToEnd)) endToEnd = '';

    var cdtrAddress = readAddress(kid(tx, 'Cdtr'));

    var p = {
      index: index,
      // --- the same field names convert.js produces for a scanned UPN QR, so
      //     the EPC builder, the UPN QR builder and the result view are shared ---
      recipientName: txt(path(tx, ['Cdtr', 'Nm'])),
      recipientIban: A.normalizeIban(txt(path(tx, ['CdtrAcct', 'Id', 'IBAN']))),
      recipientStreet: cdtrAddress.street,
      recipientCity: cdtrAddress.city,
      // Kept apart on purpose: the Slovenian UPN form has a separate sklic
      // (reference) and namen (purpose) field. Only the EPC QR flattens them.
      recipientReference: rmt.reference,
      purposeText: rmt.note,
      purposeCode: txt(path(tx, ['Purp', 'Cd'])),
      amountCents: amountCents,
      dueDate: group.executionDate,
      // --- XML-only context ---
      currency: currency,
      amountRaw: amountRaw,
      recipientBic: txt(path(tx, ['CdtrAgt', 'FinInstnId', 'BIC'])) ||
                    txt(path(tx, ['CdtrAgt', 'FinInstnId', 'BICFI'])),
      endToEndId: endToEnd,
      payerName: group.debtorName,
      payerIban: group.debtorIban,
      payerStreet: group.debtorStreet,
      payerCity: group.debtorCity,
      executionDate: group.executionDate,
      errors: [],
      warnings: []
    };

    // Only what the XML reader knows and convert.js's validate() cannot re-derive
    // from the form fields — missing IBAN / name / amount are left to validate().
    if (currency && currency !== 'EUR') {
      // EPC069-12 is euro-only. Carrying a foreign amount over would be a silent
      // currency swap, so it is dropped and typed into the bank app instead.
      p.errors.push('This payment is in ' + currency + ' (' + amountRaw + '). Payment QR codes — ' +
        'SEPA and UPN alike — carry euros only, so the amount cannot travel in the QR. ' +
        'Enter it in your bank app.');
      p.amountCents = null;
    } else if (p.amountCents == null && amountRaw) {
      p.warnings.push('Could not read the amount “' + amountRaw + '” from the file.');
    }

    return p;
  }

  function readHeader(init) {
    var hdr = kid(init, 'GrpHdr');
    var declaredCount = parseInt(txt(kid(hdr, 'NbOfTxs')), 10);
    return {
      messageId: txt(kid(hdr, 'MsgId')),
      createdAt: txt(kid(hdr, 'CreDtTm')),
      initiatingParty: txt(path(hdr, ['InitgPty', 'Nm'])),
      declaredCount: isFinite(declaredCount) ? declaredCount : null,
      declaredSum: amountToCents(txt(kid(hdr, 'CtrlSum')))
    };
  }

  /**
   * Parse a pain.001 SEPA credit-transfer file.
   * Returns { payments: [...], header: {...}, warnings: [...] }.
   * Throws with .code = NOT_XML | NOT_SEPA | DIRECT_DEBIT | NO_PAYMENTS.
   */
  function parseSepaXml(text) {
    var root = parseXml(text);

    if (root.name === 'CstmrDrctDbtInitn' || deepFirst(root, 'CstmrDrctDbtInitn')) {
      throw err('This is a SEPA direct-debit file (pain.008). Only credit-transfer files ' +
        '(pain.001) can be turned into payment QR codes.', 'DIRECT_DEBIT');
    }

    var init = root.name === 'CstmrCdtTrfInitn' ? root : deepFirst(root, 'CstmrCdtTrfInitn');
    if (!init) {
      throw err('This XML is not a SEPA credit-transfer file. Export the payment order as ' +
        'pain.001 (SEPA XML) from your bank or accounting software.', 'NOT_SEPA');
    }

    var payments = [];
    var groups = deepAll(init, 'PmtInf');
    for (var g = 0; g < groups.length; g++) {
      var grp = groups[g];
      var reqDate = kid(grp, 'ReqdExctnDt');
      var dbtrAddress = readAddress(kid(grp, 'Dbtr'));
      var context = {
        debtorName: txt(path(grp, ['Dbtr', 'Nm'])),
        debtorIban: A.normalizeIban(txt(path(grp, ['DbtrAcct', 'Id', 'IBAN']))),
        debtorStreet: dbtrAddress.street,
        debtorCity: dbtrAddress.city,
        // pain.001.001.03 puts the date inline; .09 wraps it in <Dt>.
        executionDate: txt(reqDate) || txt(kid(reqDate, 'Dt'))
      };
      var txs = deepAll(grp, 'CdtTrfTxInf');
      for (var t = 0; t < txs.length; t++) {
        payments.push(readTransaction(txs[t], context, payments.length));
      }
    }

    if (!payments.length) {
      throw err('No payments found in that file — it has no credit-transfer transactions.', 'NO_PAYMENTS');
    }

    var header = readHeader(init);
    var warnings = [];
    if (header.declaredCount != null && header.declaredCount !== payments.length) {
      warnings.push('The file says it holds ' + header.declaredCount + ' payment' +
        (header.declaredCount === 1 ? '' : 's') + ', but ' + payments.length + ' were read.');
    }

    return { payments: payments, header: header, warnings: warnings };
  }

  // Does this text look like an XML document at all? Used to route a pasted
  // blob to the right parser without guessing twice.
  function looksLikeXml(text) {
    var s = String(text == null ? '' : text).replace(/^﻿/, '').trim();
    return s.charAt(0) === '<';
  }

  return {
    parseSepaXml: parseSepaXml,
    parseXml: parseXml,
    amountToCents: amountToCents,
    looksLikeXml: looksLikeXml,
    looksLikeReference: looksLikeReference
  };
});
