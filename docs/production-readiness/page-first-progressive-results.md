# Gemini page-first verification with immediate Tesseract previews

11 December 2026. Gemini now selects page-first verification by default. The already shipped frontend displays provisional Tesseract fields while the remaining readers and close-up checks run. This is a code change, not confirmation of an AWS deployment.

## Same-PDF live test

The four-page sample was checked against its existing manually reviewed reference, with its SHA-256 verified before upload. The test used the configured Gemini account, real RapidOCR and Tesseract, an isolated local QA database and a browser. The original stored document was not changed. Only aggregate results were retained in the benchmark report.

| Measurement | Result |
| --- | ---: |
| First fields observed in browser | 57.405 s |
| Upload to final results | 448.826 s (7 min 29 s) |
| Initial Gemini page requests / attempts | 4 / 4 |
| Fields accepted from page readings | 121 |
| Fields sent for close-up rereading | 79 |
| Gemini close-up requests | 79 |
| Final unavailable API readings | 0 |
| Total extracted fields | 211 |
| Needs review | 33 |
| Matching / withheld / incorrect / missing reference fields | 178 / 31 / 0 / 0 |

One initial page-level field was unreadable and was included in the close-up pass. Every text field had a final API reading. Of the 209 reference fields, no populated value disagreed with the reference; this single document does not establish universal extraction accuracy.

The earlier saved crop-based Gemini run took approximately 23 min 19 s and had 66 Needs review fields, with 145 matches, 64 withheld values and no incorrect populated values. The later rate-limited run had 158 Needs review fields. These are historical comparisons, not a fresh controlled timing baseline. The first page-first attempt had 105 Needs review fields; page requests could exceed the inference queue's capacity while crop lanes were occupied. The shared queue now reserves one page-request slot per document, including under provider-specific concurrency caps, without increasing the number of requests in flight.

## Runtime behavior and rollback

1. Tesseract publishes provisional fields as each page finishes. Pending fields do not count as Needs review; editing and exports remain disabled until completion.
2. Once the page's independent local readings and field positions are available, Gemini receives the page image, field IDs, labels and coordinates. Neither OCR answers nor reference answers are sent.
3. Three valid nonempty agreeing readings skip close-ups. Unresolved or blank fields enter the close-up pass; fields then update individually in the browser.
4. Missing page API readings remain flagged. A failed page call does not trigger hundreds of failing crop calls. Existing pacing, bounded retries and validation remain in force.

Gemini defaults to this combined flow. `OCR_PAGE_FIRST=0` restores crop-only verification after worker restart. Other providers keep crop-only verification unless explicitly enabled with `OCR_PAGE_FIRST=1`; qualify those providers independently. Local Ovis is not selected by this default. Restart or redeploy the updated backend to activate it; the frontend requires no additional change beyond the previously published progressive-results version.

149 backend tests pass, including provider selection, rollback, page/crop queue contention, independent-reading agreement, invalid API mappings and progressive-result behavior. The local benchmark confirmed pending-field messages and disabled export while processing. Linux-container replay now returns the requested schema's keys for either page or crop requests; Linux/AWS deployment qualification was not rerun in this change.
