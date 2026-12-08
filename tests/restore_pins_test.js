#!/usr/bin/env node
/* ─── Reopening a program pins only the per-BT goals that were hand-set ─────────────────────────
 *
 *   RUN:  node tests/restore_pins_test.js
 *
 * Tawny, 2026-12-07 (Meraki "Packaged Goods"): "saved at 30% growth but it won't stay." Every saved
 * per-BT goal came back as a pin, so after one save Target, Growth and the slider moved nothing.
 * Runs the real calcModel + restorePins, and checks the save records which stores were pinned.
 */
'use strict';
const fs = require('fs');

let fail = 0;
const ok = (l, c) => c ? console.log('  ✓ ' + l) : (fail++, console.log('  ✗ ' + l));

const js = fs.readFileSync(__dirname + '/../spiff.js', 'utf8');
function grab(name) {
  const i = js.search(new RegExp('\\n\\s*(?:async\\s+)?function ' + name + '\\s*\\('));
  if (i < 0) throw new Error('missing ' + name);
  let d = 0;
  for (let k = js.indexOf('{', i); k < js.length; k++) {
    if (js[k] === '{') d++; else if (js[k] === '}') { d--; if (!d) return js.slice(i, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}
const make = new Function('calc', grab('calcModel') + grab('restorePins') + 'return { calcModel, restorePins };');

function open(saved, tgt) {
  const calc = { cost: 10, spiff: 25, model: 'flat', target: tgt.units,
    stores: saved.map(s => ({ store_id: s.id, name: s.id, baseline: s.base, bts: 6, perBtSet: s.perBt })) };
  const f = make(calc);
  f.restorePins(tgt);
  return { calc, f };
}

/* An older program nobody hand-tuned: the saved goals ARE the split, so nothing reopens pinned. */
let r = open([{ id: 'bend', base: 60, perBt: 13 }, { id: 'river-rd', base: 60, perBt: 13 }], { units: 156 });
ok('legacy program whose goals match the split reopens with nothing pinned',
   r.calc.stores.every(s => s.perBtSet == null));
ok('  …and shows the same numbers it was saved with',
   r.f.calcModel().plan.every(p => p.perBt === 13) && r.f.calcModel().goalUnits === 156);

/* Typing growth now moves it. */
r.calc.target = Math.round(120 * 1.3);
ok('  …so a new target moves every store', r.f.calcModel().goalUnits === 156);
r.calc.target = 240;
ok('  …(raising it raises the goal)', r.f.calcModel().goalUnits === 240);

/* An older program with ONE store tuned by hand: only that one stays pinned, at its number. */
r = open([{ id: 'bend', base: 60, perBt: 13 }, { id: 'river-rd', base: 60, perBt: 20 }], { units: 198 });
const pins = r.calc.stores.filter(s => s.perBtSet != null).map(s => s.store_id);
ok('legacy program: a store whose goal differs from the split stays pinned', pins.includes('river-rd'));
ok('  …at the number that was saved', r.calc.stores[1].perBtSet === 20);

/* A program saved since this fix: the list decides, even where a number happens to match the split. */
r = open([{ id: 'bend', base: 60, perBt: 13 }, { id: 'river-rd', base: 60, perBt: 13 }],
         { units: 156, pinned: ['bend'] });
ok('target_json.pinned pins exactly the listed stores',
   r.calc.stores[0].perBtSet === 13 && r.calc.stores[1].perBtSet == null);
r = open([{ id: 'bend', base: 60, perBt: 10 }, { id: 'river-rd', base: 60, perBt: 30 }],
         { units: 240, pinned: [] });
ok('an empty pinned list pins nothing', r.calc.stores.every(s => s.perBtSet == null));

/* The save writes the list, and leaves it off when nothing is pinned. Source-shaped: the payload
   builder reads screen state and cannot run here. */
ok('the save records which stores were pinned',
   /pinnedIds = m\.plan\.filter\(function \(s\) \{ return s\.pinned; \}\)/.test(js)
   && /pinnedIds\.length \? \{ pinned: pinnedIds \} : \{\}/.test(js));
ok('reopening a program runs restorePins', /restorePins\(mTgt\)/.test(js));

console.log(fail ? fail + ' FAILED' : 'all passed');
process.exit(fail ? 1 : 0);
