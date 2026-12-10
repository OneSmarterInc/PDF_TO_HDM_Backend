# Uninterrupted OCR parity benchmark

`single` remains the production default. This test uses the cache-disabled implementation without changing the reader deadlines or verification rules.

## Prior Ovis timeouts

The previous cache-disabled `single` run timed out on two fields in the compact scan and one in the skewed scan. The Windows System log names the transitions as entry to and exit from Modern Standby. The 506/507 events align with the five-second job telemetry gaps. Matching the serialized request order and the model server's elapsed log timestamps assigns the three cancellations to the following fields. The cancellation-to-resume offsets use the model PID-file timestamp and are approximate. [Captured Windows events](../../tmp/ocr-uninterrupted-parity/prior-power-events.json) · [Previous worker records](../../tmp/ocr-memory-study/after/single.json) · [Previous model log](../../tmp/ocr-memory-study/after/single.model.stderr.log) · [Microsoft Modern Standby](https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/modern-standby)

| Previous PDF and field | Server task | Evidence before standby | Cancellation after resume |
| --- | ---: | --- | ---: |
| Compact scan 09, patient name | 1950 | Active in slot 0 and 54% through prompt processing before a lid-triggered standby of about 95 s | ~1.1 s |
| Compact scan 09, insured ID | 1953 | Active in slot 1 before a roughly 21-minute standby interval | ~0.3 s |
| Skewed regression scan, patient name | 2957 | Active in slot 0 and 97% through prompt processing before two idle/maintenance standby intervals totalling about 44 s | ~0.4 s |

All three requests reached a server slot. Peak client concurrency was one, and total client admission wait across the affected documents was under 0.4 ms. The preceding document queue waits of 230 and 432 seconds ended before the HTTP deadline started. The model server continued with subsequent requests after releasing the cancelled slots. The evidence supports host suspension depriving already-dispatched requests of execution time. It does not isolate ordinary inference speed, CPU contention or a deadline misconfiguration as a cause. The third crop took about 17 seconds to reach 97% prompt progress before the standby intervals. The current deadline remains 60 seconds. Every timed-out field in that run was withheld and marked NEED REVIEW.

## Controlled rerun

From the repository root in PowerShell, run the following on AC with the laptop lid open. The launcher requests Windows idle-sleep prevention only for the life of the benchmark. Explicit sleep, a closed lid and power loss can still interrupt it. The power request, the wall and monotonic sample clocks and the Windows event log provide independent evidence of host availability. [Windows power requests](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-powersetrequest)

```powershell
./scripts/ocr-soak.ps1 -OutputDirectory tmp/ocr-uninterrupted-parity -FixtureDirectory tmp/ocr-capped-soak/fixtures -PreventSleep
```

Use a fresh output directory on subsequent runs. The test needs the repository Python environment, the disposable PostgreSQL QA runner, and the local llama.cpp model assets documented in the [previous soak report](../ocr-capped-soak-test.md). Both arms use the original 36 input hashes in the same six waves, three simultaneous users, one OCR document worker slot, two CPUs and an 8-GiB shared Windows Job Object. The model uses two threads and two slots with `--cache-ram 0`; a fresh model starts for each mode. PostgreSQL runs outside the job. The QA harness records field timings and review messages alongside the existing three-reader evidence. Timing and request IDs are excluded from exact parity.

## Results and readiness

The `single` arm completed 36 of 36 PDFs in 30 minutes 52 seconds with zero timeouts. All 390 field records matched the previous cache-disabled `independent` run, including the three earlier timeout fields. Peak committed memory was 3,319 MiB, and the longest recorded sampling interval was 5.06 seconds. The fresh `independent` arm is in progress. The final comparison needs both current arms and the host-event review.
