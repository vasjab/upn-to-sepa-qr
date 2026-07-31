/* app.js — UI glue for the UPN → SEPA (EPC) QR converter.
   Depends on globals: jsQR, qrcode (qrcode-generator), UPN2EPC (convert.js),
   SEPAXML (xml.js). */
(function () {
  'use strict';
  var A = window.UPN2EPC;
  var X = window.SEPAXML;
  var U = window.UPNQR;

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
  var parsed = null;         // payment currently shown (parsed UPN, or an XML payment)
  var purposeCode = '';      // carried through from the UPN/XML, not user-edited
  var payments = [];         // payments read from an XML file (empty = single-QR mode)
  var currentIndex = -1;     // index into `payments` while viewing one of them
  var xmlDoc = null;         // parsed XML document behind `payments` (header, warnings)
  var xmlFileName = '';      // name of the loaded XML file, for the list header
  var qrFormat = 'epc';      // 'epc' (foreign SEPA apps) | 'upn' (Slovenian apps)
  var lastUpn = null;        // last built UPN record, for the clipped-field notice

  // ---- QR text decoding (encoding-aware) ----------------------------------
  // The ZBS UPN QR standard mandates ISO-8859-2 (Latin-2), so we re-decode jsQR's
  // raw bytes as Latin-2 rather than trusting its UTF-8 guess (which mangles
  // č/š/ž). Payment-critical fields (IBAN, amount, reference, purpose code) are
  // all ASCII, so the encoding choice only ever affects display text — never the
  // correctness of the payment itself.
  function decodeQrText(result) {
    try {
      var arr = result.binaryData;
      if (arr && arr.length) {
        return new TextDecoder('iso-8859-2').decode(Uint8Array.from(arr));
      }
    } catch (e) { /* TextDecoder/label unsupported — fall through */ }
    return result.data || '';
  }

  function looksLikeUpn(text) {
    return String(text || '').trim().toUpperCase().indexOf('UPNQR') === 0;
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
    // Reference and purpose stay separate: a scanned UPN QR and an XML payment
    // both carry them as distinct fields, and the UPN QR needs them that way.
    fRef.value = A.formatSiReference(upn.recipientReference) || '';
    fPurpose.value = (upn.purposeText || '').trim();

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
    if (qrFormat === 'upn') {
      // UPN QR keeps sklic and namen in their own fields — no flattening.
      lastUpn = U.fromPayment({
        payerName: parsed && parsed.payerName,
        payerStreet: parsed && parsed.payerStreet,
        payerCity: parsed && parsed.payerCity,
        amountCents: cents,
        purposeCode: purposeCode,
        purposeText: fPurpose.value,
        dueDate: (parsed && (parsed.dueDate || parsed.executionDate)) || '',
        recipientIban: fIban.value,
        recipientReference: fRef.value,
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
  function handleDecodedText(text) {
    try {
      var upn = A.parseUpnQr(text);
      clearPayments(); // a scanned code stands alone, not part of a loaded file
      showResult(upn);
    } catch (e) {
      if (e && e.code === 'NOT_UPN') {
        showInputError('That QR code isn\'t a Slovenian UPN payment code. Scan the QR printed on a UPN bill (položnica).');
      } else {
        showInputError('Could not read that QR code. Please try again.');
      }
    }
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

  // Downscale a live video frame to <= maxDim and try to decode a QR from it.
  // Bounds per-frame CPU/battery cost regardless of camera/screen resolution.
  function decodeFrame(v, maxDim) {
    var vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) return null;
    var scale = Math.min(1, maxDim / Math.max(vw, vh));
    var w = Math.max(1, Math.round(vw * scale)), h = Math.max(1, Math.round(vh * scale));
    scanCanvas.width = w; scanCanvas.height = h;
    var ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, 0, 0, w, h);
    return jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
  }

  // ---- camera --------------------------------------------------------------
  function startCamera() {
    if (scanning || cameraStarting) return; // re-entry guard (double-tap during async getUserMedia)
    clearInputError();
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
      var result = decodeFrame(video, 1024);
      if (result) {
        var text = decodeQrText(result);
        if (looksLikeUpn(text)) { stopCamera(); handleDecodedText(text); return; }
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
  // Decode an already-loaded <img> at a given max dimension (downscaled if bigger).
  function decodeImageAt(img, maxDim) {
    var iw = img.naturalWidth, ih = img.naturalHeight;
    if (!iw || !ih) return null;
    var scale = Math.min(1, maxDim / Math.max(iw, ih));
    var w = Math.max(1, Math.round(iw * scale)), h = Math.max(1, Math.round(ih * scale));
    scanCanvas.width = w; scanCanvas.height = h;
    var ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    return jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
  }

  function handleFile(file) {
    if (!file) return;
    clearInputError();
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      URL.revokeObjectURL(url);
      // Phone screenshots are large and often have a smallish QR. Try a fast
      // downscaled pass, then fall back to full resolution so a small code in a
      // tall screenshot still decodes.
      var result = decodeImageAt(img, 2000);
      if (!result && Math.max(img.naturalWidth, img.naturalHeight) > 2000) {
        result = decodeImageAt(img, Math.max(img.naturalWidth, img.naturalHeight));
      }
      if (result) { handleDecodedText(decodeQrText(result)); }
      else { showInputError('No QR code found in that image. Make sure the whole QR is visible and not too small.'); }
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
          setScreenStatus('Looking for a QR code on your screen…');
          var stopAt = nowMs() + 8000; // give up after ~8s, then release the stream
          (function tick() {
            if (captureStream !== s) return; // superseded by a newer capture, or stopped
            var result = decodeFrame(v, 1600);
            if (result) {
              var text = decodeQrText(result);
              stopScreenCapture();
              if (looksLikeUpn(text)) { handleDecodedText(text); }
              else { showInputError('Found a QR on screen, but it isn\'t a Slovenian UPN payment code.'); }
              return;
            }
            if (nowMs() > stopAt) {
              stopScreenCapture();
              showInputError('No QR code found on the shared screen. Make sure the UPN code is fully visible, then try again.');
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
      handleXmlFile(e.target.files[0]);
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
    // The same box takes either a decoded UPN QR payload or a whole pain.001 file.
    if (X.looksLikeXml(t)) handleXmlText(t, '');
    else handleDecodedText(t);
  });

  // Paste a QR screenshot from the clipboard anywhere.
  document.addEventListener('paste', function (e) {
    if (!e.clipboardData) return;
    var items = e.clipboardData.items || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].type && items[i].type.indexOf('image') === 0) {
        var file = items[i].getAsFile();
        if (file) { e.preventDefault(); stopCamera(); stopScreenCapture(); handleFile(file); return; }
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
    if (isXmlFile(file)) handleXmlFile(file);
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
