<#
.SYNOPSIS
Install or update OpenResearchStudio for the current user on Windows.

.DESCRIPTION
No administrator rights are needed. Your projects and settings are not touched.

.PARAMETER Version
Install a specific release, for example 0.23.0. Default: the latest release.

.PARAMETER Wheel
Install a wheel file you already have instead of downloading a release.

.PARAMETER NoModifyPath
Do not add the ors command to your PATH.
#>
[CmdletBinding()]
param(
    [string]$Version = "",
    [string]$Wheel = "",
    [switch]$NoModifyPath
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$Repo = "samosa-ai-com/OpenResearchStudio"
$Version = $Version -replace '^v', ''

function Test-Command([string]$Name) {
    return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Test-GitHubSignIn {
    if (-not (Test-Command "gh")) { return $false }
    # Windows PowerShell turns stderr from a program into an error when Stop is set.
    $ErrorActionPreference = "Continue"
    gh auth status *> $null
    return $LASTEXITCODE -eq 0
}

function Get-Release([string]$Folder) {
    if (Test-GitHubSignIn) {
        $ghArgs = @("release", "download")
        if ($Version) { $ghArgs += "v$Version" }
        $ghArgs += @("--repo", $Repo, "--dir", $Folder, "--pattern", "*.whl", "--pattern", "SHA256SUMS")
        gh @ghArgs
        if ($LASTEXITCODE -ne 0) {
            throw "Could not download the release. Check that it exists and that you have access to $Repo."
        }
        return
    }
    $base = "https://github.com/$Repo/releases/latest/download"
    if ($Version) { $base = "https://github.com/$Repo/releases/download/v$Version" }
    $sums = Join-Path $Folder "SHA256SUMS"
    try {
        Invoke-WebRequest -UseBasicParsing "$base/SHA256SUMS" -OutFile $sums
    } catch {
        throw "Could not download the release. Check your network connection and that the release exists (or run 'gh auth login' if rate-limited)."
    }
    $match = Select-String -Path $sums -Pattern '^[0-9a-f]{64}  (openresearchstudio-[0-9A-Za-z.]+-py3-none-any\.whl)$' | Select-Object -First 1
    if (-not $match) { throw "The release's SHA256SUMS file does not list a wheel." }
    $name = $match.Matches[0].Groups[1].Value
    Invoke-WebRequest -UseBasicParsing "$base/$name" -OutFile (Join-Path $Folder $name)
}

function Assert-Checksum([string]$File, [string]$Sums) {
    $actual = (Get-FileHash -Algorithm SHA256 $File).Hash.ToLowerInvariant()
    $wanted = "$actual  $(Split-Path -Leaf $File)"
    if (-not (Get-Content $Sums | Where-Object { $_ -ceq $wanted })) {
        throw "Checksum does not match. Nothing was installed."
    }
}

$temp = $null
try {
    if (-not $Wheel) {
        $temp = Join-Path ([IO.Path]::GetTempPath()) ("ors-install-" + [Guid]::NewGuid().ToString("N"))
        New-Item -ItemType Directory -Path $temp | Out-Null
        Write-Host "Downloading OpenResearchStudio..."
        Get-Release $temp
        $found = Get-ChildItem $temp -Filter "openresearchstudio-*.whl" | Select-Object -First 1
        if (-not $found) { throw "The release does not contain a wheel." }
        $Wheel = $found.FullName
        Assert-Checksum $Wheel (Join-Path $temp "SHA256SUMS")
    }
    if (-not (Test-Path -LiteralPath $Wheel -PathType Leaf)) { throw "File not found: $Wheel" }
    $Wheel = (Resolve-Path -LiteralPath $Wheel).ProviderPath

    if (-not (Test-Command "uv")) {
        $env:Path = (Join-Path $HOME ".local\bin") + [IO.Path]::PathSeparator + $env:Path
    }
    if (-not (Test-Command "uv")) {
        Write-Host "Installing uv, which manages Python for OpenResearchStudio..."
        Invoke-RestMethod "https://astral.sh/uv/install.ps1" | Invoke-Expression
        if (-not (Test-Command "uv")) {
            throw "uv was installed but could not be found. Open a new terminal and run this again."
        }
    }

    # Windows locks the files of a running program, so an update would fail half way.
    $toolDir = Join-Path (uv tool dir) "openresearchstudio"
    $running = Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($toolDir, [StringComparison]::OrdinalIgnoreCase) }
    if ($running) {
        throw "OpenResearchStudio is running. Close it, then run this again."
    }

    Write-Host "Installing OpenResearchStudio..."
    uv tool install --python 3.12 --force $Wheel
    if ($LASTEXITCODE -ne 0) { throw "Installation failed. See the messages above." }

    $bin = uv tool dir --bin
    $ors = Get-ChildItem $bin -Filter "ors*" | Where-Object { $_.BaseName -eq "ors" } | Select-Object -First 1
    & $ors.FullName --version
    if ($LASTEXITCODE -ne 0) { throw "OpenResearchStudio was installed but does not run." }
    $onPath = $env:Path -split [IO.Path]::PathSeparator -contains $bin
    if (-not $onPath -and -not $NoModifyPath) { uv tool update-shell }

    Write-Host ""
    Write-Host "Done. Open a new terminal, then:"
    Write-Host "  ors start              start the app and open it in your browser"
    Write-Host "  ors service install    start it automatically when you log in"
    Write-Host "  ors doctor             check for optional tools"
} finally {
    if ($temp) { Remove-Item -Recurse -Force $temp -ErrorAction SilentlyContinue }
}
