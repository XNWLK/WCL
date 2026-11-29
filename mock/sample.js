// The page's "Show an example": a made-up report (practice fights of the sim, invented names), answered in the browser.
// Nothing is sent anywhere.
//   import { sampleFetch, sampleLink } from '../mock/sample.js';
//   const api = makeApi({ token: 'example', fetchFn: sampleFetch, ... });   loadReport(api, sampleLink)
import { makeAnswer, unpackEvents } from './answer.js';

export const sampleLink = 'https://forever.warcraftlogs.com/reports/ExampLe123456789';
export const isSample = true;

let answer = null;
// Tests (node) hand the parsed sample.json over here; the page loads it itself.
export function setSampleData(o) {
  const events = unpackEvents(o.events);
  answer = Promise.resolve(makeAnswer({ [o.report.code]: { game: o.game, report: o.report, events } }));
}
function load() {
  if (!answer) {
    answer = fetch(new URL('./sample.json', import.meta.url)).then((r) => { if (!r.ok) throw new Error('The example could not be loaded.'); return r.json(); })
      .then((o) => makeAnswer({ [o.report.code]: { game: o.game, report: o.report, events: unpackEvents(o.events) } }));
    answer.catch(() => { answer = null; });
  }
  return answer;
}
export async function sampleFetch(url, init) {
  const f = await load();
  return f(url, init);
}
// The same as one call: { fetchFn, link } once the example is loaded.
export async function makeSample() {
  await load();
  return { fetchFn: sampleFetch, link: sampleLink };
}
