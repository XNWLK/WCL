// The page's small, folded "For XNRT" line (mostly for Xn himself): the whole report as a raid log code for XNRT, Xn's raid addon. Built of text nodes only.
// xnrtPanel({rep, make}) -> element; make(onProgress) -> Promise<{code, notes, size}> loads and converts (main.js).
import { el, num } from './ui.js';
import { requestsFor } from './xnrt.js';

const hint = (text) => el('p', { className: 'hint' }, text);

export function xnrtPanel(o) {
  const rep = o.rep, root = el('details', { className: 'xnrt-fold' }), body = el('div', { className: 'xnrt-body' });
  const bosses = rep.fights.filter((f) => f.encounterID > 0), kills = bosses.filter((f) => f.kill).length;
  const inFights = new Set(rep.fights.flatMap((f) => f.players));
  const players = [...rep.actors.values()].filter((a) => a.type === 'Player' && inFights.has(a.id)).length;
  root.append(el('summary', { id: 'xnrtTitle' }, 'XNRT raid log code'), body);
  if (!bosses.length) {
    body.append(hint('This report has no boss fight, so there is no raid log to make for XNRT.'));
    return root;
  }
  body.append(hint('Makes this whole report a raid log for XNRT, so it shows in XNRT\'s History: ' + bosses.length +
    (bosses.length === 1 ? ' boss attempt' : ' boss attempts') + ' (' + kills + (kills === 1 ? ' kill' : ' kills') + '), ' + players +
    (players === 1 ? ' player' : ' players') + '. Loot is not in combat logs, so the log has none. Costs ' + requestsFor(rep) +
    ' more requests to Warcraft Logs.'));
  const go = el('button', { type: 'button' }, 'Make the code');
  const out = el('div', { className: 'xnrt-out', ariaLive: 'polite' });
  body.append(el('div', { className: 'actions' }, go), out);
  go.addEventListener('click', async function () {
    go.disabled = true;
    out.replaceChildren(el('p', { className: 'hint' }, 'Loading the numbers…'));
    let made;
    try {
      made = await o.make(function (p) {
        if (p && p.total > 0) out.firstChild.textContent = 'Loading the numbers… ' + Math.min(p.done, p.total) + ' of ' + p.total + ' requests';
      });
    } catch (e) {
      out.replaceChildren(el('p', { className: 'bad' }, (e && e.message) || 'That did not work. Try again.'));
      go.disabled = false;
      return;
    }
    if (!made) { go.disabled = false; out.replaceChildren(); return; }
    show(made);
    go.textContent = 'Make it again';
    go.disabled = false;
  });

  function show(made) {
    const n = made.notes, area = el('textarea', { readOnly: true, rows: 4, value: made.code, ariaLabel: 'The raid log code', spellcheck: false, className: 'xnrt-code' });
    const copied = el('span', { className: 'xnrt-copied', role: 'status' });
    const copy = el('button', { type: 'button' }, 'Copy');
    copy.addEventListener('click', async function () {
      copied.textContent = ''; copied.className = 'xnrt-copied';
      try { await navigator.clipboard.writeText(made.code); copied.textContent = 'Copied.'; return; } catch (e) { /* by hand */ }
      area.focus(); area.select();
      copied.className = 'hint'; copied.textContent = 'The browser did not allow copying. The code is selected: press Ctrl+C.';
    });
    area.addEventListener('focus', function () { area.select(); });
    const parts = [el('p', null, n.attempts + (n.attempts === 1 ? ' boss attempt' : ' boss attempts') + ' of ' + n.bosses + (n.bosses === 1 ? ' boss' : ' bosses') + ', ' + n.kills +
      (n.kills === 1 ? ' kill' : ' kills') + ', ' + n.players + (n.players === 1 ? ' player' : ' players') + '. The code is ' + num(made.size) + ' letters long.'),
      area, el('div', { className: 'actions' }, copy, copied),
      el('p', { className: 'xnrt-how' }, 'In the game: type /xnrt, open the History tab, click "Import a log code...", paste the code (Ctrl+V) and click Import. Then pick its team in the Raid tab ("Team: none").')];
    if (n.firstOnly.length) {
      parts.push(el('p', { className: 'notice' }, 'Warcraft Logs gave only a first name for ' + n.firstOnly.length + (n.firstOnly.length === 1 ? ' player' : ' players') + ' (' +
        n.firstOnly.slice(0, 8).join(', ') + (n.firstOnly.length > 8 ? ', …' : '') + '). XNRT\'s own logs use first name and surname, so History may show them twice.'));
    }
    if (n.noNumbers) parts.push(el('p', { className: 'notice' }, 'Warcraft Logs sent no numbers for ' + n.noNumbers + ' boss attempts; they are in the log without damage and healing.'));
    out.replaceChildren(...parts);
  }
  return root;
}
