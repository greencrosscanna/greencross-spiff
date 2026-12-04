/* ─── The Marketing section of a SPIFF program (SPIFF 2.0, phase 1) ──────────────────────────────
 *
 * What a vendor signed up for, and the dated tasks that follow from it. Ported from Mike and Tawny's
 * Green Cross 360 planner; the plan is docs/plans/marketing-section.md.
 *
 * THE RECORD HOLDS ONLY WHAT A PERSON DECIDED: what is picked, for which stores, the details typed,
 * what is done, and any date moved by hand. Tasks, due dates, overdue flags and compliance notes are
 * computed here on every read and never stored, so moving a program's window moves every date with
 * it. The engine's normalizeMarketing_ enforces that on the way to the sheet.
 *
 * THE SWITCH. Merging puts screens live, so everything this file draws shows only to the users in
 * PREVIEW_USERS until VISIBLE_TO_EVERYONE is flipped. It is a curtain and not a lock: the engine's
 * edit-role check is what protects a save.
 *
 * NOTHING HERE TOUCHES PAY. The incentive item reads the program's own payout and writes nothing, and
 * sales results are SPIFF's own measurements rather than anything typed in this section.
 */
(function (root) {
  'use strict';

  var VISIBLE_TO_EVERYONE = false;
  /* Sign-in names as GX Core's roster holds them (app_roster for spiff, checked 2026-11-02). Mike
     runs every blast cycle from the Tasks view, Tawny sets the deals. `gx-dev` is the read-only dev
     viewer gxdevlogin.sh mints (Sky, 2026-11-06), so a session can check this section signed in. It
     is role viewer: every save is refused by the engine, so it can look and never change anything. */
  var PREVIEW_USERS = ['sky', 'mike', 'tawny', 'gx-dev'];

  function isVisible(session) {
    if (VISIBLE_TO_EVERYONE) return !!session;
    return !!session && PREVIEW_USERS.indexOf(String(session.user || '').toLowerCase()) >= 0;
  }

  var OWNERS = { INV: 'Tawny', DIR: 'Mike', SKY: 'Sky', MGR: 'Managers', VEN: 'Vendor' };
  /* Who a task can be handed to (Sky, 2026-11-02: these three only), and the owner code each one
     shows as. The engine's MKT_PEOPLE_ holds their addresses and the same three names. */
  var PEOPLE = { tawny: 'INV', mike: 'DIR', sky: 'SKY' };

  var SECTIONS = [
    ['cust', 'Customers', 'What customers experience'],
    ['emp', 'Employees', 'Budtenders learn, wear and win'],
    ['mkt', 'Marketing', 'Email, text, social, online'],
    ['store', 'In-Store', 'What customers see walking in']
  ];

  /* A task is [id, owner, text, anchor, offset days, flags]. Anchor 's' counts from the start of the
     window and 'e' from its end. `each` fans out one task per store. `on` names the item's date
     field: once somebody types that date, the task follows it. `unless` [field, value] drops the
     task while that detail holds that value. On an item marked `blast`, every 's' task counts back
     from the item's typed send date instead of the window's start. `vendor` marks a task only a
     vendor program has, which a holiday send leaves out.

     THE IDS ARE THE STORED KEY. done and due are keyed on them, so a task can be reworded or moved
     around this list freely, but renaming an id orphans every tick already made against it. */
  var CORE = [
    ['core.menu', 'INV', 'Marketing menu filled in with the rep', 's', -21],
    ['core.plan', 'INV', 'Send the vendor plan to the rep', 's', -7],
    ['core.managers', 'DIR', 'Send managers the summary for this vendor', 's', -7],
    /* 360 schedule fixes (Sky, 2026-11-05). Stock for the lift is ordered two weeks out and checked
       on the Monday of the last week (e -6; on a one-week window that is launch day, which is fine).
       The go / no-go is the Friday L10 before launch. Close-out lands on the L10 after the end:
       notes Thursday (e +4), results shared Friday (e +5). No deadline falls on a Sunday. */
    ['core.stock', 'INV', 'Order stock for the expected lift', 's', -14, { vendor: 1 }],
    ['core.gonogo', 'SKY', 'Go / no-go at the Friday L10: proofs approved, goods in stores, vendor days confirmed, training sent. Any "no" slips the launch or cuts the item (backup: Tawny)', 's', -3],
    ['core.midcheck', 'INV', 'Mid-window check: stock levels and staff leaderboard', 'e', -6, { vendor: 1 }],
    ['core.wrapup', 'DIR', 'Wrap-up notes on what ran, ready for the Friday L10', 'e', 4],
    ['core.results', 'INV', 'Share results with vendor after the Friday L10 postmortem; talk next cycle', 'e', 5]
  ];

  /* The blast cycle (Sky, 2026-11-02; deal moved 2026-11-05). Send day is a Monday: the deal is
     locked two weeks out, when its terms are set, final details go to Mike the Wednesday before,
     copy and the Dutchie draft are ready Thursday, Sky approves the proofs at the Friday L10.
     These come once per program when an email or a text blast is picked, never twice for both, and
     count back from the earliest typed send date, else the window's start. */
  var BLAST = [
    ['blast.deal', 'INV', 'Deal and timeline set with the vendor, locked', 's', -14],
    ['blast.handoff', 'INV', 'Final offer details and assets handed to Mike', 's', -5],
    ['blast.copy', 'DIR', 'Copy and Dutchie draft ready (with Sky and Claude)', 's', -4]
  ];

  /* f is [type, key, label, options]. c is the Oregon compliance note shown on the item's card. */
  var ITEMS = {
    edu: { t: 'Budtender education', s: 'Training video and/or visit, plus samples', sec: 'emp',
      f: [['sel', 'format', 'Training format', ['Training video (recommended)', 'In person', 'Video plus in person']],
          ['date', 'date', 'In-person date']],
      c: 'Confirm how samples are handled and documented. Training content makes no health or medical claims.',
      k: [['edu.video', 'DIR', 'Collect training video and talking points from vendor', 's', -14],
          ['edu.samples', 'INV', 'Receive product samples (medical and non-medical)', 's', -10],
          ['edu.send', 'DIR', 'Send education materials to store managers', 's', -7],
          ['edu.train', 'MGR', 'Budtenders complete the training', 's', -2, { each: 1 }]] },
    shirts: { t: 'Staff swag (shirts / hats)', s: 'Staff wear the brand for the window', sec: 'emp',
      f: [['text', 'items', 'Items and sizes']],
      c: 'Branded apparel only. No health claims, nothing that appeals to minors.',
      k: [['shirts.receive', 'INV', 'Receive shirts / hats from vendor', 's', -10],
          ['shirts.send', 'INV', 'Distribute apparel to stores', 's', -5],
          ['shirts.wear', 'MGR', 'Staff wearing brand for the window', 's', 0, { each: 1 }]] },
    incentive: { t: 'Budtender incentive (SPIFF)', s: 'The payout set on this program', sec: 'emp', lock: 1,
      f: [],
      c: 'Confirm the incentive structure is within OLCC rules before staff hear about it.',
      k: [['incentive.terms', 'INV', 'Confirm incentive terms and store goals in writing', 's', -14],
          ['incentive.relay', 'DIR', 'Relay incentive details to managers and staff', 's', -7],
          ['incentive.cards', 'DIR', 'Order gift cards for payday', 'e', 1]] },
    prizes: { t: 'Other employee prizes', s: 'An extra prize beyond the SPIFF', sec: 'emp',
      f: [['text', 'prize', 'Prize and how it is won']],
      c: 'Prizes are not cannabis.',
      k: [['prizes.confirm', 'INV', 'Confirm the extra prize with vendor', 's', -14],
          ['prizes.award', 'INV', 'Announce winner and present the prize', 'e', 2]] },
    /* Sky approves all customer copy, so the proof tasks are Mike's to send and tick once Sky has
       approved at the Friday L10; there is no separate Sky task. A blank "who makes the creative"
       keeps the creative task, which is how every plan saved before the field read. */
    email: { t: 'Email blast', s: 'One send to our list', sec: 'mkt', blast: 1,
      f: [['sel', 'maker', 'Who makes the creative', ['We do', 'Vendor supplies']],
          ['date', 'date', 'Send date']],
      c: 'Review copy and offer before sending. Prohibited under Oregon rules: BOGO, tiered spend thresholds, tied discounts, cannabis gift-with-purchase.',
      k: [['email.creative', 'DIR', 'Receive email creative and offer from vendor', 's', -14, { unless: ['maker', 'We do'], vendor: 1 }],
          ['email.review', 'DIR', 'Send email proof to Sky Thursday; tick when Sky approves at the Friday L10 (backup: Tawny)', 's', -3],
          ['email.send', 'DIR', 'Send at 11 AM. Before then, confirm Dutchie\'s Campaigns list shows it Scheduled, not Draft. After, check emails sent vs planned', 's', 0, { on: 'date' }],
          ['email.stats', 'DIR', 'Record opens and clicks', 'e', 3]] },
    sms: { t: 'Text blast', s: 'One SMS send', sec: 'mkt', blast: 1,
      f: [['sel', 'cost', 'Cost model', ['Vendor credit', 'Vendor pays per text', 'We cover it']],
          ['date', 'date', 'Send date']],
      c: 'Review copy, offer and opt-in / opt-out wording. Same Oregon offer rules as email.',
      k: [['sms.cost', 'INV', 'Agree on cost model and vendor credit', 's', -14, { vendor: 1 }],
          ['sms.approve', 'DIR', 'Send text proof to Sky Thursday; tick when Sky approves at the Friday L10 (backup: Tawny)', 's', -3],
          /* Scheduled-not-Draft check on both sends (Nov 27 L10: the Thanksgiving text sat in Draft). */
          ['sms.send', 'DIR', 'Send at 11 AM. Before then, confirm Dutchie\'s Campaigns list shows it Scheduled, not Draft', 's', 0, { on: 'date' }]] },
    social: { t: 'Social media', s: 'Posts on our accounts', sec: 'mkt',
      f: [['sel', 'maker', 'Who makes the posts', ['We do', 'Vendor supplies', 'Both']]],
      list: { kind: 'date', label: 'Post dates', add: '+ Add a post date' },
      c: 'No health claims, nothing that appeals to minors, and each platform’s cannabis rules.',
      k: [['social.media', 'DIR', 'Receive vendor media, handles and tags', 's', -10],
          ['social.draft', 'DIR', 'Draft posts and get vendor approval', 's', -5],
          ['social.publish', 'DIR', 'Publish posts', 's', 0, { byDate: 1 }],
          ['social.links', 'DIR', 'Tag vendor in posts', 'e', 2]] },
    ecom: { t: 'Online menu feature', s: 'Featured placement on the online menu', sec: 'mkt',
      f: [],
      c: 'Review the placement and any offer shown with it.',
      k: [['ecom.set', 'INV', 'Set featured placement on the online menu', 's', -2],
          ['ecom.remove', 'INV', 'Remove featured placement', 'e', 1]] },
    /* The website's deals page (Sky, 2026-11-02): the two-week FEATURED deal at the top of
       greencrosscanna.com/deals. Everything typed here is PUBLIC customer copy. The engine publishes
       the card on its own, but only once Sky, Mike or Tawny has ticked web.approve, and anyone else
       changing the copy afterwards un-ticks it (wixSignDelta_). The vendor-day deal wording is NOT
       here any more (Sky, 2026-11-06): it is typed in the Vendor day section with its own approval.
       f[4] is a placeholder. The image must meet the Featured image spec (FEATURED_SPEC). */
    web: { t: 'Deals page (website)', s: 'The two-week featured deal on greencrosscanna.com/deals', sec: 'mkt', web: 1,
      f: [['text', 'headline', 'Headline', null, 'e.g. Grön Pearls week'],
          ['url', 'image', 'Featured image', null, 'https://drive.google.com/file/d/…'],
          ['text', 'alt', 'Image description (fills itself from the headline)', null, 'What the image shows, for screen readers'],
          ['text', 'note', 'Vendor days note', null, 'e.g. 30% off all Grön, in store, at the listed store and time only.'],
          ['text', 'fine', 'Fine print (optional)']],
      list: { kind: 'text', label: 'Offer lines (start each with its price)', add: '+ Add an offer line', ph: 'e.g. $4 off Pearls 10-packs, Tuesday Nov 3' },
      c: 'Public ad copy. Same Oregon offer rules as email; no health claims, nothing that appeals to minors.',
      k: [['web.copy', 'INV', 'Write the deals page copy, offer lines and image', 's', -5],
          ['web.approve', 'SKY', 'Approve the deals page copy (it publishes to the website on approval)', 's', -3]] },
    /* Several days, each at one store (or every store), are kept in the plan's own `vdays` list rather
       than in `d`. A plan saved before that holds one day as d.vday {date, time}; vdaysOf reads it.
       The days go on the deals page as soon as they are entered (Sky, 2026-11-06). Their deal wording,
       d.vday {deal, offer}, is customer copy: it shows on them only once vday.approve is ticked by Sky,
       Mike or Tawny (the engine signs it and un-ticks it on anyone else's change). */
    vday: { t: 'Vendor day', s: 'Rep in store, best 4–7 PM', sec: 'cust', days: 1,
      f: [['text', 'deal', 'Vendor day deal', null, 'e.g. 30% OFF'],
          ['text', 'offer', 'Vendor day offer details', null, 'e.g. all Grön, in store, this store and time only']],
      c: 'Review the vendor’s planned games and discounts before the day. Same Oregon offer rules.',
      k: [['vday.slots', 'INV', 'Set vendor day dates and slots per store', 's', -14],
          ['vday.confirm', 'INV', 'Confirm rep, dates and times with vendor', 's', -10],
          ['vday.relay', 'DIR', 'Relay schedule to managers', 's', -7],
          ['vday.held', 'MGR', 'Vendor day held', 's', 0, { each: 1, vdays: 1 }],
          ['vday.photos', 'DIR', 'Collect photos and video', 'e', 3]] },
    /* A discount on the shelf price that the vendor pays for (Sky, 2026-11-05). The credit owed is
       logged after close so it can be claimed against the next buy. */
    promo: { t: 'Customer deal (vendor-funded)', s: 'A discount the vendor pays for', sec: 'cust',
      f: [['text', 'deal', 'The deal', null, 'e.g. $3 off for two weeks'],
          ['sel', 'funding', 'How the vendor funds it', ['Vendor credit', 'Vendor invoice', 'Split']]],
      c: 'Same Oregon offer rules as email: no BOGO, no tiered spend thresholds, no tied discounts, no cannabis gift-with-purchase.',
      k: [['promo.terms', 'INV', 'Agree the customer deal and how the vendor funds it', 's', -14, { vendor: 1 }],
          ['promo.build', 'DIR', 'Build the discount in Dutchie; ring a test sale', 's', -3, { vendor: 1 }],
          ['promo.remove', 'DIR', 'Turn the discount off in Dutchie', 'e', 1, { vendor: 1 }],
          ['promo.credit', 'INV', 'Log the vendor credit owed for the discount', 'e', 3, { vendor: 1 }]] },
    raffle: { t: 'Customer raffle', s: 'Entries in store, one winner', sec: 'cust',
      f: [['text', 'prize', 'Prize'], ['date', 'date', 'Draw date']],
      c: 'Entry is not tied to a purchase and the prize is not cannabis.',
      k: [['raffle.rules', 'INV', 'Confirm raffle rules are OLCC-compliant', 's', -10],
          ['raffle.prize', 'INV', 'Receive the raffle prize', 's', -7],
          ['raffle.run', 'MGR', 'Run raffle and collect entries', 's', 0, { each: 1 }],
          ['raffle.draw', 'DIR', 'Draw winner and tell the vendor', 'e', 2, { on: 'date' }]] },
    swag: { t: 'Customer swag', s: 'Giveaways at the counter', sec: 'cust',
      f: [['text', 'items', 'Items and quantity']],
      c: 'Swag must not be cannabis, and nothing that appeals to minors.',
      k: [['swag.receive', 'INV', 'Receive customer swag; count it', 's', -10],
          ['swag.send', 'INV', 'Distribute swag to stores', 's', -5],
          ['swag.report', 'MGR', 'Report swag remaining', 'e', 1, { each: 1 }]] },
    case: { t: 'Featured case', s: 'Case / shelf placement', sec: 'store',
      f: [],
      /* Placements are a list (Sky, 2026-11-03): Featured Case, Daily Buzz, or anything typed. Each one
         gets its own set / back-to-normal tick per store (see tasksOf). A placement with no store ticked
         runs at every store on the plan. */
      list: { kind: 'stores', label: 'Placements', add: '+ Add another placement', ph: 'e.g. Featured Case, Daily Buzz, or what goes where',
              presets: ['Featured Case', 'Daily Buzz'] },
      c: 'Shelf talkers: no health claims, nothing that appeals to minors.',
      k: [['case.space', 'INV', 'Confirm case space for each store', 's', -10],
          ['case.set', 'MGR', 'Featured placement set', 's', -2, { each: 1, rowStores: 1 }],
          ['case.reset', 'MGR', 'Case back to normal', 'e', 1, { each: 1, rowStores: 1 }]] },
    signage: { t: 'Signage & readerboard', s: 'Clings, flags, readerboard', sec: 'store',
      f: [],
      list: { kind: 'text', label: 'Signs', add: '+ Add a sign', ph: 'e.g. Window cling, readerboard copy' },
      c: 'Review signs before they go up.',
      k: [['signage.receive', 'INV', 'Receive printed signage', 's', -7],
          ['signage.approve', 'DIR', 'Approve readerboard copy', 's', -5],
          ['signage.up', 'MGR', 'Signage up', 's', 0, { each: 1 }],
          ['signage.down', 'MGR', 'Signage down', 'e', 1, { each: 1 }]] },
    led: { t: 'LED sign board', s: 'Brand content on the LED', sec: 'store',
      f: [],
      c: 'Review LED content before it runs.',
      k: [['led.art', 'DIR', 'Receive and approve LED artwork', 's', -10],
          ['led.load', 'MGR', 'Load brand content', 's', -2, { each: 1 }],
          ['led.remove', 'MGR', 'Remove brand content', 'e', 1, { each: 1 }]] },
    counter: { t: 'Countertop ads', s: 'Checkout / daily buzz ads', sec: 'store',
      f: [],
      c: 'Review checkout ads.',
      k: [['counter.art', 'DIR', 'Receive and approve ad artwork', 's', -10],
          ['counter.place', 'DIR', 'Place countertop ads', 's', -2]] },
    bags: { t: 'Branded exit bags', s: 'Vendor-supplied bags', sec: 'store',
      f: [],
      c: 'Same read for bag artwork.',
      k: [['bags.receive', 'INV', 'Receive bags; count them', 's', -10],
          ['bags.report', 'MGR', 'Report bags remaining', 'e', 1, { each: 1 }]] }
  };

  /* ── Dates are TEXT, counted in whole days. UTC arithmetic only so a clock change cannot move one. */
  /* A real day is this century. A year typed half-way (0002-11-09, saved before v2.029 held the box)
     is not a date: Date.UTC reads years 0-99 as 1900-1999, so it showed as "45302 days late"
     (Mike, 2026-11-20, Freshy). Read as no date, it falls back to the plan's own date. */
  var ISO = /^20\d{2}-\d{2}-\d{2}$/;
  function toUtc(s) { var a = String(s).split('-'); return Date.UTC(+a[0], +a[1] - 1, +a[2]); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function addDays(s, n) {
    if (!ISO.test(String(s || ''))) return '';
    var d = new Date(toUtc(s) + n * 864e5);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function daysBetween(a, b) { return Math.round((toUtc(b) - toUtc(a)) / 864e5); }
  function niceDate(s) {
    if (!ISO.test(String(s || ''))) return '';
    return new Date(toUtc(s)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  }

  /* ── Reading a program ───────────────────────────────────────────────────────────────────────── */
  function planOf(p) {
    var m = (p && p.marketing_json) || {};
    return { stores: m.stores || null, sel: m.sel || {}, skip: m.skip || {}, d: m.d || {},
             done: m.done || {}, due: m.due || {}, events: m.events || [], vdays: m.vdays || [],
             rows: m.rows || {}, own: m.own || {}, notes: m.notes || '' };
  }

  /* An item's own list (post dates, signs, cases), as [{date?, text?, stores?}]. */
  function rowsOf(p, item) {
    var l = planOf(p).rows[item];
    return Array.isArray(l) ? l.map(function (r) {
      return { date: r.date || '', text: r.text || '', stores: Array.isArray(r.stores) ? r.stores.slice() : [] };
    }) : [];
  }

  /* The vendor days, as [{store, date, time}]. An empty store means every store on the plan. */
  function vdaysOf(p) {
    var plan = planOf(p);
    if (plan.vdays.length) return plan.vdays.map(function (v) { return { store: v.store || '', date: v.date || '', time: v.time || '' }; });
    var old = plan.d.vday || {};
    return old.date || old.time ? [{ store: '', date: old.date || '', time: old.time || '' }] : [];
  }
  /* A program nobody has planned stays out of every count. Every program has core tasks on paper, so
     without this the 25 closed records and any program already running would all read as overdue
     for marketing nobody ever signed up for. */
  function hasPlan(p) {
    var m = p && p.marketing_json;
    if (!m) return false;
    /* A vendor files link alone is not a plan: every new program gets one automatically. */
    return Object.keys(m).some(function (k) {
      if (k === 'v') return false;
      if (k === 'd') return Object.keys(m.d || {}).some(function (i) { return i !== 'files'; });
      var x = m[k];
      return Array.isArray(x) ? x.length > 0 : x && typeof x === 'object' ? Object.keys(x).length > 0 : !!x;
    });
  }

  function isOn(p, id) {
    if (ITEMS[id] && ITEMS[id].lock) return true;
    return !!planOf(p).sel[id];
  }
  function pickedItems(p) {
    return Object.keys(ITEMS).filter(function (id) { return !ITEMS[id].lock && isOn(p, id); });
  }

  /* Where marketing runs: the program's own stores, else every store. There is no item-level picker
     (removed v2.000); a per-store task or vendor day with no store of its own runs at these. */
  function storesOf(p, opts) {
    if (p && p.stores_json && p.stores_json.length) return p.stores_json.slice();
    return ((opts && opts.stores) || []).slice();
  }

  /* Every task as one row per store, so done state and date overrides have one key each:
     `task_id`, or `task_id@store_id` for a task each store does on its own. A date moved by hand
     wins, then the item's own typed date, then the window. */
  function tasksOf(p, opts) {
    var plan = planOf(p), stores = storesOf(p, opts), out = [];
    function sendDay(itemId) {
      var day = (plan.d[itemId] || {}).date;
      return ISO.test(String(day || '')) ? day : '';
    }
    function push(itemId, row, from) {
      var flags = row[5] || {};
      if (flags.unless && itemId && (plan.d[itemId] || {})[flags.unless[0]] === flags.unless[1]) return;
      if (flags.vendor && p.holiday) return;
      var start = from || (itemId && ITEMS[itemId].blast && sendDay(itemId)) || p.start_date;
      var anchor = row[3] === 's' ? start : p.end_date;
      var typed = flags.on && itemId && plan.d[itemId] ? plan.d[itemId][flags.on] : '';
      var planned = ISO.test(String(typed || '')) ? typed : addDays(anchor, row[4]);
      /* A reassignment is per task, for every store and date it fans out to. */
      var person = PEOPLE[plan.own[row[0]]] ? plan.own[row[0]] : '';
      var own = person ? PEOPLE[person] : row[1];
      function emit(store, key, day, on, label, place) {
        var moved = plan.due[key] || plan.due[row[0]] || '';
        out.push({ key: key, id: row[0], item: itemId, own: own, owner: OWNERS[own] || own, defOwn: row[1], assigned: person,
                   text: label ? row[2] + ' – ' + label : row[2], place: label ? place : -1,
                   store: store, each: !!flags.each || !!(flags.byDate && day), due: moved || on,
                   planned: on, moved: !!moved, done: plan.done[key] || null, day: day || '' });
      }
      /* One "held" row per vendor day per store, due on that day. A second day at the same store gets
         `.2` on its key so each has its own tick. With no dated day yet, every store waits on the window. */
      var days = flags.vdays ? vdaysOf(p).filter(function (v) { return ISO.test(String(v.date || '')); }) : [];
      if (days.length) {
        var seen = {};
        /* List order, not date order: changing a date must not hand one day's tick to another. */
        days.forEach(function (v) {
          (v.store ? [v.store] : stores).forEach(function (store) {
            seen[store] = (seen[store] || 0) + 1;
            emit(store, row[0] + '@' + store + (seen[store] > 1 ? '.' + seen[store] : ''), v.date, v.date);
          });
        });
        return;
      }
      /* One tick per post date, keyed on the date so removing one never moves another's tick. */
      var dates = flags.byDate ? rowsOf(p, itemId).map(function (r) { return r.date; })
        .filter(function (d, i, a) { return ISO.test(d) && a.indexOf(d) === i; }).sort() : [];
      if (dates.length) {
        dates.forEach(function (d) { emit(null, row[0] + '@' + d, d, d); });
        return;
      }
      /* Featured case: one tick per placement per store. A placement naming stores runs only there;
         one naming none runs at every store on the plan. Keys count in LIST order per store, the way
         vendor days do: the first placement at a store keeps the plain `task@store` key (so ticks from
         before placements were a list still hold), a second gets `.2`. Editing a label never moves one. */
      var where = stores;
      if (flags.rowStores) {
        var list = rowsOf(p, itemId), live = [];
        list.forEach(function (r, i) { if (r.text || r.stores.length) live.push(r); });
        if (live.length) {
          var seenP = {};
          live.forEach(function (r, pi) {
            (r.stores.length ? r.stores : stores).forEach(function (store) {
              seenP[store] = (seenP[store] || 0) + 1;
              emit(store, row[0] + '@' + store + (seenP[store] > 1 ? '.' + seenP[store] : ''), '', planned, r.text, pi);
            });
          });
          return;
        }
      }
      (flags.each ? where : [null]).forEach(function (store) {
        emit(store, store ? row[0] + '@' + store : row[0], '', planned);
      });
    }
    /* A holiday send is the blast cycle alone: no program tasks, no incentive, nothing vendor-only. */
    if (!p.holiday) CORE.forEach(function (row) { push(null, row); });
    var blasts = Object.keys(ITEMS).filter(function (id) { return ITEMS[id].blast && isOn(p, id); });
    if (blasts.length) {
      var first = blasts.map(sendDay).filter(Boolean).sort()[0] || '';
      BLAST.forEach(function (row) { push(null, row, first); });
    }
    Object.keys(ITEMS).forEach(function (id) {
      if (p.holiday && !ITEMS[id].blast) return;
      if (isOn(p, id)) ITEMS[id].k.forEach(function (row) { push(id, row); });
    });
    return out;
  }

  /* One line per task, however many stores it fans out to. A task is late if ANY store is late, and
     counts once: six stores missing "Signage up" is one thing to chase, not six. */
  function groupTasks(tasks) {
    var by = {}, order = [];
    tasks.forEach(function (t) {
      /* A placement is its own line ("Featured placement set – Daily Buzz"), so group on it too. */
      var gk = t.place >= 0 ? t.id + '#' + t.place : t.id;
      var g = by[gk];
      if (!g) {
        g = by[gk] = { id: t.id, item: t.item, own: t.own, owner: t.owner, defOwn: t.defOwn, assigned: t.assigned, text: t.text, each: t.each,
                         rows: [], open: 0, due: '', moved: false, key: t.key };
        order.push(g);
      }
      g.rows.push(t);
      if (!t.done) g.open++;
      if (t.moved) g.moved = true;
    });
    order.forEach(function (g) {
      var dates = g.rows.filter(function (r) { return !g.open || !r.done; })
        .map(function (r) { return r.due; }).filter(Boolean).sort();
      g.due = dates[0] || '';
    });
    return order.sort(function (a, b) {
      if (a.due === b.due) return 0;
      if (!a.due) return 1;
      if (!b.due) return -1;
      return a.due < b.due ? -1 : 1;
    });
  }

  function phaseOf(g, p) {
    if (!g.due || !p.start_date || !p.end_date) return 'undated';
    if (g.due < p.start_date) return 'before';
    return g.due > p.end_date ? 'after' : 'during';
  }

  function lateOf(p, today, opts) {
    return groupTasks(tasksOf(p, opts)).filter(function (g) { return g.open && g.due && g.due < today; });
  }
  function nextOf(p, today, opts) {
    return groupTasks(tasksOf(p, opts)).filter(function (g) { return g.open && g.due >= today; })[0] || null;
  }
  function overdueTotal(programs, today, opts) {
    return (programs || []).reduce(function (n, p) {
      return n + (hasPlan(p) ? lateOf(p, today, opts).length : 0);
    }, 0);
  }

  /* The incentive follows the program. Nothing is typed, so there is no second copy of a payout. */
  function incentiveLine(p) {
    var pay = (p && p.payout_json) || {};
    var model = pay.model || (p && p.payout_type) || 'flat';
    var amount = Number(pay.amount != null ? pay.amount : pay.per_unit);
    if (!amount) return 'Set the payout in the Calculator above.';
    var money = '$' + amount.toLocaleString('en-US');
    return model === 'per_unit' ? money + ' per unit sold' : 'Flat ' + money + ' per budtender who hits their goal';
  }

  /* ── The Dutchie campaign name (Sky, 2026-11-05; SOP claude/sops/dutchie-campaign-naming.md) ────
     `YYYY-MM-DD | TYPE | Who | Hook [stores] [SMS]`, so a blast can be found in Dutchie later instead
     of reading "One-time blast 11/09/2026 11 AM". Tawny types the hook when she locks the deal
     (blast.deal); Mike copies the name on blast.copy and pastes it into Dutchie's Campaign name.
     There is deliberately NO Dutchie integration: Dutchie has no API the app can use without storing
     Sky's login.

     COMPUTED ON EVERY READ from the send date, stores, channels and hook, so it cannot go stale. Only
     the hook is stored, as d.blast.hook. The date is the earliest typed send date (what the blast
     tasks count back from), else the window's start. Dates are text throughout and never pass through
     a Date, so there is no toISOString day shift. Store labels are GX Core's display names via
     ctx.storeName; with no store list the stores tag is left off rather than guessed. */
  var HOOK_MAX = 40;
  function nameBit(s) {
    return String(s == null ? '' : s).replace(/[‒-―]/g, '-').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
  }
  function blastName(p, ctx) {
    var blasts = Object.keys(ITEMS).filter(function (id) { return ITEMS[id].blast && isOn(p, id); });
    if (!blasts.length) return null;
    var plan = planOf(p);
    var sends = blasts.map(function (id) { var d = (plan.d[id] || {}).date; return ISO.test(String(d || '')) ? d : ''; })
      .filter(Boolean).sort();
    var date = sends[0] || (ISO.test(String(p.start_date || '')) ? p.start_date : '');
    var hook = nameBit((plan.d.blast || {}).hook).slice(0, HOOK_MAX).trim();
    var tags = [];
    var all = ((ctx && ctx.stores) || []).map(function (s) { return s.store_id; });
    var mine = p.stores_json && p.stores_json.length ? p.stores_json : [];
    if (all.length && mine.length && all.some(function (s) { return mine.indexOf(s) < 0; })) {
      var nm = (ctx && ctx.storeName) || function (s) { return s; };
      /* In the program's own order, the order its stores were picked in. */
      tags.push('[' + mine.map(function (s) { return nameBit(nm(s)); }).join(', ') + ']');
    }
    if (blasts.length === 1) tags.push(blasts[0] === 'sms' ? '[SMS]' : '[Email]');
    var parts = [date, p.holiday ? 'PROMO' : 'SPIFF', nameBit(p.vendor || p.program_name)];
    if (hook) parts.push(hook);
    return { name: date ? parts.join(' | ') + (tags.length ? ' ' + tags.join(' ') : '') : '', date: date, hook: hook };
  }
  function blastNameHtml(p, ctx) {
    var b = blastName(p, ctx);
    if (!b) return '';
    if (!b.name) return '<div class="mk-sub">Campaign name: set a send date first.</div>';
    return '<div class="mk-bname"><code data-mk-bname>' + esc(b.name) + '</code> '
      + '<button type="button" class="mk-link" data-mk-copyname="' + esc(b.name) + '">Copy</button>'
      + (b.hook ? '' : ' <span class="mk-chip soon">add a hook</span>')
      + '<small>Paste into Campaign name (Build content step) before scheduling.</small></div>';
  }
  function hookHtml(p, ctx) {
    var ro = ctx.canEdit ? '' : ' disabled';
    return '<label class="mk-fld mk-hook">Blast hook<input type="text" maxlength="' + HOOK_MAX + '" placeholder="e.g. $3 carts Fridays"'
      + ' data-mk-item="blast" data-mk-field="hook" value="' + esc((planOf(p).d.blast || {}).hook || '') + '"' + ro + '></label>';
  }
  /* Copy the name to the clipboard; the button says what happened. */
  function copyName(btn) {
    var text = btn.dataset.mkCopyname, was = btn.textContent;
    var say = function (m) { btn.textContent = m; setTimeout(function () { btn.textContent = was; }, 1500); };
    try {
      return navigator.clipboard.writeText(text).then(function () { say('Copied'); }, function () { say('Copy failed'); });
    } catch (err) { say('Copy failed'); }
  }

  /* ── Changing a plan: small operations, not the whole record ─────────────────────────────────────
     Each click sends only what it changed, as [section, key, value]. Writes ride on GET here, and the
     live engine refuses a URL somewhere past 10,000 characters (measured 2026-11-01), which a whole
     plan with every task ticked would pass on the last day of a program. It also means two people
     ticking different tasks cannot overwrite each other. The engine's applyMarketingDelta_ applies
     the same operations to what is stored; a test holds the two together. */
  var OP_SECTIONS = { stores: 1, sel: 1, skip: 1, d: 1, done: 1, due: 1, events: 1, vdays: 1, rows: 1, own: 1, notes: 1 };
  function applyOps(plan, ops) {
    var out = JSON.parse(JSON.stringify(plan || {}));
    (ops || []).forEach(function (op) {
      var section = op[0], key = op[1], value = op[2];
      if (!OP_SECTIONS[section]) return;
      if (key === null || key === undefined) {
        if (value === null || value === undefined) delete out[section]; else out[section] = value;
        return;
      }
      if (!/^[a-z]/.test(String(key))) return;
      var map = out[section] && typeof out[section] === 'object' ? out[section] : (out[section] = {});
      if (value === null || value === undefined) delete map[key]; else map[key] = value;
    });
    return out;
  }

  function toggleItemOp(p, id) {
    if (!ITEMS[id] || ITEMS[id].lock) return [];
    return [['sel', id, isOn(p, id) ? null : true]];
  }
  function detailOp(p, item, field, value) {
    var cur = JSON.parse(JSON.stringify(planOf(p).d[item] || {}));
    if (value === '' || value == null) delete cur[field]; else cur[field] = value;
    return [['d', item, cur]];
  }
  /* The image description fills itself (Sky, 2026-11-03): the headline and the run, e.g. "Grön Pearls
     week, through Nov 8". It follows the headline only while it is blank or still the text it filled in
     last, so a description someone typed is never overwritten. */
  function autoAlt(p, headline) {
    var h = String(headline == null ? '' : headline).replace(/\s+/g, ' ').trim();
    if (!h) return '';
    var end = shortDate(p && p.end_date);
    return (h + (end ? ', through ' + end : '')).slice(0, COPY_LIMITS.alt);
  }
  function webDetailOp(p, field, value) {
    var ops = detailOp(p, 'web', field, value), next = ops[0][2];
    var before = planOf(p).d.web || {};
    var alt = String(before.alt || '');
    var mine = !alt || alt === autoAlt(p, before.headline);
    if (field !== 'alt' && mine) {
      var a = autoAlt(p, next.headline);
      if (a) next.alt = a; else delete next.alt;
    }
    return ops;
  }
  /* Vendor days go as the whole (short) list, which also retires the one-day date/time d.vday held
     before the list. Only those two: d.vday also holds the days' deal wording, which must survive. */
  function vdaysOps(p, list) {
    var keep = JSON.parse(JSON.stringify(planOf(p).d.vday || {}));
    delete keep.date; delete keep.time;
    return [['vdays', null, list.length ? list : null], ['d', 'vday', Object.keys(keep).length ? keep : null]];
  }
  function addVdayOp(p) { return vdaysOps(p, vdaysOf(p).concat([{ store: '', date: '', time: '' }])); }
  function removeVdayOp(p, i) { var l = vdaysOf(p); l.splice(+i, 1); return vdaysOps(p, l); }
  function setVdayOp(p, i, field, value) {
    var l = vdaysOf(p);
    if (!l[+i] || ['store', 'date', 'time'].indexOf(field) < 0) return [];
    l[+i][field] = String(value || '');
    return vdaysOps(p, l);
  }
  /* An item's list goes whole: it is short, and [rows, item, list] keeps the other items' lists. */
  function rowsOp(item, list) { return [['rows', item, list.length ? list : null]]; }
  function addRowOp(p, item, text) { return rowsOp(item, rowsOf(p, item).concat([{ date: '', text: text || '', stores: [] }])); }
  function removeRowOp(p, item, i) { var l = rowsOf(p, item); l.splice(+i, 1); return rowsOp(item, l); }
  function setRowOp(p, item, i, field, value) {
    var l = rowsOf(p, item);
    if (!l[+i] || ['date', 'text'].indexOf(field) < 0) return [];
    l[+i][field] = String(value || '');
    return rowsOp(item, l);
  }
  function toggleRowStoreOp(p, item, i, store) {
    var l = rowsOf(p, item), r = l[+i];
    if (!r || !store) return [];
    var at = r.stores.indexOf(store);
    if (at >= 0) r.stores.splice(at, 1); else r.stores.push(store);
    return rowsOp(item, l);
  }
  /* Handing a task to someone. Picking the person who owns it by default clears the override. */
  function assignOp(p, taskId, person) {
    var row = null;
    CORE.concat.apply(CORE.concat(BLAST), Object.keys(ITEMS).map(function (id) { return ITEMS[id].k; }))
      .forEach(function (r) { if (r[0] === taskId) row = r; });
    if (!row || (person && !PEOPLE[person])) return [];
    return [['own', taskId, person && PEOPLE[person] !== row[1] ? person : null]];
  }
  function ownerPicker(g, ctx) {
    var opts = [['', OWNERS[g.defOwn] || g.defOwn]];
    Object.keys(PEOPLE).forEach(function (who) { if (PEOPLE[who] !== g.defOwn) opts.push([who, OWNERS[PEOPLE[who]]]); });
    return '<select class="mk-own o-' + esc(g.own) + '" data-mk-assign="' + esc(g.id) + '" aria-label="Who owns this task">'
      + opts.map(function (o) {
          return '<option value="' + o[0] + '"' + (o[0] === g.assigned ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
        }).join('') + '</select>';
  }
  function doneOp(key, on, by, at) { return [['done', key, on ? { by: by, at: at } : null]]; }
  function dueOp(key, day) { return [['due', key, day || null]]; }

  /* One save at a time, in order. A retried or slow reply cannot land out of sequence, and clicks
     made while one is in flight go together in the next call. */
  function makeSaver(send, onState) {
    var pending = [], busy = false;
    function pump() {
      if (busy || !pending.length) return Promise.resolve();
      busy = true;
      var id = pending[0].id, batch = [];
      while (pending.length && pending[0].id === id && batch.length < 40) batch.push(pending.shift().op);
      onState('saving', null, id);
      return Promise.resolve().then(function () { return send(id, batch); }).then(function (res) {
        busy = false;
        onState(pending.length ? 'saving' : 'saved', res, id);
        return pump();
      }, function (err) {
        busy = false;
        pending = [];
        onState('failed', err, id);
      });
    }
    return {
      add: function (id, ops) {
        (ops || []).forEach(function (op) { pending.push({ id: id, op: op }); });
        return pump();
      }
    };
  }

  /* ── Drawing ─────────────────────────────────────────────────────────────────────────────────── */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  /* The one line on a running card or a draft row. */
  function listLine(p, today, opts) {
    if (!hasPlan(p)) return '<div class="mk-mline"><b>Marketing</b><span class="mk-chip">not set up yet</span></div>';
    var late = lateOf(p, today, opts), nx = nextOf(p, today, opts), n = pickedItems(p).length;
    var soon = nx && daysBetween(today, nx.due) <= 3;
    return '<div class="mk-mline"><b>Marketing</b>'
      + '<span class="mk-chip">' + n + ' add-on' + (n === 1 ? '' : 's') + '</span>'
      + (late.length ? '<span class="mk-chip late">' + late.length + ' overdue</span>' : '')
      + (nx ? '<div class="mk-next' + (soon ? ' soon' : '') + '"><span class="mk-next-k">Next</span>'
            + '<span class="mk-next-t">' + esc(nx.text) + '</span>'
            + '<span class="mk-next-m">' + esc(nx.owner) + ' &middot; <span class="mk-next-d">'
            + esc(niceDate(nx.due)) + '</span></span></div>' : '')
      + '</div>';
  }

  /* What the collapsed section says. */
  function foldNote(p, today, opts) {
    var n = pickedItems(p).length, late = lateOf(p, today, opts).length;
    if (!hasPlan(p)) return 'not set up yet';
    return n + ' add-on' + (n === 1 ? '' : 's') + (late ? ' · ' + late + ' overdue' : '');
  }

  function dueHtml(g, today) {
    if (!g.open) return '<span class="mk-due" title="Due ' + esc(niceDate(g.due)) + '">Done</span>';
    if (!g.due) return '<span class="mk-due">Needs a window</span>';
    var d = daysBetween(today, g.due), cls = '', lbl;
    if (d < 0) { lbl = (-d) + ' day' + (d === -1 ? '' : 's') + ' late'; cls = 'late'; }
    else if (d === 0) { lbl = 'today'; cls = 'soon'; }
    else if (d <= 3) { lbl = 'in ' + d + ' day' + (d === 1 ? '' : 's'); cls = 'soon'; }
    else lbl = niceDate(g.due);
    return '<span class="mk-due ' + cls + '" title="' + esc(niceDate(g.due)) + '">' + esc(lbl) + '</span>';
  }

  function taskHtml(g, p, ctx) {
    var ro = ctx.canEdit ? '' : ' disabled';
    var due = dueHtml(g, ctx.today);
    if (ctx.canEdit && ctx.moving === g.id) {
      due = '<span class="mk-move"><input type="date" data-mk-due="' + esc(g.id) + '" value="' + esc(g.due) + '">'
          + (g.moved ? '<button type="button" class="mk-link" data-mk-unmove="' + esc(g.id) + '">Back to the plan date</button>' : '')
          + '</span>';
    } else if (ctx.canEdit) {
      due = '<button type="button" class="mk-link" data-mk-moving="' + esc(g.id) + '" title="Move this date">' + due + '</button>';
    }
    var item = g.item ? ITEMS[g.item].t : '';
    var box = g.each ? '<span></span>'
      : '<input type="checkbox" data-mk-task="' + esc(g.key) + '"' + (g.open ? '' : ' checked') + ro + '>';
    var stores = !g.each ? '' : '<div class="mk-task-stores">' + g.rows.map(function (r) {
      return '<button type="button" class="mk-store-tick' + (r.done ? ' on' : '') + '" data-mk-task="' + esc(r.key) + '"'
        + ' aria-pressed="' + (r.done ? 'true' : 'false') + '"' + ro + '>'
        + (r.store ? esc(ctx.storeName(r.store)) + (r.day ? ' &middot; ' + esc(shortDate(r.day)) : '') : esc(shortDate(r.day)))
        + '</button>';
    }).join('') + '</div>';
    var sub = [];
    if (item) sub.push(esc(item));
    if (g.each) sub.push((g.rows[0].store ? 'each store: ' : 'each date: ') + (g.rows.length - g.open) + ' of ' + g.rows.length);
    if (g.moved && g.open) sub.push('date moved by hand');
    var extra = g.id === 'blast.deal' ? hookHtml(p, ctx) : g.id === 'blast.copy' ? blastNameHtml(p, ctx) : '';
    return '<div class="mk-task' + (g.open ? '' : ' done') + '">' + box
      + '<span class="tx">' + esc(g.text) + (sub.length ? '<small>' + sub.join(' · ') + '</small>' : '') + stores + extra + '</span>'
      + (ctx.canEdit ? ownerPicker(g, ctx) : '<span class="mk-own o-' + esc(g.own) + '">' + esc(g.owner) + '</span>') + due + '</div>';
  }

  function fieldHtml(item, f, plan, ctx) {
    var ro = ctx.canEdit ? '' : ' disabled';
    var val = (plan.d[item] || {})[f[1]];
    var data = ' data-mk-item="' + esc(item) + '" data-mk-field="' + esc(f[1]) + '"';
    if (f[0] === 'sel') {
      return '<label class="mk-fld">' + esc(f[2]) + '<select' + data + ro + '><option value="">Choose&hellip;</option>'
        + f[3].map(function (o) {
            return '<option value="' + esc(o) + '"' + (o === val ? ' selected' : '') + '>' + esc(o) + '</option>';
          }).join('') + '</select></label>';
    }
    if (item === 'web' && f[1] === 'image') return imageFieldHtml(val, ctx);
    var max = (item === 'web' || item === 'vday') && f[0] === 'text' ? COPY_LIMITS[f[1]] : 0;
    return '<label class="mk-fld">' + esc(f[2]) + '<input type="' + (f[0] === 'date' ? 'date' : f[0] === 'url' ? 'url' : 'text') + '"' + data
      + (f[4] ? ' placeholder="' + esc(f[4]) + '"' : '') + (max ? ' maxlength="' + max + '"' : '')
      + ' value="' + esc(val == null ? '' : val) + '"' + ro + '>' + (max ? counterHtml(val, max) : '') + '</label>';
  }

  /* THE FEATURED IMAGE PICKER (Sky, 2026-11-03: "make the image box a selection tool, so that it's
     easier for the user to click & select"). "Choose from vendor folder" lists the images in the
     program's vendor Drive folder (the engine's webImages); a click picks one. A file that breaks the
     Featured image spec shows greyed with the reason and cannot be picked. Pasting a link still works,
     under it, for an image kept somewhere else (or a wix:image value already in Wix Media). */
  function wixImagePreview(v) {
    var m = String(v || '').match(/^wix:image:\/\/v1\/([^/#]+)/);
    return m ? 'https://static.wixstatic.com/media/' + m[1] : '';
  }
  function imageFieldHtml(val, ctx) {
    var v = String(val == null ? '' : val), ro = ctx.canEdit ? '' : ' disabled';
    var shown = driveFileId(v) ? 'Picked from Drive' : wixImagePreview(v) ? 'Already in Wix Media' : v ? 'A link' : 'None picked yet';
    return '<div class="mk-fld mk-imgfld">Featured image'
      + '<div class="mk-imgrow"><span class="mk-sub mk-tight">' + esc(shown) + '</span>'
      + (ctx.canEdit ? ' <button type="button" class="gx-btn" data-mk-imgpick="1">Choose from vendor folder</button>' : '') + '</div>'
      + '<div data-mk-imggrid></div>'
      + '<label class="mk-fld mk-imgpaste">Or paste a Google Drive file link<input type="url" data-mk-item="web" data-mk-field="image"'
      + ' placeholder="https://drive.google.com/file/d/…" value="' + esc(v) + '"' + ro + '></label></div>';
  }
  function imageGridHtml(r, current) {
    if (!r || !r.ok) return '<div class="mk-warn">' + esc((r && r.error) || 'Could not read the vendor folder.') + '</div>';
    var open = r.folder_url ? ' <a href="' + esc(r.folder_url) + '" target="_blank" rel="noopener noreferrer">Open the folder</a>' : '';
    if (!r.folder_url) return '<p class="mk-sub">This program has no vendor folder yet. Add the vendor files link above, then look again.</p>';
    if (!(r.files || []).length) return '<p class="mk-sub">No images in the vendor folder yet. Upload a square JPG or PNG there, then look again.' + open + '</p>';
    var cur = driveFileId(current);
    return '<div class="mk-imggrid" role="list">' + r.files.map(function (f) {
      var bad = f.problem ? 'This image ' + f.problem + '.' : '';
      var on = cur && cur === f.id;
      var tile = '<button type="button" role="listitem" class="mk-imgtile' + (bad ? ' bad' : '') + (on ? ' on' : '') + '"'
        + ' data-mk-imgchoose="' + esc(f.url) + '"' + (bad ? ' disabled' : '') + ' aria-pressed="' + (on ? 'true' : 'false') + '"'
        + ' title="' + esc(f.name + (bad ? ': ' + bad : f.width ? ' (' + f.width + ' × ' + f.height + ')' : '')) + '">'
        + '<img src="https://lh3.googleusercontent.com/d/' + esc(f.id) + '=s240" alt="" loading="lazy" width="96" height="96">'
        + '<span>' + esc(f.name) + '</span>' + (bad ? '<small>' + esc(bad) + '</small>' : '') + '</button>';
      var fix = fixLabel(f);
      if (!fix) return tile;
      return '<div class="mk-imgcell">' + tile + '<button type="button" class="gx-btn mk-imgfix" data-mk-imgfix="' + esc(f.id) + '"'
        + ' title="Makes a 1200 × 1200 copy in the vendor folder and picks it. Nothing is cut off; the original stays as it is.">'
        + esc(fix) + '</button><small class="mk-sub" role="status" data-mk-imgfixnote></small></div>';
    }).join('') + '</div><p class="mk-sub">Newest first. Greyed images do not meet the spec; '
      + '“Make square” makes a 1200 × 1200 copy with nothing cut off.' + open + '</p>';
  }

  /* MAKE SQUARE (Sky, 2026-11-24). A greyed image whose size Drive reports can be fixed in one click:
     the picture is pushed left and padded out to a square with the deal box's off-black (never
     cropped, so a headline near an edge survives), sized to 1200 × 1200, filed beside the original
     as "<name> (square)" and picked. The engine serves and files only images in this program's vendor folder. */
  var SQUARE_SIDE = 1200;
  /* The copy's file name. The engine's webSquareSave_ names it the same way. */
  function squareName(name, mime) {
    return String(name || 'image').replace(/\.[A-Za-z0-9]{2,4}$/, '').replace(/[\\/]/g, '-').slice(0, 100)
      + ' (square).' + (mime === 'image/png' ? 'png' : 'jpg');
  }
  function fixLabel(f) {
    if (!f || !f.problem || !f.width || !f.height) return '';
    return f.width !== f.height ? 'Make square' : 'Resize to fit';
  }
  /* Where the picture goes on the square: scaled so its long side is the square's side, pushed to
     the LEFT and centered top to bottom (Sky, 2026-11-24). On /deals the image sits left of the deal
     box, so the strip lands on the box's side and the fill below runs straight into it. */
  function squareLayout(w, h, side) {
    side = side || SQUARE_SIDE;
    var s = side / Math.max(w, h), dw = Math.round(w * s), dh = Math.round(h * s);
    return { side: side, dw: dw, dh: dh, dx: 0, dy: Math.floor((side - dh) / 2),
             pad: w > h ? 'y' : h > w ? 'x' : '' };
  }
  /* The fill is the Featured card's own off-black (wix/gc-deals.js, .gcd-feat background), so the
     strip reads as part of the deal box. Change one, change the other. */
  var SQUARE_FILL = '#14181D';
  /* Browser only: a data: URI in, {mime, data (base64), name} out, under the 2 MB limit. */
  function squareImage(dataUri, srcMime) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onerror = function () { reject(new Error('The picture could not be opened.')); };
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h) return reject(new Error('The picture has no size.'));
        var L = squareLayout(w, h);
        var c = document.createElement('canvas');
        c.width = c.height = L.side;
        var cx = c.getContext('2d');
        cx.fillStyle = SQUARE_FILL;
        cx.fillRect(0, 0, L.side, L.side);
        cx.imageSmoothingQuality = 'high';
        cx.drawImage(img, L.dx, L.dy, L.dw, L.dh);
        var tries = (srcMime === 'image/png' ? [['image/png']] : []).concat([['image/jpeg', 0.92], ['image/jpeg', 0.85], ['image/jpeg', 0.75]]);
        (function next(i) {
          if (i >= tries.length) return reject(new Error('The square copy came out over 2 MB.'));
          c.toBlob(function (blob) {
            if (!blob || blob.size > 2097152) return next(i + 1);
            var fr = new FileReader();
            fr.onload = function () { resolve({ mime: tries[i][0], data: String(fr.result).split(',')[1] || '' }); };
            fr.onerror = function () { reject(new Error('The square copy could not be read back.')); };
            fr.readAsDataURL(blob);
          }, tries[i][0], tries[i][1]);
        })(0);
      };
      img.src = dataUri;
    });
  }

  /* The Featured image spec (mockups/deals-wix-handover.md; Sky: "make sure this is noted wherever the
     image gets uploaded"). The engine checks type, size and shape before it imports anything and
     refuses a file that breaks it (wixImageProblem_); the screen checks the shape as soon as the
     picture loads, so a wrong file is caught while it is being typed in. */
  var FEATURED_SPEC = { min: 1080, max: 2400,
    text: '1200 × 1200 px, square (1080 to 2400 accepted). JPG for photos, PNG for flat art or text. 2 MB max. '
        + 'Keep text, prices and logos inside the center 1080 × 1080. The card shows the whole image, uncropped.' };
  function driveFileId(url) {
    var m = String(url || '').match(/\/d\/([-\w]{20,})/) || String(url || '').match(/[?&]id=([-\w]{20,})/);
    return m ? m[1] : '';
  }
  /* '' when the picture's shape passes, else what is wrong with it. Type and file size are the engine's. */
  function imageShapeProblem(w, h) {
    if (!w || !h) return '';
    if (w !== h) return 'This image is ' + w + ' × ' + h + '. It must be square.';
    if (w < FEATURED_SPEC.min || w > FEATURED_SPEC.max) return 'This image is ' + w + ' × ' + h + '. A side must be 1080 to 2400 px.';
    return '';
  }
  /* The OLCC copy rules (handoff deals-page.md). The engine's WIX_COPY_RULES_ holds the same list and
     refuses to publish copy that trips one; tests/wix_publish_test.js holds the two together. */
  var COPY_RULES = [['bogo', '\\bbogo\\b'], ['free', '\\bfree\\b'], ['with purchase', '\\bwith (?:any |a |your )?purchase'],
    ['buy one', '\\bbuy one\\b'], ['best', '\\bbest\\b'], ['#1', '#\\s*1\\b|\\bnumber one\\b'], ['lowest', '\\blowest\\b'], ['em-dash', '—']];
  var COPY_RULES_TEXT = 'Straight discounts only: “$X off [brand] on [day]”. Never BOGO, “buy one”, “free” cannabis or '
    + '“with purchase”. No “best”, “#1” or “lowest”, no health claims, nothing that appeals to under-21s, no em-dashes.';
  function copyProblem(texts) {
    var all = (texts || []).map(function (t) { return String(t == null ? '' : t); }).join('\n');
    for (var i = 0; i < COPY_RULES.length; i++) if (new RegExp(COPY_RULES[i][1], 'i').test(all)) return COPY_RULES[i][0];
    return '';
  }
  /* How much copy each website box holds before it breaks the page's layout (Sky, 2026-11-03), sized
     against the deals page at phone width. The engine's WIX_COPY_LIMITS_ holds the same numbers and
     does not publish copy over them; tests/wix_publish_test.js holds the two together. The week_*
     pair is the Deals page screen's weekly lines (site.js reads them from here). */
  var COPY_LIMITS = { headline: 40, alt: 125, note: 120, deal: 12, offer: 60, fine: 200, line: 160, lines: 4,
    week_brand: 30, week_text: 40 };
  var LIMIT_NAMES = { headline: 'The headline', alt: 'The image description', note: 'The vendor days note', deal: 'The vendor day deal',
    offer: 'The vendor day offer details', fine: 'The fine print' };
  /* '' when the deals page copy fits, else what is too long. */
  function lengthProblem(w, lines) {
    w = w || {};
    var keys = Object.keys(LIMIT_NAMES);
    for (var i = 0; i < keys.length; i++) {
      var n = String(w[keys[i]] == null ? '' : w[keys[i]]).trim().length;
      if (n > COPY_LIMITS[keys[i]]) return LIMIT_NAMES[keys[i]] + ' is ' + n + ' characters; the most is ' + COPY_LIMITS[keys[i]] + '.';
    }
    var ls = (lines || []).filter(function (t) { return String(t == null ? '' : t).trim(); });
    if (ls.length > COPY_LIMITS.lines) return 'There are ' + ls.length + ' offer lines; the most is ' + COPY_LIMITS.lines + '.';
    for (var j = 0; j < ls.length; j++) {
      var m = String(ls[j]).trim().length;
      if (m > COPY_LIMITS.line) return 'Offer line ' + (j + 1) + ' is ' + m + ' characters; the most is ' + COPY_LIMITS.line + '.';
    }
    return '';
  }
  /* "12 / 40" under a box with a limit, kept current as it is typed (one listener for the page). */
  function counterHtml(val, max) {
    var n = String(val == null ? '' : val).length;
    return '<span class="mk-count' + (n > max ? ' over' : n >= max * 0.9 ? ' near' : '') + '" data-mk-count="' + max + '" aria-live="polite">' + n + ' / ' + max + '</span>';
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('input', function (e) {
      var el = e.target, c = el && el.nextElementSibling;
      if (!c || !c.hasAttribute || !c.hasAttribute('data-mk-count')) return;
      var max = +c.getAttribute('data-mk-count'), n = String(el.value || '').length;
      c.textContent = n + ' / ' + max;
      c.className = 'mk-count' + (n > max ? ' over' : n >= max * 0.9 ? ' near' : '');
    });
  }
  /* THE HERO IMAGE PROMPT (Sky, 2026-11-05: "an image create prompt so we can quickly and consistently
     create the hero image for deals"). ONE fixed template, filled from the program's own deals-page
     copy, so every Featured image comes out the same shape: square, safe zone, an empty corner for the
     real logo (composited afterward, never drawn by the generator), and copy that passes the OLCC rules.
     Pure text out; it reads nothing, saves nothing and touches nothing that pays. Returns
     {ok, text} or {ok:false, why} when the copy it would put on the picture breaks a rule. Tile colors
     mirror COLORS in wix/gc-deals.js; an unknown brand gets "the brand's own colors". */
  var HERO_COLORS = { gron: '#7CD4CA', wyld: '#1E271B', goodtide: '#1E271B', muleextracts: '#E1E2E0',
    verdantleaf: '#E1E2E0', freshy: '#1A1919', bobsled: '#4197C6', hellavated: '#3A1A4A' };
  function heroPrompt(p, plan) {
    var w = (plan && plan.d && plan.d.web) || {};
    var brand = String((p && p.vendor) || '').trim();
    var head = String(w.headline || '').replace(/\s+/g, ' ').trim();
    var lines = (rowsOf(p, 'web') || []).map(function (r) { return String(r.text || '').replace(/\s+/g, ' ').trim(); }).filter(Boolean).slice(0, COPY_LIMITS.lines);
    if (!brand) return { ok: false, why: 'This program has no vendor name yet.' };
    if (!head) return { ok: false, why: 'Type the headline first; the picture says what the headline says.' };
    var bad = copyProblem([head].concat(lines));
    if (bad) return { ok: false, why: 'The copy uses “' + bad + '”, which the rules do not allow. Fix it first.' };
    var fold = brand.normalize ? brand.normalize('NFD').replace(/[̀-ͯ]/g, '') : brand;
    var color = HERO_COLORS[fold.toLowerCase().replace(/[^a-z0-9]/g, '')];
    var through = shortDate(p && p.end_date);
    var text = [
      'Create a square 1200 x 1200 pixel promotional image for a cannabis dispensary website deals page. Flat, bold, high-contrast graphic design. Not a photograph of people.',
      '',
      'Layout: keep ALL text and key artwork inside the center 1080 x 1080 pixels, with a clear 60 pixel margin on every edge. Leave the top-left area (about 300 x 300 pixels) completely empty and plain for a logo that will be added later. Do not draw any logo, brand mark, badge or seal anywhere.',
      '',
      'Brand: ' + brand + '. Colors: ' + (color ? 'a solid ' + color + ' background with strong contrasting text' : 'use the brand\'s own colors on a clean solid background') + '. Accent a lime green (#95D500) sparingly.',
      '',
      'Headline, large heavy sans-serif capitals, exactly this text and nothing else: "' + head + '"',
      lines.length ? 'Below it, smaller, exactly these lines of text, spelled exactly as written: ' + lines.map(function (l) { return '"' + l + '"'; }).join(' / ') : '',
      through ? 'Small text near the bottom, exactly: "Through ' + through + '"' : '',
      '',
      'Style: clean, bold, few elements, lots of breathing room, easy to read on a phone. Simple shapes and product-style artwork only (for example a plain jar, pre-roll or package silhouette in the brand colors) if artwork is wanted at all.',
      'Do not include: people, hands, anyone consuming, cartoons, characters, candy or toy imagery, smoke clouds, health or effect claims, extra words, prices or percentages that are not listed above, QR codes, or any logo.',
      'Output a single flat image, PNG, sRGB, exactly 1200 x 1200 pixels.'
    ].filter(function (s, i, a) { return s !== '' || (a[i - 1] !== '' && i < a.length - 1); }).join('\n');
    return { ok: true, text: text };
  }
  function webSpecHtml(p, plan) {
    var id = driveFileId((plan.d.web || {}).image);
    var approved = planOf(p).done['web.approve'];
    var w = plan.d.web || {};
    /* The card's own copy only; the vendor-day wording is judged in the Vendor day section. */
    var broken = copyProblem([w.headline, w.note, w.fine, w.alt].concat(rowsOf(p, 'web').map(function (r) { return r.text; })));
    var long = lengthProblem({ headline: w.headline, note: w.note, fine: w.fine, alt: w.alt }, rowsOf(p, 'web').map(function (r) { return r.text; }));
    return '<div class="mk-spec"><b>Copy rules:</b> ' + esc(COPY_RULES_TEXT) + '</div>'
      + (broken ? '<div class="mk-warn">The copy uses “' + esc(broken) + '”, which the rules do not allow. It will not go on the website until that is changed.</div>' : '')
      + (long ? '<div class="mk-warn">' + esc(long) + ' Too much copy breaks the layout, so it will not go on the website until it is shortened.</div>' : '')
      + '<div class="mk-spec"><b>Featured image spec:</b> ' + esc(FEATURED_SPEC.text) + '</div>'
      + '<div class="mk-heroprompt"><button type="button" class="gx-btn" data-mk-heroprompt="1">Make image prompt</button>'
      + ' <span class="mk-sub">Fills one fixed prompt from the headline and offer lines. Paste it into the image generator, then add the real logo and save the file in the vendor folder.</span>'
      + '<div data-mk-herobox></div></div>'
      + (id ? '<div class="mk-imgcheck"><img data-mk-imgcheck="1" src="https://lh3.googleusercontent.com/d/' + esc(id)
            + '" alt="Featured image preview" width="120" height="120" style="object-fit:contain">'
            + '<span data-mk-imgnote role="status"></span></div>'
          : wixImagePreview((plan.d.web || {}).image) ? '<div class="mk-imgcheck"><img src="' + esc(wixImagePreview(plan.d.web.image))
            + '" alt="Featured image preview" width="120" height="120" style="object-fit:contain"><span class="mk-sub">Already in Wix Media.</span></div>' : '')
      + '<p class="mk-sub">' + (approved
          ? 'Approved by ' + esc(approved.by || '') + '. Live on greencrosscanna.com/deals within the hour while the program runs. A change by anyone but Sky, Mike or Tawny takes the approval away.'
          : 'Goes on greencrosscanna.com/deals once Sky, Mike or Tawny ticks “Approve the deals page copy” below.') + '</p>';
  }

  /* WHAT ONE TEXT BLAST COSTS (Sky, 2026-11-03), shown under the Text blast card's cost model picker
     so Tawny can quote it to the vendor: opted-in phones × Dutchie's rate, a pass-through at Dutchie's
     cost added to the vendor's credit. The three numbers are settings (the engine's
     SMS_PRICING_PROPS_, edited in Settings), never constants here, because the list size changes every
     month. A missing number says so instead of pricing at $0. */
  function money(n) {
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function rate(n) {
    var s = String(Math.round(n * 10000) / 10000);
    var dot = s.indexOf('.');
    if (dot >= 0 && s.length - dot - 1 < 2) s += '0';
    return '$' + (s.charAt(0) === '.' ? '0' + s : s);
  }
  function smsCostLine(pr) {
    pr = pr || {};
    if (!(pr.count > 0) || !(pr.rate_text > 0)) return '';
    var line = '≈' + Math.round(pr.count).toLocaleString('en-US') + ' phones × ' + rate(pr.rate_text)
      + ' = about ' + money(pr.count * pr.rate_text) + ' per text';
    if (pr.rate_image > 0) line += ', about ' + money(pr.count * pr.rate_image) + ' with an image (' + rate(pr.rate_image) + ')';
    return line;
  }
  function smsCostHtml(pr) {
    var line = smsCostLine(pr);
    if (!line) {
      return '<div class="mk-spec"><b>Cost per send:</b> not set yet. '
        + (pr === undefined ? 'Loading the text pricing&hellip;' : 'An editor sets the opted-in list size and Dutchie’s rates in Settings.') + '</div>';
    }
    return '<div class="mk-spec"><b>Cost per send:</b> ' + esc(line) + '.'
      + (pr.as_of ? ' <small>List size as of ' + esc(pr.as_of) + '.</small>' : '')
      + '<br>A pass-through at Dutchie’s cost, added to the vendor’s credit.</div>';
  }

  /* STAFF SWAG SIZES (Sky, 2026-11-04: "6 M, 10 L"). Counts per store come from GX Crew by way of
     GX Core (the engine's swagSizes route); this only adds up the stores the program runs at. ss is
     undefined while loading, { connected: false } before Core/Crew publish, else { connected, sizes }. */
  var SWAG_ORDER = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL', 'ONE SIZE'];
  function swagLine(counts) {
    counts = counts || {};
    var keys = Object.keys(counts).filter(function (k) { return counts[k] > 0; });
    keys.sort(function (a, b) {
      var ia = SWAG_ORDER.indexOf(a), ib = SWAG_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (a < b ? -1 : 1);
    });
    return keys.map(function (k) { return counts[k] + ' ' + k; }).join(', ');
  }
  function swagAdd(into, counts) {
    Object.keys(counts || {}).forEach(function (k) { into[k] = (into[k] || 0) + (counts[k] || 0); });
    return into;
  }
  /* Sum the program's stores. Returns { shirt, hat, not_set, active, stores:[{store_id, shirt, hat, not_set}] }. */
  function swagTotals(sizes, storeIds) {
    var by = (sizes && sizes.by_store) || {};
    var t = { shirt: {}, hat: {}, not_set: 0, active: 0, stores: [] };
    (storeIds || []).forEach(function (id) {
      var g = by[id];
      if (!g) return;
      swagAdd(t.shirt, g.shirt); swagAdd(t.hat, g.hat);
      t.not_set += g.not_set || 0; t.active += g.active || 0;
      t.stores.push({ store_id: id, shirt: g.shirt || {}, hat: g.hat || {}, not_set: g.not_set || 0 });
    });
    return t;
  }
  function swagSizesHtml(ss, storeIds, ctx) {
    var head = '<div class="mk-spec"><b>Sizes needed:</b> ';
    if (ss === undefined) return head + 'Loading staff sizes from Crew&hellip;</div>';
    if (!ss || !ss.connected) return head + 'not connected to Crew yet. Until it is, type the sizes in above.</div>';
    if (!ss.sizes) return head + 'Crew has not published staff sizes yet.</div>';
    var t = swagTotals(ss.sizes, storeIds);
    if (!t.stores.length) return head + 'Crew has no staff on file for this program’s stores.</div>';
    var name = (ctx && ctx.storeName) || function (s) { return s; };
    /* Hats are one size (Sky, 2026-11-05): one per active staff member, unless Crew ever sends sizes. */
    var shirts = swagLine(t.shirt), hats = swagLine(t.hat) || (t.active ? t.active + ' one size' : '');
    var html = head + (shirts ? 'Shirts ' + esc(shirts) : 'no shirt sizes on file')
      + (hats ? '. Hats ' + esc(hats) : '') + '.';
    if (t.not_set) html += ' <small>' + t.not_set + ' of ' + t.active + ' staff have no size in Crew yet.</small>';
    if (t.stores.length > 1) {
      html += '<ul class="mk-sub">' + t.stores.map(function (s) {
        var line = swagLine(s.shirt), hat = swagLine(s.hat);
        return '<li>' + esc(name(s.store_id)) + ': ' + esc(line || 'none on file')
          + (hat ? '; hats ' + esc(hat) : '') + (s.not_set ? ' (' + s.not_set + ' not set)' : '') + '</li>';
      }).join('') + '</ul>';
    }
    var age = ss.sizes.age_minutes;
    if (age != null && age > 1440) html += '<small>Crew last updated these ' + Math.floor(age / 1440) + ' days ago.</small>';
    return html + '</div>';
  }

  /* The vendor day card: one row per day, each with its store, date and time. */
  function vdayHtml(p, ctx, on) {
    var ro = ctx.canEdit ? '' : ' disabled';
    var rows = vdaysOf(p).map(function (v, i) {
      var ids = ctx.stores.filter(function (s) { return on.indexOf(s.store_id) >= 0 || s.store_id === v.store; });
      var data = ' data-mk-vday="' + i + '"';
      return '<div class="mk-vday">'
        + '<label class="mk-fld">Store<select' + data + ' data-mk-vfield="store"' + ro + '><option value="">All stores</option>'
        + ids.map(function (s) {
            return '<option value="' + esc(s.store_id) + '"' + (s.store_id === v.store ? ' selected' : '') + '>' + esc(s.name) + '</option>';
          }).join('') + '</select></label>'
        + '<label class="mk-fld">Date<input type="date"' + data + ' data-mk-vfield="date" value="' + esc(v.date) + '"' + ro + '></label>'
        + '<label class="mk-fld">Time<input type="text"' + data + ' data-mk-vfield="time" placeholder="4–7 PM" value="' + esc(v.time) + '"' + ro + '></label>'
        + (ctx.canEdit ? '<button type="button" class="mk-link mk-vdel" data-mk-vdel="' + i + '" aria-label="Remove this vendor day">Remove</button>' : '')
        + '</div>';
    }).join('');
    return (rows || '<p class="mk-sub">No days set yet.</p>')
      + (ctx.canEdit ? '<button type="button" class="gx-btn mk-vadd" data-mk-vadd="1">+ Add a vendor day</button>' : '')
      + vdayDealHtml(p, ctx);
  }

  /* The vendor days' deal wording and its own approval (Sky, 2026-11-06). The days are on the deals
     page already; this wording joins them once Sky, Mike or Tawny ticks vday.approve. */
  function vdayDealHtml(p, ctx) {
    var plan = planOf(p), v = plan.d.vday || {}, ro = ctx.canEdit ? '' : ' disabled';
    var approved = plan.done['vday.approve'];
    var hasWords = !!(String(v.deal || '').trim() || String(v.offer || '').trim());
    var broken = copyProblem([v.deal, v.offer]), long = lengthProblem({ deal: v.deal, offer: v.offer }, []);
    return '<div class="mk-vdeal">'
      + ITEMS.vday.f.map(function (f) { return fieldHtml('vday', f, plan, ctx); }).join('')
      + (broken ? '<div class="mk-warn">The wording uses “' + esc(broken) + '”, which the copy rules do not allow. It stays off the website until that is changed.</div>' : '')
      + (long ? '<div class="mk-warn">' + esc(long) + ' It stays off the website until it is shortened.</div>' : '')
      + '<div class="mk-fld mk-vapprove"><label><input type="checkbox" data-mk-task="vday.approve"' + (approved ? ' checked' : '') + ro
      + '> Approve the vendor day deal wording</label></div>'
      + '<p class="mk-sub">Vendor days go on the deals page as soon as they are entered. '
      + (!hasWords ? 'Add a deal here to show it on each day.'
        : approved ? 'Wording approved by ' + esc(approved.by || '') + '. A change by anyone but Sky, Mike or Tawny takes the approval away.'
        : 'This wording shows on them once Sky, Mike or Tawny approves it.') + '</p></div>';
  }

  /* The program's vendor files: one link to a Drive folder of art, posters and info sheets. Kept in
     d.files.url, so the engine stores it with no change. Internal only: the vendor plan never reads it. */
  function filesHtml(plan, ctx) {
    var url = String((plan.d.files || {}).url || ''), ro = ctx.canEdit ? '' : ' disabled';
    var open = /^https:\/\//i.test(url)
      ? '<a class="gx-btn" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">Open folder</a>' : '';
    return '<div class="mk-files"><label class="mk-fld">Vendor files (Google Drive folder link)'
      + '<input type="url" data-mk-item="files" data-mk-field="url" placeholder="https://drive.google.com/drive/folders/…" value="' + esc(url) + '"' + ro + '></label>'
      + open + '</div>';
  }

  /* A date box whose year is still being typed. Chrome fires `change` on every keystroke in the year
     once the date is valid, so typing 2026 sends 0002, 0020, 0202 first; saving one re-draws the box
     and loses the rest (Mike, 2026-11-17: post dates stuck at year 0002). An empty box is a real
     clear and still saves; a typed year below 1900 waits for the next keystroke. */
  function halfTypedDate(t) {
    if (!t || t.type !== 'date' || !t.value) return false;
    var y = Number(String(t.value).slice(0, 4));
    return !(y >= 1900);
  }

  /* An item's list: a date per row, a line of text per row, or a line plus the stores it is at. */
  function listHtml(p, id, ctx, on) {
    var L = ITEMS[id].list, ro = ctx.canEdit ? '' : ' disabled';
    var max = id === 'web' ? COPY_LIMITS.line : 0, full = id === 'web' && rowsOf(p, id).length >= COPY_LIMITS.lines;
    var data = function (i) { return ' data-mk-ritem="' + esc(id) + '" data-mk-row="' + i + '"'; };
    var rows = rowsOf(p, id).map(function (r, i) {
      var input = L.kind === 'date'
        ? '<input type="date"' + data(i) + ' data-mk-rfield="date" value="' + esc(r.date) + '" aria-label="' + esc(L.label) + '"' + ro + '>'
        : '<input type="text"' + data(i) + ' data-mk-rfield="text" placeholder="' + esc(L.ph || '') + '" value="' + esc(r.text) + '" aria-label="' + esc(L.label) + '"'
          + (max ? ' maxlength="' + max + '"' : '') + ro + '>' + (max ? counterHtml(r.text, max) : '');
      var pills = L.kind !== 'stores' ? '' : '<div class="mk-task-stores">' + ctx.stores.filter(function (s) {
          return on.indexOf(s.store_id) >= 0 || r.stores.indexOf(s.store_id) >= 0;
        }).map(function (s) {
          var hit = r.stores.indexOf(s.store_id) >= 0;
          return '<button type="button" class="mk-store-tick' + (hit ? ' on' : '') + '"' + data(i) + ' data-mk-rstore="' + esc(s.store_id) + '"'
            + ' aria-pressed="' + (hit ? 'true' : 'false') + '"' + ro + '>' + esc(s.name) + '</button>';
        }).join('') + '</div>';
      return '<div class="mk-lrow"><div class="mk-lrow-in">' + input
        + (ctx.canEdit ? '<button type="button" class="mk-link"' + data(i) + ' data-mk-rdel="1" aria-label="Remove">Remove</button>' : '')
        + '</div>' + pills + '</div>';
    }).join('');
    return '<div class="mk-fld">' + esc(L.label) + '</div>' + (rows || '<p class="mk-sub">None yet.</p>')
      + (!ctx.canEdit ? '' : full ? '<p class="mk-sub">That is the most offer lines the card holds (' + COPY_LIMITS.lines + ').</p>'
        : (L.presets || []).map(function (name) {
            return '<button type="button" class="gx-btn mk-vadd" data-mk-radd="' + esc(id) + '" data-mk-rpreset="' + esc(name) + '">+ ' + esc(name) + '</button> ';
          }).join('')
          + '<button type="button" class="gx-btn mk-vadd" data-mk-radd="' + esc(id) + '">' + esc(L.add) + '</button>');
  }

  /* The Completed list under a task list: every task with nothing left open, in due order. */
  function completedTasksHtml(groups, p, ctx) {
    var done = groups.filter(function (g) { return !g.open; });
    if (!done.length) return '';
    return '<div class="mk-phase mk-phase-done">Completed tasks<span>' + done.length + '</span></div>'
      + done.map(function (g) { return taskHtml(g, p, ctx); }).join('');
  }

  /* The whole section for one program. ctx: { today, canEdit, engineReady, stores:[{store_id,name}],
     storeName(id), moving }. */
  function sectionHtml(p, ctx) {
    var plan = planOf(p), opts = { stores: ctx.stores.map(function (s) { return s.store_id; }) };
    var on = storesOf(p, opts), ro = ctx.canEdit ? '' : ' disabled';

    var picker = SECTIONS.map(function (sec) {
      return '<div class="mk-sec"><h5>' + esc(sec[1]) + '</h5><p>' + esc(sec[2]) + '</p>'
        + Object.keys(ITEMS).filter(function (id) { return ITEMS[id].sec === sec[0]; }).map(function (id) {
            var it = ITEMS[id], live = isOn(p, id);
            return '<button type="button" class="mk-opt' + (live ? ' on' : '') + (it.lock ? ' lock' : '') + '" data-mk-pick="' + esc(id) + '"'
              + ' aria-pressed="' + (live ? 'true' : 'false') + '"' + (it.lock ? ' disabled' : ro) + '>'
              + '<span class="box"></span><span>' + esc(it.t)
              + '<small>' + esc(it.lock ? 'Set by the program’s payout' : it.s) + '</small></span></button>';
          }).join('') + '</div>';
    }).join('');

    /* The incentive has no card: it has nothing to fill in, its payout is set in the Calculator. */
    var cards = Object.keys(ITEMS).filter(function (id) { return isOn(p, id) && !ITEMS[id].lock; }).map(function (id) {
      var it = ITEMS[id];
      var body = it.days ? vdayHtml(p, ctx, on)
        : it.f.map(function (f) {
            /* The per-send cost sits right under the cost model picker it informs. */
            return fieldHtml(id, f, plan, ctx) + (id === 'sms' && f[1] === 'cost' ? smsCostHtml(ctx.smsPricing) : '')
              + (id === 'shirts' && f[1] === 'items' ? swagSizesHtml(ctx.swagSizes, on, ctx) : '');
          }).join('') + (it.list ? listHtml(p, id, ctx, on) : '')
          + (it.web ? webSpecHtml(p, plan) : '');
      /* No compliance note on the card (Sky, 2026-11-02): the workflows already carry those guardrails.
         `c` stays on each item as the record of what each one must respect. */
      return '<div class="mk-item"><h6>' + esc(it.t) + '</h6>' + body + '</div>';
    }).join('');

    var groups = groupTasks(tasksOf(p, opts));
    var open = groups.filter(function (g) { return g.open; }).length;
    var phases = [['before', 'Before it starts'], ['during', 'While it runs'], ['after', 'After it ends'], ['undated', 'No date yet']];
    /* Ticked tasks move to a Completed list under the open ones (Sky, 2026-11-28), so the phases hold
       only what is still to do. A per-store task stays up top until every store is ticked. */
    var tasks = phases.map(function (ph) {
      var rows = groups.filter(function (g) { return g.open && phaseOf(g, p) === ph[0]; });
      if (!rows.length) return '';
      return '<div class="mk-phase">' + esc(ph[1]) + '<span>' + rows.length + '</span></div>'
        + rows.map(function (g) { return taskHtml(g, p, ctx); }).join('');
    }).join('') + completedTasksHtml(groups, p, ctx);

    return (ctx.engineReady ? '' : '<div class="mk-warn">The engine has not been updated yet, so nothing here can save. It shows what the section will do.</div>')
      + '<div class="mk-card"><h3 class="mk-h">What is ' + esc(p.vendor || 'this vendor') + ' in for?</h3>'
      + '<p class="mk-sub">Tick what the vendor signed up for. The tasks and dates below fill in on their own.</p>'
      + '<div class="mk-grid4">' + picker + '</div>'
      + '</div>'
      + '<div class="mk-card"><h3 class="mk-h">Details</h3>'
      + '<p class="mk-sub">Only what’s needed for the items picked above.</p>'
      + filesHtml(plan, ctx)
      + '<div class="mk-items">' + cards + '</div></div>'
      + '<div class="mk-card"><div class="mk-row2"><div><h3 class="mk-h">Tasks</h3>'
      + '<p class="mk-sub mk-tight">Dates count from the window, and email and text tasks from their send date. Move either and the dates move with it.</p></div>'
      + '<span class="mk-pill">' + open + ' open of ' + groups.length + '</span></div>' + tasks + '</div>'
      + '<div class="mk-card"><h3 class="mk-h">Vendor plan and team</h3>'
      + '<p class="mk-sub">The plan is a page for the vendor: no staff names, pay or costs. Building or saving it sends nothing to anyone. '
      + 'The email goes to the Green Cross team only, after you confirm it.</p>'
      + '<div class="mk-actions">'
      + '<button type="button" class="gx-btn" data-mk-plan="view"' + (ctx.engineReady ? ro : ' disabled') + '>View vendor plan</button> '
      + '<button type="button" class="gx-btn" data-mk-plan="save"' + (ctx.engineReady ? ro : ' disabled') + '>' + (/^https:\/\/drive\.google\.com\//i.test(String((plan.d.files || {}).url || '')) ? 'Save to vendor folder' : 'Save to SPIFF Reports') + '</button> '
      + '<button type="button" class="gx-btn" data-mk-plan="notify"' + (ctx.engineReady ? ro : ' disabled') + '>Email the team…</button></div>'
      + '<div class="mk-status" data-mk-planstatus role="status"></div></div>'
      + '<div class="mk-status" data-mk-status role="status"></div>';
  }

  /* Clicks and edits for one mounted section, delegated so a repaint keeps working. */
  function wire(host, api) {
    if (host.__mkWired) return;
    host.__mkWired = true;
    /* "Make square" on a greyed tile: fetch, draw, file the copy, pick it, redraw the grid. A POST
       whose reply cannot be read comes back null; the copy is then found by its name in the folder. */
    function makeSquare(t, p) {
      var id = t.dataset.mkImgfix, cell = t.closest ? t.closest('.mk-imgcell') : null;
      var note = cell && cell.querySelector('[data-mk-imgfixnote]');
      var grid = t.closest ? t.closest('[data-mk-imggrid]') : null;
      var say = function (m) { if (note) note.textContent = m; };
      if (!api.imageSource || !api.squareSave) return;
      t.disabled = true;
      say('Making a square copy…');
      var want = '';
      return Promise.resolve(api.imageSource(p, id)).then(function (src) {
        if (!src || !src.ok) throw new Error((src && src.error) || 'Could not fetch the picture.');
        var mime = (String(src.data || '').match(/^data:([^;,]+)/) || [])[1] || '';
        return (api.squareImage || squareImage)(src.data, mime).then(function (sq) {
          want = squareName(src.name, sq.mime);
          return api.squareSave(p, id, sq);
        });
      }).then(function (r) {
        if (r) return r;
        return Promise.resolve(api.images(p)).then(function (list) {
          var hit = ((list && list.files) || []).filter(function (f) { return f.name === want; })[0];
          return hit ? { ok: true, url: hit.url, name: hit.name } : { ok: false, error: 'The copy may not have saved. Look in the vendor folder, then try again.' };
        });
      }).then(function (r) {
        if (!r || !r.ok) throw new Error((r && r.error) || 'The copy did not save.');
        api.apply(webDetailOp(api.program() || p, 'image', r.url));
        say('Done. Picked “' + r.name + '”.');
        if (grid && api.images) {
          return Promise.resolve(api.images(p)).then(function (list) {
            if (list && list.ok) grid.innerHTML = imageGridHtml(list, r.url);
          });
        }
      }).catch(function (err) {
        say(String((err && err.message) || err));
        t.disabled = false;
      });
    }
    /* The featured image preview reports its own shape against the spec. `load` does not bubble, so
       this listens in the capture phase. */
    host.addEventListener('load', function (e) {
      var img = e.target;
      if (!img || !img.dataset || !img.dataset.mkImgcheck) return;
      var note = img.parentNode && img.parentNode.querySelector('[data-mk-imgnote]');
      var bad = imageShapeProblem(img.naturalWidth, img.naturalHeight);
      if (note) note.textContent = bad || (img.naturalWidth + ' × ' + img.naturalHeight + ': the shape is right.');
      if (note) note.className = bad ? 'mk-warn' : 'mk-sub';
    }, true);
    host.addEventListener('error', function (e) {
      var img = e.target;
      if (!img || !img.dataset || !img.dataset.mkImgcheck) return;
      var note = img.parentNode && img.parentNode.querySelector('[data-mk-imgnote]');
      if (note) { note.textContent = 'This image cannot be opened. Share the file “anyone with the link”, or check the link.'; note.className = 'mk-warn'; }
    }, true);
    host.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('button') : null;
      if (!t || t.disabled || !host.contains(t)) return;
      var p = api.program();
      if (!p) return;
      if (t.dataset.mkCopyname) return copyName(t);
      if (t.dataset.mkPlan) return api.plan(t.dataset.mkPlan, t);
      if (t.dataset.mkImgchoose) return api.apply(webDetailOp(p, 'image', t.dataset.mkImgchoose));
      if (t.dataset.mkImgfix) return makeSquare(t, p);
      if (t.dataset.mkHeroprompt) {
        var box = t.parentNode && t.parentNode.querySelector('[data-mk-herobox]');
        if (!box) return;
        var hp = heroPrompt(p, planOf(p));
        if (!hp.ok) { box.innerHTML = '<div class="mk-warn">' + esc(hp.why) + '</div>'; return; }
        box.innerHTML = '<textarea readonly rows="12" style="width:100%" data-mk-heroText>' + esc(hp.text) + '</textarea>'
          + '<p class="mk-sub" role="status" data-mk-herostatus></p>';
        var ta = box.querySelector('textarea'), st = box.querySelector('[data-mk-herostatus]');
        var done = function (m) { if (st) st.textContent = m; };
        try {
          return navigator.clipboard.writeText(hp.text).then(function () { done('Copied. Paste it into the image generator.'); },
            function () { ta.select(); done('Select all and copy it from the box.'); });
        } catch (err) { ta.select(); return done('Select all and copy it from the box.'); }
      }
      if (t.dataset.mkImgpick) {
        var grid = t.closest('.mk-imgfld') && t.closest('.mk-imgfld').querySelector('[data-mk-imggrid]');
        if (!grid || !api.images) return;
        grid.innerHTML = '<p class="mk-sub" role="status">Looking in the vendor folder&hellip;</p>';
        t.disabled = true;
        return Promise.resolve(api.images(p)).then(function (r) { return r; }, function (err) {
          return { ok: false, error: 'Could not read the vendor folder: ' + String((err && err.message) || err) };
        }).then(function (r) {
          grid.innerHTML = imageGridHtml(r, (planOf(api.program() || p).d.web || {}).image);
          t.disabled = false;
        });
      }
      if (t.dataset.mkRadd) return api.apply(addRowOp(p, t.dataset.mkRadd, t.dataset.mkRpreset));
      if (t.dataset.mkRdel) return api.apply(removeRowOp(p, t.dataset.mkRitem, t.dataset.mkRow));
      if (t.dataset.mkRstore) return api.apply(toggleRowStoreOp(p, t.dataset.mkRitem, t.dataset.mkRow, t.dataset.mkRstore));
      if (t.dataset.mkVadd) return api.apply(addVdayOp(p));
      if (t.dataset.mkVdel) return api.apply(removeVdayOp(p, t.dataset.mkVdel));
      if (t.dataset.mkPick) return api.apply(toggleItemOp(p, t.dataset.mkPick));
      if (t.dataset.mkMoving) return api.moving(t.dataset.mkMoving);
      if (t.dataset.mkUnmove) return api.apply(dueOp(t.dataset.mkUnmove, null));
      if (t.dataset.mkTask) return api.tick(t.dataset.mkTask, !planOf(p).done[t.dataset.mkTask]);
    });
    host.addEventListener('change', function (e) {
      var t = e.target, p = api.program();
      if (!p || !t.dataset) return;
      if (halfTypedDate(t)) return;
      if (t.dataset.mkAssign) return api.assign ? api.assign(t.dataset.mkAssign, t.value) : api.apply(assignOp(p, t.dataset.mkAssign, t.value));
      if (t.dataset.mkRfield) return api.apply(setRowOp(p, t.dataset.mkRitem, t.dataset.mkRow, t.dataset.mkRfield, t.value));
      if (t.dataset.mkVday) return api.apply(setVdayOp(p, t.dataset.mkVday, t.dataset.mkVfield, t.value));
      if (t.dataset.mkTask) return api.tick(t.dataset.mkTask, t.checked);
      if (t.dataset.mkDue) return api.apply(dueOp(t.dataset.mkDue, t.value));
      if (t.dataset.mkItem === 'web') return api.apply(webDetailOp(p, t.dataset.mkField, t.value));
      if (t.dataset.mkItem) return api.apply(detailOp(p, t.dataset.mkItem, t.dataset.mkField, t.value));
    });
  }

  /* ── PHASE 2: the Calendar and Tasks views, and penciled brands ──────────────────────────────────
     A pencil holds a slot for a brand that has not signed up. It is NOT a program: it has no tasks, no
     kiosk card and no pay, and it lives in its own engine tab that nothing paying anybody reads. This
     file only draws pencils and builds the operations; the engine stores them. */
  function shortDate(s) {
    if (!ISO.test(String(s || ''))) return '';
    return new Date(toUtc(s)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
  }
  function dow(s) { return new Date(toUtc(s)).getUTCDay(); }
  function monthStart(today, offset) {
    var a = String(today).split('-'), d = new Date(Date.UTC(+a[0], +a[1] - 1 + (offset || 0), 1));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-01';
  }
  function hueOf(s) {
    var h = 0, t = String(s || '');
    for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) % 360;
    return h;
  }

  /* Bars: a program with a window, and every pencil. Programs take the top lanes so the official
     schedule reads as one line and pencils stack beneath it. */
  function barsOf(programs, pencils, ctx) {
    function byStart(a, b) { return a.start < b.start ? -1 : a.start > b.start ? 1 : 0; }
    var name = (ctx && ctx.storeName) || function (s) { return s; };
    /* Each dated vendor day is a one-day marker under the programs, opening its program. */
    var vdays = [];
    (programs || []).forEach(function (p) {
      if (!isOn(p, 'vday')) return;
      vdaysOf(p).forEach(function (v) {
        if (!ISO.test(String(v.date || ''))) return;
        vdays.push({ id: p.program_id, label: (p.vendor || p.program_name || 'Vendor') + ' at ' + (v.store ? name(v.store) : 'all stores')
                       + (v.time ? ', ' + v.time : ''), start: v.date, end: v.date, kind: 'vday' });
      });
    });
    /* Holiday sends are one-day markers too, on their send date. */
    ((ctx && ctx.holidays) || []).forEach(function (h) {
      if (!ISO.test(String(h.send_date || ''))) return;
      vdays.push({ id: h.holiday_id, label: h.name + ' (' + channelWords(h) + ')', start: h.send_date, end: h.send_date, kind: 'holiday' });
    });
    /* Standalone vendor days (a visit with no program) are the same one-day markers; they open their own dialog. */
    ((ctx && ctx.vdaysSolo) || []).forEach(function (v) {
      if (!ISO.test(String(v.date || ''))) return;
      var where = v.stores && v.stores.length ? v.stores.map(name).join(', ') : 'all stores';
      vdays.push({ id: v.vday_id, label: (v.brand || 'Vendor') + ' at ' + where + (v.time ? ', ' + v.time : ''),
                   start: v.date, end: v.date, kind: 'vday', solo: true });
    });
    vdays.sort(byStart);
    var bars = (programs || []).filter(function (p) {
      return ISO.test(String(p.start_date || '')) && ISO.test(String(p.end_date || '')) && p.end_date >= p.start_date;
    }).map(function (p) {
      return { id: p.program_id, label: p.vendor || p.program_name || 'Program', start: p.start_date, end: p.end_date,
               kind: p.status === 'active' ? 'run' : p.status === 'closed' ? 'done' : 'draft' };
    }).sort(byStart);
    var pens = (pencils || []).filter(function (x) {
      return ISO.test(String(x.start_date || '')) && ISO.test(String(x.end_date || '')) && x.end_date >= x.start_date;
    }).map(function (x) {
      return { id: x.pencil_id, label: x.brand, start: x.start_date, end: x.end_date, kind: 'pencil' };
    }).sort(byStart);
    return bars.concat(vdays, pens);
  }
  function assignLanes(bars) {
    var lanes = [];
    bars.forEach(function (b) {
      var l = 0;
      while (lanes[l] && lanes[l].some(function (o) { return o.start <= b.end && o.end >= b.start; })) l++;
      (lanes[l] = lanes[l] || []).push(b);
      b.lane = l;
    });
    return bars;
  }

  /* What else is running or penciled in that window. Warns; it never blocks. */
  function overlapNames(programs, pencils, start, end, skipId) {
    var names = [];
    (programs || []).forEach(function (p) {
      if (p.status !== 'closed' && p.start_date && p.end_date && p.start_date <= end && p.end_date >= start) names.push(p.vendor || p.program_name);
    });
    (pencils || []).forEach(function (x) {
      if (x.pencil_id !== skipId && x.start_date <= end && x.end_date >= start) names.push(x.brand + ' (penciled)');
    });
    return names;
  }
  function overlapHtml(programs, pencils, start, end, skipId) {
    var o = start && end ? overlapNames(programs, pencils, start, end, skipId) : [];
    return o.length ? '<div class="mk-warn">Also in this period: ' + esc(o.join(', ')) + '.</div>' : '';
  }

  function weekHtml(ws, mo, bars, ctx) {
    var we = addDays(ws, 6), h = '<div class="mk-wk"><div class="bg">', i;
    for (i = 0; i < 7; i++) {
      var d = addDays(ws, i), out = +d.slice(5, 7) !== mo;
      h += '<button type="button" tabindex="-1" aria-label="Pencil a brand around ' + esc(shortDate(d)) + '" data-mk-day="' + d + '"'
        + ' class="' + (out ? 'out ' : '') + (d === ctx.today ? 'today' : '') + '"' + (ctx.canEdit && !out ? '' : ' disabled') + '></button>';
    }
    h += '</div>';
    for (i = 0; i < 7; i++) {
      var d2 = addDays(ws, i), inMonth = +d2.slice(5, 7) === mo;
      h += '<div class="dn" style="grid-column:' + (i + 1) + (inMonth ? '' : ';visibility:hidden') + '">' + (+d2.slice(8, 10)) + '</div>';
    }
    bars.forEach(function (b) {
      if (b.end < ws || b.start > we) return;
      var s = Math.max(0, daysBetween(ws, b.start)), e = Math.min(6, daysBetween(ws, b.end));
      var cls = 'mk-vb ' + b.kind + (b.start >= ws ? ' l' : '') + (b.end <= we ? ' r' : '');
      var act = b.kind === 'pencil' ? 'data-mk-pencil="' + esc(b.id) + '"'
        : b.solo ? 'data-mk-svday="' + esc(b.id) + '"'
        : b.kind === 'holiday' ? 'data-mk-holiday="' + esc(b.id) + '"' : 'data-mk-open="' + esc(b.id) + '"';
      var word = b.kind === 'pencil' ? 'Penciled, not official' : b.kind === 'vday' ? 'Vendor day' : b.kind === 'holiday' ? 'Holiday send'
        : b.kind === 'run' ? 'Running' : b.kind === 'done' ? 'Closed' : 'Draft';
      h += '<button type="button" class="' + cls + '" ' + act + ' style="--h:' + hueOf(b.label) + ';grid-column:' + (s + 1) + '/' + (e + 2) + ';grid-row:' + (2 + b.lane) + '"'
        + ' title="' + esc(b.label + ' · ' + word + ' · ' + shortDate(b.start) + ' to ' + shortDate(b.end)) + '">'
        + (b.kind === 'pencil' ? '&#9998; ' : b.kind === 'vday' ? '&#9733; ' : b.kind === 'holiday' ? '&#9993; ' : '') + esc(b.label) + '</button>';
    });
    return h + '</div>';
  }

  /* Three months, as whole weeks, with one bar per program across the days of each week it spans.
     ctx: { today, canEdit, offset }. */
  function calendarHtml(programs, pencils, ctx) {
    var offset = ctx.offset || 0, months = [0, 1, 2].map(function (n) { return monthStart(ctx.today, offset + n); });
    var first = months[0], gridStart = addDays(first, -dow(first));
    var lastM = months[2], lastD = addDays(monthStart(lastM, 1), -1);
    var gridEnd = addDays(lastD, 6 - dow(lastD));
    var bars = assignLanes(barsOf(programs, pencils, ctx).filter(function (b) { return b.end >= gridStart && b.start <= gridEnd; }));
    var legend = '<div class="mk-legend"><span><i class="lg run"></i>Running</span><span><i class="lg draft"></i>Draft</span>'
      + '<span><i class="lg done"></i>Closed</span><span><i class="lg vday"></i>Vendor day</span><span><i class="lg holiday"></i>Holiday send</span>'
      + '<span><i class="lg pencil"></i>Penciled, not official</span></div>';
    var nav = '<span class="mk-seg"><button type="button" data-mk-nav="-1" aria-label="Earlier">&lsaquo;</button>'
      + '<button type="button" data-mk-nav="0">Today</button><button type="button" data-mk-nav="1" aria-label="Later">&rsaquo;</button></span>';
    var body = months.map(function (m) {
      var mo = +m.slice(5, 7), ws = addDays(m, -dow(m)), weeks = '', lastDay = addDays(monthStart(m, 1), -1);
      while (ws <= lastDay) { weeks += weekHtml(ws, mo, bars, ctx); ws = addDays(ws, 7); }
      var label = new Date(toUtc(m)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
      return '<div class="mk-month"><h3>' + esc(label) + '</h3><div class="mk-dow">'
        + ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(function (d) { return '<span>' + d + '</span>'; }).join('')
        + '</div>' + weeks + '</div>';
    }).join('');
    return '<div class="mk-row2"><h3 class="mk-h" style="margin:0">Calendar</h3><div class="mk-row2 mk-acts">' + nav
      + (ctx.canEdit ? '<button type="button" class="gx-btn" data-mk-act="svadd">&#9733; Vendor day</button>'
        + '<button type="button" class="gx-btn" data-mk-act="holadd">&#9993; Holiday send</button>'
        + '<button type="button" class="gx-btn gx-btn-green" data-mk-act="penadd">&#9998; Pencil a brand</button>' : '') + '</div></div>'
      + legend + '<p class="mk-sub">' + (ctx.canEdit ? 'Click an empty day to pencil a brand there. ' : '') + 'Click a bar to open it.</p>'
      + '<div class="mk-cal-scroll"><div class="mk-cal">' + body + '</div></div>';
  }

  /* ── Tasks across every program, grouped by who owns them ──────────────────────────────────────
     Open tasks only, from programs that have a marketing plan and are not closed. The same derived
     tasks as the program screen, so a date moved there is moved here. */
  /* A holiday send's tasks come into view a month ahead (Sky, 2026-11-30): a holiday added for next
     spring keeps its Calendar marker, but its tasks stay off the list until its send date is within
     HOLIDAY_LEAD_DAYS. Only the across-everything list is gated; the holiday's own dialog still shows
     them, and a task already overdue is always shown. */
  var HOLIDAY_LEAD_DAYS = 31;
  function holidayInView(p, today) {
    if (!p.holiday || !ISO.test(String(today || '')) || !ISO.test(String(p.start_date || ''))) return true;
    return p.start_date <= addDays(today, HOLIDAY_LEAD_DAYS);
  }
  function openTasksAcross(programs, opts, today) {
    var out = [];
    (programs || []).forEach(function (p) {
      if (!hasPlan(p) || p.status === 'closed') return;
      if (!holidayInView(p, today)) return;
      groupTasks(tasksOf(p, opts)).forEach(function (g) { if (g.open) out.push({ p: p, g: g }); });
    });
    return out;
  }
  function tasksAcrossHtml(programs, ctx) {
    var opts = { stores: ctx.stores.map(function (s) { return s.store_id; }) };
    var rows = openTasksAcross(programs, opts, ctx.today), ro = ctx.canEdit ? '' : ' disabled';
    var owners = ['INV', 'DIR', 'SKY', 'MGR', 'VEN'];
    var seg = '<span class="mk-seg"><button type="button" data-mk-owner=""' + (ctx.owner ? '' : ' class="is-on"') + '>Everyone</button>'
      + owners.slice(0, 4).map(function (o) {
          return '<button type="button" data-mk-owner="' + o + '"' + (ctx.owner === o ? ' class="is-on"' : '') + '>' + esc(OWNERS[o]) + '</button>';
        }).join('') + '</span>';
    var shown = rows.filter(function (r) { return !ctx.owner || r.g.own === ctx.owner; });
    var groups = owners.map(function (o) {
      var mine = shown.filter(function (r) { return r.g.own === o; }).sort(function (a, b) {
        if (a.g.due === b.g.due) return 0;
        if (!a.g.due) return 1;
        if (!b.g.due) return -1;
        return a.g.due < b.g.due ? -1 : 1;
      });
      if (!mine.length) return '';
      return '<div class="mk-phase">' + esc(OWNERS[o]) + '<span>' + mine.length + '</span></div>' + mine.map(function (r) {
        var g = r.g, p = r.p, sub = [esc(p.vendor || p.program_name)];
        if (g.item) sub.push(esc(ITEMS[g.item].t));
        if (g.each) sub.push('each store: ' + (g.rows.length - g.open) + ' of ' + g.rows.length);
        var pid = esc(p.program_id);
        if (p.holiday) sub.splice(1, 0, 'Holiday send');
        var box = g.each ? '<span></span>'
          : '<input type="checkbox" data-mk-xtask="' + esc(g.key) + '" data-mk-prog="' + pid + '"' + ro + ' aria-label="Mark done">';
        var stores = !g.each ? '' : '<div class="mk-task-stores">' + g.rows.map(function (t) {
          return '<button type="button" class="mk-store-tick' + (t.done ? ' on' : '') + '" data-mk-xtask="' + esc(t.key) + '" data-mk-prog="' + pid + '"'
            + ' aria-pressed="' + (t.done ? 'true' : 'false') + '"' + ro + '>' + esc(ctx.storeName(t.store)) + '</button>';
        }).join('') + '</div>';
        /* Mike runs the blast cycle from here, so the campaign name is copyable here too. */
        var bname = g.id === 'blast.copy' ? blastNameHtml(p, ctx) : '';
        return '<div class="mk-task">' + box + '<span class="tx">' + esc(g.text) + '<small>' + sub.join(' · ') + '</small>' + stores + bname + '</span>'
          + (p.holiday ? '<button type="button" class="mk-link" data-mk-holiday="' + pid + '" title="Open this holiday send">Open</button>'
            : '<button type="button" class="mk-link" data-mk-open="' + pid + '" title="Open this program">Open</button>') + dueHtml(g, ctx.today) + '</div>';
      }).join('');
    }).join('');
    return '<div class="mk-row2"><div><h3 class="mk-h">Open tasks, every program</h3>'
      + '<p class="mk-sub mk-tight">Soonest first within each person. Tick one off here or on its program.</p></div>' + seg + '</div>'
      + '<div class="mk-card">' + (groups || '<p class="mk-sub">Nothing open.</p>') + '</div>';
  }

  /* ── Holiday sends ───────────────────────────────────────────────────────────────────────────────
     A holiday blast of our own: name, send date, email and/or text, note. NOT a program: it lives in
     the engine's own `holidays` tab, which nothing that pays anybody or feeds a kiosk reads. On the
     screen it is read AS a program that has only its blast items picked, so its tasks, dates,
     ticks and hand-offs are the vendor programs' own code: holidayProgram builds that view on every
     read, and only done / due / own are ever stored. Its program_id is the holiday's own id. */
  var CHANNEL_WORDS = { email: 'Email', sms: 'Text' };
  function channelWords(h) {
    return (h.channels || []).map(function (c) { return CHANNEL_WORDS[c] || c; }).join(' + ') || 'no channel';
  }
  function holidayProgram(h) {
    var m = h.marketing_json || {}, sel = {}, d = {};
    (h.channels || []).forEach(function (c) {
      if (!CHANNEL_WORDS[c]) return;
      sel[c] = true;
      d[c] = h.send_date ? { date: h.send_date } : {};
    });
    /* The blast hook is the one detail a holiday stores (its Dutchie campaign name). */
    if (m.d && m.d.blast && m.d.blast.hook) d.blast = { hook: m.d.blast.hook };
    return { program_id: h.holiday_id, holiday: true, vendor: h.name, program_name: h.name, status: 'active',
             start_date: h.send_date, end_date: h.send_date, stores_json: [], note: h.note || '',
             marketing_json: { v: 1, sel: sel, d: d, done: m.done || {}, due: m.due || {}, own: m.own || {} } };
  }

  /* SUGGESTED SEND DATE (Sky, 2026-11-02): the cycle is built around a Monday send, so a holiday's
     send goes out the Monday BEFORE the holiday. Naming a known holiday fills that date in; any other
     date that is not a Monday gets the Monday before it offered. Only ever a suggestion: the person
     typing can set any date. Holidays are matched by name, each with its own date rule. */
  function nthWeekday(y, month, weekday, n) {   /* month 1-12, weekday 0=Sun; n<0 counts from the end */
    var first = y + '-' + pad(month) + '-01';
    if (n > 0) return addDays(first, (weekday - dow(first) + 7) % 7 + (n - 1) * 7);
    var last = addDays(monthStart(first, 1), -1);
    return addDays(last, -((dow(last) - weekday + 7) % 7));
  }
  var KNOWN_HOLIDAYS = [
    [/green wednesday/i, 'Green Wednesday', function (y) { return addDays(nthWeekday(y, 11, 4, 4), -1); }],
    [/black friday/i, 'Black Friday', function (y) { return addDays(nthWeekday(y, 11, 4, 4), 1); }],
    [/thanksgiving/i, 'Thanksgiving', function (y) { return nthWeekday(y, 11, 4, 4); }],
    [/christmas eve/i, 'Christmas Eve', function (y) { return y + '-12-24'; }],
    [/christmas|xmas/i, 'Christmas', function (y) { return y + '-12-25'; }],
    [/new year'?s eve|\bnye\b/i, 'New Year’s Eve', function (y) { return y + '-12-31'; }],
    [/valentine/i, 'Valentine’s Day', function (y) { return y + '-02-14'; }],
    [/4\/?20|four.?twenty/i, '4/20', function (y) { return y + '-04-20'; }],
    [/memorial day/i, 'Memorial Day', function (y) { return nthWeekday(y, 5, 1, -1); }],
    [/independence|4th of july|fourth of july|july 4/i, 'the Fourth of July', function (y) { return y + '-07-04'; }],
    [/labor day/i, 'Labor Day', function (y) { return nthWeekday(y, 9, 1, 1); }],
    [/halloween/i, 'Halloween', function (y) { return y + '-10-31'; }]
  ];
  /* The Monday strictly before a day (a Monday holiday sends the Monday a week earlier). */
  function mondayBefore(day) {
    if (!ISO.test(String(day || ''))) return '';
    return addDays(day, -((dow(day) + 6) % 7 || 7));
  }
  /* A known holiday's next date on or after today, by name. */
  function holidayOn(name, today) {
    var hit = KNOWN_HOLIDAYS.filter(function (h) { return h[0].test(String(name || '')); })[0];
    if (!hit || !ISO.test(String(today || ''))) return null;
    var y = +today.slice(0, 4), day = hit[2](y);
    if (day < today) day = hit[2](y + 1);
    return { label: hit[1], day: day };
  }
  /* { date, text }: what to suggest for this name and typed date, or null when nothing to say. The
     date is filled in by the screen only while the box is empty or still holds its own suggestion. */
  function sendSuggestion(name, typed, today) {
    var h = holidayOn(name, today);
    if (h) {
      var send = mondayBefore(h.day);
      return { date: send, text: 'Suggested: ' + niceDate(send) + ', the Monday before ' + h.label + ' (' + niceDate(h.day) + ').' };
    }
    if (ISO.test(String(typed || '')) && dow(typed) !== 1) {
      var mon = mondayBefore(typed);
      return { date: mon, text: 'Blasts go out on a Monday. Suggested: ' + niceDate(mon) + '.' };
    }
    return null;
  }
  function suggestionHtml(s, typed) {
    if (!s || s.date === typed) return s ? '<span>' + esc(s.text) + '</span>' : '';
    return '<span>' + esc(s.text) + '</span> <button type="button" class="mk-link" data-mk-act="holsuggest" data-mk-id="' + esc(s.date) + '">Use it</button>';
  }

  /* ctx: { today, canEdit, moving, storeName, error }. h null = a new one. */
  function holidayDialogHtml(h, ctx) {
    var on = function (c) { return !h || (h.channels || []).indexOf(c) >= 0; };
    var ro = ctx.canEdit ? '' : ' disabled';
    var html = '<h3 class="mk-h">&#9993; ' + (h ? esc(h.name) : 'New holiday send') + '</h3>'
      + '<p class="mk-sub">Our own email or text blast. It is not a vendor program: no pay, no kiosk, nothing in the status roll. '
      + 'Its tasks count back from the send date.</p>'
      + '<label class="mk-fld">Name<input id="mkHfName" type="text" maxlength="80" placeholder="For example: Thanksgiving" value="' + esc(h ? h.name : '') + '"' + ro + '></label>'
      + '<div class="mk-2col"><label class="mk-fld">Send date<input id="mkHfDate" type="date" value="' + esc(h ? h.send_date : '') + '"' + ro + '></label>'
      + '<div class="mk-fld">Channels<div class="mk-hf-ch">'
      + Object.keys(CHANNEL_WORDS).map(function (c) {
          return '<label><input type="checkbox" data-mk-hfch="' + c + '"' + (on(c) ? ' checked' : '') + ro + '> ' + CHANNEL_WORDS[c] + '</label>';
        }).join(' ') + '</div></div></div>'
      + '<p class="mk-sub mk-hf-hint" id="mkHfHint">' + (ctx.canEdit ? suggestionHtml(sendSuggestion(h ? h.name : '', h ? h.send_date : '', ctx.today), h ? h.send_date : '') : '') + '</p>'
      + '<label class="mk-fld">Note (optional)<input id="mkHfNote" type="text" maxlength="300" value="' + esc(h ? h.note : '') + '"' + ro + '></label>'
      + '<div id="mkPfWarn">' + (ctx.error ? '<div class="mk-warn">' + esc(ctx.error) + '</div>' : '') + '</div>';
    if (h) {
      var hp = holidayProgram(h), groups = groupTasks(tasksOf(hp, {}));
      html += '<div class="mk-phase">Tasks<span>' + groups.filter(function (g) { return g.open; }).length + ' open of ' + groups.length + '</span></div>'
        + groups.filter(function (g) { return g.open; }).map(function (g) { return taskHtml(g, hp, ctx); }).join('')
        + completedTasksHtml(groups, hp, ctx);
    }
    html += ctx.canEdit
      ? '<div class="mk-dlg-act"><button type="button" class="gx-btn gx-btn-green" data-mk-act="holsave" data-mk-id="' + esc(h ? h.holiday_id : '') + '">' + (h ? 'Save changes' : 'Add it') + '</button>'
        + (h ? '<button type="button" class="gx-btn" data-mk-act="holcancel" data-mk-id="' + esc(h.holiday_id) + '">Cancel this send</button>' : '')
        + '<button type="button" class="gx-btn" data-mk-act="dlgclose">Close</button></div>'
      : '<div class="mk-dlg-act"><button type="button" class="gx-btn" data-mk-act="dlgclose">Close</button></div>';
    return html + '<div class="mk-status" data-mk-status role="status"></div>';
  }

  /* ── Standalone vendor days ──────────────────────────────────────────────────────────────────────
     A vendor visiting a store with no SPIFF program behind it: brand, store(s), date, time, note. NOT a
     program: it lives in the engine's own `vendor_days` tab, which nothing that pays anybody or feeds
     a kiosk reads. It reaches the shared Marketing Calendar, and the deals page on its own as soon as it
     is saved with "Show on the deals page" on (the default; Sky, 2026-11-06). Only its deal and offer
     WORDING waits for Sky, Mike or Tawny to approve it (the engine signs that with the session; a
     change to the brand or copy by anyone else clears it); until then the day shows without it.
     ctx: { today, canEdit, stores:[{store_id,name}], approver, error }. v null = a new one. */
  var VDAY_APPROVERS = ['sky', 'mike', 'tawny'];
  function vdayCopyWarning(brand, web) {
    var bad = copyProblem([brand, web && web.deal, web && web.offer]);
    if (bad) return 'This breaks the OLCC copy rules ("' + bad + '"). It will not be published until it is reworded.';
    return lengthProblem({ deal: web && web.deal, offer: web && web.offer }, []);
  }
  /* THE LOGO A STANDALONE VENDOR DAY WILL CARRY ON THE DEALS PAGE (Sky, 2026-11-05). The engine links
     the brand's Vendors row and refuses to publish a day whose brand has no logo (wixVdayLogoProblem_
     in Code.gs); this tells the form the same thing BEFORE anyone saves, from SPIFF's own copy of the
     brands (the Deals page view's site_deals list). `vendors` null = not loaded yet. `brands` is GX
     Core's registry, for other spellings ("Gron" finds "Grön"). Returns
     { state: 'blank'|'checking'|'ok'|'waiting'|'nologo'|'missing', brand, src }. */
  function logoFold(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function logoSrc(v) {
    var m = /^wix:image:\/\/v1\/([^/]+)\//.exec(String(v || ''));
    return m ? 'https://static.wixstatic.com/media/' + m[1] : '';
  }
  function vdayLogoStatus(brand, vendors, brands) {
    var want = logoFold(brand);
    if (!want) return { state: 'blank', brand: '' };
    if (!Array.isArray(vendors)) return { state: 'checking', brand: brand };
    var names = [want];
    (brands || []).forEach(function (b) {
      var all = [b.display_name].concat(b.aliases || []).map(logoFold);
      if (all.indexOf(want) >= 0) names = names.concat(all);
    });
    var hit = vendors.filter(function (s) { return s.kind !== 'week' && names.indexOf(logoFold(s.brand)) >= 0; })[0];
    if (!hit) return { state: 'missing', brand: brand };
    var src = logoSrc(hit.logo_wide) || logoSrc(hit.logo);
    if (!String(hit.logo || '').trim() && !String(hit.logo_wide || '').trim()) return { state: 'nologo', brand: hit.brand };
    /* On the page already (adopted or published: it has a Wix id), or approved and going up next hour. */
    var approved = VDAY_APPROVERS.indexOf(String(hit.approved_by || '').toLowerCase()) >= 0;
    if (!hit.wix_id && !approved) return { state: 'waiting', brand: hit.brand, src: src };
    return { state: 'ok', brand: hit.brand, src: src };
  }
  /* A button that has started a save says so and takes no second click until the engine answers (Sky,
     2026-11-05: nothing moved after "Add it", so people clicked again). Returns stop(), which puts the
     button back if it is still on the screen; a repaint that replaced it needs nothing. Used by the
     dialogs here and by the Deals page view (site.js). */
  function busyButton(btn, label) {
    if (!btn || btn.disabled) return function () {};
    var was = btn.innerHTML;
    btn.disabled = true; btn.classList.add('is-busy'); btn.setAttribute('aria-busy', 'true');
    btn.innerHTML = '<span class="mk-spin" aria-hidden="true"></span>' + esc(label || 'Saving…');
    return function () {
      if (!btn.isConnected) return;
      btn.disabled = false; btn.classList.remove('is-busy'); btn.removeAttribute('aria-busy'); btn.innerHTML = was;
    };
  }
  function vdayLogoHtml(st, canEdit) {
    if (!st || st.state === 'blank') return '';
    if (st.state === 'checking') return '<p class="mk-sub mk-sv-logo">Checking the brand\'s logo for the deals page…</p>';
    var add = canEdit ? ' <button type="button" class="gx-btn" data-mk-act="svlogo">' + (st.state === 'waiting' ? 'Open the brand' : 'Add the logo') + '</button>' : '';
    if (st.state === 'ok') {
      return '<div class="mk-sv-logo mk-sv-logo-ok">' + (st.src ? '<img src="' + esc(st.src) + '" alt="' + esc(st.brand) + ' logo">' : '')
        + '<span>The deals page shows the ' + esc(st.brand) + ' logo from Deals page ▸ Brands and logos.</span></div>';
    }
    var why = st.state === 'missing' ? 'The deals page has no logo for ' + esc(st.brand) + ' yet.'
            : st.state === 'nologo' ? esc(st.brand) + ' is on the deals page brand list, but with no logo yet.'
            : esc(st.brand) + '\'s logo is saved but not approved yet.';
    return '<div class="mk-warn mk-sv-logo">' + why + ' This vendor day stays off the website until '
      + (st.state === 'waiting' ? 'Sky, Mike or Tawny approves the brand' : 'a logo is added') + '.' + add + '</div>';
  }

  function vendorDayDialogHtml(v, ctx) {
    var ro = ctx.canEdit ? '' : ' disabled', web = (v && v.web) || { on: true };   // a new day goes on the page by default
    var picked = (v && v.stores) || [];
    var html = '<h3 class="mk-h">&#9733; ' + (v ? esc(v.brand) + ' vendor day' : 'New vendor day') + '</h3>'
      + '<p class="mk-sub">A vendor visiting a store with no SPIFF program behind it. No goals, no payout, no kiosk card. '
      + 'It goes on the shared Marketing Calendar.</p>'
      + '<label class="mk-fld">Brand<input id="mkVfBrand" type="text" maxlength="80" placeholder="For example: Grön" value="' + esc(v ? v.brand : '') + '"' + ro + '></label>'
      + '<div class="mk-fld">Stores <span class="mk-sub" style="display:inline">(none ticked = every store)</span><div class="mk-hf-ch mk-sv-st">'
      + (ctx.stores || []).map(function (s) {
          return '<label><input type="checkbox" data-mk-vfst="' + esc(s.store_id) + '"' + (picked.indexOf(s.store_id) >= 0 ? ' checked' : '') + ro + '> ' + esc(s.name) + '</label>';
        }).join(' ') + '</div></div>'
      + '<div class="mk-2col"><label class="mk-fld">Date<input id="mkVfDate" type="date" value="' + esc(v ? v.date : '') + '"' + ro + '></label>'
      + '<label class="mk-fld">Time<input id="mkVfTime" type="text" maxlength="40" placeholder="For example: 1-3:30" value="' + esc(v ? v.time : '') + '"' + ro + '></label></div>'
      + '<label class="mk-fld">Note (optional)<input id="mkVfNote" type="text" maxlength="300" value="' + esc(v ? v.note : '') + '"' + ro + '></label>'
      + '<div class="mk-fld"><label><input type="checkbox" id="mkVfWeb"' + (web.on ? ' checked' : '') + ro + '> Show on the deals page (greencrosscanna.com/deals)</label></div>'
      + '<div id="mkVfWebBox"' + (web.on ? '' : ' hidden') + '>'
      + '<div id="mkVfLogo">' + vdayLogoHtml(ctx.logo, ctx.canEdit) + '</div>'
      + '<div class="mk-2col"><label class="mk-fld">Deal<input id="mkVfDeal" type="text" maxlength="60" placeholder="For example: 30% OFF" value="' + esc(web.deal || '') + '"' + ro + '></label>'
      + '<label class="mk-fld">Offer details<input id="mkVfOffer" type="text" maxlength="200" placeholder="For example: all Grön, in store, this store and time only" value="' + esc(web.offer || '') + '"' + ro + '></label></div>'
      + (ctx.approver
          ? '<div class="mk-fld"><label><input type="checkbox" id="mkVfApprove"' + (v && v.approved_by ? ' checked' : '') + ro + '> Approve the deal wording for the public page</label></div>'
            + '<p class="mk-sub">The day itself goes on the page as soon as it is saved. The deal and offer wording shows once approved.</p>'
          : '<p class="mk-sub" id="mkVfApproval">' + (v && v.approved_by
              ? 'Deal wording approved by ' + esc(v.approved_by) + '.'
              : 'The day goes on the page as soon as it is saved. The deal and offer wording shows once Sky, Mike or Tawny approves it. Changing the wording takes the approval off.') + '</p>')
      + '</div>'
      + '<div id="mkVfWarn">' + (ctx.error ? '<div class="mk-warn">' + esc(ctx.error) + '</div>' : '') + '</div>';
    html += ctx.canEdit
      ? '<div class="mk-dlg-act"><button type="button" class="gx-btn gx-btn-green" data-mk-act="svsave" data-mk-id="' + esc(v ? v.vday_id : '') + '">' + (v ? 'Save changes' : 'Add it') + '</button>'
        + (v ? '<button type="button" class="gx-btn" data-mk-act="svcancel" data-mk-id="' + esc(v.vday_id) + '">Cancel this vendor day</button>' : '')
        + '<button type="button" class="gx-btn" data-mk-act="dlgclose">Close</button></div>'
      : '<div class="mk-dlg-act"><button type="button" class="gx-btn" data-mk-act="dlgclose">Close</button></div>';
    return html + '<div class="mk-status" data-mk-status role="status"></div>';
  }

  /* ── Penciled brands ─────────────────────────────────────────────────────────────────────────── */
  function pencilListHtml(pencils, ctx) {
    if (!pencils || !pencils.length) return '';
    return '<div class="mk-label">Penciled <span>' + pencils.length + ' holding a slot, not official</span></div>'
      + '<div class="mk-rows mk-pen-rows">' + pencils.slice().sort(function (a, b) { return a.start_date < b.start_date ? -1 : 1; }).map(function (x) {
          var past = x.start_date <= ctx.today;
          return '<div class="mk-row" data-mk-pencil="' + esc(x.pencil_id) + '" tabindex="0" role="button">'
            + '<div><div class="n">&#9998; ' + esc(x.brand) + '</div><div class="s">' + esc(niceDate(x.start_date)) + ' &rarr; ' + esc(niceDate(x.end_date)) + '</div></div>'
            + '<div class="s">' + esc(x.note || '') + '</div>'
            + '<span class="mk-pill mk-pen-pill">' + (past ? 'STARTED, NOT LOCKED' : 'PENCILED') + '</span></div>';
        }).join('') + '</div>';
  }

  function periodOptions(periods, selected, useEnd) {
    return periods.map(function (q) {
      var v = useEnd ? q.end : q.start;
      return '<option value="' + v + '"' + (v === selected ? ' selected' : '') + '>' + esc(shortDate(q.start) + ' – ' + shortDate(q.end)) + '</option>';
    }).join('');
  }
  function periodAround(periods, day) {
    var hit = null;
    periods.forEach(function (q) { if (day && q.start <= day && q.end >= day) hit = q; });
    return hit || periods[0];
  }

  /* ctx: { periods:[{start,end}] ascending, programs, pencils, day, error } */
  function pencilFormHtml(ctx) {
    var q = periodAround(ctx.periods, ctx.day);
    return '<h3 class="mk-h">Pencil a brand</h3><p class="mk-sub">Holds the slot on the calendar. It stays unofficial until someone locks it in: no tasks, nothing on kiosks, nothing in pay.</p>'
      + '<label class="mk-fld">Brand<input id="mkPfBrand" type="text" maxlength="80" placeholder="Brand name"></label>'
      + '<div class="mk-2col"><label class="mk-fld">First pay period<select id="mkPfFirst" data-mk-pf>' + periodOptions(ctx.periods, q.start, false) + '</select></label>'
      + '<label class="mk-fld">Last pay period<select id="mkPfLast" data-mk-pf>' + periodOptions(ctx.periods, q.end, true) + '</select></label></div>'
      + '<label class="mk-fld">Note (optional)<input id="mkPfNote" type="text" maxlength="300" placeholder="For example: waiting on their budget"></label>'
      + '<div id="mkPfWarn">' + (ctx.error ? '<div class="mk-warn">' + esc(ctx.error) + '</div>' : '') + overlapHtml(ctx.programs, ctx.pencils, q.start, q.end) + '</div>'
      + '<div class="mk-dlg-act"><button type="button" class="gx-btn gx-btn-green" data-mk-act="pensave">Pencil it in</button>'
      + '<button type="button" class="gx-btn" data-mk-act="dlgclose">Cancel</button></div>';
  }

  /* A slot that has started is not activated or moved: it says so, and offers new dates to lock in. */
  function pencilDetailHtml(x, ctx) {
    var past = x.start_date <= ctx.today, h = '';
    h += '<h3 class="mk-h">&#9998; ' + esc(x.brand) + '</h3><p class="mk-sub">Penciled for ' + esc(shortDate(x.start_date)) + ' – ' + esc(shortDate(x.end_date))
      + ' by ' + esc(x.created_by || 'someone') + (x.created_at ? ' on ' + esc(shortDate(x.created_at.slice(0, 10))) : '') + '. Not official yet.</p>';
    if (x.note) h += '<p class="mk-note">' + esc(x.note) + '</p>';
    var win = '';
    if (past) {
      var fut = ctx.periods.filter(function (q) { return q.start > ctx.today; });
      var span = 1;
      ctx.periods.forEach(function (q, i) { if (q.start === x.start_date) ctx.periods.forEach(function (r, j) { if (r.end === x.end_date) span = j - i + 1; }); });
      var firstIdx = fut.length ? ctx.periods.indexOf(fut[0]) : 0, lastIdx = Math.min(ctx.periods.length - 1, firstIdx + Math.max(1, span) - 1);
      h += '<div class="mk-warn">This slot has already started. It has not been activated and will not be. Lock it in with new dates, or release it.</div>';
      win = '<div class="mk-2col"><label class="mk-fld">New first pay period<select id="mkLkFirst">' + periodOptions(ctx.periods, ctx.periods[firstIdx].start, false) + '</select></label>'
        + '<label class="mk-fld">New last pay period<select id="mkLkLast">' + periodOptions(ctx.periods, ctx.periods[lastIdx].end, true) + '</select></label></div>';
    }
    h += overlapHtml(ctx.programs, ctx.pencils, x.start_date, x.end_date, x.pencil_id) + win;
    h += '<div id="mkPfWarn">' + (ctx.error ? '<div class="mk-warn">' + esc(ctx.error) + '</div>' : '') + '</div>';
    h += ctx.canEdit
      ? '<div class="mk-dlg-act"><button type="button" class="gx-btn gx-btn-green" data-mk-act="penlock" data-mk-id="' + esc(x.pencil_id) + '">Lock it in</button>'
        + '<button type="button" class="gx-btn" data-mk-act="penrelease" data-mk-id="' + esc(x.pencil_id) + '">Release the slot</button>'
        + '<button type="button" class="gx-btn" data-mk-act="dlgclose">Close</button></div>'
        + '<p class="mk-sub" style="margin:12px 0 0">Locking in makes this a draft program with no payout set yet. Its marketing tasks and dates start from there.</p>'
      : '<div class="mk-dlg-act"><button type="button" class="gx-btn" data-mk-act="dlgclose">Close</button></div><p class="mk-sub" style="margin:12px 0 0">Sign in as an editor to lock it in or release it.</p>';
    return h;
  }

  /* Clicks for the Calendar, Tasks and pencil dialog, delegated so a repaint keeps working. */
  function wireViews(host, api) {
    if (host.__mkViewsWired) return;
    host.__mkViewsWired = true;
    host.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('button,[data-mk-pencil],[data-mk-holiday],[data-mk-svday],[data-mk-open],[data-mk-view]') : null;
      if (!t || t.disabled || !host.contains(t)) return;
      var d = t.dataset;
      if (d.mkCopyname) return copyName(t);
      if (d.mkView) return api.view(d.mkView);
      if (d.mkNav !== undefined) return api.nav(+d.mkNav);
      if (d.mkOwner !== undefined) return api.owner(d.mkOwner);
      if (d.mkXtask) return api.tick(d.mkProg, d.mkXtask, t.tagName === 'INPUT' ? t.checked : !t.classList.contains('on'));
      if (d.mkDay) return api.penAdd(d.mkDay);
      if (d.mkAct) return api.act(d.mkAct, d.mkId || '');
      if (d.mkPencil) return api.pencil(d.mkPencil);
      if (d.mkHoliday) return api.holiday(d.mkHoliday);
      if (d.mkSvday) return api.svday(d.mkSvday);
      if (d.mkOpen) return api.open(d.mkOpen);
    });
    host.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || !t.dataset) return;
      if (t.dataset.mkXtask && t.type === 'checkbox') return api.tick(t.dataset.mkProg, t.dataset.mkXtask, t.checked);
      if (t.dataset.mkPf !== undefined) return api.pfChange();
      if (t.id === 'mkVfWeb' && api.svweb) return api.svweb(t.checked);
    });
  }

  var api = {
    shortDate: shortDate, barsOf: barsOf, assignLanes: assignLanes, overlapNames: overlapNames, overlapHtml: overlapHtml,
    calendarHtml: calendarHtml, openTasksAcross: openTasksAcross, holidayInView: holidayInView, tasksAcrossHtml: tasksAcrossHtml,
    pencilListHtml: pencilListHtml, pencilFormHtml: pencilFormHtml, pencilDetailHtml: pencilDetailHtml,
    wireViews: wireViews, monthStart: monthStart,
    vendorDayDialogHtml: vendorDayDialogHtml, vdayCopyWarning: vdayCopyWarning, VDAY_APPROVERS: VDAY_APPROVERS,
    vdayLogoStatus: vdayLogoStatus, vdayLogoHtml: vdayLogoHtml, busyButton: busyButton,
    holidayProgram: holidayProgram, holidayDialogHtml: holidayDialogHtml, channelWords: channelWords,
    sendSuggestion: sendSuggestion, suggestionHtml: suggestionHtml, mondayBefore: mondayBefore, holidayOn: holidayOn,
    isVisible: isVisible, SECTIONS: SECTIONS, ITEMS: ITEMS, CORE: CORE, BLAST: BLAST, OWNERS: OWNERS,
    addDays: addDays, daysBetween: daysBetween, planOf: planOf, hasPlan: hasPlan, isOn: isOn,
    pickedItems: pickedItems, storesOf: storesOf, tasksOf: tasksOf, groupTasks: groupTasks,
    phaseOf: phaseOf, lateOf: lateOf, nextOf: nextOf, overdueTotal: overdueTotal,
    incentiveLine: incentiveLine, blastName: blastName, blastNameHtml: blastNameHtml, HOOK_MAX: HOOK_MAX, applyOps: applyOps, toggleItemOp: toggleItemOp,
    detailOp: detailOp, doneOp: doneOp, dueOp: dueOp,
    vdaysOf: vdaysOf, addVdayOp: addVdayOp, removeVdayOp: removeVdayOp, setVdayOp: setVdayOp,
    PEOPLE: PEOPLE, assignOp: assignOp,
    rowsOf: rowsOf, addRowOp: addRowOp, removeRowOp: removeRowOp, setRowOp: setRowOp, toggleRowStoreOp: toggleRowStoreOp,
    makeSaver: makeSaver, halfTypedDate: halfTypedDate, listLine: listLine, foldNote: foldNote, sectionHtml: sectionHtml, wire: wire,
    FEATURED_SPEC: FEATURED_SPEC, imageShapeProblem: imageShapeProblem, driveFileId: driveFileId,
    heroPrompt: heroPrompt, autoAlt: autoAlt, webDetailOp: webDetailOp, imageFieldHtml: imageFieldHtml, imageGridHtml: imageGridHtml,
    fixLabel: fixLabel, squareLayout: squareLayout, SQUARE_FILL: SQUARE_FILL, squareName: squareName, squareImage: squareImage,
    wixImagePreview: wixImagePreview,
    COPY_RULES: COPY_RULES, copyProblem: copyProblem, COPY_LIMITS: COPY_LIMITS, lengthProblem: lengthProblem,
    smsCostLine: smsCostLine, smsCostHtml: smsCostHtml,
    swagLine: swagLine, swagTotals: swagTotals, swagSizesHtml: swagSizesHtml
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SpiffMarketing = api;
})(this);
