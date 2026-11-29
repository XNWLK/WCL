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
