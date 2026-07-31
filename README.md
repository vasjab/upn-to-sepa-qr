# UPN → SEPA QR

**Live:** https://vasjab.github.io/upn-to-sepa-qr/

A tiny, mobile-first web app that scans a **Slovenian UPN payment QR code** (the one printed on _položnice_ / UPN bills that Slovenian bank apps read to pre-fill a payment) and turns it into a **SEPA EPC QR code** (a.k.a. _GiroCode_ / EPC069-12) — the standard that **N26**, **Wise**, **bunq** and most EU banking apps scan to pre-fill a SEPA transfer.

Why it's needed: a Slovenian UPN QR is its **own** format. Foreign fintech apps cannot read it. This app converts UPN → EPC so you can pay a Slovenian bill from a non-Slovenian account.

It also goes the other way: give it a bank's **pain.001 XML** payment order and it emits a QR per payment, in **either** format — EPC for foreign apps, or **UPN QR** for Slovenian ones.

- **100% client-side.** Your payment data never leaves the device — no server, no tracking, no build step.
- Five ways to input: **scan with camera**, **capture screen**, **upload an image**, **paste a screenshot** (⌘V / Ctrl V), or **upload a bank XML file** — plus a raw-text fallback.
- **Batch mode:** feed it a SEPA payment order (ISO 20022 **pain.001** XML, the file e-banking and accounting packages export) and get **one QR per payment**, with a list to step through. See [Bank XML files](#bank-xml-files-pain001).
- **Two output formats, one toggle:** **SEPA · EPC** for foreign apps, or **UPN · Slovenija** to pay the very same order from **NLB Klik**, **mBills**, **SKB** or any Slovenian bank app. See [UPN QR output](#upn-qr-output-for-slovenian-banks).
- Handles Slovenian characters (č/š/ž) correctly (UPN QR is ISO-8859-2; XML files are decoded per their own declared encoding).
- Editable fields — fix the amount on open-amount bills, tweak the reference — the QR updates live.
- IBAN checksum + basic validation, with plain-language warnings.

## Privacy & security

This app is designed so payment data physically cannot leave your device:

- **No network egress.** A strict `Content-Security-Policy` sets `connect-src 'none'`, blocking `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource` and `sendBeacon`. Everything else is locked to `'self'`; there are no analytics, trackers, external scripts, fonts, or CDNs at runtime (the two QR libraries are vendored locally).
- **On-device processing.** Camera / screen-capture / image frames are decoded in-page with `jsQR`; the SEPA QR is generated in-page with `qrcode-generator`. Nothing is uploaded.
- **No inline code.** `script-src 'self'` and `style-src 'self'` (no `unsafe-inline`) shrink the XSS surface; all user-derived text is HTML-escaped before display.
- **Streams released immediately.** Camera and screen-capture `MediaStream`s are stopped the instant a code is found, the view is cancelled, or the tab is hidden — the camera/recording indicator never lingers.

For an even stronger guarantee when self-hosting, add these response headers (CSP `frame-ancestors` and friends can't be set from a `<meta>` tag):
`Content-Security-Policy: frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: geolocation=(), microphone=()`.

> **Screen capture** uses the browser's `getDisplayMedia` picker (desktop + Android Chrome; not iOS Safari). The button only appears where it's supported. Handy when the UPN QR is a PDF/e-bill on the same device's screen.

## App compatibility (important, verified July 2026)

| App | Scans this EPC QR? |
|---|---|
| **N26** | ✅ Yes, natively (under **Send → scan QR**). Reads IBAN, name, amount, reference. |
| **Wise, bunq**, and most EU banking apps | ✅ Standard EPC/GiroCode support |
| **Revolut** | ⚠️ **Not guaranteed.** Revolut's documented QR-bill scan is the *Swiss* QR-bill; general EPC scan-to-SEPA varies by app version/region. Try it — if it won't scan, use **Copy details** and paste into a manual transfer. |

> **The Slovenian reference (sklic)** — e.g. `SI12 1234…` — is a national format, **not** an ISO-11649 RF reference, so it can't ride in SEPA's structured-reference field. It's placed in the free-text remittance instead (where the payee's bank reads it). This is the standard, correct workaround. RF references pass through the same way.

Always double-check the recipient, IBAN and amount in your bank app before confirming.

## Bank XML files (pain.001)

Slovenian e-banking portals and accounting packages (Minimax, Vasco, eDavki…) export a payment order as an **ISO 20022 pain.001** XML file — a SEPA credit-transfer batch. Instead of paying it from a Slovenian bank, drop that file here (**Bank XML file**, or drag it onto the page) and every transaction in it becomes a scannable SEPA QR.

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
camera / photo / paste              bank XML file (drop or pick)
        │                                    │  read as bytes → decoded per the
        │  jsQR decodes the QR to bytes      │  <?xml encoding=…?> declaration
        │  → decoded as ISO-8859-2 (UPN)     ▼
        ▼                            parse pain.001 (xml.js) ── PmtInf → CdtTrfTxInf*
   parse UPN (convert.js)                    │  one record per transaction,
   ── 20 positional fields                   │  same field names as a parsed UPN
        │                                    │
        └────────────────┬───────────────────┘
                         ▼
              one payment record
           (sklic and namen kept apart)
                         │
          ┌──────────────┴───────────────┐
          ▼                              ▼
  EPC payload (convert.js)      UPN QR record (upn.js)
  BCD/002/UTF-8/SCT/…           20 LF fields + control sum
  sklic+namen merged into       sklic → field 16, namen → field 13
  one remittance line           ISO-8859-2, ≤ 411 chars
  ≤ 331 bytes, ECC M            V15 (77x77) forced, ECC M, ECI 000004
          │                              │
          ▼                              ▼
   N26 / Wise / bunq …          NLB Klik / mBills / SKB …
```

`xml.js` deliberately emits records shaped like a parsed UPN QR (`recipientName`, `recipientIban`, `amountCents`, `purposeCode`, …), so the EPC builder, the validation and the whole result view are shared between both input paths rather than duplicated.

## Files

| File | Purpose |
|---|---|
| `index.html` | Markup + layout, CSP, social/OpenGraph tags |
| `styles.css` | Mobile-first styles, light/dark |
| `app.js` | Camera / screen / photo / paste / XML input, payment list, live QR rendering, UI |
| `convert.js` | Pure UPN→EPC logic (no DOM) — the tested core |
| `xml.js` | Pure pain.001 (SEPA XML) reader (no DOM) — its own minimal XML parser |
| `upn.js` | Pure UPN QR builder (no DOM) — ZBS record format + ISO-8859-2 encoder |
| `sw.js` | Service worker — offline capability (network-first shell) |
| `test.js` | Node unit + round-trip tests: `node test.js` |
| `vendor/jsQR.js` | QR **decoding** (vendored) |
| `vendor/qrcode-generator.js` | QR **generation** (vendored) |
| `manifest.webmanifest` | PWA / Add-to-Home-Screen |
| `og.png` | 1200×630 social share image |
| `og-template.html` | Source for `og.png` (rendered via headless Chrome) |

### Third-party libraries (vendored, pinned)

Both QR libraries are checked into `vendor/` (no runtime CDN, no npm install needed) and pinned to long-stable, years-old releases:

| Library | Version | Published | License | Modified |
|---|---|---|---|---|
| [jsQR](https://github.com/cozmo/jsQR) | 1.4.0 | 2021-04-24 | Apache-2.0 | no — upstream, byte-identical |
| [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) | 1.4.4 | 2019-09-18 | MIT | **yes** — see below |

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

`sw.js` caches the app for offline use. It's **network-first for the HTML shell** (so an online visit always gets the latest version — no stale-cache surprises) and cache-first only for the versioned assets (`app.js?v=…` etc.). Assets are cache-busted with a `?v=` query, so shipping an update is just a version bump. Combined with `manifest.webmanifest`, the app is installable via **Add to Home Screen**.

> Note: this is plain typed-by-hand JavaScript, not TypeScript — deliberately, given the size and zero-build, static-hosting goals.

## Tests

```bash
node test.js      # 167 assertions across three pure modules:
                  #  convert.js — UPN parsing, amounts, references, EPC mapping, byte cap
                  #  xml.js     — pain.001 (namespaces, CDATA, entities, exact cent
                  #               arithmetic, non-EUR handling, malformed-input rejection)
                  #  upn.js     — ZBS record layout, control sum, field limits, Latin-2
                  #               table verified against TextDecoder, QR round-trip w/ ECI
```

The browser pipeline is also round-trip verified: a UPN QR is encoded, decoded with jsQR, converted, re-rendered as an EPC QR, and decoded again — confirming the output is scannable and carries the correct data.

## Disclaimer

This is a convenience tool. It does not move money — it only produces a QR code you scan in your own bank app, where you review and confirm the payment. Verify every payment before you send it.
