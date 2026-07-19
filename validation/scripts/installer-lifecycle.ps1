$ErrorActionPreference = 'Stop'

function Invoke-Installer([string]$installer, [string]$target) {
    New-Item -ItemType Directory -Force (Split-Path -Parent $target) | Out-Null
    $process = Start-Process -FilePath $installer -ArgumentList @('/S', "/D=$target") -Wait -PassThru -WindowStyle Hidden
    if ($process.ExitCode -ne 0) { throw "Installer failed with exit code $($process.ExitCode): $installer" }
}

function Find-AppExecutable([string]$target) {
    $candidate = Get-ChildItem -LiteralPath $target -Filter 'Crealm Validation Shell.exe' -Recurse | Select-Object -First 1
    if (-not $candidate) { throw "Installed validation executable was not found under $target" }
    return $candidate.FullName
}

function Get-SignatureStatus([string]$target) {
    $windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $escapedTarget = $target.Replace("'", "''")
    $previousModulePath = $env:PSModulePath
    try {
        $env:PSModulePath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules'
        $result = & $windowsPowerShell -NoProfile -NonInteractive -Command "(Get-AuthenticodeSignature -LiteralPath '$escapedTarget').Status.ToString()"
        if ($LASTEXITCODE -ne 0 -or -not $result) { return 'Unknown' }
        return [string]($result | Select-Object -Last 1)
    }
    finally {
        $env:PSModulePath = $previousModulePath
    }
}

$validationRoot = Split-Path -Parent $PSScriptRoot
$tempRoot = Join-Path $validationRoot '.tmp\installer-lifecycle'
$installRoot = Join-Path $tempRoot 'app'
$dataRoot = Join-Path $tempRoot 'workspace\default.crealm'
$evidenceRoot = Join-Path $validationRoot 'evidence'
$evidencePath = Join-Path $evidenceRoot 'installer-lifecycle.json'
$v1Installer = Join-Path $validationRoot 'dist\0.1.0\Crealm-Validation-0.1.0-Setup.exe'
$v2Installer = Join-Path $validationRoot 'dist\0.2.0\Crealm-Validation-0.2.0-Setup.exe'

New-Item -ItemType Directory -Force $evidenceRoot | Out-Null
if (-not (Test-Path -LiteralPath $v1Installer) -or -not (Test-Path -LiteralPath $v2Installer)) {
    $blocked = [ordered]@{
        generated_at = [DateTime]::UtcNow.ToString('o')
        unsigned_lifecycle = 'BLOCKED'
        signed_lifecycle = 'BLOCKED'
        blocker = 'installer_matrix_missing'
        expected = @($v1Installer, $v2Installer)
    }
    [IO.File]::WriteAllText($evidencePath, (($blocked | ConvertTo-Json -Depth 8) + [Environment]::NewLine), [Text.UTF8Encoding]::new($false))
    $blocked | ConvertTo-Json -Depth 8
    exit 0
}

$resolvedTemp = [IO.Path]::GetFullPath($tempRoot)
$resolvedValidation = [IO.Path]::GetFullPath($validationRoot)
if (-not $resolvedTemp.StartsWith($resolvedValidation, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Refusing lifecycle cleanup outside validation root.'
}
Remove-Item -LiteralPath $resolvedTemp -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $resolvedTemp | Out-Null

$steps = [System.Collections.Generic.List[object]]::new()
$marker = 'crealm-validation-retention-marker'
$previousDataRoot = $env:CREALM_VALIDATION_DATA_ROOT
try {
    $env:CREALM_VALIDATION_DATA_ROOT = $dataRoot
    Invoke-Installer $v1Installer $installRoot
    $appExe = Find-AppExecutable $installRoot
    $seedExit = (Start-Process -FilePath $appExe -ArgumentList @('--validation-seed', $marker) -Wait -PassThru -WindowStyle Hidden).ExitCode
    $steps.Add([ordered]@{ name = 'install_v1_and_seed'; exit_code = $seedExit; passed = ($seedExit -eq 0) })

    Invoke-Installer $v2Installer $installRoot
    $appExe = Find-AppExecutable $installRoot
    $fileVersion = (Get-Item -LiteralPath $appExe).VersionInfo.FileVersion
    $verifyExit = (Start-Process -FilePath $appExe -ArgumentList @('--validation-verify', $marker) -Wait -PassThru -WindowStyle Hidden).ExitCode
    $steps.Add([ordered]@{ name = 'upgrade_v2_and_verify'; exit_code = $verifyExit; file_version = $fileVersion; passed = ($verifyExit -eq 0 -and $fileVersion.StartsWith('0.2.0')) })

    $uninstaller = Get-ChildItem -LiteralPath $installRoot -Filter 'Uninstall*.exe' | Select-Object -First 1
    if (-not $uninstaller) { throw 'Generated NSIS uninstaller was not found.' }
    $uninstallExit = (Start-Process -FilePath $uninstaller.FullName -ArgumentList '/S' -Wait -PassThru -WindowStyle Hidden).ExitCode
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while ((Test-Path -LiteralPath $appExe) -and [DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 250
    }
    $databaseRetained = Test-Path -LiteralPath (Join-Path $dataRoot 'workspace.sqlite3')
    $binaryRemoved = -not (Test-Path -LiteralPath $appExe)
    $steps.Add([ordered]@{ name = 'uninstall_and_retain_workspace'; exit_code = $uninstallExit; database_retained = $databaseRetained; binary_removed = $binaryRemoved; passed = ($uninstallExit -eq 0 -and $databaseRetained -and $binaryRemoved) })
}
finally {
    if ($null -eq $previousDataRoot) {
        Remove-Item Env:\CREALM_VALIDATION_DATA_ROOT -ErrorAction SilentlyContinue
    }
    else {
        $env:CREALM_VALIDATION_DATA_ROOT = $previousDataRoot
    }
}

$v1SignatureStatus = Get-SignatureStatus $v1Installer
$v2SignatureStatus = Get-SignatureStatus $v2Installer
$unsignedPassed = -not ($steps | Where-Object { -not $_.passed })
$signedPassed = $v1SignatureStatus -eq 'Valid' -and $v2SignatureStatus -eq 'Valid'
$evidence = [ordered]@{
    generated_at = [DateTime]::UtcNow.ToString('o')
    scope = 'Crealm Validation Shell only; workspace and installation roots are disposable validation paths.'
    installers = @(
        [ordered]@{ version = '0.1.0'; signature_status = $v1SignatureStatus },
        [ordered]@{ version = '0.2.0'; signature_status = $v2SignatureStatus }
    )
    steps = $steps
    unsigned_lifecycle = $(if ($unsignedPassed) { 'PASS' } else { 'FAIL' })
    signed_lifecycle = $(if ($signedPassed) { 'PASS' } else { 'BLOCKED' })
    signed_blocker = $(if ($signedPassed) { $null } else { 'No valid Authenticode signature on both installers.' })
}
[IO.File]::WriteAllText($evidencePath, (($evidence | ConvertTo-Json -Depth 8) + [Environment]::NewLine), [Text.UTF8Encoding]::new($false))
$evidence | ConvertTo-Json -Depth 8
if (-not $unsignedPassed) { exit 1 }
