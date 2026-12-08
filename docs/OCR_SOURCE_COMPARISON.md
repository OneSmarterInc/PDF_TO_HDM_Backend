# OCR source comparison

The two PDFs were run through fresh OCR on the isolated local QA portal. Private source values are excluded from this report.

| Source | Page | Result |
|---|---:|---|
| CMS 1500 Sample.pdf | 1 | Blank 08/05 professional claim form. No patient, financial, or service values were returned. All 11 extracted checkbox groups were correctly empty. No service lines were printed or extracted. |
| CMS 1500 Sample.pdf | 2 | Printed instructions, with no claim fields. Previously flagged as unsupported. Now labeled Claim instructions, with the embedded text preserved and no unsupported-layout alert. |
| example claims.pdf | 1 | Professional claim. 47/47 reviewed fields matched; one service line. |
| example claims.pdf | 2 | Payment explanation. 42/43 matched; payer/administrator address withheld. |
| example claims.pdf | 3 | Hospital claim. 76/82 matched; six values withheld. Five service lines were extracted. |
| example claims.pdf | 4 | Payment explanation. 37/37 matched. |

The four-page scan matched 202/209 reviewed fields (96.7%) on this fixture. There were seven unfilled values and no differing populated values against that reference. The reference is a prior visual review of the exact same PDF, verified by SHA-256. Matching ignores whitespace and case. The percentage covers the reference's mapped fields and does not measure fields outside that mapping. The 33 automated review issues include checks other than source disagreements.

The hospital claim's withheld values were the service facility, billing address, attending provider name, patient state, and the second payer's release-of-information and assignment-of-benefits indicators. These and the payer address are the next targets for narrow crop-level tests. Preserve the current behavior of withholding conflicting values until better source evidence is available.

The CMS sample took about 113 seconds and the four-page scan about 212 seconds from upload to finished OCR in this QA run. The instruction-page change was checked against the actual source text and the captured extraction, and is covered by a synthetic unit test. The five claim-front alerts for blank required fields, unreadable amounts, and missing services remain intentional.

## Repeat the comparison locally

Keep reviewed references and raw OCR output in ignored folders. Compare the source-reviewed JSON with a fresh extraction using:

```powershell
.venv\Scripts\python.exe scripts\compare-reviewed-ocr.py path\to\reviewed.json path\to\ocr.json --max-differences 7
```

Use the threshold of seven only for this specific baseline. The command reports field labels and categories, never field values. On a new fixture, start with the default zero tolerance and set any accepted exceptions only after visual review.

## Targeted hospital-cell follow-up

A fresh QA run after adding a constrained crop retry recovered Patient State and the second payer's Assignment of benefits. The extraction matched 204 of 209 reviewed fields (up from 202). All previously matching values still matched. Automated review issues fell from 33 to 31. The fresh run took 221 seconds compared with 212 seconds in the previous local run; these are individual timings.

Five fields remain unfilled: payer/administrator address, service facility, billing address, attending provider name, and the second payer's release-of-information indicator. Keep them under review while the source readings disagree or are too weak. A regression test covers the recovered fields' evidence thresholds and the rejection of conflicting and weak readings.

## Streamlined retry timing

Selecting the better hospital-state layout mode on the first read removes the extra targeted retry. A fresh run of the same four-page scan matched 204 of 209 reviewed fields and kept the same 31 review flags. The measured total was 213.9 seconds, compared with 221.2 seconds on the first recovery version and 212.3 seconds on the earlier version that matched 202 fields. Field verification changed from 120.5 to 120.0 seconds between the two recovery runs; full-page OCR variation accounted for most of the total difference. These are single runs.
