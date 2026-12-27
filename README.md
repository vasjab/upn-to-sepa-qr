# UPN · HUB-3 → SEPA QR

**Live:** https://vasjab.github.io/upn-to-sepa-qr/

A tiny, mobile-first web app that reads the payment code printed on a **Slovenian** or **Croatian** bill and turns it into a **SEPA EPC QR code** (a.k.a. _GiroCode_ / EPC069-12) — the standard that **N26**, **Wise**, **bunq** and most EU banking apps scan to pre-fill a SEPA transfer.

Two national formats in, one international format out:

| | Country | What's on the bill |
|---|---|---|
| 🇸🇮 | Slovenia | **UPN QR** — the QR on a _položnica_ / UPN bill |
| 🇭🇷 | Croatia | **HUB-3A** — the wide barcode on a _uplatnica_ / *nalog za nacionalna plaćanja*. It's **PDF417, not a QR**, which is why generic QR tools can't see it. |

Why it's needed: both are **national** formats that foreign fintech apps cannot read. This app converts either one to EPC so you can pay a Slovenian or Croatian bill from a non-domestic account.

It also goes the other way: give it a bank's **pain.001 XML** payment order and it emits a QR per payment, in **either** format — EPC for foreign apps, or **UPN QR** for Slovenian ones.

- **100% client-side.** Your payment data never leaves the device — no server, no tracking, no build step.
- Six ways to input: **scan with camera**, **capture screen**, **upload an image**, **upload a PDF bill**, **paste a screenshot** (⌘V / Ctrl V), or **upload a bank XML file** — plus a raw-text fallback. Every image path reads **both** QR and PDF417.
- **Batch mode:** feed it a SEPA payment order (ISO 20022 **pain.001** XML, the file e-banking and accounting packages export) and get **one QR per payment**, with a list to step through. See [Bank XML files](#bank-xml-files-pain001).
- **PDF bills:** every page (up to 50) is checked for a payment code; several bills in one PDF become a list. One code is read per page. Password-protected PDFs aren't supported.
- **Two output formats, one toggle:** **SEPA · EPC** for foreign apps, or **UPN · Slovenija** to pay the very same order from **NLB Klik**, **mBills**, **SKB** or any Slovenian bank app. See [UPN QR output](#upn-qr-output-for-slovenian-banks).
- Handles Slovenian and Croatian characters (č/ć/š/ž/đ) correctly — both standards are ISO-8859-2; XML files are decoded per their own declared encoding.
- Editable fields — fix the amount on open-amount bills, tweak the reference — the QR updates live. Field labels follow the bill in your hand (*sklic* / *namen* vs *poziv na broj* / *opis plaćanja*).
- IBAN checksum + basic validation, with plain-language warnings.

## Privacy & security

This app is designed so payment data physically cannot leave your device:

- **No network egress.** A strict `Content-Security-Policy` sets `connect-src 'none'`, blocking `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource` and `sendBeacon`. Everything else is locked to `'self'`; there are no analytics, trackers, external scripts, fonts, or CDNs at runtime (all libraries are vendored locally).
- **PDFs are read under the same CSP.** pdf.js normally runs in a worker, which would not inherit the page's `<meta>` CSP — so it runs on the main thread instead, where `connect-src 'none'` applies.
- **On-device processing.** Camera / screen-capture / image frames are decoded in-page — QR with `jsQR`, PDF417 with ZXing — and the SEPA QR is generated in-page with `qrcode-generator`. Nothing is uploaded.
- **No inline code.** `script-src 'self'` and `style-src 'self'` (no `unsafe-inline`) shrink the XSS surface; all user-derived text is HTML-escaped before display.
- **Streams released immediately.** Camera and screen-capture `MediaStream`s are stopped the instant a code is found, the view is cancelled, or the tab is hidden — the camera/recording indicator never lingers.

For an even stronger guarantee when self-hosting, add these response headers (CSP `frame-ancestors` and friends can't be set from a `<meta>` tag):
`Content-Security-Policy: frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: geolocation=(), microphone=()`.

> **Screen capture** uses the browser's `getDisplayMedia` picker (desktop + Android Chrome; not iOS Safari). The button only appears where it's supported. Handy when the bill is a PDF/e-bill open on the same device's screen — it reads the Croatian HUB-3A barcode there too.

## App compatibility (important, verified July 2026)

| App | Scans this EPC QR? |
|---|---|
| **N26** | ✅ Yes, natively (under **Send → scan QR**). Reads IBAN, name, amount, reference. |
| **Wise, bunq**, and most EU banking apps | ✅ Standard EPC/GiroCode support |
| **Revolut** | ⚠️ **Not guaranteed.** Revolut's documented QR-bill scan is the *Swiss* QR-bill; general EPC scan-to-SEPA varies by app version/region. Try it — if it won't scan, use **Copy details** and paste into a manual transfer. |

> **National references** — the Slovenian *sklic* (`SI12 1234…`) and the Croatian *model + poziv na broj* (`HR04 276805780`) — are national formats, **not** ISO-11649 RF references, so neither can ride in SEPA's structured-reference field. They're placed in the free-text remittance instead (where the payee's bank reads them). This is the standard, correct workaround. RF references pass through the same way.

Always double-check the recipient, IBAN and amount in your bank app before confirming.

## Croatian HUB-3A slips (PDF417)

A Croatian bill's payment slip (*nalog za nacionalna plaćanja*, form **HUB-3A**) carries a **PDF417 barcode**, not a QR — that's the bit most converters get wrong. Point the camera at it, upload a photo, paste a screenshot or drop the page image in: the app tries QR first and falls back to PDF417.

What the barcode encodes is a plain 14-field, LF-separated text record, read by `hub3.js`:

| # | Field | Max | Maps to |
|---|---|---|---|
| 1 | `HRVHUB30` | 8 | header — how the app recognises the format |
| 2 | Currency | 3 | `EUR` (pre-2023 slips say `HRK`) |
| 3 | Amount | 15 | cents (lipa), zero-padded → EPC amount |
| 4–6 | Payer name / address / city | 30/27/27 | carried for the UPN output |
| 7–9 | Recipient name / address / city | 25/25/27 | EPC beneficiary |
| 10 | Recipient IBAN | 21 | EPC IBAN (checksum-verified) |
| 11 | Model | 4 | `HRxx`, joined with… |
| 12 | Poziv na broj | 22 | …the reference → free-text remittance |
| 13 | Šifra namjene | 4 | SEPA purpose code, e.g. `OTLC` → EPC purpose |
| 14 | Opis plaćanja | 35 | description → free-text remittance |

Details worth knowing:

- **Model 99** is Croatia's "no model" — a bare `HR99` with no digits produces no reference at all, rather than a meaningless `HR99` in the remittance line.
- **Kuna slips are not converted.** A pre-euro `HRK` slip renders, but its amount is deliberately dropped from the QR and flagged in red — silently treating kuna as euros would be a wrong payment, and applying the 7.53450 fixed rate isn't this tool's call.
- **Tilt tolerance.** ZXing's PDF417 detector scans rows straight across the image, so a photo held even ~5° off level hides the barcode from it entirely. For still images the app retries at ±6° and ±12°, which covers a hand-held shot up to roughly 14° off level. Measured behaviour on a real A1 Hrvatska bill:

  | Input | Result |
  |---|---|
  | Page screenshot, 1169–2532 px tall | ✅ decodes |
  | JPEG down to quality 40 | ✅ decodes |
  | Camera framed on the slip, blurred up to ~2 px | ✅ decodes |
  | Camera framed on the slip, tilted 5–10° | ✅ via the rotation retries |
  | Photo of a **whole A4 page** with blur | ❌ the bars land under 1 px — fill the frame with the slip |

- The **live camera** runs its PDF417 pass at a slower cadence than the QR pass (roughly twice a second, on a larger frame) because it costs an order of magnitude more per frame; it doesn't do rotation retries — just hold the slip level.
- Croatian slips also flow into the **UPN · Slovenija** output, minus one thing: the UPN form's *sklic* field only accepts `SIxx` and `RF` references, so a `HRxx` reference is moved into the purpose line and **the UI says so** rather than emitting a UPN QR a Slovenian bank app would reject.

## Bank XML files (pain.001)

Slovenian e-banking portals and accounting packages (Minimax, Vasco, eDavki…) export a payment order as an **ISO 20022 pain.001** XML file — a SEPA credit-transfer batch. Instead of paying it from a Slovenian bank, drop that file here (**Bank XML**, or drag it onto the page) and every transaction in it becomes a scannable SEPA QR.

- One row per `<CdtTrfTxInf>`, showing recipient, reference and amount, with the batch total in the header.
- Tap a row for the usual editable detail view + QR, then step through with **‹ ›**. Edits survive navigation and flow back into the list.
- A single-payment file skips the list and goes straight to the QR.
- Supported shapes: `pain.001.001.03` and `.09`, namespace-prefixed or not, structured (`Strd/CdtrRefInf/Ref` + `AddtlRmtInf`) and unstructured (`Ustrd`) remittance, `BIC` or `BICFI`.
- Sanity checks: IBAN checksums, and the header's `NbOfTxs` is compared against the transactions actually read.

**Currency:** EPC QR codes are **euro-only**. A non-EUR payment is still listed, but its amount is deliberately left out of the QR (rather than silently carried over as if it were euros) and flagged in red — enter that one manually.

**Direct debits** (`pain.008`) are rejected with a clear message; there's nothing to pay from your side.

Nothing is uploaded: the file is read with `FileReader` and parsed in-page. The XML reader is a small, dependency-free parser that refuses `DOCTYPE` outright, so no entity expansion is possible.

## UPN QR output (for Slovenian banks)

The **UPN · Slovenija** toggle under the QR re-renders the same payment as a **UPN QR** — the format printed on every Slovenian *položnica* and the only payment code domestic bank apps scan. Same payment, the format they read.

This is useful in both directions:

- **From an XML batch** — pay a whole pain.001 order from NLB Klik / mBills / SKB by scanning, instead of retyping each line.
- **From a scanned bill** — an open-amount UPN bill becomes a UPN QR *with* the amount you typed in, so the bank app pre-fills it.

**Reference and purpose are separate fields.** The Slovenian form has a distinct *sklic* (reference, e.g. `SI19 11414928-62006`) and *namen* (purpose, e.g. `Plačilo DDV za: 6.2026`), so the app keeps them in two inputs. The UPN QR carries them in their own fields (16 and 13). The EPC QR has only one unstructured remittance line, so — and only there — the two get joined. An empty sklic is emitted as `SI99`, the "no reference" model.

Built to the [ZBS technical standard v1.1](https://www.zbs-giz.si/wp-content/uploads/2021/10/EN_Tehnicni_standard_UPN_QR.pdf) §5:

| Requirement | How it's met |
|---|---|
| 20 LF-terminated fields | `upn.js` builds the record; blank fields carry only the LF |
| Field 20 control sum | `strlen(N1+'\n') + … + strlen(N19+'\n')`, 3 digits, zero-padded |
| Field lengths (33 name/address, 42 purpose, 26 reference…) | enforced, and any shortening is **reported in the UI**, not silent |
| Amount | cents, zero-padded to 11 digits; `00000000000` when open |
| Dates | `DD.MM.YYYY`; an unparseable date yields blank rather than a wrong date |
| ISO 8859-2 charset | own encoder; characters outside Latin-2 fold to their base letter |
| ECI 000004 | emitted as a real ECI segment (see [Local patch](#local-patch-eci-support)) |
| QR version 15 (77×77), Byte mode, ECC M | forced regardless of payload size, as the standard requires |

> Note the payer's **IBAN is intentionally left blank** — that's the account the money leaves from, and every bank app has you choose it. Prefilling an account you may not hold in that app is the one way this could fail. The payer's *name and address* are filled from the XML debtor.

> UPN, like EPC, is euro-only. A non-EUR payment still renders, with the amount left out and flagged.

## Run locally

Camera access needs a secure context (`https://` or `http://localhost`), so serve it — don't open `index.html` via `file://`:

```bash
cd "Slo QR code to Revolut QR code"
python3 -m http.server 8777
# then open http://localhost:8777 (on your phone: use your computer's LAN IP over https, or deploy)
```

## Deploy

It's pure static files — drop the folder on any static host:

- **Vercel:** `vercel deploy` (or drag-and-drop the folder in the dashboard). No config needed.
- **Netlify:** drag the folder onto the deploy area.
- **GitHub Pages / Cloudflare Pages:** push and point at the folder.

Any of these serves over HTTPS, so the camera works on a phone. You can also **Add to Home Screen** (a web manifest is included) to use it like an app.

## How it works

```
camera / photo / screen / paste                    bank XML file (drop or pick)
        │                                                   │  read as bytes → decoded
        │  jsQR reads a QR ─┐    ┌─ ZXing reads a PDF417     │  per <?xml encoding=…?>
        │                   ▼    ▼                           ▼
        │            bytes → ISO-8859-2 text        parse pain.001 (xml.js)
        │                        │                  ── PmtInf → CdtTrfTxInf*
        │        ┌───────────────┴───────────────┐          │  one record per
        ▼        ▼                               ▼          │  transaction, same
   "UPNQR…"  parse UPN (convert.js)   "HRVHUB30…" parse      │  field names as a
             ── 20 positional fields   HUB-3 (hub3.js)       │  parsed UPN QR
                     │                 ── 14 LF fields       │
                     └───────────┬───────────┴───────────────┘
                                 ▼
                      one payment record
              (reference and purpose kept apart)
                                 │
                  ┌──────────────┴───────────────┐
                  ▼                              ▼
          EPC payload (convert.js)      UPN QR record (upn.js)
          BCD/002/UTF-8/SCT/…           20 LF fields + control sum
          reference+purpose merged      sklic → field 16, namen → field 13
          into one remittance line      (a HRxx reference moves to the
          ≤ 331 bytes, ECC M             purpose line — flagged in the UI)
                  │                     ISO-8859-2, ≤ 411 chars
                  ▼                     V15 (77x77) forced, ECC M, ECI 000004
       Revolut / N26 / Wise / bunq …                │
                                                    ▼
                                        NLB Klik / mBills / SKB …
```

`hub3.js` and `xml.js` both deliberately emit records shaped like a parsed UPN QR (`recipientName`, `recipientIban`, `amountCents`, `purposeCode`, …), so the EPC builder, the validation and the whole result view are shared across all three input paths rather than duplicated.

## Files

| File | Purpose |
|---|---|
| `index.html` | Markup + layout, CSP, social/OpenGraph tags |
| `styles.css` | Mobile-first styles, light/dark |
| `app.js` | Camera / screen / photo / paste / XML input, QR+PDF417 scanning, payment list, live QR rendering, UI |
| `convert.js` | Pure UPN→EPC logic (no DOM) — the tested core |
| `hub3.js` | Pure Croatian HUB-3 reader (no DOM) — the 14-field HRVHUB30 record |
| `xml.js` | Pure pain.001 (SEPA XML) reader (no DOM) — its own minimal XML parser |
| `upn.js` | Pure UPN QR builder (no DOM) — ZBS record format + ISO-8859-2 encoder |
| `sw.js` | Service worker — offline capability (network-first shell) |
| `test.js` | Node unit + round-trip tests: `node test.js` |
| `vendor/jsQR.js` | QR **decoding** (vendored) |
| `vendor/zxing.min.js` | PDF417 **decoding** for Croatian slips (vendored) |
| `vendor/qrcode-generator.js` | QR **generation** (vendored) |
| `vendor/pdf.min.mjs`, `vendor/pdf.worker.min.mjs` | PDF **rendering** (vendored, loaded only when a PDF is opened) |
| `manifest.webmanifest` | PWA / Add-to-Home-Screen |
| `og.png` | 1200×630 social share image |
| `og-template.html` | Source for `og.png` (rendered via headless Chrome) |

### Third-party libraries (vendored, pinned)

All libraries are checked into `vendor/` (no runtime CDN, no npm install needed) and pinned to specific published releases:

| Library | Version | Published | License | Modified |
|---|---|---|---|---|
| [jsQR](https://github.com/cozmo/jsQR) | 1.4.0 | 2021-04-24 | Apache-2.0 | no — upstream, byte-identical |
| [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) | 1.4.4 | 2019-09-18 | MIT | **yes** — see below |
| [@zxing/library](https://github.com/zxing-js/library) | 0.23.0 | 2026-04-29 | MIT | no — upstream `umd/index.min.js`, byte-identical |
| [pdfjs-dist](https://github.com/mozilla/pdf.js) | 4.10.38 | 2025-01-01 | Apache-2.0 | no — upstream `legacy/build/*.min.mjs`, byte-identical |

`vendor/zxing.min.js` is the published UMD build, copied verbatim:

```bash
npm pack @zxing/library@0.23.0            # sha1 cc1a341f064b36fc24631cc13797bcd329e36ca7 (matches the registry)
tar xzf zxing-library-0.23.0.tgz package/umd/index.min.js
cp package/umd/index.min.js vendor/zxing.min.js
shasum -a 256 vendor/zxing.min.js
# 3ede94153fb0c5b67a12d7adff6decd827c2b22714fdc6faecf27a8f20937ea6
```

It's the whole ZXing library (354 KB, ~106 KB gzipped) rather than a tree-shaken PDF417-only bundle — that keeps the repo build-step-free and the vendored file byte-verifiable against npm, which matters more here than the ~150 KB a bundler would save. Only `PDF417Reader`, `RGBLuminanceSource`, `HybridBinarizer` and `BinaryBitmap` are used; `test.js` asserts those exist so a truncated or wrong-build copy fails the suite instead of silently failing to scan.

pdf.js is copied from `legacy/build/` (the build for older browsers) of `pdfjs-dist@4.10.38`. That release is chosen over 5.x/6.x because its scanned-image decoders are built in; newer ones fetch separate WebAssembly files, which the CSP blocks.

```bash
shasum -a 256 vendor/pdf*.mjs
# 44ec6f011027ee77791386b66c14876a5fc29e20bf0433c07c6726fff7212b72  vendor/pdf.min.mjs
# bd88805178a26c729db8c0107a5b630cb900ec070f4d8c7529a3e45530afd41d  vendor/pdf.worker.min.mjs
```

#### Local patch: ECI support

`qrcode-generator` 1.4.4 has no ECI support, and the UPN QR standard requires an ECI 000004 segment to declare ISO-8859-2. Rather than hand-roll a QR encoder, `vendor/qrcode-generator.js` carries a **three-hunk patch**, each marked with a `[UPN-QR PATCH n/3]` comment so it's greppable and re-appliable on upgrade:

1. `QRMode.MODE_ECI = 7` — the ECI mode indicator.
2. `getLengthInBits()` returns `8` for that mode — an ECI segment carries no character count, just an 8-bit designator for assignment values 0–127 (ISO/IEC 18004 §6.4.2).
3. A `qrEci()` segment object plus an `'ECI'` case in `addData()`.

`createData()` itself is untouched: it already writes *mode (4 bits) → getLength() over getLengthInBits() bits → write()*, which for ECI is exactly `0111` followed by the designator.

The patch is covered by tests that encode a UPN QR, decode it back with jsQR, and assert the ECI assignment is 4 and the payload round-trips **byte-for-byte** — plus a test that the EPC path (no ECI) still round-trips unchanged.

```bash
grep -n "UPN-QR PATCH" vendor/qrcode-generator.js   # see every change
```

To refresh `og.png` after editing `og-template.html`:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
  --allow-file-access-from-files --force-device-scale-factor=1 --hide-scrollbars \
  --window-size=1200,630 --screenshot="$PWD/og.png" "file://$PWD/og-template.html"
```

### Offline (PWA)

`sw.js` caches the app for offline use. It's **network-first for the HTML shell** (so an online visit always gets the latest version — no stale-cache surprises) and cache-first only for the versioned assets (`app.js?v=…` etc.). Assets are cache-busted with a `?v=` query, so shipping an update is just a version bump. pdf.js is not pre-cached; it works offline after the first PDF you open. Combined with `manifest.webmanifest`, the app is installable via **Add to Home Screen**.

> Note: this is plain typed-by-hand JavaScript, not TypeScript — deliberately, given the size and zero-build, static-hosting goals.

## Tests

```bash
node test.js      # 221 assertions across four pure modules:
                  #  convert.js — UPN parsing, amounts, references, EPC mapping, byte cap
                  #  hub3.js    — HRVHUB30 layout against a real A1 Hrvatska payload,
                  #               model/poziv-na-broj joining, CRLF records, HRK refusal
                  #  xml.js     — pain.001 (namespaces, CDATA, entities, exact cent
                  #               arithmetic, non-EUR handling, malformed-input rejection)
                  #  upn.js     — ZBS record layout, control sum, field limits, Latin-2
                  #               table verified against TextDecoder, QR round-trip w/ ECI
```

The browser pipeline is also round-trip verified: a UPN QR is encoded, decoded with jsQR, converted, re-rendered as an EPC QR, and decoded again — confirming the output is scannable and carries the correct data.

The Croatian path was verified end-to-end against a real bill: the PDF417 on an A1 Hrvatska invoice was decoded with the vendored ZXing build, and its payload is checked into `test.js` as the reference case. The image → PDF417 → HUB-3 → EPC chain was then exercised in a browser under the production CSP, including a tilted, blurred, JPEG-compressed photo recovered by the rotation retries.

## Disclaimer

This is a convenience tool. It does not move money — it only produces a QR code you scan in your own bank app, where you review and confirm the payment. Verify every payment before you send it.
