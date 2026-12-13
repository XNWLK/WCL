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
© 2026 XNWLK, all rights reserved. `vendor/warlock-sim` is a read-only copy of the sim's data and engine.
