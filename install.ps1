# Installs nzshm-mapchart on Windows and registers it with Claude Code.
#
#   irm https://github.com/GNS-Science/nzshm-mapchart-mcp/releases/latest/download/install.ps1 | iex
#
# A given release (e.g. a prerelease):
#   $env:NZSHM_MAPCHART_VERSION = 'v0.1.0-rc1'; irm https://github.com/GNS-Science/nzshm-mapchart-mcp/releases/download/v0.1.0-rc1/install.ps1 | iex
#
# Options, when run as a file (.\install.ps1 -Uninstall):
#   -Version <tag>   install this release (e.g. v0.1.0-rc1) instead of the latest
#   -Archive <file>  install from a local zip instead of downloading
#   -Uninstall       remove the app and its registration
#
# Re-running it updates the app. The app goes into %LOCALAPPDATA%\nzshm-mapchart.
# It never calls exit, which would close the window when run through iex.

param(
  [string]$Version = $env:NZSHM_MAPCHART_VERSION,
  [string]$Archive = '',
  [switch]$Uninstall
)

$Repo = 'GNS-Science/nzshm-mapchart-mcp'
$Name = 'nzshm-mapchart'
$Dir = Join-Path $env:LOCALAPPDATA $Name

function Get-Claude {
  # claude.exe from the native installer, or claude.cmd from npm (not claude.ps1, which the
  # execution policy may block).
  $cmd = Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd }
  # Where the native installer puts it; not on the PATH until a new window.
  Get-Command (Join-Path $env:USERPROFILE '.local\bin\claude.exe') -CommandType Application -ErrorAction SilentlyContinue
}

# Runs claude with the given arguments; returns its exit code and output.
function Invoke-Claude([string[]]$Arguments) {
  $claude = Get-Claude
  # Native stderr must not become a terminating error (Windows PowerShell 5.1).
  $ErrorActionPreference = 'Continue'
  $output = & $claude.Source @Arguments 2>&1 | Out-String
  [pscustomobject]@{ Code = $LASTEXITCODE; Output = $output.Trim() }
}

function Remove-Registration {
  if (Get-Claude) { Invoke-Claude @('mcp', 'remove', '--scope', 'user', $Name) | Out-Null }
}

# Removes a folder, with a hint when the app is still running from it.
function Remove-Folder([string]$Path) {
  if (-not (Test-Path $Path)) { return }
  try {
    Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop
  } catch {
    throw "Could not remove $Path ($($_.Exception.Message)). The app may still be running: quit Claude Code, then run this again."
  }
}

function Install-NzshmMapchart {
  $ErrorActionPreference = 'Stop'

  if ($Uninstall) {
    Remove-Registration
    Remove-Folder $Dir
    Write-Host "Removed $Dir and the Claude Code registration of $Name."
    return
  }

  # 1. Architecture. Only an x64 build exists; Windows on Arm runs it under emulation.
  $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  if ($arch -notin @('AMD64', 'ARM64')) { throw "Unsupported architecture ${arch}: needs 64-bit Windows." }
  $asset = "$Name-win-x64.zip"

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("$Name-" + [guid]::NewGuid())
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    # 2. Download.
    if ($Archive) {
      if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { throw "No such file: $Archive" }
      $zip = (Resolve-Path -LiteralPath $Archive).Path
      Write-Host "Installing from $zip"
    } else {
      $url = if ($Version) {
        "https://github.com/$Repo/releases/download/$Version/$asset"
      } else {
        "https://github.com/$Repo/releases/latest/download/$asset"
      }
      Write-Host "Downloading $url"
      $zip = Join-Path $tmp $asset
      [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
      $ProgressPreference = 'SilentlyContinue' # the progress bar slows Invoke-WebRequest a lot
      try {
        Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
      } catch {
        throw "Download failed: $($_.Exception.Message)"
      }
    }

    # 3. Unpack next to the install folder, then swap it in. The zip has the files at its top.
    $new = "$Dir.new"
    Remove-Folder $new
    New-Item -ItemType Directory -Path $new | Out-Null
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    if (Test-Path $tar) {
      # Windows 10 1803 and later: much faster than Expand-Archive.
      & $tar -xf $zip -C $new
      if ($LASTEXITCODE -ne 0) { Remove-Folder $new; throw "Could not unpack $zip." }
    } else {
      Expand-Archive -LiteralPath $zip -DestinationPath $new -Force
    }
    if (-not (Test-Path (Join-Path $new "$Name.exe"))) {
      Remove-Folder $new
      throw "$asset has no $Name.exe."
    }
    # Moving the old folder aside fails, and leaves it as it was, while the app runs from it.
    $old = "$Dir.old"
    Remove-Folder $old
    if (Test-Path $Dir) {
      try {
        Rename-Item -LiteralPath $Dir -NewName (Split-Path $old -Leaf) -ErrorAction Stop
      } catch {
        Remove-Folder $new
        throw "Could not replace $Dir. The app may still be running: quit Claude Code, then run this again."
      }
    }
    Rename-Item -LiteralPath $new -NewName $Name
    Remove-Folder $old
    Write-Host "Installed into $Dir"
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }

  # 4. Register with Claude Code.
  $bin = Join-Path $Dir "$Name.exe"
  if (Get-Claude) {
    Remove-Registration
    $result = Invoke-Claude @('mcp', 'add', '--scope', 'user', $Name, '--', $bin)
    if ($result.Code -ne 0) { throw "claude mcp add failed: $($result.Output)" }
    Write-Host "Registered with Claude Code as the user-scope MCP server $Name."
    Write-Host 'Restart Claude Code to use it.'
  } else {
    Write-Host ''
    Write-Host "Claude Code (claude) isn't on your PATH, so the app isn't registered yet."
    Write-Host 'Install Claude Code (https://code.claude.com/docs/en/setup):'
    Write-Host '  irm https://claude.ai/install.ps1 | iex'
    Write-Host 'then, in a new PowerShell window, register the app with:'
    Write-Host "  claude mcp add --scope user $Name -- `"$bin`""
    Write-Host "Or, in the VS Code extension, add it with /mcp in the chat panel: a user-scope stdio server"
    Write-Host "named $Name, command $bin."
  }
}

try {
  Install-NzshmMapchart
} catch {
  Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
}
