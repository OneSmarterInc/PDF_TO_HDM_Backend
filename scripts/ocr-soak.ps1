param(
    [ValidateSet('single','independent')][string[]]$Mode = @('single','independent'),
    [string]$OutputDirectory = 'tmp/ocr-capped-soak',
    [string]$FixtureDirectory,
    [switch]$PreventSleep
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
Add-Type -Path (Join-Path $PSScriptRoot 'ocr-soak-job.cs') -ErrorAction Stop

$runDirectory = [IO.Path]::GetFullPath($OutputDirectory)
$runtime = [IO.Path]::GetFullPath('tmp/ovis-runtime')
$python = (Resolve-Path '.venv/Scripts/python.exe').Path
$modelServer = (Resolve-Path "$runtime/bin/llama-server.exe").Path
$node = (Get-Command node.exe).Source
New-Item -ItemType Directory -Path $runDirectory -Force | Out-Null
$env:OCR_LOAD_FIXTURES = if ($FixtureDirectory) {
    (Resolve-Path -LiteralPath $FixtureDirectory).Path
} else { "$runDirectory/fixtures" }
$env:OCR_LOAD_BASELINE = "$runDirectory/single.json"
if (!$FixtureDirectory -and $Mode -contains 'single') {
    & $python scripts/create-load-ocr-fixtures.py $env:OCR_LOAD_FIXTURES 32
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic fixture generation failed' }
}

$awake = if ($PreventSleep) { [OcrSoakPowerRequest]::new() }
$monotonic = [Diagnostics.Stopwatch]::StartNew()
try {
foreach ($phase in $Mode) {
    $env:OCR_SOAK_JOB = 'Local\PortalOcrSoak-' + [Guid]::NewGuid().ToString('N')
    $job = [OcrSoakJob]::new($env:OCR_SOAK_JOB)
    $env:OCR_SOAK_CPU_MASK = [string]$job.Affinity
    $supervisor = $null
    $telemetry = $null
    try {
        $telemetry = [IO.StreamWriter]::new("$runDirectory/$phase.resources.ndjson", $false)
        $telemetry.AutoFlush = $true
        $modelPidFile = "$runDirectory/$phase.model.pid"
        if (Test-Path -LiteralPath $modelPidFile) { Remove-Item -LiteralPath $modelPidFile }
        function Write-Sample {
            $sample = $job.Sample()
            $model = if (Test-Path -LiteralPath $modelPidFile) {
                $modelId = Get-Content -LiteralPath $modelPidFile
                if ($modelId -match '^\d+$') { Get-Process -Id ([int]$modelId) -ErrorAction SilentlyContinue }
            }
            $telemetry.WriteLine((@{
                atMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                monotonicMs = $monotonic.ElapsedMilliseconds
                committedBytes = $sample[0]
                peakCommittedBytes = $sample[1]
                cpuMs = $sample[2]
                activeProcesses = $sample[3]
                modelPrivateBytes = $model.PrivateMemorySize64
                modelWorkingSetBytes = $model.WorkingSet64
                modelCpuMs = if ($model) { [math]::Round($model.CPU * 1000) }
            } | ConvertTo-Json -Compress))
        }
        @{
            affinityMask = $job.Affinity
            logicalCpuLimit = 2
            committedMemoryLimitBytes = [OcrSoakJob]::LimitBytes
            modelSlots = 2
            modelThreads = 2
            modelPromptCacheMiB = 0
            preventIdleSleep = [bool]$PreventSleep
        } | ConvertTo-Json | Set-Content "$runDirectory/$phase.limits.json"
        $supervisorArgs = @('scripts/ocr-soak-join.py','scripts/ocr-soak-supervisor.py',$phase,
            ('"{0}"' -f $runDirectory),('"{0}"' -f $modelServer),('"{0}"' -f $node))
        $supervisor = Start-Process -FilePath $python -ArgumentList $supervisorArgs -WindowStyle Hidden -PassThru -RedirectStandardOutput "$runDirectory/$phase.supervisor.stdout.log" -RedirectStandardError "$runDirectory/$phase.supervisor.stderr.log"
        while (!$supervisor.HasExited) {
            Write-Sample
            Start-Sleep -Seconds 5
        }
        Write-Sample
        if ($supervisor.ExitCode -ne 0) { throw "The $phase test exited with code $($supervisor.ExitCode). See $runDirectory." }
        if (!(Select-String -Quiet -Path "$runDirectory/$phase.supervisor.stderr.log" -Pattern '^OCR_SOAK_JOIN ') -or $job.Sample()[1] -eq 0) {
            throw "The $phase test did not confirm its resource boundary"
        }
        Write-Output "Completed $phase"
    } finally {
        if ($telemetry) { $telemetry.Dispose() }
        $job.Dispose()
        if ($supervisor -and !$supervisor.HasExited) { $supervisor.WaitForExit(15000) | Out-Null }
    }
}
} finally {
    if ($awake) { $awake.Dispose() }
}
