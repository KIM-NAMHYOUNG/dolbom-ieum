param(
    [ValidateRange(1,65535)][int]$Port = 8030,
    [ValidateSet('cpu','cuda','auto')][string]$SttDevice = 'auto',
    [string]$SpeechPython,
    [switch]$HelpersOnly,
    [switch]$Background,
    [ValidateSet('supertonic','windows')][string]$TtsEngine = 'supertonic',
    [ValidateSet('small','medium','large-v3','large-v3-turbo','komixv2-medium')][string]$SttModel,
    [ValidateSet('auto','float16','int8_float16','int8','float32','bfloat16','int8_bfloat16')][string]$SttComputeType = 'auto'
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if (-not $SpeechPython) { $SpeechPython = Join-Path $repo '.cache/local-speech-env/Scripts/python.exe' }
$appPython = Join-Path $repo '.venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $SpeechPython) -or -not (Test-Path -LiteralPath $appPython)) {
    throw 'Prepare the app .venv and a speech Python environment first. See README.'
}
$cache = Join-Path $repo '.cache'
New-Item -ItemType Directory -Force -Path $cache | Out-Null

function Get-Health([string]$Url) {
    try { Invoke-RestMethod -Uri $Url -TimeoutSec 2 } catch { $null }
}

function Assert-SpeechHealth($Health, [string]$Name, [int]$HelperPort, [string]$ExpectedModel) {
    if ($Health.service -ne $Name) { throw "Port $HelperPort is used by another service." }
    if ($Name -eq 'tts' -and -not $Health.model -and $ExpectedModel -eq 'windows-ko-KR') {
        # Older local helpers omitted the model name. Verify the selected voice on the loopback endpoint.
        $probe = @{input=[string]::Concat([char]0xC548, [char]0xB155); model=$ExpectedModel; voice='ko-KR'; language='Korean'; response_format='wav'}
        $audio = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$HelperPort/v1/audio/speech" -TimeoutSec 8 -Method Post `
            -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes(($probe | ConvertTo-Json -Compress)))
        if ($audio.Headers['Content-Type'] -notmatch '^audio/wav' -or $audio.RawContentLength -le 44) { throw 'Local Korean TTS probe failed.' }
        return
    }
    if ($Health.model -ne $ExpectedModel) {
        $actual = if ($Health.model) { $Health.model } else { 'unreported (older helper)' }
        throw "Port $HelperPort reports model '$actual', requested '$ExpectedModel'. Finish any call, then stop the existing $Name helper before switching."
    }
    if ($Name -eq 'stt') {
        if ($SttDevice -ne 'auto' -and $Health.device -ne $SttDevice) {
            throw "Port $HelperPort reports device '$($Health.device)', requested '$SttDevice'."
        }
        if ($SttComputeType -ne 'auto' -and $Health.compute_type -ne $SttComputeType) {
            throw "Port $HelperPort reports precision '$($Health.compute_type)', requested '$SttComputeType'."
        }
    }
}

function Start-SpeechHelper([string]$Name, [int]$HelperPort, [string]$ExpectedModel, [string[]]$HelperArgs) {
    $url = "http://127.0.0.1:$HelperPort/health"
    $health = Get-Health $url
    if ($health) {
        Assert-SpeechHealth $health $Name $HelperPort $ExpectedModel
        return $health
    }
    if ($Name -eq 'stt' -and $sttSource.StartsWith('.cache/')) {
        foreach ($required in @('model.bin','config.json','tokenizer.json','preprocessor_config.json')) {
            if (-not (Test-Path -LiteralPath (Join-Path $repo "$sttSource/$required") -PathType Leaf)) {
                throw "Model '$ExpectedModel' is missing $sttSource/$required. Prepare its CTranslate2 directory as described in README."
            }
        }
    }
    $process = Start-Process -FilePath $SpeechPython -ArgumentList $HelperArgs -WorkingDirectory $repo -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $cache "speech-$HelperPort.out.log") `
        -RedirectStandardError (Join-Path $cache "speech-$HelperPort.err.log")
    $timeout = if ($Name -eq 'stt') { 120 } else { 45 }
    $deadline = (Get-Date).AddSeconds($timeout)
    do {
        if ($process.HasExited) { throw "Speech helper $HelperPort failed. Check .cache/speech-$HelperPort.err.log." }
        $health = Get-Health $url
        if ($health) {
            try { Assert-SpeechHealth $health $Name $HelperPort $ExpectedModel }
            catch {
                if (-not $process.HasExited) { taskkill /PID $process.Id /T /F | Out-Null }
                throw
            }
            return $health
        }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $deadline)
    if (-not $process.HasExited) { taskkill /PID $process.Id /T /F | Out-Null }
    throw "Speech helper $HelperPort did not become ready. Its owned process was stopped; check its log."
}

# CTranslate2 loads the existing CUDA/cuDNN wheel DLLs from PATH on Windows.
$dllPaths = & $SpeechPython -c 'import site,pathlib; print(";".join(str(p) for root in site.getsitepackages() for p in pathlib.Path(root).glob("nvidia/*/bin") if p.is_dir()))'
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the speech Python environment.' }
if ($dllPaths) { $env:PATH = "$dllPaths;$env:PATH" }
$env:HF_HUB_OFFLINE = '1'
$SttDevice = $SttDevice.ToLowerInvariant()
$SttComputeType = $SttComputeType.ToLowerInvariant()
if (-not $SttModel) {
    $useCuda = $SttDevice -eq 'cuda'
    if ($SttDevice -eq 'auto') {
        $gpuCount = & $SpeechPython -c 'import ctranslate2; print(ctranslate2.get_cuda_device_count())'
        if ($LASTEXITCODE -ne 0) { throw 'Could not detect the speech device. Select -SttDevice cpu or cuda.' }
        $useCuda = [int]$gpuCount -gt 0
    }
    $SttModel = if ($useCuda) { 'large-v3-turbo' } else { 'small' }
}
$SttModel = $SttModel.ToLowerInvariant()
$sttSource = $SttModel
if ($SttModel -eq 'komixv2-medium') {
    $sttSource = '.cache/asr-models/komixv2-medium-ct2'
} elseif ($SttModel -eq 'large-v3-turbo' -and (Test-Path -LiteralPath (Join-Path $cache 'whisper-large-v3-turbo-ct2') -PathType Container)) {
    $sttSource = '.cache/whisper-large-v3-turbo-ct2'
}
$stt = Start-SpeechHelper 'stt' 8179 $SttModel @('tools/local_speech.py','stt','--port','8179','--model',$sttSource,'--served-model',$SttModel,'--stt-device',$SttDevice,'--stt-compute-type',$SttComputeType)
if ($TtsEngine -eq 'windows') {
    $ttsPort = 8091
    $ttsModel = 'windows-ko-KR'
    $ttsVoice = 'ko-KR'
    $ttsArgs = @('--windows-voice')
} else {
    $ttsPort = 8094
    $ttsModel = 'supertonic-3'
    $ttsVoice = 'F3'
    $ttsArgs = @('--supertonic-dir','.cache/supertonic3')
}
$null = Start-SpeechHelper 'tts' $ttsPort $ttsModel (@('tools/local_speech.py','tts','--port',"$ttsPort") + $ttsArgs)
if ($HelpersOnly) {
    Write-Host "Korean STT ($($stt.model), $($stt.device)) and TTS ($ttsModel, $ttsVoice) are ready."
    return
}

if (-not $env:DEMO_PASSCODE -and -not $env:DEV_NO_AUTH) { $env:DEV_NO_AUTH = '1' }
$env:STT_PROVIDER = 'whisper_cpp'
$env:WHISPER_CPP_BASE_URL = 'http://127.0.0.1:8179'
$env:TTS_PROVIDER = 'openai_compat'
$env:TTS_BASE_URL = "http://127.0.0.1:$ttsPort/v1"
$env:TTS_MODEL = $ttsModel
$env:TTS_VOICE = $ttsVoice
$env:TTS_SPEED = '1'
$env:TTS_RESPONSE_FORMAT = 'wav'
$env:TTS_INSTRUCTIONS = ''
$env:PYTHONIOENCODING = 'utf-8'
$appArgs = @('-m','uvicorn','app.main:app','--app-dir','server','--host','127.0.0.1','--port',"$Port")
if (Get-Health "http://127.0.0.1:$Port/api/health") { throw "Port $Port already has an app. Choose another -Port or stop it first." }
if ($TtsEngine -eq 'supertonic') {
    & $appPython (Join-Path $PSScriptRoot 'prepare_call_audio.py')
    if ($LASTEXITCODE -ne 0) { Write-Warning 'Some question audio will be synthesized during the call.' }
}
Write-Host "STT: $($stt.model) / $($stt.device) / $($stt.compute_type)."
if ($Background) {
    $process = Start-Process -FilePath $appPython -ArgumentList $appArgs -WorkingDirectory $repo -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $cache "voice-demo-$Port.out.log") `
        -RedirectStandardError (Join-Path $cache "voice-demo-$Port.err.log")
    $deadline = (Get-Date).AddSeconds(20)
    do {
        $health = Get-Health "http://127.0.0.1:$Port/api/health"
        if ($health -and $health.ok -and $health.stt -eq 'whisper_cpp' -and $health.tts -eq 'openai_compat') {
            Write-Output "Ready: http://127.0.0.1:$Port/#/call (launcher PID $($process.Id))"
            return
        }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $deadline)
    if (-not $process.HasExited) { taskkill /PID $process.Id /T /F | Out-Null }
    throw "App did not become ready; check .cache/voice-demo-$Port.err.log."
} else {
    Write-Host "Open http://127.0.0.1:$Port/#/call after server startup."
    Push-Location $repo
    try { & $appPython @appArgs } finally { Pop-Location }
}
