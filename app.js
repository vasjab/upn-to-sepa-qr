/* app.js — UI glue for the UPN / HUB-3 → SEPA (EPC) QR converter.
   pdf.js is loaded on demand, for PDF bills.
   Depends on globals: jsQR, ZXing (PDF417), qrcode (qrcode-generator),
   UPN2EPC (convert.js), SEPAXML (xml.js), UPNQR (upn.js), HUB3 (hub3.js). */
(function () {
  'use strict';
  var A = window.UPN2EPC;
  var X = window.SEPAXML;
  var U = window.UPNQR;
  var H = window.HUB3;

  var el = function (id) { return document.getElementById(id); };
  var inputCard = el('input-card');
  var listCard = el('list-card');
  var resultCard = el('result-card');
  var camera = el('camera');
  var video = el('video');
  var messages = el('messages');
  var qrCanvas = el('qr-canvas');
  var epcRaw = el('epc-raw');
  var toast = el('toast');
  var screenStatus = el('screen-status');
  var screenStatusText = el('screen-status-text');

  var fName = el('f-name'), fIban = el('f-iban'), fAmount = el('f-amount');
  // Kept apart because the Slovenian UPN form has separate sklic (reference)
  // and namen (purpose) fields; only the EPC QR flattens the two into one
  // unstructured remittance line.
  var fRef = el('f-ref'), fPurpose = el('f-purpose');

  // Offscreen canvas reused for decoding camera frames / uploaded images.
  var scanCanvas = document.createElement('canvas');

  var stream = null;         // active camera MediaStream
  var captureStream = null;  // active screen-capture MediaStream
  var scanning = false;      // camera loop flag
  var cameraStarting = false;// guards the async getUserMedia window (double-tap)
  var screenTimer = null;    // screen-capture poll timer
  var lastCamScan = 0;       // throttle timestamp for the camera loop
  var lastBarScan = 0;       // separate, slower throttle for the PDF417 pass
  var parsed = null;         // payment currently shown (parsed UPN, or an XML payment)
  var purposeCode = '';      // carried through from the UPN/XML, not user-edited
  var payments = [];         // payments read from an XML or multi-bill PDF file (empty = single-QR mode)
  var currentIndex = -1;     // index into `payments` while viewing one of them
  var xmlDoc = null;         // document behind `payments` — parsed XML, or a PDF's bills (header, warnings)
  var xmlFileName = '';      // name of the loaded file, for the list header
  var qrFormat = 'epc';      // 'epc' (foreign SEPA apps) | 'upn' (Slovenian apps)
  var lastUpn = null;        // last built UPN record, for the clipped-field notice
  var upnRefMoved = '';      // reference the UPN form couldn't carry in its sklic field

  // ---- 2D code text decoding (encoding-aware) ------------------------------
  // Both standards mandate ISO-8859-2 (Latin-2): the ZBS UPN QR and the Croatian
  // HUB-3 barcode alike. So we re-decode the raw bytes as Latin-2 rather than
  // trusting a UTF-8 guess (which mangles č/š/ž). Payment-critical fields (IBAN,
  // amount, reference, purpose code) are all ASCII, so the encoding choice only
  // ever affects display text — never the correctness of the payment itself.
  function decodeQrText(result) {
    try {
      var arr = result.binaryData;
      if (arr && arr.length) {
        return new TextDecoder('iso-8859-2').decode(Uint8Array.from(arr));
      }
    } catch (e) { /* TextDecoder/label unsupported — fall through */ }
    return result.data || '';
  }

  // ZXing hands PDF417 content back as a JS string, decoding byte-compaction
  // bytes 1:1 into U+0080–U+00FF (i.e. as Latin-1). HUB-3 is Latin-2, so those
  // same bytes get re-read through the right table — the PDF417 counterpart of
  // decodeQrText() above. Pure-ASCII content (the common case, since HUB-3
  // generators tend to strip diacritics) passes through untouched.
  function relatin(s) {
    s = String(s == null ? '' : s);
    if (!/[\u0080-\u00ff]/.test(s)) return s;
    for (var i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0xff) return s; // not raw bytes
    try {
      var bytes = new Uint8Array(s.length);
      for (var k = 0; k < s.length; k++) bytes[k] = s.charCodeAt(k);
      return new TextDecoder('iso-8859-2').decode(bytes);
    } catch (e) { return s; }
  }

  // Is this the text of a payment code we can act on — a Slovenian UPN QR or a
  // Croatian HUB-3 slip?
  function looksLikePayment(text) {
    var s = String(text || '').trim().toUpperCase();
    return s.indexOf('UPNQR') === 0 || s.indexOf(H.HEADER) === 0;
  }

  // ---- amount helpers ------------------------------------------------------
  function centsToEuros(cents) {
    // Guard the SEPA ceiling so .toFixed() never emits exponential notation
    // (which would re-parse into a wrong amount).
    if (cents == null || cents <= 0 || !isFinite(cents) || cents > 99999999999) return '';
    return (cents / 100).toFixed(2);
  }
  function eurosToCents(str) {
    if (str == null) return null;
    var s = String(str).replace(/[^0-9.,-]/g, '');
    if (!s || s.indexOf('-') !== -1) return null; // amounts can't be negative
    // The LAST '.' or ',' is the decimal separator; any earlier ones are grouping.
    var dec = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
    var intPart, fracPart;
    if (dec === -1) { intPart = s; fracPart = ''; }
    else { intPart = s.slice(0, dec).replace(/[.,]/g, ''); fracPart = s.slice(dec + 1).replace(/[.,]/g, ''); }
    if (!intPart && !fracPart) return null;
    var euros = parseFloat((intPart || '0') + '.' + (fracPart || '0'));
    if (!isFinite(euros)) return null;
    return Math.round(euros * 100);
  }

  // ---- results view --------------------------------------------------------
  // `upn` is either a parsed UPN QR or one payment out of an XML file — both
  // expose the same recipient/amount/reference fields, so this view is shared.
  function showResult(upn) {
    parsed = upn;
    purposeCode = upn.purposeCode || '';
    fName.value = upn.recipientName || '';
    fIban.value = A.normalizeIban(upn.recipientIban) || '';
    fAmount.value = centsToEuros(upn.amountCents);
    // Reference and purpose stay separate: a scanned UPN QR, a Croatian HUB-3
    // slip and an XML payment all carry them as distinct fields, and the UPN QR
    // needs them that way.
    fRef.value = A.formatReference(upn.recipientReference) || '';
    fPurpose.value = (upn.purposeText || '').trim();
    setLocaleLabels(upn);

    clearInputError();
    inputCard.classList.add('hidden');
    listCard.classList.add('hidden');
    resultCard.classList.remove('hidden');
    renderListNav();
    // Re-trigger the entrance animation each time we land on a result.
    resultCard.classList.remove('reveal');
    void resultCard.offsetWidth;
    resultCard.classList.add('reveal');
    haptic();
    regenerate();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function haptic() {
    try { if (navigator.vibrate) navigator.vibrate(28); } catch (e) { /* no-op */ }
  }

  // The two countries call the same two fields different things. Label them the
  // way the bill in the user's hand does, so the fields are recognisable.
  function setLocaleLabels(p) {
    var hr = !!(p && p.source === 'hub3');
    el('ref-alt').textContent = hr ? 'poziv na broj' : 'sklic';
    el('purpose-alt').textContent = hr ? 'opis plaćanja' : 'namen';
  }

  // Rebuild the payload + QR in the selected format from the (possibly edited)
  // form fields.
  function regenerate() {
    var cents = eurosToCents(fAmount.value);
    // Keep edits on an XML payment so stepping through the list and back
    // doesn't throw them away.
    if (currentIndex >= 0 && payments[currentIndex]) {
      var p = payments[currentIndex];
      p.recipientName = fName.value;
      p.recipientIban = fIban.value;
      p.amountCents = cents;
      p.recipientReference = fRef.value;
      p.purposeText = fPurpose.value;
    }

    var payload;
    lastUpn = null;
    upnRefMoved = '';
    if (qrFormat === 'upn') {
      // The UPN form's sklic field only accepts Slovenian SIxx models and
      // ISO-11649 RF references. A Croatian "HR04 276805780" put there would be
      // rejected (or silently mis-filled) by a Slovenian bank app, so it moves
      // into the purpose line instead — where it still reaches the payee.
      var ref = fRef.value;
      var upnRef = /^(SI|RF)/i.test(ref.replace(/\s+/g, '')) ? ref : '';
      var upnNote = fPurpose.value;
      if (ref.trim() && !upnRef) {
        upnRefMoved = ref.trim();
        upnNote = (upnRefMoved + ' ' + upnNote).trim();
      }
      // UPN QR keeps sklic and namen in their own fields — no flattening.
      lastUpn = U.fromPayment({
        payerName: parsed && parsed.payerName,
        payerStreet: parsed && parsed.payerStreet,
        payerCity: parsed && parsed.payerCity,
        amountCents: cents,
        purposeCode: purposeCode,
        purposeText: upnNote,
        dueDate: (parsed && (parsed.dueDate || parsed.executionDate)) || '',
        recipientIban: fIban.value,
        recipientReference: upnRef,
        recipientName: fName.value,
        recipientStreet: parsed && parsed.recipientStreet,
        recipientCity: parsed && parsed.recipientCity
      });
      payload = lastUpn.text;
      renderUpnQr(qrCanvas, payload);
    } else {
      payload = A.buildEpcPayload({
        name: fName.value,
        iban: fIban.value,
        bic: '',
        amountCents: cents,
        purposeCode: purposeCode,
        // EPC has one unstructured remittance line, so the two fields merge here.
        remittance: A.buildRemittance({
          recipientReference: fRef.value,
          purposeText: fPurpose.value
        })
      });
      renderQr(qrCanvas, payload);
    }

    epcRaw.textContent = payload;
    renderMessages({
      recipientIban: A.normalizeIban(fIban.value),
      recipientName: fName.value.trim(),
      amountCents: cents
    });
  }

  // Switch output format and re-render. Also updates the "which app" caption,
  // since the whole point of the toggle is that different apps read different
  // codes.
  function setFormat(fmt) {
    qrFormat = fmt === 'upn' ? 'upn' : 'epc';
    var isUpn = qrFormat === 'upn';
    el('btn-fmt-upn').classList.toggle('is-on', isUpn);
    el('btn-fmt-epc').classList.toggle('is-on', !isUpn);
    el('btn-fmt-upn').setAttribute('aria-selected', String(isUpn));
    el('btn-fmt-epc').setAttribute('aria-selected', String(!isUpn));
    el('qr-cta').innerHTML = isUpn
      ? 'Open <span class="apps">NLB Klik, mBills, SKB…</span><br>and scan this like any UPN bill.'
      : 'Open <span class="apps">N26 → Send → Scan QR</span><br>and point it at this code.';
    el('raw-summary').textContent = isUpn
      ? 'show generated UPN QR data'
      : 'show generated SEPA (EPC) data';
    regenerate();
  }

  function renderMessages(view) {
    var v = A.validate(view);
    // Issues the XML reader found (foreign currency, unreadable amount…) sit on
    // the payment itself and can't be re-derived from the form fields.
    var errors = (parsed && parsed.errors ? parsed.errors : []).concat(v.errors);
    var warnings = (parsed && parsed.warnings ? parsed.warnings : []).concat(v.warnings);
    // The UPN form's field limits are much tighter than EPC's — say so rather
    // than quietly shipping a truncated recipient name.
    if (lastUpn && lastUpn.clipped.length) {
      warnings = warnings.concat(
        'The UPN form is limited to 33 characters per name/address line and 42 for the ' +
        'purpose, so this was shortened: ' + lastUpn.clipped.join(', ') + '.');
    }
    // A Croatian poziv na broj has no valid slot in a Slovenian UPN form.
    if (upnRefMoved) {
      warnings = warnings.concat(
        'The UPN form only accepts Slovenian SI references, so “' + upnRefMoved +
        '” was moved into the purpose line instead of the sklic field.');
    }
    var html = '';
    errors.forEach(function (m) { html += '<div class="msg error">' + esc(m) + '</div>'; });
    if (warnings.length) {
      html += '<div class="msg warn"><strong>Double-check before paying:</strong><ul>' +
        warnings.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ul></div>';
    }
    messages.innerHTML = html;

    // Don't claim "Payment ready" above a red box saying it isn't.
    var broken = errors.length > 0;
    resultCard.classList.toggle('has-error', broken);
    el('result-title').textContent = broken ? 'Needs a fix' : 'Payment ready';
    el('result-note').textContent = broken
      ? 'Complete the details below, then scan'
      : 'Review, then scan below to pay';
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // ---- QR rendering (qrcode-generator -> canvas) ---------------------------
  function renderQr(canvas, text) {
    qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8']; // EPC charset = UTF-8
    var qr = qrcode(0, 'M'); // type 0 = auto version; EPC mandates ECC level M
    qr.addData(text, 'Byte');
    qr.make();
    paintQr(canvas, qr);
  }

  // UPN QR, per the ZBS technical standard §5.1: version 15 (77x77) is required
  // regardless of how much data there is, byte mode, ECC level M, ISO-8859-2
  // declared with an ECI 000004 segment.
  function renderUpnQr(canvas, text) {
    var bytes = U.toLatin2Bytes(text);
    qrcode.stringToBytes = function () { return bytes; };
    var qr = qrcode(U.QR_VERSION, U.QR_ECC);
    qr.addData(U.ECI_ISO_8859_2, 'ECI');
    qr.addData(text, 'Byte');
    qr.make();
    qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8']; // don't leak the override
    paintQr(canvas, qr);
  }

  function paintQr(canvas, qr) {
    var count = qr.getModuleCount();
    var quiet = 4;                       // required quiet zone (modules)
    var total = count + quiet * 2;
    var scale = Math.max(2, Math.floor(680 / total)); // crisp internal resolution
    var size = total * scale;
    canvas.width = size; canvas.height = size;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000000';
    for (var r = 0; r < count; r++) {
      for (var c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
  }

  // ---- decoding entry points ----------------------------------------------
  function parsePaymentText(text) {
    return H.looksLikeHub3(text) ? H.parseHub3(text) : A.parseUpnQr(text);
  }

  // One decoded string, two possible standards: a Slovenian UPN QR ("UPNQR…")
  // or a Croatian HUB-3 slip ("HRVHUB30…"). Both parse into the same payment
  // shape, so everything downstream is shared.
  function handleDecodedText(text) {
    var payment;
    try {
      payment = parsePaymentText(text);
    } catch (e) {
      if (e && (e.code === 'NOT_UPN' || e.code === 'NOT_HUB3')) {
        showInputError('That code isn\'t a payment code. Scan the QR on a Slovenian UPN bill ' +
          '(položnica) or the barcode on a Croatian HUB-3A slip (uplatnica).');
      } else {
        showInputError('Could not read that code. Please try again.');
      }
      return;
    }
    clearPayments(); // a scanned code stands alone, not part of a loaded file
    showResult(payment);
  }

  // ---- XML payment files (ISO 20022 pain.001) ------------------------------
  // Read as bytes, then decode with whatever encoding the XML declaration names.
  // Bank exports are usually UTF-8 but windows-1250 / ISO-8859-2 still turn up,
  // and getting this wrong mangles č/š/ž in recipient names.
  function decodeXmlBytes(buffer) {
    var bytes = new Uint8Array(buffer);
    if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes);
    var head = '';
    for (var i = 0; i < Math.min(bytes.length, 256); i++) head += String.fromCharCode(bytes[i]);
    var m = head.match(/<\?xml[^>]*encoding\s*=\s*["']([\w-]+)["']/i);
    if (m) {
      try { return new TextDecoder(m[1]).decode(bytes); }
      catch (e) { /* unknown label — fall through to UTF-8 */ }
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  function handleXmlFile(file) {
    if (!file) return;
    clearInputError();
    var reader = new FileReader();
    reader.onload = function () {
      var text;
      try { text = decodeXmlBytes(reader.result); }
      catch (e) { showInputError('Could not read that file as text.'); return; }
      handleXmlText(text, file.name);
    };
    reader.onerror = function () { showInputError('Could not open that file.'); };
    reader.readAsArrayBuffer(file);
  }

  function handleXmlText(text, fileName) {
    var doc;
    try {
      doc = X.parseSepaXml(text);
    } catch (e) {
      showInputError(e && e.message ? e.message : 'Could not read that XML file.');
      return;
    }
    showPayments(doc, fileName);
  }

  // Show a batch of payments — from an XML file, or a PDF holding several bills.
  function showPayments(doc, fileName) {
    payments = doc.payments;
    xmlDoc = doc;
    xmlFileName = fileName || '';
    currentIndex = -1;
    parsed = null;
    renderList();
    // A single payment needs no list — go straight to its QR.
    if (payments.length === 1) showPaymentAt(0);
    else showList();
  }

  function clearPayments() {
    payments = [];
    xmlDoc = null;
    xmlFileName = '';
    currentIndex = -1;
  }

  function showList() {
    currentIndex = -1;
    parsed = null;
    renderList(); // pick up any edits made in the detail view
    clearInputError();
    inputCard.classList.add('hidden');
    resultCard.classList.add('hidden');
    listCard.classList.remove('hidden');
    listCard.classList.remove('reveal');
    void listCard.offsetWidth;
    listCard.classList.add('reveal');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // Errors that make a payment unpayable — the XML reader's own plus the
  // shared EPC validation, so a row flags exactly what the detail view will.
  function paymentErrors(p) {
    return (p.errors || []).concat(A.validate({
      recipientIban: A.normalizeIban(p.recipientIban),
      recipientName: (p.recipientName || '').trim(),
      amountCents: p.amountCents
    }).errors);
  }

  function formatEuro(cents) {
    var s = (cents / 100).toFixed(2).split('.');
    return '€' + s[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + s[1];
  }

  function renderList() {
    if (!xmlDoc) return;
    var total = 0, counted = 0;
    payments.forEach(function (p) {
      if (p.amountCents != null && p.amountCents > 0) { total += p.amountCents; counted++; }
    });

    el('list-title').textContent = payments.length + ' payment' + (payments.length === 1 ? '' : 's');
    var note = [];
    if (xmlFileName) note.push(xmlFileName);
    if (counted) {
      note.push(formatEuro(total) + (counted < payments.length
        ? ' (' + counted + ' of ' + payments.length + ')' : ''));
    }
    else if (xmlDoc.header.initiatingParty) note.push(xmlDoc.header.initiatingParty);
    el('list-note').textContent = note.join(' · ');

    el('list-messages').innerHTML = xmlDoc.warnings.length
      ? '<div class="msg warn">' + xmlDoc.warnings.map(esc).join(' ') + '</div>'
      : '';

    var box = el('payment-list');
    box.innerHTML = '';
    payments.forEach(function (p, i) {
      var errs = paymentErrors(p);
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'pay-row' + (errs.length ? ' has-error' : '');
      row.setAttribute('data-i', String(i));

      var sub = errs.length ? errs[0]
        : (A.buildRemittance(p) || p.recipientIban || p.executionDate || '');
      var amountHtml = (p.amountCents != null && p.amountCents > 0)
        ? '<span class="pay-amt">' + esc(formatEuro(p.amountCents)) + '</span>'
        : '<span class="pay-amt is-open">' +
            esc(p.currency && p.currency !== 'EUR' ? p.amountRaw + ' ' + p.currency : 'no amount') +
          '</span>';

      row.innerHTML =
        '<span class="pay-main">' +
          '<span class="pay-name">' + esc(p.recipientName || '(no recipient name)') + '</span>' +
          '<span class="pay-sub' + (errs.length ? ' is-error' : '') + '">' + esc(sub) + '</span>' +
        '</span>' +
        '<span class="pay-right">' + amountHtml +
          '<span class="pay-go" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg></span>' +
        '</span>';

      row.addEventListener('click', function () { showPaymentAt(i); });
      box.appendChild(row);
    });
  }

  function showPaymentAt(i) {
    if (i < 0 || i >= payments.length) return;
    currentIndex = i;
    showResult(payments[i]);
  }

  // The back / prev / next strip, shown only while stepping through a file.
  function renderListNav() {
    var nav = el('list-nav');
    if (currentIndex < 0 || payments.length < 2) { nav.classList.add('hidden'); return; }
    nav.classList.remove('hidden');
    el('nav-pos').textContent = (currentIndex + 1) + ' / ' + payments.length;
    el('btn-prev').disabled = currentIndex === 0;
    el('btn-next').disabled = currentIndex === payments.length - 1;
  }

  function showInputError(msg) {
    clearPayments();
    inputCard.classList.remove('hidden');
    listCard.classList.add('hidden');
    resultCard.classList.add('hidden');
    var box = el('input-buttons');
    var existing = document.getElementById('input-error');
    if (existing) existing.remove();
    var d = document.createElement('div');
    d.className = 'msg error'; d.id = 'input-error'; d.textContent = msg;
    box.parentNode.insertBefore(d, box);
  }
  function clearInputError() {
    var e = document.getElementById('input-error');
    if (e) e.remove();
  }

  // ---- 2D code scanning (QR + PDF417) --------------------------------------
  // Slovenian bills carry a QR; Croatian HUB-3A slips carry a PDF417 barcode,
  // which jsQR cannot see. ZXing reads PDF417 but costs an order of magnitude
  // more per frame, so it only ever runs after the cheap QR pass came up empty.

  // Draw a source (video or image) onto the offscreen canvas, downscaled so its
  // longest side is <= maxDim, and hand back the pixels. Bounds per-frame
  // CPU/battery cost regardless of camera/screen/photo resolution.
  // `angleDeg`, when given, rotates the source about its centre onto a canvas
  // grown to fit — see decodeImageFile() for why that is worth doing.
  function grabPixels(src, srcW, srcH, maxDim, angleDeg) {
    if (!srcW || !srcH) return null;
    var scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    var w = Math.max(1, Math.round(srcW * scale)), h = Math.max(1, Math.round(srcH * scale));
    var rad = (angleDeg || 0) * Math.PI / 180;
    var cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    var cw = Math.max(1, Math.ceil(w * cos + h * sin));
    var ch = Math.max(1, Math.ceil(w * sin + h * cos));
    // Setting width/height resets the context, so size the canvas first.
    scanCanvas.width = cw; scanCanvas.height = ch;
    var ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
    if (!rad) {
      ctx.drawImage(src, 0, 0, w, h);
    } else {
      // White, not transparent-black: the corners exposed by the rotation must
      // read as quiet zone, not as ink.
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
      ctx.translate(cw / 2, ch / 2);
      ctx.rotate(rad);
      ctx.drawImage(src, -w / 2, -h / 2, w, h);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    return ctx.getImageData(0, 0, cw, ch);
  }

  function qrTextFrom(px) {
    var r = jsQR(px.data, px.width, px.height, { inversionAttempts: 'attemptBoth' });
    return r ? decodeQrText(r) : '';
  }

  var zxReader = null, zxHints = null;
  function pdf417TextFrom(px) {
    if (!window.ZXing) return ''; // vendor script missing — QR still works
    try {
      if (!zxReader) {
        zxReader = new ZXing.PDF417Reader();
        zxHints = new Map();
        zxHints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.PDF_417]);
        zxHints.set(ZXing.DecodeHintType.TRY_HARDER, true);
      }
      // ZXing wants packed ARGB, one int per pixel, not the RGBA byte quads
      // getImageData() produces.
      var d = px.data, n = px.width * px.height;
      var argb = new Int32Array(n);
      for (var i = 0, j = 0; i < n; i++, j += 4) {
        argb[i] = (255 << 24) | (d[j] << 16) | (d[j + 1] << 8) | d[j + 2];
      }
      var src = new ZXing.RGBLuminanceSource(argb, px.width, px.height);
      var res = zxReader.decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(src)), zxHints);
      return res ? relatin(res.getText()) : '';
    } catch (e) {
      return ''; // NotFoundException / FormatException — nothing readable here
    } finally {
      if (zxReader) { try { zxReader.reset(); } catch (e2) { /* no-op */ } }
    }
  }

  // ---- camera --------------------------------------------------------------
  function startCamera() {
    if (scanning || cameraStarting) return; // re-entry guard (double-tap during async getUserMedia)
    clearInputError();
    decodeToken++;                          // abandon any in-flight image decode
    stopScreenCapture();                    // mutually exclusive with screen capture
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showInputError('Camera not available in this browser. Use "Upload image" instead.');
      return;
    }
    cameraStarting = true;
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 1280 } },
      audio: false
    }).then(function (s) {
      stream = s;
      video.srcObject = s;
      video.setAttribute('playsinline', '');
      el('input-buttons').classList.add('hidden');
      document.querySelector('details.adv').classList.add('hidden');
      camera.classList.remove('hidden');
      setupTorch(s);
      // Playback can reject independently of permission (iOS autoplay/abort). If
      // so, release the already-live stream and restore the UI — don't leak it.
      video.play().then(function () {
        cameraStarting = false;
        scanning = true;
        lastCamScan = 0;
        requestAnimationFrame(scanLoop);
      }).catch(function () {
        cameraStarting = false;
        stopCamera();
        showInputError('Could not start the camera preview. Try again, or use "Upload image".');
      });
    }).catch(function () {
      cameraStarting = false;
      showInputError('Camera permission was denied. Allow camera access, or use "Upload image".');
    });
  }

  function stopCamera() {
    scanning = false;
    cameraStarting = false;
    if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
    camera.classList.add('hidden');
    el('input-buttons').classList.remove('hidden');
    document.querySelector('details.adv').classList.remove('hidden');
  }

  function scanLoop() {
    if (!scanning) return;
    var t = nowMs();
    // Throttle to ~9 decodes/s — plenty for a static bill, far cheaper than 60fps.
    if (t - lastCamScan >= 110 && video.readyState === video.HAVE_ENOUGH_DATA) {
      lastCamScan = t;
      // PDF417 is far heavier than QR, so it gets its own slower cadence — and a
      // bigger frame, because a HUB-3A barcode's bars are thin.
      var tryBar = (t - lastBarScan) >= 500;
      var px = grabPixels(video, video.videoWidth, video.videoHeight, tryBar ? 1600 : 1024);
      if (px) {
        var text = qrTextFrom(px);
        if (!looksLikePayment(text) && tryBar) {
          lastBarScan = t;
          text = pdf417TextFrom(px) || text;
        }
        if (looksLikePayment(text)) { stopCamera(); handleDecodedText(text); return; }
      }
    }
    requestAnimationFrame(scanLoop);
  }

  function setupTorch(s) {
    var btn = el('btn-torch');
    var track = s.getVideoTracks()[0];
    var caps = track.getCapabilities ? track.getCapabilities() : {};
    if (!caps || !caps.torch) { btn.classList.add('hidden'); return; }
    var on = false;
    btn.classList.remove('hidden');
    btn.textContent = 'Torch'; // reset label in case a prior session left it "Torch off"
    btn.onclick = function () {
      on = !on;
      track.applyConstraints({ advanced: [{ torch: on }] }).catch(function () {});
      btn.textContent = on ? 'Torch off' : 'Torch';
    };
  }

  // ---- image file decoding -------------------------------------------------
  // Screenshots and photos are large and often hold a smallish code, so each
  // format gets a fast downscaled attempt and then a full-resolution one.
  //
  // Attempts are ordered cheapest-and-likeliest first:
  //   1. QR at each size — the common case, and a Slovenian bill should never
  //      pay the cost of Croatian support.
  //   2. PDF417 at each size, straight on.
  //   3. PDF417 at a few tilts. ZXing's PDF417 detector scans rows across the
  //      image, so a photo held even ~5° off level hides the barcode from it
  //      completely; straightening the picture brings it right back. Measured
  //      tolerance is ~3° of residual tilt, so ±6/±12 covers a hand-held photo
  //      up to ~14° off level.
  //
  // Each attempt can take a few hundred milliseconds and there is no worker to
  // hide that in, so they run one per turn of the event loop — the page keeps
  // painting instead of freezing on a miss.
  var decodeToken = 0;
  function decodeImageFile(img, done) {
    var iw = img.naturalWidth, ih = img.naturalHeight;
    var attempts = straightAttempts(iw, ih).concat(tiltAttempts(iw, ih));
    runAttempts(img, iw, ih, attempts, ++decodeToken, done);
  }

  // PDF417 gets a tighter ceiling: ZXing needs a second, full-size Int32Array
  // copy of every pixel, so a 12MP photo would cost ~100 MB at 4000px.
  function barTopFor(iw, ih) { return Math.min(Math.max(iw, ih), 2400); }

  function straightAttempts(iw, ih) {
    var maxSide = Math.max(iw, ih);
    // 4000px is the ceiling — beyond it one frame costs more memory than a phone
    // browser will reliably give us, and the extra detail buys nothing.
    var qrSizes = maxSide > 2000 ? [2000, Math.min(maxSide, 4000)] : [maxSide];
    var barTop = barTopFor(iw, ih);
    var barSizes = barTop > 2000 ? [2000, barTop] : [barTop];

    var attempts = [];
    qrSizes.forEach(function (s) { attempts.push({ size: s, angle: 0, qr: true }); });
    barSizes.forEach(function (s) { attempts.push({ size: s, angle: 0, qr: false }); });
    return attempts;
  }

  function tiltAttempts(iw, ih) {
    return [-6, 6, -12, 12].map(function (a) {
      return { size: barTopFor(iw, ih), angle: a, qr: false };
    });
  }

  // `mine` is the decodeToken this job owns; once it moves on, the job goes quiet.
  function runAttempts(img, iw, ih, attempts, mine, done) {
    var other = ''; // a code we found but can't pay from — better than "nothing found"
    var i = 0;

    (function step() {
      if (mine !== decodeToken) return; // superseded by a newer file
      if (i >= attempts.length) { done(other); return; }
      var a = attempts[i++];
      var px = grabPixels(img, iw, ih, a.size, a.angle);
      var text = px ? (a.qr ? qrTextFrom(px) : pdf417TextFrom(px)) : '';
      if (text && looksLikePayment(text)) { done(text); return; }
      if (text && !other) other = text;
      setTimeout(step, 0);
    })();
  }

  // ---- PDF bills -----------------------------------------------------------
  // Each page is drawn to a canvas and goes through the same QR → PDF417
  // attempts as a photo. pdf.js is ~1.8 MB, so it's only loaded on first use.
  //
  // It deliberately runs on this thread rather than in its usual worker: a
  // worker doesn't inherit the page's <meta> CSP, so `connect-src 'none'` would
  // no longer cover the code that reads the bill. Importing the worker module
  // here sets globalThis.pdfjsWorker, which pdf.js then uses in-page.
  var PDF_MAX_PAGES = 50;
  var PDF_PAGE_PX = 2400; // longest side of a rendered page, ~205 dpi on A4
  var pdfLib = null;

  function loadPdfLib() {
    if (!pdfLib) {
      pdfLib = import('./vendor/pdf.worker.min.mjs')
        .then(function () { return import('./vendor/pdf.min.mjs'); });
      pdfLib.catch(function () { pdfLib = null; }); // let the next try reload it
    }
    return pdfLib;
  }

  function isPdfFile(file) {
    return /\.pdf$/i.test(file.name || '') || /pdf/i.test(file.type || '');
  }

  function renderPdfPage(doc, n) {
    return doc.getPage(n).then(function (page) {
      var base = page.getViewport({ scale: 1 });
      var vp = page.getViewport({ scale: PDF_PAGE_PX / Math.max(base.width, base.height) });
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(vp.width));
      c.height = Math.max(1, Math.round(vp.height));
      // 'print' because the default intent paces itself with
      // requestAnimationFrame, which stalls when the tab is in the background.
      return page.render({ canvasContext: c.getContext('2d'), viewport: vp, intent: 'print' })
        .promise.then(function () { page.cleanup(); return c; });
    });
  }

  function handlePdfFile(file) {
    if (!file) return;
    clearInputError();
    var mine = ++decodeToken;
    var live = function () { return mine === decodeToken; };
    var task = null;
    setScreenStatus('Opening the PDF…');

    Promise.all([loadPdfLib(), file.arrayBuffer()]).then(function (r) {
      task = r[0].getDocument({ data: new Uint8Array(r[1]), isEvalSupported: false });
      return task.promise;
    }).then(function (doc) {
      var pages = Math.min(doc.numPages, PDF_MAX_PAGES);
      var texts = [];  // distinct payment codes, in page order
      var other = '';  // a code that isn't a payment

      function scanPages(n, attemptsFor) {
        if (!live() || n > pages) return Promise.resolve();
        setScreenStatus(pages > 1 ? 'Reading page ' + n + ' of ' + pages + '…' : 'Reading the code…');
        return renderPdfPage(doc, n).then(function (c) {
          return new Promise(function (resolve) {
            if (!live()) { resolve(''); return; }
            runAttempts(c, c.width, c.height, attemptsFor(c.width, c.height), mine, resolve);
          });
        }).then(function (text) {
          if (looksLikePayment(text)) { if (texts.indexOf(text) === -1) texts.push(text); }
          else if (text && !other) other = text;
          return scanPages(n + 1, attemptsFor);
        });
      }

      return scanPages(1, straightAttempts).then(function () {
        // Only a crooked scan needs the slow tilt pass.
        if (!texts.length && !other) return scanPages(1, tiltAttempts);
      }).then(function () {
        if (!live()) return;
        setScreenStatus('');
        showPdfPayments(texts, other, file.name, doc.numPages);
      });
    }).catch(function (e) {
      if (!live()) return;
      setScreenStatus('');
      showInputError(e && e.name === 'PasswordException'
        ? 'That PDF is password-protected. Open it, take a screenshot of the code and use that instead.'
        : 'Could not read that PDF. Take a screenshot of the code and use that instead.');
    }).then(function () { if (task) task.destroy(); });
  }

  function showPdfPayments(texts, other, fileName, numPages) {
    var skipped = numPages > PDF_MAX_PAGES
      ? 'Only the first ' + PDF_MAX_PAGES + ' of ' + numPages + ' pages were checked.' : '';
    if (!texts.length) {
      if (other) handleDecodedText(other); // explains that it isn't a payment code
      else showInputError(('No payment code found in that PDF. It needs the QR of a Slovenian ' +
        'UPN bill or the wide barcode of a Croatian HUB-3A slip. ' + skipped).trim());
      return;
    }
    if (texts.length === 1 && !skipped) { handleDecodedText(texts[0]); return; }
    // Several bills in one PDF: same list view as a bank XML file.
    showPayments({
      payments: texts.map(parsePaymentText),
      header: {},
      warnings: skipped ? [skipped] : []
    }, fileName);
  }

  function handleFile(file) {
    if (!file) return;
    clearInputError();
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      URL.revokeObjectURL(url);
      setScreenStatus('Reading the code…');
      decodeImageFile(img, function (text) {
        setScreenStatus('');
        if (text) { handleDecodedText(text); }
        else {
          showInputError('No payment code found in that image. Make sure the whole code — ' +
            'the QR on a Slovenian bill, or the wide barcode on a Croatian HUB-3A slip — ' +
            'is visible, level and not too small.');
        }
      });
    };
    img.onerror = function () { URL.revokeObjectURL(url); showInputError('Could not open that image file.'); };
    img.src = url;
  }

  // ---- screen capture ------------------------------------------------------
  // Grab a frame of a screen/window/tab the user picks and scan it for a QR.
  // The stream is released the instant we find a code (or give up) — we never
  // keep capturing the screen, and nothing leaves the device.
  function setScreenStatus(text) {
    if (text) { screenStatusText.textContent = text; screenStatus.classList.remove('hidden'); }
    else { screenStatus.classList.add('hidden'); }
  }

  function stopScreenCapture() {
    if (screenTimer) { clearTimeout(screenTimer); screenTimer = null; }
    if (captureStream) { captureStream.getTracks().forEach(function (t) { t.stop(); }); captureStream = null; }
    setScreenStatus('');
  }

  function startScreenCapture() {
    clearInputError();
    decodeToken++; // abandon any in-flight image decode (it owns the status line)
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia || isMobileDevice()) {
      showInputError('Screen capture isn\'t available on phones. Screenshot the QR, then tap “Photo / screenshot”.');
      return;
    }
    stopScreenCapture(); // re-entry: release any prior capture + timer first
    stopCamera();        // mutually exclusive with the camera
    navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false })
      .then(function (s) {
        captureStream = s;
        // If the user stops sharing via the browser's own control, clean up —
        // but only if this is still the current capture (once, then auto-removed).
        var track = s.getVideoTracks()[0];
        if (track) track.addEventListener('ended', function () { if (captureStream === s) stopScreenCapture(); }, { once: true });

        var v = document.createElement('video');
        v.srcObject = s; v.muted = true; v.setAttribute('playsinline', '');
        v.play().then(function () {
          setScreenStatus('Looking for a payment code on your screen…');
          var stopAt = nowMs() + 8000; // give up after ~8s, then release the stream
          lastBarScan = 0;
          (function tick() {
            if (captureStream !== s) return; // superseded by a newer capture, or stopped
            var t = nowMs();
            var tryBar = (t - lastBarScan) >= 600; // PDF417 is heavy — slower cadence
            var px = grabPixels(v, v.videoWidth, v.videoHeight, 1600);
            var text = px ? qrTextFrom(px) : '';
            if (px && !looksLikePayment(text) && tryBar) {
              lastBarScan = t;
              text = pdf417TextFrom(px) || text;
            }
            if (looksLikePayment(text)) { stopScreenCapture(); handleDecodedText(text); return; }
            if (text) {
              stopScreenCapture();
              showInputError('Found a code on screen, but it isn\'t a UPN or HUB-3 payment code.');
              return;
            }
            if (nowMs() > stopAt) {
              stopScreenCapture();
              showInputError('No payment code found on the shared screen. Make sure the whole code is visible, then try again.');
              return;
            }
            screenTimer = setTimeout(tick, 220); // ~5 scans/s, matches the 5fps source
          })();
        }).catch(function () {
          stopScreenCapture();
          showInputError('Could not read the screen capture. Please try again.');
        });
      })
      .catch(function (err) {
        var name = err && err.name;
        // A cancelled/denied picker is expected — say nothing. Anything else
        // (NotSupported/TypeError on browsers that expose but can't run it) gets
        // a helpful nudge to the working path.
        if (name === 'NotAllowedError' || name === 'AbortError') return;
        showInputError('Screen capture isn\'t available on this device. Screenshot the QR, then tap “Upload image”.');
      });
  }

  function nowMs() {
    return (window.performance && performance.now) ? performance.now() : (+new Date());
  }

  // iOS/iPadOS Safari (all WebKit browsers on Apple mobile) expose the
  // getDisplayMedia name but cannot actually capture the screen — WebKit bug
  // 186294 is still open as of Safari 26. Detect these so we don't offer a
  // button that can't work. iPadOS reports as "Macintosh" but has touch points.
  function isAppleMobile() {
    var ua = navigator.userAgent || '';
    return /iP(hone|od|ad)/.test(ua) ||
      (/Macintosh/.test(ua) && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1);
  }

  // Screen capture (getDisplayMedia) is DESKTOP-ONLY on the web: no mobile
  // browser supports it — not Chrome/Samsung/Firefox on Android, nor iOS Safari
  // (caniuse: mdn-api_mediadevices_getdisplaymedia). So we treat any phone/tablet
  // as unable to screen-capture and steer those users to screenshot + upload.
  function isMobileDevice() {
    if (isAppleMobile()) return true;
    var uad = navigator.userAgentData;
    if (uad && typeof uad.mobile === 'boolean' && uad.mobile) return true;
    if (/Android|Mobi|Tablet|Silk|Kindle|PlayBook|BB10|webOS|Opera Mini|IEMobile/i.test(navigator.userAgent || '')) return true;
    // Final fallback: a touch-primary device with no mouse (phone/tablet), which
    // catches odd or desktop-mode user-agents that slip past the checks above.
    try {
      if (window.matchMedia &&
          matchMedia('(pointer: coarse)').matches &&
          !matchMedia('(pointer: fine)').matches) return true;
    } catch (e) { /* matchMedia unavailable */ }
    return false;
  }

  // ---- actions -------------------------------------------------------------
  // Give each QR from a file a distinguishable name — saving five of them into
  // one Downloads folder as "sepa-payment-qr (3).png" helps nobody.
  function qrFileName() {
    var kind = qrFormat === 'upn' ? 'upn' : 'sepa';
    if (currentIndex < 0) return kind + '-payment-qr.png';
    var slug = (fName.value || 'payment').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'payment';
    return kind + '-qr-' + (currentIndex + 1) + '-' + slug + '.png';
  }

  function downloadPng() {
    try {
      var link = document.createElement('a');
      link.download = qrFileName();
      link.href = qrCanvas.toDataURL('image/png');
      document.body.appendChild(link); link.click(); link.remove();
    } catch (e) { showToast('Could not save image'); }
  }

  function copyDetails() {
    var cents = eurosToCents(fAmount.value);
    var lines = [
      'Recipient: ' + fName.value,
      'IBAN: ' + A.normalizeIban(fIban.value),
      'Amount: ' + (cents ? 'EUR ' + (cents / 100).toFixed(2) : '(enter manually)'),
      'Reference: ' + fRef.value,
      'Purpose: ' + fPurpose.value
    ];
    var text = lines.join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { showToast('Copied'); },
        function () { showToast('Copy failed'); });
    } else {
      showToast('Copy not supported');
    }
  }

  var toastTimer = null;
  function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.remove('show'); }, 1600);
  }

  function reset() {
    parsed = null;
    decodeToken++; // abandon any in-flight image decode
    clearPayments();
    stopCamera();
    stopScreenCapture();
    resultCard.classList.add('hidden');
    listCard.classList.add('hidden');
    inputCard.classList.remove('hidden');
    clearInputError();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---- wire up -------------------------------------------------------------
  el('btn-camera').addEventListener('click', startCamera); // self-manages mutual exclusivity
  el('btn-cam-cancel').addEventListener('click', stopCamera);
  el('btn-upload').addEventListener('click', function () { el('file-input').click(); });
  el('file-input').addEventListener('change', function (e) {
    if (e.target.files && e.target.files[0]) {
      stopCamera(); stopScreenCapture(); // cancel any in-flight scan so it can't clobber the result
      handleFile(e.target.files[0]);
    }
    e.target.value = ''; // allow re-selecting the same file
  });

  el('btn-xml').addEventListener('click', function () { el('xml-input').click(); });
  el('xml-input').addEventListener('change', function (e) {
    if (e.target.files && e.target.files[0]) {
      stopCamera(); stopScreenCapture();
      decodeToken++; // abandon any in-flight image/PDF decode
      handleXmlFile(e.target.files[0]);
    }
    e.target.value = '';
  });

  el('btn-pdf').addEventListener('click', function () { el('pdf-input').click(); });
  el('pdf-input').addEventListener('change', function (e) {
    if (e.target.files && e.target.files[0]) {
      stopCamera(); stopScreenCapture();
      handlePdfFile(e.target.files[0]);
    }
    e.target.value = '';
  });

  el('btn-list-again').addEventListener('click', reset);
  el('btn-back-list').addEventListener('click', showList);
  el('btn-prev').addEventListener('click', function () { showPaymentAt(currentIndex - 1); });
  el('btn-next').addEventListener('click', function () { showPaymentAt(currentIndex + 1); });

  // "Capture screen" — only offered where it actually works: desktop browsers
  // and Android Chrome. iOS/iPadOS Safari expose the API but can't capture the
  // screen, so we hide the button there and point users at screenshot+upload.
  var btnScreen = el('btn-screen');
  if (navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia && !isMobileDevice()) {
    btnScreen.hidden = false;
    el('screen-note').classList.remove('hidden'); // "desktop only" caption by the button
    btnScreen.addEventListener('click', startScreenCapture); // self-manages mutual exclusivity
  } else if (isMobileDevice()) {
    el('paste-hint').textContent = 'QR on your screen? Screenshot it, then tap “Photo / screenshot”.';
  }

  el('btn-paste').addEventListener('click', function () {
    var t = el('paste-text').value;
    if (!t.trim()) return;
    stopCamera(); stopScreenCapture();
    decodeToken++; // abandon any in-flight image/PDF decode
    // The same box takes either a decoded UPN QR payload or a whole pain.001 file.
    if (X.looksLikeXml(t)) handleXmlText(t, '');
    else handleDecodedText(t);
  });

  // Paste a QR screenshot (or a copied PDF file) from the clipboard anywhere.
  document.addEventListener('paste', function (e) {
    if (!e.clipboardData) return;
    var items = e.clipboardData.items || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].type && items[i].type.indexOf('image') === 0) {
        var file = items[i].getAsFile();
        if (file) { e.preventDefault(); stopCamera(); stopScreenCapture(); handleFile(file); return; }
      }
      if (items[i].type === 'application/pdf') {
        var pdf = items[i].getAsFile();
        if (pdf) { e.preventDefault(); stopCamera(); stopScreenCapture(); handlePdfFile(pdf); return; }
      }
    }
  });

  // Drag & drop — the natural desktop gesture for a freshly exported XML batch.
  // Files are read locally; the CSP blocks any network use regardless.
  function isXmlFile(file) {
    return /\.xml$/i.test(file.name || '') || /xml/i.test(file.type || '');
  }
  document.addEventListener('dragover', function (e) {
    if (e.dataTransfer && e.dataTransfer.types &&
        Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') !== -1) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  document.addEventListener('drop', function (e) {
    var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!file) return;
    e.preventDefault();
    stopCamera(); stopScreenCapture();
    decodeToken++; // abandon any in-flight image/PDF decode
    if (isXmlFile(file)) handleXmlFile(file);
    else if (isPdfFile(file)) handlePdfFile(file);
    else handleFile(file);
  });

  ['input', 'change'].forEach(function (ev) {
    [fName, fIban, fAmount, fRef, fPurpose].forEach(function (f) {
      f.addEventListener(ev, regenerate);
    });
  });
  el('btn-fmt-epc').addEventListener('click', function () { setFormat('epc'); });
  el('btn-fmt-upn').addEventListener('click', function () { setFormat('upn'); });
  el('btn-download').addEventListener('click', downloadPng);
  el('btn-copy').addEventListener('click', copyDetails);
  el('btn-again').addEventListener('click', reset);

  // Release the camera / screen capture when the tab is hidden.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { if (scanning) stopCamera(); stopScreenCapture(); }
  });

  // Offline capability (progressive enhancement — safe to fail). The worker is
  // network-first for navigations, so it never serves a stale app shell online.
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () { /* offline unavailable — app still works online */ });
    });
  }
})();
