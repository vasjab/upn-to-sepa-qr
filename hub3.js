/*
 * hub3.js — Croatian HUB-3 / HUB-3A payment slip ("nalog za nacionalna
 * plaćanja") -> the same payment record convert.js, upn.js and the UI already
 * pass around.
 *
 * The 2D code printed on a Croatian bill is a PDF417 barcode, not a QR — see
 * app.js for the scanning side. What it *encodes* is a plain 14-field,
 * LF-separated text record starting with "HRVHUB30", and that is what this
 * module reads.
 *
 * Source of truth: Croatian Banking Association (HUB) / FINA, "Jedinstvena
 * struktura 2D barkoda", form HUB-3A. Field order and maximum lengths (§ the
 * structure table):
 *
 *    1  HRVHUB30                     8   header, literal
 *    2  currency                     3   "EUR" (pre-2023 slips say "HRK")
 *    3  amount                      15   in cents (lipa), zero-padded
 *    4  payer name                  30
 *    5  payer address               27
 *    6  payer city                  27
 *    7  recipient name              25
 *    8  recipient address           25
 *    9  recipient city              27
 *   10  recipient IBAN              21
 *   11  model                        4   "HRxx"
 *   12  poziv na broj primatelja    22   the reference
 *   13  šifra namjene                4   SEPA purpose code, e.g. OTLC
 *   14  opis plaćanja               35   description
 *
 * Character set is ISO-8859-2, same as the Slovenian UPN QR — so the Latin-2
 * handling already in the app covers both.
 *
 * Pure and DOM-free: runs in the browser (window.HUB3) and under node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./convert.js'));
  else root.HUB3 = factory(root.UPN2EPC);
})(typeof self !== 'undefined' ? self : this, function (A) {
  'use strict';

  var HEADER = 'HRVHUB30';

  function clean(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  // Field order, for readability at the call site and for tests.
  var HUB3_FIELDS = [
    'tag',              // 1  "HRVHUB30"
    'currency',         // 2
    'amountRaw',        // 3  15-digit cents
    'payerName',        // 4
    'payerStreet',      // 5
    'payerCity',        // 6
    'recipientName',    // 7
    'recipientStreet',  // 8
    'recipientCity',    // 9
    'recipientIban',    // 10
    'model',            // 11 "HRxx"
    'reference',        // 12 poziv na broj
    'purposeCode',      // 13 šifra namjene
    'purposeText'       // 14 opis plaćanja
  ];

  /**
   * Parse the amount field: 15 digits of cents, zero-padded.
   * Returns integer cents, or null when the field carries no digits at all.
   * Zero is a real value here — a slip with an open amount writes all zeros.
   */
  function parseHub3AmountCents(raw) {
    var digits = String(raw == null ? '' : raw).replace(/[^0-9]/g, '');
    if (!digits) return null;
    var cents = parseInt(digits, 10);
    // The EPC QR tops out at 999,999,999.99. Anything above that is a malformed
    // field, and letting it through would round-trip via exponential notation
    // into a *different* number — so it is dropped rather than guessed at.
    if (!isFinite(cents) || cents < 0 || cents > 99999999999) return null;
    return cents;
  }

  /**
   * Join the model and poziv na broj the way the slip reads them: "HR04 276805780".
   * Model 99 is Croatia's "no model" — the digits, if any, stand on their own.
   * Returns '' when there is no reference to quote.
   */
  function formatHrReference(model, reference) {
    var m = clean(model).replace(/\s+/g, '').toUpperCase();
    var r = clean(reference).replace(/\s+/g, '');
    if (!r) return '';
    if (!m || /^(HR)?99$/.test(m)) return r;
    return m + ' ' + r;
  }

  function looksLikeHub3(text) {
    return String(text == null ? '' : text).trim().toUpperCase().indexOf(HEADER) === 0;
  }

  /**
   * Parse a HUB-3 record into the payment shape the rest of the app consumes
   * (same field names convert.js produces for a scanned UPN QR and xml.js
   * produces for a pain.001 transaction).
   *
   * Throws with .code = 'NOT_HUB3' when the record is not a HUB-3 payload.
   */
  function parseHub3(rawText) {
    var text = String(rawText == null ? '' : rawText)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n');
    var lines = text.split('\n');

    if ((lines[0] || '').trim().toUpperCase() !== HEADER) {
      var e = new Error('This does not look like a Croatian HUB-3 payment code.');
      e.code = 'NOT_HUB3';
      throw e;
    }

    var f = {};
    for (var i = 0; i < HUB3_FIELDS.length; i++) {
      f[HUB3_FIELDS[i]] = clean(lines[i]);
    }

    var currency = f.currency.toUpperCase();
    var amountCents = parseHub3AmountCents(f.amountRaw);

    var p = {
      source: 'hub3',
      // --- shared payment shape ---
      recipientName: f.recipientName,
      recipientIban: A.normalizeIban(f.recipientIban),
      recipientStreet: f.recipientStreet,
      recipientCity: f.recipientCity,
      recipientReference: formatHrReference(f.model, f.reference),
      purposeText: f.purposeText,
      purposeCode: f.purposeCode.toUpperCase().replace(/[^A-Z]/g, ''),
      amountCents: amountCents,
      payerName: f.payerName,
      payerStreet: f.payerStreet,
      payerCity: f.payerCity,
      // --- HUB-3 context the shared shape has no slot for ---
      currency: currency,
      amountRaw: f.amountRaw,
      model: f.model.toUpperCase(),
      reference: f.reference,
      errors: [],
      warnings: []
    };

    // Croatia switched to the euro on 1 January 2023, but HRK slips are still
    // in circulation on old paperwork. A EUR-only EPC QR cannot carry a kuna
    // amount, and converting it here would be a silent currency swap.
    if (currency && currency !== 'EUR') {
      p.errors.push('This slip is in ' + currency + ' (' + f.amountRaw.replace(/^0+/, '') +
        ' in minor units). Payment QR codes carry euros only, so the amount cannot ' +
        'travel in the QR — enter it in your bank app.');
      p.amountCents = null;
    }

    return p;
  }

  return {
    parseHub3: parseHub3,
    parseHub3AmountCents: parseHub3AmountCents,
    formatHrReference: formatHrReference,
    looksLikeHub3: looksLikeHub3,
    HUB3_FIELDS: HUB3_FIELDS,
    HEADER: HEADER
  };
});
