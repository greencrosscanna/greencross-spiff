/* GX SPIFF — front end.
 *
 * Vendor-funded budtender incentives, end to end: model a program with the vendor (Calculator),
 * watch it fill from Dutchie sell-through (Progress), close it out into a vendor report + payouts
 * (Reports), and keep every past program findable (History).
 *
 * Replaces two spreadsheets:
 *   • "Green Cross SPIFF Calculator"  — 19 vendor tabs of ROI math
 *   • "SPIFF_Sales Report" (v1.4)     — 6 store tabs of pasted Dutchie exports + a budtender matrix
 *
 * All GX Core traffic goes through GXClient (retry-aware — GX Core's /exec second hop 404s ~6% of
 * the time; see gx-client.js). Never hand-roll a JSONP call here.
 */
'use strict';
(function () {

  /* ---------------------------------------------------------------- config */
  var GXCORE = 'https://script.google.com/macros/s/AKfycbx9mjeCBbDpxNYaqBv2hyZaO1hpbGG6PZM9AebFdwl0UwkdtRCGSWrH-8ohEtdF1K_6/exec';
  var APP    = 'spiff';
  // This app's own Apps Script engine. Same two-hop /exec as GX Core, so it gets the
  // same retry-aware client rather than a hand-rolled fetch.
  var ENGINE = 'https://script.google.com/macros/s/AKfycbw0JUgI01c7iaJRnuQgHdjUazDPtyEiEHZvlYkjflLSIVMY7qs-0Bkv4gPoxt8o2e6JZw/exec';
  /* The wordmark for a LIGHT background — green "GREEN", black "CROSS". gx-theme's gx-logo.png is
     drawn for the dark topnav and sets "CROSS" in WHITE, so on the vendor's white report sheet half
     the company name simply disappears. This variant lives HERE rather than in gx-theme because
     shared files are core-admin's to change (and five other apps load that one); if another app
     ever needs a light-background lockup, that is the moment to promote it upstream. */
  var LOGO_ONLIGHT = 'https://greencrosscanna.github.io/greencross-spiff/gx-logo-onlight.png';

  var GX  = GXClient(GXCORE);
  // Single-sourced from the ?v=N cache-buster on this script tag, the same value deploy.sh records,
  // so the version shown to a user cannot drift from the version that shipped.
  /* The suite version format is vMAJOR.BBB, so the fraction is NOT optional decoration — it is the
     build counter. `(\d+)` stopped at the dot and reported plain "v1" for ?v=1.280, which is the
     exact bug deploy.sh had against this same file (see gx-theme/tests/deploy_version_test.js).
     Silent, too: "v1" is a plausible-looking version, so nothing about the header looked wrong. */
  var APP_VERSION = (function () {
    var m = /[?&]v=(\d+(?:\.\d+)?)/.exec((document.currentScript && document.currentScript.src) || '');
    return m ? 'v' + m[1] : 'dev';
  })();
  /* HEDGED READS FOR THIS ENGINE (2026-09-18). gx-client's jsonp() will fire one extra copy of a
     read that has gone quiet for HEDGE_MS (6s) and take whichever answers first — see HEDGE_MS in
     gx-client.js for why (Apps Script's /exec drops a few percent of responses on its first hop,
     silently, per request rather than per server load). But it only hedges an action NAMED here:
     GXClient(ENGINE) with no defaults falls back to gx-client's own default list, which is GX
     Core's route names (health, stores, apps, …) — none of which this engine ever answers, so
     nothing on this app's own engine was ever hedged. That is why a single dropped `boot` reply
     cost a full 45s wait and then a slow retry (~1 minute end to end) rather than the ~6-10s a
     hedge would have cost.
     EVERY NAME HERE IS A PURE READ, verified against its handler in apps-script/Code.gs on
     2026-09-18 — not copied from index.html's GX_DEV_READS, which lists actions (config,
     version_history, productStats, clientView, stores, login) this engine does not even implement.
     A hedged WRITE runs twice, so a name only belongs here if its Code.gs case computes and
     returns without touching the sheet (CacheService puts are fine; SpreadsheetApp writes are
     not). Do not add a name without reading its handler first. */
  var ENGINE_HEDGE_READS = {
    boot: 1, programs: 1, program: 1, brands: 1, progress: 1, employees: 1,
    catalog: 1, sellthrough: 1, storeView: 1, storeLinks: 1, refunits: 1, emailDraft: 1
  };
  var ENG = GXClient(ENGINE, { hedgeReads: ENGINE_HEDGE_READS });

  /* ----------------------------------------------------------------- state */
  var state = {
    tab:       'programs',
    stores:    [],   // from GX Core — canonical, never hardcoded
    employees: [],   // from GX Core — SPIFF READS the roster, never writes it
    programs:  [],
    brands:    null, // GX Core's shared brand list, reps included; null until it has loaded
    pencils:   null, // penciled brands (marketing, behind the switch); null until read
    holidays:  null, // holiday sends (marketing, behind the switch); null until read
    vdaysSolo: null, // standalone vendor days (no program; marketing, behind the switch); null until read
    record:   null  // program open in the record modal
  };

  /* ------------------------------------------------------------------ util */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function conn(status, detail) {
    var el = $('#conn');
    if (!el) return;
    el.textContent = '● ' + status;
    el.className = 'conn is-' + (detail || status).replace(/\s+/g, '-');
    el.title = detail || status;
  }

  /* ------------------------------------------------------------------ tabs */
  /* ── WHICH TAB LIGHTS UP FOR A PANEL THAT NO LONGER HAS ONE ───────────────────────────────
     The Calculator panel is still a panel; what it stopped being is a destination. With no
     button carrying data-tab="calculator", the plain toggle below matched nothing and the nav
     went completely unlit the moment you opened a program — which reads as a broken page, not
     as a deliberate absence. A program belongs to Programs, so Programs stays lit while you are
     inside one. */
  var NAV_OWNER = { calculator: 'programs', progress: 'programs' };

  function showTab(name) {
    state.tab = name;
    var lit = NAV_OWNER[name] || name;
    $$('#tabs .gx-topnav-tab').forEach(function (b) { b.classList.toggle('is-active', b.dataset.tab === lit); });
    $$('.panel').forEach(function (p) { p.classList.toggle('is-active', p.id === 'panel-' + name); });
    /* Each tab filters different things, so each owns its own sub-nav bar and only the
       active one is in the layout. Hidden with [hidden] so it takes no height. */
    $$('.sp-subnav').forEach(function (b) { b.hidden = b.id !== subnavIdFor(name); });
    mkLightNav();

    /* The progress auto-pull moved with the tab it belonged to. It now fires from
       applyStatusView when a RUNNING program is opened, which is the same trigger expressed
       against the thing that actually decides it: the program, not the navigation. */
  }
  function subnavIdFor(tab) {
    return 'subnav' + tab.charAt(0).toUpperCase() + tab.slice(1);
  }

  /* ── SETTINGS ─────────────────────────────────────────────────────────────────────────────
     Loaded on FIRST OPEN, not at boot. Six kiosk links are set up once and then looked at
     roughly never, and this app already pays for a stores call and a programs call before it can
     paint anything — Apps Script serializes per script, so a third one on every load would be a
     tax on every visit for a panel almost nobody opens. */
  function openSettings() {
    var back = $('#settingsBack');
    if (!back) return;
    back.hidden = false;
    renderBrandDirectory();
    if (!state.brands && !state.brandsLoading) loadBrandReps();
    loadKioskLinks();
    renderSmsPricingForm();
    loadSmsPricing(true);
  }
  function closeSettings() {
    var back = $('#settingsBack');
    if (back) back.hidden = true;
  }
  /* The nested door (index.html #btnSettingsNested). Same predicate as the chip menu's Settings row
     in menuItems, so the two contexts can never disagree about who is offered it; the attribute
     data-gx-embed-only keeps it off the standalone page, where the chip is the door. Called from
     renderAuthChip, which every session change already runs through. */
  function syncNestedSettings() {
    var b = $('#btnSettingsNested');
    if (b) b.hidden = !(session() && canEdit());
  }
  function wireSettings() {
    var back = $('#settingsBack'), x = $('#settingsClose'), nested = $('#btnSettingsNested');
    if (x) x.addEventListener('click', closeSettings);
    if (nested) nested.addEventListener('click', openSettings);
    /* Backdrop click and Escape both close it, like the sign-in dialog. A modal you can only
       leave by finding one small × is a modal people reload the page to escape. */
    if (back) back.addEventListener('click', function (e) { if (e.target === back) closeSettings(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && back && !back.hidden) closeSettings();
    });
  }

  function wireTabs() {
    var bar = $('#tabs');
    if (bar) bar.addEventListener('click', function (e) {
      var b = e.target.closest('.gx-topnav-tab');
      if (!b) return;
      /* A tab carrying data-href is a link-out rather than a panel. UNUSED since 2026-09-08,
         when My SPIFF left this nav — kept for the same reason the empty GATED_WRITES gate is
         kept: it is one line, and re-deriving it is harder than leaving it. The `dataset.tab`
         guard below is NOT dead and is the load-bearing half — a tab with neither attribute
         would call showTab(undefined) and blank the app. */
      if (b.dataset.href) { window.open(b.dataset.href, '_blank', 'noopener'); return; }
      if (!b.dataset.tab) return;
      /* Programs is the List view now that Calendar, Tasks and Deals page sit beside it. */
      if (b.dataset.tab === 'programs' && mkView && mkView.view !== 'list') { mkView.view = 'list'; showTab('programs'); mkRenderViews(); return; }
      showTab(b.dataset.tab);
    });
  }

  /* ------------------------------------------------------- GX Core loaders */
  /* ONE stores call per boot, through the shared client, cache first.

     This app was making TWO. startChrome fired GXStores.load() for the header colors, and
     loadShared separately awaited its own GX.jsonp('stores') for state.stores — same endpoint,
     same payload, twice, and the second one blocked first paint. Apps Script serializes per
     script, so both were queueing at GX Core behind whatever the rest of the suite was doing.

     GXStores already solves this and this app already loads it: it keeps a 6h localStorage cache,
     applies it SYNCHRONOUSLY at the top of load(), and only then goes to the network. So a warm
     visit has its stores before the first await and never waits at all; a cold one waits once and
     every visit after it does not.

     storesOnce() is what makes it one call rather than two: it memoizes the promise, so
     startChrome and loadShared share a single in-flight request no matter which runs first.

     NO HARDCODED FALLBACK, deliberately — the suite rule stands and this is the shape of it: a
     cache expires and refreshes itself, a local table silently outlives a Command Center edit. If
     the network fails and the cache is cold we say so and render nothing, which is the honest
     answer. */
  var _storesP = null;
  function storesOnce(opts) {
    if (_storesP) return _storesP;
    _storesP = window.GXStores
      ? GXStores.load(GXCORE, opts)
      /* GXStores loads by URL from Pages; if that request failed we still have a working app. */
      : GX.jsonp('stores', {}, opts || {}).then(function (s) {
          return (s && Array.isArray(s.stores)) ? s.stores : [];
        });
    return _storesP;
  }

  /* ---------------------------------------------------------- one-call boot
     The four separate boot reads below (programs, brands, progress, employees) each queued behind
     the others on the engine's single execution lane -- Apps Script serializes same-script
     executions, so four solo calls landed one after another rather than overlapping. `boot`
     answers all four from the SAME caches in one round trip; see bootAll_ in Code.gs.

     MEMOIZED so every loader below shares one request no matter which of them reaches it first --
     same trick as storesOnce() above, same reason: each loader's async body runs synchronously up
     to its first await, so whichever is CALLED first (loadPrograms, in start()) is the one that
     actually fires the network call, and the rest just await the same promise.

     FALLS BACK PART-FOR-PART TO THE SOLO ROUTE, not only when this call itself is missing. An old
     deployed engine answers `boot` with "Unknown action" rather than throwing, and either way this
     resolving to null/not-ok must never take the whole screen down with it -- every loader below
     treats that exactly like `boot` never having been asked, and falls straight back to the one
     call it always used to make. */
  var _bootP = null;
  function bootOnce() {
    if (_bootP) return _bootP;
    var t0 = Date.now();
    /* Budget cut 45000/1 -> 20000/2 (2026-09-18), now that `boot` hedges (see ENGINE_HEDGE_READS
       above). Cold start measures ~9s, so 20s clears it with room; a dropped first copy is now
       rescued by the hedge around 6-10s instead of eating the whole 45s attempt. The extra retry
       (2 instead of 1) keeps a call that misses BOTH copies from giving up after one more try. */
    _bootP = ENG.jsonp('boot', { token: (session() || {}).token }, { timeoutMs: 20000, retries: 2 })
      .then(function (r) {
        var ms = Date.now() - t0;
        console.info('[spiff] boot answered in ' + (ms / 1000).toFixed(1) + 's');
        if (ms > 15000) console.warn('[spiff] boot took ' + (ms / 1000).toFixed(1) + 's — slower than expected');
        return r;
      })
      .catch(function (e) {
        var ms = Date.now() - t0;
        console.warn('[spiff] one-call boot unavailable after ' + (ms / 1000).toFixed(1) + 's, falling back to the four-call path:', e);
        return null;
      });
    return _bootP;
  }

  /* ---------------------------------------------------------- one-call boot's local mirror
     Employees and brands change roughly weekly, if that, while boot fetches both fresh on every
     open regardless. A 24h browser-local mirror (same shape as PG_CACHE_KEY further down) lets a
     warm reopen PAINT immediately with yesterday's list while boot's real answer is still in
     flight, instead of showing an empty rep section or Dutchie's raw legal names for the few
     seconds boot takes. Boot's own answer always wins the moment it lands -- this only covers the
     gap before it does, exactly like GXStores' 6h cache does for `stores`. */
  var BOOT_MIRROR_KEY = 'gx.spiff.boot_mirror.v1';
  var BOOT_MIRROR_TTL_MS = 24 * 60 * 60 * 1000;

  function bootMirrorRead(key) {
    try {
      var all = JSON.parse(localStorage.getItem(BOOT_MIRROR_KEY) || '{}');
      var hit = all[key];
      if (!hit || !hit.at) return null;
      if (Date.now() - Date.parse(hit.at) > BOOT_MIRROR_TTL_MS) return null;
      return hit.data;
    } catch (e) { return null; }        // private mode, cleared storage, quota -- no mirror, colder boot
  }
  function bootMirrorWrite(key, data) {
    try {
      var all = JSON.parse(localStorage.getItem(BOOT_MIRROR_KEY) || '{}');
      all[key] = { at: new Date().toISOString(), data: data };
      localStorage.setItem(BOOT_MIRROR_KEY, JSON.stringify(all));
    } catch (e) { /* a mirror that cannot be written is not an error worth showing anybody */ }
  }

  async function loadShared(opts) {
    try {
      /* Start it (or join the one startChrome started), THEN read what the cache already put in
         place. GXStores.load applies its cache before its first await, so on a warm visit all() is
         already populated on the very next line and the app can paint without a round trip. */
      var p = storesOnce(opts);
      var cached = (window.GXStores && GXStores.all()) || [];
      if (cached.length) {
        state.stores = cached;
        conn('GX Core', 'cached');
      }

      var rows = await p;
      if (rows && rows.length) {
        state.stores = rows;
        conn('GX Core', 'connected');
      } else if (!cached.length) {
        /* SAY WHAT WE ACTUALLY KNOW. This read "and nothing cached" until 2026-09-09 — a claim
           this function is in no position to make, and false both times it was reported: the six
           stores were sitting in localStorage under gx_stores_v1 while the screen rendered every
           one of them as its slug, "bend" instead of Century.

           The cause was gx-theme discarding a cache older than 6h, and core-admin has since fixed
           it (stale-while-revalidate; the age is disclosed through GXStores.cacheAge()/isStale()
           rather than deciding whether you get rows). That sentence was in this message for one
           afternoon and is now gone with the bug — a comment confidently explaining behavior that
           no longer exists is the same failure as the wording it replaced.

           WHAT IS LEFT IS STILL REACHABLE, just for duller reasons: no cache at all on a first
           load in a fresh browser, an unreadable entry, or a stored rows array that is empty. So
           this still names GXStores rather than localStorage — that is the part we can see — and
           still names the key, so the rows can be looked for by hand. */
        throw new Error('stores: GX Core returned no rows and GXStores is holding none ' +
                        '(nothing usable in localStorage under gx_stores_v1 either)');
      }

      // NOTE: the roster is NOT fetched here. GX Core exposes no public `employees`
      // action — it lives behind the bound GXCore library, so only the engine can read
      // it. This used to call action=employees and silently swallow "Unknown action",
      // leaving state.employees permanently empty while looking fine.
    } catch (err) {
      /* A refresh that fails on top of a good cache is NOT an outage — the screen is correct and
         saying "offline" over it would be a lie the user has to work out for themselves. */
      if (state.stores.length) {
        conn('GX Core', 'cached');
        console.warn('[spiff] stores refresh failed; showing the cached registry:', err);
        return;
      }
      conn('offline', 'GX Core unreachable');
      console.error('[spiff] GX Core load failed:', err);
    }
  }

  /* -------------------------------------------------------------- programs */

  /* Cents are all-or-nothing. maximumFractionDigits alone renders 479.5 as "$479.5", which
     reads as a truncated number rather than a price — money shows either no decimals or two,
     never one. Whole amounts stay clean ($475, not $475.00). */
  function money(n) {
    var v = Number(n) || 0;
    var cents = Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 && Math.round(v * 100) % 100 !== 0;
    /* Sign OUTSIDE the symbol: "$-412" is not how a negative amount is written, and a negative
       ROI is exactly where it shows up. */
    var opts = (cents || v % 1 !== 0)
      ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
      : { maximumFractionDigits: 0 };
    return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', opts);
  }
  /* Whole dollars, for a headline figure. The net-return tile sums ROI across every program and
     landed on things like "-$1,284.53" — three characters of precision nobody reads on a KPI card,
     on a number that is a sum of estimates anyway. Rounds, never truncates, so the tile and a
     detailed view of the same figure cannot disagree by a dollar in opposite directions. */
  function money0(n) { return money(Math.round(Number(n) || 0)); }
  // The sheet stores ROI % as a fraction (0.3588 = 35.88%).
  function pct(n) { return ((Number(n) || 0) * 100).toFixed(1) + '%'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  }); }

  /* Reads carry the session token now. They did not used to: the engine served programs,
     sell-through, the roster and payout totals to anyone with the /exec URL, which ships in
     index.html on public Pages. The gate was real but it guarded the wrong server. */
  async function loadPrograms() {
    var list  = $('#programsList');
    var empty = $('#programsEmpty');
    try {
      var boot = await bootOnce();
      var r = (boot && boot.needsAuth) ? boot
            : (boot && boot.ok && boot.programs) ? boot.programs
            : await ENG.jsonp('programs', { token: (session() || {}).token });
      /* This is the FIRST read after boot, so it is where a bad session surfaces. Now that the
         engine actually checks, "Couldn't load programs: Invalid session" would leave someone
         staring at an empty app shell holding a token that will never work again -- the answer
         to that is the sign-in gate, not an error message. Route it the same way boot does:
         no_access is a grant problem and gets the panel, everything else gets the gate. */
      if (r && r.needsAuth) {
        var who = (session() || {}).user;
        clearSession();
        if (r.code === 'no_access') renderNoAccess(who);
        else renderGate(r.error || 'Please sign in again');
        return;
      }
      // Insist on the shape we asked for. Treating any object as success turns a wrong
      // or errored response into a silent empty table, which reads as "no data" — the
      // failure mode that hid a JSONP callback collision.
      if (!r || !r.ok || !Array.isArray(r.programs)) {
        throw new Error((r && r.error) || 'Engine returned an unexpected response');
      }
      state.programs = r.programs;
    } catch (err) {
      console.error('[spiff] programs load failed:', err);
      empty.hidden = false;
      list.hidden = true;
      $('#programsEmpty p').textContent = 'Couldn’t load programs: ' + (err.message || err);
      return;
    }
    renderPrograms();
  }

  /* ---------------------------------------------------------- programs (1a) */
  /* Filter state for the sub-nav. Kept OUT of state.programs so filtering never mutates
     the loaded set -- "Active" showing nothing must still leave History able to see 21. */
  var progFilter = { q: '', scope: 'active' };

  /* state.stores is the registry GX Core just handed us, so it is preferred over GXStores --
     GXStores.load() is fired off at boot and may not have answered yet, and a store rendering
     gray for the first second reads as a broken color rather than a slow one. GXStores stays
     as the fallback so a store missing from this app's payload still gets its suite color. */
  function storeRow(id) {
    var k = String(id || '').toLowerCase();
    for (var i = 0; i < state.stores.length; i++) {
      if (String(state.stores[i].store_id || '').toLowerCase() === k) return state.stores[i];
    }
    return null;
  }
  function storeColor(id) {
    var r = storeRow(id);
    if (r && r.color) return r.color;
    try { return (window.GXStores && GXStores.color(id)) || 'var(--gx-text-mute)'; }
    catch (e) { return 'var(--gx-text-mute)'; }
  }
  function storeName(id) {
    var r = storeRow(id);
    if (r && r.display_name) return r.display_name;
    try { return (window.GXStores && GXStores.name(id)) || id; }
    catch (e) { return id; }
  }

  function cap(x) { return x.charAt(0).toUpperCase() + x.slice(1); }

  /* Search and store still narrow the closed tail — only the STATUS scope is ignored for it.
     Typing a vendor and still seeing unrelated closed programs would read as a broken search. */
  function progMatchesExceptScope(p) {
    if (progFilter.q) {
      var hay = ((p.program_name || '') + ' ' + (p.vendor || '') + ' ' + (p.title || '')).toLowerCase();
      if (hay.indexOf(progFilter.q) < 0) return false;
    }
    return true;
  }

  function progMatches(p) {
    if (progFilter.scope !== 'all' && p.status !== progFilter.scope) return false;
    if (progFilter.q) {
      var hay = ((p.program_name || '') + ' ' + (p.vendor || '') + ' ' + (p.title || '')).toLowerCase();
      if (hay.indexOf(progFilter.q) < 0) return false;
    }
    return true;
  }

  /* Skeletons replace every "Loading…" string. The geometry MATCHES the real thing --
     four stat tiles, a hero, three rows -- so nothing shifts when the data lands. */
  function renderProgramsSkeleton() {
    var stats = $('#progStats'), run = $('#progRunning'), closed = $('#progClosed');
    var drafts = $('#progDrafts');
    if (drafts) drafts.innerHTML = '';
    if (stats) stats.innerHTML = Array(4).join(',').split(',').map(function () {
      return '<div class="sp-stat"><div class="sp-skel" style="height:23px;width:60%"></div>'
           + '<div class="sp-skel sp-skel-line" style="width:80%;margin-top:8px"></div></div>';
    }).join('');
    if (run) run.innerHTML = '<div class="sp-hero"><div class="sp-skel" style="height:22px;width:220px"></div>'
      + '<div class="sp-skel sp-skel-line" style="width:340px;margin-top:12px"></div>'
      + '<div class="sp-skel" style="height:9px;margin-top:24px"></div></div>';
    if (closed) closed.innerHTML = '';
  }

  /* Pace: how far through the window we are, against how much has sold. The two together
     are the only honest read -- 70% sold is good on day 4 and bad on day 14. */
  function paceOf(p, live) {
    var a = p.actual_json || {}, tgt = (p.target_json && p.target_json.units) || 0;
    var sold = live ? live.units : (a.units_sold || 0);
    var frac = tgt ? sold / tgt : 0;
    /* TEXT-DATE ARITHMETIC, and the end date is INCLUSIVE. Date.parse('2026-08-30') is UTC
       midnight while Date.now() is local, so subtracting them mixed two clocks — and treating
       the end as an instant rather than a whole day lost the last day of every program. A
       program running the 17th to the 30th is 14 selling days, not 13. */
    var elapsed = null;
    if (p.start_date && p.end_date) {
      var total = daysBetween(p.start_date, p.end_date) + 1;
      if (total > 0) {
        var doneDays = daysBetween(p.start_date, today()) + 1;
        elapsed = Math.max(0, Math.min(1, doneDays / total));
      }
    }
    return { frac: frac, elapsed: elapsed, sold: sold, target: tgt,
             /* MET is not the same as AHEAD. Ahead of pace on day 3 is encouraging; past the
                goal is the thing worth interrupting for, and it gets the brighter treatment
                Sales and Leaderboard use for a cleared target. */
             met: tgt > 0 && frac >= 1,
             ahead: elapsed == null ? frac >= 1 : frac >= elapsed };
  }

  function renderPrograms() {
    var empty = $('#programsEmpty');
    var stats = $('#progStats'), run = $('#progRunning'), closed = $('#progClosed');
    var draftsEl = $('#progDrafts');
    if (!stats) return;

    if (!state.programs.length) {
      empty.hidden = false;
      stats.innerHTML = ''; run.innerHTML = ''; closed.innerHTML = '';
      if (draftsEl) draftsEl.innerHTML = '';
      return;
    }
    empty.hidden = true;

    var all      = state.programs;
    var visible  = sortPrograms(all.filter(progMatches));
    var running  = all.filter(function (p) { return p.status === 'active'; });
    var needCheck = all.filter(function (p) {
      var a = p.actual_json;
      return a && ((a.duplicate_of && a.duplicate_of.length) || a.rate_changed);
    }).length;

    /* ---- stat strip. Only figures carrying a judgment take a color. */
    var atStake = running.reduce(function (n, p) {
      var pay = (p.payout_json && p.payout_json.amount) || 0;
      return n + pay * ((p.target_json && p.target_json.budtenders) || 0);
    }, 0);
    var netReturn = all.reduce(function (n, p) { return n + ((p.actual_json && p.actual_json.roi) || 0); }, 0);
    var closedN = all.filter(function (p) { return p.status === 'closed'; }).length;

    stats.innerHTML =
        statTile(running.length, 'running now', '')
      + statTile(money(atStake), 'at stake for budtenders', '')
      + statTile((netReturn >= 0 ? '+' : '') + money0(netReturn), 'net return, ' + all.length + ' programs',
                 netReturn >= 0 ? 'is-pos' : 'is-neg')
      + statTile(needCheck, 'records need checking', needCheck ? 'is-warn' : '')
      + mkOverdueTile(all);
    stats.classList.toggle('mk-five', mkOn());

    /* ---- the one running program, as a hero.
       The hero obeys the filter like everything else. It used to render unconditionally, which
       meant searching "kaprikorn" left the Wyld hero sitting on top of the one matching row,
       and picking scope=Closed showed an ACTIVE program under a Closed filter -- the screen
       contradicting the control the user had just set. */
    var heroes = running.filter(progMatches);
    run.innerHTML = heroes.map(heroCard).join('');

    /* ---- everything else, dense, and under the default "Active" scope split in two.
       Three sections is the shape of the page Sky asked for: the running program is the
       answer to "how are we doing", the DRAFTS are the ones still being set up (the only
       other thing you can act on), and the last few closed ones are the context. Filtering
       them out entirely (which "Active" literally means) would leave the screen looking like
       the app has one program in it.

       Drafts used to be folded into this same tail under a "Closed" heading, where they both
       sat under the wrong word AND could push real closed programs out of the top three.
       Pick any other scope and the bottom section becomes the real filtered list, as before. */
    var TAIL = 4;
    var tail = progFilter.scope === 'active';
    var drafts = tail
      ? sortPrograms(all.filter(function (p) {
          return p.status === 'draft' && progMatchesExceptScope(p);
        }))
      : [];
    var rest = tail
      ? sortPrograms(all.filter(function (p) {
          return p.status === 'closed' && progMatchesExceptScope(p);
        })).slice(0, TAIL)
      : visible.filter(function (p) { return p.status !== 'active'; });

    if (draftsEl) draftsEl.innerHTML = drafts.length
      ? listSection('Drafts', drafts.length + ' program' + (drafts.length === 1 ? '' : 's'), drafts, '')
      : '';

    var heading = tail ? 'Closed' : (progFilter.scope === 'all' ? 'All programs' : cap(progFilter.scope));
    var note = tail
      ? 'last ' + rest.length + ' of ' + closedN
      : rest.length + ' program' + (rest.length === 1 ? '' : 's');

    closed.innerHTML = rest.length
      ? listSection(heading, note, rest, 'see all in History')
      : (heroes.length || drafts.length ? '' : '<div class="sp-notice">Nothing matches that filter. '
          + closedN + ' closed program' + (closedN === 1 ? '' : 's') + ' in History.</div>');
    mkRenderViews();
  }

  /* One headed block of rows. Shared so the Drafts and Closed sections cannot drift apart --
     they are the same object in two states, and a row that looks different in one of them is
     a row you have to re-learn. `link` empty means no History link, which is right for drafts:
     History is closed programs only. */
  function listSection(heading, note, rows, link) {
    return '<div class="sp-head"><h2>' + esc(heading) + '</h2>'
      + '<span class="sp-head-note">' + esc(note) + '</span>'
      + (link ? '<a class="sp-head-link" href="#" data-goto="history">' + esc(link) + '</a>' : '')
      + '</div>'
      + '<div class="sp-list">'
      + rows.map(listRow).join('') + '</div>';
  }

  /* ── [VENDOR] - [PROGRAM NAME], JOINED AT READ TIME ───────────────────────────────────────
     Sky, 2026-09-07: "should the Program name just have the details and we can append the Vendor
     name: ie Hellavated - Cloud Bars is [Vendor] - [Program Name]".

     DERIVED, NEVER STORED, and this app has already paid for the alternative twice — the record
     warnings froze because they were columns, and the display-name drift upstream happened for
     the same reason. A stored "Hellavated - Cloud Bars" is a second copy of the vendor that stops
     agreeing the moment somebody corrects the vendor field, and re-saving one doubles the prefix.
     `program_name` stays the detail alone; `vendor` stays its own column; this is the only place
     they are joined.

     THE SEEDED HISTORY ALREADY CARRIES THE VENDOR IN THE NAME — "Wyld 10pc", "Drops Jellies
     Spiff", "Freshy Cart & AIO Spiff" — because the SPIF docs were titled that way. Prefixing
     those would read "Wyld - Wyld 10pc". So a name that already begins with its vendor is left
     exactly as it is: no migration, no rewrite of 25 rows whose names went to vendors, and new
     programs typed the new way get the join. */
  function programLabel(p) {
    var name = String((p && (p.program_name || p.title)) || '').trim();
    var vendor = String((p && p.vendor) || '').trim();
    if (!vendor) return name;
    if (!name) return vendor;
    if (name.toLowerCase().indexOf(vendor.toLowerCase()) === 0) return name;
    return vendor + ' - ' + name;
  }

  function newProgram() {
    calc.name = ''; calc.vendor = ''; calc.cost = 10; calc.spiff = 25;
    calc.target = 0; calc.model = 'flat'; calc.afterGoal = false;
    /* Leaving these behind is how a "new" program inherits the last one's product and, worse,
       its editingId — which would make Save overwrite the program you thought you had left. */
    calc.product = null; calc.editingId = null; calc.window = null; calc.refRun = null;
    calc.alsoBrands = []; renderAlso();
    calc.categories = []; renderCats();
    calc.locked = false;                   // a new model is never somebody else's settled one
    /* Reference units reset to 0; headcount is the fixed norm (BTS_PER_STORE) for every store. */
    calc.stores = state.stores.map(function (st) {
      return { store_id: st.store_id, name: st.display_name || st.store_id,
               baseline: 0, bts: BTS_PER_STORE };
    });
    $('#cName').value = ''; $('#cVendor').value = '';
    $('#cCost').value = calc.cost; $('#cSpiff').value = calc.spiff;
    $('#cTarget').value = 0; $('#cGrowth').value = 0;
    $$('#cModel button').forEach(function (x) { x.classList.toggle('is-on', x.dataset.model === 'flat'); });
    $$('#cTarget, #cGrowth').forEach(function (x) { x.classList.remove('sp-driving'); });
    if (calcPicker) { calcPicker.setChosen(null); calcPicker.setVendorSilently(''); }
    /* Emptied so renderWhen defaults to the current period. It deliberately PRESERVES a live
       pick across incidental repaints, and "start a new program" is the one moment that is
       wrong — otherwise the last program's fortnight follows the next one in. */
    var wh = $(REC.when); if (wh) wh.innerHTML = '';
    renderProgramBar();
    applyCalcLock();
    applyStatusView();
    syncRecordMount();
    showTab('calculator');
    recalc();
    /* Vendor leads the form now, and it is what unlocks the product picker below it. */
    $('#cVendor').focus();
  }

  function statTile(v, label, cls) {
    return '<div class="sp-stat ' + cls + '"><div class="sp-stat-v">' + esc(String(v)) + '</div>'
         + '<div class="sp-stat-l">' + esc(label) + '</div></div>';
  }

  /* Live totals for a program, taken from the SAME pull the Progress tab uses. Sharing it is
     the point: two independent fetches of the same sell-through would eventually disagree, and
     the hero and Progress disagreeing about what a program has sold is the kind of thing that
     ends up in a vendor report. Returns null when there is nothing live yet, so the caller can
     fall back to the recorded actuals rather than showing zeros. */
  /* The CACHED progress table, refreshed hourly by an engine trigger. The landing page reads
     this instead of fanning out six live sell-through calls, which is what made it take a
     minute: each store walks its date windows sequentially at ~9s a call, so a fortnight-long
     program is two windows per store and the page sat there for the slowest chain.
     The cache answers in ~4s with every store already in it. Live figures still win when the
     Progress tab has pulled them — see liveTotals — so the landing page is never STALER than
     what the user has already looked at, just cheaper when they have not. */
  var progCache = null;
  /* The load itself, kept so a program opened before it lands can wait for it instead of pulling
     live — see loadProgress. */
  var progCacheP = null;

  async function loadProgressCache() {
    try {
      var boot = await bootOnce();
      var r = (boot && boot.ok && boot.progress) ? boot.progress
            : await ENG.jsonp('progress', { token: (session() || {}).token }, { timeoutMs: 30000, retries: 1 });
      if (!r || !r.ok || !(r.rows || []).length) return null;
      var by = Object.create(null);
      r.rows.forEach(function (row) {
        var g = by[row.program_id] || (by[row.program_id] = {
          units: 0, hit: 0, bts: 0, earned: 0, stores: Object.create(null), rows: [], refreshed_at: row.refreshed_at
        });
        /* The engine's own figure for what this person earned (progEarned_), so the hero never
           re-derives a per-unit or at-goal payout with the flat formula. */
        g.earned += Number(row.earned) || 0;
        /* Kept per program so Reports can name the budtenders on the gift-card list. That list
           used to say "per-budtender names need sell-through detail, which arrives with the
           Progress tab" — the detail is here now, and a buy list without names is a list
           nobody can take to a till. */
        g.rows.push(row);
        g.units += Number(row.units) || 0;
        if (row.hit) g.hit++;
        g.bts++;
        g.stores[row.store_id] = 1;
      });
      progCache = by;
      renderPrograms();
      return by;
    } catch (e) {
      console.warn('[spiff] progress cache unavailable:', e);
      return null;
    }
  }

  /* Cached totals for a program, shaped like liveTotals so the hero does not care which it got. */
  function cachedTotals(programId, storeCount) {
    var g = progCache && progCache[programId];
    if (!g) return null;
    var n = Object.keys(g.stores).length;
    return { units: g.units, hit: g.hit, bts: g.bts, earned: g.earned, back: n, pending: 0,
             stores: storeCount || n, cached: true, at: g.refreshed_at };
  }

  function liveTotals(programId) {
    if (!pgRun || pgRun.id !== programId) return null;
    var prog = pgRun.prog || {};
    var rate = Number((prog.payout_json || {}).amount) || 0;
    var perUnit = normalModel((prog.payout_json || {}).model || prog.payout_type) === 'per_unit';
    var gated = afterGoal(prog);
    var units = 0, hit = 0, bts = 0, back = 0, pending = 0, earned = 0;
    pgRun.stores.forEach(function (st) {
      if (pgRun.pulling[st]) pending++;
      var r = pgRun.results[st];
      if (!r) return;
      units += r.units; hit += r.hit; bts += r.budtenders;
      /* Same rule as the engine's progEarned_: flat = rate per hit; per unit = every unit;
         per unit at goal = every unit, only for those at goal. */
      earned += perUnit
        ? (r.rows || []).reduce(function (n, x) { return n + ((gated && !x.hit) ? 0 : (Number(x.units) || 0) * rate); }, 0)
        : (Number(r.hit) || 0) * rate;
      if (!pgRun.pulling[st] && !pgRun.failed[st]) back++;
    });
    if (!back && !pending) return null;
    return { units: units, hit: hit, bts: bts, earned: earned, back: back, pending: pending,
             stores: pgRun.stores.length };
  }

  function heroCard(p) {
    var a = p.actual_json || {}, t = p.target_json || {}, pay = (p.payout_json && p.payout_json.amount) || 0;
    var cost = p.cost_json || {};
    var live = liveTotals(p.program_id) || cachedTotals(p.program_id, (p.stores_json || []).length);
    /* A RUNNING program has no recorded actuals — those are written at close-out — so the hero
       was rendering 0 sold, an empty bar and "N units to go" equal to the whole target. Live
       Dutchie figures are what the screen is actually about. */
    var pace = paceOf(p, live);
    var bts = t.budtenders || 0;
    var hit = live ? live.hit : (a.bts_hit || 0);
    var heroPerUnit = normalModel((p.payout_json || {}).model || p.payout_type) === 'per_unit';
    /* Shimmer only while NOTHING has come back. Once even one store has answered the figures
       are real, just partial — and the verdict line says how partial. Holding them back until
       all six land would blank the hero for ten seconds on every load. */
    var waiting = !!(live && live.pending && !live.back);

    var stores = (p.stores_json || []).map(function (sid) {
      return '<span class="sp-store-tag" style="--dot:' + esc(storeColor(sid)) + '">'
           + '<span class="sp-dot"></span>' + esc(storeName(sid)) + '</span>';
    }).join('');

    /* Days left, said plainly. "day 12 of 16" beats a date range you have to subtract. */
    var dayNote = '';
    if (p.start_date && p.end_date) {
      var total = daysBetween(p.start_date, p.end_date) + 1;
      var day   = Math.max(1, Math.min(total, daysBetween(p.start_date, today()) + 1));
      dayNote = '<span class="sp-head-note"><span class="sp-live-dot"></span>day ' + day + ' of ' + total
              + ' &middot; ' + daysLeftLabel(p.end_date) + '</span>' + coverageNote(live, p);
    }

    /* The verdict names the gap in UNITS and DAYS, because that is the only form of it
       anyone can act on -- "70% of goal" tells Tawny nothing she can call a vendor about. */
    var verdict = '', vcls = 'is-ahead', vtext = '';
    if (pace.target) {
      var short = Math.max(0, pace.target - pace.sold);
      if (pace.met) { vtext = 'Goal met'; vcls = 'is-met'; }
      else if (pace.ahead) { vtext = 'On pace'; vcls = 'is-ahead'; }
      else { vtext = 'Just behind pace'; vcls = 'is-behind'; }
      var cover = '';   // coverage now lives in the head, where it is visible before the numbers
      verdict = '<span class="sp-verdict-pill ' + vcls + '">' + vtext + '</span>'
              + '<span class="sp-hero-verdict">' + (short
                  ? short.toLocaleString() + ' units still to go.'
                  : 'Goal already met.') + cover + '</span>';
    }

    return '<div class="sp-head"><h2>Running now</h2>' + dayNote + '</div>'
      + '<div class="sp-hero" data-id="' + esc(p.program_id) + '">'
      +   '<div class="sp-hero-top">'
      +     '<div class="sp-hero-id">'
      +       '<div class="sp-hero-title"><h3>' + esc(programLabel(p)) + '</h3>'
      +         '<span class="sp-chip is-active">active</span></div>'
      +       '<div class="sp-hero-meta"><span>' + esc(p.vendor) + '</span><span class="sp-sep">&middot;</span>'
      +         '<span class="sp-num">' + esc(prettyRange(p)) + '</span><span class="sp-sep">&middot;</span>'
      +         '<span class="sp-num">' + money(pay) + ' ' + esc(payoutLabel(p)) + '</span>'
      +         (cost.per_unit ? '<span class="sp-sep">&middot;</span><span class="sp-num">' + money(cost.per_unit) + '/unit</span>' : '')
      +       '</div>'
      +       '<div class="sp-hero-stores">' + stores + '</div>'
      +     '</div>'
      +     '<div class="sp-hero-figs">'
      +       fig('Sold', waiting ? null : (live ? live.units : (a.units_sold || 0)).toLocaleString(), 'of ' + (pace.target || 0).toLocaleString(), '')
      +       fig('Budtenders', waiting ? null : hit, 'of ' + bts + ' hit', '')
      /* Per unit (and per unit at goal) pays on units, so pay × hit is the wrong figure for them —
         it read $1 on a $1-a-unit program that owed ~$20. Use what the measurement says was earned. */
      +       fig('Earned so far', waiting ? null
                  : money(heroPerUnit && live && live.earned != null ? live.earned : pay * hit),
                  heroPerUnit ? money(pay) + ' a unit' + (afterGoal(p) ? ', once at goal' : '')
                              : money(pay * bts) + ' if all ' + bts + ' land it', 'is-pos')
      +     '</div>'
      +   '</div>'
      +   '<div class="sp-hero-bar">' + paceBar(pace) + '</div>'
      +   mkListLine(p)
      +   '<div class="sp-hero-foot">' + verdict
      /* ONE button. "Open progress" and "Edit record" now land on the identical screen —
         progress is a section of the program, not a tab beside it — so two buttons were two
         names for one action, and the one that said "Edit" understated what it opens. */
      +     '<span class="sp-hero-actions">'
      +       '<button class="gx-btn" data-edit="' + esc(p.program_id) + '">Open program</button>'
      +     '</span>'
      +   '</div>'
      + '</div>';
  }

  /* Days remaining, counted on WHOLE LOCAL DAYS and inclusive of the end date. The old form
     subtracted a UTC-parsed end date from a local now and rounded, which reported "1 day left"
     on the 28th for a program running through the 30th — it was measuring a 1.2-day instant
     gap instead of counting the 29th and the 30th. */
  function daysLeftLabel(end) {
    var n = daysBetween(today(), end);
    if (n < 0)  return 'ended';
    if (n === 0) return 'last day';
    return n + ' day' + (n === 1 ? '' : 's') + ' left';
  }

  /* HOW MUCH OF THE CHAIN THESE FIGURES COVER, stated on the landing page and counting up as
     stores land. Sky opened Progress and only then discovered two stores had not reported —
     the hero had been quietly showing four stores' sales as if they were the whole chain, and
     a short bar is indistinguishable from a slow one. Partial coverage is now impossible to
     miss without leaving the page. */
  function coverageNote(live, p) {
    if (!live) return '<span class="sp-head-note">waiting on Dutchie&hellip;</span>';
    var total = live.stores || (p.stores_json || []).length || 0;
    if (!total) return '';
    if (live.back >= total && !live.pending) {
      return '<span class="sp-head-note">' + (live.cached
        ? 'all ' + total + ' stores &middot; as of ' + esc(shortTime(live.at))
        : 'all ' + total + ' stores &middot; live') + '</span>';
    }
    return '<span class="sp-head-note is-partial"><span class="sp-live-dot"></span>'
      + live.back + ' of ' + total + ' stores in &mdash; totals below are incomplete</span>';
  }

  /* The cache stamps a full JS date string; the hero only needs the clock. */
  function shortTime(v) {
    var m = /(\d{1,2}):(\d{2})/.exec(String(v || ''));
    if (!m) return String(v || '').slice(0, 16);
    var h = Number(m[1]), ap = h >= 12 ? 'PM' : 'AM';
    return ((h % 12) || 12) + ':' + m[2] + ' ' + ap;
  }

  function fig(label, v, sub, cls) {
    /* null means the pull has not answered yet. A zero would read as "nothing sold", which on
       a running program is a different and much more alarming claim. */
    var body = v == null
      ? '<span class="sp-shim" style="width:64px;height:22px"></span>'
      : esc(String(v));
    return '<div><div class="sp-fig-l">' + esc(label) + '</div>'
         + '<div class="sp-fig-v ' + cls + '">' + body + '</div>'
         + '<div class="sp-fig-sub">' + esc(sub) + '</div></div>';
  }

  function paceBar(pace) {
    var pctFill = Math.max(0, Math.min(100, pace.frac * 100));
    var markPct = pace.elapsed == null ? null : Math.max(0, Math.min(100, pace.elapsed * 100));
    var line = markPct == null ? '' :
      '<div class="sp-bar-pace" style="left:' + markPct.toFixed(1) + '%"></div>';
    /* --seg is the hash expressed as a share of the FILL, because the glowing ::after lives
       inside the fill. Only meaningful when the fill has actually passed the hash. */
    var over = markPct != null && pctFill > markPct;
    var seg = over ? Math.max(0, Math.min(100, (markPct / pctFill) * 100)) : 100;
    return '<div class="sp-bar' + (pace.met ? ' is-met' : '') + (over ? ' is-over' : '') + '">'
      +   '<div class="sp-bar-fill" style="width:' + pctFill.toFixed(1) + '%;--seg:' + seg.toFixed(1) + '%"></div>' + line
      + '</div>'
      + '<div class="sp-bar-foot"><span>' + pace.sold.toLocaleString() + ' sold &middot; '
      +   Math.round(pace.frac * 100) + '% of goal</span>'
      + (pace.elapsed == null ? '<span></span>'
          : '<span>pace line &middot; ' + Math.round(pace.elapsed * 100) + '% of the window elapsed</span>')
      + '<span>' + pace.target.toLocaleString() + ' goal</span></div>';
  }

  /* Dates are TEXT (YYYY-MM-DD). Split, never new Date(str) — that parses as UTC and
     renders the day before in our timezone. Same rule as flyer.js. */
  function prettyDay(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return String(s || '');
    var MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return MON[Number(m[2]) - 1] + ' ' + Number(m[3]);
  }
  function prettyRange(p) {
    if (!p.start_date) return 'no period';
    return prettyDay(p.start_date) + ' → ' + (p.end_date ? prettyDay(p.end_date) : '?');
  }
  /* The same range, but carrying the YEAR — for lists that mix them. prettyRange is used where
     the surrounding card already establishes when the program ran; a flat dropdown of 26
     programs spanning 2025 and 2026 does not, and "Meraki Gardens · Sep 1 → Sep 14" appears
     twice in it with nothing to tell the two apart. */
  function prettyRangeY(p) {
    if (!p.start_date) return 'no dates';
    var y = String(p.end_date || p.start_date).slice(0, 4);
    return prettyDay(p.start_date) + ' → ' + (p.end_date ? prettyDay(p.end_date) : '?') + ', ' + y;
  }
  /* per_unit is REAL and shipped (Hapy Kitchen paid $1/unit) — do not assume flat. */
  /* FLAT IS THE DEFAULT, and anything unrecognized resolves to it. `tiered` is schema'd but
     unimplemented, and a blank or unknown payout_type must not leave the Calculator modeling
     a mode the engine will not honor. */
  function normalModel(v) {
    var m = String(v || '').toLowerCase();
    return m === 'per_unit' ? 'per_unit' : 'flat';
  }

  /* PER UNIT, ONCE THE GOAL IS REACHED (Sky, 2026-11-24). A per-unit program with
     payout_json.after_goal pays the rate on every unit a budtender sold, but only once they reach
     their store's per-budtender goal; below it they earn $0. Twin of payoutAfterGoal_ in Code.gs. */
  function afterGoal(p) {
    if (!p || normalModel((p.payout_json || {}).model || p.payout_type) !== 'per_unit') return false;
    var g = (p.payout_json || {}).after_goal;
    return g === true || String(g).toLowerCase() === 'true' || g === 1 || g === '1';
  }

  function payoutLabel(p) {
    var m = (p.payout_json && p.payout_json.model) || 'flat';
    if (m === 'per_unit' && afterGoal(p)) return 'per unit, once at goal';
    return m === 'per_unit' ? 'per unit' : (m === 'tiered' ? 'tiered' : 'flat per budtender');
  }

  /* What a LIST ROW should show for sold / budtenders-hit.
   *
   * The hero already did this and the row never did: actuals are written at CLOSE-OUT, so a
   * running program has none, and the row rendered 0 sold and "0 / 0" hit while the hero above it
   * — reading the same program from the progress cache — showed 117 sold and 18 hit. Two numbers
   * for one program on one screen, and the smaller one looked like a settled fact.
   *
   * Precedence is by STATUS, not by which source happens to be populated:
   *   • closed  — actual_json WINS. It is the figure that was reconciled and paid; a later cache
   *               refresh must never appear to restate what a vendor was already invoiced.
   *   • running — the cache wins. There is nothing settled to contradict, and the live number is
   *               the entire point of looking.
   * Falls through either way, so a closed program that predates the cache still shows its
   * actuals and a running one with a cold cache still shows a dash rather than a confident 0. */
  function rowTotals(p) {
    var a = p.actual_json, t = p.target_json || {};
    var cache = liveTotals(p.program_id) || cachedTotals(p.program_id, (p.stores_json || []).length);
    var settled = a && a.units_sold != null;

    if (p.status !== 'active' && settled) {
      return { units: a.units_sold || 0, hit: a.bts_hit || 0,
               bts: t.budtenders || 0, live: false };
    }
    if (cache) {
      /* COVERAGE TRAVELS WITH THE FIGURE. The cache is filled one store per call, so it is
         routinely PARTIAL — on 2026-08-29 it held 1 of 6 stores and 110 units for a program that
         had actually sold 3,183. The hero has always said "1 of 6 stores — totals below are
         incomplete"; the row said nothing, so the first cut of this function turned a sixth of a
         program into a confident total. A partial number presented as a whole one is worse than
         the 0 it replaced: the 0 at least looked wrong. */
      var total   = cache.stores || (p.stores_json || []).length || 0;
      var back    = cache.back || 0;
      var partial = total > 0 && back < total;
      /* target_json.budtenders is the PLANNED headcount and is often unset on a running program,
         which is the other half of "0 / 0". The cache knows how many actually sold. */
      return { units: cache.units, hit: cache.hit,
               bts: t.budtenders || cache.bts || 0, live: true,
               partial: partial, back: back, stores: total, at: cache.at || '' };
    }
    if (settled) {
      return { units: a.units_sold || 0, hit: a.bts_hit || 0,
               bts: t.budtenders || 0, live: false };
    }
    return null;                    // nothing to show — the row renders a dash, not a zero
  }

  function listRow(p) {
    var a = p.actual_json, t = p.target_json || {};
    var pay = (p.payout_json && p.payout_json.amount) || 0;
    var tgt = t.units || 0;
    var tot = rowTotals(p);
    var dupe = a && a.duplicate_of && a.duplicate_of.length;
    var rate = a && a.rate_changed;

    var dots = (p.stores_json || []).map(function (sid) {
      return '<span class="sp-dot" style="--dot:' + esc(storeColor(sid)) + '" title="' + esc(storeName(sid)) + '"></span>';
    }).join('');

    /* A live figure and a settled one must not be indistinguishable: one can still move, the
       other is what a vendor was invoiced. The cue is deliberately quiet — a tooltip and a
       hairline — because this column is scanned, not studied.
       A PARTIAL figure gets a louder one. It is not merely provisional, it is arithmetically
       wrong until the rest of the stores land, and it must not be read off the screen. */
    var liveTip = '';
    if (tot && tot.partial) {
      liveTip = ' title="INCOMPLETE — ' + tot.back + ' of ' + tot.stores + ' stores measured'
              + (tot.at ? ', as of ' + esc(shortTime(tot.at)) : '')
              + '. The rest have not been swept yet, so this is lower than the real figure."';
    } else if (tot && tot.live) {
      liveTip = ' title="Live from the progress cache — actuals are recorded at close-out"';
    }
    var sold = '&mdash;';
    if (tot) {
      var d = tot.units - tgt;
      sold = tot.units.toLocaleString()
           + (tgt ? '<span class="sp-delta ' + (d > 0 ? 'up' : d < 0 ? 'down' : '') + '">'
                    + (d > 0 ? '+' : '') + d.toLocaleString() + '</span>' : '');
    }
    var roi = a ? (a.roi >= 0 ? '+' : '') + money(a.roi) : '&mdash;';

    return '<div class="sp-row' + (dupe ? ' is-suspect' : rate ? ' is-flagged' : '')
      + '" data-id="' + esc(p.program_id) + '" tabindex="0" role="button">'
      + '<div><div class="sp-row-name">' + esc(programLabel(p)) + '</div>'
      +   '<div class="sp-row-sub">' + esc(p.vendor) + ' &middot; ' + esc(prettyRange(p)) + '</div>'
      +   (dupe ? '<span class="sp-flag is-bad" title="Identical units sold, budtenders hit and investment as '
                  + esc(a.duplicate_of.join(', ')) + ' — likely a copied tab, verify before it reaches a brand">'
                  + 'actuals match ' + esc(a.duplicate_of.join(', ')) + ' &mdash; verify</span>' : '')
      +   (rate && !dupe ? '<span class="sp-flag is-warn" title="Modeled at ' + money(pay)
                  + ', settled at ' + money(a.spiff_amount) + '">rate ' + money(pay)
                  + ' &rarr; ' + money(a.spiff_amount) + '</span>' : '')
      +   (p.status === 'draft' ? mkListLine(p) : '')
      + '</div>'
      + '<div class="sp-row-dots">' + dots + '</div>'
      + '<div class="sp-num">' + money(pay) + '</div>'
      + '<div class="sp-num' + (tot && tot.live ? ' is-live' : '')
      +   (tot && tot.partial ? ' is-partial' : '') + '"' + liveTip + '>'
      +   sold + (tot && tot.partial ? '<span class="sp-partial-flag">' + tot.back + '/' + tot.stores + '</span>' : '')
      +   '</div>'
      + '<div class="sp-num' + (tot && tot.live ? ' is-live' : '')
      +   (tot && tot.partial ? ' is-partial' : '') + '"' + liveTip + '>'
      +   (tot ? tot.hit + ' / ' + tot.bts : '&mdash;') + '</div>'
      + '<div class="sp-num sp-money ' + (a ? (a.roi >= 0 ? 'is-pos' : 'is-neg') : '') + '">' + roi + '</div>'
      + '<div><span class="sp-chip is-' + esc(p.status) + '">' + esc(p.status) + '</span></div>'
      + '</div>';
  }

  /* Active programs first — they're the ones you can still act on — then newest to
     oldest. Undated records sort last rather than pretending to be old. */
  function sortPrograms(list) {
    var rank = { active: 0, draft: 1, closed: 2 };
    return list.slice().sort(function (a, b) {
      var ra = rank[a.status] != null ? rank[a.status] : 3;
      var rb = rank[b.status] != null ? rank[b.status] : 3;
      if (ra !== rb) return ra - rb;
      if (!a.start_date && !b.start_date) return 0;
      if (!a.start_date) return 1;
      if (!b.start_date) return -1;
      return b.start_date.localeCompare(a.start_date);
    });
  }

  function wirePrograms() {
    /* "+ New program" was inert: the button has been in the markup since Programs was built
       and NO handler was ever attached to it (`git log -S btnNewProgram -- spiff.js` finds
       nothing). Creating a program only ever happened through the Calculator's "Save as
       program", so that is where this goes — with the model cleared, which is the difference
       between "new" and just switching tabs onto whatever was last modeled. */
    var nb = $('#btnNewProgram');
    if (nb) nb.addEventListener('click', newProgram);

    /* ---- sub-nav. Every control re-renders from the SAME loaded set; nothing refetches,
       so filtering is instant and a filter can never lose data. */
    var q = $('#progSearch');
    if (q) q.addEventListener('input', function () {
      progFilter.q = q.value.trim().toLowerCase();
      renderPrograms();
    });

    var scope = $('#progScope');
    if (scope) scope.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-scope]');
      if (!btn) return;
      progFilter.scope = btn.dataset.scope;
      $$('#progScope button').forEach(function (x) { x.classList.toggle('is-on', x === btn); });
      renderPrograms();
    });

    /* Hero + list are re-rendered wholesale, so delegate from the panel, not the nodes. */
    var panel = $('#panel-programs');
    if (panel) {
      panel.addEventListener('click', function (e) {
        var go = e.target.closest('[data-goto]');
        if (go) { e.preventDefault(); showTab(go.dataset.goto); return; }
        var ed = e.target.closest('[data-edit]');
        if (ed) { openProgram(ed.dataset.edit); return; }
        var row = e.target.closest('.sp-row[data-id]');
        if (row) openProgram(row.dataset.id);
      });
      panel.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        var row = e.target.closest('.sp-row[data-id]');
        if (row) { e.preventDefault(); openProgram(row.dataset.id); }
      });
    }

    var list = $('#programsList');
    if (list) {
      list.addEventListener('click', function (e) {
        var tr = e.target.closest('tr[data-id]');
        if (tr) openProgram(tr.dataset.id);
      });
      list.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        var tr = e.target.closest('tr[data-id]');
        if (tr) { e.preventDefault(); openProgram(tr.dataset.id); }
      });
    }

    /* The sign-in dialog: corner x, Cancel, a click on the backdrop, and Escape. */
    $('#signInClose').addEventListener('click', closeSignIn);
    $('#siCancel').addEventListener('click', closeSignIn);
    $('#signInBack').addEventListener('click', function (e) {
      if (e.target.id === 'signInBack') closeSignIn();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeSignIn();
    });
    $('#siGo').addEventListener('click', doSignIn);
    $('#siPass').addEventListener('keydown', function (e) { if (e.key === 'Enter') doSignIn(); });

    /* ONE SAVE — the top button saves both halves (saveEverything), so the record has no button
       of its own any more. Its sign-in stays: signing in is not saving. */
    var recIn = $(REC.signIn);
    if (recIn) recIn.addEventListener('click', openSignIn);
  }

  /* ------------------------------------------------------------- the record */

  // Session lives in localStorage so it survives closing the tab, for the 30 days GX Core issues
  // (Sky, 2026-11-23: "my computers are private, 30 days is okay"). Before that it was
  // sessionStorage; anyone still signed in there is copied across once so the change logs nobody out.
  function session() {
    try {
      var raw = localStorage.getItem('spiff_session');
      if (!raw) {
        var old = sessionStorage.getItem('spiff_session');
        if (old) { localStorage.setItem('spiff_session', old); raw = old; }
      }
      var s = JSON.parse(raw || 'null');
      if (s && s.expiresAt && new Date(s.expiresAt) < new Date()) { clearSession(); return null; }
      return s;
    } catch (e) { return null; }
  }
  function setSession(s) { try { localStorage.setItem('spiff_session', JSON.stringify(s)); } catch (e) {} }
  // A GX Core sign-in result → the stored session. ONE shape, shared by the sign-in form and the portal
  // hand-off, so the two can never store different things.
  function sessionFromLogin(r) {
    return { user: r.user, name: r.displayName || r.user, avatar: r.avatarConfig || null,
             role: r.role, token: r.token, expiresAt: r.expiresAt };
  }
  function clearSession() {
    try { localStorage.removeItem('spiff_session'); } catch (e) {}
    try { sessionStorage.removeItem('spiff_session'); } catch (e) {}
  }
  function canEdit() {
    var s = session();
    return !!(s && ['admin', 'editor', 'director'].indexOf(s.role) >= 0);
  }

  /* Sign-in belongs in the topbar, reachable from any surface — filing a report from
     Reports shouldn't send you hunting for a program record to sign in from. */
  /* The chip's menu, in the shared order: app info rows, Settings, Version, Sign out.
     Built here rather than inline so the conditional row does not turn the config object into
     a pair of concats mid-literal. */
  function menuItems(connEl) {
    var items = [
      // No action -> a static info row. GX Core status is diagnostic: checked when something
      // looks wrong, not worth a permanent slot in the header.
      { label: connEl ? connEl.textContent.trim() : 'GX Core' }
    ];
    /* Settings holds the kiosk links (Sky, 2026-09-08). EDITOR-ONLY, and offered only when there
       is something behind it: everything in there mints or rotates a link, so a viewer opening it
       would find a panel that can only tell them no. An empty gear is the thing this app has
       already been burned by — see the avatarEdit note in renderAuthChip. */
    if (canEdit()) items.push({ action: 'settings', label: 'Settings' });
    items.push({ action: 'version', label: 'Version', value: APP_VERSION });
    items.push({ action: 'logout', label: 'Sign out', danger: true });
    return items;
  }

  function renderAuthChip() {
    syncNestedSettings();   // before the early returns: the nested door does not depend on the chip
    var b = $('#btnAuth'), slot = $('#userSlot');
    if (!b) return;
    var s = session();
    // Signed OUT: keep the plain Sign in button -- SPIFF is fully readable without a session, so the
    // header must not imply otherwise. Signed IN: the shared avatar+name chip, same as every app.
    b.hidden = !!s;
    if (!slot) return;
    if (!s) { slot.innerHTML = ''; return; }
    var name = s.name || s.user || '';
    // Real avatar when the roster has one; GXAvatar owns the DiceBear rules.
    var ava = window.GXAvatar ? GXAvatar.chip(s.avatar, name) : null;
    var connEl = document.getElementById('conn');
    // Menu built from CONFIG by the shared component -- adding an item later (Settings, when it
    // exists) is one entry here, and it matches every other app automatically.
    // Guarded: the shared scripts come from Pages with a 10-minute cache, so there is always a
    // window where this app has shipped and the shared layer it calls has not arrived yet. An
    // unguarded call throws inside boot() and takes the WHOLE app down over a header detail.
    if (!window.GXTopNav || !GXTopNav.renderUser) {
      // Degrade to the plain Sign in button rather than nothing. Hiding it AND failing to draw the
      // chip leaves the user with no account control at all -- a worse outcome than the old button.
      b.hidden = false; slot.innerHTML = ''; return;
    }
    if (window.GXChangelog) {
      GXChangelog.init({ app: 'spiff', title: 'GX SPIFF', version: APP_VERSION });
    }
    GXTopNav.renderUser(slot, {
      name: name,
      role: s.role || '',
      avatar: ava,
      /* Staff change their own face from the chip (core-admin note, 2026-08-28). Opt-in per app,
         and the row only renders because this object is here — an Avatar row with no way to save
         would be the SPIFF gear all over again.
         No `seed`: the session carries no employee_number, and a name-derived seed is exactly what
         pinning exists to stop mattering. The stored config's own seed wins regardless, so the only
         thing this affects is the preview.
         set_my_avatar takes no ref — the employee is resolved from the session — so this can only
         ever write the caller's own face, which is why it is safe to offer a viewer. */
      avatarEdit: {
        token:  s.token,
        app:    APP,
        client: GX,
        config: s.avatar || null,
        onSaved: function (cfg) {
          /* Write it back to the SESSION, not just the tray. Without this the next renderAuthChip
             — a sign-in state change, a tab switch — repaints from the stale session and the face
             someone just chose reverts in front of them. */
          var cur = session();
          if (cur) { cur.avatar = cfg; setSession(cur); }
          renderAuthChip();
        }
      },
      items: menuItems(connEl)
    });
    // Keep the status row live: #conn is written to by the app, so refresh the row when the menu opens
    // rather than leaving whatever was true at render time.
    var btn = slot.querySelector('.gx-user-btn');
    if (btn) btn.addEventListener('click', function () {
      var src = document.getElementById('conn');
      var row = slot.querySelector('.gx-user-menu .gx-user-item');
      if (src && row) row.textContent = src.textContent.trim();
    });
  }

  /* The shared header emits gx-topnav:action; what each action MEANS stays here. */
  document.addEventListener('gx-topnav:action', function (e) {
    var a = e.detail && e.detail.action;
    if (a === 'logout') {
      clearSession();
      // Back to the gate: with SPIFF gated, an unauthenticated app shell is not a state to leave a
      // user sitting in.
      location.reload();
    }
    if (a === 'settings') openSettings();
    // No 'version' branch: GXTopNav opens the shared release-history popup by default
    // (gx-changelog.js). It used to alert() the number back, which told you nothing you could not
    // already read on the row you clicked — and blocked the page to do it.
  });

  // Delegated from document rather than bound to the button: sign-in is the entry point
  // for every write in the app, so it must not depend on when (or whether) a particular
  // wiring step ran. A direct listener here proved flaky on first click after load.
  function wireAuthChip() {
    document.addEventListener('click', function (e) {
      if (!e.target.closest || !e.target.closest('#btnAuth')) return;
      if (session()) {
        clearSession();
        renderAuthChip();
        /* Signing OUT re-renders the record where it stands — the fields go read-only rather
           than disappearing, which is the whole point of a record anyone can read. */
        syncRecordMount();
        return;
      }
      openSignIn();
    });
  }

  /* ── THE RECORD LIVES ON THE CALCULATOR ───────────────────────────────────────────────────
     One host, as of v1.338. Between v1.336 and v1.337 there were two — the modal and this — and
     the code carried a context object so a single renderer could paint into either. That
     scaffolding did its job: it is what kept one renderRecord, one collectPatch and one saveRecord
     through the move, instead of the second copy this screen has been bitten by before. It has
     been taken down with the modal it existed to support.
     Named constants rather than inlined strings, because the collector, the save and the actuals
     pull all read this form back by selector — four literals to keep in step is how they drift. */
  /* No `save` here any more: ONE button saves both halves (saveEverything), so the record has
     no button of its own to hide or show. */
  /* `when` is the SECOND host, up in "The deal" (index.html #calcWhenHost). One renderer and one
     collector still — this is the same form painted into two places, not two forms. `hosts` is
     what collectPatch and every read-back iterate: a field that lived in only one of them would
     be a field that silently stops saving, which is the exact failure mode the single-host move
     in v1.338 was undoing. Add a host here or it does not exist. */
  var REC = { body: '#calcRecordBody', when: '#calcWhenHost', act: '#actStrip',
              msg: '#calcRecordMsg', signIn: '#calcRecordSignIn' };
  /* THREE HOSTS, NOT TWO. The actuals moved out of the record body into their own figure strip
     near the top of a closed program, where they are what you came to read. They are still the
     same [data-key] inputs — adding the strip here is what keeps recFields, recField$,
     setRecField, pullActuals and collectPatch all reaching them without knowing they moved. */
  REC.hosts = [REC.body, REC.when, REC.act];

  /* Every [data-key] across both hosts, in one list. */
  function recFields() {
    var out = [];
    REC.hosts.forEach(function (h) {
      $$(h + ' [data-key]').forEach(function (el) { out.push(el); });
    });
    return out;
  }
  /* One named field, wherever it is mounted. */
  function recField$(key) {
    for (var i = 0; i < REC.hosts.length; i++) {
      var el = $(REC.hosts[i] + ' [data-key="' + key + '"]');
      if (el) return el;
    }
    return null;
  }

  /* Show the record under the Calculator while it is editing a real program; take it away
     otherwise. EMPTIED, not hidden — the form is read back by id, and a hidden copy still answers
     a lookup, which is how a stale form silently becomes the one being saved. */
  function syncRecordMount() {
    var wrap = $('#calcRecordFold'), body = $(REC.body);
    if (!wrap || !body) return;
    var p = calc.editingId
      ? (state.programs || []).filter(function (x) { return x.program_id === calc.editingId; })[0]
      : null;
    /* The WHEN host is painted either way — it belongs to "The deal", which is on screen whether
       or not a saved program is open. That is the whole point of moving it: a new program needs
       a window before it exists, not after. */
    renderWhen(p);
    if (!p) {
      body.innerHTML = '';
      wrap.hidden = true;
      state.record = null;
      renderRecordSummary(null);
      syncMarketing(null);
      syncPostmortem(null);
      return;
    }
    state.record = p;
    wrap.hidden = false;
    renderRecord(p);
    /* The fold's summary is the record for anyone not opening it, so it is painted with the body
       rather than by whoever happens to collapse the section. */
    renderRecordSummary(p);
    syncMarketing(p);
    syncPostmortem(p);
  }

  /* ── THE MARKETING SECTION (SPIFF 2.0) ─────────────────────────────────────────────────────────
     The content and the rules are all in marketing.js. This is only the join to the app, and every
     piece of it answers nothing at all unless that file's switch says this user may see it. If the
     file fails to load, the rest of the screen carries on without it.

     Saves carry only what changed, and do not go through collectPatch: the section's fields have no
     data-key, so the program's Save button neither reads nor resends them. confirm_brand is sent
     because ticking a task is not a decision about the brand; a program whose brand is not stocked
     yet must not stop somebody recording that the email went out. */
  var MK = window.SpiffMarketing || null;
  function mkOn() { return !!(MK && MK.isVisible(session())); }
  function mkOpts() { return { stores: state.stores.map(function (s) { return s.store_id; }) }; }

  function mkListLine(p) { return mkOn() ? MK.listLine(p, today(), mkOpts()) : ''; }

  function mkOverdueTile(all) {
    if (!mkOn()) return '';
    var n = MK.overdueTotal(all, today(), mkOpts());
    return statTile(n, 'marketing tasks overdue', n ? 'is-neg' : '');
  }

  var mkUi = { moving: '', saved: {} };

  function mkPaint(p) {
    var note = $('#calcMarketingNote'), host = $('#calcMarketingBody');
    if (note) note.textContent = MK.foldNote(p, today(), mkOpts());
    if (!host) return;
    host.innerHTML = MK.sectionHtml(p, {
      today: today(), canEdit: canEdit(), moving: mkUi.moving,
      /* An engine that has not been updated does not send the field at all, and would answer a save
         with "unchanged" while dropping it. */
      engineReady: Object.prototype.hasOwnProperty.call(p, 'marketing_json'),
      stores: state.stores.map(function (s) { return { store_id: s.store_id, name: s.display_name || s.store_id }; }),
      storeName: storeName,
      /* undefined while loading, {} when the engine has none, else the three numbers. */
      smsPricing: state.smsPricing,
      /* undefined while loading, else the engine's { connected, sizes } (counts only, from Crew via Core). */
      swagSizes: state.swagSizes
    });
    loadSmsPricing();
    if (MK.isOn(p, 'shirts')) loadSwagSizes();
  }

  /* STAFF SWAG SIZES — shirt / hat counts per store for the Staff swag card. Loaded only when a plan
     with that item is painted; a failed read shows as "not connected" rather than a wrong count. */
  var swagSizesLoading = false;
  async function loadSwagSizes() {
    if (state.swagSizes !== undefined || swagSizesLoading || !session()) return;
    swagSizesLoading = true;
    try {
      var r = await ENG.jsonp('swagSizes', { token: (session() || {}).token }, { timeoutMs: 25000, retries: 1 });
      state.swagSizes = r && r.ok ? { connected: !!r.connected, sizes: r.sizes || null } : { connected: false };
    } catch (e) {
      state.swagSizes = { connected: false };
    } finally {
      swagSizesLoading = false;
    }
    if (state.record && mkOn() && $('#calcMarketingBody')) mkPaint(state.record);
  }

  /* TEXT BLAST PRICING — list size and Dutchie's two rates, for the Text blast card's per-send cost.
     Loaded once, on the first paint of a marketing plan, not at boot: only the preview users see the
     card. Settings writes back through saveSmsPricing and repaints. */
  var smsPricingLoading = false;
  async function loadSmsPricing(force) {
    if ((state.smsPricing !== undefined && !force) || smsPricingLoading || !session()) return;
    smsPricingLoading = true;
    try {
      var r = await ENG.jsonp('smsPricing', { token: (session() || {}).token }, { timeoutMs: 25000, retries: 1 });
      state.smsPricing = r && r.ok ? (r.pricing || {}) : {};
    } catch (e) {
      state.smsPricing = {};
    } finally {
      smsPricingLoading = false;
    }
    if (state.record && mkOn() && $('#calcMarketingBody')) mkPaint(state.record);
    renderSmsPricingForm();
  }

  function renderSmsPricingForm(msg) {
    var host = $('#smsPricingBody');
    if (!host) return;
    var pr = state.smsPricing;
    if (pr === undefined) { host.innerHTML = '<p class="hint">Loading text pricing&hellip;</p>'; return; }
    var ro = canEdit() ? '' : ' disabled';
    function v(x) { return x == null ? '' : esc(String(x)); }
    var line = MK.smsCostLine(pr);
    host.innerHTML = '<p class="hint">What one text blast costs a vendor: opted-in phones × Dutchie’s rate. '
      + 'Update the list size monthly from Dutchie’s “SMS opted in” segment.</p>'
      + '<div class="sp-sms-grid">'
      + '<label class="mk-fld">Opted-in phones<input type="text" inputmode="numeric" id="smsCount" placeholder="e.g. 5136" value="' + v(pr.count) + '"' + ro + '></label>'
      + '<label class="mk-fld">Count taken on<input type="date" id="smsAsOf" value="' + v(pr.as_of) + '"' + ro + '></label>'
      + '<label class="mk-fld">Rate per text ($)<input type="text" inputmode="decimal" id="smsRateText" placeholder="e.g. 0.03" value="' + v(pr.rate_text) + '"' + ro + '></label>'
      + '<label class="mk-fld">Rate with an image ($)<input type="text" inputmode="decimal" id="smsRateImage" placeholder="e.g. 0.05" value="' + v(pr.rate_image) + '"' + ro + '></label>'
      + '</div>'
      + (canEdit() ? '<button type="button" class="gx-btn gx-btn-green" id="smsSave">Save text pricing</button>' : '')
      + ' <span class="hint" id="smsMsg" role="status">' + esc(msg || (line ? line + '.' : 'Not set yet.')) + '</span>';
    var b = $('#smsSave');
    if (b) b.addEventListener('click', saveSmsPricing);
  }

  async function saveSmsPricing() {
    var b = $('#smsSave'), m = $('#smsMsg');
    if (b) b.disabled = true;
    if (m) m.textContent = 'Saving…';
    try {
      var r = await ENG.jsonp('saveSmsPricing', {
        token: (session() || {}).token,
        count: ($('#smsCount') || {}).value || '', as_of: ($('#smsAsOf') || {}).value || '',
        rate_text: ($('#smsRateText') || {}).value || '', rate_image: ($('#smsRateImage') || {}).value || ''
      }, { timeoutMs: 25000, retries: 0 });
      if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
      state.smsPricing = r.pricing || {};
      renderSmsPricingForm('Saved.');
      if (state.record && mkOn() && $('#calcMarketingBody')) mkPaint(state.record);
    } catch (err) {
      if (b) b.disabled = false;
      if (m) m.textContent = 'Could not save: ' + String(err.message || err);
    }
  }

  function syncMarketing(p) {
    var fold = $('#calcMarketingFold'), host = $('#calcMarketingBody');
    if (!fold || !host) return;
    if (!p || !mkOn()) { fold.hidden = true; host.innerHTML = ''; return; }
    fold.hidden = false;
    mkPaint(p);
    MK.wire(host, {
      program: function () { return state.record; },
      opts: mkOpts,
      moving: function (id) { mkUi.moving = id; mkPaint(state.record); },
      apply: mkApply,
      plan: mkPlanAction,
      assign: mkAssign,
      /* The Featured image picker's list (the engine's webImages). A read; not hedged, like every
         other session-gated marketing route. */
      images: async function (p) {
        var r = await ENG.jsonp('webImages', { token: (session() || {}).token, id: p.program_id }, { timeoutMs: 30000, retries: 1 });
        if (r && r.needsAuth) { clearSession(); openSignIn(); }
        return r;
      },
      /* Make square: the picture comes through the engine (a read, not hedged), and the square copy
         goes back by POST as text/plain (too big for a URL, no CORS preflight). Never retried: a
         repeat is harmless (the engine answers the copy it already made) but pointless. A reply the
         browser cannot read comes back null, and marketing.js finds the copy by its name. */
      imageSource: async function (p, fileId) {
        var r = await ENG.jsonp('webImageSource', { token: (session() || {}).token, id: p.program_id, file: fileId }, { timeoutMs: 60000, retries: 1 });
        if (r && r.needsAuth) { clearSession(); openSignIn(); }
        return r;
      },
      squareSave: async function (p, fileId, sq) {
        var res;
        try {
          res = await fetch(ENGINE, { method: 'POST', body: JSON.stringify({ action: 'webSquareSave', token: (session() || {}).token,
            id: p.program_id, file: fileId, mime: sq.mime, data: sq.data }) });
        } catch (e) { return null; }
        try { return await res.json(); } catch (e) { return null; }
      },
      tick: function (key, on) {
        mkApply(MK.doneOp(key, on, (session() || {}).user || '', new Date().toISOString()));
      }
    });
  }

  /* ── THE MEDIA POST-MORTEM (Mike, 2026-11-10) ──────────────────────────────────────────────────
     Everything is in postmortem.js; this is the join. Behind the Marketing switch, loaded only when
     its fold is opened. None of its routes is hedged: savePostmortem is a write, and the uploads and
     the PDF go by POST (too big for a URL) as text/plain, so the browser sends them without a CORS
     preflight. A POST reply Apps Script will not let us read comes back as null, and postmortem.js
     then checks what was filed by reading it back. */
  var PM = window.SpiffPostmortem || null;
  var pmCtl = null;
  function syncPostmortem(p) {
    var fold = $('#calcPostmortemFold'), host = $('#calcPostmortemBody');
    if (!fold || !host) return;
    /* Mounted once per page: the host keeps its listeners, so a second mount would answer every click twice. */
    if (!p || !PM || !mkOn()) { fold.hidden = true; return; }
    fold.hidden = false;
    if (!pmCtl) {
      pmCtl = PM.mount(host, {
        program: function () { return state.record; },
        canEdit: canEdit,
        logo: 'pm-logo.png',
        jsonp: async function (action, params, opts) {
          var r = await ENG.jsonp(action, Object.assign({ token: (session() || {}).token }, params), opts);
          if (r && r.needsAuth) { clearSession(); openSignIn(); }
          return r;
        },
        post: async function (body) {
          var res;
          try {
            res = await fetch(ENGINE, { method: 'POST', body: JSON.stringify(Object.assign({ token: (session() || {}).token }, body)) });
          } catch (e) {
            return null;      // sent, reply unreadable: the caller checks what was filed
          }
          try { return await res.json(); } catch (e) { return null; }
        },
        folderImages: async function (prog) {
          var r = await ENG.jsonp('webImages', { token: (session() || {}).token, id: prog.program_id }, { timeoutMs: 30000, retries: 1 });
          if (r && r.needsAuth) { clearSession(); openSignIn(); }
          return r;
        }
      });
    }
    /* Read only once the fold is open, so opening a program costs the engine nothing extra. */
    if (fold.open) pmCtl.show();
    if (!fold.dataset.pmWired) {
      fold.dataset.pmWired = '1';
      fold.addEventListener('toggle', function () { if (fold.open && pmCtl) pmCtl.show(); });
    }
  }

  /* ── PHASE 3: THE VENDOR PLAN AND THE TEAM EMAIL ───────────────────────────────────────────────
     Three buttons, each an editor's click. Nothing here sends to a brand: the plan is built, shown or
     filed in SPIFF Reports, and the one email goes to the internal team after a confirmation that
     names the recipients. Retries are off and neither route is hedged, because a second copy of the
     email is a second email; the engine also refuses a repeat unless resend is sent. */
  function mkPlanStatus(text, bad) {
    var el = $('[data-mk-planstatus]');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-bad', !!bad);
  }

  async function mkPlanAction(what, btn) {
    var p = state.record;
    if (!p || !canEdit()) return;
    var base = { token: (session() || {}).token, id: p.program_id };
    var opt = { timeoutMs: 60000, retries: 0 };
    if (btn) btn.disabled = true;
    try {
      if (what === 'notify') return await mkNotify(base, opt);
      mkPlanStatus(what === 'save' ? 'Saving to SPIFF Reports…' : 'Building the plan…');
      var r = await ENG.jsonp('marketingOverview', what === 'save' ? Object.assign({ save: '1' }, base) : base, opt);
      if (r && r.needsAuth) { clearSession(); openSignIn(); return; }
      if (!r || !r.ok) { mkPlanStatus((r && r.error) || 'Could not build the plan', true); return; }
      if (what === 'save') { mkPlanStatus((r.folder === 'vendor' ? 'Saved to the vendor folder: ' : 'Saved to SPIFF Reports: ') + r.name); return; }
      var blob = new Blob(['<!doctype html><meta charset="utf-8"><title>' + r.name + '</title><body style="margin:36px">' + r.html + '</body>'], { type: 'text/html' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = r.name.replace(/\.pdf$/, '.html'); a.target = '_blank';
      document.body.appendChild(a); a.click(); a.remove();
      mkPlanStatus('Plan downloaded. Open it to print or save as a PDF.');
    } catch (err) {
      mkPlanStatus('Not confirmed: ' + String(err && err.message || err), true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function mkNotify(base, opt) {
    mkPlanStatus('Preparing the email…');
    var d = await ENG.jsonp('marketingNotify', Object.assign({ kind: 'plan' }, base), opt);
    if (d && d.needsAuth) { clearSession(); openSignIn(); return; }
    if (!d || !d.ok) { mkPlanStatus((d && d.error) || 'Could not prepare the email', true); return; }
    if (!window.confirm('Email the Green Cross team?\n\nTo: ' + d.to.join(', ') + '\nSubject: ' + d.subject + '\n\n' + d.body)) {
      mkPlanStatus('Not sent.'); return;
    }
    var r = await ENG.jsonp('marketingNotify', Object.assign({ kind: 'plan', send: '1' }, base), opt);
    if (r && r.already && window.confirm((r.error || 'Already sent.') + '\n\nSend it again anyway?')) {
      r = await ENG.jsonp('marketingNotify', Object.assign({ kind: 'plan', send: '1', resend: '1' }, base), opt);
    }
    mkPlanStatus(r && r.ok ? 'Emailed ' + r.to.join(', ') : 'Not sent: ' + ((r && r.error) || 'failed'), !(r && r.ok));
  }

  /* Handing a task to someone: save it like any other click, then, once it is stored, ask the
     engine to tell that person. The engine only emails when the stored owner is that person and it
     has not told them already, so a re-fetched URL sends nothing. Not hedged, no retries. */
  /* `holidayId` hands off a task on a holiday send (its dialog) rather than the open program. */
  async function mkAssign(taskId, person, holidayId) {
    var h = holidayId ? mkFind(holidayId) : null;
    var p = holidayId ? h : state.record;
    if (!p || !canEdit()) return;
    var view = h ? MK.holidayProgram(h) : p;
    var ops = MK.assignOp(view, taskId, person);
    if (!ops.length) return;
    await mkApply(ops, holidayId);
    var stored = ((p.marketing_json || {}).own || {})[taskId] || '';
    if (!stored || stored !== person) return;
    view = h ? MK.holidayProgram(h) : p;
    var g = MK.groupTasks(MK.tasksOf(view, mkOpts())).filter(function (x) { return x.id === taskId; })[0];
    if (!g) return;
    try {
      var r = await ENG.jsonp('marketingAssign', Object.assign({
        token: (session() || {}).token, id: view.program_id, task: taskId, person: person,
        text: g.text, due: g.due || '', item: g.item ? MK.ITEMS[g.item].t : ''
      }, h ? { kind: 'holiday' } : {}), { timeoutMs: 60000, retries: 0 });
      if (r && r.needsAuth) { clearSession(); openSignIn(); return; }
      mkStatus(r && r.ok ? (r.sent ? 'Saved. Emailed ' + r.to + '.' : 'Saved.') : 'Saved, but the email did not go: ' + ((r && r.error) || 'failed'), !(r && r.ok));
    } catch (err) {
      mkStatus('Saved, but the email is not confirmed: ' + String(err && err.message || err), true);
    }
  }

  function mkStatus(text, bad) {
    var el = (mkView.dlg && mkView.dlg.kind === 'holiday' && $('#mkDlg [data-mk-status]')) || $('[data-mk-status]');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-bad', !!bad);
  }

  /* A program, or a holiday send (its own tab, its own save route), by id. */
  function mkFind(id) {
    return (state.programs || []).filter(function (x) { return x.program_id === id; })[0]
      || (state.holidays || []).filter(function (x) { return x.holiday_id === id; })[0] || null;
  }

  /* `programId` is for the Tasks view, which ticks a task on a program that is not the one open,
     and for a holiday send. It saves through the same delta path, so the screens cannot disagree
     about what is done. */
  function mkApply(ops, programId) {
    var p = programId ? mkFind(programId) : state.record;
    if (!p || !ops || !ops.length || !canEdit()) return;
    if (!Object.prototype.hasOwnProperty.call(p, 'marketing_json')) return;
    var id = p.program_id || p.holiday_id;
    if (!Object.prototype.hasOwnProperty.call(mkUi.saved, id)) mkUi.saved[id] = p.marketing_json;
    p.marketing_json = MK.applyOps(p.marketing_json, ops);
    mkUi.moving = '';
    if (state.record === p) mkPaint(p);
    mkRenderViews();
    return mkSaver().add(id, ops);
  }

  var mkSaverInst = null;
  function mkSaver() {
    if (mkSaverInst) return mkSaverInst;
    mkSaverInst = MK.makeSaver(async function (id, ops) {
      var patch = JSON.stringify({ marketing_delta: ops });
      var holiday = (state.holidays || []).some(function (x) { return x.holiday_id === id; });
      var r = holiday
        ? await ENG.jsonp('saveHolidayPlan', { token: (session() || {}).token, id: id, patch: patch })
        : await ENG.jsonp('editProgram', { token: (session() || {}).token, id: id, confirm_brand: '1', patch: patch });
      if (r && r.needsAuth) { clearSession(); openSignIn(); throw new Error('signed out'); }
      if (!r || !r.ok) throw new Error((r && r.error) || 'save failed');
      return r;
    }, function (phase, res, id) {
      var p = mkFind(id);
      if (phase === 'saving') { mkStatus('Saving…'); return; }
      if (phase === 'failed') {
        /* The screen was ahead of the sheet. Put it back, so nothing reads as done that is not. */
        if (p && Object.prototype.hasOwnProperty.call(mkUi.saved, id)) p.marketing_json = mkUi.saved[id];
        delete mkUi.saved[id];
        if (p && state.record === p) mkPaint(p);
        mkRenderViews();
        mkStatus('Not saved: ' + String((res && res.message) || 'save failed').replace(/[.\s]+$/, '')
                 + '. The screen is back to what is stored.', true);
        return;
      }
      /* What the engine stored is the truth, once nothing newer is waiting to go. */
      if (p && res && Object.prototype.hasOwnProperty.call(res, 'marketing_json')) {
        mkUi.saved[id] = res.marketing_json;
        if (phase === 'saved') {
          var same = JSON.stringify(p.marketing_json) === JSON.stringify(res.marketing_json);
          p.marketing_json = res.marketing_json;
          if (!same && state.record === p) mkPaint(p);
          if (!same && p.holiday_id) mkRenderViews();
          renderPrograms();
        }
      }
      if (phase === 'saved') mkStatus('Saved');
    });
    return mkSaverInst;
  }

  /* ── PHASE 2: LIST / CALENDAR / TASKS, AND PENCILED BRANDS ─────────────────────────────────────
     All inside the Programs tab (the app deliberately has three top-level tabs), all behind the same
     switch as the rest of the section: with mkOn() false nothing here draws and the tab is exactly
     what it was. A pencil is NOT a program. It lives in the engine's own `pencils` tab, which nothing
     that pays anybody or feeds a kiosk reads; the only way one becomes a program is a person pressing
     Lock it in. None of the pencil routes is in ENGINE_HEDGE_READS: a hedged write runs twice. */
  var mkView = { view: 'list', offset: 0, owner: '', dlg: null, wired: false, loading: false, ready: true,
                 holLoading: false, holReady: true, vdLoading: false, vdReady: true };

  function mkStoreList() {
    return state.stores.map(function (s) { return { store_id: s.store_id, name: s.display_name || s.store_id }; });
  }
  /* Whole pay periods, ascending: last fortnight, this one, and a run ahead. */
  function mkPeriods() {
    var now = periodIndexOf(today()), out = [];
    for (var i = now - 1; i <= now + PP_FUTURE + 2; i++) out.push(periodByIndex(i));
    return out;
  }

  async function mkLoadPencils() {
    if (mkView.loading || state.pencils) return;
    mkView.loading = true;
    try {
      var r = await ENG.jsonp('pencils', { token: (session() || {}).token });
      if (r && r.needsAuth) { state.pencils = null; return; }
      /* An engine that has not been updated answers "Unknown action". Say so instead of showing an
         empty calendar that looks like there is nothing penciled. */
      mkView.ready = !!(r && r.ok && Array.isArray(r.pencils));
      state.pencils = mkView.ready ? r.pencils : [];
    } catch (e) {
      mkView.ready = false;
      state.pencils = [];
    } finally {
      mkView.loading = false;
    }
    mkRenderViews();
  }

  /* Holiday sends: their own tab and their own read, never hedged. Like pencils, an engine that has
     not been updated says so rather than looking like there are none. */
  async function mkLoadHolidays() {
    if (mkView.holLoading || state.holidays) return;
    mkView.holLoading = true;
    try {
      var r = await ENG.jsonp('holidays', { token: (session() || {}).token });
      if (r && r.needsAuth) { state.holidays = null; return; }
      mkView.holReady = !!(r && r.ok && Array.isArray(r.holidays));
      state.holidays = mkView.holReady ? r.holidays : [];
    } catch (e) {
      mkView.holReady = false;
      state.holidays = [];
    } finally {
      mkView.holLoading = false;
    }
    mkRenderViews();
  }
  function mkHolidayPrograms() { return (state.holidays || []).map(MK.holidayProgram); }

  /* Standalone vendor days (a visit with no program): their own tab and read, never hedged. An engine
     that has not been updated says so rather than looking like there are none. */
  async function mkLoadVdaysSolo() {
    if (mkView.vdLoading || state.vdaysSolo) return;
    mkView.vdLoading = true;
    try {
      var r = await ENG.jsonp('standaloneVdays', { token: (session() || {}).token });
      if (r && r.needsAuth) { state.vdaysSolo = null; return; }
      mkView.vdReady = !!(r && r.ok && Array.isArray(r.vdays));
      state.vdaysSolo = mkView.vdReady ? r.vdays : [];
    } catch (e) {
      mkView.vdReady = false;
      state.vdaysSolo = [];
    } finally {
      mkView.vdLoading = false;
    }
    mkRenderViews();
  }
  function mkIsVdayApprover() { return MK.VDAY_APPROVERS.indexOf(String((session() || {}).user || '').toLowerCase()) >= 0; }

  /* Which top-bar button is lit while the Programs panel shows. Programs IS the List view; on
     Calendar, Tasks or Deals page that button lights instead. Inside a program (state.tab is
     'calculator') Programs stays lit, as NAV_OWNER says. Called from showTab and mkRenderViews. */
  function mkLightNav() {
    if (!mkView) return;
    var view = mkOn() && state.tab === 'programs' ? mkView.view : 'list';
    $$('#mkViewSeg button').forEach(function (b) { b.classList.toggle('is-active', b.dataset.mkView === view); });
    if (view !== 'list') {
      var p = $('#tabs .gx-topnav-tab[data-tab="programs"]');
      if (p) p.classList.remove('is-active');
    }
  }

  function mkRenderViews() {
    var seg = $('#mkViewSeg'), host = $('#mkView'), pens = $('#mkPencils');
    if (!seg || !host || !pens) return;
    var on = mkOn(), view = on ? mkView.view : 'list';
    seg.hidden = !on;
    /* The search box and the Active / Draft / Closed filter only filter the list, so they leave
       with it rather than sitting over a calendar they do nothing to. */
    ['#progStats', '#progRunning', '#progDrafts', '#progClosed', '#progScope'].forEach(function (sel) {
      var el = $(sel);
      if (el) el.hidden = view !== 'list';
    });
    var search = $('#progSearch');
    if (search && search.parentNode) search.parentNode.hidden = view !== 'list';
    if (!on) { pens.innerHTML = ''; host.innerHTML = ''; host.hidden = true; return; }
    mkWireViews();
    mkLightNav();
    var late = MK.overdueTotal((state.programs || []).concat(mkHolidayPrograms()), today(), mkOpts());
    var badge = $('#mkLateBadge');
    if (badge) badge.textContent = late || '';
    mkLoadPencils();
    mkLoadHolidays();
    mkLoadVdaysSolo();

    var pencils = state.pencils || [];
    var ctx = { today: today(), canEdit: canEdit(), offset: mkView.offset, owner: mkView.owner,
                stores: mkStoreList(), storeName: storeName, holidays: state.holidays || [], vdaysSolo: state.vdaysSolo || [] };
    var notice = (mkView.ready ? '' : '<div class="mk-warn">The engine has not been updated yet, so penciled brands cannot load or save. The rest works.</div>')
      + (mkView.holReady ? '' : '<div class="mk-warn">The engine has not been updated yet, so holiday sends cannot load or save. The rest works.</div>')
      + (mkView.vdReady ? '' : '<div class="mk-warn">The engine has not been updated yet, so standalone vendor days cannot load or save. The rest works.</div>');
    pens.innerHTML = view === 'list' ? MK.pencilListHtml(pencils, ctx) : '';
    host.hidden = view === 'list';
    if (view === 'calendar') host.innerHTML = notice + MK.calendarHtml(state.programs, pencils, ctx);
    else if (view === 'tasks') host.innerHTML = MK.tasksAcrossHtml((state.programs || []).concat(mkHolidayPrograms()), ctx);
    else if (view === 'site' && window.SpiffSite) window.SpiffSite.render(host, mkSiteCtx());
    else host.innerHTML = '';
    mkDlgPaint();
  }

  /* The Deals page view (site.js): the weekly lines and brand logos on greencrosscanna.com/deals.
     Its own routes, none hedged — every one but the read is a write. */
  function mkSiteCtx() {
    return {
      user: (session() || {}).user || '', canEdit: canEdit(), brands: state.brands || [],
      repaint: function () { if (mkView.view === 'site') window.SpiffSite.render($('#mkView'), mkSiteCtx()); },
      call: async function (action, params) {
        var r = await ENG.jsonp(action, Object.assign({ token: (session() || {}).token }, params));
        if (r && r.needsAuth) { clearSession(); openSignIn(); throw new Error('You were signed out. Sign in and try again.'); }
        if (r && r.error === 'Unknown action: ' + action) return { ok: false };
        if (!r || !r.ok) throw new Error((r && r.error) || 'That did not save');
        return r;
      }
    };
  }

  function mkDlgPaint() {
    var d = $('#mkDlg'), s = mkView.dlg;
    if (!d) return;
    if (!s || !mkOn()) { d.hidden = true; d.innerHTML = ''; return; }
    if (s.kind === 'holiday') return mkHolidayDlgPaint(d, s);
    if (s.kind === 'svday') return mkVdayDlgPaint(d, s);
    var pencils = state.pencils || [];
    var ctx = { today: today(), canEdit: canEdit(), periods: mkPeriods(), programs: state.programs, pencils: pencils,
                day: s.day, error: s.error || '' };
    var x = s.kind === 'detail'
      ? pencils.filter(function (q) { return q.pencil_id === s.id; })[0] : null;
    if (s.kind === 'detail' && !x) { mkView.dlg = null; d.hidden = true; d.innerHTML = ''; return; }
    var keep = d.querySelector('#mkPfBrand'), note = d.querySelector('#mkPfNote');
    var typed = { brand: keep ? keep.value : '', note: note ? note.value : '' };
    d.innerHTML = '<div class="mk-dlg-box" role="dialog" aria-modal="true">'
      + (s.kind === 'form' ? MK.pencilFormHtml(ctx) : MK.pencilDetailHtml(x, ctx)) + '</div>';
    d.hidden = false;
    var b = d.querySelector('#mkPfBrand'), n = d.querySelector('#mkPfNote');
    if (b && typed.brand) b.value = typed.brand;
    if (n && typed.note) n.value = typed.note;
    var first = d.querySelector('input,button');
    if (first && !s.painted) { first.focus(); s.painted = true; }
  }

  /* A holiday send's dialog: its fields, and once saved its tasks, ticked and handed off exactly as a
     program's are. What has been typed and not saved survives a repaint (a tick repaints). */
  function mkHolidayDlgPaint(d, s) {
    var h = s.id ? (state.holidays || []).filter(function (x) { return x.holiday_id === s.id; })[0] : null;
    if (s.id && !h) { mkView.dlg = null; d.hidden = true; d.innerHTML = ''; return; }
    var typed = d.querySelector('#mkHfName') ? mkHolidayForm(d) : null;
    d.innerHTML = '<div class="mk-dlg-box" role="dialog" aria-modal="true">'
      + MK.holidayDialogHtml(h, { today: today(), canEdit: canEdit(), moving: mkUi.moving, storeName: storeName, error: s.error || '' }) + '</div>';
    d.hidden = false;
    if (typed) {
      d.querySelector('#mkHfName').value = typed.name;
      d.querySelector('#mkHfDate').value = typed.send_date;
      d.querySelector('#mkHfNote').value = typed.note;
      $$('[data-mk-hfch]', d).forEach(function (c) { c.checked = typed.channels.indexOf(c.dataset.mkHfch) >= 0; });
      mkHolidaySuggest(d, false);
    }
    MK.wire(d, {
      program: function () {
        var cur = mkView.dlg && mkView.dlg.kind === 'holiday' && mkView.dlg.id ? mkFind(mkView.dlg.id) : null;
        return cur ? MK.holidayProgram(cur) : null;
      },
      opts: function () { return {}; },
      moving: function (id) { mkUi.moving = id; mkDlgPaint(); },
      apply: function (ops) { return mkApply(ops, mkView.dlg && mkView.dlg.id); },
      plan: function () {},
      assign: function (task, person) { return mkAssign(task, person, mkView.dlg && mkView.dlg.id); },
      tick: function (key, on) {
        mkApply(MK.doneOp(key, on, (session() || {}).user || '', new Date().toISOString()), mkView.dlg && mkView.dlg.id);
      }
    });
    if (!d.__mkHolSuggest) {
      d.__mkHolSuggest = true;
      d.addEventListener('input', function (e) { if (e.target.id === 'mkHfName' || e.target.id === 'mkHfDate') mkHolidaySuggest(d, e.target.id === 'mkHfName'); });
    }
    var first = d.querySelector('input,button');
    if (first && !s.painted) { first.focus(); s.painted = true; }
  }
  /* A standalone vendor day's dialog. What has been typed and not saved survives a repaint. */
  function mkVdayDlgPaint(d, s) {
    var v = s.id ? (state.vdaysSolo || []).filter(function (x) { return x.vday_id === s.id; })[0] : null;
    if (s.id && !v) { mkView.dlg = null; d.hidden = true; d.innerHTML = ''; return; }
    var typed = d.querySelector('#mkVfBrand') ? mkVdayForm(d) : null;
    var logo = mkVdayLogo(typed ? typed.brand : (v ? v.brand : ''));
    d.innerHTML = '<div class="mk-dlg-box" role="dialog" aria-modal="true">'
      + MK.vendorDayDialogHtml(v, { today: today(), canEdit: canEdit(), stores: mkStoreList(), approver: mkIsVdayApprover(), error: s.error || '', logo: logo }) + '</div>';
    d.hidden = false;
    if (typed) {
      d.querySelector('#mkVfBrand').value = typed.brand;
      d.querySelector('#mkVfDate').value = typed.date;
      d.querySelector('#mkVfTime').value = typed.time;
      d.querySelector('#mkVfNote').value = typed.note;
      d.querySelector('#mkVfDeal').value = typed.web_deal;
      d.querySelector('#mkVfOffer').value = typed.web_offer;
      d.querySelector('#mkVfWeb').checked = typed.web_on;
      d.querySelector('#mkVfWebBox').hidden = !typed.web_on;
      var ap = d.querySelector('#mkVfApprove');
      if (ap && typed.approve !== null) ap.checked = typed.approve;
      $$('[data-mk-vfst]', d).forEach(function (c) { c.checked = typed.stores.indexOf(c.dataset.mkVfst) >= 0; });
    }
    if (!d.__mkVfLogoWired) {
      d.__mkVfLogoWired = true;
      d.addEventListener('input', function (e) { if (e.target && e.target.id === 'mkVfBrand') mkVdayLogoPaint(d); });
    }
    var first = d.querySelector('input,button');
    if (first && !s.painted) { first.focus(); s.painted = true; }
  }
  /* The logo this vendor day will carry on the deals page, from the Deals page view's brand list
     (site.js). The engine makes the same check and will not publish a day without one. */
  function mkVdayLogo(brand) {
    if (!window.SpiffSite || !window.SpiffSite.vendorsFor) return null;
    var ctx = mkSiteCtx();
    ctx.repaint = function () { if (mkView.dlg && mkView.dlg.kind === 'svday') mkVdayLogoPaint($('#mkDlg')); };
    return MK.vdayLogoStatus(brand, window.SpiffSite.vendorsFor(ctx), state.brands || []);
  }
  function mkVdayLogoPaint(d) {
    var box = d && $('#mkVfLogo', d);
    if (box) box.innerHTML = MK.vdayLogoHtml(mkVdayLogo((($('#mkVfBrand', d) || {}).value) || ''), canEdit());
  }
  function mkVdayForm(d) {
    var ap = $('#mkVfApprove', d);
    return {
      brand: ($('#mkVfBrand', d) || {}).value || '', date: ($('#mkVfDate', d) || {}).value || '',
      time: ($('#mkVfTime', d) || {}).value || '', note: ($('#mkVfNote', d) || {}).value || '',
      web_on: !!($('#mkVfWeb', d) || {}).checked, web_deal: ($('#mkVfDeal', d) || {}).value || '',
      web_offer: ($('#mkVfOffer', d) || {}).value || '', approve: ap ? ap.checked : null,
      stores: $$('[data-mk-vfst]', d).filter(function (c) { return c.checked; }).map(function (c) { return c.dataset.mkVfst; })
    };
  }

  /* The suggested send date (see sendSuggestion in marketing.js). Typing a known holiday's name fills
     the date only while the box is empty or still holds the date it filled in last, so a date the
     person chose is never overwritten. */
  function mkHolidaySuggest(d, fromName) {
    var name = $('#mkHfName', d), date = $('#mkHfDate', d), hint = $('#mkHfHint', d);
    if (!name || !date || !hint || !canEdit()) return;
    var s = MK.sendSuggestion(name.value, date.value, today());
    if (fromName && s && (!date.value || date.value === date.dataset.auto)) { date.value = s.date; date.dataset.auto = s.date; }
    hint.innerHTML = MK.suggestionHtml(MK.sendSuggestion(name.value, date.value, today()), date.value);
  }
  function mkHolidayForm(d) {
    return {
      name: ($('#mkHfName', d) || {}).value || '', send_date: ($('#mkHfDate', d) || {}).value || '',
      note: ($('#mkHfNote', d) || {}).value || '',
      channels: $$('[data-mk-hfch]', d).filter(function (c) { return c.checked; }).map(function (c) { return c.dataset.mkHfch; })
    };
  }

  function mkDlgOpen(state_) { mkView.dlg = state_; mkDlgPaint(); }
  function mkDlgClose() { mkView.dlg = null; mkDlgPaint(); }
  function mkDlgError(msg) { if (mkView.dlg) { mkView.dlg.error = msg; mkDlgPaint(); } }

  /* The dialog button that started a call says it is working until the engine answers, and takes no
     second click (Sky, 2026-11-05: "Add it" showed nothing, so people clicked again). Set only once
     validation and any confirm have passed, because this is where the call starts. */
  async function mkPencilCall(action, params) {
    var LABEL = { lockPencil: 'Locking in…', releasePencil: 'Releasing…', cancelStandaloneVday: 'Canceling…', cancelHoliday: 'Canceling…' };
    var btn = mkView.actBtn;
    mkView.actBtn = null;
    var stop = btn && typeof MK !== 'undefined' && MK && MK.busyButton ? MK.busyButton(btn, LABEL[action] || 'Saving…') : function () {};
    try {
      var r = await ENG.jsonp(action, Object.assign({ token: (session() || {}).token }, params));
      if (r && r.needsAuth) { clearSession(); openSignIn(); throw new Error('You were signed out. Sign in and try again.'); }
      if (!r || !r.ok) throw new Error((r && r.error) || 'That did not save');
      return r;
    } finally { stop(); }
  }

  async function mkPencilAct(name, id) {
    var d = $('#mkDlg');
    if (name === 'dlgclose') return mkDlgClose();
    if (name === 'penadd') return mkDlgOpen({ kind: 'form', day: '' });
    if (name === 'holadd') return mkDlgOpen({ kind: 'holiday', id: '' });
    if (name === 'svadd') return mkDlgOpen({ kind: 'svday', id: '' });
    if (name === 'svlogo') {
      /* The brand's logo card opens in a popup over this form (Sky, 2026-11-05): nothing typed here is
         lost and nobody leaves the page. The form's logo line repaints as the popup saves. */
      var lb = (($('#mkVfBrand', d) || {}).value || '').trim();
      if (!window.SpiffSite || !window.SpiffSite.openBrandPopup || !lb) return;
      var lst = mkVdayLogo(lb);
      window.SpiffSite.openBrandPopup((lst && lst.brand) || lb, mkSiteCtx(), function () { mkVdayLogoPaint($('#mkDlg')); });
      return;
    }
    if (name === 'holsuggest') {
      var box = $('#mkHfDate', d);
      if (box) { box.value = id; box.dataset.auto = id; mkHolidaySuggest(d, false); }
      return;
    }
    if (!canEdit()) return;
    try {
      if (name === 'holsave') {
        var f = mkHolidayForm(d);
        if (!f.name.trim()) return mkDlgError('Name the holiday send.');
        if (!f.send_date) return mkDlgError('Pick a send date.');
        if (!f.channels.length) return mkDlgError('Pick email, text, or both.');
        var hr = await mkPencilCall('saveHoliday', { id: id, name: f.name.trim(), send_date: f.send_date, channels: f.channels.join(','), note: f.note });
        state.holidays = (state.holidays || []).filter(function (q) { return q.holiday_id !== hr.holiday.holiday_id; }).concat([hr.holiday]);
        /* A new one stays open, now showing its tasks. */
        mkView.dlg = { kind: 'holiday', id: hr.holiday.holiday_id, painted: true };
        d.innerHTML = '';
        mkRenderViews();
      } else if (name === 'svsave') {
        var vf = mkVdayForm(d);
        if (!vf.brand.trim()) return mkDlgError('Add the brand that is visiting.');
        if (!vf.date) return mkDlgError('Pick the date of the vendor day.');
        if (vf.web_on) {
          var warn = MK.vdayCopyWarning(vf.brand, { deal: vf.web_deal, offer: vf.web_offer });
          if (warn && vf.approve) return mkDlgError(warn);
        }
        var params = { id: id, brand: vf.brand.trim(), stores: vf.stores.join(','), date: vf.date, time: vf.time.trim(), note: vf.note,
                       web_on: vf.web_on ? '1' : '0', web_deal: vf.web_deal, web_offer: vf.web_offer };
        if (vf.approve !== null) params.approve = vf.approve && vf.web_on ? '1' : '0';
        var vr = await mkPencilCall('saveStandaloneVday', params);
        state.vdaysSolo = (state.vdaysSolo || []).filter(function (q) { return q.vday_id !== vr.vday.vday_id; }).concat([vr.vday]);
        mkDlgClose(); mkRenderViews();
      } else if (name === 'svcancel') {
        if (!window.confirm('Cancel this vendor day? It comes off the calendar and the deals page. The record is kept.')) return;
        await mkPencilCall('cancelStandaloneVday', { id: id });
        state.vdaysSolo = (state.vdaysSolo || []).filter(function (q) { return q.vday_id !== id; });
        mkDlgClose(); mkRenderViews();
      } else if (name === 'holcancel') {
        if (!window.confirm('Cancel this holiday send? Its tasks come off every list. The record is kept.')) return;
        await mkPencilCall('cancelHoliday', { id: id });
        state.holidays = (state.holidays || []).filter(function (q) { return q.holiday_id !== id; });
        mkDlgClose(); mkRenderViews();
      } else if (name === 'pensave') {
        var brand = ($('#mkPfBrand', d) || {}).value || '', first = ($('#mkPfFirst', d) || {}).value, last = ($('#mkPfLast', d) || {}).value;
        if (!brand.trim()) return mkDlgError('Add a brand name to pencil it in.');
        if (last < first) return mkDlgError('The last pay period comes before the first. Pick a later one.');
        var r = await mkPencilCall('savePencil', { brand: brand.trim(), start_date: first, end_date: last, note: ($('#mkPfNote', d) || {}).value || '' });
        state.pencils = (state.pencils || []).filter(function (q) { return q.pencil_id !== r.pencil.pencil_id; }).concat([r.pencil]);
        mkDlgClose(); mkRenderViews();
      } else if (name === 'penrelease') {
        await mkPencilCall('releasePencil', { id: id });
        state.pencils = (state.pencils || []).filter(function (q) { return q.pencil_id !== id; });
        mkDlgClose(); mkRenderViews();
      } else if (name === 'penlock') {
        var nf = $('#mkLkFirst', d), nl = $('#mkLkLast', d);
        if (nf && nl && nl.value < nf.value) return mkDlgError('The last pay period comes before the first. Pick a later one.');
        var res = await mkPencilCall('lockPencil', {
          id: id, start_date: nf ? nf.value : '', end_date: nl ? nl.value : '',
          stores: JSON.stringify(state.stores.map(function (s) { return s.store_id; }))
        });
        state.pencils = (state.pencils || []).filter(function (q) { return q.pencil_id !== id; });
        mkDlgClose();
        await loadPrograms();
        mkRenderViews();
        openProgram(res.program_id);
      }
    } catch (e) {
      mkDlgError(String((e && e.message) || e));
    }
  }

  function mkWireViews() {
    if (mkView.wired) return;
    mkView.wired = true;
    var api = {
      /* The view buttons live in the top bar now, so one can be pressed from Reports, History or
         an open program: go back to the Programs panel first, which is where every view paints. */
      view: function (v) { mkView.view = v; if (state.tab !== 'programs') showTab('programs'); mkRenderViews(); },
      nav: function (n) { mkView.offset = n === 0 ? 0 : mkView.offset + n; mkRenderViews(); },
      owner: function (o) { mkView.owner = o; mkRenderViews(); },
      tick: function (programId, key, on) {
        mkApply(MK.doneOp(key, on, (session() || {}).user || '', new Date().toISOString()), programId);
      },
      penAdd: function (day) { if (canEdit()) mkDlgOpen({ kind: 'form', day: day }); },
      pencil: function (id) { mkDlgOpen({ kind: 'detail', id: id }); },
      holiday: function (id) { mkDlgOpen({ kind: 'holiday', id: id }); },
      svday: function (id) { mkDlgOpen({ kind: 'svday', id: id }); },
      svweb: function (on) { var b = $('#mkVfWebBox', $('#mkDlg')); if (b) b.hidden = !on; },
      act: function (name, id) {
        var dlg = $('#mkDlg');
        mkView.actBtn = dlg && !dlg.hidden ? dlg.querySelector('[data-mk-act="' + name + '"]') : null;
        return mkPencilAct(name, id);
      },
      open: function (id) { mkDlgClose(); openProgram(id); },
      pfChange: function () {
        var d = $('#mkDlg'), w = $('#mkPfWarn', d), a = $('#mkPfFirst', d), b = $('#mkPfLast', d);
        if (!w || !a || !b) return;
        w.innerHTML = b.value < a.value ? '<div class="mk-warn">The last pay period comes before the first. Pick a later one.</div>'
          : MK.overlapHtml(state.programs, state.pencils || [], a.value, b.value);
      }
    };
    ['#mkView', '#mkPencils', '#mkViewSeg', '#mkDlg'].forEach(function (sel) {
      var el = $(sel);
      if (el) MK.wireViews(el, api);
    });
    var dlg = $('#mkDlg');
    if (dlg) dlg.addEventListener('click', function (e) { if (e.target === dlg) mkDlgClose(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && mkView.dlg && !document.querySelector('#stLogoDlg:not([hidden])')) mkDlgClose(); });
  }

  /* ── THE WAY INTO A PROGRAM ───────────────────────────────────────────────────────────────
     Every list row, every Edit button, every History row lands here, and here lands on the
     Calculator with the record mounted underneath it. One screen per program.

     There is no record modal any more — it went in v1.338, leaving only the sign-in dialog that
     was the one thing it still did better than a panel. */
  function openProgram(id) {
    var p = (state.programs || []).filter(function (x) { return x.program_id === id; })[0];
    if (!p) return;
    openInCalculator(p);
  }

  function field(label, key, value, type) {
    var ro = canEdit() ? '' : ' readonly';
    return '<label class="fld"><span>' + esc(label) + '</span>'
      + '<input class="gx-input" data-key="' + esc(key) + '" type="' + (type || 'text') + '" value="' + esc(value == null ? '' : value) + '"' + ro + '></label>';
  }

  /* <input type="date"> accepts ONLY yyyy-mm-dd. Hand it anything else and it renders EMPTY —
     silently — and an empty date field then patches the stored value to ''. Three of the 23
     live programs carry non-ISO dates (two blank, one "8/17/26" whose end date is the corrupt
     "8/3026"), so opening those records and pressing Save would have wiped the window a
     closed program was paid against.
     Normalizes what can be normalized; returns null for what cannot, so the caller can show
     the raw value rather than pretend there is none. */
  function toISODate(v) {
    var raw = String(v == null ? '' : v).trim();
    if (!raw) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    var m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(raw);
    if (m) {
      var yy = Number(m[3]);
      var year = m[3].length === 2 ? (yy >= 70 ? 1900 + yy : 2000 + yy) : yy;
      var mo = Number(m[1]), da = Number(m[2]);
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        return year + '-' + String(mo).padStart(2, '0') + '-' + String(da).padStart(2, '0');
      }
    }
    return null;                       // unparseable — "8/3026" lands here
  }

  function selField(label, key, value, opts) {
    var ro = canEdit() ? '' : ' disabled';
    return '<label class="sp-fld"><span>' + esc(label) + '</span>'
      + '<select class="sp-in" data-key="' + esc(key) + '"' + ro + '>'
      + opts.map(function (o) {
          return '<option value="' + esc(o.v) + '"' + (String(o.v) === String(value == null ? '' : value) ? ' selected' : '')
            + '>' + esc(o.l) + '</option>';
        }).join('')
      + '</select></label>';
  }

  /* ── ONE ACTUALS FIELD ────────────────────────────────────────────────────────────────────
     recField's readonly follows canEdit(), which is a question about the USER. These six also
     have to answer a question about the RECORD — has anyone deliberately opened them — so they
     get their own builder rather than a fifth argument on the shared one. Still an <input>
     when locked, deliberately: pullActuals writes through setRecField and collectPatch reads
     back by [data-key], and a readonly input does both while refusing the keyboard. Swapping
     in a <span> would have silently cut the measured figures out of the save. */
  function actField(label, key, value, open, shown) {
    return '<label class="sp-fld sp-act' + (open ? '' : ' is-locked') + '"><span>' + esc(label) + '</span>'
      /* ── LOCKED, THE CELL SHOWS A FIGURE AND HIDES THE INPUT ────────────────────────────────
         The input is still there, still carrying [data-key], because it IS the save path:
         pullActuals writes through setRecField and collectPatch reads back by key, and swapping
         in a span would silently cut the measured figures out of the save. What changes is which
         of the two a reader sees. `shown` is the formatted figure — "$275", "1,176%", "11 / 14" —
         which a raw number input cannot render and which is the whole point of the strip. */
      + (open || shown == null ? ''
         : '<span class="sp-act-v" aria-hidden="true">' + shown + '</span>')
      + '<input class="sp-in sp-num-in" data-key="' + esc(key) + '" type="number"'
      + ' value="' + esc(value == null ? '' : value) + '"'
      + (open && canEdit() ? '' : ' readonly')
      + (open ? '' : ' tabindex="-1" title="Measured, not typed — press Correct by hand to edit"')
      + '></label>';
  }

  /* ── ACTUALS, AS A FIGURE STRIP ───────────────────────────────────────────────────────────
     Same seven fields, same save path, different default posture. They were seven open number
     boxes two-across on every record — 400px of form — including a CLOSED one whose figures had
     already gone out on an invoice. Read-only was already the rule; this makes the default state
     LOOK like what it is: six figures you read, and a seventh (revenue) that nothing reads.

     Revenue is on the ⓘ rather than in the strip. Nothing consumes it — the brand report derives
     added_revenue fresh — and it is the field that rotted unnoticed for a month because it was
     the only one a pull could not reach. Out of the six-across row, still in the DOM, still
     saved, still corrected by hand when the strip is unlocked. */
  function renderActuals(p) {
    var host = $(REC.act);
    if (!host || !p) return;
    var a = p.actual_json || {};
    var open = canEdit() && calc.actualsOpenFor === p.program_id;
    var per = normalModel((p.payout_json || {}).model || p.payout_type) === 'per_unit';
    var planned = (p.target_json || {}).budtenders || 0;

    var note = $('#actNote'), info = $('#actInfo'), unlock = $('#actUnlock'), pull = $('#actPull');
    if (note) note.textContent = open
      ? 'open for hand correction — these are the figures the brand was sent'
      : a.units_sold == null ? 'not recorded yet'
        : a.source === 'measured'
          ? 'recorded from the close-out measurement' + (a.at ? ', ' + String(a.at).slice(0, 16).replace('T', ' ') : '')
          : 'recorded';
    if (info) {
      info.innerHTML = '&#9432;';
      info.title = 'These are what the brand was sent and what the budtenders were paid against. '
        + 'A closed program records them by itself from its close-out measurement — nobody has to '
        + 'remember to. Revenue (units × cost) is saved but shown only here: nothing reads it, '
        + 'because the close-out report derives added revenue fresh.'
        + (a.revenue != null ? ' It currently holds ' + money(a.revenue) + '.' : '');
    }
    if (unlock) unlock.hidden = !(canEdit() && !open);
    if (pull) pull.hidden = !canEdit();

    host.className = 'sp-act-strip' + (open ? ' is-unlocked' : '');
    /* WHOSE FIGURES THESE ARE. collectPatch saves this strip only for the program it was painted
       for — see the comment there and clearActuals. */
    host.dataset.programId = p.program_id || '';
    host.innerHTML =
        actField('Units sold', 'actual_json.units_sold', a.units_sold, open,
                 a.units_sold == null ? '—' : Number(a.units_sold).toLocaleString())
      + actField(per ? 'Budtenders earning' : 'Hit their goal', 'actual_json.bts_hit', a.bts_hit, open,
                 a.bts_hit == null ? '—'
                   : Number(a.bts_hit).toLocaleString()
                     + (!per && planned ? ' <small>/ ' + planned + '</small>' : ''))
      + actField('Rate paid', 'actual_json.spiff_amount', a.spiff_amount, open,
                 a.spiff_amount == null ? '—' : money(a.spiff_amount))
      + actField('Investment', 'actual_json.investment', a.investment, open,
                 a.investment == null ? '—' : money(a.investment))
      + actField('ROI $', 'actual_json.roi', a.roi, open,
                 a.roi == null ? '—' : money(a.roi))
      + actField('ROI %', 'actual_json.roi_pct', a.roi_pct, open,
                 a.roi_pct == null ? '—' : pctWhole(Number(a.roi_pct) || 0))
      /* SEVENTH, and it was the one that got left behind once already. setRecField writes by
         [data-key] and silently does nothing when the field is not on the panel — so revenue was
         the only figure a pull could not reach, and it kept whatever the row already held. Drops
         corrected to 698 units on 2026-09-09 and its revenue stayed at 2537.42, which is 289
         units of a program it was never part of. It stays mounted for exactly that reason; it is
         only the six-across row it is out of. */
      + '<div class="sp-act-rev' + (open ? '' : ' is-tucked') + '">'
      +   actField('Revenue (units × cost)', 'actual_json.revenue', a.revenue, open, null)
      + '</div>';
  }

  /* ── A HIDDEN STRIP IS EMPTIED, NOT JUST HIDDEN ────────────────────────────────────────────
     Same rule as syncRecordMount's: a hidden copy still answers a lookup. Opening a closed program
     painted its seven figures here; opening a running one next only HID the strip, so its inputs
     still held the closed program's numbers, and the next save of the running one wrote them in
     as its own actuals. That is how Grön "All products" (running 2026-10-26 → 11-08) came to carry
     Kaprikorn "All Products"' measured 1,313 units / $1,250 — down to Kaprikorn's $50 rate and
     $9.79 cost — and why both showed "Actuals look copied" (Tawny's bug, 2026-10-27). */
  function clearActuals() {
    var host = $(REC.act);
    if (!host) return;
    host.innerHTML = '';
    host.dataset.programId = '';
  }

  function recField(label, key, value, type, cls) {
    var ro = canEdit() ? '' : ' readonly';
    return '<label class="sp-fld ' + (cls || '') + '"><span>' + esc(label) + '</span>'
      + '<input class="sp-in ' + (type === 'number' ? 'sp-num-in' : '') + '" data-key="' + esc(key)
      + '" type="' + (type || 'text') + '" value="' + esc(value == null ? '' : value) + '"' + ro + '></label>';
  }

  /* ── WHEN IT RUNS — ON "THE DEAL", NOT IN THE RECORD ──────────────────────────────────────
     Moved here 2026-09-07 (Sky: the calculator should read Vendor, Program Name, Program Date
     (PP), Featured Products, Payout, The goal).

     IT IS NOT ONLY A REORDER, and that is the part worth keeping. The record mounts only when a
     SAVED program is open (syncRecordMount), so a brand-new program had no window control
     anywhere on screen — calcModelPayload sent no dates and createProgram_ defaults none, so
     every program was born windowless and had to be saved, found again and edited before it had
     a date at all. A program with no window measures nothing: `progress` resolves status from
     the dates, the hourly roll skips rows with no window, and pullActuals refuses outright.
     Putting the control on the deal is what lets a program be created with its window.

     PAY PERIODS, NOT FREE DATES (Sky, 2026-08-31: "remove custom dates option, only allow PPs").
     A SPIFF is settled against payroll, so a window ending mid-period is a payout landing in a
     fortnight nobody can reconcile it to. The dates are DERIVED from the period picked and ride
     in hidden inputs, so every consumer that reads a window still gets one.

     `p` is null for a new program: it defaults to the current period, which is the only sane
     guess and is visibly labeled "current" rather than silently assumed. */
  function renderWhen(p) {
    var host = $(REC.when);
    if (!host) return;
    p = p || null;

    var ppNow = periodIndexOf(today());
    var startD = p ? p.start_date : '';
    var endD   = p ? p.end_date : '';
    var pps = payPeriodOptions(p ? (p.pay_period_start || startD) : '');
    var span = periodSpanOf(startD, endD);
    /* "Off grid" means "not exactly ONE pay period" — a two-period program is as much an
       exception as a seven-day one once the control only offers a single period. */
    var offGrid = !!(startD && endD && (!span || span.from !== span.to));

    /* ── A RECORD THAT IS NOT ONE PAY PERIOD KEEPS ITS OWN WINDOW ───────────────────────────
       Three exist and they are history, not a shape to support: Buddies ran 2026-06-22 →
       2026-07-19, two whole periods; green-cross-2025-08-11 is seven days; the wyld-0626 draft
       is a calendar month. Two are CLOSED and were reported to the vendor against exactly those
       dates.
       Sky, 2026-09-02: "buddies is an edge case, can we preserve that history without having to
       build it into our current UI". So there is no extra control — the window becomes the
       SELECTED OPTION, written out as itself, and nothing snaps until somebody deliberately
       picks a real period. A shape the UI can no longer create, it can still show. */
    var opts = pps.map(function (x) {
      var rel = x.index === ppNow ? ' · current' : (x.index > ppNow ? ' · upcoming' : '');
      return { v: String(x.index), l: periodLabel(x) + rel };
    });
    if (offGrid) {
      opts.unshift({ v: '', l: prettyDay(startD) + ' → ' + prettyDay(endD)
                              + ', ' + String(endD || '').slice(0, 4) + '  (as recorded)' });
    }
    var selIdx = span ? span.from : null;
    if (selIdx !== null && !opts.some(function (o) { return o.v === String(selIdx); })) {
      opts.push({ v: String(selIdx), l: periodLabel(periodByIndex(selIdx)) });
    }
    var sel = span ? String(span.from) : (offGrid ? '' : String(ppNow));

    /* ── A NEW PROGRAM'S PICK SURVIVES A REPAINT ────────────────────────────────────────────
       syncRecordMount runs on sign-in, sign-out, tab switches and after every save, and a fresh
       program has no stored row to read the period back from. Defaulting to "current" every
       time would quietly undo a period Tawny had chosen for a program starting next fortnight —
       and she would only find out after it saved against the wrong dates. */
    var live = $('#rPPFrom');
    if (!p && live && live.value !== '') sel = live.value;

    /* A NEW program's hidden dates are pre-filled from the selected period. Leaving them blank
       would create the very windowless program this control exists to prevent. */
    var per = periodByIndex(Number(sel));
    var hidStart = p ? (toISODate(startD) || '') : per.start;
    var hidEnd   = p ? (toISODate(endD)   || '') : per.end;

    host.innerHTML =
        selField('Program date', '', sel, opts).replace('data-key=""', 'id="rPPFrom"')
      + (offGrid
          ? '<span class="sp-fld-note">This program ran ' + esc(prettyDay(startD)) + ' → '
            + esc(prettyDay(endD)) + ', which does not line up with payroll. It is kept exactly '
            + 'as it is — picking a period below replaces these dates.</span>'
          : '<span class="sp-fld-note">A SPIFF is settled against payroll, so its window is a '
            + 'whole pay period. The start and end dates follow from this.</span>')
      + '<input type="hidden" data-key="start_date" value="' + esc(hidStart) + '">'
      + '<input type="hidden" data-key="end_date" value="' + esc(hidEnd) + '">';

    /* One select, and the hidden dates follow it. An empty value is the "keep what is there"
       option a legacy record gets — it must not write anything. */
    var ppFrom = $('#rPPFrom');
    if (ppFrom) ppFrom.addEventListener('change', function () {
      if (ppFrom.value === '') return;
      var chosen = periodByIndex(Number(ppFrom.value));
      var a = recField$('start_date'), b = recField$('end_date');
      if (a) a.value = chosen.start;
      if (b) b.value = chosen.end;
      /* The editing bar reads calc.window, so it would keep showing the old dates until a
         reload otherwise. */
      if (calc.editingId) { calc.window = { start: chosen.start, end: chosen.end }; renderProgramBar(); }
    });
  }

  /* ── BRAND REPS — GX Core's shared brand list ─────────────────────────────────────────────
     Sky, 2026-09-14: vendor contacts are baked into GX Core once per BRAND rather than typed onto
     every program. Any active rep on an active brand can open that brand's shared proposals.

     This screen finds a program's brand by folding its brand name the way Core does (case and
     punctuation ignored). That is only for what the screen SHOWS. Who may sign in is decided on
     the engine by GXCore.resolveBrand, and Core refuses two brands that fold to the same name, so
     the two agree for everything the registry holds. */
  async function loadBrandReps() {
    state.brandsLoading = true;
    try {
      var boot = await bootOnce();
      // Core's library read is slow (6–30s measured cold); the engine caches it, but a cold read needs the room.
      // Budget cut 45000/1 -> 20000/2 alongside bootOnce's, now that `brands` hedges too (ENGINE_HEDGE_READS).
      var r = (boot && boot.ok && boot.brands) ? boot.brands
            : await ENG.jsonp('brands', { token: (session() || {}).token }, { timeoutMs: 20000, retries: 2 });
      if (!r || !r.ok || !Array.isArray(r.brands)) throw new Error((r && r.error) || 'unexpected response');
      state.brands = r.brands;
      state.brandsError = '';
      bootMirrorWrite('brands', r.brands);
    } catch (err) {
      console.warn('[spiff] brand list load failed:', err);
      state.brandsError = String(err.message || err);
    }
    state.brandsLoading = false;
    repaintBrands();
  }
  function repaintBrands() {
    try { if (state.programs && state.programs.length) renderPrograms(); } catch (e) {}
    /* The program screen no longer edits reps — Settings is the one door — but it still REPORTS
       on them: needsRep drives the notice on a draft and the dot on the collapsed Record bar, and
       both are answers about a brand list that has only just arrived. */
    if (state.record) renderRecordSummary(state.record);
    renderBrandDirectory();
  }

  /* Fold a write's own result into the list on screen — the same rule as applyBrandWrite_ in the
     engine. Re-reading the whole list after every save is what made an add sit for half a minute. */
  function applyBrandWrite(brands, r) {
    brands = brands || [];
    if (!r || !r.ok) return brands;
    if (r.brand && r.brand.brand_id) {
      var i = -1;
      brands.forEach(function (b, k) { if (b.brand_id === r.brand.brand_id) i = k; });
      if (i >= 0) brands[i] = r.brand; else brands.push(r.brand);
      brands.sort(function (a, b) { return String(a.display_name).localeCompare(String(b.display_name)); });
    }
    if (r.contact && r.contact.contact_id) {
      var brand = brands.filter(function (b) { return b.brand_id === (r.brand_id || r.contact.brand_id); })[0];
      if (brand) {
        var cs = brand.contacts || (brand.contacts = []), j = -1;
        cs.forEach(function (c, k) { if (c.contact_id === r.contact.contact_id) j = k; });
        if (j >= 0) cs[j] = r.contact; else cs.push(r.contact);
        (r.demoted || []).forEach(function (id) { cs.forEach(function (c) { if (c.contact_id === id) c.is_primary = false; }); });
        cs.sort(function (a, c) {
          return (Number(!!c.is_primary) - Number(!!a.is_primary)) || String(a.name || '').localeCompare(String(c.name || ''))
              || String(a.email || '').localeCompare(String(c.email || ''));
        });
      }
    }
    return brands;
  }

  function brandNameOf(p) {
    var m = (p && p.match_json) || {};
    return String(m.brand || (p && p.vendor) || '').trim();
  }
  function brandFold(x) { return String(x == null ? '' : x).toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function brandOf(p) {
    var k = brandFold(brandNameOf(p));
    if (!state.brands || !k) return null;
    var hits = state.brands.filter(function (b) {
      return [b.brand_id, b.display_name].concat(b.aliases || []).map(brandFold).indexOf(k) >= 0;
    });
    var live = hits.filter(function (b) { return b.active; });
    var pool = live.length ? live : hits;
    return pool.length === 1 ? pool[0] : null;          // ambiguous: show nothing rather than guess
  }
  function activeReps(p) {
    var b = brandOf(p);
    return b && b.active ? (b.contacts || []).filter(function (c) { return c.active; }) : [];
  }
  /* False while the list has not loaded: unknown is not "missing", and a Core hiccup must not
     block minting a link. The engine is the gate either way. */
  function needsRep(p) { return !!state.brands && !activeReps(p).length; }
  // Core sorts the main contact first, so a brand with one has it at [0].
  function primaryRep(p) { return activeReps(p)[0] || null; }

  /* ── THE PROGRAM SCREEN'S REP EDITOR IS GONE (2026-09-16) ─────────────────────────────────
     renderBrandReps painted this same editor into #rBrandReps on the program screen. Reps belong
     to the BRAND — one list, shared with Inventory, edited once — and a second editor sitting on a
     program implied otherwise, so the program was the place people went to fix a brand-wide fact.
     The Settings brand directory has done the job since 2026-09-15; this leaves it as the only
     door. What the program screen still does is REPORT: needsRep drives a notice on a draft and a
     dot on the collapsed Record bar, and "Add in Settings" opens the directory.

     repsEditor below is unchanged, and is still the one implementation. */

  /* The reps for one brand — list, add, removed — painted into `host` and wired there. One editor,
     so there is nowhere for two versions of "what a save sends" to disagree. */
  function repsEditor(host, b) {
    var ed = canEdit();
    var live = (b.contacts || []).filter(function (c) { return c.active; });
    var gone = (b.contacts || []).filter(function (c) { return !c.active; });
    host.innerHTML = (b.active ? '' : '<div class="sp-notice is-bad"><span class="sp-notice-l">Brand turned off</span>'
          + esc(b.display_name) + ' is turned off in the shared brand list, so none of its reps can sign in.</div>')
      + '<p class="hint sp-brep-note">Shared across the suite &mdash; a change here applies to every '
      +   esc(b.display_name) + ' program, and Inventory sees the same reps.</p>'
      + (live.length ? live.map(repRow).join('') : '<p class="hint">No reps yet.</p>')
      + (ed ? repRow(null) : '')
      + (gone.length
          ? '<details class="sp-brep-gone"><summary>' + gone.length + ' removed rep' + (gone.length === 1 ? '' : 's')
            + '</summary>' + gone.map(function (c) {
                return '<div class="sp-brep is-gone" data-rep="' + esc(c.contact_id) + '">'
                  + '<span>' + esc(c.name || c.email) + (c.name ? ' &middot; ' + esc(c.email) : '') + '</span>'
                  + (ed ? '<button type="button" class="gx-btn" data-rep-act="restore">Restore</button>' : '')
                  + '<span class="sp-brep-msg"></span></div>';
              }).join('') + '</details>'
          : '');

    host.onclick = function (ev) {
      var btn = ev.target.closest('[data-rep-act]');
      if (!btn || !ed) return;
      var row = btn.closest('.sp-brep');
      var c = (b.contacts || []).filter(function (x) { return x.contact_id === row.dataset.rep; })[0] || null;
      if (btn.dataset.repAct === 'save') saveRep(b, c, row, btn);
      else if (btn.dataset.repAct === 'remove') removeRep(b, c, row, btn);
      else if (btn.dataset.repAct === 'restore') restoreRep(b, c, row, btn);
    };
  }

  /* ── THE BRAND DIRECTORY, IN SETTINGS ─────────────────────────────────────────────────────
     Sky, 2026-09-15: "should we have a place where tawny can review all of the brand contacts and
     edit them?" Every brand in the shared list, searchable by brand or rep, with a count on the
     closed row so a brand with nobody on it stands out before a link to it gets sent.

     Rows open one at a time and only the open one is painted, so a list of a few dozen stays light
     and a repaint after a save does not close what she was working in. */
  var brandDir = { q: '', open: '' };

  function renderBrandDirectory() {
    var host = $('#brandDir'), back = $('#settingsBack');
    if (!host || !back || back.hidden) return;
    if (!state.brands) {
      host.innerHTML = '<p class="hint">' + (state.brandsError
        ? 'Couldn’t load the shared brand list: ' + esc(state.brandsError)
          + ' <button type="button" class="gx-btn" id="bdirRetry">Try again</button>'
        : 'Loading brands… Core can take up to half a minute.') + '</p>';
      var rt = $('#bdirRetry');
      if (rt) rt.addEventListener('click', function () { state.brandsError = ''; renderBrandDirectory(); loadBrandReps(); });
      return;
    }
    var focusQ = document.activeElement && document.activeElement.id === 'bdirQ';
    host.innerHTML = '<p class="hint sp-brep-note">Shared with Inventory. Any active rep listed here can open '
      +   'that brand&rsquo;s shared proposals with the brand password.</p>'
      + '<div class="sp-bdir-tools">'
      +   '<div class="sp-pick sp-bdir-find"><div class="sp-pick-input">'
      +     '<input class="sp-in" id="bdirQ" type="search" autocomplete="off" spellcheck="false" role="combobox"'
      +       ' aria-expanded="false" aria-controls="bdirMenu" value="' + esc(brandDir.q) + '"'
      +       ' placeholder="' + (canEdit() ? 'Find a brand or rep, or add a brand' : 'Find a brand or rep') + '">'
      +     '<div class="sp-pick-menu" id="bdirMenu" role="listbox" hidden></div>'
      +   '</div></div>'
      +   '<span class="sp-brep-msg" id="bdirMsg"></span>'
      + '</div>'
      + '<div id="bdirList"></div>';
    paintBrandList();
    // Focus BEFORE wiring: restoring focus after a pick must not fire the focus handler and reopen the menu.
    if (focusQ) { var q = $('#bdirQ'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
    wireBrandFind();
  }

  /* ── FIND OR ADD, AS YOU TYPE (Sky, 2026-09-15: "pull and auto-complete from the list of all brands
     as the user types, similar to how the search feature works in inventory and price card") ──
     One box. Typing still filters the list underneath, and a menu offers, in order: brands already in
     the shared list, reps by name or email, and every brand Dutchie has IN STOCK that is not in the
     list yet — so adding one uses Dutchie's own spelling instead of whatever got typed, which is how
     "National Cannabis Co." and "National Cannabis Co" became two programs. A brand Dutchie does not
     carry yet can still be added by name, and says so.

     The Dutchie list is the Calculator's brand picker cache (`pick`, loaded by the picker's
     loadBrands), so opening Settings after the Calculator costs no fetch at all. */
  function brandSuggestions(q, brands, dutchie, editable) {
    var k = String(q || '').trim().toLowerCase(), fk = brandFold(q);
    if (!k) return [];
    /* Punctuation-blind matching ("natl cannabis co." finding "National Cannabis Co") only from four
       letters on: folded, a two-letter query matches across word breaks, and "na" offered Benson Arbor. */
    var fold4 = fk.length >= 4 ? fk : '';
    var out = [], known = Object.create(null);
    (brands || []).forEach(function (b) {
      [b.brand_id, b.display_name].concat(b.aliases || []).forEach(function (n) { known[brandFold(n)] = 1; });
    });
    var named = function (b) {
      return [b.display_name].concat(b.aliases || []).some(function (n) {
        return n.toLowerCase().indexOf(k) >= 0 || (fold4 && brandFold(n).indexOf(fold4) >= 0);
      });
    };
    (brands || []).filter(named).slice(0, 8).forEach(function (b) {
      var n = (b.contacts || []).filter(function (c) { return c.active; }).length;
      out.push({ kind: 'brand', id: b.brand_id, label: b.display_name,
                 sub: (b.active ? '' : 'turned off · ') + (n ? n + ' rep' + (n === 1 ? '' : 's') : 'no reps') });
    });
    var reps = [];
    (brands || []).forEach(function (b) {
      (b.contacts || []).forEach(function (c) {
        if (c.active && ((c.name || '').toLowerCase().indexOf(k) >= 0 || c.email.indexOf(k) >= 0)) {
          reps.push({ kind: 'rep', id: b.brand_id, label: c.name || c.email, sub: (c.name ? c.email + ' · ' : '') + b.display_name });
        }
      });
    });
    out = out.concat(reps.slice(0, 5));
    if (editable) {
      (dutchie || []).filter(function (d) {
        return d.name && !known[brandFold(d.name)]
          && (d.name.toLowerCase().indexOf(k) >= 0 || (fold4 && brandFold(d.name).indexOf(fold4) >= 0));
      }).slice(0, 8).forEach(function (d) {
        out.push({ kind: 'dutchie', name: d.name, label: d.name, sub: 'in Dutchie · ' + (d.count || 0) + ' in stock · add to the list' });
      });
      var typed = String(q).trim();
      /* Only when nothing real matched. Offering "Add 'national cann'" under the brand being typed toward
         is how a half-typed name becomes a brand. */
      var matched = out.some(function (r) { return r.kind === 'brand' || r.kind === 'dutchie'; }) || known[fk];
      // `dutchie` is null while Dutchie's list is still loading: "not in Dutchie" would be a guess then.
      if (fk && !matched && dutchie) {
        out.push({ kind: 'new', name: typed, label: 'Add “' + typed + '”',
                   sub: dutchie.length ? 'not a brand Dutchie has in stock — check the spelling'
                                       : 'couldn’t check Dutchie’s brands — check the spelling' });
      }
    }
    return out;
  }

  function wireBrandFind() {
    var q = $('#bdirQ'), menu = $('#bdirMenu');
    if (!q || !menu) return;
    var rows = [], cur = 0;

    function paintMenu() {
      rows = brandSuggestions(q.value, state.brands, pick.loading ? null : pick.brands, canEdit());
      var loadingDutchie = canEdit() && pick.loading && q.value.trim();
      if (!rows.length && !loadingDutchie) { closeMenu(); return; }
      cur = Math.min(cur, Math.max(rows.length - 1, 0));
      menu.innerHTML = rows.map(function (r, i) {
        return '<div class="sp-pick-row' + (i === cur ? ' is-cur' : '') + (r.kind === 'new' ? ' is-new' : '')
          + '" data-i="' + i + '" role="option"><span class="sp-pick-spacer">' + (r.kind === 'dutchie' || r.kind === 'new' ? '+' : '') + '</span>'
          + '<div class="sp-pick-body"><div class="sp-pick-1"><span class="sp-pick-name">' + esc(r.label) + '</span></div>'
          + '<div class="sp-pick-2">' + esc(r.sub) + '</div></div></div>';
      }).join('') + (loadingDutchie ? '<div class="sp-pick-empty">Loading brands from Dutchie&hellip;</div>' : '');
      menu.hidden = false;
      q.setAttribute('aria-expanded', 'true');
    }
    function closeMenu() { menu.hidden = true; q.setAttribute('aria-expanded', 'false'); }

    async function choose(r) {
      if (!r) return;
      closeMenu();
      if (r.kind === 'brand' || r.kind === 'rep') {
        var b = (state.brands || []).filter(function (x) { return x.brand_id === r.id; })[0];
        brandDir.q = b ? b.display_name : '';
        brandDir.open = r.id;
        renderBrandDirectory();
        var d = $('#bdirList details[open]');
        if (d) d.scrollIntoView({ block: 'nearest' });
        return;
      }
      var res = await brandCall('addBrand', { display_name: r.name }, $('#brandDir .sp-bdir-tools'), q,
                                'Adding ' + r.name + ' to the brand list…');
      if (res && res.brand_id) {
        brandDir.q = r.name;
        brandDir.open = res.brand_id;
        renderBrandDirectory();
        var done = $('#bdirMsg');
        if (done) done.textContent = 'Added ' + r.name + ' — add its reps below.';
      }
    }

    q.addEventListener('input', async function () {
      brandDir.q = q.value;
      cur = 0;
      paintBrandList();
      paintMenu();
      if (canEdit() && !pick.brands.length) {
        await loadBrands();                       // the picker's Dutchie list; memoized, one call ever
        if (document.activeElement === q) paintMenu();
      }
    });
    q.addEventListener('focus', function () { if (q.value.trim()) paintMenu(); if (canEdit()) loadBrands(); });
    q.addEventListener('blur', function () { setTimeout(closeMenu, 160); });
    q.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        if (menu.hidden) { paintMenu(); return; }
        ev.preventDefault();
        cur = (cur + (ev.key === 'ArrowDown' ? 1 : -1) + rows.length) % Math.max(rows.length, 1);
        paintMenu();
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        if (!menu.hidden) choose(rows[cur]);
      } else if (ev.key === 'Escape' && !menu.hidden) {
        ev.stopPropagation();                     // close the menu, not the whole Settings dialog
        closeMenu();
      }
    });
    menu.addEventListener('mousedown', function (ev) {
      var row = ev.target.closest('[data-i]');
      if (!row) return;
      ev.preventDefault();
      choose(rows[Number(row.dataset.i)]);
    });
  }

  function paintBrandList() {
    var list = $('#bdirList');
    if (!list) return;
    var k = brandDir.q.trim().toLowerCase();
    var shown = (state.brands || []).filter(function (b) {
      if (!k) return true;
      return [b.display_name].concat(b.aliases || []).concat((b.contacts || []).filter(function (c) { return c.active; })
        .map(function (c) { return (c.name || '') + ' ' + c.email; })).join(' | ').toLowerCase().indexOf(k) >= 0;
    });
    // Turned-off brands last: they are history, not today's list.
    shown.sort(function (a, b) { return (b.active - a.active) || a.display_name.localeCompare(b.display_name); });
    if (!shown.length) {
      list.innerHTML = '<p class="hint">' + (k ? 'No brand or rep matches &ldquo;' + esc(brandDir.q) + '&rdquo;.' : 'No brands yet.') + '</p>';
      return;
    }
    list.innerHTML = shown.map(function (b) {
      var live = (b.contacts || []).filter(function (c) { return c.active; });
      var main = live[0];
      return '<details class="sp-bdir' + (live.length ? '' : ' is-empty') + '" data-brand="' + esc(b.brand_id) + '"'
        + (brandDir.open === b.brand_id ? ' open' : '') + '>'
        + '<summary><b>' + esc(b.display_name) + '</b>'
        +   (b.active ? '' : '<span class="sp-chip">off</span>')
        +   '<span class="sp-bdir-sum">' + (live.length
              ? live.length + ' rep' + (live.length === 1 ? '' : 's') + (main ? ' &middot; ' + esc(main.name || main.email) : '')
              : 'no reps') + '</span></summary>'
        + '<div class="sp-bdir-body"></div></details>';
    }).join('');

    $$('#bdirList details').forEach(function (d) {
      if (d.open) paintBrandBody(d);
      d.addEventListener('toggle', function () {
        if (!d.open) { if (brandDir.open === d.dataset.brand) brandDir.open = ''; return; }
        brandDir.open = d.dataset.brand;
        $$('#bdirList details[open]').forEach(function (o) { if (o !== d) o.open = false; });
        paintBrandBody(d);
      });
    });
  }

  function paintBrandBody(d) {
    var b = (state.brands || []).filter(function (x) { return x.brand_id === d.dataset.brand; })[0];
    var body = d.querySelector('.sp-bdir-body');
    if (!b || !body) return;
    var ro = canEdit() ? '' : ' readonly';
    body.innerHTML = '<div class="sp-brep sp-bdir-info">'
      + '<div class="sp-flds">'
      +   '<label class="sp-fld"><span>Website</span><input class="sp-in" data-brand-f="website" value="' + esc(b.website) + '"' + ro + '></label>'
      +   '<label class="sp-fld"><span>Other spellings</span><input class="sp-in" data-brand-f="aliases" value="'
      +     esc((b.aliases || []).join(', ')) + '" placeholder="e.g. NCC, National Cannabis"' + ro + '></label>'
      +   '<label class="sp-fld is-wide"><span>Notes</span><input class="sp-in" data-brand-f="notes" value="' + esc(b.notes) + '"' + ro + '></label>'
      + '</div>'
      + (canEdit() ? '<div class="sp-brep-actions"><span class="hint sp-bdir-why">Other spellings are how a program named '
            + 'a little differently still finds this brand.</span>'
            + '<button type="button" class="gx-btn" data-brand-act="save">Save brand</button><span class="sp-brep-msg"></span></div>' : '')
      + '</div><div class="sp-bdir-reps"></div>';
    repsEditor(body.querySelector('.sp-bdir-reps'), b);
    var save = body.querySelector('[data-brand-act="save"]');
    if (save) save.addEventListener('click', function () { saveBrandInfo(b, body.querySelector('.sp-bdir-info'), save); });
  }

  /* Blank means "leave it alone" to Core, so emptying a field that had a value is sent as a clear —
     the same rule saveRep follows for a rep's phone. */
  function saveBrandInfo(b, row, btn) {
    var v = {};
    row.querySelectorAll('[data-brand-f]').forEach(function (el) { v[el.dataset.brandF] = el.value.trim(); });
    var aliases = v.aliases.split(/[,|]/).map(function (a) { return a.trim(); }).filter(Boolean);
    var out = { brand_id: b.brand_id }, clear = [];
    ['website', 'notes'].forEach(function (k) {
      if (v[k] && v[k] !== (b[k] || '')) out[k] = v[k];
      else if (!v[k] && b[k]) clear.push(k);
    });
    if (aliases.join('|') !== (b.aliases || []).join('|')) {
      if (aliases.length) out.aliases = aliases;
      else clear.push('aliases');
    }
    if (clear.length) out.clear = clear.join(',');
    if (Object.keys(out).length === 1) { repMsg(row, 'Nothing changed', true); return; }
    brandCall('saveBrand', { brand: JSON.stringify(out) }, row, btn);
  }

  function repRow(c) {
    var ro = canEdit() ? '' : ' readonly';
    var f = function (label, key, type) {
      return '<label class="sp-fld"><span>' + label + '</span><input class="sp-in" data-rep-f="' + key
        + '" type="' + type + '" value="' + esc((c && c[key]) || '') + '"' + ro + '></label>';
    };
    return '<div class="sp-brep' + (c ? '' : ' is-new') + '" data-rep="' + esc(c ? c.contact_id : '') + '">'
      + (c ? '' : '<div class="sp-brep-new">Add a rep</div>')
      + '<div class="sp-flds">' + f('Name', 'name', 'text') + f('Email', 'email', 'email')
      +   f('Phone', 'phone', 'tel') + f('Role', 'role', 'text') + '</div>'
      + '<div class="sp-brep-actions">'
      +   '<label class="sp-brep-primary"><input type="checkbox" data-rep-f="is_primary"'
      +     (c && c.is_primary ? ' checked' : '') + (canEdit() ? '' : ' disabled') + '> Main contact'
      +     ' <span class="hint">fills in the report email</span></label>'
      +   (canEdit() ? '<button type="button" class="gx-btn" data-rep-act="save">' + (c ? 'Save' : 'Add rep') + '</button>'
                     + (c ? '<button type="button" class="gx-btn" data-rep-act="remove">Remove</button>' : '') : '')
      +   '<span class="sp-brep-msg"></span>'
      + '</div></div>';
  }

  function repMsg(row, text, good, busy) {
    var m = row.querySelector('.sp-brep-msg');
    if (m) { m.textContent = text; m.classList.toggle('is-bad', !good); m.classList.toggle('is-busy', !!busy); }
  }

  /* SAY SOMETHING THE MOMENT IT IS PRESSED. A Core write takes seconds, and a button that goes gray
     with no words reads as "nothing happened" — Sky, 2026-09-15, adding a brand. */
  async function brandCall(action, params, row, btn, pending) {
    btn.disabled = true;
    if (row) repMsg(row, pending || 'Saving…', true, true);
    try {
      /* No retry: a write that timed out may still have landed. On a timeout the list is re-read so
         the screen shows whichever it was, rather than guessing. */
      var r = await ENG.jsonp(action, Object.assign({ token: (session() || {}).token }, params), { timeoutMs: 45000, retries: 0 });
      if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
      state.brands = applyBrandWrite(state.brands, r);
      bootMirrorWrite('brands', state.brands);   // keep the local mirror in step with our own edit
      repaintBrands();
      if (row && row.isConnected) { repMsg(row, 'Saved', true); btn.disabled = false; }
      return r;
    } catch (err) {
      if (row) repMsg(row, String(err.message || err), false);
      btn.disabled = false;
      if (/timed out|timeout/i.test(String(err && err.message))) loadBrandReps();
      return null;
    }
  }

  /* One rep per press, and only what changed. Core treats a blank as "leave it alone", so emptying a
     box that had a value is sent as an explicit clear — otherwise a deleted phone number would
     quietly come back on the next load. Email is the rep's sign-in and can be changed but never
     blanked; a rep is taken off with Remove. */
  function saveRep(b, c, row, btn) {
    var v = {};
    row.querySelectorAll('[data-rep-f]').forEach(function (el) {
      v[el.dataset.repF] = el.type === 'checkbox' ? el.checked : el.value.trim();
    });
    if (!v.email) { repMsg(row, 'Email is required — it is what the rep signs in with', false); return; }
    var out = { brand_id: b.brand_id }, clear = [];
    if (c) out.contact_id = c.contact_id;
    if (!c || v.email !== c.email) out.email = v.email;
    ['name', 'phone', 'role'].forEach(function (k) {
      var was = c ? String(c[k] || '') : '';
      if (v[k] && v[k] !== was) out[k] = v[k];
      else if (!v[k] && was) clear.push(k);
    });
    if (c ? v.is_primary !== !!c.is_primary : v.is_primary) out.is_primary = v.is_primary;
    if (clear.length) out.clear = clear.join(',');
    brandCall('saveBrandContact', { contact: JSON.stringify(out) }, row, btn);
  }

  function removeRep(b, c, row, btn) {
    if (!c) return;
    if (!confirm('Remove ' + (c.name || c.email) + ' from ' + b.display_name + '?\n\n'
        + 'They will no longer be able to open ' + b.display_name + ' proposals. '
        + 'The record is kept, and they can be restored.')) return;
    brandCall('removeBrandContact', { contact_id: c.contact_id }, row, btn);
  }

  function restoreRep(b, c, row, btn) {
    if (!c) return;
    brandCall('saveBrandContact', { contact: JSON.stringify({ contact_id: c.contact_id, brand_id: b.brand_id, active: true }) }, row, btn);
  }

  function addBrandFor(name, btn) {
    // Core refuses a name another brand already answers to, and the refusal names that brand.
    brandCall('addBrand', { display_name: name }, btn.parentNode, btn);
  }

  /* ── THE WARNINGS SIT ABOVE THE FOLD ──────────────────────────────────────────────────────
     They used to open the record body. The record collapses now, and a warning about money that
     may already have gone out is the last thing that should be reachable only by opening a
     drawer — so they paint into #calcNotices, which is not part of the staged order and always
     sits directly under the program bar.
     BOTH ARE STILL DERIVED, never stored: annotateActuals_ recomputes them on every read and
     programToRow_ strips them before any write. Don't re-add them as columns — a stored flag can
     only be cleared on the row somebody edited, leaving its partner still pointing at a program
     that no longer matches. */
  function renderNotices(p) {
    var host = $('#calcNotices');
    if (!host) return;
    if (!p) { host.innerHTML = ''; return; }
    var a = p.actual_json || {};
    var warn = '';

    if (a.duplicate_of && a.duplicate_of.length) {
      warn += '<div class="sp-notice is-bad"><span class="sp-notice-l">Actuals look copied</span>'
        + 'Identical units sold, budtenders hit and investment as <b>' + esc(a.duplicate_of.join(', ')) + '</b>. '
        + 'Duplicating a tab copies its typed cells while formulas recalculate, so these numbers may belong to '
        + 'another program. Pull live actuals above, or correct them by hand — the brand close-out PDF in Drive '
        + 'is the reliable source.</div>';
    }
    if (a.rate_changed) {
      warn += '<div class="sp-notice is-warn"><span class="sp-notice-l">Rate differs</span>'
        + 'Modeled at ' + money(p.payout_json && p.payout_json.amount)
        + ', settled at ' + money(a.spiff_amount) + '.</div>';
    }
    /* A DRAFT ONLY. While a program is being set up this is a task with somewhere to go; after
       that it is a standing fact about a brand, and it rides as a dot on the Record bar. */
    if (needsRep(p) && String(p.status || 'draft').toLowerCase() === 'draft') {
      warn += '<div class="sp-notice is-warn"><span class="sp-notice-l">No brand rep</span>'
        + 'A brand link opens nothing without one &mdash; the rep signs in with their own address.'
        + (canEdit() ? '<button type="button" class="gx-btn sp-notice-act" id="calcAddRep">Add in Settings</button>' : '')
        + '</div>';
    }
    host.innerHTML = warn;
    /* Rebuilt with the notice, so bound with it — unlike the bar's actions, which are static. */
    var add = $('#calcAddRep');
    if (add) add.addEventListener('click', function () {
      /* Land on THIS brand, not on an alphabetical list she then has to find it in. The directory
         filters off brandDir.q, so seeding it and repainting is the whole handoff. */
      if (p.vendor) brandDir.q = p.vendor;
      openSettings();
    });
  }

  function renderRecord(p) {
    var a = p.actual_json || {};
    renderNotices(p);

    $(REC.body).innerHTML =
      '<h4 class="sp-h4">The program</h4>'
      + '<div class="sp-flds">'
      /* NO NAME AND NO VENDOR. The Calculator has its own boxes for both, directly above this
         form, and both halves of the screen save `program_name` and `vendor` — so a second pair
         here would be two inputs for one column, where whichever one you did not touch quietly
         overwrote the one you did. Status has no such twin, which is why it stays. */
      +   selField('Status', 'status', p.status, [
            { v: 'draft', l: 'Draft — not started' },
            { v: 'active', l: 'Active — running now' },
            { v: 'closed', l: 'Closed — paid out' }
          ])
      + '</div>'

      /* WHEN IT RUNS IS NOT HERE ANY MORE. It moved up to "The deal" on 2026-09-07 — see
         renderWhen — because the record only mounts for a SAVED program, so a new one had no
         window control anywhere on the screen. Same renderer, same collector, second host. */

      /* NO READ-ONLY PLAN BLOCK EITHER. It restated six figures — product, payout, cost, target,
         last month, budtenders — that are live controls a few inches up the same screen, under a
         heading reading "modeled in the Calculator". And with it goes "Edit parameters →", which
         on this screen was a link to where you already are.
         The split it used to describe is still real and still the point: the model above saves
         wholesale, this form saves only what changed. What is gone is the second, weaker copy. */

      /* ── THE REP EDITOR LEFT THIS SCREEN (2026-09-16) ────────────────────────────────────────
         They are the BRAND's reps, not this program's — filled in once per brand, shared with
         Inventory, and edited from the Settings directory since 2026-09-15. A second editor here
         meant one list with two doors, and the door on a program implied the reps belonged to that
         program. repsEditor now has a single caller.
         needsRep(p) still fires: the notice above on a draft, a dot on the collapsed Record bar
         everywhere else. Reporting on a fact is not the same as being the place to change it. */

      /* ── ACTUALS ARE MEASURED, NOT TYPED (Sky, 2026-09-08: "remove actuals from edit mode") ──
         These six are what the vendor was told and what the budtenders were paid against, and
         they sat here as six open number boxes on every record — including a CLOSED one whose
         figures had already gone out on a report. The model above locks itself on a closed
         program for exactly that reason (applyCalcLock); the actuals, which ARE the money, did
         not. Portland Heights showed 242 units and $181.50 in fields you could retype by
         landing in one and pressing a key.

         SO THEY ARE READ-ONLY, NOT GONE. Hand entry is a real capability that is really used:
         `green-cross-2025-08-11-2025-08-17` is a confirmed program the Calculator never held,
         so it has goals and no actuals and is the one row meant to be filled in by hand, and
         Sky is separately correcting the records whose actuals were copied. Removing the boxes
         outright would have deleted work in progress.

         What changes is the DEFAULT. Measuring fills them — "Pull live from Dutchie" writes
         straight through, because a readonly input still takes a value from the app and still
         reads back to collectPatch. Typing needs one deliberate click, the same shape as
         "Unlock the goals too" on a closed model, so the pattern is one somebody has already
         met. */
      /* ── THE ACTUALS MOVED OUT (2026-09-16) ──────────────────────────────────────────────────
         They are a figure strip near the top of a closed program now — see renderActuals — because
         on a settled program they are what you came to read, and down here they were 400px of form
         below a fold. #actStrip is a REC host, so the same [data-key] inputs are still collected,
         still written through by pullActuals, and still unlocked by one deliberate click. */
      ;

    /* The saved match travels in a hidden field so collectPatch picks it up with everything
       else, instead of needing its own save path that could disagree about what changed. */
    $(REC.body).insertAdjacentHTML('beforeend',
      '<input type="hidden" data-key="match_json" value="' + esc(JSON.stringify(p.match_json || {})) + '">');


    /* ── WHAT THE KIOSK SAYS ──────────────────────────────────────────────────────────────────
       Sky, 2026-09-08: "for Staff to be able to click a SPIFF button from the Kiosk and see the
       details (payout out, goal, etc) plus a few Selling tips writen by Tawny, hence the request
       for bullet points."

       ONLY THE TIPS ARE TYPED HERE. The to-do also listed active products, store goal, BT goal
       and the incentive amount and type — all four already exist on this program, and Sky chose
       to have the kiosk read them LIVE rather than let them be retyped. So the kiosk cannot
       promise $25 on a program that was since re-modeled to $20, and there is no second copy of
       a goal to go stale. The panel says which is which, so it does not read as missing fields.

       Editable on a CLOSED program, like the featured product and unlike the goals: correcting a
       typo in a selling tip cannot change what anybody was paid. */
    if (canEdit() || (p.pitch_json && (p.pitch_json.tips || []).length)) {
      var tips = (p.pitch_json && p.pitch_json.tips) || [];
      var ro = canEdit() ? '' : ' readonly';
      $(REC.body).insertAdjacentHTML('beforeend',
        '<h4>Selling tips &mdash; what budtenders see</h4>'
        + '<p class="hint">Up to five, one per line. These show on the kiosk under '
        + '<b>How to sell it</b>, beside the goal and the bounty. The product, the goals and the '
        + 'payout come off this program automatically &mdash; you do not type those here, so '
        + 'changing the model changes the kiosk.</p>'
        /* ONE TEXTAREA, NOT FIVE BOXES. Tawny is writing prose, and five numbered inputs make
           her decide which slot a thought belongs in and then re-type the lot to reorder them.
           Newline-separated is how a person writes a short list; the engine splits, trims,
           drops blanks and caps at five. */
        + '<textarea class="gx-input sp-tips-in" id="rTips" rows="5"'
        +   ' placeholder="Lead with the terpene profile&#10;Pair it with a pre-roll&#10;Mention the price break"'
        +   ro + '>' + esc(tips.join('\n')) + '</textarea>'
        + '<span class="hint" id="rTipsCount"></span>'
        /* The stored value rides in a hidden field so collectPatch sends it with everything
           else, rather than needing its own save path that could disagree about what changed. */
        + '<input type="hidden" data-key="pitch_json" value="' + esc(JSON.stringify(p.pitch_json || { tips: [] })) + '">');

      var ta = $('#rTips'), hidden = $(REC.body + ' [data-key="pitch_json"]');
      function syncTips() {
        var lines = String(ta.value || '').split('\n')
          .map(function (x) { return x.replace(/\s+/g, ' ').trim(); })
          .filter(Boolean).slice(0, 5);
        if (hidden) hidden.value = JSON.stringify({ tips: lines });
        var c = $('#rTipsCount');
        if (c) c.textContent = lines.length
          ? lines.length + ' of 5 · the kiosk shows them in this order'
          : 'none yet — the kiosk will show the goal and payout only';
      }
      if (ta) { ta.addEventListener('input', syncTips); syncTips(); }
    }

    /* ── Deleting ─────────────────────────────────────────────────────────────────────────────
       Last thing in the panel, because it is the last thing anyone should reach for. A closed
       program says why it cannot go rather than simply not offering the button — an absent
       control is indistinguishable from a broken one. */
    if (canEdit()) {
      var closed = String(p.status || '').toLowerCase() === 'closed';
      $(REC.body).insertAdjacentHTML('beforeend',
        '<h4>Delete</h4>'
        + (closed
            ? '<p class="hint">This program is closed — it ran, was reported to the brand and was '
              + 'paid, so it stays in History. Nothing here deletes it.</p>'
            : '<p class="hint">Removes this program and every progress figure measured for it. '
              + 'It moves to the <b>deleted_programs</b> tab of the engine sheet, so a wrong '
              + 'delete is recoverable — but it disappears from Programs, History, the brand '
              + 'link and the Progress feed that GX Crew and the kiosks read.</p>'
              + '<div class="share-row">'
              /* THE RAW NAME, not programLabel(). The engine re-checks this string against the
                 stored program_name on arrival, so asking for the joined label would produce a
                 confirmation the server can never accept. The placeholder quotes exactly what
                 has to be typed, so the two agree on screen. */
              +   '<input class="gx-input" id="delConfirm" placeholder="Type &quot;'
              +     esc(p.program_name || p.title || '') + '&quot; to confirm" autocomplete="off">'
              +   '<button class="gx-btn" id="btnDelete" disabled>Delete this program</button>'
              + '</div>'));
      if (!closed) {
        /* The button stays dead until the name is typed. Nothing to mis-click, and the confirmation
           is visible on the screen it belongs to rather than in a dialog that covers it. */
        var want = String(p.program_name || p.title || '').trim();
        var box  = $('#delConfirm'), del = $('#btnDelete');
        box.addEventListener('input', function () { del.disabled = box.value.trim() !== want; });
        del.addEventListener('click', function () {
          if (box.value.trim() !== want) return;
          deleteProgram(p, this);
        });
      }
    }

    var s = session();
    $(REC.signIn).hidden = canEdit();
    $(REC.msg).textContent = s
      ? 'Signed in as ' + s.user + (canEdit() ? ' (' + s.role + ')' : ' — role ' + s.role + ' cannot edit')
      : 'Read-only. Sign in to correct this record.';
  }

  /* ── THE KIOSK LINKS ──────────────────────────────────────────────────────────────────────
     One permanent link per store, listed together. Set up once, then not thought about again —
     which is exactly why they are minted for EVERY store in one call rather than one button per
     store: six presses is six chances to stop at five, and the store that gets missed shows a
     blank kiosk that nobody is standing next to.

     A ROTATE, NOT A REVOKE, in the normal case. A store with no link has nothing to open by
     hand, so "replace this link" mints the new one in the same call that retires the old.
     Revoking outright is available for a link that got somewhere it should not have been, and
     then that store simply has no link until somebody makes a new one.

     CORRECTED 2026-10-10. This said "a store with no link is a dead screen", "a blank kiosk",
     and that after a revoke "the kiosk deliberately shows nothing". None of that is true now:
     the kiosk's SPIFF button is decided ONLY by Leaderboard's Settings → Include SPIFF switch,
     and Leaderboard has not loaded store.html since 2026-09-17 (v1.879). A link here is opened
     BY HAND (store.html?t=<token>); its token decides whether that link works and nothing on
     the kiosk. The hint and the Replace confirm below were reworded to match the same day. */
  function storeUrl(tok) {
    return location.origin + location.pathname.replace(/[^/]*$/, '') + 'store.html?t=' + tok;
  }

  var kioskLoaded = false;

  /* ── A LINK THAT DID NOT REACH THE COMMAND CENTER SAYS SO, AND KEEPS SAYING SO (2026-10-10) ──
     The engine has always reported this: `storeLinkMintAll` answers `publish_failed` (one
     `{store_id, error}` per store) with a `publish_note`, and `storeLinkRotate` answers
     `published: false` with `publish_note` / `publish_error`. Neither reached a person. Create
     threw the reply away and reloaded the list. Replace wrote the note into #kioskMsg and then
     reloaded the list too — and the reload rebuilds this whole panel, so the note was replaced by
     an empty span before anyone could read it. Both read as a clean success.

     So the warning is STATE, not a line of text poked into the DOM: it is updated from each
     reply and painted by renderKioskLinks on every render (and by the could-not-load branch,
     which is the likeliest thing to follow a failed publish).

     IT IS KEPT PER STORE (v1.459). The first cut held one notice and let any clean run clear it,
     so a warning about two stores vanished when a third store's link was replaced. Now a store
     enters this set when a reply says it did not reach GX Core, and leaves ONLY when a reply says
     THAT store did: Create or Republish listing it in `published`, or Replace answering
     `published: true` for it. A success about some other store proves nothing about this one.

     IT SURVIVES A RELOAD (v1.460). The set is this page's memory, but it is no longer ONLY that:
     the list read (`storeLinks`) now carries `core_check`, one of four words per store —
     in_sync / differs / core_only / unchecked — from the engine comparing its own link with the
     one GX Core holds (never the links themselves; see storeLinksCoreCheck_). kioskApplyCheck
     folds it in every time the list loads, so the warning and its button come back after a
     reload exactly as they stood after the failed Create or Replace.

     `unchecked` IS NOT A WARNING AND NOT AN ALL-CLEAR. It means Core could not be asked. It
     changes nothing in the set — a store already known to be outstanding stays, one not known
     stays out — and the panel says, separately and quietly, that the check could not run. */
  var kioskOutstanding = Object.create(null);   // store_id → the reason ('' if none)
  var kioskUnchecked = [];                      // store ids the last check could not ask Core about
  /* store_id → when a reply last said it reached Core. The library keeps each kv answer for 60s,
     so a check made in the same breath as a successful Republish can still report the OLD value;
     an action's own reply is newer than that read and wins for this long. */
  var kioskJustPublished = Object.create(null);
  var KIOSK_TRUST_REPLY_MS = 90 * 1000;

  var KIOSK_CHECK_REASON = {
    differs:   'The Command Center holds a different link, or none',
    core_only: 'The Command Center still holds a link this store no longer has'
  };

  function kioskOutstandingIds() { return Object.keys(kioskOutstanding); }

  /* Fold the list read's `core_check` into the set. Merges with what this session already knows:
     a store the engine's own reply gave a reason for keeps that reason. An old engine that sends
     no `core_check` leaves everything as it was. */
  function kioskApplyCheck(check, now) {
    kioskUnchecked = [];
    if (!check) return;
    var t = now == null ? Date.now() : now;
    Object.keys(check).forEach(function (id) {
      var st = String(check[id]);
      if (st === 'in_sync') { delete kioskOutstanding[id]; return; }
      if (st === 'unchecked') { kioskUnchecked.push(id); return; }
      if (st !== 'differs' && st !== 'core_only') return;          // a word we do not know: no claim
      if (kioskJustPublished[id] != null && t - kioskJustPublished[id] < KIOSK_TRUST_REPLY_MS) return;
      if (!kioskOutstanding[id]) kioskOutstanding[id] = KIOSK_CHECK_REASON[st];
    });
  }

  /* The quiet line for stores Core could not be asked about. Deliberately a hint and not the
     warning block: nothing is known to be wrong with these links. */
  function kioskUncheckedHtml(links) {
    if (!kioskUnchecked.length) return '';
    var names = Object.create(null);
    (links || []).forEach(function (l) { names[l.store_id] = l.display_name || l.store_id; });
    return '<p class="hint" id="kioskUnchecked">Could not ask the Command Center whether '
      + (kioskUnchecked.length === 1 ? 'this link' : 'these links') + ' arrived ('
      + esc(kioskUnchecked.map(function (id) { return names[id] || id; }).join(', '))
      + '). That is the check failing, not the links &mdash; reload the page to ask again.</p>';
  }

  /* Fold one reply into the set. `storeId` is passed for Replace (one store, `published` is a
     boolean); omitted for Create and Republish (`published` is a list of store ids and
     `publish_failed` a list of {store_id, error}). Field names are the engine's own. A reply that
     says nothing about a store leaves that store exactly as it was. */
  function kioskApplyReply(r, storeId) {
    if (!r) return;
    if (storeId != null) {
      var id = String(r.store_id || storeId);
      if (r.published === false) { kioskOutstanding[id] = String(r.publish_error || ''); delete kioskJustPublished[id]; }
      else if (r.published === true) { delete kioskOutstanding[id]; kioskJustPublished[id] = Date.now(); }
      return;
    }
    (Array.isArray(r.published) ? r.published : []).forEach(function (s) {
      delete kioskOutstanding[String(s)];
      kioskJustPublished[String(s)] = Date.now();
    });
    (r.publish_failed || []).forEach(function (f) {
      var fid = String((f && f.store_id) || '');
      if (fid) { kioskOutstanding[fid] = String((f && f.error) || ''); delete kioskJustPublished[fid]; }
    });
  }

  /* The warning as markup, or '' when nothing is outstanding. Store NAMES when the list is in
     hand, ids when it is not. The wording is the panel's own and points at the button below it —
     the engine's publish_note quotes a URL, which is right for a terminal and useless to a person.
     Every reason is engine text (whatever GX Core or the network said), so it goes through esc().
     The button is offered only to someone who can edit, by the same canEdit() the Create and
     Replace buttons sit behind. */
  function kioskNoticeHtml(links) {
    var ids = kioskOutstandingIds();
    if (!ids.length) return '';
    var names = Object.create(null);
    (links || []).forEach(function (l) { names[l.store_id] = l.display_name || l.store_id; });
    var reasons = ids.map(function (id) { return kioskOutstanding[id]; });
    var oneReason = reasons.every(function (x) { return x === reasons[0]; });
    var who = ids.map(function (id) {
      return (names[id] || id) + (!oneReason && kioskOutstanding[id] ? ' (' + kioskOutstanding[id] + ')' : '');
    });
    return '<div class="sp-notice is-warn" id="kioskNotice" role="alert">'
      + '<span class="sp-notice-l">Not sent to the Command Center</span>'
      + (ids.length === 1 ? 'This store&rsquo;s link was' : 'These store links were')
      + ' saved here but did not reach the Command Center, so the copy Leaderboard holds is missing '
      + 'or out of date. The link still works when opened from this list, and nothing changes on '
      + 'the kiosk.'
      + '<br><b>' + ids.length + ' store' + (ids.length === 1 ? '' : 's') + ':</b> ' + esc(who.join(', '))
      + (oneReason && reasons[0] ? '<br>Reason: ' + esc(reasons[0]) : '')
      + (canEdit()
          ? '<div class="share-row"><button type="button" class="gx-btn" id="kioskRepublish">'
            + 'Republish to Command Center</button></div>'
          : '')
      + '</div>';
  }

  /* "Republish to Command Center" — the step the warning used to describe as a URL. Sends every
     store's current link again (the engine's storeLinksRepublish, an editor session; the
     secret-gated publishKioskTokens stays unreachable from a browser, as it must). Stores that
     get through leave the set; stores that do not stay, with the engine's reason. Never hedged
     and never retried here: it is a write. */
  async function republishKioskLinks(btn) {
    btn.disabled = true;
    btn.textContent = 'Republishing…';
    try {
      var r = await ENG.jsonp('storeLinksRepublish', { token: (session() || {}).token },
                              { timeoutMs: 45000, retries: 0 });
      if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
      kioskApplyReply(r);
      await loadKioskLinks(true);
    } catch (err) {
      /* Refused or dropped: nothing is known to have changed, so the set is left alone and the
         reason is put where it can be read. */
      btn.textContent = 'Failed';
      var m = $('#kioskMsg');
      if (m) m.textContent = 'Republish did not go through: ' + String(err.message || err);
      btn.disabled = false;
    }
  }

  /* The warning's button exists in two renders (the list, and the could-not-load branch), so the
     wiring is one function both call. */
  function wireKioskNotice() {
    var rb = $('#kioskRepublish');
    if (rb) rb.addEventListener('click', function () { republishKioskLinks(rb); });
  }

  /* "Create links for the N store(s) without one". Named, not an inline closure, so the test can
     run the shipped handler. */
  async function mintAllKioskLinks(btn) {
    btn.disabled = true;
    btn.textContent = 'Creating…';
    try {
      var r = await ENG.jsonp('storeLinkMintAll', { token: (session() || {}).token },
                              { timeoutMs: 30000, retries: 0 });
      if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
      kioskApplyReply(r);   // per store: failures join the warning, the ones that got through leave it
      await loadKioskLinks(true);
    } catch (err) {
      btn.textContent = 'Failed';
      var m = $('#kioskMsg');
      if (m) m.textContent = String(err.message || err);
      btn.disabled = false;
    }
  }

  function renderKioskLinks(links) {
    var host = $('#kioskBody');
    if (!host) return;
    if (!canEdit()) {
      host.innerHTML = '<p class="hint">Kiosk links are managed by an editor.</p>';
      return;
    }
    host.innerHTML =
      '<p class="hint">Each store has one permanent link to its SPIFF board, to open on a phone or '
      + 'a laptop. It shows whatever SPIFF is running there that day, and says so plainly when '
      + 'nothing is. The kiosk does not use it &mdash; the kiosk&rsquo;s SPIFF button is '
      + 'controlled in Leaderboard (Settings &rarr; Include SPIFF). '
      + 'The page shows the goal, the payout, the selling tips and how far each budtender has '
      + 'got &mdash; never anyone&rsquo;s earnings.</p>'
      + kioskNoticeHtml(links)
      + kioskUncheckedHtml(links)
      + '<table class="sp-klinks"><thead><tr><th>Store</th><th>Link</th><th></th></tr></thead><tbody>'
      + links.map(function (l) {
          return '<tr data-store="' + esc(l.store_id) + '">'
            + '<td>' + esc(l.display_name || l.store_id) + '</td>'
            /* "Never set up" and "revoked" are different facts. Calling both revoked claims
               somebody took a link away, which sends a reader looking for a decision nobody
               made. */
            + '<td>' + (l.token
                ? '<input class="gx-input sp-klink-u" readonly value="' + esc(storeUrl(l.token)) + '">'
                : '<span class="sp-klink-none">' + (l.ever ? 'revoked' : 'no link yet') + '</span>') + '</td>'
            + '<td>'
            +   (l.token ? '<button type="button" class="gx-btn" data-kcopy="' + esc(l.token) + '">Copy</button>' : '')
            +   '<button type="button" class="gx-btn" data-krotate="' + esc(l.store_id) + '">'
            +     (l.token ? 'Replace' : 'Create') + '</button>'
            + '</td></tr>';
        }).join('')
      + '</tbody></table>'
      /* ONE PRESS FOR ALL OF THEM, and only when some are actually missing. Listing used to mint
         as a side effect, which made opening this panel a write — see storeLinks_. */
      + (links.some(function (l) { return !l.token; })
            ? '<div class="share-row"><button type="button" class="gx-btn gx-btn-green" id="kioskMintAll">'
              + 'Create links for the ' + links.filter(function (l) { return !l.token; }).length
              + ' store(s) without one</button></div>'
            : '')
      + '<span class="hint" id="kioskMsg"></span>';

    var mintAll = $('#kioskMintAll');
    if (mintAll) mintAll.addEventListener('click', function () { mintAllKioskLinks(mintAll); });
    wireKioskNotice();

    host.querySelectorAll('[data-kcopy]').forEach(function (b) {
      b.addEventListener('click', function () { copyKioskLink(b); });
    });
    host.querySelectorAll('[data-krotate]').forEach(function (b) {
      b.addEventListener('click', function () { rotateKioskLink(b.dataset.krotate, b); });
    });
  }

  async function loadKioskLinks(force) {
    var host = $('#kioskBody');
    if (!host || (kioskLoaded && !force)) return;
    if (!canEdit()) { renderKioskLinks([]); kioskLoaded = true; return; }
    host.innerHTML = '<p class="hint">Loading kiosk links&hellip;</p>';
    try {
      var r = await ENG.jsonp('storeLinks', { token: (session() || {}).token }, { timeoutMs: 25000, retries: 1 });
      if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
      kioskLoaded = true;
      kioskApplyCheck(r.core_check);   // before the render: the warning is drawn from the set
      renderKioskLinks(r.links || []);
    } catch (err) {
      /* Says what failed rather than showing an empty table — an empty list here reads as
         "this company has no stores", which is never the true answer. */
      /* The notice rides along: a failed publish followed by a failed reload is one bad minute, and
         the reload's own error must not be the thing that hides what the action just reported. */
      host.innerHTML = kioskNoticeHtml([])
        + '<p class="hint">Could not load kiosk links: ' + esc(String(err.message || err))
        + ' <button type="button" class="gx-btn" id="kioskRetry">Try again</button></p>'
        /* The message line too: Republish can be pressed from this branch, and a refusal with
           nowhere to be written is the silence this panel was fixed for. */
        + '<span class="hint" id="kioskMsg"></span>';
      var rt = $('#kioskRetry');
      if (rt) rt.addEventListener('click', function () { loadKioskLinks(true); });
      wireKioskNotice();
    }
  }

  async function rotateKioskLink(storeId, btn) {
    var replacing = btn.textContent === 'Replace';
    /* NOBODY PASTES ANYTHING ANY MORE. This used to warn that a kiosk shows nothing "until the new
       one is pasted in" — true when six tokens lived in a settings form, and wrong since the engine
       started writing them to GX Core itself at mint and rotate.
       What replaced it is a real instruction, not reassurance. Leaderboard traced the propagation
       for us: their kiosk header is only built during a FULL render, and their 60-second poll is a
       delta that never rebuilds it. A nightly reload after 04:00 PT does rebuild it, so a parked
       screen self-heals overnight — but a whole trading day fits inside that window, most of it in
       front of customers. Hence a real instruction rather than "it will sort itself out".
       CORRECTED 2026-10-10: the paragraph above is history. The kiosk no longer opens this link
       (Leaderboard v1.879) and since v1.919 its engine does not send it to the kiosk, so there is
       no "old button" to reload away. The confirm text below was reworded the same day
       and no longer tells the reader to reload anything. */
    if (replacing && !confirm('Replace the link for this store?\n\n'
          + 'The old link stops working immediately. The new one reaches the Command Center by '
          + 'itself — nothing to copy.\n\n'
          + 'Nothing changes on the kiosk: its SPIFF button is controlled in Leaderboard '
          + '(Settings \u2192 Include SPIFF), and the kiosk does not use this link.')) return;
    btn.disabled = true;
    var was = btn.textContent;
    btn.textContent = replacing ? 'Replacing…' : 'Creating…';
    try {
      var r = await ENG.jsonp('storeLinkRotate', { token: (session() || {}).token, store: storeId });
      if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
      /* The link can be correct here and still not have reached GX Core. Saying nothing would leave
         Core holding the link this call just killed, with the screen that caused it reporting
         success. (Corrected 2026-10-10: this said "a kiosk showing a button onto the link". No
         kiosk button depends on the link.) */
      /* Held as state and painted by the render — writing it into #kioskMsg here was erased by the
         reload on the very next line, so this branch had never been seen by anyone. */
      kioskApplyReply(r, storeId);
      await loadKioskLinks(true);
    } catch (err) {
      btn.textContent = 'Failed';
      var m = $('#kioskMsg');
      if (m) m.textContent = String(err.message || err);
      setTimeout(function () { btn.textContent = was; btn.disabled = false; }, 2000);
    }
  }

  /* ── COPY TO THE CLIPBOARD — ONE FUNCTION, AND ITS NAME IS NOT REUSED (2026-10-10, v1.459) ──
     Sky: Copy on a kiosk link says "Copy failed", while selecting the link and copying by hand
     works. THE CAUSE WAS A NAME. This file declared `copyText` TWICE in the same scope — this one,
     `copyText(text)` → Promise<boolean>, and a later `copyText(text, btn, label)` beside the
     gift-card buy list that returned nothing and wrote "Copied" onto the button it was handed.
     Function declarations hoist and the LATER one wins, so every caller of this one was really
     calling that one: it got `undefined` back (read as failure — "Copy failed" on a kiosk link,
     "Link ready" instead of "Link copied" on a program row), and then the clipboard write, which
     had usually SUCCEEDED, tried to set `.textContent` on a button that was never passed and threw
     inside a promise where nobody saw it. So the link was typically on the clipboard while the
     button said it was not. Not a browser quirk; every browser, standalone or nested.
     The second declaration is gone and the buy list calls this one. tests/copy_text_test.js fails
     if `copyText` is ever declared twice again.

     THE ORDER BELOW IS ALSO DELIBERATE, and fixes a real but separate weakness in the old body:
     it awaited navigator.clipboard FIRST and only then fell back to execCommand, by which time the
     click's user activation was spent — Safari and Firefox refuse execCommand('copy') outside the
     gesture — so wherever the async API is refused (an embedded frame without clipboard-write, a
     webview, a denied permission, an unfocused document) both paths failed. Now the synchronous
     path runs first, inside the gesture, and the async API is the fallback. */
  function copyTextSync(text) {
    var prev = document.activeElement;
    /* Inside the open dialog when there is one, so a dialog that manages focus still lets the
       field take it; the body otherwise. */
    var hostEl = document.querySelector('.modal-back:not([hidden]) .modal') || document.body;
    var ta = document.createElement('textarea');
    ta.value = String(text == null ? '' : text);
    /* NOT readonly: iOS Safari will not select a readonly field. inputmode=none keeps the
       on-screen keyboard from flashing up for the instant it holds focus. Invisible by size and
       opacity, never display:none or visibility:hidden — those cannot be selected. 16px so iOS
       does not zoom the page to it. */
    ta.setAttribute('inputmode', 'none');
    ta.setAttribute('aria-hidden', 'true');
    ta.tabIndex = -1;
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;'
                     + 'opacity:0;font-size:16px';
    hostEl.appendChild(ta);
    var ok = false;
    try {
      try { ta.focus({ preventScroll: true }); } catch (e) { ta.focus(); }
      ta.select();
      ta.setSelectionRange(0, ta.value.length);   // what iOS actually honors
      ok = document.execCommand('copy') === true;
    } catch (e) { ok = false; }
    if (ta.parentNode) ta.parentNode.removeChild(ta);
    try { if (prev && prev.focus) prev.focus({ preventScroll: true }); } catch (e) { /* nothing to restore to */ }
    return ok;
  }

  /* Promise<boolean>: true only when something reports the text reached the clipboard. */
  async function copyText(text) {
    if (copyTextSync(text)) return true;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(String(text == null ? '' : text));
        return true;
      }
    } catch (e) { /* refused — the caller is told, and offers the link to copy by hand */ }
    return false;
  }

  /* Copy on a kiosk-links row. When nothing could copy, "Copy failed" alone leaves a person with
     a dead button — so the link already shown on that row is selected and focused instead, and
     the message line says one keystroke finishes it. */
  async function copyKioskLink(b) {
    var okc = await copyText(storeUrl(b.dataset.kcopy));
    if (okc) {
      b.textContent = 'Copied';
      setTimeout(function () { b.textContent = 'Copy'; }, 1800);
      return;
    }
    var row = b.closest ? b.closest('tr') : null;
    var box = row ? row.querySelector('.sp-klink-u') : null;
    if (box) {
      try { box.focus(); box.select(); box.setSelectionRange(0, box.value.length); } catch (e) { /* still visible */ }
    }
    b.textContent = 'Press ⌘C / Ctrl+C';
    var m = $('#kioskMsg');
    if (m) m.textContent = 'This browser would not copy for us. The link is selected — press '
                         + '⌘C (Mac) or Ctrl+C to copy it.';
    setTimeout(function () { b.textContent = 'Copy'; }, 6000);
  }

  /* Deleting is gated on typing the program's NAME, not on an OK. A confirm() dialog is one reflex
     click, and the thing being deleted here carries measurements three other surfaces read. The
     engine checks the same name again on arrival — the input is the prompt, not the guarantee. */
  async function deleteProgram(p, btn) {
    var name = String(p.program_name || p.title || '').trim();
    btn.disabled = true;
    btn.textContent = 'Deleting…';
    try {
      var r = await ENG.jsonp('deleteProgram', {
        token: (session() || {}).token, id: p.program_id, confirm: name
      });
      if (r && r.needsAuth) { clearSession(); openSignIn(); throw new Error('signed out'); }
      if (!r || !r.ok) throw new Error((r && r.error) || 'delete failed');

      /* Leave the program we just deleted before repainting — the Calculator is still holding it
         open, and syncRecordMount would find nothing to mount underneath a live form. */
      calc.editingId = null; calc.window = null; calc.locked = false;
      await loadPrograms();
      renderPrograms();
      renderHistory();
      fillProgramPickers();
      syncRecordMount();
      applyStatusView();
      showTab('programs');
      alert('Deleted "' + name + '"'
            + (r.dropped_rows ? ' and ' + r.dropped_rows + ' measured progress row'
                                + (r.dropped_rows === 1 ? '' : 's') : '')
            + '.' + (r.warning ? '\n\n' + r.warning : ''));
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Delete this program';
      alert('Could not delete: ' + (err && err.message || err));
      console.error('[spiff] delete failed:', err);
    }
  }

  // Credentials go to GX Core, which owns sign-on; SPIFF never stores a password.
  /* The sign-in dialog. Static markup in index.html rather than a form painted into a modal
     body — it is one shape and it never varies, so there was nothing for a renderer to decide.
     What is left of the record modal, and the only reason that overlay still exists: signing in
     wants a focused window with a title and a dimmed page behind it, and a section inside a tab
     cannot be that. */
  function openSignIn() {
    var back = $('#signInBack');
    if (!back) return;
    $('#siMsg').textContent = '';
    $('#siPass').value = '';
    back.hidden = false;
    $('#siUser').focus();
  }

  function closeSignIn() {
    var back = $('#signInBack');
    if (back) back.hidden = true;
    var p = $('#siPass'); if (p) p.value = '';   // never leave a password in the DOM
  }

  async function doSignIn() {
    var user = $('#siUser').value.trim();
    var pass = $('#siPass').value;
    if (!user || !pass) { $('#siMsg').textContent = 'Enter your user and password.'; return; }
    $('#siMsg').textContent = 'Signing in…';
    try {
      /* SIGN IN AT OUR OWN ENGINE, not GX Core. Apps Script serializes per script, so a browser
         calling GX Core /exec waits behind everything GX Core is doing for the whole suite; the
         JSONP shape this line used to use measured 3.6-6.4s and spiked to 42s, and abandoning a
         JSONP attempt does not cancel the execution, so every retry queued behind the one it gave
         up on. That is the "GX jsonp login failed after 5 tries" Sky hit on 2026-09-03. The engine
         calls GXCore.login in-process (see login_ in Code.gs) -- one hop, no shared queue.

         getJSON, not jsonp: it bounds EACH attempt with an AbortController and retries only a
         transport miss. A parsed {ok:false} is the server's ANSWER -- a wrong password -- and
         resolves on the first attempt, so a refusal can never become a retry storm.

         `app` is no longer sent: the engine hardcodes it when it calls GXCore.login, so a value
         here would be decoration at best and a caller claiming a different app at worst. */
      var r = await ENG.getJSON('login', { user: user, pass: pass }, { retries: 2, timeoutMs: 20000 });
      // Same `code` contract as the full-page gate, but NOT the same treatment: this modal is
      // reached from an app the user is already reading, so a full-page takeover would be a
      // worse answer than a plain sentence. Say the true thing and leave them where they are.
      if (r && r.code === 'no_access') {
        $('#siMsg').textContent = 'Your account does not have access to SPIFF. Ask Sky to grant it.';
        return;
      }
      if (!r || !r.ok) throw new Error((r && r.error) || 'Sign-in failed');
      // r.user is the SLUG ('sky'); r.displayName is the person's name, and avatarConfig is their
      // roster avatar. The chip showed the slug and bare initials because neither was stored.
      setSession({ user: r.user, name: r.displayName || r.user, avatar: r.avatarConfig || null,
                   role: r.role, token: r.token, expiresAt: r.expiresAt });
      $('#siMsg').textContent = '';
      renderAuthChip();
      /* The sign-in form is painted into the MODAL, whatever host the record is mounted in — it
         wants a title and a backdrop, and the Calculator has no equivalent. So success closes the
         modal and hands the mount back, rather than re-rendering the record underneath a sign-in
         form that is still on screen. Everything repaints because the role just changed and half
         this app is gated on it. */
      closeSignIn();
      syncRecordMount();
      renderPrograms();
      renderHistory();
      if (state.tab === 'reports') renderReport();
    } catch (err) {
      $('#siMsg').textContent = String(err.message || err);
    }
  }

  // Collect only what actually changed, so an edit to one field can't silently rewrite
  // the rest of the record.
  function collectPatch(p) {
    var patch = Object.create(null), nested = Object.create(null);
    /* The actuals strip goes out only for the program it was painted for. clearActuals empties it
       when it is hidden; this is the second lock, because the cost of a miss is one program's
       settled figures saved onto another and flowing to its vendor report and gift cards. */
    var strip = $(REC.act);
    var stripOk = !!strip && strip.dataset.programId === String(p.program_id || '');
    recFields().forEach(function (el) {
      if (strip && !stripOk && strip.contains(el)) return;
      var key = el.dataset.key, raw = el.value.trim();
      var val = el.type === 'number' ? (raw === '' ? null : Number(raw)) : raw;
      var parts = key.split('.');
      /* match_json travels as a JSON STRING in a hidden input so it rides the same collector as
         everything else. It needs parsing back to an object, and comparing STRUCTURALLY — the
         default comparison stringifies the stored object to "[object Object]", which never
         equals the JSON text, so the field would be reported dirty on every save and overwrite
         a hand-tuned filter with itself. */
      /* pitch_json travels the same way and for the same reason. Without the structural
         compare, the default branch would stringify the stored OBJECT to "[object Object]",
         never match the JSON text, and report the field dirty on every single save — so every
         press would rewrite Tawny's tips with themselves and stamp edited_by on a record
         nobody touched. */
      if (key === 'match_json' || key === 'pitch_json') {
        var parsed;
        try { parsed = JSON.parse(raw || '{}'); } catch (e) { return; }
        if (JSON.stringify(parsed) !== JSON.stringify(p[key] || {})) patch[key] = parsed;
        return;
      }
      /* Never turn a date that HAD a value into an empty one. The dates are derived from the
         pay-period selects now, so a blank here means one of them was never resolved — not that anyone
         chose to clear it, and the difference is a closed program's payout window. */
      if ((key === 'start_date' || key === 'end_date') && raw === '' && p[key]) return;
      if (parts.length === 1) {
        if (String(p[key] == null ? '' : p[key]) !== String(raw)) patch[key] = val;
      } else {
        var obj = nested[parts[0]] || (nested[parts[0]] = Object.assign({}, p[parts[0]] || {}));
        obj[parts[1]] = val;
      }
    });
    Object.keys(nested).forEach(function (k) {
      // A draft with no actuals leaves those inputs blank — don't turn that into an
      // actuals object full of nulls.
      var empty = Object.keys(nested[k]).every(function (f) {
        return nested[k][f] === null || nested[k][f] === '';
      });
      if (empty && !p[k]) return;
      if (JSON.stringify(nested[k]) !== JSON.stringify(p[k] || {})) patch[k] = nested[k];
    });
    return patch;
  }

  /* THE STORED SHAPE, BACK INTO A SELECTION. Three cases, and the first is the one that was
     missing: a program matched on BRAND ALONE — no filter_text, no products — is "all of this
     vendor", which is how Portland Heights ran. That used to hydrate to null, so opening the
     record showed no product chosen at all and the next save wrote whatever was picked instead.
     `picks` is rebuilt from products[] so the chips come back individually removable; `qty` and
     `cost` are left at 0 because they describe live stock, which the catalog fills in on load. */
  function productFromMatch(mj) {
    mj = mj || {};
    var brand = mj.brand || '';
    var prods = (mj.products || []).filter(Boolean);
    if (!brand && !mj.filter_text && !prods.length) return null;

    if (brand && !mj.filter_text && !prods.length) {
      return { label: 'All ' + brand + ' products', brand: brand, filter_text: '', products: [],
               all: true, picks: [], skus: 0, qty: 0, category: mj.category || '', price: 0 };
    }
    /* filter_text is the LEGACY single-group shape, written before multi-select existed. It is
       carried through as-is rather than converted: it still matches the same products, and
       rewriting a closed program's match on load would change what it measured. */
    var picks = prods.map(function (n) {
      return { key: 'sku:' + String(n).toLowerCase(), kind: 'sku', label: n, match: n,
               skus: 1, qty: 0, cost: 0, category: mj.category || '', price: 0 };
    });
    var label = mj.filter_text
      ? (brand ? brand + ' · ' : '') + mj.filter_text
      : prods.join(' + ');
    return { label: label, brand: brand, filter_text: mj.filter_text || '', products: prods,
             all: false, picks: picks, skus: prods.length || 1, qty: 0,
             category: mj.category || '', price: 0 };
  }

  /* `also` = whole brands counted on top (match_json.also_brands). Left off entirely when empty,
     so a one-brand program saves exactly the shape it always did. */
  /* `cats` = the categories that qualify (Tawny, 2026-11-19): the first is match_json.category,
     the rest match_json.also_categories, which is left off unless there are two or more. */
  function matchOf(chosen, also, cats) {
    var m = chosen
      ? { brand: chosen.brand || '', category: '', filter_text: chosen.filter_text || '',
          products: chosen.products || [] }
      : { brand: '', category: '', filter_text: '', products: [] };
    var extra = (also || []).filter(Boolean);
    if (m.brand && extra.length) m.also_brands = extra.slice();
    var c = (cats || []).filter(Boolean);
    m.category = c[0] || '';
    if (c.length > 1) m.also_categories = c.slice(1);
    return m;
  }

  /* Live actuals. Fans out one sell-through request per store over the program's OWN window and
     aggregates — the same route Progress uses, so the two can never disagree about what a
     program sold. Fills the fields rather than saving: these numbers go to a vendor, so a human
     reads them before they are committed. */
  async function pullActuals(p, btn) {
    var stores = p.stores_json || [];
    var from = (recField$('start_date') || {}).value || p.start_date;
    var to   = (recField$('end_date')   || {}).value || p.end_date;
    var note = $('#rActualsNote');
    if (!from || !to) { note.textContent = 'set a start and end date first'; return; }
    if (!stores.length) { note.textContent = 'this program has no stores'; return; }

    btn.disabled = true;
    var label = btn.textContent;
    btn.textContent = 'Pulling…';
    $('#rActuals').classList.add('is-busy');

    var windows = dateWindows(from, to, PROGRESS_WINDOW_DAYS);

    /* ── TWO LANES, NOT SIX ────────────────────────────────────────────────────────────────────
       This fanned all six stores out at once with Promise.all. Each store is a separate Apps
       Script execution that calls GX Core, which calls Dutchie, and six of those in flight
       together is where they start refusing — Sky got two of six on Buddies, 2026-09-09, and one
       of six refused on a terminal run of the same program minutes earlier. Nothing was wrong
       with the data either time; it was the burst.

       Results are collected per store id rather than summed as they land, so a retry replaces a
       store's figures instead of adding a second copy of them. */
    var done = Object.create(null);
    var missing = stores.slice();

    async function sweep() {
      var queue = missing;
      missing = [];
      var next = 0;
      async function lane() {
        while (next < queue.length) {
          var st = queue[next++];
          try { done[st] = await pullStore(p.program_id, st, windows, null); }
          catch (e) { missing.push(st); }
          note.textContent = 'pulled ' + Object.keys(done).length + ' of ' + stores.length + ' stores…';
        }
      }
      var lanes = [];
      for (var i = 0; i < Math.min(PULL_LANES, queue.length); i++) lanes.push(lane());
      await Promise.all(lanes);
    }

    await sweep();
    /* A refusal under load is usually the load, so ask again before calling it an outage —
       backing off further each time rather than hammering the thing that just said no. */
    for (var attempt = 1; attempt <= PULL_RETRIES && missing.length; attempt++) {
      note.textContent = 'retrying ' + missing.length + ' store'
        + (missing.length === 1 ? '' : 's') + '…';
      await new Promise(function (r) { setTimeout(r, 1500 * attempt); });
      await sweep();
    }

    $('#rActuals').classList.remove('is-busy');
    btn.disabled = false; btn.textContent = label;

    /* ── ALL OF THEM, OR NONE ──────────────────────────────────────────────────────────────────
       A partial pull used to fill every field and print a red warning beside them, which left
       one line of prose standing between a refused store and an undercount saved onto a closed
       program. It is the failure that manufactured the Buddies bug: Portland Rd refused during a
       measurement, its 197 units were counted as nothing, and the five-store total of 854 was
       written up as a 183-unit shortfall against a filter that was correct all along. Six days
       of phantom scope out of one dropped request.

       A store that refuses is not a store that sold nothing — the same rule the reference pull
       already holds to. So nothing is filled unless every store answered. */
    if (missing.length) {
      note.innerHTML = '<span style="color:var(--gx-red)">'
        + esc(missing.map(storeName).join(', '))
        + ' did not answer&nbsp;&mdash; nothing filled. A store that refuses is not a store that sold nothing, so '
        + 'these totals would undercount every figure below. Press Pull live from Dutchie '
        + 'again.</span>';
      return;
    }

    /* `sellers` is everyone who sold at least one unit. On a per-unit program that IS the number
       who earned, because there is no target to clear — `hit` counts against a threshold the
       program never set and is therefore always zero. */
    var units = 0, hit = 0, bts = 0, sellers = 0, unitsAtGoal = 0;
    stores.forEach(function (st) {
      var r = done[st];
      units += r.units; hit += r.hit; bts += r.budtenders;
      sellers += (r.rows || []).filter(function (x) { return (x.units || 0) > 0; }).length;
      unitsAtGoal += (r.rows || []).reduce(function (n, x) { return n + (x.hit ? (x.units || 0) : 0); }, 0);
    });

    /* THE RATE, THE COST AND THE BASELINE COME FROM THE PROGRAM, not from fields in this form.
       They used to be read out of the record's own inputs — and those inputs moved to the
       Calculator when the record did (v1.336), so every lookup returned undefined and every
       figure below it computed from a rate of ZERO. Portland Heights pulled 242 units correctly
       and then filled rate, investment and ROI with 0, which is what put "RATE DIFFERS: modelled
       at $0.75, settled at $0" on a record that had just measured itself right. */
    var rate = Number((p.payout_json || {}).amount) || 0;
    var cost = Number((p.cost_json || {}).per_unit) || 0;
    var base = Number((p.baseline_json || {}).units) || 0;

    /* PER UNIT PAYS ON VOLUME. `hit` counts people who cleared an individual target, and a
       per-unit program sets none — so investment as rate × hit is zero however much was sold.
       What the program actually owes is rate × units, and everyone who sold anything earned. */
    var perUnit = normalModel((p.payout_json || {}).model || p.payout_type) === 'per_unit';
    /* Per unit AFTER THE GOAL pays only the units of those who reached it — see afterGoal. */
    var gated   = afterGoal(p);
    var invest  = gated ? rate * unitsAtGoal : perUnit ? rate * units : rate * hit;
    var earners = perUnit && !gated ? sellers : hit;
    var roi     = (units - base) * cost - invest;    // same identity the Calculator models on

    setRecField('actual_json.units_sold', units);
    setRecField('actual_json.revenue', Math.round(units * cost * 100) / 100);
    setRecField('actual_json.bts_hit', earners);
    setRecField('actual_json.spiff_amount', rate);
    setRecField('actual_json.investment', Math.round(invest * 100) / 100);
    setRecField('actual_json.roi', Math.round(roi * 100) / 100);
    setRecField('actual_json.roi_pct', invest ? Math.round((roi / invest) * 10000) / 10000 : 0);

    /* Says WHAT IT COVERS, always. A partial pull that reports a total without naming the gap
       is how a vendor gets invoiced against four stores' sales as though it were six. */
    /* No partial branch any more: a partial returned above, so reaching here means all of them. */
    note.innerHTML = 'pulled ' + prettyDay(from) + ' → ' + prettyDay(to)
      + ' · all ' + stores.length + ' stores · ' + bts + ' budtenders'
      + ' · nothing saved until you press ' + saveBtnLabel();
  }

  function setRecField(key, v) {
    var el = recField$(key);
    if (!el) return;
    el.value = v;
    el.classList.remove('sp-changed');
    void el.offsetWidth;
    el.classList.add('sp-changed');
  }

  /* saveRecord is gone: its patch is issued by saveEverything, which sends BOTH halves under one
     button. Keeping a second entry point to the same write is how the two buttons diverged in the
     first place. */

  /* --------------------------------------------------------- the calculator
   *
   * The vendor ROI model — a sales tool as much as a form. Every formula here is the
   * Calculator sheet's, verified against the imported programs:
   *
   *   revenue        = units × cost per unit        (the vendor's take, as the sheet means it)
   *   investment     = SPIFF × budtenders
   *   ROI $          = revenue increase − investment      ← identity holds on all 22 programs
   *   ROI %          = ROI $ / investment
   *   store target   = round(store baseline × targetUnits / baselineUnits)
   *   per-budtender  = round(that store's figure / its budtenders)
   *
   * Budtenders default to an even split across participating stores, which is what the
   * sheet assumes; it reproduces 109 of 125 historical per-budtender targets. The 16
   * misses are stores that don't staff evenly, so each store's count is editable. The
   * roster would settle it, but GX Core exposes no public `employees` action — the
   * engine will have to read it through the GXCore library.
   */

  var calc = {
    name: '', vendor: '', cost: 10, spiff: 25, target: 0,
    model: 'flat',   // 'flat' | 'per_unit' — per_unit is real; see payoutLabel/CLAUDE.md
    afterGoal: false, // per_unit only: pay every unit, but only once the budtender reaches their goal
    editingId: null, // set when the Calculator is updating an EXISTING program, not modeling a new one
    locked: false,   // a CLOSED program opens read-only — see applyCalcLock
    window: null,    // that program's dates, carried for display only — the record owns them
    product: null,   // {label, brand, filter_text, products[], skus, qty} — the SPIFF's subject
    refRun: null,    // identity of the in-flight reference pull, so a stale one can be dropped
    /* WHICH PROGRAM'S ACTUALS ARE UNLOCKED, by id -- never a bare boolean. A boolean survives
       switching programs, so unlocking one record and opening the next would hand you six live
       money fields you never asked to open. Compared against editingId on every paint. */
    actualsOpenFor: null,
    stores: []       // [{ store_id, name, baseline, bts, refState, refUnits }]
  };

  var BTS_PER_STORE = 6;

  /* ── HOW MANY BUDTENDERS DID THIS STORE HAVE? ─────────────────────────────────────────────
     Three sources, best first, because the good one only exists on programs saved since
     2026-09-01.

       1. What was SAVED. Exact, and the only one that is not an inference.
       2. Derived from the program's own goal: a store goal IS per_bt x headcount by construction,
          so dividing them back gives the headcount exactly. Available on every historical row.
       3. Derived from LAST MONTH's pair — which is what this used to do, alone, and it is wrong
          often enough to matter. Both of those numbers were rounded before they were stored, so
          a store with 9 units across 6 people stored per_bt 2 (1.5 rounded), and 9/2 reconstructs
          5 people. Everything downstream then re-derived off a headcount nobody had.

     Falls back to 6 only when there is nothing at all to read. */
  function btsForStore(id, tgt, base) {
    /* HARDCODED TO THE NORM (Sky, 2026-09-30: "hardcode BTs to 6, that's our norm"). The three
       sources above are kept in the comment for the history, but none is consulted any more: a
       saved or inferred count that disagreed with six is how the vendor preview read 38
       budtenders across six stores instead of 36. The args stay so callers do not change. */
    return BTS_PER_STORE;
  }

  /* No participation flag any more. Every store runs every program, so the old tick-box was a
     control nobody used -- and it let a store be silently dropped from the model while its row
     stayed visible. Stores come from the GX Core registry; a seventh appears on its own. */
  function calcInit() {
    if (calc.stores.length || !state.stores.length) return;
    calc.stores = state.stores.map(function (s) {
      /* perBtSet null = this store tracks the typed target. A number pins it — see calcModel. */
      return { store_id: s.store_id, name: s.display_name || s.store_id, baseline: 0, bts: BTS_PER_STORE,
               perBtSet: null };
    });
    recalc();
  }

  function calcModel() {
    var on = calc.stores;
    var baseUnits = on.reduce(function (n, s) { return n + (Number(s.baseline) || 0); }, 0);
    var bts       = on.reduce(function (n, s) { return n + (Number(s.bts) || 0); }, 0);
    var target    = Number(calc.target) || 0;
    var cost      = Number(calc.cost) || 0;
    var ratio     = baseUnits ? target / baseUnits : 0;

    /* THE PER-BUDTENDER GOAL IS THE PRIMITIVE, NOT THE STORE TOTAL. A budtender is told one
       whole number; nobody is asked to sell 8.83 units. So the store's goal is that number
       times its headcount, and the chain's ask is the sum of the stores'.
       Deriving it the other way round -- store total first, per-BT by division -- is what put
       "goal 53 · 6 BTs · 9 each" on a row in front of a vendor: three numbers that do not
       multiply, because 53/6 rounds up to 9 and 9x6 is 54. Reported by Sky 2026-08-31.
       `ratio` still comes from the TYPED target: that is the key the ask is split by. What
       comes back out is what the split actually adds up to. */
    var plan = on.map(function (st) {
      var b = Number(st.baseline) || 0;
      var n = Number(st.bts) || 0;
      var want = b * ratio;
      /* THE PER-BT GOAL IS OVERRIDABLE, per store (Sky, 2026-08-31: "so Tawny can fine tune as
         needed, ie tune down commercial and tune up another store"). The split by last month's
         volume is a starting point, not an answer — a store mid-remodel, or one that just took
         on three new budtenders, gets a number its people can actually reach, and the chain
         total follows from the stores rather than the other way round.
         null means "no override": the store tracks the typed target like it always did, so
         moving the target still moves every store that has not been pinned. */
      var over = st.perBtSet;
      var pinned = over != null && over !== '';
      var perBt = pinned ? Math.max(0, Math.round(Number(over) || 0)) : (n ? Math.round(want / n) : 0);
      return {
        store_id: st.store_id, name: st.name, base: b, n: n,
        perBt:  n ? perBt : null,
        pinned: pinned && n > 0,
        /* No budtenders at a store is not a goal of zero -- the store still has to sell it.
           Fall back to its unrounded share so the chain total does not silently lose it. */
        goal:   n ? perBt * n : Math.round(want),
        perNow: n ? Math.round(b / n) : null
      };
    });
    var goalUnits = plan.reduce(function (t, r) { return t + r.goal; }, 0);

    var baseRev   = baseUnits * cost;
    /* Everything downstream prices goalUnits, never the typed target: the money argued in
       front of a vendor has to be the money for the goal we are actually going to set. */
    var targetRev = goalUnits * cost;
    var revInc    = targetRev - baseRev;
    /* What the vendor funds AT MOST. Flat pays a bounty per budtender who hits; per_unit pays
       on every unit sold, so its ceiling scales with the target instead of the headcount. */
    var invest    = calc.model === 'per_unit'
      ? (Number(calc.spiff) || 0) * goalUnits
      : (Number(calc.spiff) || 0) * bts;

    return {
      on: on, baseUnits: baseUnits, bts: bts, ratio: ratio,
      plan: plan, goalUnits: goalUnits, typed: target,
      baseRev: baseRev, targetRev: targetRev,
      unitInc: goalUnits - baseUnits,
      revInc: revInc,
      growth: baseUnits ? (goalUnits - baseUnits) / baseUnits : 0,
      /* The growth the CONTROLS echo, which is the typed one. Feeding them the reconciled
         figure instead would nudge the thumb a point on every release -- a control moving
         itself after the drag ended, and the number Tawny set quietly rewritten. */
      typedGrowth: baseUnits ? (target - baseUnits) / baseUnits : 0,
      invest: invest,
      roi: revInc - invest,
      roiPct: invest ? (revInc - invest) / invest : 0
    };
  }

  /* "It scales with success" — the panel the Calculator never had.
     ASSUMPTION, stated because it is not derivable from the sheet: a budtender who hits
     contributes their full goal, one who misses contributes their reference. That is the only
     reading that invents no behavior -- any smoother curve would be a number we made up and
     then showed to a vendor. Everything else here follows from it arithmetically. */
  function scaleRows(m) {
    var bts = m.bts;
    var cost = Number(calc.cost) || 0;
    var rate = Number(calc.spiff) || 0;

    /* ── PER UNIT SCALES ON VOLUME, NOT ON HEADCOUNT ──────────────────────────────────────────
       The flat model's axis is "how many budtenders hit their number", and the assumption under
       it is that one who hits contributes their goal while one who misses contributes their
       reference. On a per-unit program there IS no individual goal to hit — everyone earns from
       their first unit — so that axis has nothing to measure, and with the goal at zero the
       arithmetic inverts: "hitting" means contributing zero, so ALL 36 HIT reads as 0 units and
       $0 funded while NOBODY HIT reads as the full 225 units. Exactly backwards, on the panel
       that has a Present to vendor button above it.
       Seen live on Portland Heights, 2026-09-02, which is $0.75 a unit with no target.
       So per-unit gets the axis it actually has: units sold. */
    if (calc.model === 'per_unit') {
      if (!m.baseUnits) return [];
      var pts = [m.baseUnits, m.baseUnits * 1.25, m.baseUnits * 1.5, m.baseUnits * 2];
      if (m.goalUnits > 0) pts.push(m.goalUnits);
      var seenU = {};
      return pts.map(function (u) { return Math.round(u); })
        .filter(function (u) { if (u <= 0 || seenU[u]) return false; seenU[u] = 1; return true; })
        .sort(function (a, b) { return a - b; })
        .map(function (units) {
          var funds = rate * units;
          var gain  = (units - m.baseUnits) * cost;
          var lift  = units - m.baseUnits;
          return {
            units: units,
            label: lift === 0 ? 'Same as last month'
                 : (lift > 0 ? '+' : '') + lift.toLocaleString() + ' units'
                   + (m.baseUnits ? ' (' + Math.round((lift / m.baseUnits) * 100) + '%)' : ''),
            funds: funds, net: Math.round(gain - funds),
            ret: funds ? (gain - funds) / funds : null
          };
        });
    }

    if (!bts || !m.baseUnits) return [];
    var perBtRef  = m.baseUnits / bts;
    var perBtGoal = m.goalUnits / bts;
    var steps = [bts, Math.round(bts * .75), Math.round(bts * .5), Math.round(bts * .2), 0];
    var seen = {};
    return steps.filter(function (n) {
      if (n < 0 || seen[n]) return false; seen[n] = 1; return true;
    }).map(function (hit) {
      var units = hit * perBtGoal + (bts - hit) * perBtRef;
      var funds = rate * hit;
      var gain  = (units - m.baseUnits) * cost;
      return {
        hit: hit, label: hit === bts ? 'All ' + bts : (hit === 0 ? 'Nobody' : hit + ' of ' + bts),
        funds: funds, units: Math.round(units),
        net: Math.round(gain - funds),
        ret: funds ? (gain - funds) / funds : null
      };
    });
  }

  /* How many stores are still answering. Every figure below the picker is derived from the
     reference total, so while ANY store is outstanding the whole lower half of the screen is
     showing arithmetic on an incomplete base. */
  function refPending() {
    return calc.stores.filter(function (st) { return st.refState === 'loading'; }).length;
  }
  /* Counted separately from pending, because a store that ANSWERED WITH A REFUSAL is not slow,
     it is missing -- and six of them is not six retries to click, it is one outage to name. */
  function refFailed() {
    return calc.stores.filter(function (st) { return st.refState === 'error'; }).length;
  }

  function recalc(changedIds) {
    var m = calcModel();
    var pending = refPending();

    /* ---- stat strip. Only the ROI card is tinted; it is the figure being argued for. */
    /* NOTHING TO COMPUTE FROM IS NOT A RESULT OF ZERO. With no product picked there is no
       last-month figure, so revenue increase, return and unit lift have no basis — and the
       arithmetic still produced confident numbers: a fresh Calculator was announcing
       "Your return −100%" and "Break-even 90 units" off a budtender count that is only a
       per-store default of 6. On a screen that gets turned around to face a vendor, that is
       worse than blank. An em dash says "not yet"; −100% says "this deal loses money". */
    var hasBase = m.baseUnits > 0;
    /* AN ASK IS A TARGET ABOVE LAST MONTH, not a target above zero (Tawny, 2026-09-11: the return
       card still read −100%). The comment below has always said "a target above last month"; the
       test was `> 0`, so the moment a product was picked and any target typed — including the
       target the app itself fills in at 0% growth, which equals last month exactly — the cards
       priced a deal that buys no extra units: revenue increase 0, return −100%, on a screen that
       gets turned around to face a vendor. Zero growth is not a deal; an em dash says "not yet". */
    var hasAsk  = hasBase && (Number(calc.target) || 0) > m.baseUnits;

    /* ── THE FOUR FIGURES ARE THE PROGRAM BAR'S NOW ───────────────────────────────────────────
       They used to be a four-card strip rendered right here, and a second strip (#pgStats) said
       four more a screen below it. Both are the bar's rail — see renderProgramBar, modelRail and
       settledRail, which kept every rule this block had learned: the ASK gate (a target above
       last month, not above zero, or a fresh model announces "−100%" to a brand), and the closed
       branch that reads actual_json in the past tense instead of projecting a program that has
       already happened.
       recalc still OWNS the trigger, because these figures move with the model and nothing else
       repaints on a keystroke. */
    renderProgramBar();

    /* ---- the goal bar, which is also the goal CONTROL.
       The track is a units axis: 0 .. lastMonth × (1 + GOAL_MAX). That makes the dark segment
       (what the stores already sell) a fixed share of the track and the bright segment the ask,
       so dragging right is literally "ask for more".
       Updated by SETTING STYLES, never innerHTML — rebuilding this node would destroy the range
       input inside it, and with it the drag in progress. */
    var base = $('#cGoalBase'), add = $('#cGoalAdd'), range = $('#cGoalRange'), foot = $('#cGoalFoot');
    if (base && add && range) {
      var span = m.baseUnits * (1 + GOAL_MAX / 100);
      var basePct = span ? (m.baseUnits / span) * 100 : 0;
      var tgtPct  = span ? Math.max(0, Math.min(100, (m.typed / span) * 100)) : 0;
      base.style.width = basePct.toFixed(2) + '%';
      add.style.left   = basePct.toFixed(2) + '%';
      add.style.width  = Math.max(0, tgtPct - basePct).toFixed(2) + '%';
      /* THE SLIDER SPANS ONLY THE GROWTH REGION — it starts at the right edge of existing
         sales and runs to the end of the track. A native range thumb travels its element's
         full width, so sizing the element to the growth region is what puts 0% exactly on
         the boundary and makes negative growth unreachable: min=0 IS the base edge. Laying
         it across the whole bar instead would park "no growth" at the far left, implying
         the stores sell nothing, and let a drag left ask a vendor to fund a decline. */
      range.style.left = basePct.toFixed(2) + '%';
      range.style.width = Math.max(0, 100 - basePct).toFixed(2) + '%';
      /* No reference yet means nothing to grow FROM: a slider off a base of zero produces a
         goal of zero however far it is dragged, which reads as a broken control. */
      /* Disabled while the pull is in flight as well as when there is no base at all: dragging
         against a total that is still growing sets a target off a number that no longer exists
         by the time the drag ends. */
      var live = m.baseUnits > 0 && !pending;
      range.disabled = !live;
      $('#cGoalBar').classList.toggle('is-off', !live);
      /* Target units, Growth % and the slider are three views of ONE number, so recalc is where
         they are reconciled — otherwise each stays right only on the path that happens to write
         it, and the screen shows a 1,330 target next to 0% growth. Neither the field being typed
         in nor a thumb mid-drag is overwritten: correcting a control while someone is using it
         is worse than letting it lag by a keystroke. */
      var gEl = $('#cGrowth');
      if (gEl && document.activeElement !== gEl) gEl.value = live ? Math.round(m.typedGrowth * 100) : 0;
      if (!draggingGoal) range.value = Math.max(0, Math.min(GOAL_MAX, Math.round(m.typedGrowth * 100)));
      /* Three states, not two. `live` folds "no base" together with "still loading", and using
         it for the caption told someone who had just picked a product to go and pick one. */
      /* A target BELOW last month is a real state and it is said out loud, not clamped away.
         It happens the moment a fresh pull lands: a program saved against an older, smaller
         reference now asks for less than the product already sells. The slider cannot show it
         (min is 0), so the first drag silently "fixes" it to 0% — which is how a program gets
         re-pitched at a number nobody decided on. Naming it is the difference between Tawny
         choosing a new target and the app choosing one for her. */
      /* And a target of ZERO is not a target below last month — it is no target. Without the
         second test this fired the gold warning the instant a product was pulled, telling Tawny
         her ask was 1,000 units short of a number she had not chosen yet. */
      var below = m.baseUnits > 0 && (Number(calc.target) || 0) > 0 && m.unitInc < 0;
      /* WHERE THE TWO NUMBERS ARE RECONCILED. The field above holds what Tawny asked for;
         the table below totals what whole budtender goals actually come to. They differ by a
         few units whenever the split does not divide evenly, and every figure on the screen
         prices the second one -- so it is said here, once, rather than left as two totals a
         vendor can spot and nobody can explain. */
      var drift = m.baseUnits > 0 && m.typed > 0 && m.goalUnits !== m.typed
        ? '<span>goal lands at ' + m.goalUnits.toLocaleString() + ' &mdash; whole budtender goals, '
          + (m.goalUnits > m.typed ? '+' : '&minus;') + Math.abs(m.goalUnits - m.typed) + '</span>'
        : '';
      foot.innerHTML = '<span>' + m.baseUnits.toLocaleString() + ' sold last month</span>' + drift
        + (pending
            ? '<span>waiting on Dutchie&hellip;</span>'
            : below
              ? '<span style="color:var(--gx-gold)">target is ' + Math.abs(m.unitInc).toLocaleString()
                + ' BELOW last month &mdash; set a new one</span>'
              : m.baseUnits > 0
                ? '<span class="is-add">' + (m.unitInc > 0 ? '+' + m.unitInc.toLocaleString() + ' asked for' : 'no increase asked') + '</span>'
                : '<span>pick a product to pull it</span>');
    }

    /* ---- scales-with-success */
    var scale = $('#calcScale');
    if (scale) {
      var rows = scaleRows(m);
      /* The first column is a different QUESTION per model — how many people cleared their
         number, versus how much was sold — so it cannot carry one heading. */
      var scaleAxis = calc.model === 'per_unit' ? 'Units sold' : 'Budtenders who hit';
      var scaleImplies = calc.model === 'per_unit' ? 'Units total' : 'Units that implies';
      scale.innerHTML = rows.length
        ? '<table class="sp-tbl"><thead><tr><th>' + scaleAxis + '</th><th class="num">You fund</th>'
          + '<th class="num">' + scaleImplies + '</th><th class="num">Your net gain</th></tr></thead><tbody>'
          + rows.map(function (r, i) {
              var lead = i === 0;
              return '<tr><td class="' + (lead ? 'strong' : 'dim') + '">' + esc(r.label) + '</td>'
                + '<td class="num ' + (lead ? 'strong' : 'dim') + '">' + money(r.funds) + '</td>'
                + '<td class="num dim">' + r.units.toLocaleString() + '</td>'
                /* "costs you nothing" is true ONLY when nothing is funded. Printing it wherever
                   net <= 0 put it on a row funding $475 for zero extra units — the exact
                   opposite of what happened, on a screen a vendor is reading. A negative net
                   is shown as the negative it is. */
                + '<td class="num ' + (r.funds <= 0 ? 'dim' : r.net > 0 ? 'pos' : 'neg') + '">'
                + (r.funds <= 0 ? 'costs you nothing' : money(r.net)) + '</td></tr>';
            }).join('')
          + '</tbody></table>'
        : '<table class="sp-tbl"><tbody><tr><td class="dim">'
          + (calc.model === 'per_unit'
              ? 'Pull last month&rsquo;s units to see how the cost scales.'
              : 'Set a reference and a target to see how the cost scales.')
          + '</td></tr></tbody></table>';
    }

    /* The percentage return is INVARIANT under a flat bounty -- funds and the units they buy
       both scale with the number who hit, so the ratio cancels. Printing it down a column would
       repeat one figure four times and read as a broken table; said once, it is a stronger claim
       than a declining curve would be. */
    var argue = $('#calcArgue');
    if (argue) {
      var inv = m.invest && m.unitInc > 0 ? pctWhole(m.roiPct) : null;
      /* Second person: this screen is turned around and shown to the vendor, so it addresses
         them directly. "their number" stays third person on purpose — that one is the
         BUDTENDER, and switching it would read as the vendor having a sales target. */
      argue.innerHTML = 'You only pay a bounty on a budtender who actually reaches their number, so your '
        + 'downside is capped and your cost rises only alongside the sell-through that pays for it.'
        + (inv && calc.model === 'flat'
            ? ' Your percentage return does not move with the hit rate &mdash; it stays at <b>' + inv
              + '</b> whether ' + Math.round(m.bts * .2) + ' budtenders hit or all ' + m.bts
              + ' do, because you fund exactly the results you get.'
            : '');
    }

    /* ---- the two questions a vendor asks next */
    var minis = $('#calcMinis');
    if (minis) {
      var perExtra = (hasAsk && m.unitInc > 0) ? m.invest / m.unitInc : null;
      /* Break-even was the loudest of these: 90 units, stated flatly, off an investment that
         only existed because every store defaults to six budtenders. */
      var breakEven = (hasAsk && (Number(calc.cost) || 0)) ? Math.ceil(m.invest / (Number(calc.cost) || 0)) : null;
      minis.innerHTML =
          mini('Your cost per extra unit', perExtra == null ? '—' : money(perExtra),
               perExtra == null ? 'set a target above last month'
                                : money(m.invest) + ' across ' + m.unitInc.toLocaleString() + ' extra units')
        + mini('Break-even', breakEven == null ? '—' : breakEven.toLocaleString() + ' units',
               breakEven == null ? 'needs last month and a target' : 'against last month, chain-wide');
    }

    /* ---- the merged per-store table */
    var tbl = $('#calcTable');
    if (tbl) {
      var body = m.plan.map(function (row, i) {
        var st = m.on[i];
        var base = row.base, n = row.n;
        var goal = row.goal;
        var perNow  = row.perNow;
        var perGoal = row.perBt;
        /* The number a budtender is actually told: how many MORE than usual, each. "Sell 74"
           means nothing without knowing they already sell 53; "sell 21 more" is the ask. */
        var perLift = (perNow == null || perGoal == null) ? null : perGoal - perNow;
        return '<tr>'
          + '<td><span class="sp-store-cell" style="--dot:' + esc(storeColor(st.store_id)) + '">'
          +   '<span class="sp-dot"></span>' + esc(st.name) + '</span></td>'
          + '<td class="num">' + refCell(st, i, base) + '</td>'
          + '<td class="num strong">' + goal.toLocaleString() + '</td>'
          + '<td class="num">' + n + '</td>'
          + '<td class="num dim">' + (perNow == null ? '—' : perNow.toLocaleString()) + '</td>'
          + '<td class="num">' + (perGoal == null ? '—'
              : '<span class="sp-pin-cell' + (row.pinned ? ' is-pinned' : '') + '">'
                + '<input class="sp-in sp-num-in narrow" type="text" inputmode="numeric" data-i="' + i + '"'
                +   ' data-f="perBtSet" value="' + perGoal + '"'
                +   ' aria-label="Per-budtender goal, ' + esc(st.name) + '">'
                + (row.pinned
                    ? '<button type="button" class="sp-pin-x" data-unpin="' + i + '"'
                      + ' title="Back to the split by last month">&#10005;</button>'
                    : '')
              + '</span>') + '</td>'
          + '<td class="num' + (perLift > 0 ? ' pos' : ' dim') + '">'
          +   (perLift == null ? '—' : (perLift > 0 ? '+' : '') + perLift.toLocaleString()) + '</td>'
          + '<td class="num dim">' + money(goal * (Number(calc.cost) || 0)) + '</td>'
          + '</tr>';
      }).join('');
      /* An empty store list is not "no stores" — it is GX Core's registry not having answered.
         Rendering a bare table with a 0-store total looked like a configured-and-empty app, so
         the reference pull silently could not run and nothing said so. This is the one place
         that failure becomes visible. */
      if (!m.on.length) {
        tbl.innerHTML = '<table class="sp-tbl"><tbody><tr><td>'
          + '<div class="sp-notice is-warn" style="border:0;padding:2px 0">'
          + '<span class="sp-notice-l">Store list unavailable</span>'
          + 'GX Core has not returned the store registry, so there is nothing to model against '
          + 'and last-month figures cannot be pulled. '
          + '<button type="button" class="gx-btn" id="calcRetryStores">Retry</button></div>'
          + '</td></tr></tbody></table>';
        var rs = $('#calcRetryStores');
        if (rs) rs.addEventListener('click', async function () {
          rs.disabled = true; rs.textContent = 'Retrying…';
          await loadShared();
          calc.stores = [];
          calcInit();
          recalc();
        });
        return;
      }

      tbl.innerHTML =
        '<table class="sp-tbl"><thead><tr><th>Store</th><th class="num">Last month</th>'
        + '<th class="num">Goal</th><th class="num">BTs</th><th class="num">per BT now</th>'
        + '<th class="num" title="Editable — type a number to pin this store\u2019s goal">per BT goal</th>'
        + '<th class="num">BT unit increase</th>'
        + '<th class="num">Goal value</th></tr></thead><tbody>'
        + body
        + '<tr class="sp-total"><td>Total · ' + m.on.length + ' store' + (m.on.length === 1 ? '' : 's')
        +   ', ' + m.bts + ' budtender' + (m.bts === 1 ? '' : 's') + '</td>'
        +   '<td class="num">' + m.baseUnits.toLocaleString() + '</td>'
        +   '<td class="num goal">' + m.goalUnits.toLocaleString() + '</td>'
        +   '<td class="num">' + m.bts + '</td><td></td><td></td>'
        +   '<td class="num' + (m.unitInc > 0 ? ' goal' : '') + '">'
        +     (m.bts ? (m.unitInc > 0 ? '+' : '') + Math.round(m.unitInc / m.bts).toLocaleString() : '—') + '</td>'
        +   '<td class="num">' + money(m.targetRev) + '</td></tr>'
        + '</tbody></table>'
        + pinNote(m);
    }

    /* Dim what is waiting. The stat strip, the goal and the per-store table all read from the
       reference total; the scales panel and the two mini-cards do too. The product picker and
       the deal fields are NOT dimmed — those are the controls Tawny may want to change while
       the pull runs, and freezing them would make the wait feel like a hang. */
    ['#calcStats', '#calcGoalWrap', '#calcTable', '#calcScale', '#calcMinis'].forEach(function (sel) {
      var el = $(sel);
      if (el) el.classList.toggle('is-awaiting', pending > 0);
    });
    /* THE PULL FAILING IS A HEADLINE, NOT A TOOLTIP. Each cell has said "couldn't pull —
       retry" with the reason on hover since the reference pull was built, which is right for
       one store having a bad minute. When EVERY store refuses -- Dutchie 401ing chain-wide,
       2026-08-31 -- six identical retry links read as six flaky calls rather than one thing
       being down, and the reason stays hidden behind a hover nobody performs. */
    var failed = refFailed();
    var waitEl = $('#calcWaiting');
    if (waitEl) {
      var allOut = !pending && calc.stores.length > 0 && failed === calc.stores.length;
      waitEl.hidden = !pending && !failed;
      waitEl.classList.toggle('is-err', !pending && failed > 0);
      if (pending) {
        waitEl.innerHTML = '<span class="sp-live-dot"></span>pulling last month&rsquo;s sales &mdash; '
          + pending + ' of ' + calc.stores.length + ' store' + (calc.stores.length === 1 ? '' : 's') + ' to go';
      } else if (failed) {
        var why = (calc.stores.filter(function (st) { return st.refState === 'error'; })[0] || {}).refErr || '';
        waitEl.innerHTML = allOut
          ? 'last month&rsquo;s sales could not be read for ANY store &mdash; every figure below is '
            + 'waiting on that, not measuring zero. ' + esc(why)
          : failed + ' of ' + calc.stores.length + ' stores did not answer &mdash; the totals below '
            + 'are short those stores. ' + esc(why);
      }
    }

    var hint = $('#cPayoutHint');
    if (hint) hint.textContent = calc.model === 'per_unit' && calc.afterGoal
      ? 'You pay ' + money(calc.spiff) + ' on every unit a budtender sells — but only once they reach '
        + 'their store’s goal. Below the goal they earn nothing.'
      : calc.model === 'per_unit'
      ? 'You pay ' + money(calc.spiff) + ' on every unit that budtender sells, from the first one.'
      : 'You pay ' + money(calc.spiff) + ' to each budtender who reaches their own target — and nothing for one who doesn’t.';

    /* The per-store table is innerHTML-replaced above, so its fresh inputs know nothing about
       the lock. Re-applying here — after the paint, in the one function every repaint goes
       through — is what stops a closed program's rows coming back alive on the next keystroke
       anywhere else on the screen. */
    if (calc.locked) applyCalcLock();

    pulse(changedIds);
  }

  /* One gxpulse on the figures a change actually moved. Removing the class and forcing a
     reflow re-arms it; without that, a second edit in a row would not animate at all. */
  function pulse(ids) {
    if (!ids || !ids.length) return;
    ids.forEach(function (sel) {
      var el = $(sel);
      if (!el) return;
      el.classList.remove('sp-changed');
      void el.offsetWidth;
      el.classList.add('sp-changed');
    });
  }

  /* A return in the hundreds of percent does not need a tenth of a point, and "695.8%" next to
     a 64px headline reads as false precision. pct() keeps the decimal for the record tables. */
  function pctWhole(n) {
    /* Grouped: a vendor return runs into the thousands of percent (2,521% on Mule), and an
       ungrouped "2521%" is a number you have to count the digits of. */
    return Math.round((Number(n) || 0) * 100).toLocaleString('en-US') + '%';
  }

  /* Each store's reference cell owns its own state. It stays an EDITABLE input in every
     outcome -- a pull that fails or returns a figure Tawny knows is wrong must never leave
     her unable to type the number she came in with. The shimmer replaces the input only
     while that store is genuinely in flight. */
  /* Fan out one request per store, exactly like Progress and for the same measured reason: the
     sell-through pull is ~9s a store against a ~60s /exec ceiling. Each cell shimmers until its
     own store answers, so five stores are not held up by the slowest. */
  async function pullReference() {
    if (!calc.product) return;
    if (!calc.stores.length) return;
    var run = (calc.refRun = {});
    calc.stores.forEach(function (st) { st.refState = 'loading'; });
    recalc();
    /* PULL_LANES at a time, not all six (2026-09-15). Each store here is a SPIFF execution plus a
       GX Core one, on a Google account that can only run 30 things at once across every GX app —
       see inLanes. Cells still fill store by store; the last two just arrive a little later. */
    await inLanes(calc.stores.map(function (st, i) { return i; }), function (i) { return pullReferenceFor(i, run); });
  }

  /* One store. Also the retry path, so a store that timed out is re-pulled on its own instead
     of re-running all six — the same rule Progress follows, and here it matters more because
     each call is ~9 seconds. */
  async function pullReferenceFor(i, run) {
    var st = calc.stores[i], p = calc.product;
    if (!st || !p) return;
    if (!run) run = calc.refRun || (calc.refRun = {});
    st.refState = 'loading';
    recalc();
    try {
      var r = await ENG.jsonp('refunits', {
        token: (session() || {}).token, store: st.store_id,
        brand: p.brand, filter_text: p.filter_text,
        products: (p.products || []).join(','),
        also_brands: (calc.alsoBrands || []).join(','),
        /* The picked categories narrow the reference exactly as they narrow the payout. */
        category: (calc.categories || [])[0] || '',
        also_categories: (calc.categories || []).slice(1).join(','),
        /* ANCHOR THE REFERENCE TO THE PROGRAM, not to today. The 28 days are counted back from
           the day before the window starts, so reconciling February measures February's run-up
           rather than the last four weeks. Empty on a program with no window yet — a fresh
           model has nothing to anchor to and the recent four weeks is the honest answer there.
           See refUnits_ in the engine for why this is the baseline and not a caption. */
        before: (calc.window && calc.window.start) || ''
      }, { timeoutMs: 65000, retries: 1 });
      if (calc.refRun !== run) return;            // a newer product was picked mid-flight
      if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
      if (typeof r.reference !== 'number') throw new Error('engine returned no reference figure');
      st.baseline = r.reference;
      st.refUnits = typeof r.units === 'number' ? r.units : null;
      /* Kept so the cell can say WHICH 28 days this is. The engine decides the window — it owns
         the partial-day rule — and the caption repeats its answer rather than recomputing one
         that could disagree. */
      st.refTo = r.to || '';
      st.refAnchored = !!r.anchored;
      st.refState = 'ok';
    } catch (e) {
      if (calc.refRun !== run) return;
      st.refState = 'error';
      st.refErr = e.message || String(e);
    }
    if (calc.refRun !== run) return;
    /* The growth echo has to follow every arrival: it is a percentage OF the reference total,
       which just changed underneath it. */
    var base = calcModel().baseUnits;
    $('#cGrowth').value = base ? Math.round(((calc.target - base) / base) * 100) : 0;
    recalc();
  }

  /* Hand-set goals do not follow Target, Growth or the slider, and nothing said so: a fully
     pinned table looked broken (Tawny, 2026-12-07). Say it, and offer one click back. */
  function pinNote(m) {
    var n = m.plan.filter(function (r) { return r.pinned; }).length;
    if (!n) return '';
    return '<div class="sp-notice" style="margin-top:8px"><span class="sp-notice-l">'
      + (n === m.plan.length ? 'Every store has a hand-set goal' : n + ' store' + (n === 1 ? ' has a' : 's have') + ' hand-set goal' + (n === 1 ? '' : 's'))
      + '</span>Target and growth only move stores that are not hand-set. '
      + '<button type="button" class="gx-btn" data-unpin-all="1">Use the split for every store</button></div>';
  }

  function refCell(st, i, base) {
    if (st.refState === 'loading') return '<span class="sp-shim" aria-label="loading"></span>';
    /* ── type="text" inputmode="numeric", NOT type="number", AND THAT IS THE BUG FIX ─────────────
       (Tawny, 2026-09-11: "typing in number field adds the number the wrong way".)
       This table is innerHTML-replaced on every keystroke, so restoreFocus puts the caret back
       afterwards. On a NUMBER input it cannot: selectionStart reads null and setSelectionRange
       throws InvalidStateError — both verified live in this app — so the caret silently went to
       the start of the field and the next digit landed in front of the last one. Typing 120 into
       a cell showing 0 produced 1200.
       inputmode keeps the numeric keypad on a phone; the values are already clamped in JS
       (Number(x) || 0, and Math.max(0, …) for the pinned goal), so min="0" was never the guard. */
    var input = '<input class="sp-in sp-num-in" type="text" inputmode="numeric" data-i="' + i
      + '" data-f="baseline" value="' + base + '" aria-label="Reference units, ' + esc(st.name) + '">';
    if (st.refState === 'error') {
      return input + '<div class="sp-ref-src is-err" data-refretry="' + i + '" title="'
        + esc(st.refErr || '') + '">couldn\u2019t pull \u2014 retry</div>';
    }
    /* Guarded, because this caption is the ONLY thing standing between a malformed engine
       reply and a blank Calculator: refState is set to 'ok' from a response whose `units` is
       merely expected to be a number, and reading .toLocaleString() off undefined throws
       inside a .map() that builds every row — one absent field took the whole table down. */
    if (st.refState === 'ok') {
      /* SAY WHICH 28 DAYS. Anchored to a program's window this is the run-up to that program;
         unanchored it is the last four weeks. Those are different claims about a vendor's
         baseline, and the cell used to read "in 28d" for both. */
      var when = st.refAnchored && st.refTo ? ' to ' + prettyDay(st.refTo) : '';
      return input + (typeof st.refUnits === 'number'
        ? '<div class="sp-ref-src" title="' + esc(st.refAnchored
              ? 'the 28 days ending ' + prettyDay(st.refTo) + ', the day before this program started'
              : 'the last 28 days — this program has no window set, so there is nothing to anchor to')
          + '">' + st.refUnits.toLocaleString() + ' in 28d' + esc(when) + ' \u00f7 2</div>'
        : '<div class="sp-ref-src">pulled from Dutchie</div>');
    }
    return input;
  }

  function cstat(label, value, sub, cls) {
    return '<div class="sp-cstat ' + cls + '"><span class="sp-cstat-l">' + esc(label) + '</span>'
      + '<span class="sp-cstat-v">' + esc(String(value)) + '</span>'
      + '<span class="sp-cstat-s">' + esc(sub) + '</span></div>';
  }
  function mini(label, value, sub) {
    return '<div class="sp-mini"><div class="sp-mini-l">' + esc(label) + '</div>'
      + '<div class="sp-mini-v">' + esc(String(value)) + '</div>'
      + '<div class="sp-mini-s">' + esc(sub) + '</div></div>';
  }

  /* Which stat cards a given input actually moves, so the gxpulse lands on those and not
     on the whole strip. A pulse on everything says nothing about what changed. */
  var PULSE_ALL = ['#calcBarRail'];

  /* The slider's ceiling, in percent growth. 150% covers every program in the imported
     history with headroom; the typed Growth field is NOT capped by it, and a value past the
     ceiling simply pins the thumb rather than being clamped back down — the number Tawny
     typed must never be quietly rewritten by a control she did not touch. */
  var GOAL_MAX = 150;
  var draggingGoal = false;
  /* One picker now. The record form had its own vendor autocomplete while it lived in a
     modal with no Calculator in sight; on the Calculator the vendor field IS the
     Calculator's, so there is nothing second to mount or dismiss. */
  var calcPicker = null;

  function wireCalculator() {
    ['cName', 'cVendor', 'cCost', 'cSpiff'].forEach(function (id) {
      $('#' + id).addEventListener('input', function () {
        calc[{ cName: 'name', cVendor: 'vendor', cCost: 'cost', cSpiff: 'spiff' }[id]] = $('#' + id).value;
        if (id === 'cCost') { costSeq++; setCostHint(''); }   // a typed cost beats an average still in flight
        recalc(id === 'cName' || id === 'cVendor' ? null : PULSE_ALL);
      });
    });

    /* A BOX SHOWING 0 IS A STARTING VALUE, NOT A NUMBER ANYONE MEANS TO KEEP. Clicking into one
       and typing 120 gave "0120" — or, before the caret fix above, "1200". Selecting the zero on
       focus makes the first keystroke replace it, which is what typing into an empty-looking box
       is expected to do. Only an exact "0": a real figure is never selected out from under the
       person who is about to edit one digit of it. */
    document.addEventListener('focusin', function (e) {
      var el = e.target;
      if (!el || el.tagName !== 'INPUT' || !el.classList.contains('sp-num-in')) return;
      if (String(el.value).trim() !== '0') return;
      try { el.select(); } catch (err) { /* a browser that refuses leaves the caret where it was */ }
    });

    /* Payout model. Switching it changes what "vendor funds" even means, so it recomputes
       the whole strip rather than just the amount. */
    var seg = $('#cModel');
    if (seg) seg.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-model]');
      if (!b) return;
      /* "Per unit at goal" is the per_unit model plus a flag, not a third model — see afterGoal. */
      calc.afterGoal = b.dataset.model === 'per_unit_goal';
      calc.model = calc.afterGoal ? 'per_unit' : b.dataset.model;
      $$('#cModel button').forEach(function (x) { x.classList.toggle('is-on', x === b); });
      recalc(PULSE_ALL);
    });

    // Target units and growth % are two views of one number — editing either updates the
    // other, so Tawny can pitch "1,200 units" or "+40%" whichever way the vendor thinks.
    // The one being typed in takes the green ring so it is clear which is driving.
    $('#cTarget').addEventListener('input', function () {
      calc.target = Number($('#cTarget').value) || 0;
      var base = calcModel().baseUnits;
      $('#cGrowth').value = base ? Math.round(((calc.target - base) / base) * 100) : 0;
      driving('#cTarget');
      recalc(PULSE_ALL);
    });
    $('#cGrowth').addEventListener('input', function () {
      var base = calcModel().baseUnits;
      calc.target = Math.round(base * (1 + (Number($('#cGrowth').value) || 0) / 100));
      $('#cTarget').value = calc.target;
      driving('#cGrowth');
      recalc(PULSE_ALL);
    });

    /* The slider is the third view of the same number. `input` fires on every pixel of a drag,
       so the whole model repaints live — which is the point: the vendor watches ROI move while
       the ask is being found. draggingGoal stops recalc writing the thumb back mid-drag, which
       would fight the pointer. */
    var range = $('#cGoalRange');
    if (range) {
      var startDrag = function () { draggingGoal = true; };
      var endDrag   = function () { draggingGoal = false; };
      range.addEventListener('pointerdown', startDrag);
      range.addEventListener('pointerup', endDrag);
      range.addEventListener('pointercancel', endDrag);
      range.addEventListener('blur', endDrag);
      range.addEventListener('input', function () {
        var basePct = Number(range.value) || 0;
        var base = calcModel().baseUnits;
        if (!base) return;
        calc.target = Math.round(base * (1 + basePct / 100));
        $('#cTarget').value = calc.target;
        $('#cGrowth').value = basePct;
        driving('#cGrowth');
        recalc(PULSE_ALL);
      });
      range.addEventListener('change', endDrag);
    }

    /* Per-store inputs live inside the table recalc() rebuilds, so listen on the wrapper.
       Rebuilding on every keystroke would blow away focus mid-type, so the edited field is
       restored afterwards -- see restoreFocus. */
    var tbl = $('#calcTable');
    if (tbl) tbl.addEventListener('input', function (e) {
      var el = e.target, i = el.dataset && el.dataset.i;
      if (i == null) return;
      var st = calc.stores[i];
      if (!st) return;
      /* An EMPTY per-BT goal means "go back to the split", not "a goal of zero". Running it
         through `Number(x) || 0` like the other fields would turn clearing the box into a
         store told to sell nothing, which the total would then quietly absorb. */
      if (el.dataset.f === 'perBtSet') {
        st.perBtSet = el.value.trim() === '' ? null : Math.max(0, Number(el.value) || 0);
      } else {
        st[el.dataset.f] = Number(el.value) || 0;
      }
      /* Editing a reference moves the total, so the growth echo has to follow it — the
         target is the number being held fixed here, not the percentage. */
      if (el.dataset.f === 'baseline') {
        var base = calcModel().baseUnits;
        $('#cGrowth').value = base ? Math.round(((calc.target - base) / base) * 100) : 0;
      }
      var key = el.dataset.i + '/' + el.dataset.f, pos = el.selectionStart;
      /* Typing over a pulled reference makes it Tawny's number, not Dutchie's — drop the
         provenance line rather than leave it captioning a figure it no longer describes. */
      st.refState = null;
      recalc(PULSE_ALL);
      restoreFocus(key, pos);
    });

    if (tbl) tbl.addEventListener('click', function (e) {
      var r = e.target.closest('[data-refretry]');
      if (r) { pullReferenceFor(Number(r.dataset.refretry)); return; }
      var u = e.target.closest('[data-unpin]');
      if (u) {
        var st = calc.stores[Number(u.dataset.unpin)];
        if (st) { st.perBtSet = null; recalc(PULSE_ALL); }
        return;
      }
      if (e.target.closest('[data-unpin-all]') && !calc.locked) {
        calc.stores.forEach(function (s) { s.perBtSet = null; });
        recalc(PULSE_ALL);
      }
    });

    calcPicker = mountPicker({
      vendor: '#cVendor', vendorMenu: '#cVendorMenu',
      product: '#cProduct', productMenu: '#cProductMenu',
      chosen: '#cChosen', hint: '#cProductHint',
      onVendor: function (name) { calc.vendor = name; renderAlso(); renderCats(); },
      onProduct: function (chosen, cost) {
        calc.product = chosen;
        /* ON A CLOSED PROGRAM, THE FILTER MOVES AND NOTHING ELSE DOES. Picking a product
           normally fills Cost per unit from Dutchie and re-runs the whole plan off it — which on
           a settled program would quietly re-price a deal that has already been reported and
           paid. The one field outside the lock has to stay one field: set the filter, leave the
           cost, the target and the per-store goals exactly as the vendor agreed them. */
        if (calc.locked) { renderProgramBar(); return; }
        if (pickPricesItself(chosen, cost)) {
          calc.cost = cost;
          /* A specific pick on a one-brand, every-category program prices off the pick, at once.
             Anything wider (cleared = every product, extra brands, categories) is averaged over
             what actually counts by refreshAutoCost — clearing used to set the cost to $0. */
          $('#cCost').value = cost;
          setCostHint('');
          recalc(PULSE_ALL);
        } else {
          refreshAutoCost();
        }
        pullReference();
      },
      onVendorPicked: function () { refreshAutoCost(); }
    });

    mountAlso();
    mountCats();

    $('#calcSave').addEventListener('click', saveEverything);
    var pres = $('#calcPresent');
    if (pres) pres.addEventListener('click', enterPitch);
  }

  /* ── ALSO COUNT THESE BRANDS (Tawny, 2026-11-19: Meraki Gardens + Vibes in one SPIFF) ───────
     Whole brands added on top of the featured product, saved as match_json.also_brands. The
     engine pulls each brand's sales separately and adds them, and refuses to save two brands
     whose names contain each other — the same check runs here first so the box says why.
     Four is the cap, mirrored from MAX_ALSO_BRANDS in Code.gs. */
  var MAX_ALSO = 4;

  function alsoProblem(name) {
    var n = String(name || '').trim().toLowerCase();
    if (!n) return 'Type a brand name.';
    var all = [calc.vendor].concat(calc.alsoBrands || []).filter(Boolean);
    for (var i = 0; i < all.length; i++) {
      var a = String(all[i]).trim().toLowerCase();
      if (a === n) return '“' + name + '” is already counted.';
      if (a.indexOf(n) >= 0 || n.indexOf(a) >= 0) {
        return '“' + name + '” and “' + all[i] + '” overlap, so a sale could count twice.';
      }
    }
    if ((calc.alsoBrands || []).length >= MAX_ALSO) return 'Four extra brands is the limit.';
    return '';
  }

  function renderAlso(note) {
    var chips = $('#cAlsoChips'), inp = $('#cAlso'), hint = $('#cAlsoHint');
    if (!chips || !inp) return;
    var list = calc.alsoBrands || (calc.alsoBrands = []);
    chips.innerHTML = list.map(function (b, i) {
      return '<span class="sp-chip">All ' + esc(b) + ' products'
        + '<button type="button" data-also-drop="' + i + '" aria-label="Remove ' + esc(b) + '">&#10005;</button></span>';
    }).join('');
    inp.disabled = !calc.vendor;
    inp.placeholder = calc.vendor ? 'Add another brand…' : 'Pick the main brand first';
    if (hint) {
      hint.textContent = note || (list.length
        ? 'Every product from ' + list.join(' and ') + ' counts toward the same goal as ' + (calc.vendor || 'the main brand') + '.'
        : 'Optional. Every product from each brand added here counts toward the same goal.');
      hint.classList.toggle('is-warn', !!note);
    }
  }

  function alsoChanged() {
    renderAlso();
    renderCats();                         // the brands × categories cap depends on both
    renderProgramBar();
    if (!calc.locked) { pullReference(); refreshAutoCost(); }
  }

  function mountAlso() {
    var inp = $('#cAlso'), menu = $('#cAlsoMenu'), chips = $('#cAlsoChips');
    if (!inp || !menu) return;
    function paint() {
      var q = inp.value.trim().toLowerCase();
      var list = pick.brands.filter(function (b) {
        return (!q || b.name.toLowerCase().indexOf(q) >= 0) && !alsoProblem(b.name);
      }).slice(0, 40);
      menu.hidden = false;
      inp.setAttribute('aria-expanded', 'true');
      menu.innerHTML = list.length
        ? list.map(function (b) {
            return '<div class="sp-pick-row" data-also="' + esc(b.name) + '" role="option">'
              + '<span class="sp-pick-spacer"></span><div class="sp-pick-body">'
              + '<div class="sp-pick-1"><span class="sp-pick-name">' + esc(b.name) + '</span></div></div>'
              + '<span class="sp-pick-cost">' + b.count + '</span></div>';
          }).join('')
        : '<div class="sp-pick-empty">' + (pick.loading ? 'Loading the product list from Dutchie&hellip;'
                                                          : 'No other brand in stock matches that.') + '</div>';
    }
    inp.addEventListener('focus', async function () { paint(); await loadBrands(); paint(); });
    inp.addEventListener('input', paint);
    menu.addEventListener('mousedown', function (e) {
      var row = e.target.closest('[data-also]');
      if (!row) return;
      e.preventDefault();
      var name = row.dataset.also, why = alsoProblem(name);
      if (why) { renderAlso(why); return; }
      calc.alsoBrands = (calc.alsoBrands || []).concat([name]);
      inp.value = '';
      menu.hidden = true;
      alsoChanged();
    });
    if (chips) chips.addEventListener('click', function (e) {
      var d = e.target.closest('[data-also-drop]');
      if (!d) return;
      calc.alsoBrands = (calc.alsoBrands || []).slice();
      calc.alsoBrands.splice(Number(d.dataset.alsoDrop), 1);
      alsoChanged();
    });
    renderAlso();
  }

  /* ── WHICH CATEGORIES COUNT (Tawny, 2026-11-19: "choose what categories qualify") ────────────
     Saved as match_json.category (the first pick) + match_json.also_categories (the rest). They
     narrow the WHOLE program — the featured product and every extra brand. None picked = every
     category, which is how every program worked before. Names come only from Dutchie's own list,
     because GX Core matches them by substring and a typed near-miss ("Extracts" for "Extract
     (Liquid)") counts nothing at all. The engine runs the same checks at save (categoryProblem_
     in Code.gs); these say why before the click. Limits mirror MAX_CATEGORIES / MAX_MATCH_PARTS. */
  var MAX_CATS = 4, MAX_PARTS = 8;

  /* Pure: why `name` cannot be added to `picked`, or ''. `dutchie` = Dutchie's category names;
     `brandCount` = how many brands the program counts (main + extras). */
  function categoryPickProblem(name, picked, dutchie, brandCount) {
    var n = String(name || '').trim().toLowerCase();
    if (!n) return 'Pick a category.';
    picked = picked || [];
    for (var i = 0; i < picked.length; i++) {
      var a = String(picked[i]).trim().toLowerCase();
      if (a === n) return '“' + name + '” is already picked.';
      if (a.indexOf(n) >= 0 || n.indexOf(a) >= 0) {
        return '“' + name + '” and “' + picked[i] + '” overlap, so a sale could count twice.';
      }
    }
    var both = (dutchie || []).filter(function (d) {
      var dl = String(d).toLowerCase();
      return dl.indexOf(n) >= 0 && picked.some(function (p) { return dl.indexOf(String(p).toLowerCase()) >= 0; });
    });
    if (both.length) return '“' + both[0] + '” would count under two picks. Pick only one of them.';
    if (picked.length >= MAX_CATS) return 'Four categories is the limit.';
    if ((picked.length + 1) * Math.max(1, brandCount || 1) > MAX_PARTS) {
      return 'That is too many brand-and-category combinations to measure. Drop a brand or a category.';
    }
    return '';
  }

  /* Pure: other Dutchie categories a pick also counts, because GX Core matches by substring
     ("Paraphernalia" also counts "Paraphernalia Pipe"). Shown, never hidden. */
  function categoryAlsoCounts(name, dutchie) {
    var n = String(name || '').toLowerCase();
    return (dutchie || []).filter(function (d) {
      var dl = String(d).toLowerCase();
      return dl !== n && dl.indexOf(n) >= 0;
    });
  }

  function dutchieCategoryNames() {
    return (pick.categories || []).map(function (c) { return c.name; });
  }

  /* How many of the main brand's in-stock products sit in each category, when its products are
     loaded — so the brand's own categories list first. Empty when they are not loaded yet. */
  function vendorCategoryCounts() {
    var out = {};
    if (!calc.vendor || String(pick.brand || '').toLowerCase() !== String(calc.vendor).toLowerCase()) return out;
    (pick.products || []).forEach(function (x) { if (x && x.c) out[x.c] = (out[x.c] || 0) + 1; });
    return out;
  }

  function renderCats(note) {
    var chips = $('#cCatChips'), inp = $('#cCat'), hint = $('#cCatHint');
    if (!chips || !inp) return;
    var list = calc.categories || (calc.categories = []);
    var known = dutchieCategoryNames(), lowKnown = known.map(function (x) { return x.toLowerCase(); });
    chips.innerHTML = list.map(function (c, i) {
      var odd = known.length && lowKnown.indexOf(String(c).toLowerCase()) < 0;
      return '<span class="sp-chip' + (odd ? ' is-warn' : '') + '"'
        + (odd ? ' title="Not one of Dutchie’s categories, so it counts nothing"' : '') + '>' + esc(c)
        + (odd ? ' (not in Dutchie)' : '')
        + '<button type="button" data-cat-drop="' + i + '" aria-label="Remove ' + esc(c) + '">&#10005;</button></span>';
    }).join('');
    inp.placeholder = list.length ? 'Add another category…' : 'All categories count';
    if (!hint) return;
    var text = note;
    if (!text) {
      if (!list.length) {
        text = 'Optional. Leave empty and every category counts. Pick categories to count only those.';
      } else {
        var extra = [];
        list.forEach(function (c) { extra = extra.concat(categoryAlsoCounts(c, known)); });
        text = 'Only ' + list.join(', ') + ' sales count'
          + ((calc.alsoBrands || []).length ? ', for every brand above' : '') + '.'
          /* Picked products AND categories both have to match. Say so, and how to drop the
             product limit (Tawny, 2026-12-07). */
          + (calc.product && !calc.product.all && (calc.product.brand || calc.vendor)
              ? ' For ' + (calc.product.brand || calc.vendor) + ', only the featured products above count. Pick “All '
                + (calc.product.brand || calc.vendor) + ' products” to count everything in these categories.'
              : '')
          + (extra.length ? ' This also counts ' + extra.join(', ') + '.' : '');
      }
    }
    hint.textContent = text;
    hint.classList.toggle('is-warn', !!note);
  }

  function catsChanged() {
    renderCats();
    renderProgramBar();
    if (!calc.locked) { pullReference(); refreshAutoCost(); }
  }

  /* ── COST PER UNIT FOLLOWS WHAT COUNTS (Tawny, 2026-12-04 bug: Meraki + Vibes, by category,
     and the box never filled, so Revenue Up stayed empty) ─────────────────────────────────────
     Cost used to fill only when a specific product was picked. A brand-wide SPIFF — extra brands,
     categories, or nothing picked at all — never filled it, and clearing a pick set it to $0.
     Now the Calculator averages Dutchie's unit cost over exactly the products the program counts,
     by the payout's own rules (case-insensitive "contains" on brand, name and category), and
     re-fills whenever what counts changes. Typing over it still wins until the next change.

     Pure: `chosen` = the featured-product selection (or null = every product of the brand),
     `mainList` = the main brand's catalog, `alsoLists` = [{brand, products}], `cats` = the
     category picks. Returns { cost, n }: the plain mean (same as costOf) over products with a
     cost, and how many there were. */
  function averageUnitCost(chosen, vendor, mainList, alsoLists, cats) {
    function low(s) { return String(s || '').trim().toLowerCase(); }
    function has(hay, needle) { var n = low(needle); return !!n && low(hay).indexOf(n) >= 0; }
    var catList = (cats || []).map(low).filter(Boolean);
    function inCat(x) { return !catList.length || catList.some(function (k) { return low(x.c).indexOf(k) >= 0; }); }
    var rows = [];
    var main = (mainList || []).filter(function (x) { return has(x.b, vendor); });
    var picks = (chosen && !chosen.all) ? (chosen.picks || []) : [];
    if (chosen && !chosen.all && chosen.filter_text) {
      rows = main.filter(function (x) { return has(x.n, chosen.filter_text); });
    } else if (picks.length) {
      rows = main.filter(function (x) { return picks.some(function (p) { return has(x.n, p.match); }); });
      /* Catalog not loaded (or a pick no longer stocked): the picks' own costs are the next best. */
      if (!rows.length) rows = picks.map(function (p) { return { c: p.category, cost: p.cost }; });
    } else {
      rows = main;
    }
    (alsoLists || []).forEach(function (a) {
      rows = rows.concat((a.products || []).filter(function (x) { return has(x.b, a.brand); }));
    });
    var priced = rows.filter(function (x) { return inCat(x) && Number(x.cost) > 0; });
    if (!priced.length) return { cost: 0, n: 0 };
    var sum = priced.reduce(function (s, x) { return s + Number(x.cost); }, 0);
    return { cost: Math.round((sum / priced.length) * 100) / 100, n: priced.length };
  }

  /* Each extra brand's catalog, for the cost average only. The main brand's list stays in
     pick.products, which the product picker owns; this never replaces it. */
  var costCatalog = {};
  async function catalogForCost(brand) {
    if (pick.brand === brand && pick.products.length) return pick.products;
    var k = String(brand).toLowerCase();
    if (costCatalog[k]) return costCatalog[k];
    var r = await ENG.jsonp('catalog', { token: (session() || {}).token, brand: brand },
                            { timeoutMs: 40000, retries: 1 });
    if (!r || !r.ok) throw new Error((r && r.error) || 'the product list could not be read');
    return (costCatalog[k] = r.products || []);
  }

  /* True when a product pick can price the deal by itself: specific picks with a cost, one
     brand, every category. Anything wider goes through refreshAutoCost. */
  function pickPricesItself(chosen, cost) {
    return !!(chosen && !chosen.all && cost > 0
      && !(calc.alsoBrands || []).length && !(calc.categories || []).length);
  }

  var COST_HINT = 'What we pay for one, wholesale.';
  function setCostHint(text, warn) {
    var h = $('#cCostHint');
    if (!h) return;
    h.textContent = text || COST_HINT;
    h.classList.toggle('is-warn', !!warn);
  }

  var costSeq = 0;
  async function refreshAutoCost() {
    if (calc.locked || !calc.vendor) return;
    var seq = ++costSeq;
    var main, also = [];
    try {
      main = await loadBrandProducts(calc.vendor);
      /* One brand at a time, never Promise.all: every GX app shares one 30-at-once ceiling. */
      for (var i = 0; i < (calc.alsoBrands || []).length; i++) {
        var b = calc.alsoBrands[i];
        also.push({ brand: b, products: await catalogForCost(b) });
      }
    } catch (e) {
      console.error('[spiff] cost average failed:', e);
      if (seq === costSeq) setCostHint('Could not read costs from Dutchie. Type the cost.', true);
      return;
    }
    if (seq !== costSeq || calc.locked) return;      // a newer change already re-asked
    var a = averageUnitCost(calc.product, calc.vendor, main, also, calc.categories);
    if (!a.n) { setCostHint('Dutchie has no cost for these products. Type the cost.', true); return; }
    calc.cost = a.cost;
    $('#cCost').value = a.cost;
    setCostHint('Average of ' + a.n + ' product' + (a.n === 1 ? '' : 's') + ' in Dutchie. Type to change.');
    recalc(PULSE_ALL);
  }

  function mountCats() {
    var inp = $('#cCat'), menu = $('#cCatMenu'), chips = $('#cCatChips');
    if (!inp || !menu) return;
    function brandCount() { return 1 + (calc.alsoBrands || []).length; }
    function paint() {
      var q = inp.value.trim().toLowerCase();
      var mine = vendorCategoryCounts(), known = dutchieCategoryNames();
      var list = (pick.categories || []).filter(function (c) {
        return (!q || c.name.toLowerCase().indexOf(q) >= 0)
          && !categoryPickProblem(c.name, calc.categories, known, brandCount());
      }).sort(function (a, b) {
        return ((mine[b.name] || 0) - (mine[a.name] || 0)) || a.name.localeCompare(b.name);
      });
      menu.hidden = false;
      inp.setAttribute('aria-expanded', 'true');
      menu.innerHTML = list.length
        ? list.map(function (c) {
            var n = mine[c.name];
            return '<div class="sp-pick-row" data-cat="' + esc(c.name) + '" role="option">'
              + '<span class="sp-pick-spacer"></span><div class="sp-pick-body">'
              + '<div class="sp-pick-1"><span class="sp-pick-name">' + esc(c.name) + '</span></div>'
              + (n ? '<div class="sp-pick-2">' + n + ' ' + esc(calc.vendor) + ' product' + (n === 1 ? '' : 's') + '</div>' : '')
              + '</div><span class="sp-pick-cost">' + c.count + '</span></div>';
          }).join('')
        : '<div class="sp-pick-empty">' + (pick.loading ? 'Loading the category list from Dutchie&hellip;'
            : (pick.catErr ? 'The category list could not be read.'
            : (!(pick.categories || []).length ? 'No category list came back from Dutchie.'
            : 'No other category can be added.'))) + '</div>';
    }
    inp.addEventListener('focus', async function () {
      /* Both sit inside .sp-pick, which the page-level dismissal skips, so close them here. */
      if (calcPicker) calcPicker.close();
      var am = $('#cAlsoMenu'); if (am) am.hidden = true;
      paint();
      await loadBrands();
      if (calc.vendor) await loadBrandProducts(calc.vendor);
      paint(); renderCats();
    });
    inp.addEventListener('input', paint);
    menu.addEventListener('mousedown', function (e) {
      var row = e.target.closest('[data-cat]');
      if (!row) return;
      e.preventDefault();
      var name = row.dataset.cat, why = categoryPickProblem(name, calc.categories, dutchieCategoryNames(), brandCount());
      if (why) { renderCats(why); return; }
      calc.categories = (calc.categories || []).concat([name]);
      inp.value = '';
      menu.hidden = true;
      catsChanged();
    });
    if (chips) chips.addEventListener('click', function (e) {
      var d = e.target.closest('[data-cat-drop]');
      if (!d) return;
      calc.categories = (calc.categories || []).slice();
      calc.categories.splice(Number(d.dataset.catDrop), 1);
      catsChanged();
    });
    renderCats();
  }

  /* One document-level dismissal for every picker on the page, registered once rather than
     per mount — two mounts each adding their own listener would close the other's menu. */
  function closeAlso() {
    ['#cAlsoMenu', '#cCatMenu'].forEach(function (s) { var m = $(s); if (m) m.hidden = true; });
    ['#cAlso', '#cCat'].forEach(function (s) { var i = $(s); if (i) i.setAttribute('aria-expanded', 'false'); });
  }
  document.addEventListener('mousedown', function (e) {
    if (e.target.closest('.sp-pick')) return;
    if (calcPicker) calcPicker.close();
    closeAlso();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (calcPicker) calcPicker.close();
    closeAlso();
  });

  function driving(sel) {
    ['#cTarget', '#cGrowth'].forEach(function (x) {
      var el = $(x); if (el) el.classList.toggle('sp-driving', x === sel);
    });
  }

  /* The per-store table is innerHTML-replaced on every keystroke, which destroys the node
     being typed into. Put the caret back where it was, or the field silently loses focus
     after one character and the next keystroke goes nowhere. */
  function restoreFocus(key, pos) {
    var parts = key.split('/');
    var el = document.querySelector('#calcTable input[data-i="' + parts[0] + '"][data-f="' + parts[1] + '"]');
    if (!el) return;
    el.focus();
    /* The cells are type="text" so this now works — see refCell. The fallback is the END of the
       value rather than the start: if a browser ever hands back a null position again, appending
       is what typing normally does, while position 0 reverses the digits as they are typed. */
    var at = pos == null ? el.value.length : pos;
    try { el.setSelectionRange(at, at); } catch (e) { /* nothing better to do than leave the caret */ }
  }

  /* ══════════════════════════════════════════════ PAY PERIODS ═══════════ */
  /* Pay periods are 14 days from a fixed anchor. Both constants come from GX CORE's public
     config (cfg.payPeriodAnchor / cfg.payPeriodDays) — the SAME values Leaderboard's incentive
     run uses. Hardcoding them here would put SPIFF's idea of a pay period on a different
     timeline from payroll's the first time Mike moves the anchor, and nothing would announce
     the drift; a SPIFF would just close against a fortnight nobody paid out on.
     The fallbacks match today's config so a Core hiccup degrades to the right answer rather
     than to no answer, and the app still says which it used. */
  var payCfg = { anchor: '2026-05-11', days: 14, live: false };

  /* WIRED UP 2026-09-03, and it had never been called. This function existed, was correct, and
     nothing invoked it — so payCfg.live was permanently false and every pay period in this app came
     from the built-in anchor, not from GX Core. Nothing was WRONG when it was found: the fallback
     (2026-05-11 / 14) matches Core's config exactly, verified the same day. That is precisely why
     it went unnoticed, and precisely why it mattered — the comment above says hardcoding the anchor
     would put SPIFF's fortnight on a different timeline from payroll's with nothing to announce the
     drift, and that was the live situation the moment Mike moved it.

     Reports whether the change is REAL rather than just whether the call succeeded, so the caller
     can repaint only when the grid actually moved. Re-rendering every boot to apply the same two
     numbers would be noise. */
  async function loadPayPeriods() {
    var was = payCfg.anchor + '/' + payCfg.days;
    try {
      var r = await GX.jsonp('config', {});
      if (r && r.ok && r.config) {
        var a = String(r.config['cfg.payPeriodAnchor'] || '').slice(0, 10);
        var d = Number(r.config['cfg.payPeriodDays']);
        if (/^\d{4}-\d{2}-\d{2}$/.test(a)) { payCfg.anchor = a; payCfg.live = true; }
        if (d > 0) payCfg.days = d;
      }
    } catch (e) { console.warn('[spiff] pay-period config unavailable, using built-in anchor'); }
    payCfg.moved = (payCfg.anchor + '/' + payCfg.days) !== was;
    return payCfg;
  }

  /* Day arithmetic in UTC, then formatted back — the same rule as everywhere else in this app.
     A local Date constructor shifts the day across a DST boundary, and Leaderboard has already
     paid for that lesson once: an anchor an hour before PT midnight formats as the day before. */
  function ymdPlus(ymd, n) {
    var q = String(ymd).split('-');
    var d = new Date(Date.UTC(Number(q[0]), Number(q[1]) - 1, Number(q[2]) + n));
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0')
         + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  /* `daysBetween` IS DECLARED ONCE, further down (search "Whole days from a to b"). A second
     declaration stood here until v1.460 — split('-') on both dates, NaN for a missing one — and
     had been dead for as long as the other existed: function declarations hoist, the later one
     in a scope wins, so periodIndex below was already running that one. Removing this changed
     no result. tests/duplicate_functions_test.js is what keeps a third from appearing. */

  /* Which period contains a date — floor for dates after the anchor, and a floor that still
     works BEFORE it (JS truncates toward zero, so -1/14 would land on period 0). */
  function periodIndexOf(ymd) {
    var diff = daysBetween(payCfg.anchor, ymd);
    return Math.floor(diff / payCfg.days);
  }
  function periodByIndex(i) {
    var start = ymdPlus(payCfg.anchor, i * payCfg.days);
    return { index: i, start: start, end: ymdPlus(start, payCfg.days - 1) };
  }
  function periodLabel(pp) {
    return prettyDay(pp.start) + ' → ' + prettyDay(pp.end);
  }

  /* Which whole pay periods a stored window spans, or null when it does not sit on the grid at
     all. Programs are picked as periods now (Sky, 2026-08-31: "remove custom dates option, only
     allow PPs"), but three live records predate that rule and MUST NOT be snapped onto it:
     `buddies-2026-06-22-2026-07-19` runs two whole periods, `green-cross-2025-08-11-2025-08-17`
     is a seven-day program, and the `wyld-0626` draft is a calendar month. Two of those are
     CLOSED and were reported to the vendor against the dates they hold; moving the window to
     make a dropdown tidy would change what a settled program says it measured. */
  function periodSpanOf(startYmd, endYmd) {
    if (!startYmd || !endYmd) return null;
    var a = periodByIndex(periodIndexOf(startYmd));
    if (a.start !== startYmd) return null;               // does not begin on a period boundary
    var b = periodByIndex(periodIndexOf(endYmd));
    if (b.end !== endYmd) return null;                   // does not end on one either
    return { from: a.index, to: b.index };
  }

  /* Past periods for the archive, plus a bounded run of future ones so a program can be set up
     before it starts. Capped at 10 ahead per Sky — an unbounded list is a scroll, not a choice. */
  var PP_FUTURE = 10, PP_PAST = 14;
  function payPeriodOptions(selectedStart) {
    var now = periodIndexOf(today());
    var out = [];
    for (var i = now + PP_FUTURE; i >= now - PP_PAST; i--) out.push(periodByIndex(i));
    /* A program whose dates predate the window still has to be selectable, or opening an old
       record silently re-points it at a period it never ran in. */
    if (selectedStart && !out.some(function (x) { return x.start === selectedStart; })) {
      out.push(periodByIndex(periodIndexOf(selectedStart)));
    }
    return out;
  }
  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
         + '-' + String(d.getDate()).padStart(2, '0');
  }

  /* ═══════════════════════════════════ FEATURED PRODUCT PICKER ══════════ */
  /* What the SPIFF is actually ON. Before this, vendor / cost per unit / reference units
     were all typed from memory, so a program could be modeled against sell-through that
     had nothing to do with the product being pitched.

     THE SELECTION IS A FILTER, NOT A LIST OF SKUs. Sky's normal case is "the SPIFF is on
     that price-tiered gummy, whatever the flavor", so a GROUP resolves to
     {brand, filter_text} — which matches every flavor, now and any added mid-program.
     GX Core's sell-through caps an explicit product list at FOUR, so a group of eight
     flavors is not expressible that way; picking one specific SKU uses `products` and
     stays inside the cap. Getting this backwards would silently under-count a program. */

  var pick = {
    loading: false,    // the catalog fetch is in flight — NOT the same as "nothing matched"
    brands: [],        // [{name, count}] from live in-stock Dutchie
    categories: [],    // [{name, count}] — Dutchie's own category names, same catalog read
    products: [],     // this vendor's in-stock products
    brand: '',         // the loaded brand, so we don't refetch per keystroke
    loading: false
  };

  /* ONE picker, mounted twice. The Calculator and the Edit Program modal ask the identical
     question — which product is this SPIFF on — so they run the same instance factory rather
     than two copies that drift. The catalog cache (`pick`) is shared across mounts, so opening
     the modal after using the Calculator costs no fetch at all. */
  function mountPicker(cfg) {
    var vEl  = $(cfg.vendor), vMenu = $(cfg.vendorMenu);
    var pEl  = cfg.product ? $(cfg.product) : null;
    var pMenu = cfg.productMenu ? $(cfg.productMenu) : null;
    var chosenHost = cfg.chosen ? $(cfg.chosen) : null, hintEl = cfg.hint ? $(cfg.hint) : null;
    /* VENDOR-ONLY is a supported mount. The Edit Program modal autocompletes the vendor —
       identity, which it owns — but sends product selection to the Calculator, so it has no
       product elements to bind. Requiring both would have silently returned null and left the
       vendor field a plain text box with no hint that anything was wrong. */
    if (!vEl) return null;
    var hasProduct = !!(pEl && pMenu);

    var open = Object.create(null);   // expanded groups, per mount
    var api = { chosen: null };

    function closeBoth() {
      vMenu.hidden = true;
      vEl.setAttribute('aria-expanded', 'false');
      if (hasProduct) { pMenu.hidden = true; pEl.setAttribute('aria-expanded', 'false'); }
    }

    function renderVendors(q) {
      var s2 = String(q || '').trim().toLowerCase();
      var list = pick.brands.filter(function (b) { return !s2 || b.name.toLowerCase().indexOf(s2) >= 0; }).slice(0, 40);
      vMenu.hidden = false;
      vEl.setAttribute('aria-expanded', 'true');
      vMenu.innerHTML = list.length
        ? list.map(function (b) {
            return '<div class="sp-pick-row" data-b="' + esc(b.name) + '" role="option">'
              + '<span class="sp-pick-spacer"></span><div class="sp-pick-body">'
              + '<div class="sp-pick-1"><span class="sp-pick-name">' + esc(b.name) + '</span></div></div>'
              + '<span class="sp-pick-cost">' + b.count + '</span></div>';
          }).join('')
        /* ── AN EMPTY LIST IS THREE DIFFERENT FACTS ──────────────────────────────────────────
           It said "No vendor in stock matches that." for all of them, including the one where
           the catalog simply had not arrived yet. A cold build measures ~14 seconds across six
           stores, and the first thing anybody does in a new program is click Vendor and start
           typing — so the very first action in the app confidently reported that the vendor they
           were typing does not exist. */
        : '<div class="sp-pick-empty">' + (pick.catErr
            ? esc(pick.catErr)
            : pick.loading
              ? 'Loading the product list from Dutchie&hellip;'
              : 'No brand in stock matches that.') + '</div>';
      if (pick.stale) vMenu.innerHTML += '<div class="sp-pick-empty">Dutchie is not answering &mdash; '
        + 'this is the last product list that read cleanly, so stock and cost may be out of date.</div>';
    }

    /* A refusal the user needs to read, held until the next repaint. */
    var pickNote = '';

    function isPicked(key) {
      return !!(api.chosen && !api.chosen.all
                && (api.chosen.picks || []).some(function (x) { return x.key === key; }));
    }

    function renderProducts(q) {
      pMenu.hidden = false;
      pEl.setAttribute('aria-expanded', 'true');
      if (pick.loading) {
        pMenu.innerHTML = Array(5).join(',').split(',').map(function () {
          return '<div class="sp-pick-row"><span class="sp-pick-spacer"></span><div class="sp-pick-body">'
            + '<div class="sp-skel sp-skel-line" style="width:60%"></div></div></div>';
        }).join('');
        return;
      }
      var groups = groupProducts(matchProducts(q));

      /* ALL OF THIS VENDOR, pinned at the top and never filtered out by the search box — it is
         not one of the products, it is the alternative to picking them. This is how Portland
         Heights ran, and until now there was no way to say it. */
      var brandNow = pick.brand || vEl.value;
      var allOn = !!(api.chosen && api.chosen.all);
      var head = brandNow
        ? '<div class="sp-pick-row is-all' + (allOn ? ' is-picked' : '') + '" data-all="1" role="option">'
          + '<span class="sp-pick-check">' + (allOn ? '&#10003;' : '') + '</span>'
          + '<div class="sp-pick-body"><div class="sp-pick-1">'
          +   '<span class="sp-pick-name">All ' + esc(brandNow) + ' products</span></div>'
          + '<div class="sp-pick-2">the SPIFF covers everything from this brand, including lines '
          +   'added while it runs</div></div></div>'
        : '';
      var note = pickNote
        ? '<div class="sp-pick-empty is-warn">' + esc(pickNote) + '</div>' : '';

      if (!groups.length) {
        pMenu.innerHTML = head + note + '<div class="sp-pick-empty">Nothing in stock matches that for '
          + esc(pick.brand || 'this brand') + '.</div>';
        return;
      }
      pMenu.innerHTML = head + note + groups.slice(0, 60).map(function (g, gi) {
        var p0 = g.items[0];
        if (g.items.length === 1) {
          var oneOn = isPicked(pickKey('sku', p0.n));
          return '<div class="sp-pick-row' + (oneOn ? ' is-picked' : '') + '" data-g="' + gi + '" data-c="0" role="option">'
            + '<span class="sp-pick-check">' + (oneOn ? '&#10003;' : '') + '</span>'
            + '<div class="sp-pick-body"><div class="sp-pick-1"><span class="sp-pick-name">'
            +   esc(p0.n) + '</span></div>'
            + '<div class="sp-pick-2">' + money(p0.price) + ' &middot; '
            +   esc([p0.c, p0.s].filter(Boolean).join(' · '))
            +   ' &middot; ' + p0.qty.toLocaleString() + ' in stock</div></div>'
            + '<span class="sp-pick-cost">' + money(p0.cost) + '</span></div>';
        }
        var isOpen = !!open[g.key];
        var grpOn  = isPicked(pickKey('group', g.key));
        var out = '<div class="sp-pick-row' + (isOpen ? ' is-open' : '') + (grpOn ? ' is-picked' : '')
          + '" data-g="' + gi + '" data-c="-1" role="option">'
          + '<button type="button" class="sp-pick-chev' + (grpOn ? ' is-picked' : '') + '" data-x="' + gi
          + '" title="Show flavors">' + (grpOn ? '&#10003;' : '&#9656;') + '</button>'
          + '<div class="sp-pick-body"><div class="sp-pick-1">'
          +   '<span class="sp-pick-name">' + esc(p0.b) + ' &middot; ' + esc(groupLabel(g)) + '</span>'
          +   '<button type="button" class="sp-pick-n" data-x="' + gi + '" title="'
          +     g.items.length + ' flavors — the SPIFF covers all of them">' + g.items.length + '</button>'
          + '</div>'
          + '<div class="sp-pick-2">' + money(p0.price) + ' &middot; '
          +   esc([p0.c, p0.s].filter(Boolean).join(' · '))
          +   ' &middot; ' + groupQty(g).toLocaleString() + ' in stock</div></div>'
          + '<span class="sp-pick-cost">' + money(groupCost(g)) + '</span></div>';
        if (isOpen) out += g.items.map(function (x, ci) {
          var kidOn = isPicked(pickKey('sku', x.n));
          return '<div class="sp-pick-row is-child' + (kidOn ? ' is-picked' : '') + '" data-g="' + gi
            + '" data-c="' + ci + '" role="option">'
            + '<span class="sp-pick-check">' + (kidOn ? '&#10003;' : '') + '</span>'
            + '<div class="sp-pick-body"><div class="sp-pick-1"><span class="sp-pick-name">'
            +   esc(x.n) + '</span></div>'
            + '<div class="sp-pick-2">' + x.qty.toLocaleString() + ' in stock</div></div>'
            + '<span class="sp-pick-cost">' + money(x.cost) + '</span></div>';
        }).join('');
        return out;
      }).join('');
      pMenu._groups = groups;
    }

    /* ── WHAT A SPIFF IS ON: one vendor, then either EVERYTHING or up to four things ──────────
       GX Core matches a line item with these rules, all AND-ed, each a case-insensitive
       SUBSTRING (gx_dutchie.gs, gxSalesByEmployee_):

           brand        product's brand must contain it
           category     product's category must contain it
           filter_text  product's NAME must contain it
           products[]   product's name must contain ANY of them   ← the only OR in the set

       Three consequences shape this picker.

       ALL OF A VENDOR is just brand with nothing else set — no filter_text, no products. That is
       how Portland Heights actually ran ("the payout applied to all PH items", Sky 2026-09-02),
       and it was expressible on the wire the whole time; the picker simply never offered it, so
       the program was left pointing at whatever the row was cloned from.

       MULTIPLE THINGS go in products[], not filter_text. filter_text is AND-ed, so two of them
       would mean "name contains BOTH" — which is nothing. products[] is the OR, and because it
       matches on substrings rather than exact SKUs, a whole flavor GROUP travels in it just as
       well as one SKU does.

       FOUR IS A HARD CEILING, and a silent one: GX Core does .slice(0, 4) on the list, so a fifth
       pick is dropped with no error and its sales quietly stop counting toward a payout. That is
       why this refuses the fifth in the UI instead of accepting it and hoping. */
    var MAX_PICKS = 4;

    /* A product belongs to a brand the way the PAYOUT decides it: case-insensitive "contains".
       This was ===, so "All National Cannabis Co products" counted zero SKUs against products
       branded "National Cannabis Co." while the payout counted 267 of their units. The catalog
       route filters by the same rule, so the two cannot disagree about what "all" means. */
    function brandHas(productBrand, brand) {
      var b = String(brand || '').trim().toLowerCase();
      return !!b && String(productBrand || '').toLowerCase().indexOf(b) >= 0;
    }

    function pickKey(kind, name) { return kind + ':' + String(name).toLowerCase(); }

    /* Rebuild the saved shape from the picks. `all` sends brand alone; anything else sends the
       picks as products[] and CLEARS filter_text, which would otherwise AND against them. */
    function composeChosen(picks, all, brand) {
      if (all) {
        var everything = pick.products.filter(function (x) { return brandHas(x.b, brand); });
        return { label: 'All ' + brand + ' products', brand: brand, filter_text: '', products: [],
                 all: true, picks: [],
                 skus: everything.length,
                 qty: everything.reduce(function (n, x) { return n + (x.qty || 0); }, 0),
                 category: '', price: 0,
                 costSuspect: everything.some(function (x) { return x.costSuspect; }) };
      }
      if (!picks.length) return null;
      return {
        label: picks.map(function (x) { return x.label; }).join(' + '),
        brand: brand, filter_text: '',
        products: picks.map(function (x) { return x.match; }),
        all: false, picks: picks,
        skus: picks.reduce(function (n, x) { return n + (x.skus || 1); }, 0),
        qty:  picks.reduce(function (n, x) { return n + (x.qty || 0); }, 0),
        category: picks[0].category || '',
        price: picks[0].price || 0,
        costSuspect: picks.some(function (x) { return x.costSuspect; })
      };
    }

    /* The unit cost the Calculator prices everything off. One pick gives its own cost; several
       give the mean, because there is one Cost per unit field and a blended program has one
       blended cost. It stays typeable — this is a starting figure, not an answer. */
    function costOf(chosen) {
      if (!chosen) return 0;
      if (chosen.all) {
        var all = pick.products.filter(function (x) { return brandHas(x.b, chosen.brand) && x.cost > 0; });
        if (!all.length) return 0;
        return all.reduce(function (n, x) { return n + x.cost; }, 0) / all.length;
      }
      var withCost = (chosen.picks || []).filter(function (x) { return x.cost > 0; });
      if (!withCost.length) return 0;
      return withCost.reduce(function (n, x) { return n + x.cost; }, 0) / withCost.length;
    }

    function renderChosen() {
      if (!chosenHost) return;
      if (!api.chosen) { chosenHost.innerHTML = ''; if (hintEl) hintEl.hidden = false; return; }
      if (hintEl) hintEl.hidden = true;
      var c = api.chosen;

      var body;
      if (c.all) {
        body = '<div class="sp-chosen-n">' + esc(c.label) + '</div>'
             + '<div class="sp-chosen-m">every product we carry from this brand'
             + (c.skus ? ' &mdash; ' + c.skus + ' in stock right now' : '')
             + ' &middot; new lines count automatically</div>';
      } else {
        body = '<div class="sp-chosen-chips">'
             + (c.picks || []).map(function (x, i) {
                 return '<span class="sp-chip">' + esc(x.label)
                   + (x.skus > 1 ? '<i>' + x.skus + '</i>' : '')
                   + '<button type="button" data-drop="' + i + '" aria-label="Remove ' + esc(x.label) + '">&#10005;</button></span>';
               }).join('')
             + '</div>'
             + '<div class="sp-chosen-m">'
             +   (c.picks || []).length + ' of ' + MAX_PICKS + ' &middot; '
             +   (c.qty || 0).toLocaleString() + ' in stock'
             +   (c.category ? ' &middot; ' + esc(c.category) : '') + '</div>';
      }

      chosenHost.innerHTML = '<div class="sp-chosen"><div class="sp-chosen-b">'
        + body
        + (c.costSuspect
            ? '<span class="sp-cost-warn">Dutchie lists a unit cost under a cent for this &mdash; check it before quoting a brand.</span>'
            : '')
        + '</div><button type="button" class="gx-btn" data-unpick="1">Clear</button></div>';
    }

    function commit() {
      renderChosen();
      renderProducts(pEl.value);                 // the menu's checkmarks follow the selection
      if (cfg.onProduct) cfg.onProduct(api.chosen, Math.round(costOf(api.chosen) * 100) / 100);
    }

    /* Every vendor's products, as one selection. Mutually exclusive with picking items: "all of
       them" and "these four" are different answers to the same question. */
    function toggleAll() {
      var brand = pick.brand || (api.chosen && api.chosen.brand) || vEl.value;
      if (!brand) return;
      api.chosen = (api.chosen && api.chosen.all) ? null : composeChosen([], true, brand);
      pEl.value = '';
      commit();
    }

    function toggle(g, ci) {
      var whole = ci < 0, p0 = g.items[0];
      var item  = whole ? null : g.items[ci];
      /* Keyed by the GROUP, not by its noun. Three Mule families all reduce to "Tank", so a
         noun key checked all three at once and un-checked all three together. g.key carries
         brand, noun AND price, which is what actually separates them. */
      var gLabel = groupLabel(g);
      var entry = whole
        ? { key: pickKey('group', g.key), kind: 'group', label: p0.b + ' · ' + gLabel,
            match: gLabel, skus: g.items.length, qty: groupQty(g), cost: groupCost(g),
            category: p0.c, price: p0.price,
            costSuspect: g.items.some(function (x) { return x.costSuspect; }) }
        : { key: pickKey('sku', item.n), kind: 'sku', label: item.n,
            match: item.n, skus: 1, qty: item.qty, cost: item.cost,
            category: item.c, price: item.price, costSuspect: !!item.costSuspect };

      var brand = p0.b;
      /* Picking an item leaves "all products" — you have just said which ones. */
      var picks = (api.chosen && !api.chosen.all && api.chosen.brand === brand)
        ? (api.chosen.picks || []).slice() : [];

      var at = picks.map(function (x) { return x.key; }).indexOf(entry.key);
      if (at >= 0) {
        picks.splice(at, 1);                     // clicking a chosen row takes it back off
      } else {
        if (picks.length >= MAX_PICKS) {
          /* Refused rather than accepted-and-truncated. GX Core slices to four without telling
             anyone, so a fifth would look chosen on screen and count for nothing in the payout. */
          /* Tawny, 2026-12-07: she needed six and did not know "All" + categories does it. */
          pickNote = 'Four is the limit. To count more, pick “All ' + brand + ' products” — '
                   + 'the categories below still decide which of them count.';
          renderProducts(pEl.value);
          return;
        }
        picks.push(entry);
      }
      pickNote = '';
      api.chosen = composeChosen(picks, false, brand);
      pEl.value = '';
      commit();
    }

    async function setVendor(name) {
      vEl.value = name;
      closeBoth();
      if (!hasProduct) { if (cfg.onVendor) cfg.onVendor(name); return; }
      /* Changing vendor invalidates the product and everything derived from it. Leaving a
         Wyld product selected under vendor "Mule" is the kind of state that gets pitched. */
      api.chosen = null;
      pickNote = '';
      renderChosen();
      pEl.disabled = false;
      pEl.placeholder = 'Search ' + name + '’s products…';
      /* The hint is static markup reading "Pick a brand first." — true before a brand is
         chosen and stale advice the moment one is, which is exactly when somebody reads it. */
      if (hintEl) hintEl.textContent = 'Or leave it blank to cover everything from ' + name + '.';
      if (cfg.onVendor) cfg.onVendor(name);
      await loadBrandProducts(name);
      if (cfg.onVendorPicked) cfg.onVendorPicked(name);
      pEl.focus();
      renderProducts('');
    }

    vEl.addEventListener('focus', async function () { await loadBrands(); renderVendors(vEl.value); });
    /* ── TYPING LOADS THE LIST TOO ─────────────────────────────────────────────────────────────
       This used to render from whatever pick.brands held at that instant and never look again.
       Only `focus` loaded — so typing within the ~14s of a cold catalog build painted an empty
       menu, and when the brands landed NOTHING repainted: the menu sat on "no vendor matches"
       until you blurred the field and came back. Reproduced on 2026-09-08 while creating a
       program end-to-end, with the catalog route answering 137 brands in 2s the whole time.

       loadBrands is memoized, so this costs one call ever and returns immediately after. It
       re-reads vEl.value AFTER the await rather than closing over the old query, so a late
       resolve paints what is in the box now instead of what was typed 14 seconds ago. */
    vEl.addEventListener('input', async function () {
      if (cfg.onVendor) cfg.onVendor(vEl.value);
      renderVendors(vEl.value);          // paint immediately: shows "Loading…" on a cold list
      await loadBrands();
      if (document.activeElement === vEl || !vMenu.hidden) renderVendors(vEl.value);
    });
    vMenu.addEventListener('mousedown', function (e) {
      var row = e.target.closest('[data-b]');
      if (!row) return;
      e.preventDefault();
      setVendor(row.dataset.b);
    });

    if (hasProduct) {
    /* Repaint whenever a catalog load starts or finishes, but only while this mount's menu is
       actually open — a background load must not pop a dropdown open on a screen nobody is
       looking at. */
    pickMounts.push(function () { if (!pMenu.hidden) renderProducts(pEl.value); });
    /* `|| pick.loading` matters: focusing mid-fetch used to render nothing at all, so the
       field sat blank with no indication anything was happening. */
    pEl.addEventListener('focus', function () { if (pick.brand || pick.loading) renderProducts(pEl.value); });
    pEl.addEventListener('input', function () { renderProducts(pEl.value); });
    /* THE MENU STAYS OPEN. Picking is now additive up to four, and a menu that closed on the
       first click would make choosing a second thing a re-open, a re-search and a re-scroll. It
       closes on Escape, on a click outside, and when the vendor changes — same as before. */
    pMenu.addEventListener('mousedown', function (e) {
      e.preventDefault();
      if (e.target.closest('[data-all]')) { toggleAll(); return; }
      var x = e.target.closest('[data-x]');
      if (x) {                                  // chevron / count pill expands, never selects
        var g = (pMenu._groups || [])[Number(x.dataset.x)];
        if (g) { open[g.key] = !open[g.key]; renderProducts(pEl.value); }
        return;
      }
      var row = e.target.closest('[data-g]');
      if (!row) return;
      var grp = (pMenu._groups || [])[Number(row.dataset.g)];
      if (grp) toggle(grp, Number(row.dataset.c));
    });
    }
    if (chosenHost) chosenHost.addEventListener('click', function (e) {
      var drop = e.target.closest('[data-drop]');
      if (drop) {
        /* Remove one chip and keep the rest. Rebuilt through composeChosen so products[], the
           label and the totals all follow from the same list rather than being edited in place. */
        var picks = ((api.chosen && api.chosen.picks) || []).slice();
        picks.splice(Number(drop.dataset.drop), 1);
        var brand = api.chosen && api.chosen.brand;
        api.chosen = picks.length ? composeChosen(picks, false, brand) : null;
        pickNote = '';
        commit();
        return;
      }
      if (!e.target.closest('[data-unpick]')) return;
      api.chosen = null; pickNote = ''; commit(); if (hasProduct) pEl.focus();
    });

    api.close = closeBoth;
    api.renderChosen = renderChosen;
    api.setVendorSilently = function (name) {
      vEl.value = name || '';
      if (!hasProduct) return;
      pEl.disabled = !name;
      if (hintEl) hintEl.textContent = name
        ? 'Or leave it blank to cover everything from ' + name + '.'
        : 'Pick a brand first.';
      if (!name) return;
      pEl.placeholder = 'Search ' + name + '’s products…';
      /* Await, then paint if the menu is open by the time it lands. The mount callback above
         covers the case where the user opened it while this was in flight. */
      loadBrandProducts(name).then(function () { if (!pMenu.hidden) renderProducts(pEl.value); });
    };
    /* Accepts either a live selection (already carrying `picks`) or a stored match_json shape,
       so callers never have to know which they hold. */
    api.setChosen = function (c) {
      api.chosen = (c && (c.picks || c.all)) ? c : productFromMatch(c);
      pickNote = '';
      renderChosen();
      if (hasProduct && !pMenu.hidden) renderProducts(pEl.value);
    };
    return api;
  }

  async function loadBrands() {
    if (pick.brands.length) return pick.brands;
    pick.loading = true;
    try {
      /* 40s, not GXClient's 8s default. A cold catalog build measured ~14 SECONDS across six
         stores, so the default guaranteed a timeout on the first call after the six-hour cache
         expired — and a timeout here reads to the user as "this vendor has no products". */
      var r = await ENG.jsonp('catalog', { token: (session() || {}).token }, { timeoutMs: 40000, retries: 1 });
      /* A FALSY REPLY IS A FAILURE, not an empty shop. `if (r && r.ok)` set the brands and
         `if (r && !r.ok)` set the error, so a reply that was neither — null from a JSONP callback
         that fired with nothing, which the /exec second hop does — fell through BOTH and left the
         picker holding no brands and no error. Indistinguishable from "nothing in stock", and
         observed doing exactly that on 2026-09-08 while the route answered 137 brands in 2s. */
      if (!r) throw new Error('the product list came back empty');
      if (r && r.ok) pick.brands = r.brands || [];
      if (r && r.ok) pick.categories = r.categories || [];
      /* `stale` means the engine kept the last catalog that read cleanly because the rebuild
         reached no store at all. The list is real but may be out of date, and a vendor picker
         that is quietly out of date is worse than one that says so. */
      pick.stale  = !!(r && r.stale);
      pick.catErr = (r && !r.ok) ? (r.error || 'the product list could not be read') : '';
    } catch (e) {
      pick.catErr = 'the product list could not be read';
      console.error('[spiff] catalog brands failed:', e);
    }
    pick.loading = false;
    return pick.brands;
  }

  /* Mounts register here so a load that lands AFTER the menu was opened still paints. Without
     it the product list stayed empty forever: the fetch takes seconds, the user focuses the
     field before it resolves, `pick.brand` is still empty so nothing renders, and nothing ever
     re-renders. The field looked alive and simply never filled — which is exactly what a
     vendor with no products looks like. */
  var pickMounts = [];

  async function loadBrandProducts(brand) {
    if (pick.brand === brand && pick.products.length) return pick.products;
    pick.loading = true;
    pickMounts.forEach(function (f) { f(); });
    try {
      var r = await ENG.jsonp('catalog', { token: (session() || {}).token, brand: brand },
                              { timeoutMs: 40000, retries: 1 });
      pick.products = (r && r.ok) ? (r.products || []) : [];
      pick.brand = brand;
    } catch (e) {
      pick.products = []; pick.brand = '';
      console.error('[spiff] catalog products failed:', e);
    }
    pick.loading = false;
    pickMounts.forEach(function (f) { f(); });
    return pick.products;
  }

  /* The product noun, with leading flavor/strain words dropped — "Sour Apple Sativa Gummy"
     and "Watermelon Hybrid Gummy" both reduce to "Gummy" and collapse into one row.
     Lifted from the Price Cards builder so the two pickers group identically. */
  function baseNoun(name) {
    var w = String(name || '').split('|')[0].trim().split(/\s+/).filter(Boolean);
    if (!w.length) return String(name || '');
    /* Walk in from the RIGHT past potency and ratio tokens. Taking the last word outright
       turned "Pineapple Gummy 1:1 THC/CBD" into the group "THC/CBD" — a heading no one would
       recognize, sitting where "Gummy" belongs. Anything carrying a digit, colon, slash,
       percent or a bare mg is a spec, not the product noun. */
    var i = w.length - 1;
    while (i > 0 && /[\d:%\/]|^mg$/i.test(w[i])) i--;
    if (i >= 1 && /^(pack|roll|aio|bar|joints?|blunts?)$/i.test(w[i])) return w.slice(i - 1, i + 1).join(' ');
    return w[i];
  }

  /* Group by brand + noun + PRICE. Price is in the key on purpose: a $5 gummy and a $6 gummy
     are different offers, and a SPIFF on "the $5 tier" must not sweep in the other. */
  function groupProducts(list) {
    var groups = [], by = Object.create(null);
    list.forEach(function (p) {
      var noun = baseNoun(p.n);
      var key = (p.b + '|' + noun + '|' + p.price).toLowerCase();
      if (!by[key]) {
        by[key] = { key: key, noun: noun.charAt(0).toUpperCase() + noun.slice(1), items: [] };
        groups.push(by[key]);
      }
      by[key].items.push(p);
    });
    return groups;
  }

  /* ── WHAT THIS GROUP IS ACTUALLY CALLED ───────────────────────────────────────────────────
     baseNoun walks in from the right past specs, so "Bigfoot pines Live Resin Dank Tank | 2g"
     becomes "Tank" — and so does "Dragonfruit Chill FXT Tank | 2g" and "Mendo Breath Dank Tank
     | 1g". Three different products, three different prices, one label. Sky, 2026-09-02, trying
     to set up the LIVE Mule programme: "selecting Mule Extracts - Tank (28) is then also
     selecting Tank (6) and Tank (7). I need more precise detail to find the product I want,
     which is Mule Extracts - Tank 2g."

     The name that separates them is the COMMON TAIL of the group's own products — the part every
     member shares, which is exactly the product family:

         28 items  →  "Live Resin Dank Tank | 2g"   $55
          6 items  →  "FXT Tank | 2g"               $40
          7 items  →  "Dank Tank | 1g"              $35

     It is also the right thing to MATCH on. GX Core matches products[] as a case-insensitive
     substring of the product name, so "Tank" swept up all 41; the tail selects one family and
     nothing else. Verified across the whole Mule catalog: 12 groups, every tail appears
     literally in every one of its members, and none of them catches a product from another
     group.

     Falls back to the noun when there is no common tail (4 of those 12 have none) — a heading is
     better than a blank, and the group is still separated by price in its key. */
  function groupTail(items) {
    var toks = (items || []).map(function (p) {
      return String(p.n || '').trim().split(/\s+/).filter(Boolean);
    }).filter(function (t) { return t.length; });
    if (toks.length < 2) return toks.length ? toks[0].join(' ') : '';
    var shortest = Math.min.apply(null, toks.map(function (t) { return t.length; }));
    var out = [];
    for (var k = 1; k <= shortest; k++) {
      var cand = toks[0].slice(-k).join(' ').toLowerCase();
      var all = toks.every(function (t) { return t.slice(-k).join(' ').toLowerCase() === cand; });
      if (!all) break;
      out = toks[0].slice(-k);
    }
    return out.join(' ');
  }

  /* The label AND the filter — deliberately the same string, so what the row says is what the
     program will measure. A group of one is its own name. */
  function groupLabel(g) {
    if (!g || !g.items || !g.items.length) return (g && g.noun) || '';
    if (g.items.length === 1) return String(g.items[0].n || g.noun);
    return groupTail(g.items) || g.noun;
  }

  function matchProducts(q) {
    var s2 = String(q || '').trim().toLowerCase();
    if (!s2) return pick.products.slice(0, 400);
    return pick.products.filter(function (p) {
      return (p.n + ' ' + p.c).toLowerCase().indexOf(s2) >= 0;
    }).slice(0, 400);
  }

  /* A group's cost weighted by what is on the shelf — the same rule the engine uses when it
     merges batches, for the same reason: a stray unit at an odd cost must not move the quote. */
  function groupCost(g) {
    var q = 0, c = 0;
    g.items.forEach(function (p) { q += p.qty || 0; c += (p.cost || 0) * (p.qty || 0); });
    return q ? c / q : (g.items[0].cost || 0);
  }
  function groupQty(g) { return g.items.reduce(function (n, p) { return n + (p.qty || 0); }, 0); }

  /* ─────────────── record → Calculator hand-off ───────────────
     The modal owns identity, dates, contact and actuals; the Calculator owns the model. This
     is the seam between them. It carries EVERYTHING the Calculator needs, including the
     per-store references, so the target it shows is the target this program was actually set
     against rather than one recomputed from a fresh 28-day pull.

     UNSAVED EDITS IN THE MODAL ARE CARRIED TOO. Changing the payout here and then clicking
     through would otherwise model the old rate, and nothing on the Calculator would say so. */
  function openInCalculator(p) {
    /* Unsaved edits are carried forward ONLY from a form that was showing THIS program. Since
       every list row now lands here, the mounted form is usually the LAST program opened — and
       collecting from that would paste its contact email, its actuals and its dates onto a
       different program, as "unsaved changes" nobody made. */
    var showing = state.record && state.record.program_id === p.program_id;
    var patch = showing ? collectPatch(p) : Object.create(null);
    var merged = Object.assign({}, p, patch);
    if (Object.keys(patch).length) {
      /* Say it plainly rather than silently binding unsaved values into the model. */
      $(REC.msg).textContent = 'Carrying your unsaved changes to the Calculator.';
    }

    calc.editingId = p.program_id;
    calc.name   = merged.program_name || merged.title || '';
    calc.vendor = merged.vendor || '';
    calc.cost   = (merged.cost_json || {}).per_unit || 0;
    calc.spiff  = (merged.payout_json || {}).amount || 0;
    calc.model  = normalModel((merged.payout_json || {}).model || merged.payout_type);
    calc.afterGoal = afterGoal(merged);
    calc.target = (merged.target_json || {}).units || 0;
    calc.window = { start: merged.start_date || '', end: merged.end_date || '' };

    var mj = merged.match_json || {};
    calc.product = productFromMatch(mj);
    calc.alsoBrands = Array.isArray(mj.also_brands) ? mj.also_brands.filter(Boolean).slice() : [];
    /* What is stored is kept, even an older free-typed category Dutchie does not use: the
       picker shows it flagged rather than dropping it, so opening a program never changes it. */
    calc.categories = String(mj.category || '').trim()
      ? [String(mj.category).trim()].concat(Array.isArray(mj.also_categories) ? mj.also_categories.filter(Boolean) : [])
      : [];

    var base = merged.baseline_json || {};
    /* The registry is preferred, but the PROGRAM knows which stores it ran in. When GX Core's
       store call has failed, falling back to that is the difference between editing the program
       and staring at an empty table — and it is the same list the program was saved with. */
    var reg = state.stores.length
      ? state.stores
      : (merged.stores_json || []).map(function (id) { return { store_id: id, display_name: storeName(id) }; });
    var mTgt = merged.target_json || {};
    calc.stores = reg.map(function (st) {
      var b = (base.by_store || {})[st.store_id];
      /* The SAVED per-BT goal comes back as a pin. Re-deriving it from the target would quietly
         discard whatever tuning was done last time — the store rows would look right and be
         different numbers from the ones the vendor was shown. */
      var tgtPerBt = (mTgt.per_bt || {})[st.store_id];
      return {
        store_id: st.store_id, name: st.display_name || st.store_id,
        baseline: b || 0,
        bts: btsForStore(st.store_id, mTgt, base),
        perBtSet: tgtPerBt ? Number(tgtPerBt) : null
      };
    });
    restorePins(mTgt);

    $('#cName').value = calc.name;
    $('#cCost').value = calc.cost;
    $('#cSpiff').value = calc.spiff;
    $('#cTarget').value = calc.target;
    $$('#cModel button').forEach(function (x) {
      x.classList.toggle('is-on', x.dataset.model === (calc.afterGoal ? 'per_unit_goal' : calc.model));
    });
    if (calcPicker) {
      calcPicker.setVendorSilently(calc.vendor);
      calcPicker.setChosen(calc.product);
    }
    renderAlso();
    renderCats();
    calc.locked = String(merged.status || '').toLowerCase() === 'closed';
    closeSignIn();                     // in case the program was opened from behind the dialog
    showTab('calculator');
    recalc(PULSE_ALL);
    renderProgramBar();
    applyCalcLock();
    applyStatusView();
    syncRecordMount();
    /* An open program saved with no cost (Tawny's Meraki draft, 2026-12-04, saved before the cost
       followed the brands and categories) prices itself on open. A real typed cost is left alone,
       and a closed program never moves (refreshAutoCost checks the lock). */
    setCostHint('');
    if (!(Number(calc.cost) > 0)) refreshAutoCost();
  }

  /* WHAT THE SAVE BUTTON SAYS, in one place. pullActuals' hint has to name this button, and it
     used to name "Save changes" — a label the button has never carried in either state. A
     correct pull therefore sat unsaved on screen pointing at a control that does not exist.

     SHORTENED for the program bar (2026-09-16): "Update this program" / "Save as program" were
     ~140px of a row that also holds four figures, and they pushed the actions onto a second line
     at 1440px. The distinction they carry — am I updating this record or forking a new one — is
     the reason the label varies at all, so it is kept; what is dropped is the part the bar now
     says better than the button ever did, which is WHICH program. */
  function saveBtnLabel() { return calc.editingId ? 'Update' : 'Save program'; }

  /* ── ONE RAIL CELL ────────────────────────────────────────────────────────────────────────
     `value` is trusted HTML so a figure can carry its own <small> denominator ("642 / 1,139");
     every caller builds it from numbers it has just formatted, never from a stored string. */
  function brail(label, value, sub, cls, frac) {
    return '<div class="sp-rail ' + (cls || '') + '">'
      + '<span class="sp-rail-l">' + esc(label) + '</span>'
      + '<span class="sp-rail-v">' + value + '</span>'
      + (frac == null ? ''
         : '<span class="sp-rail-bar"><i style="width:'
           + Math.max(0, Math.min(100, frac * 100)).toFixed(1) + '%"></i></span>')
      + (sub ? '<span class="sp-rail-s">' + esc(sub) + '</span>' : '')
      + '</div>';
  }

  /* ── THE PROGRAM BAR ──────────────────────────────────────────────────────────────────────
     Replaces three surfaces that each said part of what this screen is about: the four-card
     stat strip (what the deal is worth), the editing chip in the subnav (which program, and the
     way out of it), and the fold header. Between them they took 160px before the page said
     anything, and they disagreed about which program was on screen often enough that the chip
     existed to settle it.

     THE RAIL FOLLOWS THE STATUS, and that is the whole idea. A draft is being priced, so it
     shows what is being asked for. A running program is being watched, so it shows where it
     stands — the same four figures #pgStats used to repeat further down the page. A closed one
     is being read, so it shows what it paid, in the past tense. Same bar, same geometry, so the
     figures move but the screen does not.

     It still has to say WHICH program, or "Save as program" silently forks a duplicate off a
     record Tawny thought she was updating. */
  function renderProgramBar() {
    var btn = $('#calcSave');
    if (btn) btn.textContent = saveBtnLabel();

    var rail = $('#calcBarRail');
    if (!rail) return;
    var v = statusView();
    var editing = !!calc.editingId;
    var st = editing ? (v.status || 'draft') : '';
    var running = st === 'active';

    var pill = $('#calcBarPill'), nameEl = $('#calcBarName'), metaEl = $('#calcBarMeta');
    if (nameEl) nameEl.textContent =
      programLabel({ program_name: calc.name, vendor: calc.vendor })
      || (editing ? 'this program' : 'New program');
    if (pill) {
      pill.hidden = !editing;
      pill.textContent = st.toUpperCase();
      pill.className = 'sp-pbar-pill is-' + (st || 'draft');
    }
    if (metaEl) metaEl.innerHTML = barMeta(v, running);

    rail.innerHTML = running ? liveRail() : v.settled ? settledRail(v) : modelRail();

    /* ── THE ACTIONS ARE TOGGLED, NEVER REBUILT ─────────────────────────────────────────────
       Their handlers are bound once, at init, by id. Rewriting this row as innerHTML would drop
       every listener on the floor on each repaint — and this function runs on every save, every
       sign-in and every status change. */
    var stop = $('#calcStopEditing'), un = $('#calcUnlock'), ref = $('#pgRefresh'), rep = $('#calcReport');
    if (stop) stop.hidden = !editing;
    /* The button says what is still SHUT, not what the screen is. The featured product is
       editable without it now, so "Unlock to re-model" over a live product field read as a
       contradiction — you were already editing the thing it claimed to be guarding. */
    if (un) un.hidden = !calc.locked;
    if (ref) ref.hidden = !running;
    /* The close-out is the ONLY thing you do to a settled program, so it earns the bar. It is
       not a second report generator — it lands on Reports with this program already picked. */
    if (rep) rep.hidden = !v.settled;
  }

  /* The meta line: window, where in it we are, and what the numbers beside it are made of.
     On a running program this is where #pgNote's "hourly figures as of 2:09 PM" and its
     "5 of 6 stores have come back" ended up — they are facts about whether the rail can be
     trusted, so they belong next to the rail rather than a section lower down. */
  function barMeta(v, running) {
    var bits = [];
    var win = calc.window && calc.window.start
      ? prettyDay(calc.window.start) + ' → ' + prettyDay(calc.window.end || '?')
      : (calc.editingId ? 'no dates set' : '');

    if (running && v.rec) {
      var d = dayOfWindow(v.rec.start_date, v.rec.end_date);
      if (d) bits.push('Day ' + d.day + ' of ' + d.days);
    }
    if (win) bits.push(win);

    if (running && pgRun && pgRun.tot) {
      if (pgRun.cachedAt) bits.push('saved figures from ' + String(pgRun.cachedAt).slice(0, 10));
      else if (pgRun.hourlyAt) bits.push('hourly figures as of ' + clockLabel(pgRun.hourlyAt));
      bits.push(pgRun.tot.back + ' of ' + pgRun.stores.length + ' stores reporting');
    } else if (v.settled && v.rec) {
      if (v.rec.end_date) bits.push('closed ' + prettyDay(v.rec.end_date));
      if (v.snap && v.snap.at) bits.push('measured ' + String(v.snap.at).slice(0, 10));
    } else if (!calc.editingId) {
      bits.push('nothing saved yet');
    } else {
      var start = v.rec && v.rec.start_date;
      if (start && start > today()) {
        var away = daysBetween(today(), start);
        bits.push(away === 1 ? 'starts tomorrow' : 'starts in ' + away + ' days');
      }
      if (calc.product && calc.product.label) bits.push(calc.product.label);
      (calc.alsoBrands || []).forEach(function (b) { bits.push('all ' + b); });
      if ((calc.categories || []).length) bits.push('only ' + calc.categories.join(', '));
    }

    var m = calcModel();
    if (!running && !v.settled) {
      bits.push(calc.model === 'per_unit' ? money(calc.spiff) + ' per unit' + (calc.afterGoal ? ' at goal' : '') : money(calc.spiff) + ' flat');
      bits.push(m.plan.length + ' stores, ' + m.bts + ' budtenders');
    }
    return bits.map(esc).join(' &middot; ');
  }

  /* Draft / unsaved: what is being ASKED FOR. The same four figures the card strip showed, and
     the same gate — an ask is a target above last month, not a target above zero, or a fresh
     model announces "Their return −100%" on a screen that gets turned around to face a brand. */
  function modelRail() {
    var m = calcModel();
    var hasBase = m.baseUnits > 0;
    var hasAsk = hasBase && (Number(calc.target) || 0) > m.baseUnits;
    return brail('They fund', hasAsk ? money(m.invest) : '—',
                 !hasAsk ? (hasBase ? 'set a target above last month' : 'pick a product first')
                   : calc.model === 'per_unit'
                     ? money(calc.spiff) + ' on each of ' + m.goalUnits.toLocaleString() + ' units'
                     : 'only if all ' + m.bts + ' reach their target', '')
      + brail('Revenue up', hasAsk ? money(m.revInc) : '—',
              hasAsk ? money(m.baseRev) + ' → ' + money(m.targetRev)
                : hasBase ? 'needs a target above last month' : 'needs last month and a target', '')
      + brail('Their return', hasAsk && m.invest ? pctWhole(m.roiPct) : '—',
              hasAsk ? money(m.roi) + ' net of the bounty' : 'once there is an ask to price',
              !hasAsk ? '' : m.roi < 0 ? 'is-neg' : 'is-hero')
      /* Unit lift needs an ASK, not just a base — the same rule as the three beside it, which it
         was left out of once. A product pulled with no target yet leaves the model's target at 0,
         so this read −100.0% over last month under a headline of −1,000: the app telling a brand
         their product had stopped selling outright, when nothing had been asked for yet.
         The two "not yet" captions say DIFFERENT things on purpose — one wants a product, the
         other wants a target, and they are different actions for the person reading it. */
      + brail('Unit lift', hasAsk ? (m.unitInc > 0 ? '+' : '') + m.unitInc.toLocaleString() : '—',
              hasAsk ? pct(m.growth) + ' over last month'
                : hasBase ? 'set a target above last month to see the lift'
                  : 'pick a product to pull last month', '');
  }

  /* Running: WHERE IT STANDS. Fed from the totals paintProgress has already computed, rather
     than recomputing them here — two answers to "how many units" is how a vendor gets billed the
     wrong one. Empty until the first paint, which is the honest state: nothing has been measured
     yet this session. */
  function liveRail() {
    var t = pgRun && pgRun.tot;
    if (!t) {
      return brail('Units sold', '—', 'pulling from Dutchie', '')
        + brail('At target', '—', '', '')
        + brail('Earned', '—', '', '')
        + brail('Pace', '—', '', '');
    }
    /* PER-UNIT PAYS ON VOLUME, so the flat program's figures are not merely unhelpful for it —
       they are wrong. "Earned so far" as hit × rate reads $0 for a program that owes real money,
       and "at their target" counts against a threshold that does not exist: a per-unit SPIFF has
       no individual goal, so everyone who sold anything has earned. Portland Heights, 2026-09-02:
       $0.75 a unit across 242 units, where this strip would have shown $0 and 0 of 38.
       Each caption states the arithmetic that produced the figure beside it, so a number on a
       screen that gets turned around to face a brand can be checked by hand. */
    return brail('Units sold',
                 t.units.toLocaleString() + (t.target ? ' <small>/ ' + t.target.toLocaleString() + '</small>' : ''),
                 '', '', t.target ? t.units / t.target : null)
      + (t.perUnit
          ? brail('Earning', t.sellers.toLocaleString(),
                  money(t.rate) + ' per unit sold, from the first one', '')
          : brail('At target', t.hit + ' <small>/ ' + t.btsAll + '</small>',
                  'budtenders at their target', '', t.btsAll ? t.hit / t.btsAll : null))
      + brail('Earned', money(t.earned),
              t.afterGoal ? 'so far, ' + (t.unitsAtGoal || 0).toLocaleString() + ' units × ' + money(t.rate)
                + ' from budtenders at their goal'
              : t.perUnit ? 'so far, ' + t.units.toLocaleString() + ' × ' + money(t.rate)
                : t.committed ? 'of ' + money(t.committed) + ' if everyone lands it' : '', 'is-pos')
      + paceRail(t);
  }

  /* ── PACE ─────────────────────────────────────────────────────────────────────────────────
     New with the redesign (Sky, 2026-09-16: yes). Derived, not stored, and from nothing the
     screen did not already have: how far through the window we are, against how much of the
     target has sold. A program 9 days into 14 that has sold 56% of its units is behind.

     IT IS A JUDGMENT THE APP MAKES OUT LOUD, so it is bounded by what it can actually know:
       • no window or no target → no pace. There is nothing to be ahead OF.
       • before the window opens → no pace, rather than "0% of the way in, 100% behind".
       • after it closes → measured against the whole window, which is just the final result.
       • a PARTIAL pull is still paced, but the sub-line says so — the shortfall it reports may
         be a store that has not come back rather than units nobody sold. Silently pacing an
         undercount is how a vendor gets told a program missed.
     The expected figure is prorated by DAY, inclusive on both ends, the same arithmetic the
     status roll uses for "is this program still running". */
  function paceRail(t) {
    if (!t.days || !t.target) return brail('Pace', '—', 'needs a window and a target', '');
    var expected = t.target * (t.day / t.days);
    if (!expected) return brail('Pace', '—', 'has not started', '');
    var off = t.units - expected;
    var rel = off / expected;
    var short = Math.round(Math.abs(off));
    var sub = short === 0 ? 'exactly on pace'
      : (off > 0 ? 'ahead by ' : 'behind by ') + short.toLocaleString() + ' units';
    if (t.missing > 0) sub += ' — ' + t.missing + ' store' + (t.missing === 1 ? '' : 's') + ' not in yet';
    return brail('Pace', (rel > 0 ? '+' : rel < 0 ? '−' : '') + Math.abs(Math.round(rel * 100)) + '%',
                 sub, rel < -0.02 ? 'is-neg' : rel > 0.02 ? 'is-hero' : '');
  }

  /* Closed: what it PAID, in the past tense, off actual_json. Same four questions as the model
     rail answers in the future tense, which is why the labels rhyme. */
  function settledRail(v) {
    var rec = v.rec || {}, act = rec.actual_json || {};
    var sUnits = Number(act.units_sold) || 0;
    var sInv   = Number(act.investment) || 0;
    var sRoi   = Number(act.roi) || 0;
    var sRate  = Number(act.spiff_amount) || 0;
    var sBase  = Number((rec.baseline_json || {}).units) || 0;
    var sGross = sRoi + sInv;                       // what the extra units earned, before the bounty
    var sLift  = sUnits - sBase;
    var sPer   = normalModel((rec.payout_json || {}).model || rec.payout_type) === 'per_unit';
    if (!sUnits) {
      return brail('They funded', '—', 'not measured yet', '')
        + brail('Revenue it earned', '—', '', '')
        + brail('Their return', '—', '', '')
        + brail('Unit lift', '—', '', '');
    }
    return brail('They funded', money(sInv),
                 afterGoal(rec) ? money(sRate) + ' a unit to ' + (act.bts_hit || 0) + ' budtenders at goal'
                 : sPer ? money(sRate) + ' on each of ' + sUnits.toLocaleString() + ' units'
                      : (act.bts_hit || 0) + ' budtenders at ' + money(sRate), '')
      + brail('Revenue it earned', money(sGross),
              sBase ? sLift.toLocaleString() + ' units over last month' : 'against last month', '')
      + brail('Their return', sInv ? pctWhole(Number(act.roi_pct) || 0) : '—',
              money(sRoi) + ' net of the bounty', sRoi < 0 ? 'is-neg' : 'is-hero')
      + brail('Unit lift', (sLift > 0 ? '+' : '') + sLift.toLocaleString(),
              sBase ? pct(sBase ? sLift / sBase : 0) + ' over last month' : 'no last-month figure', '');
  }

  /* Inclusive on both ends, like every other window question in this app — a program ending on
     the 30th is still running on the 30th. Returns null when there is no window to be inside. */
  function dayOfWindow(start, end) {
    if (!start || !end) return null;
    var days = daysBetween(start, end) + 1;
    if (days <= 0) return null;
    var day = Math.min(days, Math.max(1, daysBetween(start, today()) + 1));
    return { day: day, days: days };
  }

  /* Whole days from a to b, both TEXT yyyy-mm-dd. Parsed as UTC noon so a DST boundary inside
     the window cannot round the difference to a day either way — the dates are calendar days in
     Los Angeles and this is arithmetic on them, not on instants. */
  function daysBetween(a, b) {
    if (!a || !b) return 0;
    var ms = Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10), 12);
    var ns = Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10), 12);
    return Math.round((ns - ms) / 86400000);
  }

  /* Bound ONCE. renderProgramBar only toggles [hidden] on these, so the listeners outlive every
     repaint — the reason the buttons are static markup rather than part of the bar's innerHTML. */
  function wireProgramBar() {
    var stop = $('#calcStopEditing');
    if (stop) stop.addEventListener('click', function () {
      calc.editingId = null; calc.window = null; calc.locked = false;
      renderProgramBar();
      applyCalcLock();
      syncRecordMount();               // nothing is being edited — take the section away
      applyStatusView();               // …and put the screen back to a blank model
    });
    var un = $('#calcUnlock');
    if (un) un.addEventListener('click', function () {
      /* Named, not a shrug. The program was reported to the vendor against these numbers, and
         whoever unlocks it should be reading that sentence before the controls come alive. */
      if (!confirm('This program is closed. Its goals were reported to the brand and paid '
                 + 'against.\n\nUnlock and re-model it anyway?')) return;
      calc.locked = false;
      renderProgramBar();
      applyCalcLock();
    });
    var rep = $('#calcReport');
    if (rep) rep.addEventListener('click', function () {
      if (!calc.editingId) return;
      showTab('reports');
      var sel = $('#repProgram');
      if (sel) { sel.value = calc.editingId; sel.dispatchEvent(new Event('change')); }
    });

    /* ── THE ACTUALS STRIP'S TWO ACTIONS ────────────────────────────────────────────────────
       Static markup like the rest of the bar's buttons, so these bind once. They read the open
       program at CLICK time rather than closing over one — renderActuals repaints the strip on
       every status change, and a handler holding the program it was built with would act on a
       record that is no longer on screen. */
    function openProgramNow() {
      return calc.editingId
        ? (state.programs || []).filter(function (x) { return x.program_id === calc.editingId; })[0]
        : null;
    }
    var pull = $('#actPull');
    if (pull) pull.addEventListener('click', function () {
      var p = openProgramNow();
      if (p) pullActuals(p, pull);
    });

    /* ONE DELIBERATE CLICK, and a confirm on a CLOSED program only. A draft or a running
       program's actuals have not been reported to anybody, so guarding those would be a dialog
       that teaches people to dismiss dialogs. A closed one has been paid and invoiced. */
    var un2 = $('#actUnlock');
    if (un2) un2.addEventListener('click', function () {
      var p = openProgramNow();
      if (!p) return;
      var closed = String(p.status || '').toLowerCase() === 'closed';
      if (closed && !confirm('Correct the actuals on ' + (programLabel(p) || 'this program') + ' by hand?\n\n'
            + 'It closed on ' + prettyDay(p.end_date) + '. These are the figures the brand was '
            + 'sent and the budtenders were paid against.\n\n'
            + 'Pull live from Dutchie re-measures them instead, without typing.')) return;
      calc.actualsOpenFor = p.program_id;
      renderActuals(p);
      var first = $(REC.act + ' .sp-act input');
      if (first) first.focus();
    });
  }

  /* ── A CLOSED PROGRAM OPENS READ-ONLY ─────────────────────────────────────────────────────
     A closed program has been measured, reported to the vendor and paid. Its model is history,
     and the Calculator is a live thing — every keystroke re-derives the plan, and until v1.334
     every save wrote the whole model back whether or not anyone had touched it.

     That is the shape of the bug this app has already paid for twice: the save running its own
     rounding separate from the table's, and the per-store headcount being guessed back from two
     already-rounded numbers. Both wrote plausible wrong goals into settled programs, silently.
     The narrow fix was to stop saving what did not change. This is the wide one — don't put a
     settled program's goals behind live controls in the first place.

     NOT a refusal. Sky, 2026-09-01: a genuinely wrong closed record has to be fixable somewhere
     other than the sheet. So it is a door with a name on it — the button says what the program
     is, and unlocking is a deliberate act rather than the default state of the screen.

     ── AND ONE FIELD IS OUTSIDE THE LOCK: the featured product (Sky, 2026-09-02).
     What the lock protects is the money that was promised — the spiff, the target, the per-store
     goals, the headcount they were divided by. WHICH products those were measured against is a
     different kind of fact. Fifteen of the twenty-six live programs carry a filter seeded from
     Tawny's prose that matches nothing in Dutchie ("Cannabanoid", "All Disposables", a
     three-category list), so they measure zero units against a record that says 649. Correcting
     one does not change what the vendor agreed to; it changes what the app compares against it.

     It was behind the lock until now, and the cost of that was not theoretical: the unlock is a
     native confirm(), which freezes the page to anything but a human hand — so fixing all
     fifteen meant fifteen interruptions to authorize an edit that never touched a goal. The
     narrow door is both safer and less work than the wide one.

     Two guarantees make this hold, and neither is the disabled attribute:
       - picking a product while locked does NOT rewrite Cost per unit or re-run the plan, so
         nothing downstream of the filter moves (see onProduct);
       - the save is narrowed to match_json in saveCalcProgram, so even if some future control
         slips out of CALC_MODEL_CONTROLS, a locked save cannot carry it. */
  var CALC_MODEL_CONTROLS = ['#cName', '#cVendor', '#cCost', '#cSpiff',
                             '#cTarget', '#cGrowth', '#cGoalRange'];

  function applyCalcLock() {
    var on = !!calc.locked;
    CALC_MODEL_CONTROLS.forEach(function (sel) {
      var el = $(sel);
      if (el) { el.disabled = on; el.classList.toggle('is-locked', on); }
    });
    $$('#cModel button').forEach(function (b) { b.disabled = on; });
    /* The per-store table is innerHTML-replaced on every recalc, so its inputs are locked HERE
       rather than at render — one place that runs after every repaint, instead of a flag every
       future edit to that table would have to remember. */
    $$('#calcTable input, #calcTable button').forEach(function (el) {
      el.disabled = on; el.classList.toggle('is-locked', on);
    });
    /* NOT locked — it clears the featured product, which is the field that stays editable. */
    var clear = $('#cProductClear');
    if (clear) clear.disabled = false;
    /* Save stays LIVE on a closed program, because the product filter above it is live and an
       edit you cannot save is worse than one you cannot make. What it is allowed to carry is
       narrowed at the source instead — saveCalcProgram drops everything but match_json. */
    var save = $('#calcSave');
    if (save) {
      save.disabled = false;
      save.title = on ? 'Closed — only the featured product can be changed' : '';
    }
    var panel = $('#panel-calculator');
    if (panel) panel.classList.toggle('is-locked', on);
  }

  /* ── THE PAGE FOLLOWS THE PROGRAM'S STATUS ────────────────────────────────────────────────
     A program should look like what it IS. Draft and active are questions — what should we ask
     for, how is it going. Closed is an answer, and an answer does not need a screenful of locked
     controls above it.

     CLOSED (or a draft whose window has passed, once it has been measured):
       the model folds away, and the frozen per-budtender grid takes the page.
     DRAFT / ACTIVE:
       today's layout, untouched. The model is the point and the results are still moving.

     The grid is read from the program's OWN row, not re-measured — six stores of Dutchie calls at
     ~9s each is why this could never live on the record before. */
  function statusView() {
    var rec = calc.editingId
      ? (state.programs || []).filter(function (x) { return x.program_id === calc.editingId; })[0]
      : null;
    var st = String((rec && rec.status) || '').toLowerCase();
    var snap = rec && rec.progress_json;
    /* Settled means "finished AND measured". A closed program with no snapshot yet still shows the
       model — folding it away to reveal an empty space would be worse than not folding at all. */
    var has = !!(snap && snap.stores && snap.stores.length);
    /* ── FINISHED BUT NEVER MEASURED IS ITS OWN STATE ────────────────────────────────────────
       Mirrors the engine's snapshotReasonFor_: a CLOSED program, or a DRAFT whose window has
       passed, is something that can be measured. Held apart from `snap` because the Re-measure
       button used to live inside the measured grid, so a program with no measurement had no way
       to get one — the section was hidden, and the only control that could fill it was inside the
       section. Sky, 2026-09-09: "the what sold / re-measure section is not showing in the Hapy
       Kitchen program." An active program is excluded: it has the LIVE grid instead. */
    var end = (rec && rec.end_date) || '';
    var canMeasure = !!rec && !has
      && (st === 'closed' || (st === 'draft' && end && end < today()));
    return { rec: rec, status: st, snap: has ? snap : null,
             /* Why it cannot be measured matters more than that it cannot: a missing window is a
                thing to go and fix, and is the only reason the engine refuses outright. */
             canMeasure: canMeasure,
             noWindow: canMeasure && !(rec.start_date && rec.end_date),
             noStores: canMeasure && !((rec.stores_json || []).length),
             settled: !!(st === 'closed' && has) };
  }

  /* ── THE STATUS DECIDES THE ORDER ─────────────────────────────────────────────────────────
     Every section sat in the same sequence whatever the program was doing, so a running program
     opened on a page and a half of settled decisions and a closed one opened on a screenful of
     locked controls. Three orders, one rule: the thing you came to the page FOR goes first, and
     everything else collapses to a line that still states its facts.

     REORDERED, NOT DUPLICATED. There is only ever one of each section — a second "what sold" that
     happened to be higher up would be a second answer. appendChild MOVES a node, so this is a
     reorder and not a rebuild: the per-store table keeps its focus, the goal slider keeps a drag
     in progress, and not one listener is dropped. */
  var STAGE = { draft:   ['calcModelFold', 'calcLive', 'calcActuals', 'calcResults', 'calcRecordFold', 'calcMarketingFold', 'calcPostmortemFold'],
                running: ['calcLive', 'calcModelFold', 'calcActuals', 'calcResults', 'calcRecordFold', 'calcMarketingFold', 'calcPostmortemFold'],
                settled: ['calcActuals', 'calcResults', 'calcLive', 'calcModelFold', 'calcRecordFold', 'calcMarketingFold', 'calcPostmortemFold'] };

  function stageSections(which) {
    var panel = $('#panel-calculator');
    if (!panel) return;
    (STAGE[which] || STAGE.draft).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) panel.appendChild(el);
    });
  }

  /* ── WHAT THE COLLAPSED DEAL SAYS ─────────────────────────────────────────────────────────
     Every term that was negotiated, in one line: the product, what we pay for it, what a
     budtender earns, the target and the growth it represents, and how many people are chasing it.
     A fold that hides facts is worse than no fold — this is what makes closing it free.
     Read off the SAVED record where there is one, so a collapsed deal states what the program is
     rather than what the live controls currently hold. */
  function dealLine(v) {
    var rec = v.rec;
    var m = calcModel();
    var bits = [];
    var prod = calc.product && calc.product.label;
    if (prod) bits.push(prod);
    if (Number(calc.cost)) bits.push(money(calc.cost) + '/unit');
    bits.push(calc.model === 'per_unit' ? money(calc.spiff) + ' per unit' + (calc.afterGoal ? ' at goal' : '') : money(calc.spiff) + ' flat');
    var target = (rec && (rec.target_json || {}).units) || Number(calc.target) || 0;
    if (target) {
      bits.push('target ' + target.toLocaleString()
        + (m.baseUnits ? ' (' + pct(m.growth) + ')' : ''));
    }
    bits.push(m.plan.length + ' stores, ' + m.bts + ' budtenders');
    return bits.join(' · ');
  }

  /* ── WHAT THE COLLAPSED RECORD SAYS ───────────────────────────────────────────────────────
     Status, window, and what has happened to the measurement — the three things you would open
     it to check. `needsRep` rides along as a DOT rather than the three-line gold notice it gets
     on a draft: on a program you are not currently setting up it is a fact, not a task, and a
     panel for it pushed the work down the page on every repaint. */
  function renderRecordSummary(p) {
    var sum = $('#calcRecordSummary'), dot = $('#calcRecordDot');
    if (!sum) return;
    if (!p) { sum.textContent = ''; if (dot) dot.hidden = true; return; }
    var st = String(p.status || 'draft').toLowerCase();
    var bits = [st.charAt(0).toUpperCase() + st.slice(1)];
    if (p.start_date && p.end_date) bits.push(prettyDay(p.start_date) + ' → ' + prettyDay(p.end_date));
    else bits.push('no window set');
    var a = p.actual_json || {};
    if (a.units_sold != null) bits.push('actuals recorded');
    else if (st === 'closed') bits.push('not yet recorded');
    else if (st === 'active') bits.push('actuals record themselves when it closes');
    else bits.push('nothing measured yet');
    sum.textContent = bits.join(' · ');
    if (dot) {
      var needs = needsRep(p);
      dot.hidden = !needs;
      dot.textContent = needs ? 'no brand rep on ' + (p.vendor || 'this brand') : '';
    }
  }

  function applyStatusView() {
    var v = statusView();
    var fold = $('#calcModelFold'), results = $('#calcResults');
    if (!fold || !results) return;

    var runningNow = v.status === 'active';
    var draft = !runningNow && !v.settled;
    stageSections(v.settled ? 'settled' : runningNow ? 'running' : 'draft');

    /* Only ever set open/closed from the STATUS on load — never on every repaint, or expanding the
       model on a closed program would slam shut on the next keystroke. renderProgramBar calls
       this once per program.
       OPEN ONLY ON A DRAFT NOW. A running program's model is as agreed as a closed one's — the
       deal was struck before it started — and it is not what anybody opened the screen to read. */
    fold.open = draft;
    var t = $('#calcFoldTitle'), n = $('#calcFoldNote'), cta = $('#calcFoldCta');
    if (t) t.textContent = v.settled ? 'The deal, as agreed' : 'The deal';
    /* Collapsed, it has to STATE the deal rather than label a drawer. "product, cost, payout, goal
       and the per-store table" is a table of contents; what a reader wants without opening it is
       the terms themselves. */
    if (n) n.textContent = draft ? 'what was agreed with the brand' : dealLine(v);
    if (cta) {
      cta.hidden = draft;
      cta.textContent = v.settled ? 'View' : 'Edit model';
      cta.classList.toggle('is-locked', !!v.settled);
    }

    /* ── LIVE WHILE IT RUNS, FROZEN ONCE IT IS DONE ────────────────────────────────────────
       Two grids, never both. The frozen one is read off the program's own row and needs no
       Dutchie call; the live one pulls, which is why it is started here rather than on every
       repaint — see the guard. A DRAFT gets neither: it has not started, so there is nothing
       to measure and a grid of zeros would read as "nobody sold anything".

       This is the trigger that used to live in showTab. It moved because the question is about
       the PROGRAM, not about which tab you are on — and once Progress stopped being a tab there
       was no tab to hang it off. */
    var live = $('#calcLive');
    var running = v.status === 'active';
    if (live) {
      live.hidden = !running;
      /* ONLY ONCE PER PROGRAM. applyStatusView runs on every save, sign-in and repaint, and a
         pull is six stores at ~9s — restarting it on each would keep the grid permanently
         mid-pull and hammer Dutchie for numbers already on screen. */
      if (running && (!pgRun || pgRun.id !== v.rec.program_id)) loadProgress();
    }

    /* ── THE ACTUALS STRIP ────────────────────────────────────────────────────────────────────
       It is the first thing on a closed program and nowhere on a draft. A running program keeps
       it hidden too: its actuals record themselves when it closes (recordMeasuredActuals_), so a
       strip of blanks halfway through a program would read as a measurement that failed rather
       than one that has not happened yet — the same distinction the unmeasured grid makes. */
    var actWrap = $('#calcActuals');
    if (actWrap) {
      var showAct = !!(v.rec && (v.settled || v.canMeasure
                                 || (v.rec.actual_json && v.rec.actual_json.units_sold != null)));
      actWrap.hidden = !showAct;
      if (showAct) renderActuals(v.rec); else clearActuals();
    }

    /* The section shows for a program that HAS been measured, and for one that can be but has
       not — those are the two cases where "What sold" is a question worth putting on screen. */
    if (!v.snap) {
      results.hidden = !v.canMeasure;
      if (v.canMeasure) renderUnmeasured(v);
      return;
    }
    results.hidden = false;
    renderFrozen(v.rec, v.snap);
  }

  /* ── NOTHING MEASURED YET ──────────────────────────────────────────────────────────────────
     The empty half of renderFrozen, and the only place the first measurement can be started
     from. Same three slots so the section does not change shape when it fills. */
  function renderUnmeasured(v) {
    var rec = v.rec;
    var title = $('#resTitle'), note = $('#resNote'), stamp = $('#resStamp'), grid = $('#resGrid');
    if (title) title.textContent = 'What sold';
    /* NOT "0 units". Nothing has been asked, which is a different claim from nothing having been
       sold — the same distinction the reference pull and the orphan guard both turn on. */
    /* `unmeasurable` is set by the engine only after the sweep has actually TRIED this program and
       been refused, and it clears itself the moment the filter changes — so it never says this
       about a program nobody has attempted yet. Twelve closed programs carry prose filters from
       the 2026-08-30 seed — a product list reading "Carts, Aio’s and 2g Dabs", a category of
       "Extracts" — and match nothing in Dutchie. The decision was to leave them rather than
       reverse-engineer each one, so the screen has to say so instead of implying a measurement is
       pending.

       NOTE THE TYPOGRAPHIC APOSTROPHE above, and keep it. snapshot_test.js reads the phrasings out
       of this function by scanning for single-quoted runs, so a straight apostrophe anywhere in
       here — comment or string — swallows the code between it and the next one and fails a test
       that has nothing to do with what you changed. */
    var stuck = rec.unmeasurable;
    if (note) note.textContent = v.noWindow
      ? 'no window set — this program has no dates to measure over'
      : v.noStores ? 'no stores on this program — nothing to measure'
      : stuck
        ? 'cannot be measured — the Dutchie filter on this program matches nothing, so a pull '
          + 'comes back empty against a record that says otherwise, and is refused. Correct the '
          + 'filter above to make it measurable.'
        : 'not measured yet — nothing has been pulled from Dutchie for this window';
    if (grid) grid.innerHTML = '';
    if (!stamp) return;
    /* Blocked for a real reason gets no button: pressing it would fail server-side anyway
       (snapshotStore_ refuses a program with no window), and an offer that cannot work is worse
       than none. A known refusal is the same case — pressing it spends a minute on six stores and
       ends in the refusal the engine already recorded. */
    if (v.noWindow || v.noStores || stuck || !canEdit()) { stamp.textContent = ''; return; }
    stamp.innerHTML = esc(prettyDay(rec.start_date)) + ' → ' + esc(prettyDay(rec.end_date))
      + ' · <button type="button" class="sp-remeasure" id="resMeasure">Measure now</button>';
    var mb = $('#resMeasure');
    if (mb) mb.addEventListener('click', function () { remeasure(rec, mb); });
  }

  /* The frozen grid. Same shape as Progress, and deliberately so — it is the same information,
     just no longer moving. */
  function renderFrozen(rec, snap) {
    /* A per-unit-after-goal program counts earners like flat: only those at their goal earned. */
    var perUnit = snap.model === 'per_unit' && !(snap.after_goal || afterGoal(rec));
    var rate = Number(snap.rate) || 0;

    var title = $('#resTitle'), note = $('#resNote'), stamp = $('#resStamp');
    if (title) title.textContent = 'What sold';
    if (note) note.textContent = snap.units.toLocaleString() + ' units · ' + snap.earners
      + ' budtender' + (snap.earners === 1 ? '' : 's') + ' earning · ' + money(snap.earned)
      + (snap.model === 'per_unit'
          ? ' at ' + money(rate) + ' a unit' + (perUnit ? '' : ', once at goal')
          : ' at ' + money(rate) + ' each');
    if (stamp) {
      /* WHEN it was measured, always. These numbers are frozen, and a reader has to be able to
         tell a settled figure from a stale one without opening anything. */
      stamp.innerHTML = 'measured ' + esc(String(snap.at || '').slice(0, 10))
        + ((snap.partial && snap.partial.length)
            ? ' · <span style="color:var(--gx-red)">missing '
              + esc(snap.partial.map(storeName).join(', ')) + ' — these totals undercount</span>'
            : '')
        + (canEdit() ? ' · <button type="button" class="sp-remeasure" id="resRemeasure">Re-measure</button>' : '');
      var rm = $('#resRemeasure');
      if (rm) rm.addEventListener('click', function () { remeasure(rec, rm); });
    }

    var grid = $('#resGrid');
    if (!grid) return;
    grid.innerHTML = (snap.stores || []).map(function (st) {
      /* Everyone rostered at the store, sellers first, then the people at zero — the same
         DISPLAY ONLY rule the live grid uses, see withRoster. Added here at render from the
         CURRENT roster and never written back into the frozen snapshot, so a closed program's
         recorded units, earnings and vendor report are untouched — only this card grows more
         rows. Sky, 2026-09-19: a closed BeGOAT store card listed 5 of the 6 budtenders it was
         sold against; the sixth, who sold nothing, was simply absent from the card. */
      var withZeros = withRoster(st.store_id, st);
      var earners = (st.rows || []).filter(function (e) { return perUnit ? e.units > 0 : e.hit; }).length;
      var rows = withZeros.map(function (e) {
        var earned = Number(e.earned) || 0;
        return '<div class="sp-bt' + (earned > 0 ? ' is-hit' : '') + '">'
          /* The legal name stays reachable in the tooltip — Tawny reconciles against Dutchie
             exports, which only ever say "Andrew Phillips". */
          + '<span class="sp-bt-av">' + esc(initials(personName(e))) + '</span>'
          + '<span class="sp-bt-n" title="' + esc(e.name) + '">' + esc(personName(e)) + '</span>'
          + (earned > 0 ? '<span class="sp-bt-d is-earn">' + money(earned) + '</span>' : '')
          + '<span class="sp-bt-u">' + (Number(e.units) || 0).toLocaleString() + '</span></div>';
      }).join('') || '<div class="sp-bt"><span class="sp-bt-n">No matching sales</span></div>';

      var owed = (st.rows || []).reduce(function (n2, e) { return n2 + (Number(e.earned) || 0); }, 0);
      return '<div class="sp-pgcard" style="--dot:' + esc(storeColor(st.store_id)) + '">'
        + '<div class="sp-pgcard-h"><div class="sp-pgcard-t"><span class="sp-dot"></span>'
        +   '<b>' + esc(storeName(st.store_id)) + '</b>'
        +   '<span class="sp-pgcard-u">' + (Number(st.units) || 0).toLocaleString() + ' units</span></div>'
        + '<div class="sp-pgcard-f"><span class="done">' + earners + ' of '
        +   withZeros.length + ' earning</span><span>' + money(owed) + '</span></div></div>'
        + '<div class="sp-pgcard-b">' + rows + '</div></div>';
    }).join('');
  }

  /* BREAK GLASS. Sky, 2026-09-02: "we probably need a way to break glass to re-measure, but I
     don't think that would be the norm." So it is one button, it names what it is about to do,
     and it is never automatic — a settled record must not change quietly under a vendor invoice. */
  async function remeasure(rec, btn) {
    if (!rec) return;
    /* THE WARNING IS ABOUT REPLACING NUMBERS, so a FIRST measurement must not carry it. There is
       nothing on the record to overwrite and nothing has gone to a vendor from it, and a dialog
       warning about both is a reason not to press the only button that can fill the section. */
    var replacing = !!(rec.progress_json && rec.progress_json.stores
                       && rec.progress_json.stores.length);
    if (!confirm(replacing
          ? 'Re-measure ' + (programLabel(rec) || 'this program') + '?\n\n'
            + 'It closed on ' + prettyDay(rec.end_date) + ' and these numbers were reported to '
            + 'the brand. Re-measuring replaces them with what Dutchie says today.'
          : 'Measure ' + (programLabel(rec) || 'this program') + '?\n\n'
            + 'Nothing has been measured for it yet, so this replaces nothing. It reads '
            + prettyDay(rec.start_date) + ' → ' + prettyDay(rec.end_date) + ' from Dutchie, one '
            + 'store at a time — about a minute.')) return;
    var was = btn.textContent;
    btn.disabled = true; btn.textContent = 'Measuring…';
    try {
      /* ── THE PLAN IS NOT THE WORK ────────────────────────────────────────────────────────────
         This asked snapshotProgress for the whole program — no `store` — and treated the reply as
         a result. Called that way the route MEASURES NOTHING: it returns the list of
         program/store pairs still to do, and says so in its own response
         ("Call snapshotProgress with program= and store= for each pair"), because six stores at
         ~9s is ~54s against a 60s /exec ceiling and the first cut of it died at 60.15s.

         So the button read ok:true off a plan, reloaded, repainted an unchanged record and
         reported success. Re-measure has never measured anything. Sky found it on Hapy Kitchen
         Feb 16, 2026-09-09: "i click re-measure and it's returning no results" — a program with
         no cached snapshot at all, so there was nothing already on screen to mask it.

         `max: 1` went with it: this route never reads `max`. That belongs to snapshotPending_,
         which is the trigger's path, not this one.

         The stores come from the record rather than from a plan call. A break-glass re-measure
         means all of them by definition, which is the whole of what `force` was asking the plan
         for, and each per-store call re-checks the window server-side anyway. */
      var stores = (rec.stores_json || []).slice();
      if (!stores.length) throw new Error('this program has no stores');

      /* TWO LANES AND A BACKOFF, as the actuals pull uses, and for the same reason: six of these
         in flight at once is what makes stores refuse. Each call writes its own store's slice and
         snapshotStore_ replaces that store rather than appending, so a retry is safe and the
         sweep is resumable. */
      var missing = stores, got = 0;
      async function sweep() {
        var queue = missing;
        missing = [];
        var next = 0;
        async function lane() {
          while (next < queue.length) {
            var st = queue[next++];
            try {
              var r = await ENG.jsonp('snapshotProgress',
                { token: (session() || {}).token, program: rec.program_id, store: st },
                { timeoutMs: 90000, retries: 0 });
              if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
              got++;
            } catch (e) { missing.push(st); }
            btn.textContent = 'Measuring ' + got + ' of ' + stores.length + '…';
          }
        }
        var lanes = [];
        for (var i = 0; i < Math.min(PULL_LANES, queue.length); i++) lanes.push(lane());
        await Promise.all(lanes);
      }
      await sweep();
      for (var attempt = 1; attempt <= PULL_RETRIES && missing.length; attempt++) {
        btn.textContent = 'Retrying ' + missing.length + '…';
        await new Promise(function (r) { setTimeout(r, 1500 * attempt); });
        await sweep();
      }

      /* NOTHING MEASURED IS A FAILURE, not a quiet no-op — that is the bug above. */
      if (!got) throw new Error('no store answered');

      await loadPrograms();
      renderPrograms();
      applyStatusView();
      /* A PARTIAL NEEDS NO MESSAGE HERE, and could not carry one anyway: applyStatusView repaints
         the stamp and replaces this very button, so anything set on it now is discarded. It is
         reported where it belongs instead — snapshotStore_ records the stores it has not reached
         in the snapshot's own `partial`, and the stamp above the grid prints them in red beside
         the totals they undercount. */
    } catch (err) {
      btn.disabled = false; btn.textContent = 'Re-measure failed';
      console.error('[spiff] re-measure failed:', err);
      setTimeout(function () { btn.textContent = was; }, 2500);
    }
  }

  /* ------------------------------------------------------- pitch mode (1c) */
  /* The Calculator, with the chrome taken away and the type scale raised, for showing a
     vendor across a desk. Nothing here is interactive except leaving -- a stray click in
     front of a vendor must not change a number that is being pitched. */
  function enterPitch() {
    var m = calcModel();
    if (!m.baseUnits || !calc.target) {
      alert('Set the reference units and a target before presenting.');
      return;
    }
    var wrap = document.createElement('div');
    wrap.className = 'sp-pitch';
    wrap.id = 'spPitch';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-label', 'SPIFF proposal');

    var ask = calc.model === 'per_unit'
      ? 'a <b>' + money(calc.spiff) + '</b> bounty on every unit a budtender sells'
      : 'a <b>' + money(calc.spiff) + '</b> bounty per budtender who reaches their own target';

    var cards = m.plan.map(function (st) {
      var base = st.base;
      var n    = st.n;
      var goal = st.goal;
      var add  = goal - base;
      var span = goal || 1;
      var havePct = Math.max(0, Math.min(100, (base / span) * 100));
      return '<div class="sp-pstore" style="--dot:' + esc(storeColor(st.store_id)) + '">'
        + '<div class="sp-pstore-h"><span class="sp-dot"></span>' + esc(st.name) + '</div>'
        + '<div class="sp-pstore-n"><span class="sp-pstore-v">' + goal.toLocaleString() + '</span>'
        +   '<span class="sp-pstore-u">units' + (n ? ' · ' + st.perBt + ' each' : '') + '</span></div>'
        + '<div class="sp-pstore-bar">'
        +   '<div class="sp-pstore-have" style="width:' + havePct.toFixed(1) + '%"></div>'
        +   (add > 0 ? '<div class="sp-pstore-add" style="left:' + havePct.toFixed(1) + '%"></div>' : '')
        +   '<div class="sp-pstore-tick" style="left:' + havePct.toFixed(1) + '%"></div>'
        + '</div>'
        + '<div class="sp-pstore-f"><span class="now">' + base.toLocaleString() + ' today</span>'
        +   '<span class="add">' + (add >= 0 ? '+' : '') + add.toLocaleString() + '</span></div>'
        + '</div>';
    }).join('');

    var fundSub = pbig('You fund', money(m.invest),
      calc.model === 'per_unit'
        ? m.goalUnits.toLocaleString() + ' units × ' + money(calc.spiff)
        : m.bts + ' budtenders × ' + money(calc.spiff), '');
    var revSub = pbig('Your revenue moves', '+' + money(m.revInc),
      money(m.baseRev) + ' → ' + money(m.targetRev), '');
    var roiSub = pbig('Your return', m.invest ? pctWhole(m.roiPct) : '—',
      money(m.roi) + ' net of the bounty', m.roi < 0 ? '' : 'is-hero');

    wrap.innerHTML =
      '<div class="sp-pitch-bar">'
      +   '<img src="https://greencrosscanna.github.io/greencross-gx-theme/gx-logo.png" alt="Green Cross">'
      +   '<span class="sp-pitch-mark">SPIFF proposal</span>'
      +   '<span class="sp-pitch-right">'
      +     '<button class="gx-btn" id="pitchExit">Exit &#10005;</button>'
      +   '</span>'
      + '</div>'
      + '<div class="sp-pitch-body">'
      +   '<div>'
      +     (calc.vendor ? '<div class="sp-pitch-vendor">' + esc(calc.vendor) + '</div>' : '')
      +     '<h1 class="sp-pitch-h1">' + esc(calc.name || 'SPIFF proposal') + ' &mdash; '
      +       m.bts + ' budtenders, ' + m.goalUnits.toLocaleString() + ' units</h1>'
      +     '<p class="sp-pitch-lede">Green Cross is asking for ' + ask
      +       ' across ' + m.on.length + ' store' + (m.on.length === 1 ? '' : 's')
      +       ', funded as a credit against the next order.</p>'
      +   '</div>'
      +   '<div class="sp-pitch-3">' + fundSub + revSub + roiSub + '</div>'
      +   '<div><div class="sp-pitch-l">What each store is being asked for</div>'
      +     '<div class="sp-pstores">' + cards + '</div></div>'
      + '</div>';

    document.body.appendChild(wrap);
    document.body.style.overflow = 'hidden';
    var exit = document.getElementById('pitchExit');
    exit.addEventListener('click', exitPitch);
    exit.focus();
    document.addEventListener('keydown', pitchKey);
  }

  /* Escape leaves, and it is captured here rather than relying on the sign-in dialog's handler --
     that one closes a dialog that is not open and would do nothing while a pitch is up. */
  function pitchKey(e) { if (e.key === 'Escape') exitPitch(); }
  function exitPitch() {
    var w = document.getElementById('spPitch');
    if (w) w.remove();
    document.body.style.overflow = '';
    document.removeEventListener('keydown', pitchKey);
    var b = $('#calcPresent'); if (b) b.focus();
  }

  function pbig(label, value, sub, cls) {
    return '<div class="sp-pbig ' + cls + '"><div class="sp-pbig-l">' + esc(label) + '</div>'
      + '<div class="sp-pbig-v">' + esc(String(value)) + '</div>'
      + '<div class="sp-pbig-s">' + esc(sub) + '</div></div>';
  }

  /* The nine model fields, built once. Create sends all of them because there is nothing to
     compare against; update sends only the ones that moved — see calcModelPatch. */
  function calcModelPayload(m) {
    var byStore = Object.create(null), perBt = Object.create(null);
    var baseByStore = Object.create(null), basePerBt = Object.create(null);
    var btsByStore = Object.create(null);
    var pinnedIds = m.plan.filter(function (s) { return s.pinned; }).map(function (s) { return s.store_id; });
    /* SAVED FROM THE PLAN, so the record holds exactly what was on the screen. These two
       lines used to run their own arithmetic -- per_bt as round(round(base/bts) x ratio),
       against a table that showed round(round(base x ratio)/bts) -- two formulas for one
       number. per_bt is the threshold Progress judges a budtender against and pays on, so a
       program could be sold at one goal and settled at another. */
    m.plan.forEach(function (s) {
      byStore[s.store_id] = s.goal;
      perBt[s.store_id]   = s.perBt || 0;
      /* HEADCOUNT IS SAVED. It never used to be, and reopening a program had to guess it back by
         dividing last month's units by last month's per-budtender figure — two numbers that were
         already rounded when they were stored. The guess was wrong for 20 of the 26 live
         programs, so opening one and pressing Update rewrote its store goals: Meraki Gardens
         December went 90 units to 78 with nobody typing anything. */
      btsByStore[s.store_id] = Number(s.n) || 0;
      /* The per-store LAST-MONTH split is saved too. It is what openInCalculator reads back,
         so without it a second trip through Edit parameters would open on zeroed references
         and recompute a different target than the one the vendor agreed to. */
      /* A PLAN ROW CALLS THESE `base` AND `n`, not `baseline` and `bts` — those are the names on
         calc.stores, which is a different object. Reading the wrong ones wrote 0 for every store
         while `units` above came out right, so a saved program looked fine in total and had a
         flat zero per-store split underneath. Every Calculator-written record carries that; the
         seeded ones do not, which is why it survived this long. */
      baseByStore[s.store_id] = Number(s.base) || 0;
      basePerBt[s.store_id]   = s.n ? Math.round((Number(s.base) || 0) / s.n) : 0;
    });
    return {
      program_name: calc.name, vendor: calc.vendor,
      cost_json:   { mode: 'flat', per_unit: Number(calc.cost) || 0, source_label: 'calculator' },
      /* The model is SAVED. It used to be hardcoded 'flat', so a per-unit program (Hapy Kitchen
         paid $1/unit) came back out of the datastore looking flat — which is exactly how the
         imported history came to look uniformly flat. */
      payout_type: calc.model,
      /* after_goal only when set, so a plain per-unit or flat program's payout_json is unchanged
         and an Update that did not touch the payout sends no payout patch. */
      payout_json: calc.model === 'per_unit' && calc.afterGoal
        ? { amount: Number(calc.spiff) || 0, model: calc.model, after_goal: true }
        : { amount: Number(calc.spiff) || 0, model: calc.model },
      match_json:  matchOf(calc.product, calc.alsoBrands, calc.categories),
      stores_json: m.on.map(function (x) { return x.store_id; }),
      baseline_json: { units: m.baseUnits, revenue: m.baseRev, by_store: baseByStore, per_bt: basePerBt },
      /* budtenders is what Programs divides the payout by; without it the hero showed
         "of 0 hit" and an earned-so-far of $0 on a program that was paying out. */
      /* `pinned` = the stores whose per-BT goal was TYPED, so reopening pins only those (Tawny,
         2026-12-07: "saved at 30% growth but it won't stay"). Absent when nothing is pinned, so
         a program nobody hand-tuned saves exactly what it always did. See restorePins. */
      target_json: Object.assign({ units: m.goalUnits, revenue: m.targetRev,
                     budtenders: m.bts, by_store: byStore, per_bt: perBt,
                     bts_by_store: btsByStore },
                     pinnedIds.length ? { pinned: pinnedIds } : {})
    };
  }

  /* ── REOPENING PINS ONLY WHAT WAS HAND-SET ─────────────────────────────────────────────────
     Every saved per-BT goal used to come back as a pin. So after one save, every store was
     pinned, and Target, Growth and the slider moved nothing: Tawny typed 30%, the goal total
     stayed put, and the growth card read 67%. Now:
       - a program saved with target_json.pinned pins exactly those stores;
       - an older program pins only the stores whose saved goal differs from what the split of
         its saved target gives. A store that matches is unpinned at the SAME number, so the
         program opens showing exactly what was saved either way.
     Runs on calc (stores + target already set), using calcModel's own split. */
  function restorePins(tgt) {
    var saved = Object.create(null);
    calc.stores.forEach(function (st) { saved[st.store_id] = st.perBtSet; st.perBtSet = null; });
    var listed = tgt && Array.isArray(tgt.pinned) ? tgt.pinned.map(String) : null;
    var split = Object.create(null);
    if (!listed) calcModel().plan.forEach(function (r) { split[r.store_id] = r.perBt; });
    calc.stores.forEach(function (st) {
      var v = saved[st.store_id];
      if (v == null) return;
      var keep = listed ? listed.indexOf(String(st.store_id)) >= 0 : split[st.store_id] !== v;
      if (keep) st.perBtSet = v;
    });
  }

  /* Canonical JSON — object keys sorted, so two structurally identical values compare equal
     however they were built. The stored value came back out of the datastore and the candidate
     was just assembled on screen; nothing makes those two agree on key order, and a plain
     JSON.stringify comparison would call every field dirty every time, which is the whole
     failure this is here to remove. */
  function canonJson(v) {
    if (v === undefined) return 'null';
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(canonJson).join(',') + ']';
    return '{' + Object.keys(v).sort().map(function (k) {
      return JSON.stringify(k) + ':' + canonJson(v[k]);
    }).join(',') + '}';
  }

  /* ── ONLY WHAT MOVED ──────────────────────────────────────────────────────────────────────
     Update used to post all nine fields whether or not any of them had been touched. Pressing
     "Update this program" to correct a name therefore re-derived and re-wrote the target, the
     baseline and the per-store goals — including `per_bt`, which is the threshold Progress
     judges a budtender against and pays on. Every value was recomputed from the live screen, so
     nothing errored and the numbers all looked reasonable; a program could simply come out
     settled against a slightly different goal than the one the vendor agreed to. That exact
     class of bug has been paid for here once already, when the save ran its own rounding
     separate from the table's.

     The comparison is deliberately biased toward SENDING. A false "changed" costs one redundant
     column write, which is what happened on every save until now. A false "unchanged" silently
     drops an edit. So anything the canonical form cannot prove identical goes out. */
  function calcModelPatch(prog, payload) {
    var patch = Object.create(null);
    Object.keys(payload).forEach(function (k) {
      var next = payload[k], prev = prog[k];
      if (k === 'stores_json') {
        /* Order carries no meaning here — the registry's order is not the stored order, and
           re-writing six identical ids because they were listed differently is exactly the
           noise this function exists to stop. */
        var a = (next || []).slice().sort().join('|');
        var b = (Array.isArray(prev) ? prev.slice().sort() : []).join('|');
        if (a !== b) patch[k] = next;
        return;
      }
      if (typeof next === 'string') {
        if (String(prev == null ? '' : prev) !== next) patch[k] = next;
        return;
      }
      if (canonJson(next) !== canonJson(prev)) patch[k] = next;
    });
    return patch;
  }

  /* ── ONE SAVE, TWO PATCHES ────────────────────────────────────────────────────────────────
     Sky, 2026-09-02: "does the update this program button at the top and save program details at
     the bottom do the same thing?" They did not, and nothing said so — the top one saved the
     model, the bottom one saved status, window, contact and actuals, and pressing the wrong one
     changed nothing while reporting success.

     There were two because the model save used to rewrite all nine of its fields whether or not
     they had been touched, so one button would have meant a contact-email fix quietly re-writing
     the per-budtender goals people are paid on. v1.334 made that save send only what changed, and
     the record half always did — so the reason for the split had already gone, and this is
     finishing the job the merge started.

     Still TWO PATCHES underneath, and deliberately: they are different shapes going to different
     halves of the row. What changed is that one press sends both, each carrying only real edits —
     usually one of them is empty and never leaves the browser. */
  async function saveEverything() {
    if (!canEdit()) { $('#btnAuth').click(); return; }
    if (!calc.name) { alert('Give the program a name first.'); return; }

    var btn = $('#calcSave');
    var wasLabel = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }

    var changed = [], failed = [];

    /* The record half first. It is the cheaper patch and the one most likely to be what somebody
       just typed, so a failure on the model does not swallow it. */
    if (state.record && calc.editingId === state.record.program_id) {
      var rp = collectPatch(state.record);
      if (Object.keys(rp).length) {
        try {
          var rr = await ENG.jsonp('editProgram', {
            token: (session() || {}).token, id: state.record.program_id,
            patch: JSON.stringify(rp)
          });
          /* An expired session must reopen the dialog, not read as a failed save. saveRecord did
             this before it folded in here, and losing it would mean a signed-out user pressing
             Save and being told the write failed, with nothing to do about it. */
          if (rr && rr.needsAuth) { clearSession(); openSignIn(); throw new Error('signed out'); }
          if (!rr || !rr.ok) throw new Error((rr && rr.error) || 'save failed');
          changed = changed.concat(rr.changed || Object.keys(rp));
        } catch (e) { failed.push('program details'); }
      }
    }

    /* A program that does not exist yet has no record half, so a failed model save there means
       NOTHING was saved — and "Saved, but…" said the opposite (Tawny, 2026-10-12). */
    var wasNew = !calc.editingId;
    var modelRes = await saveCalcProgram({ silent: true });
    var modelWhy = (modelRes && modelRes.error) || '';
    if (modelWhy) failed.push('the model');
    else if (modelRes && modelRes.changed) changed = changed.concat(modelRes.changed);

    /* THE UNLOCK IS SPENT ON SAVE. Leaving it open would mean a record stayed hand-editable for
       the rest of the session after one correction, which is the state this change exists to
       stop being the default. */
    calc.actualsOpenFor = null;

    await loadPrograms();
    renderPrograms();
    renderHistory();
    fillProgramPickers();
    /* REPAINT THE STAT STRIP. Everything above refreshes the LISTS; the four cards at the top of
       the Calculator are painted only by recalc, and it was never called here — so a correction
       saved to the row went on showing the old figures until the page was reloaded or the program
       re-opened. Found on Drops, 2026-09-09: "You funded" sat at $1,300 after a save that had
       already written $275 to the sheet, which reads as a save that did not take. It has to run
       AFTER loadPrograms, because recalc reads the settled actuals back out of state.programs.
       PULSE_ALL is exactly this strip, so the cards that changed say so. */
    recalc(PULSE_ALL);
    /* THE OPEN PROGRESS GRID HOLDS ITS OWN COPY OF THE PROGRAM, taken when its stores were
       pulled. Without swapping in the saved one, a payout change (Green Cross, 2026-11-24:
       per unit -> per unit at goal) kept painting the store cards under the OLD rule until a
       reload, which reads as a save that did not take. Same units, new rule: repaint only. */
    if (pgRun) {
      var fresh = (state.programs || []).filter(function (x) { return x.program_id === pgRun.id; })[0];
      /* A repaint that throws must never swallow the "Saved" message below. */
      if (fresh) { pgRun.prog = fresh; try { paintProgress(); } catch (e) { console.warn('[spiff] repaint after save', e); } }
    }
    syncRecordMount();
    applyStatusView();

    if (btn) {
      /* SAY WHAT WAS SAVED. "Updated" on a press that changed nothing is the trap this whole
         change is about — and a half-failure that reports success is worse than either. */
      btn.textContent = (wasNew && modelWhy) ? 'Not saved'
        : failed.length ? 'Saved, but ' + failed.join(' and ') + ' failed'
        : changed.length ? 'Saved ' + changed.length + ' change' + (changed.length === 1 ? '' : 's')
                         : 'Nothing changed';
      setTimeout(function () { renderProgramBar(); btn.disabled = false; }, 2600);
    }
    var msg = $(REC.msg);
    if (msg) msg.textContent = failed.length ? '' : (changed.length ? 'Saved: ' + changed.join(', ') : '');
    /* SAY WHY, where it cannot be missed. The record message above sits inside a fold that is not
       even on screen for a new program, and the button has room for three words. The engine's
       refusals are written to be read by the person who hit them, so pass them through. */
    if (modelWhy && modelWhy !== 'signed out') {
      alert((wasNew ? 'This program was not saved.' : 'The program details saved, but the model did not.')
            + '\n\n' + (modelWhy === 'save failed'
              ? 'The save did not get an answer. Check the program list before trying again.'
              : modelWhy));
    }
  }

  async function saveCalcProgram(opts) {
    opts = opts || {};
    if (!canEdit()) { $('#btnAuth').click(); return; }
    var m = calcModel();
    if (!calc.name) { alert('Give the program a name first.'); return; }

    var payload = calcModelPayload(m);
    var btn = $('#calcSave');

    var patch = null;
    if (calc.editingId) {
      var prog = (state.programs || []).filter(function (x) {
        return x.program_id === calc.editingId;
      })[0];
      /* No stored copy to compare against means we cannot tell what moved, so send everything —
         the same thing this did before, and the safe direction of the two. */
      patch = prog ? calcModelPatch(prog, payload) : payload;
      /* ── THE LOCK, ENFORCED WHERE IT COUNTS ────────────────────────────────────────────────
         A closed program can have its featured product corrected and nothing else. Disabling the
         other controls is the visible half of that rule; this is the half that holds. A disabled
         input is a statement about the DOM, and every future control added to the model section
         has to remember to join CALC_MODEL_CONTROLS or it silently opts out. Narrowing the patch
         needs nobody to remember anything: whatever else the screen managed to change, a locked
         save carries one key.

         Note it filters the PATCH, after the diff — so an unchanged filter still saves nothing
         at all, rather than re-writing the same value on every press. */
      if (calc.locked) {
        var only = Object.create(null);
        if ('match_json' in patch) only.match_json = patch.match_json;
        patch = only;
      }
      if (!Object.keys(patch).length) return { changed: [] };   // nothing of the MODEL moved
    }

    if (!opts.silent) { btn.disabled = true; btn.textContent = 'Saving…'; }
    try {
      /* UPDATE when we arrived from a record, CREATE otherwise. Without this the "Edit
         parameters" route silently forked a duplicate off the program Tawny thought she was
         updating, leaving two records with the same name and different numbers — and the
         close-out would have been run against whichever one got opened. */
      /* The engine refuses the FIRST save of a program whose brand matches no product in the
         catalog, because that program would measure nothing and nothing else would say so. It is a
         question, not a wall: a brand that is real but not stocked yet is a legitimate program, so
         confirming re-sends the same save with confirm_brand=1. Both save paths go through here so
         a create and an edit ask it the same way. */
      var confirmBrand = '';
      var send = async function () {
        return calc.editingId
        ? await ENG.jsonp('editProgram', {
            token: (session() || {}).token, id: calc.editingId,
            patch: JSON.stringify(patch), confirm_brand: confirmBrand
          })
        : await ENG.jsonp('createProgram', {
            token: (session() || {}).token, confirm_brand: confirmBrand,
            /* ── THE WINDOW RIDES ALONG ON A CREATE, AND ONLY ON A CREATE ──────────────────
               An existing program's dates are saved by the record half (collectPatch →
               editProgram), so adding them to the model payload as well would be two writers
               for one fact — the failure this file keeps paying for. A NEW program has no
               record half yet, so this is the only path its window can travel, and without it
               every program is created windowless: no status roll, no progress, no actuals. */
            program: JSON.stringify(Object.assign({}, payload, {
              start_date: (recField$('start_date') || {}).value || '',
              end_date:   (recField$('end_date')   || {}).value || ''
            }))
          });
      };
      var r = await send();
      /* brand_ambiguous is the same kind of question: the brand matches more than one brand we
         carry, so the program would count all of them. Worth one confirm, never a wall. */
      if (r && (r.code === 'brand_no_match' || r.code === 'brand_ambiguous')) {
        if (!window.confirm(r.error + '\n\nSave anyway?')) {
          btn.disabled = false;
          btn.textContent = calc.editingId ? 'Update program' : 'Save program';
          return;
        }
        confirmBrand = '1';
        r = await send();
      }
      /* Same rule as the record half in saveEverything: an expired session reopens the dialog
         rather than reading as a save that failed for no reason anybody can act on. */
      if (r && r.needsAuth) {
        clearSession(); openSignIn();
        throw new Error('You were signed out. Sign in and press Save again.');
      }
      if (!r || !r.ok) throw new Error((r && r.error) || 'save failed');
      /* A create has no editingId until now — adopt it, or the next press would fork a second
         copy of the programme just saved. */
      if (!calc.editingId && r.program_id) {
        calc.editingId = r.program_id;
        /* ADOPT THE WINDOW TOO. `calc.window` is null on a fresh model and only ever filled by
           openInCalculator, so after a create the editing bar read "no dates set" on a program
           that had just saved Sep 14 → Sep 27 — the record was right and the screen said the one
           thing that would make somebody re-enter it. Read back from the same hidden fields the
           create posted, so the bar cannot disagree with what was sent. */
        var sd = recField$('start_date'), ed = recField$('end_date');
        calc.window = { start: (sd && sd.value) || '', end: (ed && ed.value) || '' };
      }
      if (opts.silent) return { changed: r.changed || Object.keys(patch || payload) };

      btn.textContent = calc.editingId ? 'Updated' : 'Saved';
      await loadPrograms();
      renderPrograms();
      fillProgramPickers();
      setTimeout(function () { renderProgramBar(); btn.disabled = false; }, 2500);
      return { changed: r.changed || [] };
    } catch (err) {
      console.error('[spiff] save program failed:', err);
      if (opts.silent) return { error: String((err && err.message) || err) };
      btn.textContent = 'Save failed';
      setTimeout(function () { renderProgramBar(); btn.disabled = false; }, 2500);
      return { error: String((err && err.message) || err) };
    }
  }

  /* EVERY PICKER THAT NAMES A PROGRAM, refilled together.
     They were filled once at boot and never again, so renaming a program left its OLD name in the
     Progress dropdown, the Reports dropdown, the History vendor filter and the Calculator's
     "model from a past program" list — every list in the app except the two that re-render from
     state on each paint. Reported by Sky 2026-09-01: "in progress mode, it's not picking up the
     changes made to the program name". The record had saved correctly and the engine was
     returning the new name; four <select> elements were simply never rebuilt.
     One function so the next list added here cannot be the one somebody forgets. */
  function fillProgramPickers() {
    fillReportPicker(); fillHistoryFilters();
  }

  /* -------------------------------------------------------------- close-out
   *
   * The loop: send the vendor a report → they credit us against the next buy → we turn
   * that credit into gift cards. The app drafts and files; a human sends.
   */

  function wireReports() {
    $('#repProgram').addEventListener('change', renderReport);
    $('#repBody').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]');
      if (!b) return;
      if (b.dataset.act === 'pdf')   fileReport(b);
      if (b.dataset.act === 'copy')  copyEmail(b);
      if (b.dataset.act === 'print') window.print();
      if (b.dataset.act === 'mailto') openInMail(b);
      if (b.dataset.act === 'sendbrand') sendBrand(b);
      if (b.dataset.act === 'progresspdf') downloadProgress(b);
      if (b.dataset.act === 'cards')  copyCards(b);
      if (b.dataset.act === 'printcards') window.print();
      if (b.dataset.act === 'printstores') printStoreSheets();
      if (b.dataset.act === 'emailstores') sendStoreSheets(b);
    });
  }

  /* Prints ONLY the store sheets. The print stylesheet shows one element at a time; this names it
     for the duration of the print dialog and then puts the default (the brand page) back. */
  function printStoreSheets() {
    var done = function () { document.body.removeAttribute('data-printing'); window.removeEventListener('afterprint', done); };
    document.body.setAttribute('data-printing', 'stores');
    window.addEventListener('afterprint', done);
    window.print();
  }

  /* Opens the user's own mail app with the recipient and subject filled in, and puts the FORMATTED
     email on the clipboard for one paste. A mailto: can only carry plain text, so the layout has
     to travel by the clipboard — the body is left empty on purpose, so nothing placeholder-shaped
     can be sent to a brand by accident. Deliberately does NOT send: a human presses send, which is
     the whole rule this app follows about vendors. */
  var OPEN_MAIL_LABEL = 'Open in mail & copy email ↗';
  function openInMail(btn) {
    var to = ($('#repTo') || {}).value || '';
    var subj = ($('#repSubj') || {}).value || '';
    var copied = copyRich($('#repMail'));
    btn.textContent = copied ? 'Copied — paste it into the new message' : 'Could not copy — use Copy email';
    setTimeout(function () { btn.textContent = OPEN_MAIL_LABEL; }, 5000);
    window.location.href = 'mailto:' + encodeURIComponent(to) + '?subject=' + encodeURIComponent(subj);
  }

  function repFirstName(p) {
    var rep = primaryRep(p);
    return rep && rep.name ? String(rep.name).trim().split(/\s+/)[0] : '';
  }

  /* SENDS AN EMAIL TO A BRAND. A person decides: this runs only from a click, after a confirmation
     that names the recipient and the sender. The engine refuses a repeat to the same address, so a
     double click or a retried request cannot send twice; retries are off here for the same reason. */
  async function sendBrand(btn) {
    if (!canEdit()) { $('#btnAuth').click(); return; }
    var p = state.programs.filter(function (x) { return x.program_id === $('#repProgram').value; })[0];
    var to = (($('#repTo') || {}).value || '').trim();
    var subj = (($('#repSubj') || {}).value || '').trim();
    if (!to) { btn.textContent = 'Add the brand’s email address first'; setTimeout(function () { btn.textContent = btn.dataset.label; }, 3000); return; }
    btn.dataset.label = btn.dataset.label || btn.textContent;
    if (!window.confirm('Send the SPIFF report to ' + to + '?\n\nThe brand PDF is attached.')) return;
    btn.disabled = true; btn.textContent = 'Sending…';
    try {
      var r = await ENG.jsonp('sendBrandEmail', { token: (session() || {}).token, id: $('#repProgram').value,
        to: to, subject: subj, first_name: repFirstName(p || {}) }, { timeoutMs: 60000, retries: 0 });
      if (r && r.ok) { btn.textContent = 'Sent to ' + r.to; btn.classList.remove('gx-btn-green'); return; }
      if (r && r.already && window.confirm((r.error || 'Already sent.') + '\n\nSend it again anyway?')) {
        r = await ENG.jsonp('sendBrandEmail', { token: (session() || {}).token, id: $('#repProgram').value,
          to: to, subject: subj, first_name: repFirstName(p || {}), resend: '1' }, { timeoutMs: 60000, retries: 0 });
        if (r && r.ok) { btn.textContent = 'Sent to ' + r.to; btn.classList.remove('gx-btn-green'); return; }
      }
      btn.textContent = 'Not sent — ' + ((r && r.error) || 'failed');
    } catch (err) {
      btn.textContent = 'Not confirmed — check the Sent folder before trying again';
      console.error('[spiff] send to brand failed:', err);
    }
    setTimeout(function () { btn.disabled = false; btn.textContent = btn.dataset.label; }, 6000);
  }

  /* THE PROGRESS SNAPSHOT (Sky, 2026-11-05; replaces the retired vendor link). An editor downloads
     the brand page -- no budtender names -- as it stands now, labeled with its as-of time, and sends
     it to the vendor herself. Nothing is emailed from here; sending stays "Send to brand". */
  function progressBar(closed) {
    if (!canEdit()) return '';
    return '<div class="sp-step-actions"><button class="gx-btn gx-btn-green" data-act="progresspdf" '
      + 'title="The brand page with no budtender names, as of the latest measurement.">Download progress report (PDF)</button>'
      + '<span class="hint" id="progMsg"></span></div>';
  }

  async function downloadProgress(btn) {
    if (!canEdit()) { $('#btnAuth').click(); return; }
    var id = $('#repProgram').value;
    var was = btn.dataset.label || btn.textContent;
    btn.dataset.label = was;
    btn.disabled = true; btn.textContent = 'Building…';
    try {
      var r = await ENG.jsonp('progressSnapshot', { token: (session() || {}).token, id: id },
                              { timeoutMs: 60000, retries: 0 });
      if (!r || !r.ok) { btn.textContent = 'Not built — ' + ((r && r.error) || 'failed'); }
      else {
        var bin = atob(r.pdf_base64), bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        var url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        var a = document.createElement('a');
        a.href = url; a.download = r.filename || 'SPIFF progress.pdf';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
        btn.textContent = 'Downloaded — as of ' + r.as_of;
      }
    } catch (err) {
      btn.textContent = 'Not built — try again';
      console.error('[spiff] progress snapshot failed:', err);
    }
    setTimeout(function () { btn.disabled = false; btn.textContent = was; }, 6000);
  }

  /* Select a block and copy it, so the clipboard gets its HTML layout as well as its text. */
  function copyRich(el) {
    try {
      var sel = window.getSelection(), range = document.createRange();
      range.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(range);
      var done = document.execCommand('copy');
      sel.removeAllRanges();
      return !!done;
    } catch (e) { return false; }
  }

  function copyCards(btn) {
    var rows = $$('#repBody .sp-card-row').map(function (el) {
      return el.querySelector('.sp-card-n').textContent + '\t'
           + el.querySelector('.sp-hist-lbl').textContent + '\t'
           + el.querySelector('.sp-card-v').textContent;
    });
    if (!rows.length) return;
    /* Tab-separated so it pastes into a sheet as columns — the list gets handed to whoever
       buys the cards, and they are not going to retype it. */
    /* The ONE copyText (see COPY TO THE CLIPBOARD). This used to call a second function of the
       same name declared right here, which silently replaced the first for the whole file. It also
       wrote "Copied" whether or not execCommand had said yes; now the button says what happened. */
    copyText(rows.join('\n')).then(function (okc) {
      btn.textContent = okc ? 'Copied' : 'Copy failed';
      setTimeout(function () { btn.textContent = 'Copy buy list'; }, 1800);
    });
  }

  function fillReportPicker() {
    var sel = $('#repProgram');
    if (!sel) return;
    var was = sel.value;                     // same rule as Progress: a refill must not move you
    var closed = sortPrograms(state.programs.filter(function (p) { return p.actual_json; }));
    /* RUNNING programs are listed too (mid-week store sheets). They have no recorded actuals, so
       they get the store-by-store sheet only -- no vendor report, email or gift cards yet. */
    var running = sortPrograms(state.programs.filter(function (p) { return !p.actual_json && p.status === 'active'; }));
    var opt = function (p) {
      return '<option value="' + esc(p.program_id) + '">'
        + esc(programLabel(p)) + ' · ' + esc(prettyRangeY(p)) + '</option>';
    };
    sel.innerHTML = (running.length ? '<optgroup label="Running now — mid-week store sheets">' + running.map(opt).join('') + '</optgroup>' : '')
      + (closed.length ? (running.length ? '<optgroup label="Closed — vendor close-out">' : '') + closed.map(opt).join('') + (running.length ? '</optgroup>' : '') : '');
    if (was && closed.concat(running).some(function (p) { return p.program_id === was; })) sel.value = was;
    if (closed.length || running.length) renderReport();
  }

  /* Which report render is the current one. Switching programs fires renderReport again while the
     previous one is still awaiting its email draft, and the two can come back out of order — so the
     slower FIRST pick would repaint over the second, leaving the screen showing one program while
     the picker names another. A monotonic token is the cheap fix: a render that is no longer the
     latest throws its result away instead of painting it. */
  var repRenderSeq = 0;

  async function renderReport() {
    var p = state.programs.filter(function (x) { return x.program_id === $('#repProgram').value; })[0];
    var host = $('#repBody');
    if (!p) { host.innerHTML = '<div class="sp-notice">No closed programs yet.</div>'; return; }

    var mySeq = ++repRenderSeq;

    /* A RUNNING program: mid-week store sheets only, from the hourly figures. */
    if (!p.actual_json) {
      var chip0 = $('#repStatus');
      if (chip0) chip0.innerHTML = '<span class="sp-chip is-' + esc(p.status) + '">' + esc(p.status) + '</span>';
      host.innerHTML = '<div class="sp-notice"><span class="sp-notice-l">Still running</span>'
        + 'This program has not closed, so there is no vendor report yet. Below are the mid-week sheets for the stores, from the hourly figures.</div>'
        + progressBar(false)
        + '<div id="repStores"></div>';
      loadStoreSheets(p, mySeq);
      return;
    }

    /* SAY SOMETHING IS HAPPENING, IMMEDIATELY. This function awaits the vendor email draft from the
       engine, and until it returns the previous program's report sat fully rendered on screen —
       so switching the picker looked like it had not registered, on the exact call that can take
       seconds against a cold engine. Sky, 2026-09-03. Painted BEFORE the await, and it names the
       program being opened so the screen and the picker agree the moment you change it. */
    host.innerHTML = '<div class="sp-rep-loading" aria-busy="true">'
      + '<div class="sp-rep-loading-h">Opening <b>' + esc(programLabel(p)) + '</b>&hellip;</div>'
      + '<div class="sp-sk sp-sk-hero"></div>'
      + '<div class="sp-sk sp-sk-row"></div>'
      + '<div class="sp-sk sp-sk-row"></div>'
      + '<div class="sp-sk sp-sk-row is-short"></div>'
      + '</div>';

    var a    = p.actual_json || {};
    var t    = p.target_json || {};
    var base = p.baseline_json || {};
    var rate = a.spiff_amount || (p.payout_json || {}).amount || 0;
    var cache = progCache && progCache[p.program_id];
    /* Prefer live/cached sell-through over the recorded actuals: a program being closed out
       today may never have had actuals written, and the recorded ones are what the importer
       flagged as possibly copied. */
    var hit   = cache ? cache.hit : (a.bts_hit || 0);
    var sold  = cache ? cache.units : (a.units_sold || 0);
    var owed  = hit * rate;
    var goal  = t.units || 0;
    var before = base.units || 0;
    var cost  = (p.cost_json || {}).per_unit || 0;
    var extra = sold - before;
    var added = extra * cost;
    var net   = added - owed;

    var chip = $('#repStatus');
    if (chip) chip.innerHTML = '<span class="sp-chip is-' + esc(p.status) + '">' + esc(p.status) + '</span>';

    var suspect = a.duplicate_of && a.duplicate_of.length
      ? '<div class="sp-notice is-bad"><span class="sp-notice-l">Check these numbers before sending</span>'
        + 'These actuals are identical to <b>' + esc(a.duplicate_of.join(', ')) + '</b> and may be copied '
        + 'from another tab. A brand credit built on them would be wrong.</div>'
      : '';

    var mail = { subject: '', body: '' };
    try {
      var r = await ENG.jsonp('emailDraft', { token: (session() || {}).token, id: p.program_id,
        first_name: repFirstName(p) });
      if (r && r.ok) mail = r;
    } catch (e) { console.error('[spiff] email draft failed:', e); }

    /* Per-store rollup for the vendor's table, from the same cached rows the gift list uses. */
    var byStore = Object.create(null);
    (cache && cache.rows || []).forEach(function (row) {
      var g = byStore[row.store_id] || (byStore[row.store_id] = { sold: 0, hit: 0, bts: 0 });
      g.sold += Number(row.units) || 0; g.bts++; if (row.hit) g.hit++;
    });
    var storeIds = Object.keys(byStore);
    var storeRows = storeIds.map(function (id) {
      var g = byStore[id];
      var bBefore = (base.by_store || {})[id] || 0;
      var bGoal   = (t.by_store || {})[id] || 0;
      return '<tr><td>' + esc(storeName(id)) + '</td>'
        + '<td class="num">' + BTS_PER_STORE + '</td>'
        + '<td class="num">' + bBefore.toLocaleString() + '</td>'
        + '<td class="num">' + bGoal.toLocaleString() + '</td>'
        + '<td class="num"><b>' + g.sold.toLocaleString() + '</b></td>'
        + '<td class="num">' + g.hit + ' / ' + BTS_PER_STORE + '</td></tr>';
    }).join('');
    /* The BT count is the fixed norm per store (Sky, 2026-09-30), so the total is stores x 6 —
       the roster rows counted above can run past that and read 38 across six stores. */
    var totalBts = storeIds.length * BTS_PER_STORE;

    /* THE EMAIL BODY IS THE REPORT PAGE, rewritten with inline styles (an email client drops the
       stylesheet). Same numbers as the paper above — built from the variables already in hand, not
       re-fetched — so the page the brand prints and the email it reads can never disagree. */
    /* Lift needs a KNOWN sold figure: the cached measurement if there is one, else recorded actuals
       that actually hold units_sold. Neither → null → no line (never a drop to zero). */
    var soldKnown = cache ? cache.units : a.units_sold;
    var liftO = {
      lift: unitLift(soldKnown, before),
      stores: storeIds.map(function (id) {
        return { name: storeName(id), before: (base.by_store || {})[id], sold: byStore[id].sold };
      })
    };
    var emailBody = mail.html || brandEmailHtml(p, {
      lift: liftO.lift, liftStores: liftO.stores,
      owed: owed, sold: sold, goal: goal, before: before, extra: extra, added: added, net: net,
      hit: hit, totalBts: totalBts,
      stores: storeIds.map(function (id) {
        return { name: storeName(id), before: (base.by_store || {})[id] || 0,
                 goal: (t.by_store || {})[id] || 0, sold: byStore[id].sold, hit: byStore[id].hit };
      })
    });

    /* Overtaken while we waited — a newer pick owns the screen now. Returning leaves ITS loading
       state or its finished report in place, rather than replacing it with this stale one. */
    if (mySeq !== repRenderSeq) return;

    host.innerHTML = suspect
      + '<div class="sp-rep-hero">'
      +   '<div><div class="sp-rep-owed-l">The brand owes</div>'
      +     '<div class="sp-rep-owed-v">' + money(owed) + '</div>'
      +     '<div class="sp-rep-owed-s">' + hit + ' budtender' + (hit === 1 ? '' : 's') + ' &times; ' + money(rate) + '</div></div>'
      +   '<dl class="sp-rep-facts">'
      +     '<dt>Units sold</dt><dd>' + sold.toLocaleString() + '</dd>'
      +     '<dt>Goal</dt><dd>' + goal.toLocaleString()
      +       (goal ? ' <span class="' + (sold >= goal ? 'up' : 'down') + '">' + (sold - goal >= 0 ? '+' : '') + (sold - goal).toLocaleString() + '</span>' : '') + '</dd>'
      +     '<dt>Period</dt><dd>' + (p.start_date ? esc(prettyDay(p.start_date)) + ' → ' + esc(prettyDay(p.end_date || '')) : '—') + '</dd>'
      +     '<dt>Stores</dt><dd>' + (p.stores_json || []).map(function (id) {
              return '<span class="sp-dot" style="--dot:' + esc(storeColor(id)) + '" title="' + esc(storeName(id)) + '"></span>';
            }).join(' ') + '</dd>'
      +   '</dl>'
      +   '<div style="text-align:right"><div class="sp-rep-ret-l">Brand&rsquo;s return</div>'
      +     '<div class="sp-rep-ret-v">' + (owed ? pctWhole(net / owed) : '—') + '</div>'
      +     '<div class="sp-rep-ret-s">' + money(added) + ' sell-through, net ' + money(net) + '</div></div>'
      + '</div>'

      /* ---- step 1: the artefact the vendor receives */
      + '<div class="sp-step" id="repStep1">'
      +   '<div class="sp-step-h"><span class="sp-step-n">1</span><h4>The brand report</h4>'
      +     '<span class="sp-step-note" id="repStep1Note">this page is what the brand gets &mdash; print it or save it as a PDF</span></div>'
      +   '<div class="sp-step-b">'
      +     '<div class="sp-paper" id="printArea">'
      +       '<div class="sp-paper-h">'
      +         '<img class="sp-paper-mark" src="' + LOGO_ONLIGHT + '" alt="Green Cross">'
      +         '<div class="sp-paper-t"><h3>' + esc(programLabel(p)) + ' &mdash; SPIFF results</h3>'
      +           '<p>Green Cross Cannabis Emporium &middot; ' + esc(prettyDay(p.start_date)) + ' &ndash; '
      +             esc(prettyDay(p.end_date || '')) + '</p></div>'
      +         '<div class="sp-paper-credit"><div class="sp-paper-credit-l">Credit requested</div>'
      +           '<div class="sp-paper-credit-v">' + money(owed) + '</div></div></div>'
      +       '<div class="sp-paper-stats">'
      +         paperStat('Units sold', sold.toLocaleString(), goal ? (sold - goal >= 0 ? '+' : '') + (sold - goal).toLocaleString() + ' over goal' : '', sold >= goal)
      +         paperStat('Growth', before ? (extra >= 0 ? '+' : '') + Math.round((extra / before) * 100) + '%' : '—', before ? 'vs. ' + before.toLocaleString() + ' before' : '', extra > 0)
      +         paperStat('Added sell-through', money(added), extra.toLocaleString() + ' extra units', added > 0)
      +         paperStat('Return on SPIFF', owed ? pctWhole(net / owed) : '—', 'net ' + money(net), net > 0)
      +       '</div>'
      +       liftBlock(liftO, false)
      +       (storeRows
          ? '<table><thead><tr><th>Store</th><th class="num">BTs</th><th class="num">Before</th><th class="num">Goal</th>'
            + '<th class="num">Sold</th><th class="num">Hit</th></tr></thead><tbody>' + storeRows
            + '<tr class="tot"><td>Total</td><td class="num">' + totalBts + '</td>'
            + '<td class="num">' + before.toLocaleString() + '</td>'
            + '<td class="num">' + goal.toLocaleString() + '</td><td class="num">' + sold.toLocaleString() + '</td>'
            + '<td class="num">' + hit + ' / ' + totalBts + '</td></tr></tbody></table>'
          : '<p style="color:#5a635f;font-size:11.5px">Per-store detail appears once sell-through has been pulled for this program.</p>')
      /* The filename line used to print here, and it named the Drive file — which is the staff copy
         with budtender names, not this page. Only the addressee stays. */
      +       (primaryRep(p) && primaryRep(p).name
            ? '<div class="sp-paper-file">Prepared for ' + esc(primaryRep(p).name) + ', ' + esc(p.vendor) + '</div>' : '')
      +     '</div>'
      +     '<div class="sp-step-actions">'
      +       '<button class="gx-btn gx-btn-green" data-act="print">Print / save PDF for the brand</button>'
      +       (canEdit() ? '<button class="gx-btn" data-act="progresspdf" title="A snapshot of progress so far, as the brand page with no budtender names, labeled with its as-of time.">Download progress report (PDF)</button>' : '')
      +       '<button class="gx-btn" data-act="pdf" title="Saves our own copy to the SPIFF Reports folder in Drive. It lists every budtender by name, so it is for our records and is not what the brand gets.">Save staff copy to Drive (with budtender names)</button>'
      +     '</div>'
      +   '</div></div>'

      /* ---- step 2: the message a human sends */
      + '<div class="sp-step" id="repStep2">'
      +   '<div class="sp-step-h"><span class="sp-step-n">2</span><h4>Send the brand email</h4>'
      +     '<span class="sp-step-note">draft &mdash; you send it</span></div>'
      +   '<div class="sp-step-b">'
      +     '<div class="sp-mail-f">'
      +       '<label for="repTo">To</label><input class="sp-in" id="repTo" value="' + esc((primaryRep(p) || {}).email || '') + '" placeholder="no rep on this brand yet">'
      +       '<label for="repSubj">Subject</label><input class="sp-in" id="repSubj" value="' + esc(mail.subject) + '">'
      +     '</div>'
      /* The engine's own preview is exactly what Send to brand sends, so it is not editable — an
         editable preview that is not what goes out is a trap. The client-built fallback (engine
         too old to return one) stays editable because it is only ever copied. */
      +     '<div class="sp-mail-body" id="repMail" contenteditable="' + (mail.html ? 'false' : 'true') + '" spellcheck="true">' + emailBody + '</div>'
      +     '<div class="sp-step-actions">'
      +       (mail.send_ready
            ? '<button class="gx-btn gx-btn-green" data-act="sendbrand" title="Sends this email to the brand with the brand PDF attached.">Send to brand</button>'
            : '')
      +       '<button class="gx-btn' + (mail.send_ready ? '' : ' gx-btn-green') + '" data-act="copy">Copy email</button>'
      +       '<button class="gx-btn" data-act="mailto" title="Opens a new message to the brand with the subject filled in, and copies the formatted email so you can paste it in.">Open in mail &amp; copy email &#8599;</button>'
      +     '</div>'
      +     '<p class="sp-step-hint">Open in mail &amp; copy email starts the message and copies the layout &mdash; paste it in, then attach the PDF from step 1. The app cannot email a brand &mdash; you send it.</p>'
      +   '</div></div>'

      /* ---- step 3: what staff actually get */
      + '<div class="sp-step" id="repStep3">'
      +   '<div class="sp-step-h"><span class="sp-step-n">3</span><h4>Buy the gift cards</h4>'
      +     '<span class="sp-step-note">' + money(owed) + ' &middot; ' + hit + ' card' + (hit === 1 ? '' : 's') + ' at ' + money(rate) + '</span></div>'
      +   '<div class="sp-step-b">' + giftList(p, cache, rate) + '</div></div>'

      /* ---- step 4: store by store, for the stores (staff only) */
      + '<div id="repStores"></div>';
    loadStoreSheets(p, mySeq);

    var to = $('#repTo');
    if (to && !primaryRep(p)) to.classList.add('sp-driving');
  }

  /* STORE BY STORE (Sky's asks 2026-11-03): one block per store like the old reports, printable one
     page per store for the mid-week hand-out. STAFF ONLY: it lists budtender names, so it is never
     part of what a brand receives. Built by the engine from the hourly figures (running) or the frozen
     close-out measurement (closed); nothing is sent from here. */
  async function loadStoreSheets(p, mySeq) {
    var slot = $('#repStores');
    if (!slot) return;
    slot.innerHTML = '<div class="sp-step"><div class="sp-step-h"><span class="sp-step-n">S</span><h4>Store by store</h4></div>'
      + '<div class="sp-step-b"><div class="sp-sk sp-sk-row"></div></div></div>';
    var r = null, err = '';
    try { r = await ENG.jsonp('storeReport', { token: (session() || {}).token, id: p.program_id }, { timeoutMs: 30000, retries: 1 }); }
    catch (e) { err = 'Could not reach the engine'; console.error('[spiff] store sheets failed:', e); }
    if (mySeq !== repRenderSeq) return;                 // a newer pick owns the screen
    slot = $('#repStores');
    if (!slot) return;
    if (!r || !r.ok) {
      var why = r && r.needsAuth ? 'Sign in to see the store sheets.' : ((r && r.error) || err || 'Not available right now.');
      slot.innerHTML = '<div class="sp-step"><div class="sp-step-h"><span class="sp-step-n">S</span><h4>Store by store</h4></div>'
        + '<div class="sp-step-b"><p class="sp-step-hint">' + esc(why) + '</p></div></div>';
      return;
    }
    var hasRows = (r.stores || []).some(function (s) { return s.bts && s.bts.length; });
    slot.innerHTML = '<div class="sp-step"><div class="sp-step-h"><span class="sp-step-n">S</span><h4>Store by store</h4>'
      + '<span class="sp-step-note">' + (r.as_of ? 'figures as of ' + esc(String(r.as_of).slice(0, 16).replace('T', ' ')) : 'latest hourly figures') + '</span></div>'
      + '<div class="sp-step-b">'
      +   '<div class="sp-paper" id="printStores">' + r.html + '</div>'
      +   '<div class="sp-step-actions">'
      +     (hasRows ? '<button class="gx-btn gx-btn-green" data-act="printstores">Print store sheets (one page per store)</button>' : '')
      +     (hasRows && r.plan && !r.plan.error ? '<button class="gx-btn" data-act="emailstores" data-id="' + esc(p.program_id) + '">Email the store sheets…</button>' : '')
      +   '</div>'
      +   storePlanHtml(r.plan)
      +   '<p class="sp-step-hint">For store staff only &mdash; it names budtenders, so it is not what a brand gets. Nothing is sent until a person clicks Email and confirms.</p>'
      + '</div></div>';
  }

  /* WHO WOULD GET IT, shown before anybody clicks: each store's manager(s) get their store's sheet,
     Tawny gets all of them. Addresses come live from GX Core. A store with no manager address is
     named here in red, never skipped quietly. */
  function storePlanHtml(plan) {
    if (!plan) return '';
    if (plan.error) return '<div class="sp-notice is-bad"><span class="sp-notice-l">Cannot email yet</span>' + esc(plan.error) + '</div>';
    var rows = (plan.units || []).map(function (u) {
      return '<div class="sp-hint">' + esc(u.store) + ' &rarr; ' + esc((u.names || []).join(', ')) + ' (' + esc((u.to || []).join(', ')) + ')</div>';
    }).join('');
    var miss = (plan.missing || []).map(function (m) {
      return '<li>' + esc(m.store_name) + (m.name ? ' &mdash; ' + esc(m.name) : '') + ': ' + esc(m.reason) + '</li>';
    }).join('');
    return '<div class="sp-step-hint"><b>Would email:</b>' + rows + '</div>'
      + (miss ? '<div class="sp-notice is-bad"><span class="sp-notice-l">No address, will not get one</span><ul style="margin:4px 0 0 16px">' + miss + '</ul>'
          + 'Add the manager&rsquo;s email in GX Core, then reload this page.</div>' : '');
  }

  /* SENDS EMAIL TO STAFF. A person decides: dry call first to get the recipients, a confirmation that
     names them, then the real send. The engine refuses a repeat in the same week; no retries here. */
  async function sendStoreSheets(btn) {
    if (!canEdit()) { $('#btnAuth').click(); return; }
    var id = btn.dataset.id, label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Checking…';
    try {
      var dry = await ENG.jsonp('sendStoreReports', { token: (session() || {}).token, id: id }, { timeoutMs: 45000, retries: 0 });
      if (!dry || !dry.ok) { btn.textContent = 'Not sent — ' + ((dry && dry.error) || 'failed'); return; }
      var who = (dry.would_send || []).map(function (u) { return u.store + ': ' + u.to.join(', '); });
      if (!who.length) { btn.textContent = 'Already sent this week'; if (!window.confirm('This week\'s sheets already went out. Send them again?')) return; }
      else if (!window.confirm('Email these store sheets?\n\n' + who.join('\n')
        + (dry.already && dry.already.length ? '\n\n(Already sent this week, skipped: ' + dry.already.join(', ') + ')' : '')
        + (dry.missing && dry.missing.length ? '\n\nNo address for: ' + dry.missing.map(function (m) { return m.store_name + (m.name ? ' (' + m.name + ')' : ''); }).join(', ') : ''))) return;
      btn.textContent = 'Sending…';
      var r = await ENG.jsonp('sendStoreReports', { token: (session() || {}).token, id: id, send: '1', resend: who.length ? '' : '1' },
        { timeoutMs: 60000, retries: 0 });
      btn.textContent = (r && r.sent && r.sent.length) ? 'Sent to ' + r.sent.length + ' address group' + (r.sent.length === 1 ? '' : 's')
                        : 'Not sent — ' + ((r && r.error) || 'failed');
      if (r && r.error && r.sent && r.sent.length) btn.textContent += ' — ' + r.error;
    } catch (err) {
      btn.textContent = 'Not confirmed — check the Sent folder before trying again';
      console.error('[spiff] store sheet email failed:', err);
    }
    setTimeout(function () { btn.disabled = false; btn.textContent = label; }, 8000);
  }

  /* The brand email, laid out like the report page. Table layout and inline styles only: Gmail and
     Outlook ignore <style>, flex and grid. Light on white regardless of the app's theme, since it
     is pasted into somebody else's inbox. Editable on screen, so the greeting can be changed. */
  function brandEmailHtml(p, o) {
    var FONT = 'font-family:Helvetica,Arial,sans-serif;';
    var INK = '#1a1f1d', MUTE = '#5a635f', LINE = '#d7dedb';
    var rep = primaryRep(p);
    var first = rep && rep.name ? String(rep.name).trim().split(/\s+/)[0] : '';
    var period = p.start_date ? prettyDay(p.start_date) + ' &ndash; ' + prettyDay(p.end_date || '') : 'the program period';
    function stat(label, value, sub) {
      return '<td style="padding:0 18px 0 0;vertical-align:top">'
        + '<div style="' + FONT + 'font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:' + MUTE + '">' + esc(label) + '</div>'
        + '<div style="' + FONT + 'font-size:22px;font-weight:800;color:' + INK + '">' + esc(String(value)) + '</div>'
        + '<div style="' + FONT + 'font-size:11px;color:' + MUTE + '">' + esc(sub) + '</div></td>';
    }
    function th(t, right) {
      return '<th style="' + FONT + 'text-align:' + (right ? 'right' : 'left') + ';padding:7px 9px;font-size:10px;letter-spacing:1px;text-transform:uppercase;color:' + MUTE + ';border-bottom:1px solid ' + LINE + '">' + t + '</th>';
    }
    function td(t, right, bold, top) {
      return '<td style="' + FONT + 'text-align:' + (right ? 'right' : 'left') + ';padding:7px 9px;font-size:13px;color:' + INK
        + ';font-weight:' + (bold ? '700' : '400') + ';border-bottom:1px solid #eef2f0' + (top ? ';border-top:1px solid ' + INK : '') + '">' + t + '</td>';
    }
    var rows = o.stores.map(function (s) {
      return '<tr>' + td(esc(s.name)) + td(BTS_PER_STORE, true) + td(s.before.toLocaleString(), true)
        + td(s.goal.toLocaleString(), true) + td(s.sold.toLocaleString(), true, true)
        + td(s.hit + ' / ' + BTS_PER_STORE, true) + '</tr>';
    }).join('');
    var total = '<tr>' + td('Total', false, true, true) + td(o.totalBts, true, true, true)
      + td(o.before.toLocaleString(), true, true, true) + td(o.goal.toLocaleString(), true, true, true)
      + td(o.sold.toLocaleString(), true, true, true) + td(o.hit + ' / ' + o.totalBts, true, true, true) + '</tr>';
    var growth = o.before ? (o.extra >= 0 ? '+' : '') + Math.round((o.extra / o.before) * 100) + '%' : '—';
    var P = '<p style="' + FONT + 'font-size:14px;line-height:1.55;color:' + INK + ';margin:0 0 12px">';

    return '<div style="' + FONT + 'max-width:640px;color:' + INK + '">'
      + P + 'Hi' + (first ? ' ' + esc(first) : '') + ',</p>'
      + P + 'Here are the final numbers for the ' + esc(programLabel(p)) + ' SPIFF, ' + period + '. '
      +   'The full report is attached.</p>'
      + '<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-top:2px solid ' + INK + ';border-bottom:2px solid ' + INK + ';margin:14px 0">'
      +   '<tr><td style="padding:14px 0"><img src="' + LOGO_ONLIGHT + '" alt="Green Cross" height="22" style="height:22px;width:auto;display:block;margin:0 0 10px">'
      +     '<div style="' + FONT + 'font-size:16px;font-weight:800;color:' + INK + '">' + esc(programLabel(p)) + ' &mdash; SPIFF results</div>'
      +     '<div style="' + FONT + 'font-size:12px;color:' + MUTE + '">Green Cross Cannabis Emporium &middot; ' + period + '</div></td>'
      +   '<td style="padding:14px 0;text-align:right;vertical-align:top">'
      +     '<div style="' + FONT + 'font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:' + MUTE + '">Credit requested</div>'
      +     '<div style="' + FONT + 'font-size:26px;font-weight:800;color:' + INK + '">' + esc(money(o.owed)) + '</div></td></tr></table>'
      + '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px"><tr>'
      +   stat('Units sold', o.sold.toLocaleString(), o.goal ? (o.sold - o.goal >= 0 ? '+' : '') + (o.sold - o.goal).toLocaleString() + ' vs. goal' : '')
      +   stat('Growth', growth, o.before ? 'vs. ' + o.before.toLocaleString() + ' before' : '')
      +   stat('Added sell-through', money(o.added), o.extra.toLocaleString() + ' extra units')
      +   stat('Return on SPIFF', o.owed ? pctWhole(o.net / o.owed) : '—', 'net ' + money(o.net))
      + '</tr></table>'
      + liftBlock({ lift: o.lift, stores: o.liftStores }, true)
      + (o.stores.length
          ? '<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:0 0 16px"><tr>'
            + th('Store') + th('BTs', 1) + th('Before', 1) + th('Goal', 1) + th('Sold', 1) + th('Hit', 1) + '</tr>'
            + rows + total + '</table>'
          : '')
      + P + 'Please apply ' + esc(money(o.owed)) + ' as a credit against our next order.</p>'
      + P + 'Thanks for supporting the team &mdash;</p>'
      + P + 'Tawny<br>Green Cross Cannabis Emporium</p></div>';
  }

  /* ACTUAL UNIT LIFT — the browser twin of `unitLiftOf_` in Code.gs (same rules, same words).
     Null means print NO line: `sold` unknown (null/''/NaN is not zero) or a baseline at or below 0. */
  function unitLift(sold, before) {
    if (sold == null || sold === '' || !isFinite(Number(sold))) return null;
    var s = Number(sold), b = Number(before);
    if (!(b > 0)) return null;
    var d = s - b, pct = Math.round((d / b) * 100);
    var sign = function (n) { return n > 0 ? '+' : (n < 0 ? '−' : ''); };
    var absU = Math.abs(d).toLocaleString();
    var verb = d > 0 ? 'up ' + absU : (d < 0 ? 'down ' + absU : 'no change');
    return { delta: d, pct: pct, short: sign(d) + absU + ' units (' + sign(pct) + Math.abs(pct) + '%)',
             line: s.toLocaleString() + ' units sold, ' + verb + (d ? ' (' + sign(pct) + Math.abs(pct) + '%)' : '')
                   + ' from the period before.' };
  }
  /* The lift block for the report page. Store names only — no budtender names. */
  function liftBlock(o, inline) {
    if (!o.lift) return '';
    var parts = (o.stores || []).map(function (s) {
      var l = unitLift(s.sold, s.before);
      return l ? esc(s.name) + ' ' + esc(l.short) : '';
    }).filter(Boolean);
    if (inline) {
      return '<p style="font-family:Helvetica,Arial,sans-serif;font-size:14px;font-weight:700;color:#1a1f1d;margin:0 0 4px">' + esc(o.lift.line) + '</p>'
        + (parts.length ? '<p style="font-family:Helvetica,Arial,sans-serif;font-size:12px;color:#5a635f;margin:0 0 16px">By store: ' + parts.join(' &middot; ') + '</p>' : '');
    }
    return '<p class="sp-paper-lift"><b>' + esc(o.lift.line) + '</b></p>'
      + (parts.length ? '<p class="sp-paper-lift-s">By store: ' + parts.join(' &middot; ') + '</p>' : '');
  }

  function paperStat(label, value, sub, good) {
    return '<div class="sp-paper-s' + (good ? ' is-pos' : '') + '"><div class="sp-paper-s-l">' + esc(label) + '</div>'
      + '<div class="sp-paper-s-v">' + esc(String(value)) + '</div>'
      + '<div class="sp-paper-s-s">' + esc(sub) + '</div></div>';
  }

  /* MMDDYY, matching the filenames already in the SPIFF Reports folder
     (SPIFF_Sales Report - Gron - 092925.pdf) so the close-outs keep sorting together. */
  function fileStamp(p) {
    var d = String(p.end_date || today()).split('-');
    return d.length === 3 ? d[1] + d[2] + d[0].slice(2) : '';
  }

  /* The buy list, by name and store. Only budtenders who actually HIT — paying someone who
     missed is the one thing this program promises not to do. */
  function giftList(p, cache, rate) {
    var winners = (cache && cache.rows || []).filter(function (r) { return r.hit; });
    if (!winners.length) {
      return '<div class="sp-notice"><span class="sp-notice-l">No names yet</span>'
        + 'Pull this program on the Progress tab and the buy list fills in with who earned what.</div>';
    }
    winners.sort(function (x, y) { return String(x.store_id).localeCompare(String(y.store_id)) || String(x.name).localeCompare(String(y.name)); });
    return '<div class="sp-cards">' + winners.map(function (w) {
        return '<div class="sp-card-row" style="--dot:' + esc(storeColor(w.store_id)) + '">'
          + '<span class="sp-dot"></span>'
          + '<span class="sp-card-n">' + esc(w.name) + '</span>'
          + '<span class="sp-hist-lbl">' + esc(storeName(w.store_id)) + '</span>'
          + '<span class="sp-card-v">' + money(w.earned || rate) + '</span></div>';
      }).join('') + '</div>'
      + '<div class="sp-step-actions">'
      +   '<button class="gx-btn" data-act="cards">Copy buy list</button>'
      +   '<button class="gx-btn" data-act="printcards">Print</button>'
      + '</div>';
  }

  async function fileReport(btn) {
    if (!canEdit()) { $('#btnAuth').click(); return; }
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
      var r = await ENG.jsonp('buildReport', { token: (session() || {}).token, id: $('#repProgram').value });
      if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
      btn.textContent = 'Saved to Drive';
      btn.insertAdjacentHTML('afterend', ' <a class="hint" href="' + esc(r.url) + '" target="_blank" rel="noopener">open ' + esc(r.name) + '</a>');
    } catch (err) {
      btn.textContent = 'Failed — ' + (err.message || err);
      console.error('[spiff] report failed:', err);
    }
    setTimeout(function () { btn.disabled = false; }, 1500);
  }

  function copyEmail(btn) {
    /* #repMail is a rich, editable block, so selecting it and copying puts the layout on the
       clipboard (HTML) as well as the text — what pastes into Gmail looks like the page. */
    btn.textContent = copyRich($('#repMail')) ? 'Copied' : 'Select and copy manually';
    setTimeout(function () { btn.textContent = 'Copy email'; }, 2000);
  }

  /* --------------------------------------------------------------- history
   *
   * The lookup surface: "what did we run 9 pay periods ago", "last time we did a Wyld
   * SPIFF". Grouped by month so a period reads as a unit, and the same record modal
   * opens from here — this is where legacy records get corrected, so the fix is one
   * click from the thing that looks wrong.
   */

  function wireHistory() {
    ['hSearch', 'hVendor', 'hYear', 'hSuspect'].forEach(function (id) {
      var el = $('#' + id);
      if (el) el.addEventListener('input', renderHistory);
    });
    $('#hList').addEventListener('click', function (e) {
      var row = e.target.closest('[data-id]');
      if (row) openProgram(row.dataset.id);
    });
  }

  function fillHistoryFilters() {
    var vendors = Object.create(null), years = Object.create(null);
    state.programs.forEach(function (p) {
      if (p.vendor) vendors[p.vendor] = 1;
      if (p.start_date) years[p.start_date.slice(0, 4)] = 1;
    });
    $('#hVendor').innerHTML = '<option value="">All brands</option>'
      + Object.keys(vendors).sort().map(function (v) { return '<option>' + esc(v) + '</option>'; }).join('');
    $('#hYear').innerHTML = '<option value="">All time</option>'
      + Object.keys(years).sort().reverse().map(function (y) { return '<option>' + esc(y) + '</option>'; }).join('');
    renderHistory();
  }

  /* ── WHAT HISTORY SHOWS FOR ONE PROGRAM ───────────────────────────────────────────────────
     Recorded actuals when a person has recorded them; otherwise the measurement frozen when the
     program closed. Sky, 2026-09-15: the Mule Dank Tank program closed and History read 0 sold,
     0 hit, $0 — while its frozen measurement held 168 units and 20 budtenders earning $500.

     Since the same day the engine RECORDS them on its own (Sky: "we shouldn't rely on a human to
     remember that") — recordMeasuredActuals_ runs hourly, straight after the freeze. So this
     fallback covers the hour before that run, and the cases it deliberately leaves to a person: a
     measurement missing a store, or one that measured zero.

     ROI is the Calculator's identity, the same one pullActuals uses:
       (units sold − baseline units) × cost per unit − what was paid. */
  function histFigures(p) {
    var a = p.actual_json;
    if (a && (a.units_sold != null || a.bts_hit != null || a.roi != null)) {
      return { sold: Number(a.units_sold) || 0, hit: Number(a.bts_hit) || 0,
               rate: Number(a.spiff_amount) || Number((p.payout_json || {}).amount) || 0,
               paid: (Number(a.bts_hit) || 0) * (Number(a.spiff_amount) || Number((p.payout_json || {}).amount) || 0),
               roi: Number(a.roi) || 0, measured: false, recorded: true };
    }
    var s = p.progress_json;
    /* A measurement of ZERO units is not shown as a result. On a program that ran, zero almost
       always means its product filter matches nothing any more (Green Cross, Aug 2025, measures 0
       against goals of 616), and "measured — 0 sold" would state a fact that is really a broken
       filter. Nothing recorded and nothing credible measured stays plain zeros, claiming nothing. */
    if (s && s.stores && s.stores.length && Number(s.units) > 0) {
      var units = Number(s.units) || 0, paid = Number(s.earned) || 0;
      var base = Number((p.baseline_json || {}).units) || 0, cost = Number((p.cost_json || {}).per_unit) || 0;
      return { sold: units, hit: Number(s.earners) || 0,
               rate: Number(s.rate) || Number((p.payout_json || {}).amount) || 0, paid: paid,
               roi: Math.round(((units - base) * cost - paid) * 100) / 100,
               measured: true, recorded: false, partial: (s.partial || []).length };
    }
    return { sold: 0, hit: 0, rate: Number((p.payout_json || {}).amount) || 0, paid: 0, roi: 0,
             measured: false, recorded: false };
  }

  function renderHistory() {
    var q       = ($('#hSearch').value || '').trim().toLowerCase();
    var vendor  = $('#hVendor').value;
    var year    = $('#hYear').value;
    var suspect = $('#hSuspect').checked;

    var list = state.programs.filter(function (p) {
      var a = p.actual_json;
      if (suspect && !(a && ((a.duplicate_of || []).length || a.rate_changed))) return false;
      if (vendor && p.vendor !== vendor) return false;
      if (year && (p.start_date || '').slice(0, 4) !== year) return false;
      if (q) {
        var hay = ((p.vendor || '') + ' ' + (p.program_name || '') + ' ' + (p.title || '')).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });

    // Totals answer "what has this vendor cost us and returned" without opening anything.
    var t = list.reduce(function (acc, p) {
      var f = histFigures(p);
      acc.units  += f.sold;
      acc.spend  += f.paid;
      acc.roi    += f.roi;
      return acc;
    }, { units: 0, spend: 0, roi: 0 });

    $('#hStats').innerHTML =
        statTile(list.length.toLocaleString(), list.length === 1 ? 'program on record' : 'programs on record', '')
      + statTile(t.units.toLocaleString(), 'units sold', '')
      + statTile(money(t.spend), 'paid in SPIFF', '')
      + statTile((t.roi >= 0 ? '+' : '') + money(t.roi), 'net return', t.roi < 0 ? 'is-neg' : 'is-pos');

    if (!list.length) {
      $('#hList').innerHTML = '<div class="sp-hist-empty">Nothing matches those filters.</div>';
      return;
    }

    // Group by month — a pay period lives inside one, and it makes "9 periods ago"
    // countable by eye.
    var groups = Object.create(null);   // keys are YYYY-MM, but no map earns a prototype
    sortPrograms(list).forEach(function (p) {
      var k = p.start_date ? p.start_date.slice(0, 7) : 'No period';
      (groups[k] = groups[k] || []).push(p);
    });

    var keys = Object.keys(groups).sort(function (a, b) {
      if (a === 'No period') return 1;
      if (b === 'No period') return -1;
      return b.localeCompare(a);
    });

    /* Each month carries its own totals in the sticky header. Scrolling to "9 periods ago"
       and seeing what that month cost and returned is the question this screen exists for —
       having to add the rows up by eye would defeat it. */
    $('#hList').innerHTML = keys.map(function (k) {
      var g = groups[k];
      var m = g.reduce(function (acc, p) {
        var f = histFigures(p);
        acc.spend += f.paid;
        acc.roi   += f.roi;
        return acc;
      }, { spend: 0, roi: 0 });
      return '<div class="sp-month"><h3>' + esc(monthLabel(k)) + '</h3>'
        + '<span class="sp-month-sum">' + g.length + ' program' + (g.length === 1 ? '' : 's')
        +   ' &middot; ' + money(m.spend) + ' paid &middot; ' + (m.roi >= 0 ? '+' : '') + money(m.roi) + '</span></div>'
        + '<div class="sp-hist-list">' + g.map(histRow).join('') + '</div>';
    }).join('');
  }


  function monthLabel(k) {
    if (k === 'No period') return 'No period recorded';
    var m = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    var parts = k.split('-');
    return m[Number(parts[1]) - 1] + ' ' + parts[0];
  }

  function histRow(p) {
    var a    = p.actual_json || {};
    var f    = histFigures(p);
    var rate = f.rate;
    var tgt  = (p.target_json || {}).units || 0;
    var sold = f.sold;
    var d    = tgt ? sold - tgt : null;
    var dupe = (a.duplicate_of || []).length;

    var flag = '';
    if (dupe) flag = '<span class="sp-flag is-bad" title="Identical actuals to '
      + esc(a.duplicate_of.join(', ')) + '">actuals match ' + esc(a.duplicate_of.join(', ')) + ' &mdash; verify</span>';
    else if (a.rate_changed) flag = '<span class="sp-flag is-warn">rate ' + money((p.payout_json || {}).amount)
      + ' &rarr; ' + money(a.spiff_amount) + '</span>';
    else if (f.measured) flag = '<span class="sp-flag is-warn" title="Measured from Dutchie when the program closed. '
      + (f.partial ? 'A store did not answer, so these are NOT recorded automatically — open the program and re-measure it.'
                   : 'They are recorded automatically within the hour.') + '">measured'
      + (f.partial ? ' (' + f.partial + ' store' + (f.partial === 1 ? '' : 's') + ' missing)' : '')
      + ' &mdash; not yet recorded</span>';

    /* NO "corrected by" PILL (Sky, 2026-09-11). It marked the Calculator-era records Sky fixed by
       hand while History was being reconciled; with that done, nearly every row carried it and it
       told nobody anything. edited_by is still stamped on the record — this is display only. */
    return '<div class="sp-hist-row' + (dupe ? ' is-suspect' : '')
      + '" data-id="' + esc(p.program_id) + '" tabindex="0" role="button">'
      + '<div><div class="sp-hist-n">' + esc(programLabel(p)) + '</div>'
      +   '<div class="sp-hist-s">' + esc(p.vendor) + ' &middot; '
      +     esc(p.start_date ? prettyDay(p.start_date) : '—') + ' &rarr; '
      +     esc(p.end_date ? prettyDay(p.end_date) : '—') + '</div>'
      +   (flag ? '<div>' + flag + '</div>' : '')
      + '</div>'
      + '<div class="num"><b>' + sold.toLocaleString() + '</b> <span class="sp-hist-lbl">sold</span>'
      +   (d == null ? '' : ' <span class="sp-delta ' + (d >= 0 ? 'up' : 'down') + '">' + (d >= 0 ? '+' : '') + d.toLocaleString() + '</span>') + '</div>'
      + '<div class="num"><b>' + f.hit + '</b> <span class="sp-hist-lbl">hit &times; ' + money(rate) + '</span></div>'
      + '<div class="num sp-money ' + (f.roi < 0 ? 'is-neg' : 'is-pos') + '"><b>'
      +   (f.roi >= 0 ? '+' : '') + money(f.roi) + '</b> <span class="sp-hist-lbl">ROI</span></div>'
      + '</div>';
  }

  /* -------------------------------------------------------------- progress
   *
   * The budtender matrix the SPIFF_Sales Report builds by hand — six Dutchie exports
   * pasted into six tabs. Here it is one call.
   *
   * NOT A TAB SINCE 2026-09-08. It renders into #calcLive on the Calculator, scoped to the
   * program open there. The machinery below is unchanged — per-store parallel pulls, windowed
   * to stay under the 60s /exec ceiling, progressive paint, per-store retry — because none of
   * that had anything to do with being a tab. What went is the picker asking which program.
   */

  function wireProgress() {
    /* No picker to wire any more — the section follows the program on screen. */
    /* Refresh means REFRESH: it goes past the cache, or the one control that exists to get newer
       numbers would hand back the same ones it just showed. */
    $('#pgRefresh').addEventListener('click', function () { loadProgress({ force: true }); });
    /* Retry is delegated: the card it lives on is replaced on every repaint. Retrying ONE
       store re-pulls only that store — re-running the whole grid to fix one card would
       throw away five good results and cost another full round of Dutchie calls. */
    $('#pgBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-retry]');
      if (b) pullOneStore(b.dataset.retry);
    });
  }


  // Cost is per store AND per volume: measured 9s for a quiet store across a whole
  // month, 49s for a busy one, and Google terminates /exec near 60s. So: stores run in
  // parallel, each walking its own date windows sequentially, and the grid fills in as
  // results land instead of blocking on the slowest store.
  var PROGRESS_WINDOW_DAYS = 10;
  /* How many stores a pull has in flight at once, and how many times it re-asks the ones that
     refuse. Six-wide was the default because Promise.all makes it the easy thing to write, not
     because anything measured it. */
  var PULL_LANES = 2;
  var PULL_RETRIES = 2;

  /* ── RUN fn OVER items, PULL_LANES AT A TIME ─────────────────────────────────────────────────
     Why it is a ceiling and not a preference (measured 2026-09-15): every GX web app and trigger
     runs as ONE Google account, and Google lets an account run 30 executions at once. A six-store
     Promise.all here is six SPIFF executions, each calling GX Core — twelve slots from one click,
     repeated for every date window. That afternoon the suite peaked at 114 simultaneous, and
     everyone's screens waited in the queue behind it, not just SPIFF's. fn must catch its own
     failures, as pullOneStore and pullReferenceFor do; one store refusing must not stop the rest. */
  async function inLanes(items, fn) {
    var next = 0;
    async function lane() {
      while (next < items.length) { var it = items[next++]; await fn(it); }
    }
    var lanes = [];
    for (var i = 0; i < Math.min(PULL_LANES, items.length); i++) lanes.push(lane());
    await Promise.all(lanes);
  }

  /* Los Angeles wall-clock stamp, the same 'yyyy-MM-dd HH:mm:ss' shape the engine writes into
     refreshed_at, so the two compare as strings whatever time zone this browser is in. */
  function laStamp(ms) {
    try {
      var parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(new Date(ms)).reduce(function (o, x) { o[x.type] = x.value; return o; }, {});
      return parts.year + '-' + parts.month + '-' + parts.day + ' ' + parts.hour + ':' + parts.minute + ':' + parts.second;
    } catch (e) { return ''; }
  }

  /* ── A RUNNING PROGRAM OPENS ON THE HOURLY FIGURES (2026-09-15) ─────────────────────────────
     Opening a running program used to pull all six stores live, every time: at a 10-day window
     that is 12+ engine calls and as many GX Core calls, fanned out six wide. On 2026-09-15 those
     bursts lined up minute for minute with the spikes that pushed the shared Google account past
     its 30-at-once ceiling, and SPIFF calls ran 60-184 seconds.

     The engine already measures every active program hourly (the same rows the landing page, GX
     Crew and the kiosks read), so the grid opens on those, SAYS they are the hourly figures and
     when they are from, and Refresh pulls live. Per store, deliberately:
       · a store is taken from the cache only when its rows are for THIS window — a program whose
         dates were edited since the last sweep is a different measurement;
       · a store with no cached rows is pulled live. No rows cannot tell "sold nothing" from "not
         measured yet", and a missing store must never read as a zero;
       · rows older than PG_HOURLY_MAX_AGE_MS are not used at all — an hourly job that has stopped
         must not leave a running program's grid quietly frozen.
     Returns { results, at } or null. */
  var PG_HOURLY_MAX_AGE_MS = 2 * 60 * 60 * 1000;

  /* '2026-09-15 13:56:09' → '1:56 PM'. The stamp is already Los Angeles time, so this only reads it. */
  function clockLabel(stamp) {
    var m = String(stamp || '').match(/ (\d{2}):(\d{2})/);
    if (!m) return '';
    var h = Number(m[1]);
    return (h % 12 || 12) + ':' + m[2] + (h < 12 ? ' AM' : ' PM');
  }

  function hourlyResultsFor(prog, stores) {
    var g = progCache && progCache[prog.program_id];
    if (!g || !(g.rows || []).length) return null;
    var oldestOk = laStamp(Date.now() - PG_HOURLY_MAX_AGE_MS);
    if (!oldestOk) return null;
    var rate = (prog.payout_json || {}).amount || 0;
    var byStore = Object.create(null), oldest = '';
    g.rows.forEach(function (row) {
      if (String(row.start_date) !== String(prog.start_date) || String(row.end_date) !== String(prog.end_date)) return;
      var at = String(row.refreshed_at || '');
      if (!at || at < oldestOk) return;
      (byStore[row.store_id] || (byStore[row.store_id] = [])).push(row);
    });
    var results = Object.create(null), n = 0;
    stores.forEach(function (st) {
      var rows = byStore[st];
      if (!rows || !rows.length) return;
      /* The TARGET is today's, not the sweep's: a goal pinned since the last hour must show on
         the grid at once. Same rule as sellthrough_ in the engine — the store's per-budtender goal,
         else its store target split across whoever sold. */
      var tj = prog.target_json || {};
      var t = Number((tj.per_bt || {})[st]) || 0;
      if (!t) t = Math.round((Number((tj.by_store || {})[st]) || 0) / rows.length);
      var units = 0, hit = 0;
      var list = rows.map(function (row) {
        var u = Number(row.units) || 0;
        var h = t > 0 && u >= t;
        units += u; if (h) hit++;
        var at = String(row.refreshed_at || '');
        if (!oldest || at < oldest) oldest = at;
        return { name: row.name, employee_id: row.employee_id || '', display_name: row.display_name || '',
                 store_id: st, units: u, revenue: 0, target: t, hit: h };
      }).sort(function (a, b) { return b.units - a.units; });
      results[st] = { ok: true, store_id: st, from: prog.start_date, to: prog.end_date,
                      target: t, rate: rate, rows: list, units: units, hit: hit,
                      budtenders: list.length, hourly: true };
      n++;
    });
    return n ? { results: results, at: oldest } : null;
  }

  function dateWindows(from, to, days) {
    var out = [], cur = from;
    while (cur <= to) {
      var end = addDays(cur, days - 1);
      if (end > to) end = to;
      out.push([cur, end]);
      cur = addDays(end, 1);
    }
    return out.length ? out : [[from, to]];
  }

  function addDays(d, n) {
    var p = d.split('-');
    var dt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n);
    return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
  }

  async function pullStore(id, store, windows, onPartial) {
    var merged = null;
    for (var i = 0; i < windows.length; i++) {
      var r = await ENG.jsonp('sellthrough',
        { token: (session() || {}).token, id: id, store: store, from: windows[i][0], to: windows[i][1] },
        { timeoutMs: 65000, retries: 1 });
      if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
      merged = merged ? mergeWindow(merged, r) : r;
      if (onPartial) onPartial(merged);
    }
    return merged;
  }

  // Same person can appear in several windows; sum them, then re-decide who hit.
  function mergeWindow(a, b) {
    /* Keyed on the budtender NAME from Dutchie -- data we do not control. On a plain object,
       k="constructor" makes `!by[k]` false because the INHERITED member is truthy, so the
       initializer is skipped and the += lands on the Object constructor itself. This is the
       frontend twin of the same merge in the engine; both are null-prototype now. */
    var by = Object.create(null);
    a.rows.concat(b.rows).forEach(function (e) {
      var k = e.name;
      if (!by[k]) by[k] = { name: e.name, employee_id: e.employee_id, store_id: e.store_id, units: 0, revenue: 0, target: e.target };
      by[k].units   += e.units;
      by[k].revenue += e.revenue;
    });
    var rows = Object.keys(by).map(function (k) { return by[k]; });
    var hit = 0, units = 0;
    rows.forEach(function (e) {
      e.hit = e.target > 0 && e.units >= e.target;
      if (e.hit) hit++;
      units += e.units;
    });
    rows.sort(function (x, y) { return y.units - x.units; });
    return { ok: true, store_id: a.store_id, from: a.from, to: b.to, target: a.target, rate: a.rate,
             rows: rows, units: units, hit: hit, budtenders: rows.length };
  }

  /* Kept so Refresh and a per-store Retry can re-enter without re-picking the program. */
  var pgRun = null;

  /* ── A CLOSED PROGRAM'S NUMBERS CANNOT CHANGE, SO STOP RE-BUYING THEM ──
     Sky, 2026-08-31: "it would be smart to cache the previous program progress data for quicker
     load times, it's not a lot of data to save." Opening a past program costs six stores' worth of
     Dutchie windows — measured 9s for a quiet store and 49s for a busy one — to arrive at figures
     that have not moved since the day it closed.

     ONLY CLOSED PROGRAMS ARE CACHED, and that is the whole safety argument. A draft or an active
     one is a live measurement whose value IS its freshness; serving yesterday's ticks for a running
     SPIFF is the same class of error as the kiosk drawing on a closed one.

     DELIBERATELY BROWSER-LOCAL, not written back to the shared `spiff_progress` cache. That cache
     is what GX Crew pays people from and what the Leaderboard kiosks draw, and the only way for a
     browser to fill it would be a route that accepts client-supplied earnings — a page could then
     post any number it liked into a payroll screen. The engine already refreshes a named closed
     program server-side when a vendor report needs one (refreshSpiffProgress_ takes `only`
     whatever the status); this is a convenience in front of that, not a replacement for it. */
  var PG_CACHE_KEY = 'gx.spiff.progress.v1';
  var PG_CACHE_MAX = 12;                  // a dozen programs of six store rows — kilobytes

  function pgCacheRead(id) {
    try {
      var all = JSON.parse(localStorage.getItem(PG_CACHE_KEY) || '{}');
      var hit = all[id];
      /* Tied to the WINDOW as well as the id. A program whose dates were corrected is a different
         measurement, and silently serving the old one under the new window is precisely the kind
         of wrong-but-plausible number this app exists to stop. */
      return hit && hit.v === 1 ? hit : null;
    } catch (e) { return null; }          // private mode, cleared storage, quota — all mean "no cache"
  }

  function pgCacheWrite(prog, results) {
    try {
      var all = JSON.parse(localStorage.getItem(PG_CACHE_KEY) || '{}');
      all[prog.program_id] = { v: 1, at: new Date().toISOString(),
                               from: prog.start_date, to: prog.end_date, results: results };
      var keys = Object.keys(all);
      if (keys.length > PG_CACHE_MAX) {
        keys.sort(function (a, b) { return String(all[a].at) < String(all[b].at) ? -1 : 1; })
            .slice(0, keys.length - PG_CACHE_MAX)
            .forEach(function (k) { delete all[k]; });
      }
      localStorage.setItem(PG_CACHE_KEY, JSON.stringify(all));
    } catch (e) { /* a cache that cannot be written is not an error worth showing anybody */ }
  }

  /* THE PROGRAM ON SCREEN, not a picker. The picker was the Progress tab's whole reason to
     exist — a tab has to ask which program it is about; a section of one does not. */
  async function loadProgress(opts) {
    var id = calc.editingId;
    if (!id) return;
    var prog = state.programs.filter(function (x) { return x.program_id === id; })[0];
    if (!prog) return;
    if (!prog.start_date || !prog.end_date) {
      $('#pgBody').innerHTML = '<div class="sp-notice is-warn"><span class="sp-notice-l">No dates</span>'
        + 'This program has no date range. Pick a program date above and save.</div>';
      $('#pgStats').innerHTML = ''; $('#pgNote').textContent = '';
      return;
    }

    var stores  = prog.stores_json || [];
    /* A RUNNING program is measured up to TODAY, not to its end date (2026-09-15). The days after
       today have no sales, and asking for them anyway was a whole extra call per store — half of
       every pull, a week into a fortnight — each one a SPIFF and a GX Core execution. */
    var today   = laStamp(Date.now()).slice(0, 10);
    var until   = (prog.status === 'active' && today && today >= prog.start_date && today < prog.end_date)
      ? today : prog.end_date;
    var windows = dateWindows(prog.start_date, until, PROGRESS_WINDOW_DAYS);
    var force   = !!(opts && opts.force);

    /* A closed program we have already measured, on the same window, renders straight away. */
    var cached = (!force && prog.status === 'closed') ? pgCacheRead(id) : null;
    if (cached && cached.from === prog.start_date && cached.to === prog.end_date
        && stores.every(function (st) { return cached.results[st]; })) {
      pgRun = { prog: prog, id: id, windows: windows, stores: stores,
                results: cached.results, failed: Object.create(null),
                pulling: Object.create(null), done: true, cachedAt: cached.at };
      renderPgLive(prog, windows, stores);
      paintProgress();
      return;
    }

    /* A running program opens on the hourly figures; only the stores they do not cover are
       pulled. Refresh (force) pulls every store live. See hourlyResultsFor. */
    var hourly = null;
    if (!force && prog.status === 'active') {
      if (!progCache && progCacheP) { try { await progCacheP; } catch (e) {} }
      if (calc.editingId !== id) return;          // another program was opened while we waited
      hourly = hourlyResultsFor(prog, stores);
    }

    pgRun = { prog: prog, id: id, windows: windows, stores: stores,
              results: hourly ? hourly.results : Object.create(null),
              failed: Object.create(null), pulling: Object.create(null),
              hourlyAt: hourly ? hourly.at : '' };
    var toPull = stores.filter(function (st) { return !pgRun.results[st]; });
    toPull.forEach(function (st) { pgRun.pulling[st] = 1; });

    renderPgLive(prog, windows, stores);
    paintProgress();

    var run = pgRun;
    await inLanes(toPull, function (st) { return pgRun === run ? pullOneStore(st) : null; });
    if (pgRun !== run) return;
    pgRun.done = true;
    paintProgress();

    /* Saved only when the program is closed AND every store came back. A part-failed pull cached
       would freeze one store's error into the record of a program that is finished — and the
       missing store would look like a store that sold nothing. */
    if (prog.status === 'closed' && !Object.keys(pgRun.failed).length
        && stores.every(function (st) { return pgRun.results[st]; })) {
      pgCacheWrite(prog, pgRun.results);
    }
  }

  /* One store's pull, isolated. Its own catch means a store that fails takes its own card
     down and nothing else -- the whole point of per-store failure. */
  async function pullOneStore(st) {
    if (!pgRun) return;
    var run = pgRun;
    delete run.failed[st];
    run.pulling[st] = 1;
    paintProgress();
    try {
      var r = await pullStore(run.id, st, run.windows, function (partial) {
        if (pgRun !== run) return;         // a newer pull started; drop this one's paint
        run.results[st] = partial;
        run.pulling[st] = run.windows.length > 1 ? 1 : 0;
        paintProgress();
      });
      if (pgRun !== run) return;
      run.results[st] = r;
    } catch (err) {
      if (pgRun !== run) return;
      run.failed[st] = err.message || String(err);
    }
    delete run.pulling[st];
    paintProgress();
  }

  function renderPgLive(prog, windows, stores) {
    var live = $('#pgLive');
    if (live) {
      var running = prog.status === 'active';
      var left = running && prog.end_date ? ' · ' + daysLeftLabel(prog.end_date) : '';
      live.innerHTML = running
        ? '<span class="sp-pg-live"><span class="sp-live-dot"></span>running' + esc(left) + '</span>'
        : '<span class="sp-chip is-' + esc(prog.status) + '">' + esc(prog.status) + '</span>';
    }
    var pulled = $('#pgPulled');
    if (pulled) pulled.textContent = 'Dutchie, ' + stores.length + ' store'
      + (stores.length === 1 ? '' : 's') + ' × ' + windows.length + ' window'
      + (windows.length === 1 ? '' : 's');
  }

  function paintProgress() {
    if (!pgRun) return;
    var run = pgRun, prog = run.prog, stores = run.stores;
    var rate = (prog.payout_json || {}).amount || 0;
    var target = (prog.target_json || {}).units || 0;
    var plannedBts = (prog.target_json || {}).budtenders || 0;

    var units = 0, hit = 0, bts = 0, back = 0;
    stores.forEach(function (st) {
      var r = run.results[st];
      if (!r) return;
      units += r.units; hit += r.hit; bts += withRoster(st, r).length;
      if (!run.pulling[st] && !run.failed[st]) back++;
    });
    var btsAll = plannedBts || bts;

    /* PER-UNIT PAYS ON VOLUME, so the flat program's stats are not just unhelpful for it — they
       are wrong. "Earned so far" as hit × rate reads $0 for a program that owes real money, and
       "budtenders at their target" counts against a threshold that does not exist: a per-unit
       SPIFF has no individual goal to clear, everyone who sold anything has earned.
       Portland Heights, 2026-09-02: $0.75 a unit across 242 units, and this strip would have
       shown $0 earned and 0 of 38 at target while the payout was $181.50. */
    var perUnit = normalModel((prog.payout_json || {}).model || prog.payout_type) === 'per_unit';
    /* PER UNIT, ONCE AT GOAL (Tawny's bug, 2026-11-24): every unit pays, but only for budtenders
       who reached their store's goal. Shown like flat — "at target" is the real question again —
       with the money counted per unit over the people who are there. */
    var gated   = afterGoal(prog);
    var unitsAtGoal = 0;
    if (gated) stores.forEach(function (st) {
      var r = run.results[st];
      if (r) unitsAtGoal += (r.rows || []).reduce(function (n, x) { return n + (x.hit ? x.units : 0); }, 0);
    });
    var earned  = gated ? unitsAtGoal * rate : perUnit ? units * rate : hit * rate;
    var sellers = 0;
    if (perUnit) stores.forEach(function (st) {
      var r = run.results[st];
      if (r) sellers += (r.rows || []).filter(function (x) { return x.units > 0; }).length;
    });
    if (gated) perUnit = false;     // from here on it reads as a goal program, see liveRail/pgCard

    var missing = stores.length - back;
    var win = dayOfWindow(prog.start_date, prog.end_date);

    /* ── THE TOTALS ARE PUBLISHED, NOT PAINTED ────────────────────────────────────────────────
       They used to go straight into #pgStats here. The program bar shows the same four figures
       for every status, so a running program was stating each of them twice on one screen — and
       the lower copy was the reason you had to scroll past a screenful of numbers to reach the
       store cards. paintProgress still OWNS the arithmetic; it hands the answer up rather than
       letting the bar recompute it, because two computations of "how many units" is how a brand
       gets billed the wrong one.
       Totals cover only the stores that came back, and `missing` travels with them so the bar's
       pace figure can say so — a shortfall that is really an absent store must not read as units
       nobody sold. */
    pgRun.tot = {
      units: units, target: target, hit: hit, btsAll: btsAll,
      earned: earned, committed: perUnit || gated ? 0 : btsAll * rate,
      perUnit: perUnit, afterGoal: gated, unitsAtGoal: unitsAtGoal, sellers: sellers, rate: rate,
      back: back, missing: missing,
      day: win ? win.day : 0, days: win ? win.days : 0
    };

    /* SAY WHEN THE NUMBERS ARE REMEMBERED RATHER THAN MEASURED. A cached figure and a live one
       look identical on screen, and "is this current?" is the first question anyone asks of a
       progress grid. The stamp itself is in the bar's meta line, beside the figures it qualifies
       and next to Refresh; what stays here is the explanation of what that stamp MEANS, on the ⓘ,
       where it costs nothing until somebody wants it. */
    var info = $('#pgInfo');
    if (info) {
      info.innerHTML = '&#9432;';
      info.title = 'Green means that person has already earned the bounty.'
        + (missing > 0
            ? ' Totals cover the ' + back + ' store' + (back === 1 ? '' : 's') + ' that '
              + (back === 1 ? 'has' : 'have') + ' come back, so they undercount.'
            : '')
        + (pgRun.cachedAt
            ? ' These are saved figures from ' + String(pgRun.cachedAt).slice(0, 10)
              + ' — this program is closed, so they cannot have moved. Refresh re-pulls from Dutchie.'
            : (pgRun.hourlyAt && stores.some(function (st) { return (pgRun.results[st] || {}).hourly; }))
              ? ' These are hourly figures — the engine re-measures running programs every hour.'
                + ' Refresh pulls live from Dutchie.'
              : '');
    }

    $('#pgBody').innerHTML = '<div class="sp-pg-grid">' + stores.map(pgCard).join('') + '</div>';

    /* The bar reads pgRun.tot, which only exists once this has run. */
    renderProgramBar();

    /* The Programs hero reads the same run, so it has to repaint as stores land — otherwise the
       landing page keeps showing an empty bar while Progress fills in behind it. Guarded on the
       panel existing rather than on which tab is showing: repainting a hidden panel is cheap and
       means switching back to Programs never shows a stale hero. */
    if ($('#progRunning') && state.programs.length) renderPrograms();
  }

  function pgStat(value, label, frac, cls) {
    return '<div class="sp-pgstat ' + cls + '"><div class="sp-pgstat-v">' + value + '</div>'
      + '<div class="sp-pgstat-l">' + esc(label) + '</div>'
      + (frac == null ? ''
         : '<div class="sp-pgstat-bar"><i style="width:' + Math.max(0, Math.min(100, frac * 100)).toFixed(1) + '%"></i></div>')
      + '</div>';
  }

  function pgCard(st) {
    var run = pgRun;
    var col = storeColor(st), name = storeName(st);
    var head = '<span class="sp-dot"></span><b>' + esc(name) + '</b>';

    /* FAILED -- keeps its own card and its own retry. The other five stay live. */
    if (run.failed[st]) {
      return '<div class="sp-pgcard is-failed" style="--dot:' + esc(col) + '">'
        + '<div class="sp-pgcard-h"><div class="sp-pgcard-t">' + head
        +   '<span class="sp-pgcard-state is-bad">failed</span></div></div>'
        + '<div class="sp-pg-fail"><p>' + esc(run.failed[st])
        +   ' Totals above exclude ' + esc(name) + ', so they undercount.</p>'
        +   '<button class="gx-btn" data-retry="' + esc(st) + '">Retry this store</button></div>'
        + '</div>';
    }

    var r = run.results[st];

    /* PULLING with nothing yet -- skeleton geometry matching a real card, so the layout
       does not jump when the data lands. No spinner, no "Loading…" string. */
    if (!r) {
      return '<div class="sp-pgcard" style="--dot:' + esc(col) + '">'
        + '<div class="sp-pgcard-h"><div class="sp-pgcard-t">' + head
        +   '<span class="sp-pgcard-state">pulling…</span></div>'
        +   '<div class="sp-pgbar is-pulling"><i style="width:50%"></i></div>'
        +   '<div class="sp-pgcard-f"><span>pulling from Dutchie…</span><span></span></div></div>'
        + '<div class="sp-pgcard-b">'
        +   '<div class="sp-skel" style="height:34px;margin:2px"></div>'
        +   '<div class="sp-skel" style="height:34px;margin:2px"></div>'
        +   '<div class="sp-skel" style="height:34px;margin:2px"></div>'
        + '</div></div>';
    }

    var partial = !!run.pulling[st];
    var per = r.target || 0;
    /* Everyone at the store, sellers first, then the people at 0 — see withRoster. The headcount
       and the store goal follow it: "0 of 4 hit" against four sellers read as if the store had
       four people, when two more were on the floor at zero. */
    var all = withRoster(st, r);
    var goal = per * (all.length || 0);
    var frac = goal ? r.units / goal : 0;
    var ahead = goal ? r.units >= goal : false;
    /* A per-unit program has no individual target, so "0 of 6 hit" and a bar against a goal of
       zero describe a threshold nobody was ever set. The card shows what it is paying instead. */
    var cardGated   = afterGoal(run.prog);
    var cardPerUnit = !cardGated && normalModel((run.prog.payout_json || {}).model || run.prog.payout_type) === 'per_unit';
    var cardRate    = (run.prog.payout_json || {}).amount || 0;
    var earning     = (r.rows || []).filter(function (e) { return e.units > 0; }).length;
    /* Per unit once at goal: the goal card, plus what those at goal are owed (every unit × rate). */
    var gatedOwed   = (r.rows || []).reduce(function (n, e) { return n + (e.hit ? e.units * cardRate : 0); }, 0);

    var rows = all.length
      ? all.map(function (e) {
          var short = (e.target || 0) - e.units;
          /* Per unit, anyone who sold is earning — and what they are owed is the useful figure,
             not how far they are from a target that does not exist. */
          var earns = cardPerUnit && e.units > 0;
          return '<div class="sp-bt' + (earns || e.hit ? ' is-hit' : '') + '">'
            + '<span class="sp-bt-av">' + esc(initials(personName(e))) + '</span>'
            + '<span class="sp-bt-n" title="' + esc(e.name) + '">' + esc(personName(e)) + '</span>'
            + (cardPerUnit
                ? (earns ? '<span class="sp-bt-d is-earn">' + money(e.units * cardRate) + '</span>' : '')
                : cardGated && e.hit
                ? '<span class="sp-bt-d is-earn">' + money(e.units * cardRate) + '</span>'
                : (!e.hit && short > 0 ? '<span class="sp-bt-d">&minus;' + short + '</span>' : ''))
            + '<span class="sp-bt-u">' + e.units.toLocaleString() + '</span>'
            + '</div>';
        }).join('')
      : '<div class="sp-bt"><span class="sp-bt-n">No matching sales yet</span></div>';

    return '<div class="sp-pgcard' + (ahead ? ' is-ahead' : '') + '" style="--dot:' + esc(col) + '">'
      + '<div class="sp-pgcard-h"><div class="sp-pgcard-t">' + head
      +   '<span class="sp-pgcard-u">' + r.units.toLocaleString() + ' units</span></div>'
      /* No bar without a goal to draw it against — an empty track reads as "nothing sold". */
      +   (cardPerUnit && !goal ? ''
            : '<div class="sp-pgbar' + (partial ? ' is-pulling' : '') + '"><i style="width:'
              + Math.max(0, Math.min(100, frac * 100)).toFixed(1) + '%"></i></div>')
      +   '<div class="sp-pgcard-f">'
      +     (cardPerUnit
            ? '<span class="done">' + earning + ' of ' + all.length + ' earning</span>'
              + '<span>' + money(r.units * cardRate) + '</span>'
            : '<span class="' + (r.hit === all.length && all.length ? 'done' : '') + '">'
              + r.hit + ' of ' + all.length + ' hit</span>'
              + '<span>' + (cardGated ? money(gatedOwed) + (per ? ' · goal ' + per : '')
                            : (per ? per + ' each' : '')) + '</span>')
      +   '</div></div>'
      + '<div class="sp-pgcard-b">' + rows + '</div>'
      + '</div>';
  }

  /* Two initials from a Dutchie name. Names arrive as "Zach B" or "Zach Bradley" and
     occasionally as one word, which must not produce an empty circle. */
  /* ---------------------------------------------------------- what people are CALLED
   * Dutchie only knows the legal name someone was onboarded with, so sell-through arrives as
   * "Andrew Phillips", "Christopher Carney", "Jennifer Alexander". Nineteen people on this roster
   * go by something else — Drew, Chris, Jayce, Rose, Sunshine — and Progress is a screen those
   * people read about themselves. Sky, 2026-09-03.
   *
   * DONE HERE, AT RENDER, and not by rewriting the measurement. Two of the three places a name
   * appears read a STORED snapshot (`progress_json` on the program record), written when the
   * program was measured — sometimes months ago, sometimes on a closed program that will never be
   * measured again. Baking the friendly name in at measure time would freeze whatever the roster
   * said that day; resolving on the way to the screen means correcting a name in Command Center
   * fixes every screen at once, including the closed ones. The engine applies the same rule at
   * read time for the cross-app `progress` payload GX Crew and the kiosks consume.
   *
   * The roster is fetched ONCE per session and cached, and a failure is silent: no roster means
   * every row keeps the name Dutchie gave it, which is exactly what the screen showed before. A
   * friendlier label is not worth an error banner. */
  var rosterByDutchie = null;    // null = not loaded yet; {} = loaded, or tried and failed
  /* Active staff by home store, for the zero rows on What's selling — see withRoster. Empty until
     the roster lands, and empty for good if it fails, which is exactly the grid as it was before. */
  var rosterByStore = Object.create(null);
  /* Separate from rosterByDutchie on purpose: paintBootMirror() below fills rosterByDutchie with a
     PREVIEW from yesterday's localStorage mirror before boot() has even started, and loadRoster's
     own "already loaded" guard must not mistake that preview for the real thing and skip the fetch
     that is supposed to replace it. This is set only by a real network/boot answer, success or
     failure alike — same as `rosterByDutchie = map` running unconditionally below used to be the
     only signal that a load had been attempted. */
  var _rosterLoaded = false;

  /* The parsing half of loadRoster, pulled out so a cached mirror payload can be painted through the
     exact same rule a live one is — see paintBootMirror(). Pure: given a response shaped like the
     `employees` route (or boot's `employees` slot), returns the id/name lookup map and fills
     rosterByStore as a side effect, same as the inline version this replaced always did. */
  function applyEmployeesResponse(r) {
    var map = Object.create(null), byStore = Object.create(null);
    (r && r.employees || []).forEach(function (e) {
      var id = String(e.dutchie_employee_id || '').trim();
      var friendly = String(e.display_name || '').trim();
      /* Only a name that actually DIFFERS is worth storing — mapping a name onto itself just
         makes the lookup lie about having found something. */
      if (id && friendly && nameKey(friendly) !== nameKey(e.full_name)) map[id] = friendly;
      var nk = nameKey(e.full_name);
      if (nk && friendly && nameKey(friendly) !== nk && !map['n:' + nk]) map['n:' + nk] = friendly;
      var st = String(e.home_store || '').trim();
      if (st && e.full_name) (byStore[st] || (byStore[st] = [])).push({
        name: String(e.full_name).trim(), display_name: friendly || String(e.full_name).trim(), employee_id: id });
    });
    rosterByStore = byStore;
    return map;
  }

  async function loadRoster() {
    if (_rosterLoaded) return rosterByDutchie;
    var map = Object.create(null);
    try {
      var boot = await bootOnce();
      var r = (boot && boot.ok && boot.employees) ? boot.employees
            : await ENG.jsonp('employees', { token: (session() || {}).token });
      map = applyEmployeesResponse(r);
      if (r && r.ok && Array.isArray(r.employees)) bootMirrorWrite('employees', r.employees);
    } catch (err) {
      /* Logged, not surfaced. The screen is fully usable with legal names. */
      console.warn('[spiff] roster unavailable — showing the names Dutchie reported:', err);
    }
    rosterByDutchie = map;
    _rosterLoaded = true;
    return map;
  }

  /* Painted BEFORE boot() has answered, from whatever a PRIOR visit left in the 24h local mirror —
     see the block comment on BOOT_MIRROR_KEY above. Deliberately does not touch _rosterLoaded /
     state.brandsLoading: this is a preview, and loadRoster()/loadBrandReps() must still run and
     replace it the moment the real read lands, exactly as if the mirror had never painted anything. */
  function paintBootMirror() {
    if (!state.brands) {
      var brands = bootMirrorRead('brands');
      if (brands) state.brands = brands;
    }
    if (!_rosterLoaded && !rosterByDutchie) {
      var employees = bootMirrorRead('employees');
      if (employees) rosterByDutchie = applyEmployeesResponse({ employees: employees });
    }
  }

  function nameKey(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ''); }

  /* The one name-rendering rule, used everywhere a budtender is shown on Progress.
     Order matters: a display_name the ENGINE already resolved wins (it read the roster server-side
     for this row), then our own lookup by Dutchie id, then by normalized legal name for the people
     the connector has no id for, and finally the name as Dutchie reported it. */
  function personName(e) {
    if (!e) return '';
    if (e.display_name) return e.display_name;
    var map = rosterByDutchie;
    if (map) {
      var id = String(e.employee_id || '').trim();
      if (id && map[id]) return map[id];
      var nk = nameKey(e.name);
      if (nk && map['n:' + nk]) return map['n:' + nk];
    }
    return e.name || '';
  }

  /* ---------------------------------------------------------- everyone on the floor, not just sellers
   * Sell-through only knows people who SOLD something, so a budtender with nothing yet was simply
   * absent from their store's card — Center showed four people when six work there, and the two
   * missing (its store manager and assistant manager, both at 0) looked unaccounted for rather than
   * behind. Tawny's hand-built sheet always listed them. Sky, 2026-09-09.
   *
   * DISPLAY ONLY, and that is deliberate. The zero rows are added here, at render, from the roster —
   * not in the engine's sellthrough_. That response also feeds the hourly spiff_progress cache GX
   * Crew pays from, the kiosks, and what SPIFF publishes to Core; a row there is a contract change
   * for three consumers, and a zero row pays nobody anything. Nor does it touch who hit or what
   * anyone earned: a zero row never hits and carries no money.
   *
   * Matching a roster person to a seller is by Dutchie id first, then by first + last name, because
   * Dutchie adds middle names and nicknames the roster does not ("Sareena Sunshine Gonzalez",
   * 'Jennifer "Jayce" Alexander') and some roster rows have no Dutchie id at all. A miss here shows
   * someone twice — once with their units and once at 0 — which is visible and harmless; a false
   * match would hide a person, which is the thing being fixed. */
  function nameParts(s) {
    var t = String(s == null ? '' : s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return t.length ? { first: t[0], last: t[t.length - 1] } : null;
  }

  function sameName(a, b) { return !!(a && b && a.first === b.first && a.last === b.last); }

  function withRoster(st, r) {
    var rows = (r && r.rows) || [];
    var people = rosterByStore[st] || [];
    if (!people.length) return rows;
    var ids = Object.create(null), sold = [];
    rows.forEach(function (e) {
      if (e.employee_id) ids[String(e.employee_id)] = 1;
      sold.push(nameParts(e.name));
    });
    var zeros = people.filter(function (p) {
      if (p.employee_id && ids[p.employee_id]) return false;
      var mine = [nameParts(p.name), nameParts(p.display_name)];
      return !sold.some(function (t) { return mine.some(function (m) { return sameName(m, t); }); });
    }).map(function (p) {
      return { name: p.name, display_name: p.display_name, employee_id: p.employee_id, store_id: st,
               units: 0, revenue: 0, target: (r && r.target) || 0, hit: false, rostered: true };
    });
    zeros.sort(function (a, b) { return a.display_name < b.display_name ? -1 : 1; });
    return rows.concat(zeros);
  }

  function initials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  /* ------------------------------------------------------------------ boot */
  /* Chrome is not session state: start the clock and load store colors at boot so the header is
     never showing placeholder dashes, signed in or out. */
  function startChrome() {
    if (window.GXTopNav) GXTopNav.startClock();
    /* Shared with loadShared via storesOnce — one request, whichever gets there first. */
    storesOnce().catch(function () { /* colors are a nicety */ });
  }

  /* Full-page sign-in gate. SPIFF holds compensation data, and it is heading INSIDE Inventory the way
     Price Cards did -- so it should behave like the apps it will live beside, not like a public page
     with an optional login. Uses the shared .gx-login, so it is the same sign-in as everywhere else. */
  function renderGate(errMsg) {
    hideJointLoader(false);
    document.body.classList.add('is-gated');
    var wrap = document.getElementById('authGate');
    if (!wrap) { wrap = document.createElement('div'); wrap.id = 'authGate'; document.body.appendChild(wrap); }
    wrap.className = 'gx-login';
    wrap.innerHTML =
      '<div class="gx-login-card">' +
        '<div class="gx-login-head">' +
          '<img class="gx-login-mark" src="https://greencrosscanna.github.io/greencross-gx-theme/gx-logo.png" alt="Green Cross">' +
          '<div class="gx-login-sub">SPIFF</div>' +
        '</div>' +
        '<form class="gx-login-form" id="gateForm">' +
          '<label class="gx-login-field"><span>Username</span>' +
            '<input class="gx-input" id="gateUser" autocomplete="username" required></label>' +
          '<label class="gx-login-field"><span>Password</span>' +
            '<input class="gx-input" id="gatePass" type="password" autocomplete="current-password" required></label>' +
          '<button type="submit" class="gx-btn gx-btn-green gx-login-submit">Sign in</button>' +
          '<div class="gx-login-err">' + (errMsg || '') + '</div>' +
          // Nested, say WHY the host's session did not carry over. Inside an iframe a console
          // message is effectively invisible, and "just sign in again" hides a real failure.
          (GXTopNavEmbedded() && state.gateReason
            ? '<div style="margin-top:10px;font-size:11px;color:var(--gx-text-mute)">nested sign-in: '
              + state.gateReason + '</div>'
            : '') +
        '</form>' +
      '</div>';
    document.getElementById('gateForm').addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var btn = wrap.querySelector('button'), err = wrap.querySelector('.gx-login-err');
      var u = document.getElementById('gateUser').value.trim();
      var pw = document.getElementById('gatePass').value;
      btn.disabled = true; btn.textContent = 'Signing in…'; err.textContent = '';
      try {
        // Same move as doSignIn, and for the same reason — see the note there.
        var r = await ENG.getJSON('login', { user: u, pass: pw }, { retries: 2, timeoutMs: 20000 });
        // Branch on `code`, NEVER on `error`. GX Core v164 ships `error` as human prose it
        // reserves the right to reword, and `code` as the contract that will not change.
        // no_access means the password was RIGHT and there is simply no grant on SPIFF --
        // showing "Invalid username or password" there sends a legitimate user off to retry
        // a password that can never work.
        if (r && r.code === 'no_access') { wrap.remove(); renderNoAccess(u); return; }
        if (!r || !r.ok) throw new Error((r && r.error) || 'Sign-in failed');
        setSession(sessionFromLogin(r));
        wrap.remove();
        document.body.classList.remove('is-gated');
        start();
      } catch (e) {
        err.textContent = (e && e.message) || 'Sign-in failed';
        btn.disabled = false; btn.textContent = 'Sign in';
        document.getElementById('gatePass').value = '';
      }
    });
    document.getElementById('gateUser').focus();
  }

  /* The dead end this closes: a user who IS signed in, whose token is perfectly valid, and who
     simply holds no grant on SPIFF. Before GX Core v164 that was indistinguishable from a bad
     token, so the only thing we could do was show the sign-in gate -- which invites them to sign
     in again, succeed again, and land right back here. A loop that blames the user for a config
     gap. GX Core now returns code:"no_access" for exactly this case, so we can say the true
     thing instead: your sign-in worked, the grant is missing, here is who fixes it. */
  function renderNoAccess(who) {
    hideJointLoader(false);
    document.body.classList.add('is-gated');
    var gate = document.getElementById('authGate');
    if (gate) gate.remove();
    var wrap = document.createElement('div');
    wrap.id = 'noAccess';
    wrap.className = 'gx-login';
    wrap.innerHTML =
      '<div class="gx-login-card">' +
        '<div class="gx-login-head">' +
          '<img class="gx-login-mark" src="https://greencrosscanna.github.io/greencross-gx-theme/gx-logo.png" alt="Green Cross">' +
          '<div class="gx-login-sub">SPIFF</div>' +
        '</div>' +
        '<div class="noaccess-body">' +
          '<p class="noaccess-lead">You are signed in' + (who ? ' as <strong>' + esc(who) + '</strong>' : '') +
            ', but your account has not been granted SPIFF.</p>' +
          '<p class="noaccess-note">Nothing is wrong with your password. Access is granted per app in ' +
            'the GX Command Center &mdash; ask Sky to add SPIFF to your account, then reload.</p>' +
          '<button class="gx-btn" id="naOther">Sign in as someone else</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    document.getElementById('naOther').addEventListener('click', function () {
      clearSession();
      wrap.remove();
      renderGate();
    });
  }

  /* The shared burning-joint loading screen (gx-jointloader.js, gx-theme). Standalone only: nested in
     Inventory the host page is what the user is looking at, and a full-screen cover would hide it.
     done=true burns to 100% (ready), false drops it at once (a gate or no-access panel is about to
     explain). The 45s cancel is a backstop so a hung call can never leave the cover up forever. */
  var _jl = null, _jlTimer = null;
  function showJointLoader() {
    if (_jl || !window.GXJointLoader || GXTopNavEmbedded()) return;
    try { _jl = GXJointLoader.screen({ appName: 'SPIFF', logo: 'https://greencrosscanna.github.io/greencross-gx-theme/gx-logo.png' }); }
    catch (e) { _jl = null; return; }
    _jlTimer = setTimeout(function () { hideJointLoader(false); }, 45000);
  }
  function hideJointLoader(finish) {
    var l = _jl; _jl = null;
    if (_jlTimer) { clearTimeout(_jlTimer); _jlTimer = null; }
    if (!l) return;
    try { if (finish) l.done(); else l.cancel(); } catch (e) {}
  }

  function GXTopNavEmbedded() {
    try { return window.GXTopNav ? GXTopNav.isEmbedded() : (window.self !== window.top); }
    catch (e) { return true; }
  }

  async function boot() {
    startChrome();
    // Gate FIRST: nothing loads and no request goes out until there is a session.
    if (session()) { start(); return; }

    /* Nested, inherit the host's sign-in rather than asking again. Different origin means separate
       storage, so without this a user signs in to Inventory and then again to SPIFF to reach one
       screen. The token is GX Core's and validates here because the signing secret is shared.
       Resolves null when standalone or when the host has no session, and then the gate shows. */
    if (window.GXSession) {
      var inherited = await GXSession.request(6000);
      if (inherited && inherited.token) {
        /* Deliberately do NOT copy the host's expiresAt. The host may have been signed in longer than
           its own token is valid for -- Inventory never enforces expiry -- and SPIFF's session() self-
           expires on that field, which would adopt the session and then drop it a moment later. The
           BACKEND is the authority on whether a token is still good: if it is not, the first call
           returns needsAuth and the gate appears with a real reason. */
        setSession({ user: inherited.user, name: inherited.displayName || inherited.user,
                     avatar: inherited.avatarConfig || null, role: inherited.role,
                     token: inherited.token });
        start();
        confirmInheritedGrant(inherited.token, inherited.user);
        return;
      }
      state.gateReason = inherited ? 'host replied with no token' : 'no reply from host';
    } else {
      state.gateReason = 'gx-session.js not loaded';
    }
    if (!GXTopNavEmbedded()) state.gateReason = 'standalone';
    // If the app is already running, never replace it with a gate. A late or duplicate boot showing
    // the login over a working screen is exactly the "it disappears then comes back" symptom.
    if (_started) return;
    renderGate();
  }

  /* Inheriting the host's token is AUTHENTICATION and never becomes AUTHORIZATION: it proves who
     the user is, not that they hold SPIFF. Inventory now gates the tab on the grant, so a
     no-grant user reaching us is rare -- revoked mid-session, or a host that nests without
     gating -- and this is the belt to that braces.

     Deliberately NON-BLOCKING, and fired AFTER start(). core-admin measured the grants round trip
     at ~7 SECONDS against the live two-hop /exec; making every boot wait on it to catch the rare
     case would tax everyone for the exception. So: start now, swap to the panel if the answer
     comes back no_access. Any OTHER outcome -- expired, invalid, Core unreachable -- is left
     alone on purpose. Those are the gate's business, and the write path already fails closed on
     them via gxAuth_; blanking a working screen because Core hiccuped is the failure mode we
     avoid everywhere else in the suite. */
  function confirmInheritedGrant(token, who) {
    GX.jsonp('validate', { app: APP, token: token }).then(function (r) {
      if (r && r.code === 'no_access') { clearSession(); renderNoAccess(who); }
    }).catch(function () { /* unreachable Core is not a no_access answer */ });
  }

  /* ------------------------------------------------------------ bug report
   * The button, the modal and the context snapshot are gx-theme's gx-bugreport.js. This is only
   * the wiring: who is reporting, what they were looking at, and how this app talks to its own
   * engine. No markup and no CSS here on purpose — .gx-bug-* is already in gx-theme.css, and a
   * local rule that beat it would quietly become the sixth private copy of a shared component.
   *
   * BUCKETING. `app` is 'spiff'. It was 'inventory' until 2026-08-27, on the reasoning that SPIFF is
   * an Inventory sub-app — true of the product, false of the bug board. GX Core's getBugs filters
   * strictly on `b.app === a` with no tab fallback, so ?action=bugs&app=spiff returned zero every
   * time while the linked note still arrived in the spiff chat: this app was told about bugs it
   * could not see. Price Cards already filed under its own key; the two now match.
   *
   * The ENGINE hardcodes app and tab (see reportBug_) and is the only thing that actually routes
   * anything: gx-bugreport.js documents `app` but never puts it in the payload, so the value here is
   * declaration, not transport. Changing it alone would have done NOTHING — the engine is the fix.
   * Keep it truthful anyway; the next person to read it will believe it.
   *
   * WHICH PANEL rides in the CONTEXT as `panel`, never as `tab`. `tab` is what GX Core buckets on,
   * and sending 'history' up there would file the report against an Inventory tab that does not
   * exist. The engine ignores any client-sent tab for exactly that reason.
   *
   * Guarded and idempotent, like the rest of the shared-script wiring: gx-bugreport.js loads by URL
   * from Pages behind a ~10-minute cache, so there is always a window where this app has shipped
   * and the layer it calls has not arrived. Called from start() AND from the end of the load chain,
   * so a late arrival still gets wired instead of being missed forever by one early attempt.
   */
  var _bugWired = false;
  function initBugReport() {
    if (_bugWired || !window.GXBugReport || !GXBugReport.init) return;
    GXBugReport.init({
      app:      'spiff',          // its own board — see above
      action:   'bugreport',       // must match the engine's doGet case
      /* Nested in Inventory, the host already paints a 🐞 in this exact corner, and its report
         lands in the SAME bucket: Inventory's handler maps only 'pricetags' to another app, so a
         bug filed from its SPIFF tab falls through to app=inventory / tab='spiff' too. Two
         identical floating buttons stacked on each other is worse than one. Standalone — Tawny's
         own Pages URL — ours is the only reporter on the page. */
      fab:      !GXTopNavEmbedded(),
      version:  function () { return APP_VERSION; },
      reporter: function () { return (session() || {}).user || ''; },
      context:  function () {
        return {
          subapp:   'spiff',
          panel:    state.tab || '',
          programs: state.programs.length,
          canEdit:  canEdit() ? 'yes' : '',
          embedded: GXTopNavEmbedded() ? 'yes' : ''
        };
      },
      /* Screenshot upload. Note this app's own comment below about writes riding on GET: a ~273KB
         base64 could never travel that way, which is why the image goes up on its own call. Still
         no second auth path — the shared uploader is handed THIS app's token. */
      uploadShot: GXBugReport.gxCoreUploader(GXCORE, function () {
        try { return (session() || {}).token || ''; } catch (e) { return ''; }
      }),
      submit: function (payload) {
        /* This app's own authenticated path, which is the point of `submit` being a function:
           the shared script never handles a token, so there is no second auth path to keep
           correct. Writes ride on GET here — JSONP is GET-only and Apps Script serves no CORS
           headers for POST. */
        var params = { token: (session() || {}).token };
        Object.keys(payload).forEach(function (k) { if (k !== 'action') params[k] = payload[k]; });
        return ENG.jsonp(payload.action, params, { timeoutMs: 20000, retries: 1 });
      }
    });
    // Stale-build toast. Same auth check as the reporter above: no point prompting a reload
    // behind a login overlay that covers the toast anyway.
    GXUpdateCheck.init({
      app:      'spiff',
      gxcore:   GXCORE,
      version:  function () { return APP_VERSION; },
      isAuthed: function () { try{return !!(session()||{}).token;}catch(e){return false;} },
    });
    _bugWired = true;
  }

  var _started = false;
  function start() {
    if (_started) return;   // never re-enter: a second pass would rewire every handler
    _started = true;
    showJointLoader();
    wireAuthChip();     // first: every write path depends on it
    renderAuthChip();
    wireTabs();
    wirePrograms();
    wireCalculator();
    /* AFTER wireCalculator, which binds Save and Present — the other four buttons in the same row
       belong to the program bar, and both sets are static markup bound exactly once here. */
    wireProgramBar();
    wireReports();
    wireHistory();
    wireProgress();
    wireSettings();
    showTab('programs');
    initBugReport();
    /* PARALLEL, and the chain it replaces is why this screen took thirty seconds.
       Each of these answers in 2-3s on its own, but they ran nose-to-tail — and worse, they ran
       BEHIND loadShared, which hits GX Core. When Core's stores call goes quiet, GXClient makes
       five attempts at an 8s timeout: forty seconds of nothing, with programs and the progress
       cache queued up behind a call whose only job is store names and colors.

       The old note here said sequential was deliberate, because two GXClients in one tick had
       once collided on a shared callback name. That was fixed: gx-client mints
       `__gx_<per-instance nonce>_<timestamp>_<counter>`, so two instances cannot collide. The
       caution outlived the bug.

       Each load renders as it lands, so the page fills in progressively instead of waiting for
       the slowest. Stores get a tighter budget than the default: they only decorate the screen,
       and they must never be the reason nothing appears on it. */
    renderProgramsSkeleton();
    /* Yesterday's brands/roster, if the local mirror has them, painted before boot() has answered.
       See BOOT_MIRROR_KEY above; loadBrandReps/loadRoster still run and replace this. */
    paintBootMirror();

    var sharedP   = loadShared({ timeoutMs: 6000, retries: 1 }).then(calcInit);
    var programsP = loadPrograms().then(function () {
      fillProgramPickers();
    });
    programsP.then(function () { hideJointLoader(true); });   // programs are on screen: really ready
    /* Not awaited either: the brand list only decides the rep section and the "needs a rep" hints,
       so a slow Core must never hold up the program list. It repaints what it touches when it lands. */
    var brandsP   = loadBrandReps();
    var cacheP    = progCacheP = loadProgressCache();
    /* NOT awaited by first paint, on purpose: the built-in anchor is correct today, so the screen
       is right the moment it renders and this only has to CORRECT it if Core disagrees. Blocking
       every boot on a call that almost always changes nothing would trade a real second of latency
       for a hypothetical one. See loadPayPeriods — it had never been called at all until now. */
    var payP      = loadPayPeriods().then(function (cfg) {
      if (!cfg.moved) return;
      /* The anchor moved under us, so every period label and every derived window on screen is now
         wrong. Repaint the two places that render them. */
      console.warn('[spiff] pay-period grid moved to ' + cfg.anchor + '/' + cfg.days + ' — repainting');
      try { fillProgramPickers(); renderPrograms(); } catch (e) {}
    });
    /* In the same parallel wave, and deliberately NOT awaited by anything: it only decides whether
       a budtender's card says "Drew" or "Andrew", so a slow or failed roster read must never hold
       up a screen. Whatever has already painted keeps Dutchie's names; the next render picks the
       friendly ones up. */
    var rosterP   = loadRoster();

    Promise.all([sharedP, programsP, cacheP, rosterP, payP]).then(function () {
      /* Re-render once everything is in: programs may have painted before store colors
         arrived, and the hero needs both to be complete. */
      renderPrograms();
      initBugReport();
      /* The roster may have landed after Progress already painted — repaint so the friendly names
         appear without the user having to switch away and back. Cheap: it re-renders from data
         already in hand, with no further calls. */
      /* Keyed on a live run, not on state.tab === 'progress': that tab was retired 2026-09-08 and
         the grid moved onto the Calculator, so the old test never fired again — and it now also
         carries the zero rows, which cannot appear until the roster has landed. */
      if (pgRun) paintProgress();
    });
  }

  /* Opened from a staff-portal tile (#gxcode=, already wiped from the address bar by gx-handoff.js):
     trade it once for this person's normal SPIFF session and reload signed in. Any refusal leaves the
     sign-in gate as it is. Nested in Inventory there is never a code, so this does nothing there. */
  if (window.GXHandoff && GXHandoff.code) GXHandoff.run({
    app: 'spiff',
    save: function (r) { setSession(sessionFromLogin(r)); },
    current: function () { var s = session(); return s && s.token ? s.user : null; },
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  // Exposed for the engine wiring that follows (see /gxwhatsnext for the build order).
  window.SPIFF = { state: state, GX: GX, app: APP, engine: function () { return ENGINE; } };

})();
