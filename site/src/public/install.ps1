# Installs Cutalong on Windows and lets Claude Code use it:
#
#   irm https://cutalong.io/install.ps1 | iex
#
# It downloads the latest release from GitHub, checks it, installs Cutalong for the person running it and opens it.
# A Cutalong already there is kept (it updates itself). Nothing needs an administrator.
#
# The skill is written by Cutalong, not here: Cutalong writes its skill again at launch wherever it finds its own
# mark, .cutalong.json (src/main/agent-skill.ts), so this leaves the mark and opens the app.
#
# Works in Windows PowerShell 5.1 and PowerShell 7. Only ASCII in this file: 5.1 reads anything else wrong. It stops
# with throw, never exit, which would close the window it was pasted into.

function Install-Cutalong {
  $ErrorActionPreference = 'Stop'
  # 5.1 draws its progress bar so slowly that it sets the download's speed.
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $releases = 'https://github.com/michaelcoleman0815/chop-shop/releases'
  $programs = Join-Path $env:LOCALAPPDATA 'Programs'
  # The command Claude Code runs, beside the app (since 0.6.0).
  $command = 'resources\cli\cutalong.cjs'

  if ($env:OS -ne 'Windows_NT') { throw 'This line is for Windows. For a Mac, see https://cutalong.io' }
  if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Major -lt 10) {
    throw 'Cutalong needs 64-bit Windows 10 or 11.'
  }

  function Find-Cutalong {
    Get-ChildItem $programs -Recurse -Depth 1 -Filter 'Cutalong.exe' -ErrorAction SilentlyContinue |
      Select-Object -First 1 -ExpandProperty FullName
  }
  function Test-Running($exe) {
    [bool](Get-Process -Name 'Cutalong' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe })
  }

  $exe = Find-Cutalong
  if ($exe -and (Test-Path (Join-Path (Split-Path $exe) $command))) {
    Write-Host "Cutalong is already in $(Split-Path $exe)"
  } else {
    if ($exe -and (Test-Running $exe)) { throw 'Cutalong is open, and too old for Claude Code to use. Close it and run this again.' }
    $tmp = Join-Path ([IO.Path]::GetTempPath()) "cutalong-$([Guid]::NewGuid())"
    New-Item -ItemType Directory $tmp | Out-Null
    try {
      # The release's own list of files (electron-builder's latest.yml).
      $list = Join-Path $tmp 'latest.yml'
      Invoke-WebRequest "$releases/latest/download/latest.yml" -OutFile $list -UseBasicParsing
      $fields = @{}
      foreach ($line in Get-Content $list) {
        if ($line -match '^(version|path|sha512): *(.+?) *$') { $fields[$Matches[1]] = $Matches[2].Trim('"', "'") }
      }
      $version = $fields.version
      if ($version -notmatch '^\d+(\.\d+)+$' -or $fields.path -notmatch '^[A-Za-z0-9._-]+\.exe$' -or -not $fields.sha512) {
        throw 'The latest release does not say what to download. Get Cutalong from https://cutalong.io instead.'
      }

      Write-Host "Downloading Cutalong $version (about 200 MB)"
      $setup = Join-Path $tmp $fields.path
      Invoke-WebRequest "$releases/download/v$version/$($fields.path)" -OutFile $setup -UseBasicParsing
      $stream = [IO.File]::OpenRead($setup)
      try { $sum = [Convert]::ToBase64String([Security.Cryptography.SHA512]::Create().ComputeHash($stream)) } finally { $stream.Dispose() }
      if ($sum -cne $fields.sha512) {
        throw 'The download is not the file the release names, so nothing was installed. Run this again.'
      }

      Start-Process -FilePath $setup -ArgumentList '/S' -Wait
      $exe = Find-Cutalong
      if (-not $exe) { throw 'The installer finished, but Cutalong is not there. Get it from https://cutalong.io instead.' }
      Write-Host "Installed Cutalong $version in $(Split-Path $exe)"
    } finally {
      Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  $claudeHome = Join-Path $env:USERPROFILE '.claude'
  $claudeCode = (Test-Path $claudeHome) -or [bool](Get-Command claude -ErrorAction SilentlyContinue)
  $skill = Join-Path $claudeHome 'skills\cutalong'
  $page = Join-Path $skill 'SKILL.md'
  $mark = Join-Path $skill '.cutalong.json'
  if ((Test-Path $page) -and -not (Test-Path $mark)) {
    throw "There is already a skill called cutalong in $skill that Cutalong did not write. Move it away and run this again."
  }
  if (-not (Test-Path $page)) {
    if (Test-Running $exe) {
      throw 'Cutalong is open, and adds its skill as it opens. Close it and run this again, or press Install beside Claude Code in its Settings.'
    }
    New-Item -ItemType Directory $skill -Force | Out-Null
    # Not Set-Content: 5.1 puts a byte order mark first, and the app could not read the file.
    [IO.File]::WriteAllText($mark, '{"version":"install","exe":"","cli":"","home":""}')
  }

  Write-Host 'Opening Cutalong'
  # Set by an app built as Cutalong is, this would open it as plain Node, with no window.
  $asNode = $env:ELECTRON_RUN_AS_NODE
  Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
  try { Start-Process -FilePath $exe } finally { if ($asNode) { $env:ELECTRON_RUN_AS_NODE = $asNode } }
  # Cutalong writes its mark last, so one that isn't this script's says the whole skill is there.
  $until = (Get-Date).AddSeconds(90)
  while (-not (Test-Path $page) -or (Select-String -Path $mark -SimpleMatch '"version":"install"' -Quiet -ErrorAction SilentlyContinue)) {
    if ((Get-Date) -gt $until) {
      throw 'Cutalong is installed, but has not added its skill to Claude Code yet. Press Install beside Claude Code in its Settings.'
    }
    Start-Sleep -Seconds 1
  }

  Write-Host ''
  if ($claudeCode) {
    Write-Host 'Claude Code can use Cutalong now. Set Cutalong up and drop in a video. Once it has a first cut, start a new Claude Code session and ask for an edit:'
    Write-Host '  "Tighten the intro of my newest video in Cutalong."'
  } else {
    Write-Host 'Claude Code is not on this PC yet. The skill is ready for when it is: https://claude.com/claude-code'
  }
}

# Called on the last line, so a script cut off on its way here does nothing.
Install-Cutalong
