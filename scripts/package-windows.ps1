param(
    [string] $NodeExe,
    [string] $NodeLicensePath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitOperatingSystem) {
    throw 'Packaging requires 64-bit Windows.'
}

$repo = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $repo 'dist'
$outputs = Join-Path $repo 'outputs'
$launcherSource = Join-Path $repo 'launcher/WindowsLauncher.cs'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$target = Join-Path $outputs 'AutoSumz-Windows-x64.exe'
$required = @('server.mjs', 'cli.mjs', 'client/index.html')
foreach ($item in $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $dist $item) -PathType Leaf)) {
        throw "dist/$item is missing. Run npm ci and npm run build first."
    }
}
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The Windows .NET Framework C# compiler is required (Framework64/v4.0.30319/csc.exe).'
}

if (-not $NodeExe) { $NodeExe = (Get-Command node.exe).Source }
$NodeExe = (Resolve-Path -LiteralPath $NodeExe).Path
$runtime = & $NodeExe -p "process.platform + ' ' + process.arch + ' ' + process.version"
if ($LASTEXITCODE -ne 0 -or $runtime -notmatch '^win32 x64 (v\d+\.\d+\.\d+)$') {
    throw 'Provide a Windows x64 Node.js executable via -NodeExe.'
}
$version = $Matches[1]
if ([version]$version.TrimStart('v') -lt [version]'22.13.0') {
    throw 'Packaging requires Node.js 22.13.0 or later.'
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$null = New-Item -ItemType Directory -Force -Path $outputs
$stageRoot = Join-Path $outputs ('.windows-package-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $stageRoot
$stageRoot = (Resolve-Path -LiteralPath $stageRoot).Path

try {
    $stage = Join-Path $stageRoot 'app'
    $licenses = Join-Path $stage 'licenses'
    $null = New-Item -ItemType Directory -Path $stage, $licenses
    $archive = Join-Path $stageRoot 'autosumz.zip'
    $compiled = Join-Path $stageRoot 'AutoSumz-Windows-x64.exe'

    Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $stage 'node.exe')
    foreach ($file in @('server.mjs', 'cli.mjs')) {
        Copy-Item -LiteralPath (Join-Path $dist $file) -Destination $stage
    }
    Copy-Item -LiteralPath (Join-Path $dist 'client') -Destination $stage -Recurse
    Copy-Item -LiteralPath (Join-Path $repo 'LICENSE') -Destination (Join-Path $licenses 'AutoSumz.txt')

    if (-not $NodeLicensePath) {
        $adjacent = Join-Path (Split-Path -Parent $NodeExe) 'LICENSE'
        if (Test-Path -LiteralPath $adjacent -PathType Leaf) { $NodeLicensePath = $adjacent }
    }
    $packagedLicense = Join-Path $licenses "Node.js-$version.txt"
    if ($NodeLicensePath) {
        Copy-Item -LiteralPath $NodeLicensePath -Destination $packagedLicense
    } else {
        try {
            Invoke-WebRequest -UseBasicParsing -TimeoutSec 20 -Uri "https://raw.githubusercontent.com/nodejs/node/$version/LICENSE" -OutFile $packagedLicense
        } catch {
            throw "Could not retrieve the official Node.js $version LICENSE. Pass its local path with -NodeLicensePath. $($_.Exception.Message)"
        }
    }
    if (-not ([IO.File]::ReadAllText($packagedLicense).StartsWith('Node.js is licensed for use as follows:'))) {
        throw 'The supplied Node.js LICENSE is not the full release license (including notices for its bundled libraries).'
    }

    # Include the licenses of production JS dependencies and the CSS framework whose styles are bundled.
    Push-Location -LiteralPath $repo
    try {
        $packages = @(npm.cmd ls --all --omit=dev --parseable)
        if ($LASTEXITCODE -ne 0) { throw 'Unable to list production dependencies. Run npm ci first.' }
    } finally {
        Pop-Location
    }
    $nodeModules = Join-Path $repo 'node_modules'
    $packages += (Join-Path $nodeModules 'tailwindcss')
    foreach ($package in $packages | Sort-Object -Unique) {
        if ($package -eq $repo) { continue }
        $manifest = Get-Content -LiteralPath (Join-Path $package 'package.json') -Raw | ConvertFrom-Json
        $notices = @(Get-ChildItem -LiteralPath $package -File | Where-Object { $_.Name -match '^(LICENSE|LICENCE|COPYING|NOTICE)(\.|$)' })
        if ($notices.Count -eq 0) { throw "No license notices found for $($manifest.name) $($manifest.version)." }
        $label = $manifest.name -replace '[^a-zA-Z0-9._-]', '_'
        foreach ($notice in $notices) {
            Copy-Item -LiteralPath $notice.FullName -Destination (Join-Path $licenses "$label-$($manifest.version)-$($notice.Name).txt")
        }
    }

    [IO.Compression.ZipFile]::CreateFromDirectory($stage, $archive, [IO.Compression.CompressionLevel]::Optimal, $false)
    & $compiler '/nologo' '/optimize+' '/codepage:65001' '/platform:x64' '/target:winexe' "/out:$compiled" "/resource:$archive,AutoSumz.Payload.zip" '/reference:System.dll' '/reference:System.Drawing.dll' '/reference:System.Windows.Forms.dll' '/reference:System.IO.Compression.FileSystem.dll' $launcherSource
    if ($LASTEXITCODE -ne 0) { throw 'Windows launcher compilation failed.' }
    Move-Item -LiteralPath $compiled -Destination $target -Force
    Write-Output "Windows x64 launcher: $target (embedded Node.js $version)"
    Get-FileHash -Algorithm SHA256 -LiteralPath $target | Format-List
} finally {
    # Delete only this invocation's resolved GUID directory under this repo's outputs.
    $validatedOutputs = (Resolve-Path -LiteralPath $outputs).Path
    if ((Split-Path -Parent $stageRoot) -eq $validatedOutputs -and (Split-Path -Leaf $stageRoot) -match '^\.windows-package-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $stageRoot -Recurse -Force
    }
}
