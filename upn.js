/*
 * upn.js — build a Slovenian UPN QR payload (the format NLB Klik, mBills, SKB,
 * Intesa and every other Slovenian bank app scans).
 *
 * This is the mirror image of convert.js: that one reads a UPN QR and emits
 * EPC for foreign apps, this one emits UPN QR for domestic apps.
 *
 * Source of truth: ZBS "Technical Standard of the QR Universal Payment Order
 * (UPN QR Form)", version 1.1, section 5.
 *   https://www.zbs-giz.si/wp-content/uploads/2021/10/EN_Tehnicni_standard_UPN_QR.pdf
 *
 * The parts that matter here (§5.1 / §5.2):
 *   - 20 fields, each terminated by LF (0x0A). Blank fields carry only the LF.
 *   - Field 20 is the control sum: strlen(N1+'\n') + … + strlen(N19+'\n'),
 *     written as 3 digits with leading zeros.
 *   - Character set ISO 8859-2, signalled with ECI 000004.
 *   - QR version 15 (77x77) is REQUIRED regardless of how much data there is,
 *     data type Byte, error correction level M.
 *   - Maximum data length including punctuation (excluding the reserve field)
 *     is 411 characters.
 *
 * Pure and DOM-free: runs in the browser (window.UPNQR) and under node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.UPNQR = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- ISO 8859-2 (Latin-2) encoding --------------------------------------

  // Bytes 0xA0–0xFF of the ISO 8859-2 table. 0x00–0x7F are plain ASCII and
  // 0x80–0x9F are unused by the standard (see the code table in §5.1).
  // test.js verifies this string against TextDecoder('iso-8859-2'), so a typo
  // here cannot survive the test suite.
  var LATIN2_HIGH =
    '\u00a0\u0104\u02d8\u0141\u00a4\u013d\u015a\u00a7\u00a8\u0160\u015e\u0164' +
    '\u0179\u00ad\u017d\u017b\u00b0\u0105\u02db\u0142\u00b4\u013e\u015b\u02c7' +
    '\u00b8\u0161\u015f\u0165\u017a\u02dd\u017e\u017c\u0154\u00c1\u00c2\u0102' +
    '\u00c4\u0139\u0106\u00c7\u010c\u00c9\u0118\u00cb\u011a\u00cd\u00ce\u010e' +
    '\u0110\u0143\u0147\u00d3\u00d4\u0150\u00d6\u00d7\u0158\u016e\u00da\u0170' +
    '\u00dc\u00dd\u0162\u00df\u0155\u00e1\u00e2\u0103\u00e4\u013a\u0107\u00e7' +
    '\u010d\u00e9\u0119\u00eb\u011b\u00ed\u00ee\u010f\u0111\u0144\u0148\u00f3' +
    '\u00f4\u0151\u00f6\u00f7\u0159\u016f\u00fa\u0171\u00fc\u00fd\u0163\u02d9';

  var LATIN2_MAP = null;
  function latin2Map() {
    if (LATIN2_MAP) return LATIN2_MAP;
    LATIN2_MAP = {};
    for (var i = 0; i < LATIN2_HIGH.length; i++) {
      LATIN2_MAP[LATIN2_HIGH.charAt(i)] = 0xA0 + i;
    }
    return LATIN2_MAP;
  }

  // Fold a character that Latin-2 has no byte for down to something it does:
  // strip the diacritic (NFD, drop combining marks) and retry, else '?'.
  // Keeps foreign names readable instead of turning them into mojibake.
  function foldChar(ch) {
    var map = latin2Map();
    var stripped;
    try {
      stripped = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    } catch (e) {
      stripped = ch;
    }
    var out = '';
    for (var i = 0; i < stripped.length; i++) {
      var c = stripped.charAt(i);
      var code = c.charCodeAt(0);
      if (code < 0x80 || map[c] != null) out += c;
    }
    return out || '?';
  }

  // Replace every character the standard's code table can't carry. Applied
  // BEFORE lengths are measured, so the control sum always matches the bytes.
  //
  // LF is deliberately preserved: this runs over the assembled record too,
  // where LF is the field separator and NOT stray whitespace. Newlines that
  // appear inside a single field value are flattened by clean() instead.
  function toLatin2Text(s) {
    s = String(s == null ? '' : s);
    var map = latin2Map();
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      var code = ch.charCodeAt(0);
      if (code === 0x0a) { out += ch; continue; }
      if (code < 0x20 || code === 0x7f) { out += ' '; continue; }
      if (code < 0x80 || map[ch] != null) { out += ch; continue; }
      out += foldChar(ch);
    }
    return out;
  }

  function toLatin2Bytes(s) {
    var text = toLatin2Text(s);
    var map = latin2Map();
    var bytes = [];
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      var code = ch.charCodeAt(0);
      bytes.push(code < 0x80 ? code : (map[ch] != null ? map[ch] : 0x3f));
    }
    return bytes;
  }

  // ---- field helpers -------------------------------------------------------

  function clean(s) {
    // Single line, no double spaces, no leading/trailing spaces — §5.2 says
    // "no leading or following spaces" for every free-text field.
    return toLatin2Text(s).replace(/\s+/g, ' ').trim();
  }

  function clip(s, n) {
    return s.length > n ? s.slice(0, n).trim() : s;
  }

  function normIban(s) {
    return String(s == null ? '' : s).replace(/\s+/g, '').toUpperCase();
  }

  // Model + reference joined without spaces, e.g. "SI19 11414928-62006" ->
  // "SI1911414928-62006". Empty means "no reference", which the SI model rules
  // express as SI99.
  function normReference(s) {
    var r = clean(s).replace(/\s+/g, '').toUpperCase();
    if (!r) return 'SI99';
    if (/^(SI|RF)\d{2}$/.test(r)) return r; // bare model, no reference digits
    return r;
  }

  // §5.2 field 9: cents, no decimal point, zero-padded to 11 digits.
  // "If 0, the content is 00000000000."
  function formatAmount(cents) {
    if (cents == null || !isFinite(cents) || cents < 0) cents = 0;
    cents = Math.round(cents);
    if (cents > 99999999999) cents = 0; // > 999,999,999.99 is out of range
    var s = String(cents);
    while (s.length < 11) s = '0' + s;
    return s;
  }

  // §5.2 fields 10 and 14: 'DD.MM.YYYY'. Accepts an ISO date (as XML carries)
  // or an already-formatted Slovenian date; anything else yields ''.
  function formatDate(s) {
    var t = clean(s);
    if (!t) return '';
    var iso = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return iso[3] + '.' + iso[2] + '.' + iso[1];
    var si = t.match(/^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})$/);
    if (si) {
      return ('0' + si[1]).slice(-2) + '.' + ('0' + si[2]).slice(-2) + '.' + si[3];
    }
    return '';
  }

  // Field order and maximum lengths, per the §5.2 table. A max of 0 means the
  // standard sets no explicit limit beyond the 411-character record ceiling.
  var FIELD_LIMITS = [
    5,   // 1  leading style "UPNQR"
    34,  // 2  payer's IBAN
    1,   // 3  deposit  (polog)
    1,   // 4  withdrawal (dvig)
    26,  // 5  payer's reference    (4 model + 22 reference)
    33,  // 6  payer's name
    33,  // 7  payer's street and no.
    33,  // 8  payer's city
    11,  // 9  amount in cents
    10,  // 10 date of payment
    1,   // 11 urgent
    4,   // 12 purpose code
    42,  // 13 purpose of payment
    10,  // 14 payment deadline
    34,  // 15 recipient's IBAN
    26,  // 16 recipient's reference (4 model + 22 reference)
    33,  // 17 recipient's name
    33,  // 18 recipient's street and no.
    33   // 19 recipient's city
  ];

  var MAX_RECORD_CHARS = 411; // §5.2 footnote

  /**
   * Build the UPN QR payload text.
   *
   * Returns { text, fields, controlSum, length, clipped } where `clipped` lists
   * the human names of any fields the standard's length limits forced us to
   * shorten — the caller surfaces that rather than silently truncating a name.
   */
  function buildUpnPayload(input) {
    input = input || {};

    var raw = [
      'UPNQR',
      normIban(input.payerIban),
      input.deposit ? 'X' : '',
      input.withdrawal ? 'X' : '',
      input.payerReference ? normReference(input.payerReference) : '',
      clean(input.payerName),
      clean(input.payerStreet),
      clean(input.payerCity),
      formatAmount(input.amountCents),
      formatDate(input.paymentDate),
      input.urgent ? 'X' : '',
      clean(input.purposeCode).toUpperCase().replace(/[^A-Z]/g, ''),
      clean(input.purposeText),
      formatDate(input.dueDate),
      normIban(input.recipientIban),
      normReference(input.recipientReference),
      clean(input.recipientName),
      clean(input.recipientStreet),
      clean(input.recipientCity)
    ];

    var LABELS = [
      '', 'payer IBAN', '', '', 'payer reference', 'payer name', 'payer street',
      'payer city', '', '', '', 'purpose code', 'purpose of payment', '',
      'recipient IBAN', 'recipient reference', 'recipient name',
      'recipient street', 'recipient city'
    ];

    var clipped = [];
    var fields = [];
    for (var i = 0; i < raw.length; i++) {
      var v = raw[i];
      if (v.length > FIELD_LIMITS[i]) {
        v = clip(v, FIELD_LIMITS[i]);
        if (LABELS[i]) clipped.push(LABELS[i]);
      }
      fields.push(v);
    }

    // §5.2 field 20: sum of strlen(field + '\n') over fields 1..19.
    var sum = 0;
    for (var j = 0; j < fields.length; j++) sum += fields[j].length + 1;
    var controlSum = ('00' + sum).slice(-3);
    fields.push(controlSum);

    var text = fields.join('\n') + '\n';
    return {
      text: text,
      fields: fields,
      controlSum: controlSum,
      length: text.length,
      clipped: clipped
    };
  }

  // Map a payment (a parsed UPN QR, or one transaction out of a pain.001 file —
  // they share field names) onto the UPN QR input shape.
  function fromPayment(p) {
    p = p || {};
    return buildUpnPayload({
      payerIban: '',            // left to the bank app: you pick the account there
      payerName: p.payerName,
      payerStreet: p.payerStreet,
      payerCity: p.payerCity,
      amountCents: p.amountCents,
      purposeCode: p.purposeCode,
      purposeText: p.purposeText,
      dueDate: p.dueDate || p.executionDate,
      recipientIban: p.recipientIban,
      recipientReference: p.recipientReference,
      recipientName: p.recipientName,
      recipientStreet: p.recipientStreet,
      recipientCity: p.recipientCity
    });
  }

  return {
    buildUpnPayload: buildUpnPayload,
    fromPayment: fromPayment,
    toLatin2Bytes: toLatin2Bytes,
    toLatin2Text: toLatin2Text,
    formatAmount: formatAmount,
    formatDate: formatDate,
    normReference: normReference,
    FIELD_LIMITS: FIELD_LIMITS,
    MAX_RECORD_CHARS: MAX_RECORD_CHARS,
    LATIN2_HIGH: LATIN2_HIGH,
    ECI_ISO_8859_2: 4,
    QR_VERSION: 15,
    QR_ECC: 'M'
  };
});
