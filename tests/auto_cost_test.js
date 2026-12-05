/* ─── Cost per unit follows what counts (Tawny's bug, 2026-12-04) ───
 *
 * "I have added Meraki and Vibes as the brands for this Spiff with the categories that will count
 * and the cost per unit is not automatically filling in." Cost filled only on a specific product
 * pick, so a brand-wide program with extra brands and categories never priced, and Revenue Up
 * stayed empty. This RUNS the real averaging function lifted out of spiff.js:
 *   1. nothing picked = every product of the main brand
 *   2. extra brands are averaged in
 *   3. categories narrow every brand, by "contains" like the payout
 *   4. specific picks match by name; a closed-out catalog falls back to the picks' own costs
 *   5. products with no cost are skipped, and none priced says so (n = 0)
 * Plus source checks for browser event wiring, which cannot run here:
 *   6. adding/removing a brand or category, picking a brand, and clearing a pick re-fill the cost
 */
'use strict';
const fs = require('fs');
const path = require('path');
const G = require('./_gas');

let failed = 0;
function ok(name, cond, detail) {
  if (cond) console.log('  ✓ ' + name);
  else { failed++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}

const JS = fs.readFileSync(path.join(__dirname, '..', 'spiff.js'), 'utf8');
const avg = new Function(G.grab('averageUnitCost', JS) + '\nreturn averageUnitCost;')();

const MERAKI = [
  { b: 'Meraki Gardens', n: 'Meraki Blue Dream 3.5g', c: 'Flower', cost: 10 },
  { b: 'Meraki Gardens', n: 'Meraki OG Preroll', c: 'Pre-Roll', cost: 4 },
  { b: 'Meraki Gardens', n: 'Meraki Cart 1g', c: 'Vape', cost: 0 },          // no cost in Dutchie
];
const VIBES = [{ brand: 'Vibes', products: [
  { b: 'Vibes', n: 'Vibes Haze 3.5g', c: 'Flower', cost: 14 },
  { b: 'Vibes', n: 'Vibes Mini Preroll', c: 'Pre-Roll (Infused)', cost: 6 },
] }];

let r = avg(null, 'Meraki', MERAKI, [], []);
ok('1. nothing picked averages every priced product of the brand', r.cost === 7 && r.n === 2, JSON.stringify(r));

r = avg(null, 'Meraki', MERAKI, VIBES, []);
ok('2. an extra brand is averaged in', r.cost === 8.5 && r.n === 4, JSON.stringify(r));

r = avg(null, 'Meraki', MERAKI, VIBES, ['Pre-Roll']);
ok('3. a category narrows every brand, by "contains"', r.cost === 5 && r.n === 2, JSON.stringify(r));

r = avg(null, 'Meraki', MERAKI, VIBES, ['Flower', 'pre-roll']);
ok('3b. several categories, any case', r.cost === 8.5 && r.n === 4, JSON.stringify(r));

r = avg({ all: true, brand: 'Meraki' }, 'Meraki', MERAKI, VIBES, ['Flower']);
ok('3c. "All products" + category is the same as nothing picked', r.cost === 12 && r.n === 2, JSON.stringify(r));

r = avg({ all: false, picks: [{ match: 'blue dream', cost: 99 }] }, 'Meraki', MERAKI, [], []);
ok('4. a pick matches catalog products by name', r.cost === 10 && r.n === 1, JSON.stringify(r));

r = avg({ all: false, picks: [{ match: 'Gone Product', cost: 11, category: 'Flower' }] }, 'Meraki', [], [], []);
ok('4b. no catalog: falls back to the pick\'s own cost', r.cost === 11 && r.n === 1, JSON.stringify(r));

r = avg(null, 'Meraki', MERAKI, [], ['Vape']);
ok('5. nothing priced comes back n = 0, never a $0 cost to use', r.n === 0 && r.cost === 0, JSON.stringify(r));

// 6. Source checks: event wiring in the browser, not runnable here.
ok('6. adding/removing an extra brand re-fills the cost', /function alsoChanged\(\)[\s\S]{0,200}refreshAutoCost\(\)/.test(JS));
ok('6b. adding/removing a category re-fills the cost', /function catsChanged\(\)[\s\S]{0,200}refreshAutoCost\(\)/.test(JS));
ok('6c. picking a brand re-fills the cost', /onVendorPicked: function \(\) \{ refreshAutoCost\(\); \}/.test(JS)
   && /cfg\.onVendorPicked\(name\)/.test(JS));
ok('6e. an open program saved at $0 prices itself on open', /if \(!\(Number\(calc\.cost\) > 0\)\) refreshAutoCost\(\);/.test(JS));
ok('6d. the refresh never runs on a closed program', /async function refreshAutoCost\(\) \{\s*if \(calc\.locked/.test(JS));

if (failed) { console.log(failed + ' FAILED'); process.exit(1); }
console.log('all passed');
