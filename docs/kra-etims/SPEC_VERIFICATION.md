# KRA eTIMS (OSCU): what KRA's documents say, compared with NITRAM's code

Written 19 December 2026 for the Owner's review (review item 2, "KRA documentation verification matrix").
Applies to branch `claude/etims-oscu-sandbox` at commit `b59b8d4`. Nothing here is KRA-certified, and no invoice has
ever been sent to KRA's Sandbox.

## How far this can be trusted

- Sources: KRA's *OSCU Specification Document v2.0* and KRA's *TIS for OSCU/VSCU Technical Specifications v2.0*
  (both on kra.go.ke, in the publications folder). KRA's Sandbox guide (v1.1, April 2023) was read earlier.
- I read the PDFs through a web-page reader that returns summaries of the text, not the raw PDFs. Some tables are cut off
  or not visible to that reader (code tables 4.9, 4.10 and 4.11, the item-code rule, and the credit-note rules).
  **Every row marked "check the PDF" must be confirmed by a person reading the original PDF.**
- The TIS document is a general specification for "Tax Invoice Systems" that talk to a tax control unit. The OSCU document
  is the one that describes the real API. Where the two disagree, only KRA's Sandbox can say which one the OSCU API follows.

Legend: **Match** = the code agrees with what KRA's text says. **Differs** = the code does something different from what KRA's
text says. **Unproven** = KRA's text does not say, so only a real Sandbox run can answer it. **Missing** = not built.

## 1. Who may use OSCU

| Question | What KRA's documents say | Status |
|---|---|---|
| Can a Turnover Tax (ToT) taxpayer on a personal PIN get an OSCU? | Not stated in the OSCU spec, the TIS, or the Sandbox guide. The Sandbox sign-up offers four types (VSCU, OSCU, eTIMS Client, eTIMS Online). | **Unproven.** We find out at the Service Request screen. We do not assume it. |
| Self-integration, or only through a KRA-approved integrator? | KRA's page describes both routes. The process for self-integration is development, testing, vetting, certification. The TIS gives no eligibility, testing or certification steps. | **Unproven.** The production route is not documented in what I could read. |

## 2. Endpoints

| KRA endpoint | In NITRAM? | Notes |
|---|---|---|
| `/selectInitOsdcInfo` (tin, bhfId, dvcSrlNo) | Yes | Fields match. HTTP method is **not stated** in the spec (we use POST, as the spec states for the two endpoints below). |
| `/selectCodeList` (lastReqDt) | Yes | Used to download KRA's own code tables. Result `001` = nothing newer, handled. |
| `/saveItem` | Yes | All 18 required fields are sent. |
| `/saveTrnsSalesOsdc` | Yes | All required fields are sent (see section 3). |
| `/selectItemClsList`, `/selectNoticeList`, `/selectBhfList`, `/selectCustomer` | **Missing** | Not needed for a first sale. `/selectCustomer` could check a customer PIN; today the cashier's entry is sent unchecked. |
| `/saveBhfCustomer`, `/saveBhfUser`, `/saveBhfInsurance`, `/selectItemList` | **Missing** | Not needed to sell. |
| `/insertStockIO`, `/saveStockMaster`, `/selectStockMoveList` (stock reporting) | **Missing** | **Unknown whether KRA requires stock reporting before certification.** Ask KRA / check at the Sandbox. |
| `/selectTrnsPurchaseSalesList`, `/insertTrnsPurchase`, `/selectImportItemList`, `/updateImportItem` | **Missing** | Purchases and imports. Probably not needed for a retail till; confirm. |

## 3. The sales invoice (`/saveTrnsSalesOsdc`)

| Item | What KRA's text says | NITRAM | Status |
|---|---|---|---|
| Required header fields | tin, bhfId, cmcKey, trdInvcNo, invcNo, orgInvcNo, rcptTyCd, salesSttsCd, cfmDt, salesDt, totItemCnt, taxblAmtA–E, taxRtA–E, taxAmtA–E, totTaxblAmt, totTaxAmt, totAmt, prchrAcptcYn, regrId, regrNm, modrId, modrNm | All sent | **Match** |
| Required receipt fields | `receipt.rcptPbctDt` (14 digits), `receipt.prchrAcptcYn` | Both sent | **Match** |
| Required item fields | itemSeq, itemCd, itemNm, pkgUnitCd, pkg, qtyUnitCd, qty, prc, splyAmt, dcRt, dcAmt, taxTyCd, taxblAmt, totTaxAmt, totAmt | All sent | **Match** |
| `orgInvcNo` on a normal sale | Listed as required, no condition given | We send `0` | **Unproven** (the sample may use `0`; check the PDF) |
| `trdInvcNo` | CHAR, up to 50 characters. The sample sends a number. | Our references look like `000123`, `000123~2` (a retry after a change) or `000123-CN` | **Unproven**: whether KRA accepts non-numeric text here |
| `invcNo` | NUMBER, up to 38 digits | A whole number from the local ledger | **Match** |
| `pmtTyCd` (payment type) | Optional. Table 4.10 is **not visible** to me. The sample uses `01`. | Cash 01, M-Pesa 06, Card 05, Other 07 | **Unproven.** Check table 4.10 in the PDF and compare with the code list the Sandbox sends. |
| `salesSttsCd` | Table 4.11 not visible. The sample uses `02`. | `02` for sales and credit notes | **Unproven** |
| `rcptTyCd` | Table 4.9 not visible. The sample uses `S`. The TIS names `S` (sale) and `R` (credit note after sale). | `S`, and `R` for credit notes | **Unproven** for the OSCU API |
| Tax classes | A Exempt, B 16%, C 0%, D Non-VAT, E 8%. The spec's own product sample shows B as 18%, which contradicts it. | Rates are settings (B starts at 16) | **Unproven.** The Sandbox's code list decides which rate is current. |
| Amount rounding | Not stated | Prices are tax-inclusive; tax is worked out per line in whole cents | **Unproven** |
| Max lengths | itemCd 20, itemNm 200 | Checked in code | **Match** |

## 4. Items (`/saveItem`) and item codes

| Item | What KRA's text says | NITRAM | Status |
|---|---|---|---|
| Item must be registered before it is sold | Said in the spec | Registered automatically before the invoice is sent; a failure stops the sale | **Match** |
| Item code format | The spec's sample is `KE1NTXU0000006`: country, item type digit, packaging unit, quantity unit, 7 digits. The rule itself (tables 4.18 / 4.19) is not visible to me. | `KE2` + packaging unit + quantity unit + 7 digits (type `2` = finished product) | **Match with the sample**, **check the PDF** for the written rule |
| Answer `994` when saving an item | "Overlapping data" and nothing more | Treated as "KRA already has this item" | **Unproven** assumption |
| Item type | 1 raw material, 2 finished product, 3 service without stock | Always `2` | **Match**, but services are not sent as `3` |

## 5. KRA's answers (result codes)

KRA's table: `000` success, `001` no result, `891`–`896` and `899` client errors, `900`–`903` device errors
(`901` invalid device, `902` already installed, `903` only OSCU devices can be verified), `910`–`912` parameter errors,
`921`/`922` sales-data errors, `990` too many views, `991` registration error, `992` modification error, `993` deletion error,
`994` overlapping data, `995` no downloaded file, `999` unknown error. (`897`, `898`, `996`–`998` do not exist in the table.)

| NITRAM's handling | Status |
|---|---|
| Accepts an invoice only on `000` **and** a complete signature (receipt numbers, internal data, signature, 14-digit KRA time) | **Match** (stricter than KRA's text) |
| `891`–`896`, `899`, `900`–`903`, `910`–`912`, `921`, `922`, `990`–`993`, `995` = refused | **Match** |
| `994` on an invoice = "needs attention" (KRA holds it, we have no signature) | **Unproven** meaning, handled safely |
| `999` = outcome unknown, same invoice number is sent again later | **Unproven**; safe by design |
| Any other code = "needs attention" | **Match** |

## 6. Credit notes (returns): two real differences to settle in the Sandbox

| Item | What KRA's text says | NITRAM | Status |
|---|---|---|---|
| Amount sign | The TIS says credit notes "contain only negative, credit note amounts." The OSCU spec says nothing about the sign. | **Sends positive amounts** | **Differs from the TIS. Unproven for OSCU.** The Sandbox self-test sends one credit note and shows KRA's answer. Do not change the sign until KRA's answer says which is right. |
| Reason codes | Classification 32: 01 Missing Quantity, 02 Missing data, 03 Damaged, 04 Wasted, 05 Raw Material Shortage, 06 Refund | Maps words in the reason to 01/02/03, otherwise 06 | **Match**; 04 and 05 are never chosen |
| Fields `rfdDt`, `rfdRsnCd`, `cnclReqDt`, `cnclDt` | All optional; no rule is given for credit notes | We send `rfdDt` and `rfdRsnCd` only | **Unproven** (KRA may expect `cnclReqDt`/`cnclDt` too) |
| Original invoice | `orgInvcNo` required; the TIS says the original receipt number must be shown on the credit note | We send the original invoice number | **Match** |
| "An original transaction is allowed to be cancelled only once" (TIS 6.16) | | We allow several partial returns, one credit note each | **Unproven** for OSCU. If KRA refuses the second one, the return is refused and nothing changes. |
| Credit-note log book with justification and recipient name (TIS 14) | | The reason is saved; the recipient's name is not asked for | **Differs**; check whether it applies |

## 7. Receipt printing

| Item | What KRA's text says | NITRAM | Status |
|---|---|---|---|
| Internal data and receipt signature | TIS: printed in groups of 4 characters separated by a dash | Printed as one unbroken string | **Differs** (formatting only) |
| QR code | TIS 6.23.8: `date(ddmmyyyy)#time(hhmmss)#CU number#CU receipt number#internal data#receipt signature`. The OSCU sample receipt shows a web address ending in PIN + branch + signature, but its start is not stated. | **Not printed.** The receipt says so. | **Missing, on purpose.** The exact format for OSCU must come from KRA (Sandbox sample receipt). We do not invent it. |
| Other TIS items: KRA logo, "SCU Information" heading, CU ID / receipt number, receipt counter "A/B", COPY / TRAINING labels | TIS lists these | Receipt shows receipt number `cur / total`, SCU ID, MRC, internal data, signature | **Unproven** which apply to OSCU |

## 8. Numbering, offline, and retries

| Item | What KRA's text says | NITRAM | Status |
|---|---|---|---|
| Offline invoicing | Not provided for. The TIS says it is impossible to issue a receipt if no answer was received. | No sale completes without KRA's answer. Nothing is queued to be fiscalised later. | **Match** |
| Retry | TIS: wait 1 second, resend, warn after a set number of failures. What to do in a long outage is **not stated**. | The same invoice number is resent; after 6 tries without an answer the Owner is asked to check KRA's portal. No offline rule is invented. | **Match** |
| Numbering | TIS: an uninterrupted ascending series, "maximum one ascending numbering per receipt type". | **One counter per branch is shared by sales and credit notes.** | **Unproven.** If KRA wants a separate series per receipt type, credit notes would leave gaps in the sales series. Check in the Sandbox. |
| Reusing an invoice number | Not stated | Never reused for different content; a timed-out request is resent with the same number | **Match** by design |

## 9. What the Sandbox must answer (the next real test)

1. Does KRA give an OSCU to this taxpayer, and what do we call the branch for each shop?
2. Is the HTTP method for `/selectInitOsdcInfo` POST, and does the call need any header besides the JSON body?
3. Does `selectInitOsdcInfo` answer with a communication key we can store?
4. Does a sale with `orgInvcNo` = 0, a text `trdInvcNo` and our payment codes come back `000` with a complete signature?
5. Are credit notes accepted with positive amounts? With negative amounts?
6. Is a second partial credit note on the same invoice accepted?
7. Does one shared invoice counter work, or must sales and credit notes be separate series?
8. What does the Sandbox code list say for tax rates, payment types and units?
9. Does KRA require stock reporting (`/insertStockIO`, `/saveStockMaster`) before certification?
10. What QR address does KRA's sample receipt use?

Until these are answered by KRA's own system, NITRAM's eTIMS stays in "Sandbox only" and nothing may be called compliant.
