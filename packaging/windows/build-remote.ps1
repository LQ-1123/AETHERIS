param(
    [string]$ServiceUrl = $env:AETHERIS_SERVICE_URL
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$stage = Join-Path $PSScriptRoot 'stage-remote'
$tauriConfig = Join-Path $root 'apps\viewer\src-tauri\tauri.conf.json'
$appVersion = (Get-Content $tauriConfig -Raw | ConvertFrom-Json).version
if (-not $appVersion) { throw '无法从 tauri.conf.json 读取版本号。' }

Push-Location $root
try {
    Push-Location (Join-Path $root 'apps\viewer')
    try {
        npm ci
        if ($ServiceUrl) { $env:AETHERIS_SERVICE_URL = $ServiceUrl }
        npm run tauri:build:remote -- --no-bundle
        if ($LASTEXITCODE -ne 0) { throw 'Remote Viewer 编译失败' }
    } finally { Pop-Location }

    if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
    New-Item -ItemType Directory $stage | Out-Null
    Copy-Item (Join-Path $root 'apps\viewer\src-tauri\target\release\pacs-viewer.exe') (Join-Path $stage 'AETHERIS-Viewer.exe')

    $forbidden = @('pacsd.exe', 'aetheris-launcher.exe', 'postgres', 'local-stack', 'local-admin.env')
    foreach ($name in $forbidden) {
        if (Get-ChildItem $stage -Recurse -Force | Where-Object { $_.Name -like "*$name*" }) {
            throw "Remote Viewer 暂存目录包含禁止的 Service 组件：$name"
        }
    }

    & "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe" "/DAppVersion=$appVersion" (Join-Path $PSScriptRoot 'installer.remote.iss')
    if ($LASTEXITCODE -ne 0) { throw 'Inno Setup Remote Viewer 编译失败' }
} finally { Pop-Location }
