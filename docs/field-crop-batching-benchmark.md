# OvisOCR3 field-crop batching benchmark

**Keep `OCR_OVIS_MODE=single` as the production default.** Use `engine` for an opt-in pilot with two model-server slots. It preserved all raw readings and review decisions and saved 41.92 seconds across the two PDFs (13.7%). The composite mode was fastest across both PDFs overall, but it lost six previously correct printed values.

## Existing extraction and review

The portal renders each PDF for OCR and keeps the source page available for review. RapidOCR and Tesseract independently produce page tokens, text and bounding boxes. The portal recognizes the form layout, aligns its field regions to printed anchors and assigns service-row fields. The two test PDFs follow the legacy CMS-1500 08/05 definition in [`ocr/legacy.mjs`](../ocr/legacy.mjs). Neither fixture adds a special extraction schema.

The crop worker re-renders the corresponding region from the original PDF, applying the same deskew angle as the page render. RapidOCR reads the original and cleaned variants. Tesseract reads the cleaned crop and can retry with another segmentation mode or crop scale. The model receives the grayscale crop before line removal, with proportional scaling capped at 640 × 128 pixels. The existing instruction tells the model to transcribe the field verbatim, including leading zeros, and to distinguish blank text from unreadable text. The model reads while the libraries continue their close-up checks.

The comparison normalizes each reader's output using the existing field-specific rules. It publishes a field value only when the three valid comparison values agree. A disagreement, invalid value, or unavailable reading withholds the value and creates a review issue. Missing required values are also covered by the existing document validation. The document record persists the field ID, name, page, original bounding box, raw reader outputs, attribution, normalized values, timing and retry evidence. The portal shows a Needs review status and exposes the three readings beside the original PDF. [Crop worker](../ocr/verify_regions.py) · [Comparison](../ocr/accuracy.mjs) · [Review UI](../frontend/src/reader.jsx)

The measured scope is every structured **text** field created by the existing field-crop path. The form's checkbox selections go through the separate geometric checkbox detector. Neither checkbox definitions nor eligibility for text crops changed.

## Configurations

| ID | Mode | OvisOCR3 input and scheduling |
| --- | --- | --- |
| A | `single` | One request in flight per document, one independently read crop per request. This is the production default and baseline. |
| B | `composite` | Up to three existing crops are placed in bordered, numbered rows. The composite keeps the original crop pixels at their baseline size. A response must contain exactly one result for each row ID. Malformed, missing, duplicate, extra or truncated output triggers a retry using separate single-crop requests. A valid unreadable result still requires review. |
| C | `engine` | Up to two independent requests per document use the same crop, prompt and structured response as A. The server schedules them in separate slots with continuous batching. Each request carries its own ID and result. |

Each request supplies a single image. The composite canvas is bounded to 688 × 420 pixels before the projector. This stays within the developer's documented visual size limit and the tested server's image and per-slot context capacity. The documented OvisOCR3 example allows one or two images per request and uses separate requests for independent pages. [OvisOCR3 model card](https://huggingface.co/ATH-MaaS/OvisOCR3) · [llama.cpp server options](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)

## Benchmark method and inputs

The isolated QA portal uploaded each unchanged fixture separately for each mode with the fresh-copy option. Each upload ran through rendering, both library readers, OvisOCR3, comparison, validation and persistence. The benchmark did not use cached document results. All modes used the same Windows Ryzen 7 7730U CPU, one document worker, the OvisOCR3 Q8_0 model and F16 vision projector, and llama.cpp build 13098 (commit `7b9a6d7ec`). The server used four inference threads, four batch threads, two server slots and 4096 context tokens per slot. A and B used one client request at a time. GPU inference was disabled. This is one local observation per fixture and mode.

| PDF | Fixture | SHA-256 |
| --- | --- | --- |
| PDF 1 | [Digital CMS-1500](../test/fixtures/legacy-A-digital.pdf) | `ce0b6830b294963475880af7a37a6ebc209dbc447fa39ea5ca2fdf29cb85d952` |
| PDF 2 | [Scanned CMS-1500](../test/fixtures/legacy-B-scan.pdf) | `ea2667c158d432d9e8b1c36dd279efd33d91d9bca0752f6f7610881cd40f1538` |

The accuracy check uses the rendered source PDFs and their known [synthetic fixture values](../test/fixtures/expected.json). Mode A serves as the reference for detecting changed readings. Source text and printed field contents determine correctness.

The reported times start each mode with a new model-server process and empty prompt state. The digital PDF ran first in each mode, followed by the scan on that mode's server. An exploratory run used a shared server across modes, and its trace showed reused visual prompt state. Its candidate timings are excluded. The reported times include normal variation on this Windows host and represent one run per mode and fixture.

## Measured results

Time saved = (A upload-to-ready time − candidate upload-to-ready time) ÷ A time × 100. Ovis inference time is the sum of the server’s prompt and generation timings across requests. It can include overlapping time in mode C. The per-field value divides this sum by all fields, including any retries. Active processing runs from worker pickup through persistence. Queue wait is the portal admission-to-worker-assignment interval. Server-side queue wait was unavailable as a separate measurement. Image preparation sums the close-up raster, crop preparation and image encoding/writing stages across the readers. RAM is the peak sampled sum of the portal/worker process tree and model-server working sets. The model column is the server alone. GPU utilization is not applicable to this CPU-only run.

### PDF 1, digital claim

| Mode | Fields | Ovis requests | Ovis inference (s) | Ovis per field (s) | Active processing (s) | Upload to ready (s) | Time saved | Portal queue (ms) | Crop preparation (s) | Peak RAM total / model (MiB) | Fields/min |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 34 | 34 | 106.83 | 3.14 | 155.15 | 155.51 | 0.0% | 31 | 1.60 | 2496 / 2198 | 13.1 |
| B | 34 | 12 | 79.35 | 2.33 | 120.98 | 121.22 | 22.0% | 27 | 1.40 | 2303 / 1792 | 16.8 |
| C | 34 | 34 | 191.62 | 5.64 | 149.98 | 150.39 | 3.3% | 27 | 1.53 | 2480 / 2182 | 13.6 |

### PDF 2, scanned claim

| Mode | Fields | Ovis requests | Ovis inference (s) | Ovis per field (s) | Active processing (s) | Upload to ready (s) | Time saved | Portal queue (ms) | Crop preparation (s) | Peak RAM total / model (MiB) | Fields/min |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 33 | 33 | 101.09 | 3.06 | 151.08 | 151.42 | 0.0% | 19 | 1.13 | 3452 / 3125 | 13.1 |
| B | 33 | 11 | 78.32 | 2.37 | 120.96 | 121.30 | 19.9% | 29 | 0.98 | 2899 / 2254 | 16.3 |
| C | 33 | 33 | 126.37 | 3.83 | 114.37 | 114.62 | 24.3% | 5 | 0.98 | 3509 / 3189 | 17.3 |

## Accuracy and discrepancy checks

Ovis accuracy counts source-correct final Ovis readings, including correctly identified blank fields. A false agreement is an automatically accepted value that contradicts the source. False discrepancies count cases in which the comparison rejected three valid readings equivalent under the exact field formats. Spacing and form-line artifacts that a reviewer can resolve are discussed separately. Review totals include field-level validation issues.

| PDF | Mode | Correct Ovis readings | Review fields | Changed Ovis outputs vs A | Changed review decisions vs A | Missing / extra fields | Truncated requests | Structurally invalid mappings | Fields retried singly | False agreements | False discrepancies |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| PDF 1, digital claim | A | 31/34 | 8 | 0 | 0 | 0 / 0 | 0 | 0 | 0 | 0 | 0 |
| PDF 1, digital claim | B | 31/34 | 8 | 3 | 2 | 0 / 0 | 0 | 0 | 0 | 0 | 0 |
| PDF 1, digital claim | C | 31/34 | 8 | 0 | 0 | 0 / 0 | 0 | 0 | 0 | 0 | 0 |
| PDF 2, scanned claim | A | 31/33 | 9 | 0 | 0 | 0 / 0 | 0 | 0 | 0 | 0 | 0 |
| PDF 2, scanned claim | B | 27/33 | 13 | 7 | 6 | 0 / 0 | 0 | 0 | 0 | 0 | 0 |
| PDF 2, scanned claim | C | 31/33 | 9 | 0 | 0 | 0 / 0 | 0 | 0 | 0 | 0 | 0 |

### Source findings

- **Digital claim, composite mode.** The full service facility address was recovered. Mode A stopped after `SYNTHETIC CLINIC`; the PDF also prints `10 TEST ROAD` and `DENVER CO 80203`. The composite lost the first service line's From date, returning the field label where the PDF says `01 02 26`. On the printed blank third diagnosis cell, the model changed from `3` to the field label. Both readings remained in review. These changes explain how the review total stayed at eight even though two review decisions changed.
- **Scanned claim, composite mode.** The model recovered the same full service facility address and changed `V70.0` to lowercase with the same normalized result. It returned field labels for the first service line's From and To dates (both `03 11 26`) and the second line's diagnosis pointer (`2`), charge (`49.95`), and units (`1`). The comparison withheld all five. Review rose from nine to thirteen. The six label echoes across both PDFs were semantic omissions. The rows themselves, their IDs, and their crop coordinates remained present.
- **Independent requests.** All 67 fields had the same original readings from all three readers, field identities, crop coordinates, and review decisions as A. Each field used its own Ovis request ID, and both runs reached two in-flight requests. Across the six benchmark cases, all 201 field instances received three reader results. There were no missing or extra detected text fields, proven cross-row swaps, false agreements, or server length-limit truncations.
- **Formatting-only reviews.** The digital address had a space inserted between the printed house-number digits (`2 4 MAPLE STREET`). The scanned patient name gained an internal space and a border mark (`PEREZ J ORDAN … |`). A reviewer can resolve both against the PDF. The existing exact comparison flagged both in all three modes.

### Production decision

The composite was fastest on the digital PDF at 121.22 seconds and fastest across the pair at 242.52 seconds. Independent requests were fastest on the scan at 114.62 seconds and took 265.01 seconds across the pair. Single requests took 306.93 seconds across the pair. Composite batching reduced Ovis request count from 67 to 23, but the additional incorrect readings disqualify it as a production default.

Independent requests are the only tested optimization that preserved exact extraction and review parity. Its time savings varied from 3.3% on the digital PDF to 24.3% on the scan. On the scan, its sampled peak total working set also increased to about 3.43 GiB. Two synthetic files on a local CPU are insufficient to recommend enabling it by default on the production workload. The existing default remains `single`, and returning to it requires setting `OCR_OVIS_MODE=single` or removing the setting and restarting the worker. [Deployment configuration](DEPLOYMENT.md#ovisocr3-field-verification)

The comparison rules stayed the same for valid readings. The new reader evidence records whether an output was unavailable, invalid or truncated. Every available crop gets its own request or a request as a labeled composite row. A malformed composite response triggers independent single-crop retries. A model-service failure can therefore take longer than the previous per-document shortcut, which stopped model requests after the first transport error. Field-level review and document-level recovery still apply when a reader cannot produce a valid result.

[Machine-readable per-field evidence and measurements](../tmp/field-crop-batching-benchmark.json)

## Per-field extraction comparison

The cell values are the original reader text. Quotes and escape sequences expose whitespace and line breaks. Ovis results list the reading state and a review marker for each mode. The source cell is the printed value or an empty string for a blank value.

### PDF 1, digital claim

| ID and field | Source | RapidOCR | Tesseract | Ovis A | Ovis B | Ovis C |
| --- | --- | --- | --- | --- | --- | --- |
| 1:0 Patient / Patient name | <code>"MORGAN AVERY"</code> | <code>"MORGAN AVERY‘"</code> | <code>"MORGAN   AVERY\n"</code> | <code>"MORGAN AVERY"</code> | <code>"MORGAN AVERY"</code> | <code>"MORGAN AVERY"</code> |
| 1:1 Patient / Date of birth | <code>"02 29 1988"</code> | <code>"02 29 1988"</code> | <code>"02 29 1988\n"</code> | <code>"02 29 1988"</code> | <code>"02 29 1988"</code> | <code>"02 29 1988"</code> |
| 1:2 Patient / Address | <code>"24 MAPLE STREET"</code> | <code>"2 4 MAPLE STREET"</code> | <code>"24 MAPLE STREET\n"</code> | <code>"24 MAPLE STREET"</code> **Review** | <code>"24 MAPLE STREET"</code> **Review** | <code>"24 MAPLE STREET"</code> **Review** |
| 1:3 Patient / City | <code>"DENVER"</code> | <code>"DENVER"</code> | <code>"DENVER\n"</code> | <code>"DENVER"</code> | <code>"DENVER"</code> | <code>"DENVER"</code> |
| 1:4 Patient / State | <code>"CO"</code> | <code>"co"</code> | <code>"co\n"</code> | <code>"CO"</code> | <code>"CO"</code> | <code>"CO"</code> |
| 1:5 Patient / ZIP code | <code>"802030012"</code> | <code>"802030012"</code> | <code>"802030012\n"</code> | <code>"802030012"</code> | <code>"802030012"</code> | <code>"802030012"</code> |
| 1:6 Insurance / Insured ID | <code>"00123456789"</code> | <code>"00123456789、-8-·,"</code> | <code>"00123456789\n"</code> | <code>"00123456789"</code> **Review** | <code>"00123456789"</code> **Review** | <code>"00123456789"</code> **Review** |
| 1:7 Insurance / Insured name | <code>"MORGAN AVERY"</code> | <code>"MORGAN AVERY‘‘"</code> | <code>"MORGAN   AVERY\n"</code> | <code>"MORGAN AVERY"</code> | <code>"MORGAN AVERY"</code> | <code>"MORGAN AVERY"</code> |
| 1:8 Identifiers / Tax ID | <code>"012345678"</code> | <code>"012345678"</code> | <code>"012345678\n"</code> | <code>"012345678"</code> | <code>"012345678"</code> | <code>"012345678"</code> |
| 1:9 Identifiers / Patient account | <code>"00001234"</code> | <code>"00001234"</code> | <code>"00001234\n"</code> | <code>"00001234"</code> | <code>"00001234"</code> | <code>"00001234"</code> |
| 1:10 Financial / Total charge | <code>"200.75"</code> | <code>"200.75 &#124;"</code> | <code>"200.75\n"</code> | <code>"200.75"</code> | <code>"200.75"</code> | <code>"200.75"</code> |
| 1:11 Financial / Amount paid on claim | <code>"50.00"</code> | <code>"50.00 &#124;"</code> | <code>"50.00 &#124;\n"</code> | <code>"50.00"</code> | <code>"50.00"</code> | <code>"50.00"</code> |
| 1:12 Financial / Balance due | <code>"150.75"</code> | <code>"150.75"</code> | <code>"150.75\n"</code> | <code>"150.75"</code> | <code>"150.75"</code> | <code>"150.75"</code> |
| 1:13 Providers / Service facility | <code>"SYNTHETIC CLINIC 10 TEST ROAD DENVER CO 80203"</code> | <code>"SYNTHETIC CLINIC 10 TEST ROAD DENVER co 80203"</code> | <code>"SYNTHETIC CLINIC\n10 TEST ROAD\nDENVER CO 80203\n"</code> | <code>"SYNTHETIC CLINIC"</code> **Review** | <code>"SYNTHETIC CLINIC\n10 TEST ROAD\nDENVER CO 80203"</code> | <code>"SYNTHETIC CLINIC"</code> **Review** |
| 1:14 Providers / Service facility NPI | <code>"1234567893"</code> | <code>"1234567893"</code> | <code>"1234567893\n"</code> | <code>"1234567893"</code> | <code>"1234567893"</code> | <code>"1234567893"</code> |
| 1:15 Providers / Billing provider NPI | <code>"1234567893"</code> | <code>"1234567893"</code> | <code>"1234567893\n"</code> | <code>"1234567893"</code> | <code>"1234567893"</code> | <code>"1234567893"</code> |
| 1:16 Clinical / ICD-9 diagnosis 1 | <code>"250.00"</code> | <code>"250.00"</code> | <code>"250.00\n"</code> | <code>"250.00"</code> | <code>"250.00"</code> | <code>"250.00"</code> |
| 1:17 Clinical / ICD-9 diagnosis 2 | <code>"401.9"</code> | <code>"401.9"</code> | <code>"401.9\n"</code> | <code>"401.9"</code> | <code>"401.9"</code> | <code>"401.9"</code> |
| 1:18 Clinical / ICD-9 diagnosis 3 | <code>""</code> | <code>"·"</code> | <code>"-\n"</code> | <code>"3"</code> **Review** | <code>"ICD-9 diagnosis 3"</code> **Review** | <code>"3"</code> **Review** |
| 1:19 Clinical / ICD-9 diagnosis 4 | <code>""</code> | <code>""</code> | <code>""</code> | <code>"ICD-9 diagnosis 4"</code> **Review** | <code>"ICD-9 diagnosis 4"</code> **Review** | <code>"ICD-9 diagnosis 4"</code> **Review** |
| 1:20 Service 1 / Service date from | <code>"01 02 26"</code> | <code>"01 02 26"</code> | <code>"01 02 26\n"</code> | <code>"01 02 26"</code> | <code>"Service date from"</code> **Review** | <code>"01 02 26"</code> |
| 1:21 Service 1 / Service date to | <code>"01 02 26"</code> | <code>"01 02 261"</code> | <code>"01 02 26!\n"</code> | <code>"01 02 26"</code> **Review** | <code>"01 02 26"</code> **Review** | <code>"01 02 26"</code> **Review** |
| 1:22 Service 1 / Place of service | <code>"11"</code> | <code>"11"</code> | <code>"11\n"</code> | <code>"11"</code> | <code>"11"</code> | <code>"11"</code> |
| 1:23 Service 1 / CPT / HCPCS | <code>"99213"</code> | <code>"99213"</code> | <code>"99213\n"</code> | <code>"99213"</code> | <code>"99213"</code> | <code>"99213"</code> |
| 1:24 Service 1 / Diagnosis pointer | <code>"1"</code> | <code>"1"</code> | <code>"1\n"</code> | <code>"1"</code> | <code>"1"</code> | <code>"1"</code> |
| 1:25 Service 1 / Charge | <code>"125.50"</code> | <code>"125.50!"</code> | <code>"125.50!\n"</code> | <code>"125.50"</code> | <code>"125.50"</code> | <code>"125.50"</code> |
| 1:26 Service 1 / Days / units | <code>"1"</code> | <code>"1"</code> | <code>"1\n"</code> | <code>"1"</code> | <code>"1"</code> | <code>"1"</code> |
| 1:27 Service 2 / Service date from | <code>"01 03 26"</code> | <code>"01 03 26"</code> | <code>"01 03 26\n"</code> | <code>"01 03 26"</code> | <code>"01 03 26"</code> | <code>"01 03 26"</code> |
| 1:28 Service 2 / Service date to | <code>"01 03 26"</code> | <code>"01 03 261"</code> | <code>"01 03 26\n"</code> | <code>"01 03 26"</code> **Review** | <code>"01 03 26"</code> **Review** | <code>"01 03 26"</code> **Review** |
| 1:29 Service 2 / Place of service | <code>"11"</code> | <code>"11"</code> | <code>"11\n"</code> | <code>"11"</code> | <code>"11"</code> | <code>"11"</code> |
| 1:30 Service 2 / CPT / HCPCS | <code>"93000"</code> | <code>"93000"</code> | <code>"93000\n"</code> | <code>"93000"</code> | <code>"93000"</code> | <code>"93000"</code> |
| 1:31 Service 2 / Diagnosis pointer | <code>"2"</code> | <code>"2"</code> | <code>"2\n"</code> | <code>"2"</code> | <code>"2"</code> | <code>"2"</code> |
| 1:32 Service 2 / Charge | <code>"75.25"</code> | <code>"75.251"</code> | <code>"75.25\n"</code> | <code>"75.25"</code> **Review** | <code>"75.25"</code> **Review** | <code>"75.25"</code> **Review** |
| 1:33 Service 2 / Days / units | <code>"1"</code> | <code>"1"</code> | <code>"1\n"</code> | <code>"1"</code> | <code>"1"</code> | <code>"1"</code> |

### PDF 2, scanned claim

| ID and field | Source | RapidOCR | Tesseract | Ovis A | Ovis B | Ovis C |
| --- | --- | --- | --- | --- | --- | --- |
| 1:0 Patient / Patient name | <code>"PEREZ JORDAN"</code> | <code>"PEREZ JORDAN"</code> | <code>"PEREZ J ORDAN                                                        &#124;\n"</code> | <code>"PEREZ JORDAN"</code> **Review** | <code>"PEREZ JORDAN"</code> **Review** | <code>"PEREZ JORDAN"</code> **Review** |
| 1:1 Patient / Date of birth | <code>"11 23 1974"</code> | <code>"11231974"</code> | <code>"11 23 1974\n"</code> | <code>"11 23 1974"</code> | <code>"11 23 1974"</code> | <code>"11 23 1974"</code> |
| 1:2 Patient / Address | <code>"803 OAK AVENUE"</code> | <code>"8 303 3 OAK AVENUE"</code> | <code>"803 OAK AVENUE\n"</code> | <code>"803 OAK AVENUE"</code> **Review** | <code>"803 OAK AVENUE"</code> **Review** | <code>"803 OAK AVENUE"</code> **Review** |
| 1:3 Patient / City | <code>"AUSTIN"</code> | <code>"AUISTIN"</code> | <code>"AUSTIN\n"</code> | <code>"AUSTIN"</code> **Review** | <code>"AUSTIN"</code> **Review** | <code>"AUSTIN"</code> **Review** |
| 1:4 Patient / State | <code>"TX"</code> | <code>"1PT"</code> | <code>"mi\n"</code> | <code>"TX"</code> **Review** | <code>"TX"</code> **Review** | <code>"TX"</code> **Review** |
| 1:5 Patient / ZIP code | <code>"787010099"</code> | <code>"787010099"</code> | <code>"787010099\n"</code> | <code>"787010099"</code> | <code>"787010099"</code> | <code>"787010099"</code> |
| 1:6 Insurance / Insured ID | <code>"AB00998877"</code> | <code>"AB00998877"</code> | <code>"AB00998877      i\n"</code> | <code>"AB00998877"</code> **Review** | <code>"AB00998877"</code> **Review** | <code>"AB00998877"</code> **Review** |
| 1:7 Insurance / Insured name | <code>"PEREZ TAYLOR"</code> | <code>"PEREZ TAYLOR"</code> | <code>"PEREZ   TAYLOR                                                        &#124;\n"</code> | <code>"PEREZ TAYLOR"</code> | <code>"PEREZ TAYLOR"</code> | <code>"PEREZ TAYLOR"</code> |
| 1:8 Identifiers / Tax ID | <code>"987654321"</code> | <code>"987654321"</code> | <code>"987654321\n"</code> | <code>"987654321"</code> | <code>"987654321"</code> | <code>"987654321"</code> |
| 1:9 Identifiers / Patient account | <code>"0000042"</code> | <code>"0000042"</code> | <code>"0000042\n"</code> | <code>"0000042"</code> | <code>"0000042"</code> | <code>"0000042"</code> |
| 1:10 Financial / Total charge | <code>"199.95"</code> | <code>"199.95"</code> | <code>"199.95 &#124;\n"</code> | <code>"199.95"</code> | <code>"199.95"</code> | <code>"199.95"</code> |
| 1:11 Financial / Amount paid on claim | <code>"199.95"</code> | <code>"199.95"</code> | <code>"199.95\n"</code> | <code>"199.95"</code> | <code>"199.95"</code> | <code>"199.95"</code> |
| 1:12 Financial / Balance due | <code>"0.00"</code> | <code>"0.001"</code> | <code>"0.00 &#124;\n"</code> | <code>"0.00"</code> **Review** | <code>"0.00"</code> **Review** | <code>"0.00"</code> **Review** |
| 1:13 Providers / Service facility | <code>"SYNTHETIC CLINIC 10 TEST ROAD DENVER CO 80203"</code> | <code>"SYNTHETIC CLINIC 10 TEST ROAD DENVER CO 80203"</code> | <code>"SYNTHETIC CLINIC\n10 TEST ROAD\nDENVER CO 80203\n"</code> | <code>"SYNTHETIC CLINIC"</code> **Review** | <code>"SYNTHETIC CLINIC\n10 TEST ROAD\nDENVER CO 80203"</code> | <code>"SYNTHETIC CLINIC"</code> **Review** |
| 1:14 Providers / Service facility NPI | <code>"1234567893"</code> | <code>"1234567893"</code> | <code>"1234567893\n"</code> | <code>"1234567893"</code> | <code>"1234567893"</code> | <code>"1234567893"</code> |
| 1:15 Providers / Billing provider NPI | <code>"1234567893"</code> | <code>"1234567893"</code> | <code>"1234567893\n"</code> | <code>"1234567893"</code> | <code>"1234567893"</code> | <code>"1234567893"</code> |
| 1:16 Clinical / ICD-9 diagnosis 1 | <code>"V70.0"</code> | <code>"V70.0"</code> | <code>"v70.0\n"</code> | <code>"V70.0"</code> | <code>"v70.0"</code> | <code>"V70.0"</code> |
| 1:17 Clinical / ICD-9 diagnosis 2 | <code>"401.9"</code> | <code>"401.9"</code> | <code>"401.9\n"</code> | <code>"401.9"</code> | <code>"401.9"</code> | <code>"401.9"</code> |
| 1:18 Clinical / ICD-9 diagnosis 3 | <code>""</code> | <code>""</code> | <code>"Ra.\n"</code> | <code>"ICD-9 diagnosis 3"</code> **Review** | <code>"ICD-9 diagnosis 3"</code> **Review** | <code>"ICD-9 diagnosis 3"</code> **Review** |
| 1:19 Service 1 / Service date from | <code>"03 11 26"</code> | <code>"031126"</code> | <code>"03 11 26\n"</code> | <code>"03 11 26"</code> | <code>"Service date from"</code> **Review** | <code>"03 11 26"</code> |
| 1:20 Service 1 / Service date to | <code>"03 11 26"</code> | <code>"03 11 26"</code> | <code>"03 11 26\n"</code> | <code>"03 11 26"</code> | <code>"Service date to"</code> **Review** | <code>"03 11 26"</code> |
| 1:21 Service 1 / Place of service | <code>"22"</code> | <code>"22"</code> | <code>"22\n"</code> | <code>"22"</code> | <code>"22"</code> | <code>"22"</code> |
| 1:22 Service 1 / CPT / HCPCS | <code>"99214"</code> | <code>"99214"</code> | <code>"99214\n"</code> | <code>"99214"</code> | <code>"99214"</code> | <code>"99214"</code> |
| 1:23 Service 1 / Diagnosis pointer | <code>"1"</code> | <code>"1"</code> | <code>"1\n"</code> | <code>"1"</code> | <code>"1"</code> | <code>"1"</code> |
| 1:24 Service 1 / Charge | <code>"150.00"</code> | <code>"150.00!"</code> | <code>"150.00!\n"</code> | <code>"150.00"</code> | <code>"150.00"</code> | <code>"150.00"</code> |
| 1:25 Service 1 / Days / units | <code>"2"</code> | <code>"2"</code> | <code>"2    1\n"</code> | <code>"2"</code> **Review** | <code>"2"</code> **Review** | <code>"2"</code> **Review** |
| 1:26 Service 2 / Service date from | <code>"03 12 26"</code> | <code>"031226"</code> | <code>"03 12 26\n"</code> | <code>"03 12 26"</code> | <code>"03 12 26"</code> | <code>"03 12 26"</code> |
| 1:27 Service 2 / Service date to | <code>"03 12 26"</code> | <code>"03 1.2 26"</code> | <code>"03 12 26\n"</code> | <code>"03 12 26"</code> | <code>"03 12 26"</code> | <code>"03 12 26"</code> |
| 1:28 Service 2 / Place of service | <code>"22"</code> | <code>"22"</code> | <code>"22\n"</code> | <code>"22"</code> | <code>"22"</code> | <code>"22"</code> |
| 1:29 Service 2 / CPT / HCPCS | <code>"93000"</code> | <code>"93000"</code> | <code>"93000\n"</code> | <code>"93000"</code> | <code>"93000"</code> | <code>"93000"</code> |
| 1:30 Service 2 / Diagnosis pointer | <code>"2"</code> | <code>"2"</code> | <code>"2\n"</code> | <code>"2"</code> | <code>"Diagnosis pointer"</code> **Review** | <code>"2"</code> |
| 1:31 Service 2 / Charge | <code>"49.95"</code> | <code>"49.95"</code> | <code>"49.95 &#124;\n"</code> | <code>"49.95"</code> | <code>"Charge"</code> **Review** | <code>"49.95"</code> |
| 1:32 Service 2 / Days / units | <code>"1"</code> | <code>"1"</code> | <code>"1\n"</code> | <code>"1"</code> | <code>"Days / units"</code> **Review** | <code>"1"</code> |
