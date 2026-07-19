$ErrorActionPreference = 'Stop'
$validationRoot = Split-Path -Parent $PSScriptRoot
Push-Location $validationRoot
try {
    foreach ($version in @('0.1.0', '0.2.0')) {
        $env:CREALM_VALIDATION_BUILD_VERSION = $version
        & (Join-Path $validationRoot 'node_modules\.bin\electron-builder.cmd') --config electron-builder.config.cjs
        if ($LASTEXITCODE -ne 0) {
            throw "electron-builder failed for $version with exit code $LASTEXITCODE"
        }
    }
}
finally {
    Remove-Item Env:\CREALM_VALIDATION_BUILD_VERSION -ErrorAction SilentlyContinue
    Pop-Location
}
