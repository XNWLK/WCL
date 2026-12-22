# Xn's WCL Analyzer

Paste a Warcraft Logs link (one boss fight or a whole raid) and see how a Warlock's fights went. Logs from WoW: Forever
are compared with [Xn's Forever Warlock Sim](https://xnwlk.github.io/WarlockSIM/); logs from other game versions show the
facts of the fight only, because their spells and talents are different.

Any whole raid report can also be turned into a raid log code for [XNRT](https://github.com/XNWLK/XNRT), Xn's raid addon,
so raids that were not logged in the game show in its History.

You sign in with Warcraft Logs on their own site (OAuth with PKCE). This page never sees your password, has no server and
keeps no secret. The sign-in stays in your browser.

Plain HTML and JavaScript, no build step.

- Try it locally: `node tools/serve.js`, then open http://localhost:4185/
- Checks: `node tools/check-all.mjs` (against a made-up Warcraft Logs, no account needed)

## Notice

A fan project, not affiliated with Blizzard Entertainment or Warcraft Logs. Provided as is.
`vendor/warlock-sim` is a read-only copy of the sim's data and engine.

Copyright © 2026 XNWLK. This project is free software under the GNU General Public License, version 3 (GPL-3.0): you may
use, change and share it, and a version you share must come under the same license, with its source code. The full text
is in [LICENSE](LICENSE). It comes without any warranty.

The license covers Xn's own work only. Blizzard's names and game data, and the item data gathered from Wowhead (in
`vendor/warlock-sim/data/`), are not covered by it.
