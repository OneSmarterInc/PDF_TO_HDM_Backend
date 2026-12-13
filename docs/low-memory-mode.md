# Low-memory mode (1 GB hosts)

Set `OCR_LOW_MEMORY=1` in the backend task environment and restart the task. No database migration. No frontend change.

## Why

The default pipeline needs 1.0 to 2.7 GB for one document. Three causes:

1. The page text detector reads the full 3300 px page in one call. That call needs about 1.5 GB.
2. The crop text detector enlarges each field crop until its short side is 736 px. A two-line cell needs about 600 MB.
3. Page Tesseract, page RapidOCR and crop OCR run at the same time, and idle workers keep their memory.

## What the mode changes

| Area | Default | `OCR_LOW_MEMORY=1` |
| --- | --- | --- |
| Page text detection | One call for the page | Overlapping bands at the same scale (about 1.1 MP each) |
| Crop text detection | Short side enlarged to 736 px | Short side enlarged to 384 px |
| Stage order | Stages overlap | One stage at a time. After Tesseract reads a page, the field checks for that page run before the next page. The RapidOCR page pass runs last |
| Tesseract page worker | Stays loaded (about 300 MB) | Closed after the page pass. Crop reads use a new small worker |
| Python OCR workers | Persistent | Start for each stage, then exit |
| Crop processes | 1 or 2 | 1 |
| OCR threads | Half of the CPU quota for each stage | Full CPU quota for the stage that runs |
| Node heap | Node default | `--max-old-space-size=128` (set `NODE_OPTIONS` to override) |

These changes apply in all modes:

- The crop stage renders the enlarged page once as grayscale. The pixel values are the same. This removes about 450 MB of page copies.
- The final save does not send page previews to PostgreSQL a second time.

## Optional settings

| Setting | Default | Use |
| --- | --- | --- |
| `OCR_PAGE_DET_BAND_PIXELS` | `1100000` | Band size. A larger value needs more memory (about 180 MB for each megapixel). |
| `OCR_CROP_DET_SIDE` | `384` | Crop detector short side. `0` keeps the crop size. Values above 480 can exceed 1 GB. |

## What changes for the user

- The first fields show after the first page is read (searchable PDF: at once; scan: after Tesseract reads page 1). A page that Tesseract cannot place shows its fields after the RapidOCR page pass.
- The Tesseract page worker restarts for each page that has field checks. This adds about 3 s for each page.
- Field readings can differ from the default mode, because the text detector sees each band and crop at a different size. Compare a reviewed set before production use: `python scripts/compare-reviewed-ocr.py`.

## Limits

- Keep `OCR_JOB_CONCURRENCY=1` on a 1 GB host.
- Uploads are held in memory by the API (up to 30 MB each). Many large uploads at the same moment add to the peak.
