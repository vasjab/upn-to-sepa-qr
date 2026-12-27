/* Node test for convert.js — run with: node test.js */
const A = require('./convert.js');

let pass = 0, fail = 0;
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { pass++; }
  else { fail++; console.error('FAIL: ' + msg + '\n   expected: ' + e + '\n   actual:   ' + a); }
}
function ok(cond, msg) { if (cond) pass++; else { fail++; console.error('FAIL: ' + msg); } }

// A realistic UPN QR payload (the text a UPN QR encodes). 20 LF-separated lines.
const sampleUpn = [
  'UPNQR',
  '',                       // payer IBAN
  '',                       // deposit
  '',                       // withdrawal
  '',                       // payer reference
  'JOŽE NOVAK',             // payer name (contains Ž)
  'DUNAJSKA CESTA 1',
  '1000 LJUBLJANA',
  '00000012345',            // amount = 123.45 EUR
  '',                       // payment date
  '',                       // urgent
  'OTHR',                   // purpose code
  'Plačilo računa 2024-001',// purpose text (č)
  '17.07.2026',             // due date
  'SI56263300012039086',    // recipient IBAN (valid SI example)
  'SI121234567890',         // recipient reference (sklic)
  'ELEKTRO LJUBLJANA D.D.', // recipient name
  'SLOVENSKA CESTA 58',
  '1000 LJUBLJANA',
  '183'                     // control sum
].join('\n');

// --- parsing ---
const p = A.parseUpnQr(sampleUpn);
eq(p.recipientName, 'ELEKTRO LJUBLJANA D.D.', 'recipient name');
eq(p.recipientIban, 'SI56263300012039086', 'recipient IBAN');
eq(p.recipientReference, 'SI121234567890', 'recipient reference');
eq(p.purposeCode, 'OTHR', 'purpose code');
eq(p.purposeText, 'Plačilo računa 2024-001', 'purpose text preserved (č)');
eq(p.amountCents, 12345, 'amount parsed to cents');

// --- amount bounds (reject absurd/overflowing amounts) ---
eq(A.parseUpnAmountCents('99999999999'), 99999999999, 'max amount (999,999,999.99) accepted');
eq(A.parseUpnAmountCents('100000000000'), null, 'over-max amount -> null');
eq(A.parseUpnAmountCents('999999999999999999999999'), null, 'absurd 24-digit amount -> null (no silent wrap)');
eq(A.parseUpnAmountCents('00000012345'), 12345, 'normal padded amount still parses');

// --- IBAN validation ---
ok(A.isValidIban('SI56263300012039086'), 'valid SI IBAN passes checksum');
ok(!A.isValidIban('SI56263300012039087'), 'tampered SI IBAN fails checksum');
ok(A.isValidIban('DE89370400440532013000'), 'valid DE IBAN passes checksum');

// --- reference formatting ---
eq(A.formatReference('SI121234567890'), 'SI12 1234567890', 'SI ref gets a space after model');
eq(A.formatReference('SI99'), '', 'SI99 with no digits -> empty');
eq(A.formatReference('SI00'), '', 'SI00 with no digits -> empty');
eq(A.formatReference(''), '', 'empty ref -> empty');
eq(A.formatReference('HR04276805780'), 'HR04 276805780', 'HR ref gets a space after model');
eq(A.formatReference('HR99'), '', 'HR99 with no digits -> empty');
eq(A.formatReference('RF18539007547034'), 'RF18539007547034', 'RF ref passes through untouched');

// --- amount formatting ---
eq(A.formatEpcAmount(12345), 'EUR123.45', 'amount -> EUR123.45');
eq(A.formatEpcAmount(5), 'EUR0.05', 'small amount padded to 2 decimals');
eq(A.formatEpcAmount(0), '', 'zero amount omitted');
eq(A.formatEpcAmount(null), '', 'null amount omitted');
eq(A.formatEpcAmount(100000), 'EUR1000.00', 'thousands, no separator');

// --- full EPC payload ---
const epc = A.upnToEpc(p);
const epcLines = epc.split('\n');
eq(epcLines[0], 'BCD', 'EPC service tag');
eq(epcLines[1], '002', 'EPC version 002');
eq(epcLines[2], '1', 'EPC charset 1 (UTF-8)');
eq(epcLines[3], 'SCT', 'EPC identification SCT');
eq(epcLines[4], '', 'EPC BIC empty (optional in v002)');
eq(epcLines[5], 'ELEKTRO LJUBLJANA D.D.', 'EPC beneficiary name');
eq(epcLines[6], 'SI56263300012039086', 'EPC IBAN');
eq(epcLines[7], 'EUR123.45', 'EPC amount');
eq(epcLines[8], 'OTHR', 'EPC purpose');
eq(epcLines[9], '', 'EPC structured remittance empty');
eq(epcLines[10], 'SI12 1234567890 Plačilo računa 2024-001', 'EPC unstructured remittance = ref + purpose');
ok(epcLines.length === 11, 'trailing empty (line 11) trimmed -> 11 lines');
ok(Buffer.byteLength(epc, 'utf8') <= 331, 'EPC payload within 331 bytes (' + Buffer.byteLength(epc,'utf8') + ')');

// --- open-amount bill ---
const openUpn = sampleUpn.replace('00000012345', '00000000000');
const po = A.parseUpnQr(openUpn);
eq(po.amountCents, 0, 'zero amount parsed');
const epcOpen = A.upnToEpc(po).split('\n');
eq(epcOpen[7], '', 'open amount -> EPC amount line empty');

// --- SI99 (no structured reference) ---
const noRefUpn = sampleUpn.replace('SI121234567890', 'SI99');
const pn = A.parseUpnQr(noRefUpn);
eq(A.upnToEpc(pn).split('\n')[10], 'Plačilo računa 2024-001', 'SI99 -> remittance is purpose only');

// --- validation surfaces problems ---
const v = A.validate(p);
eq(v.errors, [], 'valid sample -> no errors');
const vBad = A.validate(A.parseUpnQr(sampleUpn.replace('SI56263300012039086', '')));
ok(vBad.errors.length === 1, 'missing IBAN -> one error');

// --- 331-byte EPC ceiling is enforced by trimming remittance ---
const longPurpose = 'X'.repeat(300);
const bigUpn = sampleUpn.replace('Plačilo računa 2024-001', longPurpose);
const epcBig = A.upnToEpc(A.parseUpnQr(bigUpn));
ok(A.utf8Len(epcBig) <= A.EPC_MAX_BYTES, 'oversized payload trimmed to <=331 bytes (' + A.utf8Len(epcBig) + ')');
ok(epcBig.split('\n')[6] === 'SI56263300012039086', 'IBAN preserved when remittance trimmed');
ok(epcBig.split('\n')[7] === 'EUR123.45', 'amount preserved when remittance trimmed');

// --- oversized non-remittance fields (BIC/IBAN) can't blow the ceiling ---
const epcLongBic = A.buildEpcPayload({ name: 'N', iban: 'SI56263300012039086', bic: 'X'.repeat(400), amountCents: 1, purposeCode: '', remittance: 'short' });
ok(A.utf8Len(epcLongBic) <= A.EPC_MAX_BYTES, 'long BIC clipped -> payload <=331 (' + A.utf8Len(epcLongBic) + ')');
ok(epcLongBic.split('\n')[4].length <= 11, 'BIC clipped to <=11 chars');
const epcLongIban = A.buildEpcPayload({ name: 'N', iban: 'SI' + '9'.repeat(60), bic: '', amountCents: 1, purposeCode: '', remittance: 'x' });
ok(epcLongIban.split('\n')[6].length <= 34, 'IBAN clipped to <=34 chars');

// --- RF (ISO 11649) reference passes through into remittance ---
const rfUpn = sampleUpn.replace('SI121234567890', 'RF18539007547034');
eq(A.upnToEpc(A.parseUpnQr(rfUpn)).split('\n')[10], 'RF18539007547034 Plačilo računa 2024-001', 'RF ref carried in remittance');

// --- non-UPN input throws ---
let threw = false;
try { A.parseUpnQr('http://example.com/pay?x=1'); } catch (e) { threw = (e.code === 'NOT_UPN'); }
ok(threw, 'non-UPN input throws NOT_UPN');

// --- ISO-8859-2 decode path (mirrors what the browser does with jsQR bytes) ---
// Encode "JOŽE ČŠŽ" in ISO-8859-2 byte values and decode back.
const latin2 = { 'Ž': 0xAE, 'Č': 0xC8, 'Š': 0xA9, 'ž': 0xBE, 'č': 0xE8, 'š': 0xB9 };
function encLatin2(s){ return Uint8Array.from([...s].map(ch => latin2[ch] != null ? latin2[ch] : ch.charCodeAt(0))); }
const bytes = encLatin2('JOŽE ČŠŽ');
const decoded = new TextDecoder('iso-8859-2').decode(bytes);
eq(decoded, 'JOŽE ČŠŽ', 'ISO-8859-2 round-trips Slovenian chars');
// And that same byte stream is NOT valid UTF-8 (so the browser heuristic picks Latin-2)
let utf8Fatal = false;
try { new TextDecoder('utf-8', {fatal:true}).decode(bytes); } catch(e){ utf8Fatal = true; }
ok(utf8Fatal, 'Latin-2 Slovenian bytes are rejected by strict UTF-8 (heuristic works)');

// =====================================================================
// hub3.js — Croatian HUB-3 / HUB-3A payment slips
// =====================================================================
const HR = require('./hub3.js');

// Verbatim payload decoded out of the PDF417 barcode on a real A1 Hrvatska
// bill (July 2026) — the reference case this support was built against. Note
// the trailing LF and the trailing space on the payer name: both are what the
// issuer actually emits, so the parser has to cope with them.
const sampleHub3 =
  'HRVHUB30\nEUR\n000000000002788\nSebastjan Zic \nPaska 1\n51500 Punat\n' +
  'A1 Hrvatska d.o.o.\nVrtni put 1\n10000 Zagreb\nHR4623900011100337943\n' +
  'HR04\n276805780\nOTLC\nPlacanje racuna za A1 usluge\n';

const h = HR.parseHub3(sampleHub3);
eq(h.source, 'hub3', 'parsed record is tagged as HUB-3');
eq(h.currency, 'EUR', 'currency');
eq(h.amountCents, 2788, 'amount 27.88 EUR -> 2788 cents');
eq(h.payerName, 'Sebastjan Zic', 'payer name (trailing space trimmed)');
eq(h.payerStreet, 'Paska 1', 'payer street');
eq(h.payerCity, '51500 Punat', 'payer city');
eq(h.recipientName, 'A1 Hrvatska d.o.o.', 'recipient name');
eq(h.recipientStreet, 'Vrtni put 1', 'recipient street');
eq(h.recipientCity, '10000 Zagreb', 'recipient city');
eq(h.recipientIban, 'HR4623900011100337943', 'recipient IBAN');
eq(h.recipientReference, 'HR04 276805780', 'model + poziv na broj joined for display');
eq(h.purposeCode, 'OTLC', 'purpose code (šifra namjene)');
eq(h.purposeText, 'Placanje racuna za A1 usluge', 'description (opis plaćanja)');
ok(A.isValidIban(h.recipientIban), 'A1 Hrvatska IBAN passes the mod-97 checksum');
eq(h.errors, [], 'a well-formed EUR slip has no errors');

// --- the whole point: that slip becomes a SEPA QR Revolut can scan ---
const hrEpc = A.buildEpcPayload({
  name: h.recipientName, iban: h.recipientIban, bic: '',
  amountCents: h.amountCents, purposeCode: h.purposeCode,
  remittance: A.buildRemittance(h)
}).split('\n');
eq(hrEpc[0], 'BCD', 'HR -> EPC service tag');
eq(hrEpc[5], 'A1 Hrvatska d.o.o.', 'HR -> EPC beneficiary name');
eq(hrEpc[6], 'HR4623900011100337943', 'HR -> EPC IBAN');
eq(hrEpc[7], 'EUR27.88', 'HR -> EPC amount');
eq(hrEpc[8], 'OTLC', 'HR -> EPC purpose code');
eq(hrEpc[9], '', 'HR -> EPC structured remittance empty (HRxx is not an RF reference)');
eq(hrEpc[10], 'HR04 276805780 Placanje racuna za A1 usluge',
   'HR -> EPC remittance = poziv na broj + description');
eq(A.validate(h).errors, [], 'parsed HR slip is payable');

// --- CRLF line endings (some issuers emit them) ---
const crlf = HR.parseHub3(sampleHub3.replace(/\n/g, '\r\n'));
eq(crlf.recipientIban, 'HR4623900011100337943', 'CRLF record parses identically');
eq(crlf.amountCents, 2788, 'CRLF record amount parses identically');

// --- amount field is 15 digits of cents ---
eq(HR.parseHub3AmountCents('000000000002788'), 2788, '15-digit padded amount');
eq(HR.parseHub3AmountCents('000000000000000'), 0, 'all-zero amount -> 0 (open amount)');
eq(HR.parseHub3AmountCents(''), null, 'empty amount -> null');
eq(HR.parseHub3AmountCents('999999999999999'), null, 'above the EPC ceiling -> null, not a wrong number');
const hOpen = HR.parseHub3(sampleHub3.replace('000000000002788', '000000000000000'));
eq(A.formatEpcAmount(hOpen.amountCents), '', 'open amount -> EPC amount line empty');
ok(A.validate(hOpen).warnings.length >= 1, 'open amount warns the user to type it in');

// --- model / poziv na broj joining ---
eq(HR.formatHrReference('HR04', '276805780'), 'HR04 276805780', 'model + reference');
eq(HR.formatHrReference('HR99', ''), '', 'model 99 with no digits -> no reference');
eq(HR.formatHrReference('HR99', '12345'), '12345', 'model 99 -> digits stand alone');
eq(HR.formatHrReference('', '12345'), '12345', 'no model -> digits stand alone');
eq(HR.formatHrReference('HR01', ''), '', 'model but no digits -> no reference');
const hNoRef = HR.parseHub3(sampleHub3.replace('HR04\n276805780', 'HR99\n'));
eq(A.buildRemittance(hNoRef), 'Placanje racuna za A1 usluge', 'no reference -> remittance is the description alone');

// --- pre-euro HRK slips must not be silently converted ---
const hrk = HR.parseHub3(sampleHub3.replace('EUR', 'HRK'));
eq(hrk.amountCents, null, 'HRK amount is dropped, never converted to euros');
ok(hrk.errors.length === 1 && /HRK/.test(hrk.errors[0]), 'HRK slip explains why the amount is missing');

// --- routing between the two standards ---
ok(HR.looksLikeHub3(sampleHub3), 'HUB-3 payload is recognised');
ok(!HR.looksLikeHub3(sampleUpn), 'a UPN QR is not mistaken for HUB-3');
ok(!HR.looksLikeHub3('http://example.com/pay'), 'a URL is not mistaken for HUB-3');
let threwHub3 = false;
try { HR.parseHub3(sampleUpn); } catch (e) { threwHub3 = (e.code === 'NOT_HUB3'); }
ok(threwHub3, 'non-HUB-3 input throws NOT_HUB3');

// =====================================================================
// xml.js — ISO 20022 pain.001 (SEPA credit transfer) file parsing
// =====================================================================
const X = require('./xml.js');

// Mirrors a real Slovenian e-banking export: two PmtInf groups, one with a
// structured SI reference, one with free-text Ustrd remittance.
const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>2026-07-23T15:52:32.780/0001</MsgId>
      <CreDtTm>2026-07-23T15:52:32.780</CreDtTm>
      <NbOfTxs>2</NbOfTxs>
      <CtrlSum>32768.46</CtrlSum>
      <InitgPty><Nm>Alpine Nation d.o.o.</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>96109724</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <ReqdExctnDt>2026-07-31</ReqdExctnDt>
      <Dbtr><Nm>Alpine Nation d.o.o.</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>SI56101000058610208</IBAN></Id><Ccy>EUR</Ccy></DbtrAcct>
      <DbtrAgt><FinInstnId><BIC>BAKOSI2X</BIC></FinInstnId></DbtrAgt>
      <CdtTrfTxInf>
        <PmtId><EndToEndId>SI005126080</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">4208.16</InstdAmt></Amt>
        <CdtrAgt><FinInstnId><BIC>BSLJSI2X</BIC></FinInstnId></CdtrAgt>
        <Cdtr><Nm>PREHODNI DAV&#268;NI PODRA&#268;UN</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>SI56011008881000030</IBAN></Id></CdtrAcct>
        <Purp><Cd>VATX</Cd></Purp>
        <RmtInf>
          <Strd>
            <CdtrRefInf><Tp><CdOrPrtry><Cd>SCOR</Cd></CdOrPrtry></Tp><Ref>SI1911414928-62006</Ref></CdtrRefInf>
            <AddtlRmtInf>Pla&#269;ilo DDV za: 6.2026</AddtlRmtInf>
          </Strd>
        </RmtInf>
      </CdtTrfTxInf>
    </PmtInf>
    <PmtInf>
      <PmtInfId>96109725</PmtInfId>
      <ReqdExctnDt>2026-07-24</ReqdExctnDt>
      <Dbtr><Nm>Alpine Nation d.o.o.</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>SI56101000058610208</IBAN></Id></DbtrAcct>
      <CdtTrfTxInf>
        <PmtId><EndToEndId>NOTPROVIDED</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">28560.30</InstdAmt></Amt>
        <Cdtr><Nm>FURS</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>SI56011006000043576</IBAN></Id></CdtrAcct>
        <Purp><Cd>VATX</Cd></Purp>
        <RmtInf><Ustrd>SI/SI11414928/Q2.2026</Ustrd></RmtInf>
      </CdtTrfTxInf>
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>`;

const doc = X.parseSepaXml(sampleXml);
eq(doc.payments.length, 2, 'two payments read from the file');
eq(doc.warnings, [], 'declared NbOfTxs matches the payments read');
eq(doc.header.declaredCount, 2, 'GrpHdr NbOfTxs');
eq(doc.header.declaredSum, 3276846, 'GrpHdr CtrlSum -> cents');
eq(doc.header.initiatingParty, 'Alpine Nation d.o.o.', 'initiating party');

const x0 = doc.payments[0];
eq(x0.recipientName, 'PREHODNI DAVČNI PODRAČUN', 'creditor name (numeric entities decoded)');
eq(x0.recipientIban, 'SI56011008881000030', 'creditor IBAN');
eq(x0.amountCents, 420816, 'amount 4208.16 -> cents');
eq(x0.currency, 'EUR', 'currency from the Ccy attribute');
eq(x0.purposeCode, 'VATX', 'purpose code');
eq(x0.recipientBic, 'BSLJSI2X', 'creditor BIC');
eq(x0.endToEndId, 'SI005126080', 'end-to-end id');
eq(x0.executionDate, '2026-07-31', 'execution date from the parent PmtInf');
eq(x0.payerName, 'Alpine Nation d.o.o.', 'debtor name from the parent PmtInf');
eq(x0.recipientReference, 'SI1911414928-62006', 'structured SI reference');
eq(x0.purposeText, 'Plačilo DDV za: 6.2026', 'AddtlRmtInf kept separate from the reference');
eq(A.buildRemittance(x0), 'SI19 11414928-62006 Plačilo DDV za: 6.2026',
   'EPC flattens ref + purpose into one remittance line');
eq(x0.errors, [], 'EUR payment has no errors');

const x1 = doc.payments[1];
eq(x1.recipientName, 'FURS', 'second creditor name');
eq(x1.amountCents, 2856030, 'amount 28560.30 -> cents');
eq(x1.endToEndId, '', 'NOTPROVIDED end-to-end id dropped');
eq(x1.recipientReference, '', 'free-text Ustrd is not treated as a reference');
eq(x1.purposeText, 'SI/SI11414928/Q2.2026', 'Ustrd becomes the purpose, verbatim');
eq(A.buildRemittance(x1), 'SI/SI11414928/Q2.2026', 'Ustrd carried into the EPC remittance');

// The whole point: each payment produces a scannable EPC payload.
const epcX0 = A.buildEpcPayload({
  name: x0.recipientName, iban: x0.recipientIban, bic: '',
  amountCents: x0.amountCents, purposeCode: x0.purposeCode, remittance: A.buildRemittance(x0)
}).split('\n');
eq(epcX0[5], 'PREHODNI DAVČNI PODRAČUN', 'XML payment -> EPC beneficiary name');
eq(epcX0[6], 'SI56011008881000030', 'XML payment -> EPC IBAN');
eq(epcX0[7], 'EUR4208.16', 'XML payment -> EPC amount');
eq(epcX0[10], 'SI19 11414928-62006 Plačilo DDV za: 6.2026', 'XML payment -> EPC remittance');

// --- amount parsing is exact (no float drift) ---
eq(X.amountToCents('4208.16'), 420816, 'decimal amount -> cents');
eq(X.amountToCents('0.07'), 7, 'sub-euro amount');
eq(X.amountToCents('1234'), 123400, 'integer amount -> cents');
eq(X.amountToCents('1.005'), 101, 'third decimal rounds half up');
eq(X.amountToCents('1.004'), 100, 'third decimal rounds down');
eq(X.amountToCents('1.1'), 110, 'single decimal digit padded');
eq(X.amountToCents('8.29'), 829, 'amount that float math would drift on');
eq(X.amountToCents(''), null, 'empty amount -> null');
eq(X.amountToCents('12,50'), null, 'comma decimal is not ISO 20022 -> null');
eq(X.amountToCents('-5.00'), null, 'negative amount -> null');
eq(X.amountToCents('99999999999999.00'), null, 'absurd amount -> null');

// --- non-EUR payments cannot carry their amount in an EPC QR ---
const usdDoc = X.parseSepaXml(sampleXml.replace('Ccy="EUR">4208.16', 'Ccy="USD">4208.16'));
eq(usdDoc.payments[0].amountCents, null, 'non-EUR amount is dropped, not silently converted');
ok(usdDoc.payments[0].errors.length === 1, 'non-EUR payment reports an error');
ok(/USD/.test(usdDoc.payments[0].errors[0]), 'the error names the actual currency');

// --- namespace prefixes, self-closing tags, CDATA, comments ---
const prefixed = `<?xml version="1.0"?>
<p:Document xmlns:p="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
  <!-- exported by the bank -->
  <p:CstmrCdtTrfInitn>
    <p:GrpHdr><p:NbOfTxs>1</p:NbOfTxs></p:GrpHdr>
    <p:PmtInf>
      <p:ReqdExctnDt><p:Dt>2026-08-01</p:Dt></p:ReqdExctnDt>
      <p:Dbtr><p:Nm>Payer</p:Nm></p:Dbtr>
      <p:CdtTrfTxInf>
        <p:Amt><p:InstdAmt Ccy="EUR">10.00</p:InstdAmt></p:Amt>
        <p:CdtrAgt><p:FinInstnId><p:BICFI>BSLJSI2X</p:BICFI></p:FinInstnId></p:CdtrAgt>
        <p:Cdtr><p:Nm><![CDATA[Mercator & co]]></p:Nm></p:Cdtr>
        <p:CdtrAcct><p:Id><p:IBAN>SI56263300012039086</p:IBAN></p:Id></p:CdtrAcct>
        <p:Purp/>
        <p:RmtInf><p:Ustrd>Racun 5</p:Ustrd><p:Ustrd>hvala</p:Ustrd></p:RmtInf>
      </p:CdtTrfTxInf>
    </p:PmtInf>
  </p:CstmrCdtTrfInitn>
</p:Document>`;
const pd = X.parseSepaXml(prefixed);
eq(pd.payments.length, 1, 'namespace-prefixed file parses');
eq(pd.payments[0].recipientName, 'Mercator & co', 'CDATA text taken verbatim');
eq(pd.payments[0].recipientIban, 'SI56263300012039086', 'prefixed IBAN');
eq(pd.payments[0].recipientBic, 'BSLJSI2X', 'pain.001.001.09 BICFI read as the BIC');
eq(pd.payments[0].executionDate, '2026-08-01', 'pain.001.001.09 ReqdExctnDt/Dt');
eq(pd.payments[0].purposeCode, '', 'self-closing <Purp/> yields no purpose code');
eq(pd.payments[0].purposeText, 'Racun 5 hvala', 'repeated Ustrd lines joined');

// --- header count mismatch is surfaced, not silently accepted ---
const miscount = X.parseSepaXml(sampleXml.replace('<NbOfTxs>2</NbOfTxs>', '<NbOfTxs>3</NbOfTxs>'));
ok(miscount.warnings.length === 1, 'NbOfTxs mismatch produces a warning');
eq(miscount.payments.length, 2, 'payments are still returned on a count mismatch');

// --- rejected inputs ---
function throwsWith(fn, code, msg) {
  let got = null;
  try { fn(); } catch (e) { got = e.code; }
  ok(got === code, msg + ' (got ' + got + ')');
}
throwsWith(() => X.parseSepaXml('UPNQR\n\n\n'), 'NOT_XML', 'plain text -> NOT_XML');
throwsWith(() => X.parseSepaXml('<a><b></a>'), 'NOT_XML', 'mismatched tags -> NOT_XML');
throwsWith(() => X.parseSepaXml('<a><b></b>'), 'NOT_XML', 'unclosed element -> NOT_XML');
throwsWith(() => X.parseSepaXml('<!DOCTYPE x [<!ENTITY a "b">]><a/>'), 'NOT_XML', 'DOCTYPE refused');
throwsWith(() => X.parseSepaXml('<Document><Foo/></Document>'), 'NOT_SEPA', 'non-SEPA XML -> NOT_SEPA');
throwsWith(
  () => X.parseSepaXml('<Document><CstmrDrctDbtInitn><PmtInf/></CstmrDrctDbtInitn></Document>'),
  'DIRECT_DEBIT', 'pain.008 direct debit -> DIRECT_DEBIT');
throwsWith(
  () => X.parseSepaXml('<Document><CstmrCdtTrfInitn><PmtInf><Dbtr><Nm>x</Nm></Dbtr></PmtInf></CstmrCdtTrfInitn></Document>'),
  'NO_PAYMENTS', 'credit-transfer file with no transactions -> NO_PAYMENTS');

// --- attribute values may contain '>' ---
const gtAttr = X.parseXml('<a><b n="x&gt;y">t</b></a>');
eq(gtAttr.children[0].attrs.n, 'x>y', 'entity-encoded > inside an attribute');
eq(X.parseXml('<a><b n="x>y">t</b></a>').children[0].attrs.n, 'x>y', 'raw > inside a quoted attribute');

// --- routing helper ---
ok(X.looksLikeXml('  <?xml version="1.0"?><Document/>'), 'XML text detected');
ok(!X.looksLikeXml('UPNQR\n\n'), 'UPN QR text is not XML');

// =====================================================================
// upn.js — building a Slovenian UPN QR (ZBS technical standard v1.1 §5)
// =====================================================================
const U = require('./upn.js');

// The Latin-2 table is hand-embedded (TextEncoder can't produce ISO-8859-2),
// so verify every one of its 96 code points against the platform decoder.
const latin2Ref = new TextDecoder('iso-8859-2')
  .decode(Uint8Array.from({ length: 96 }, (_, i) => 0xA0 + i));
eq(U.LATIN2_HIGH, latin2Ref, 'embedded ISO-8859-2 table matches TextDecoder exactly');
eq(U.LATIN2_HIGH.length, 96, 'ISO-8859-2 table covers 0xA0..0xFF');

// --- encoding ---
eq(U.toLatin2Bytes('AB'), [65, 66], 'ASCII passes through');
eq(U.toLatin2Bytes('ČŠŽčšž'), [0xC8, 0xA9, 0xAE, 0xE8, 0xB9, 0xBE], 'Slovenian letters -> Latin-2 bytes');
eq(U.toLatin2Bytes('a\nb'), [97, 0x0A, 98], 'LF survives: it separates the record fields');
eq(U.toLatin2Text('Ō'), 'O', 'char outside Latin-2 folds to its base letter');
eq(U.toLatin2Text('日'), '?', 'char with no Latin-2 fallback becomes ?');
eq(U.toLatin2Text('a\tb'), 'a b', 'stray control chars inside a value become spaces');

// --- amount, date, reference formatting (§5.2 rows 9, 10/14, 16) ---
eq(U.formatAmount(420816), '00000420816', 'amount is cents, zero-padded to 11');
eq(U.formatAmount(0), '00000000000', 'zero amount is all zeros, not blank');
eq(U.formatAmount(null), '00000000000', 'missing amount is all zeros');
eq(U.formatAmount(99999999999), '99999999999', 'max amount');
eq(U.formatDate('2026-07-31'), '31.07.2026', 'ISO date -> DD.MM.YYYY');
eq(U.formatDate('5.7.2026'), '05.07.2026', 'Slovenian date is zero-padded');
eq(U.formatDate(''), '', 'no date -> blank');
eq(U.formatDate('whenever'), '', 'unparseable date -> blank, never a wrong date');
eq(U.normReference('SI19 11414928-62006'), 'SI1911414928-62006', 'sklic loses its spaces');
eq(U.normReference(''), 'SI99', 'no reference -> SI99 (the "no model" marker)');

// --- record structure ---
const rec = U.buildUpnPayload({
  payerName: 'Janez Novak', payerStreet: 'Dunajska 1', payerCity: '1000 Ljubljana',
  amountCents: 8105, purposeCode: 'COST', purposeText: 'Payment of obligations 10/2016',
  recipientIban: 'SI56 0510 0801 0486 080', recipientReference: 'SI05 98765432100',
  recipientName: 'Novo podjetje d.o.o.', recipientStreet: 'Lepa cesta 15',
  recipientCity: '3698 Loški Potok'
});
eq(rec.fields.length, 20, 'record has 20 fields');
eq(rec.fields[0], 'UPNQR', 'field 1 is the UPNQR tag');
eq(rec.fields[8], '00000008105', 'field 9 amount');
eq(rec.fields[11], 'COST', 'field 12 purpose code');
eq(rec.fields[14], 'SI56051008010486080', 'field 15 recipient IBAN, spaces stripped');
eq(rec.fields[15], 'SI0598765432100', 'field 16 recipient reference');
eq(rec.fields[16], 'Novo podjetje d.o.o.', 'field 17 recipient name');
ok(rec.text.endsWith('\n'), 'record ends with the final LF');
eq(rec.text.split('\n').length - 1, 20, 'every one of the 20 fields is LF-terminated');

// Control sum: §5.2 field 20 = strlen(N1+'\n') + ... + strlen(N19+'\n').
const manualSum = rec.fields.slice(0, 19).reduce((a, f) => a + f.length + 1, 0);
eq(rec.controlSum, String(manualSum).padStart(3, '0'), 'control sum matches the spec formula');
eq(rec.controlSum.length, 3, 'control sum is 3 digits');
// An "empty" order is never really empty: UPNQR (5) + the 11-digit zero amount
// + the SI99 no-reference marker (4) + 19 LFs = 39.
eq(U.buildUpnPayload({}).controlSum, '039', 'empty order still has a well-formed control sum');

// --- field length limits (§5.2) are enforced and reported, not silent ---
const longRec = U.buildUpnPayload({
  recipientName: 'N'.repeat(80), purposeText: 'P'.repeat(80),
  recipientIban: 'SI56263300012039086'
});
eq(longRec.fields[16].length, 33, 'recipient name clipped to 33');
eq(longRec.fields[12].length, 42, 'purpose of payment clipped to 42');
ok(longRec.clipped.indexOf('recipient name') !== -1, 'clipping is reported to the caller');
ok(longRec.clipped.indexOf('purpose of payment') !== -1, 'purpose clipping reported');
eq(U.buildUpnPayload({ recipientName: 'Short' }).clipped, [], 'nothing clipped -> empty list');

// A record with every field maxed still fits the 411-character ceiling.
const maxRec = U.buildUpnPayload({
  payerIban: 'SI56' + '1'.repeat(15), payerReference: 'SI00' + '9'.repeat(22),
  payerName: 'A'.repeat(60), payerStreet: 'B'.repeat(60), payerCity: 'C'.repeat(60),
  amountCents: 99999999999, paymentDate: '2026-07-31', urgent: true,
  purposeCode: 'VATX', purposeText: 'D'.repeat(80), dueDate: '2026-12-31',
  recipientIban: 'DE89' + '3'.repeat(18), recipientReference: 'SI99' + '8'.repeat(22),
  recipientName: 'E'.repeat(60), recipientStreet: 'F'.repeat(60), recipientCity: 'G'.repeat(60)
});
ok(maxRec.length <= U.MAX_RECORD_CHARS,
   'fully populated record within the 411-char ceiling (' + maxRec.length + ')');

// --- an XML payment maps straight onto a UPN QR ---
const upnFromXml = U.fromPayment(doc.payments[0]);
eq(upnFromXml.fields[14], 'SI56011008881000030', 'XML payment -> UPN recipient IBAN');
eq(upnFromXml.fields[15], 'SI1911414928-62006', 'XML payment -> UPN sklic (its own field)');
eq(upnFromXml.fields[12], 'Plačilo DDV za: 6.2026', 'XML payment -> UPN namen (its own field)');
eq(upnFromXml.fields[8], '00000420816', 'XML payment -> UPN amount in cents');
eq(upnFromXml.fields[13], '31.07.2026', 'XML ReqdExctnDt -> UPN payment deadline');
eq(upnFromXml.fields[11], 'VATX', 'XML purpose code carried over');
eq(upnFromXml.fields[1], '', 'payer IBAN left blank: the bank app picks the account');

// A scanned UPN QR survives a round trip back out to a UPN QR.
const reUpn = U.fromPayment(p);
eq(reUpn.fields[14], 'SI56263300012039086', 'scanned UPN -> UPN recipient IBAN');
eq(reUpn.fields[15], 'SI121234567890', 'scanned UPN -> sklic preserved');
eq(reUpn.fields[16], 'ELEKTRO LJUBLJANA D.D.', 'scanned UPN -> recipient name preserved');
eq(reUpn.fields[8], '00000012345', 'scanned UPN -> amount preserved');

// --- the vendored PDF417 reader exposes everything app.js reaches for ---
// A truncated or wrong-build vendor/zxing.min.js would otherwise only show up
// as "no code found" the first time somebody scans a Croatian slip.
const ZXing = require('./vendor/zxing.min.js');
['PDF417Reader', 'RGBLuminanceSource', 'HybridBinarizer', 'BinaryBitmap'].forEach(n => {
  ok(typeof ZXing[n] === 'function', 'vendored ZXing exposes ' + n);
});
ok(ZXing.DecodeHintType && ZXing.DecodeHintType.TRY_HARDER != null, 'ZXing exposes DecodeHintType.TRY_HARDER');
ok(ZXing.BarcodeFormat && ZXing.BarcodeFormat.PDF_417 != null, 'ZXing exposes BarcodeFormat.PDF_417');
ok(typeof new ZXing.PDF417Reader().decode === 'function', 'PDF417Reader instances can decode');

// pdf.js refuses to run when its two halves come from different releases.
const pdfHalves = ['pdf.min.mjs', 'pdf.worker.min.mjs'].map(f =>
  require('fs').readFileSync(require('path').join(__dirname, 'vendor', f), 'utf8'));
ok(pdfHalves.every(src => src.includes('"4.10.38"')), 'both vendored pdf.js files are 4.10.38');

// --- end-to-end: encode as a real QR and decode it back ---
// Proves the ECI patch to vendor/qrcode-generator.js emits a conformant symbol.
const qrcode = require('./vendor/qrcode-generator.js');
const jsQR = require('./vendor/jsQR.js');

function renderToPixels(qr, scale = 4, quiet = 4) {
  const n = qr.getModuleCount(), size = (n + quiet * 2) * scale;
  const d = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (!qr.isDark(r, c)) continue;
    for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) {
      const i = (((r + quiet) * scale + y) * size + ((c + quiet) * scale + x)) * 4;
      d[i] = d[i + 1] = d[i + 2] = 0;
    }
  }
  return { data: d, size };
}

const upnText = U.fromPayment({
  amountCents: 420816, purposeCode: 'VATX', purposeText: 'Plačilo DDV za: 6.2026',
  executionDate: '2026-07-31', recipientIban: 'SI56011008881000030',
  recipientReference: 'SI19 11414928-62006', recipientName: 'PREHODNI DAVČNI PODRAČUN'
}).text;

const upnBytes = U.toLatin2Bytes(upnText);
qrcode.stringToBytes = function () { return upnBytes; };
const upnQr = qrcode(U.QR_VERSION, U.QR_ECC);
upnQr.addData(U.ECI_ISO_8859_2, 'ECI');
upnQr.addData(upnText, 'Byte');
upnQr.make();

eq(upnQr.getModuleCount(), 77, 'UPN QR is version 15 (77x77) as the standard requires');

const px = renderToPixels(upnQr);
const scan = jsQR(px.data, px.size, px.size, { inversionAttempts: 'dontInvert' });
ok(scan, 'rendered UPN QR is decodable');
const eciChunk = scan.chunks.find(c => c.type === 'eci');
ok(eciChunk, 'decoded symbol carries an ECI segment');
eq(eciChunk.assignmentNumber, 4, 'ECI assignment is 000004 (ISO-8859-2)');
const byteChunk = scan.chunks.find(c => c.type === 'byte');
eq(byteChunk.bytes.length, upnBytes.length, 'decoded byte count matches what was encoded');
ok(upnBytes.every((b, i) => b === byteChunk.bytes[i]), 'UPN QR round-trips byte-for-byte');
eq(new TextDecoder('iso-8859-2').decode(Uint8Array.from(byteChunk.bytes)), upnText,
   'decoded payload is identical, Slovenian characters included');

// The EPC path must keep working unchanged after the vendor patch.
qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
const epcQr = qrcode(0, 'M');
epcQr.addData(A.upnToEpc(p), 'Byte');
epcQr.make();
const epcPx = renderToPixels(epcQr);
const epcScan = jsQR(epcPx.data, epcPx.size, epcPx.size, { inversionAttempts: 'dontInvert' });
eq(epcScan && epcScan.data, A.upnToEpc(p), 'EPC QR (no ECI) still round-trips after the patch');

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
