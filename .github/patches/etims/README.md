# NITRAM KRA eTIMS (OSCU) — Sandbox build

**Status: built and tested against a PRETEND KRA only. Not tested against the real KRA Sandbox. Not KRA-certified. Not for production.**

This folder holds the eTIMS part of NITRAM. It is applied by `.github/patches/apply-etims.mjs` after the foundation and M-Pesa patches.

| File | What it is |
| --- | --- |
| `etims.js` | The KRA logic. No screens. Builds the invoice, sends it, judges KRA's answer, keeps the record, recovers after a crash. |
| `etims_ui.js` | The screens: the line on Current Sale, the customer PIN, the Owner's settings tab, returns/credit notes, receipt text. |

## What it does

- With eTIMS **off** (the default), NITRAM behaves exactly as before. The receipt is unchanged.
- With eTIMS **on**, Complete Sale first asks KRA to accept the invoice. Only when KRA answers `000` **and** sends the full receipt signature data does the sale complete. Otherwise nothing is sold and the cashier is told why.
- There is no offline invoicing. OSCU needs the internet. If KRA cannot be reached, the sale waits; it is never completed "for later".
- An answer that never arrived is shown as **outcome unknown**. It is sent again with the **same** invoice number, never a new one. KRA answering "duplicate" (994) without its signature is **never** treated as accepted; the Owner decides.
- M-Pesa and KRA are separate. A confirmed M-Pesa payment is kept if KRA refuses; the prompt is not sent again.
- A return of a fiscalised sale always goes to KRA as a **credit note** that names the original invoice. Stock goes back only after KRA accepts it. Fiscalised sales are never deleted.
- Every attempt, answer and Owner action is an append-only record in the payment/KRA ledger (same SQLite file, outside business backups). The communication key is kept in Windows protected storage and is never in the page, the ledger, backups or logs.

## What is NOT proven (do not assume)

KRA's portal documents were not available when this was written; the public OSCU v2.0 PDF (April 2023) was used. These points are unconfirmed until the real KRA Sandbox answers:

- the HTTP method, headers and exact authentication beyond the `cmcKey` in the body;
- whether items must be registered before a sale, and how duplicate invoice numbers are answered;
- invoice-number rules and sequence, and the rounding of tax;
- the credit-note status code and sign conventions;
- the QR code format (not printed yet; the receipt says so);
- the onboarding and certification steps (Bio Data Form, TCC, technical staff, architecture document, interim approval, final certification) — or use of a KRA-approved integrator.

## Testing

`.github/tests/etims.behaviour.cjs` — every test is labelled **SIMULATED**. The Owner's "KRA Sandbox self-test" button (Settings → KRA eTIMS) runs the real calls against KRA's Sandbox once the Owner has Sandbox credentials, and writes a report with no key in it. Run it, then send the report back so the points above can be settled.
