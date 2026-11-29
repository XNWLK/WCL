# Copies the Warlock sim's data and engine files into vendor/warlock-sim (a read-only copy; never edit it here).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tools\sync-sim.ps1 [-Sim <path to the sim project>]
# Keep this file ASCII (Windows PowerShell 5.1). Afterwards: node tools/check-sim.mjs
param([string]$Sim = (Join-Path $PSScriptRoot '..\..\wow-forever-warlock-sim'))
$ErrorActionPreference = 'Stop'

if (-not (Test-Path $Sim)) { throw "Sim project not found: $Sim" }
$simRoot = (Resolve-Path $Sim).Path
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$dest = Join-Path $root 'vendor\warlock-sim'

# Load order matters: data first, then the engine (the same order the sim's own worker uses).
$files = @(
  'data/consumables.js', 'data/config.js', 'data/talents.js', 'data/spells.js', 'data/races.js', 'data/builds.js', 'data/trinkets.js', 'data/pre-bis-gear.js',
  'engine/stats.js', 'engine/spelltable.js', 'engine/rng.js', 'engine/resist.js', 'engine/rotation.js', 'engine/sim.js', 'engine/custom-builds.js'
)
# Only loaded when the gear of a log has to be turned into stats.
$gear = @('data/items.js', 'data/item-db.js')
$all = $files + $gear

$changed = @(); $added = @()
foreach ($f in $all) {
  $src = Join-Path $simRoot $f
  if (-not (Test-Path $src)) { throw "Missing in the sim: $f" }
  $dst = Join-Path $dest $f
  $dir = Split-Path $dst -Parent
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force $dir | Out-Null }
  if (-not (Test-Path $dst)) { $added += $f }
  elseif ((Get-FileHash $src).Hash -ne (Get-FileHash $dst).Hash) { $changed += $f }
  Copy-Item $src $dst -Force
}

# Remove copies of files that are no longer on the list.
$removed = @()
foreach ($sub in @('data', 'engine')) {
  $d = Join-Path $dest $sub
  if (Test-Path $d) {
    Get-ChildItem $d -File | ForEach-Object {
      $rel = "$sub/$($_.Name)"
      if ($all -notcontains $rel) { Remove-Item $_.FullName -Force -Confirm:$false; $removed += $rel }
    }
  }
}

# Stamp: which sim commit this copy is.
$commit = 'unknown'; $subject = ''; $dirty = $false
try {
  $commit = (& git -C $simRoot rev-parse --short HEAD).Trim()
  $subject = (& git -C $simRoot log -1 --format=%s).Trim()
  $dirty = [bool](& git -C $simRoot status --porcelain -- data engine)
} catch { }
$manifest = [ordered]@{
  source = "Xn's Forever Warlock Sim"
  commit = $commit
  subject = $subject
  uncommittedChanges = $dirty
  synced = (Get-Date).ToString('yyyy-MM-dd HH:mm')
  files = $files
  gearFiles = $gear
}
$json = $manifest | ConvertTo-Json
$utf8 = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $dest 'manifest.json'), $json, $utf8)

$readme = @'
# Vendored copy of Xn's Forever Warlock Sim

**Read-only. Do not edit anything in this folder** - the next sync overwrites it.

These are data and engine files of Xn's Forever Warlock Sim (same owner as this project), copied here so this page runs
on its own. The sim project is the single source of truth: a spell value, talent or mechanic is changed there, then
copied over with

```bash
powershell -NoProfile -ExecutionPolicy Bypass -File tools/sync-sim.ps1
node tools/check-sim.mjs
```

`manifest.json` records which sim commit this copy is and the order the files are loaded in. `gearFiles` (the item list)
are only loaded when the gear of a log has to be turned into stats.
'@
[IO.File]::WriteAllText((Join-Path $dest 'README.md'), $readme.Replace("`r`n", "`n") + "`n", $utf8)

Write-Host "Synced $($all.Count) files from sim commit $commit ($subject)"
if ($dirty) { Write-Host 'NOTE: the sim has uncommitted changes in data/ or engine/ - the copy includes them.' }
if ($added.Count)   { Write-Host "  new:     $($added -join ', ')" }
if ($changed.Count) { Write-Host "  changed: $($changed -join ', ')" }
if ($removed.Count) { Write-Host "  removed: $($removed -join ', ')" }
if (-not ($added.Count + $changed.Count + $removed.Count)) { Write-Host '  nothing changed.' }
