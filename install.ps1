& {
    $ErrorActionPreference = 'Stop'
    $version = '1.0.0-rc.8'
    $digest = 'a95eb65e8e3c7ee4a581c4ff82c51a1566489310ba484fa5ad51db5d14d44e1f'
    $url = "https://github.com/Polly2014/HerdrLink/releases/download/v$version/herdrlink-$version.tgz"
    $windowsHost = $env:OS -eq 'Windows_NT'
    $npm = if ($windowsHost) { 'npm.cmd' } else { 'npm' }
    foreach ($tool in @('node', $npm, 'herdr')) {
        if (-not (Get-Command $tool -CommandType Application -ErrorAction SilentlyContinue)) {
            throw "Missing $tool on PATH."
        }
    }
    $major = & node -p "process.versions.node.split('.')[0]"
    if ($LASTEXITCODE -ne 0 -or [int]$major -lt 20) { throw 'Node.js 20 or later is required.' }

    $temp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
    $package = Join-Path $temp 'herdrlink.tgz'
    New-Item -ItemType Directory -Path $temp | Out-Null
    try {
        if ($env:HERDRLINK_ARCHIVE) {
            Copy-Item -LiteralPath $env:HERDRLINK_ARCHIVE -Destination $package
        } else {
            Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $package -TimeoutSec 90
        }
        if ((Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash -ne $digest) {
            throw 'SHA-256 mismatch.'
        }
        & $npm install --global --include=optional --ignore-scripts --no-audit --no-fund $package
        if ($LASTEXITCODE -ne 0) { throw 'npm installation failed.' }
        $prefix = & $npm prefix -g
        if ($LASTEXITCODE -ne 0) { throw 'Could not determine npm prefix.' }
        $bin = if ($windowsHost) { 'herdrlink.cmd' } else { 'bin/herdrlink' }
        $installed = Join-Path $prefix $bin
        $actual = & $installed --version
        if ($LASTEXITCODE -ne 0 -or $actual -ne $version) { throw 'Version verification failed.' }
        Write-Host "Installed HerdrLink $version."
        $resolved = Get-Command herdrlink -ErrorAction SilentlyContinue
        if ($resolved -and $resolved.Source -eq $installed) {
            Write-Host 'Run: herdrlink'
        } else {
            Write-Host "Run: & '$installed'"
        }
    } finally {
        if (Test-Path -LiteralPath $package) { Remove-Item -LiteralPath $package }
        Remove-Item -LiteralPath $temp
    }
}
