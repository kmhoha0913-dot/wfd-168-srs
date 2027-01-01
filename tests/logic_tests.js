/* Logic unit tests for WFD 168 SRS (browser-runnable: window.runLogicTests(WFDLogic) → results[])
 * Also runnable in Node: node -e "const L=require('../logic.js'); global.window=global; require('./logic_tests.js'); console.log(window.runLogicTests(L))"
 */
(function (root) {
  'use strict';
  root.runLogicTests = function (L) {
    var results = [];
    function test(name, fn) {
      try { fn(); results.push({ name: name, ok: true }); }
      catch (e) { results.push({ name: name, ok: false, detail: String((e && e.message) || e) }); }
    }
    function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
    function near(a, b, eps, msg) {
      eps = eps == null ? 0.011 : eps;
      if (Math.abs(a - b) > eps) throw new Error((msg || '') + ' expected≈' + b + ' got ' + a);
    }
    function eq(a, b, msg) {
      if (a !== b) throw new Error((msg || '') + ' expected ' + JSON.stringify(b) + ' got ' + JSON.stringify(a));
    }

    var DAY = L.MS_DAY;
    var T0 = Date.UTC(2026, 11, 28, 3, 0, 0); // 2026-12-28 12:00 KST (Monday)
    var TODAY = L.kstDateKey(T0);            // '2026-12-28'
    var SUN = '2026-12-27';                  // Sunday
    var TR = 0.8;

    var S1 = 'A good architectural structure should be useful, durable and beautiful.';

    /* ---------------- grading ---------------- */
    test('grade: exact match → 100%, no wrong, capital & period tips OK', function () {
      var g = L.grade(S1, S1);
      eq(g.accuracy, 1); eq(g.wrong, 0); eq(g.matched, 10); eq(g.total, 10);
      eq(g.firstCapital, true); eq(g.endsPeriod, true);
      assert(g.tokens.every(function (t) { return t.status === 'correct'; }));
    });

    test('grade: lowercase + no punctuation is still 100% but tip badges flag it', function () {
      var g = L.grade(S1, 'a good architectural structure should be useful durable and beautiful');
      eq(g.accuracy, 1); eq(g.wrong, 0);
      eq(g.firstCapital, false); eq(g.endsPeriod, false);
    });

    test('grade: missing word → counted wrong/missing, accuracy drops', function () {
      var g = L.grade(S1, 'A good architectural structure should be useful and beautiful.');
      eq(g.matched, 9); eq(g.total, 10); eq(g.wrong, 1); eq(g.missing, 1); eq(g.misspelled, 0);
      near(g.accuracy, 0.9, 0.0001); eq(g.accuracyPct, 90);
      var miss = g.tokens.filter(function (t) { return t.status === 'missing'; });
      eq(miss.length, 1); eq(miss[0].word, 'durable');
    });

    test('grade: misspelling is paired as misspelled with the typed word', function () {
      var g = L.grade(S1, 'A good archtectual structure should be useful, durable and beautiful.');
      eq(g.wrong, 1); eq(g.misspelled, 1); eq(g.missing, 0); eq(g.extraCount, 0);
      var mm = g.tokens.filter(function (t) { return t.status === 'misspelled'; })[0];
      eq(mm.word, 'architectural'); eq(mm.typed, 'archtectual');
    });

    test('grade: extra words do NOT reduce accuracy (no penalty)', function () {
      var g = L.grade(S1, 'A good architectural structure should be useful, durable and beautiful. very extra words here');
      eq(g.accuracy, 1); eq(g.extraCount, 4); eq(g.wrong, 0);
      eq(g.extra.map(function (e) { return e.word; }).join(' '), 'very extra words here');
    });

    test('grade: hyphenated word matches spaced input (world-renowned = world renowned)', function () {
      var ref = 'A world-renowned expert on economics and marketing will give a lecture.';
      var g = L.grade(ref, 'A world renowned expert on economics and marketing will give a lecture.');
      eq(g.accuracy, 1); eq(g.wrong, 0);
    });

    test('grade: word order matters by default, ignoreOrder option makes it order-insensitive', function () {
      var swapped = 'A good architectural structure should be durable useful and beautiful.';
      var g1 = L.grade(S1, swapped, { ignoreOrder: false });
      assert(g1.accuracy < 1, 'order-sensitive should not be 100%');
      var g2 = L.grade(S1, swapped, { ignoreOrder: true });
      eq(g2.accuracy, 1); eq(g2.wrong, 0);
    });

    test('recommendOutcome: Again / Hard / Good / Easy rules', function () {
      eq(L.recommendOutcome({ accuracy: 0.69, wrong: 1, total: 10 }, 2), 'again', '<70% → again');
      eq(L.recommendOutcome({ accuracy: 0.85, wrong: 2, total: 13 }, 2), 'again', '2+ wrong → again');
      eq(L.recommendOutcome({ accuracy: 0.80, wrong: 1, total: 10 }, 2), 'hard', '70~89% → hard');
      eq(L.recommendOutcome({ accuracy: 0.95, wrong: 0, total: 20 }, 5), 'good', '90~99% → good');
      eq(L.recommendOutcome({ accuracy: 1, wrong: 0, total: 10 }, 1), 'easy', '100% & 1 listen → easy');
      eq(L.recommendOutcome({ accuracy: 1, wrong: 0, total: 10 }, 2), 'easy', '100% & 2 listens → easy');
      eq(L.recommendOutcome({ accuracy: 1, wrong: 0, total: 10 }, 3), 'good', '100% but 3+ listens → good');
      eq(L.recommendOutcome({ accuracy: 1, wrong: 0, total: 10 }, 0), 'good', '100% with 0 listens → good');
    });

    /* ---------------- Ebbinghaus retention formula ---------------- */
    test('R(t)=exp(-t/S): R(0)=1, R(1) at S=4.5 ≈ 80%, strictly decreasing', function () {
      near(L.retentionAt(4.5, 0), 1, 1e-9);
      near(L.retentionAt(4.5, 1), Math.exp(-1 / 4.5), 1e-9);
      near(L.retentionAt(4.5, 1), 0.8007, 0.001);
      var prev = 2;
      [0, 0.25, 0.5, 1, 2, 4, 8, 16].forEach(function (t) {
        var r = L.retentionAt(4.5, t);
        assert(r < prev, 'must strictly decrease at t=' + t);
        assert(r > 0 && r <= 1, 'must stay in (0,1]');
        prev = r;
      });
      near(L.retentionAt(10, 2), Math.exp(-0.2), 1e-9);
      near(L.retentionAt(10, 5), Math.exp(-0.5), 1e-9);
    });

    test('retention(rec): uses elapsed days since lastReviewedAt and is null for unlearned', function () {
      eq(L.retention({ stability: 0 }, T0), null);
      eq(L.retention({}, T0), null);
      var rec = { stability: 4.5, lastReviewedAt: T0 - 1 * DAY };
      near(L.retention(rec, T0), Math.exp(-1 / 4.5), 1e-9);
      var r1 = L.retention({ stability: 10, lastReviewedAt: T0 - 1 * DAY }, T0);
      var r2 = L.retention({ stability: 10, lastReviewedAt: T0 - 3 * DAY }, T0);
      assert(r2 < r1, 'older review → lower retention');
    });

    test('intervalDays = max(1, round(-S·ln(target))); higher target → shorter interval', function () {
      eq(L.intervalDays(4.5, 0.8), 1);
      eq(L.intervalDays(10.35, 0.8), 2);
      eq(L.intervalDays(30, 0.8), 7);
      eq(L.intervalDays(30, 0.75), 9);
      eq(L.intervalDays(30, 0.85), 5);
      eq(L.intervalDays(30, 0.9), 3);
      assert(L.intervalDays(30, 0.75) > L.intervalDays(30, 0.8), '75% target gives longer interval than 80%');
      assert(L.intervalDays(30, 0.8) > L.intervalDays(30, 0.85), '80% > 85% target interval');
      assert(L.intervalDays(30, 0.85) > L.intervalDays(30, 0.9), '85% > 90% target interval');
      eq(L.intervalDays(0.5, 0.9), 1, 'minimum interval is 1 day');
      [0.1, 1, 4.5, 13.97, 54, 300].forEach(function (S) {
        [0.75, 0.8, 0.85, 0.9].forEach(function (t) {
          eq(L.intervalDays(S, t), Math.max(1, Math.round(-S * Math.log(t))), 'formula S=' + S + ' t=' + t);
        });
      });
    });

    /* ---------------- outcome transitions ---------------- */
    test('first learn Good: S=4.5, ease 2.3, reps 1, interval 1 → nextDue D+1, stage 1', function () {
      var out = L.applyOutcome(L.emptyRec(), 'good', { nowMs: T0, targetRetention: TR });
      eq(out.stage, 1); eq(out.stability, 4.5); eq(out.ease, 2.3); eq(out.reps, 1);
      eq(out.wrongCount, 0); eq(out.interval, 1); eq(out.nextDue, '2026-12-29');
      eq(out.lastResult, 'good'); eq(out.lastReviewedAt, T0);
    });

    test('first learn Easy: S=4.5·ease·1.35≈13.97, ease 2.4, interval 3 → D+3 jump', function () {
      var out = L.applyOutcome(L.emptyRec(), 'easy', { nowMs: T0, targetRetention: TR });
      near(out.stability, 13.97, 0.011); eq(out.ease, 2.4); eq(out.interval, 3);
      eq(out.nextDue, '2026-12-31'); eq(out.stage, 2); eq(out.reps, 1);
    });

    test('first learn Hard: S=4.5·1.15≈5.18, ease 2.15, interval 1, stage 1', function () {
      var out = L.applyOutcome(L.emptyRec(), 'hard', { nowMs: T0, targetRetention: TR });
      near(out.stability, 5.18, 0.011); eq(out.ease, 2.15); eq(out.interval, 1);
      eq(out.nextDue, '2026-12-29'); eq(out.stage, 1); eq(out.reps, 1); eq(out.wrongCount, 0);
    });

    test('first learn Again: S=4.5 reset, ease 2.1, reps 0, wrongCount 1, D+1', function () {
      var out = L.applyOutcome(L.emptyRec(), 'again', { nowMs: T0, targetRetention: TR });
      eq(out.stability, 4.5); eq(out.ease, 2.1); eq(out.reps, 0); eq(out.wrongCount, 1);
      eq(out.interval, 1); eq(out.nextDue, '2026-12-29'); eq(out.stage, 1);
    });

    test('consecutive Good: S × ease each time → 4.5→10.35→23.81→54.75→125.93→289.63 → 30일+ 졸업(stage 5)', function () {
      var rec = L.emptyRec();
      var expectedS = [4.5, 10.35, 23.8, 54.7, 125.9, 289.6];
      var expectedInt = [1, 2, 5, 12, 28, 65];
      var expectedStage = [1, 1, 2, 3, 4, 5];
      for (var i = 0; i < 6; i++) {
        rec = L.applyOutcome(rec, 'good', { nowMs: T0 + i * DAY, targetRetention: TR });
        near(rec.stability, expectedS[i], expectedS[i] * 0.004 + 0.01, 'step ' + i + ' stability');
        eq(rec.interval, expectedInt[i], 'step ' + i + ' interval');
        eq(rec.stage, expectedStage[i], 'step ' + i + ' stage');
        eq(rec.ease, 2.3, 'Good does not change ease');
        eq(rec.reps, i + 1);
      }
      eq(rec.stage, 5, 'graduated'); eq(rec.nextDue, null, 'graduated has no next due');
      assert(rec.interval >= 30, 'graduation requires interval >= 30');
    });

    test('Hard after learning: S × 1.15, ease −0.15, interval shrinks vs Good', function () {
      var base = { stage: 2, stability: 10.35, ease: 2.3, reps: 2, wrongCount: 0, lastReviewedAt: T0 - 3 * DAY };
      var out = L.applyOutcome(base, 'hard', { nowMs: T0, targetRetention: TR });
      near(out.stability, 11.9, 0.011); near(out.ease, 2.15, 1e-9); eq(out.reps, 3);
      eq(out.interval, 3); eq(out.nextDue, '2026-12-31'); eq(out.stage, 2);
      var good = L.applyOutcome(base, 'good', { nowMs: T0, targetRetention: TR });
      near(good.stability, 23.81, 0.02); eq(good.ease, 2.3);
      assert(out.interval < good.interval, 'Hard gives a shorter interval than Good');
    });

    test('Easy after learning: S × ease × 1.35, ease +0.1', function () {
      var base = { stage: 2, stability: 10.35, ease: 2.3, reps: 2, wrongCount: 0 };
      var out = L.applyOutcome(base, 'easy', { nowMs: T0, targetRetention: TR });
      near(out.stability, 32.14, 0.011); near(out.ease, 2.4, 1e-9); eq(out.reps, 3);
      eq(out.interval, 7); eq(out.nextDue, '2027-01-04'); eq(out.stage, 3);
    });

    test('Again after learning: resets S=4.5, reps=0, ease −0.2, wrongCount +1, nextDue D+1', function () {
      var base = { stage: 3, stability: 23.8, ease: 2.3, reps: 3, wrongCount: 1 };
      var out = L.applyOutcome(base, 'again', { nowMs: T0, targetRetention: TR });
      eq(out.stability, 4.5); eq(out.reps, 0); near(out.ease, 2.1, 1e-9); eq(out.wrongCount, 2);
      eq(out.interval, 1); eq(out.nextDue, '2026-12-29'); eq(out.stage, 1);
    });

    test('ease is clamped to [1.3, 3.2]', function () {
      var low = L.applyOutcome({ stage: 1, stability: 10, ease: 1.4, reps: 1 }, 'again', { nowMs: T0, targetRetention: TR });
      eq(low.ease, 1.3);
      var low2 = L.applyOutcome({ stage: 1, stability: 10, ease: 1.3, reps: 1 }, 'hard', { nowMs: T0, targetRetention: TR });
      eq(low2.ease, 1.3);
      var high = L.applyOutcome({ stage: 1, stability: 10, ease: 3.15, reps: 1 }, 'easy', { nowMs: T0, targetRetention: TR });
      eq(high.ease, 3.2);
      var high2 = L.applyOutcome({ stage: 1, stability: 10, ease: 3.2, reps: 1 }, 'easy', { nowMs: T0, targetRetention: TR });
      eq(high2.ease, 3.2);
    });

    test('targetRetention changes next interval for the same outcome', function () {
      var base = { stage: 1, stability: 10.35, ease: 2.3, reps: 1 };
      var i75 = L.applyOutcome(base, 'good', { nowMs: T0, targetRetention: 0.75 }).interval;
      var i80 = L.applyOutcome(base, 'good', { nowMs: T0, targetRetention: 0.8 }).interval;
      var i85 = L.applyOutcome(base, 'good', { nowMs: T0, targetRetention: 0.85 }).interval;
      var i90 = L.applyOutcome(base, 'good', { nowMs: T0, targetRetention: 0.9 }).interval;
      eq(i75, 7); eq(i80, 5); eq(i85, 4); eq(i90, 3);
      assert(i75 > i80 && i80 > i85 && i85 > i90, 'stricter target → sooner review');
    });

    test('applyOutcome does not mutate the input record', function () {
      var rec = L.emptyRec();
      var snapshot = JSON.stringify(rec);
      L.applyOutcome(rec, 'good', { nowMs: T0, targetRetention: TR });
      eq(JSON.stringify(rec), snapshot, 'input record must stay unchanged');
    });

    test('predictOutcome returns interval/graduated without touching state', function () {
      var p = L.predictOutcome(L.emptyRec(), 'easy', TR, T0);
      eq(p.interval, 3); eq(p.graduated, false); eq(p.nextDue, '2026-12-31');
      var g = L.predictOutcome({ stage: 4, stability: 125.93, ease: 2.3, reps: 5 }, 'good', TR, T0);
      eq(g.graduated, true); eq(g.nextDue, null);
    });

    /* ---------------- KST dates ---------------- */
    test('KST date helpers: date key, addDays, Sunday detection', function () {
      eq(L.kstDateKey(T0), '2026-12-28');
      eq(L.kstDateKey(Date.UTC(2026, 11, 27, 15, 30, 0)), '2026-12-28', '00:30 KST next day');
      eq(L.addDays('2026-12-28', 1), '2026-12-29');
      eq(L.addDays('2026-12-31', 1), '2027-01-01');
      eq(L.isSunday('2026-12-27'), true);
      eq(L.isSunday('2026-12-28'), false);
      eq(L.fmtShortDate('2027-02-04'), '2/4');
    });

    /* ---------------- queue / Sunday cleanup / summary ---------------- */
    function sampleState() {
      var st = L.emptyState(7);
      var ago = T0 - 2 * DAY;
      st.items[1] = L.emptyRec(); // unlearned
      st.items[2] = { stage: 1, stability: 10, ease: 2.3, reps: 1, wrongCount: 0, lastReviewedAt: ago, nextDue: TODAY, interval: 2, updatedAt: T0 };
      st.items[3] = { stage: 1, stability: 4.5, ease: 2.3, reps: 1, wrongCount: 1, lastReviewedAt: T0 - DAY, nextDue: '2027-01-02', interval: 1, updatedAt: T0 };
      st.items[4] = { stage: 2, stability: 10.35, ease: 2.3, reps: 2, wrongCount: 0, lastReviewedAt: ago, nextDue: TODAY, interval: 2, updatedAt: T0 };
      st.items[5] = { stage: 1, stability: 30, ease: 2.3, reps: 1, wrongCount: 0, lastReviewedAt: T0 - DAY, nextDue: '2027-01-05', interval: 7, updatedAt: T0 };
      st.items[6] = { stage: 5, stability: 300, ease: 2.3, reps: 6, wrongCount: 0, lastReviewedAt: ago, nextDue: null, interval: 67, updatedAt: T0 };
      return st;
    }

    test('queue: due reviews first sorted by lowest retention R, then new (capped by newPerDay)', function () {
      var st = sampleState();
      st.items[7] = L.emptyRec(); // another unlearned
      var q = L.buildQueue(st, TODAY, T0, { newPerDay: 5, targetRetention: 0.8, sundayCleanup: true });
      // due: #4 (S10.35, t=2 → R .824) & #2 (S10, t=2 → R .819) — #4 R=0.8243, #2 R=0.8187 → #2 first
      eq(q.ids[0], 2, 'lowest retention due first');
      eq(q.ids[1], 4);
      eq(q.groups.new.length, 2, 'two unlearned included');
      assert(q.ids.indexOf(3) < 0, '#3 wrongCount>0 but not due on a weekday → not in queue');
      assert(q.ids.indexOf(5) < 0, '#5 not due');
      assert(q.ids.indexOf(6) < 0, 'graduated not in queue');
      eq(q.counts.d1, 1); eq(q.counts.d3, 1); eq(q.counts.d14, 0); eq(q.counts.new, 2); eq(q.counts.total, 4);
      eq(q.sunday, false);
    });

    test('queue: new sentences are capped by newPerDay minus new started today', function () {
      var st = L.emptyState(10);
      for (var i = 1; i <= 10; i++) st.items[i] = L.emptyRec();
      // two items started today → only 5-2=3 new remain today
      st.items[1] = { stage: 1, stability: 4.5, ease: 2.3, reps: 1, wrongCount: 0, firstAt: T0 - 3600000, lastReviewedAt: T0 - 3600000, nextDue: '2026-12-29', interval: 1, updatedAt: T0 };
      st.items[2] = { stage: 1, stability: 4.5, ease: 2.3, reps: 1, wrongCount: 0, firstAt: T0 - 1000, lastReviewedAt: T0 - 1000, nextDue: '2026-12-29', interval: 1, updatedAt: T0 };
      var q = L.buildQueue(st, TODAY, T0, { newPerDay: 5, targetRetention: 0.8, sundayCleanup: true });
      eq(q.counts.new, 3, '5 - 2 started today');
      eq(q.ids.length, 3);
      eq(q.startedToday, 2);
      // 3 per day setting
      var q3 = L.buildQueue(st, TODAY, T0, { newPerDay: 3, targetRetention: 0.8, sundayCleanup: true });
      eq(q3.counts.new, 1, '3 - 2 started today');
    });

    function sundayState() {
      var st = L.emptyState(8);
      var TSUN = T0 - DAY; // Sunday 2026-12-27 12:00 KST
      st.items[1] = L.emptyRec(); // unlearned
      st.items[2] = { stage: 1, stability: 10, ease: 2.3, reps: 1, wrongCount: 0, lastReviewedAt: T0 - 3 * DAY, nextDue: '2026-12-27', interval: 2, updatedAt: T0 }; // due date reached on Sunday
      st.items[3] = { stage: 1, stability: 10, ease: 2.3, reps: 1, wrongCount: 1, lastReviewedAt: T0 - DAY, nextDue: '2027-01-03', interval: 2, updatedAt: T0 }; // wrongCount>0, R=1.0 (healthy), not due → only Sunday cleanup pulls it in
      st.items[4] = { stage: 2, stability: 10.35, ease: 2.3, reps: 2, wrongCount: 0, lastReviewedAt: T0 - 3 * DAY, nextDue: '2026-12-27', interval: 2, updatedAt: T0 }; // due date reached; R≈0.75
      st.items[5] = { stage: 1, stability: 30, ease: 2.3, reps: 1, wrongCount: 0, lastReviewedAt: T0 - DAY, nextDue: '2027-01-05', interval: 7, updatedAt: T0 }; // healthy
      st.items[6] = { stage: 5, stability: 300, ease: 2.3, reps: 6, wrongCount: 0, lastReviewedAt: T0 - 3 * DAY, nextDue: null, interval: 67, updatedAt: T0 }; // graduated
      st.items[7] = { stage: 1, stability: 20, ease: 2.3, reps: 1, wrongCount: 0, lastReviewedAt: T0 - 4 * DAY, nextDue: '2027-01-02', interval: 4, updatedAt: T0 }; // R=exp(-3/20)=.86 healthy, not due → excluded
      st.items[8] = L.emptyRec(); // unlearned
      return st;
    }

    test('Sunday cleanup ON: new = 0, queue = due + (R<target or wrongCount>0) reviews only, R lowest first', function () {
      var TSUN = T0 - DAY;
      var st = sundayState();
      var q = L.buildQueue(st, SUN, TSUN, { newPerDay: 5, targetRetention: 0.8, sundayCleanup: true });
      eq(q.sunday, true);
      eq(q.counts.new, 0, 'no new sentences on Sunday');
      assert(q.ids.indexOf(1) < 0 && q.ids.indexOf(8) < 0, 'unlearned excluded');
      assert(q.ids.indexOf(2) >= 0, '#2 due (nextDue 12-27) included');
      assert(q.ids.indexOf(4) >= 0, '#4 due + R<target included');
      assert(q.ids.indexOf(3) >= 0, '#3 wrongCount>0 concentrated regardless of due date');
      assert(q.ids.indexOf(5) < 0, '#5 healthy excluded');
      assert(q.ids.indexOf(6) < 0, 'graduated excluded');
      assert(q.ids.indexOf(7) < 0, '#7 R≥target & not due & no wrong excluded');
      eq(q.ids.length, 3);
      eq(q.ids[0], 2, 'lowest R first (#2 .8187 < #4 .8243 < #3 1.0)');
      eq(q.ids[1], 4); eq(q.ids[2], 3);
      var recs = q.ids.map(function (id) { return L.retention(L.recFor(st, id), TSUN); });
      for (var i = 1; i < recs.length; i++) assert(recs[i - 1] <= recs[i] + 1e-12, 'sorted by R ascending');
    });

    test('Sunday cleanup OFF: Sunday behaves like a normal day (new included)', function () {
      var TSUN = T0 - DAY;
      var st = sundayState();
      var q = L.buildQueue(st, SUN, TSUN, { newPerDay: 5, targetRetention: 0.8, sundayCleanup: false });
      eq(q.sunday, false);
      eq(q.counts.new, 2);
      assert(q.ids.indexOf(1) >= 0 && q.ids.indexOf(8) >= 0, 'unlearned included when cleanup is off');
    });

    test('needsReview: true when due date reached OR retention below target', function () {
      var recFutureDue = { stage: 1, stability: 10, nextDue: '2027-01-10', lastReviewedAt: T0 - 5 * DAY };
      eq(L.needsReview(recFutureDue, TODAY, T0, 0.8), true, 'R below target triggers review');
      var recHealthy = { stage: 1, stability: 10, nextDue: '2027-01-10', lastReviewedAt: T0 - 1 * DAY };
      eq(L.needsReview(recHealthy, TODAY, T0, 0.8), false);
      var recDue = { stage: 2, stability: 10, nextDue: TODAY, lastReviewedAt: T0 - 1 * DAY };
      eq(L.needsReview(recDue, TODAY, T0, 0.8), true);
      eq(L.needsReview({ stage: 0 }, TODAY, T0, 0.8), false);
      eq(L.needsReview({ stage: 5, stability: 10, nextDue: TODAY }, TODAY, T0, 0.8), false);
    });

    test('summary: avg retention & at-risk over active items (graduated excluded), progress counts', function () {
      var st = sampleState();
      var s = L.buildSummary(st, TODAY, T0, { newPerDay: 5, targetRetention: 0.8, sundayCleanup: true });
      var expected = [2, 4, 3, 5].map(function (id) { return L.retention(L.recFor(st, id), T0); });
      var avg = expected.reduce(function (a, b) { return a + b; }, 0) / expected.length;
      near(s.avgRetention, avg, 1e-9);
      eq(s.activeCount, 4);
      // #3 R=exp(-1/4.5)=0.8007≥0.8; #5 R=exp(-1/30)=0.967; #2 R=0.8187; #4 R=0.8243 → none < 0.8 at T0
      eq(s.atRisk, 0);
      eq(s.started, 5); eq(s.graduated, 1); eq(s.vulnerable, 1); eq(s.unlearned, 2);
      eq(s.counts.total, 4); eq(s.counts.new, 2);
    });

    test('summary: at-risk count catches R < target', function () {
      var st = sampleState();
      st.items[5].lastReviewedAt = T0 - 10 * DAY; // R = exp(-10/30) = 0.7165 < 0.8
      var s = L.buildSummary(st, TODAY, T0, { newPerDay: 5, targetRetention: 0.8, sundayCleanup: true });
      eq(s.atRisk, 1);
      assert(s.avgRetention < 0.8, 'avg drops');
    });

    test('estimateFinish: 168 new, 5/day, Sunday rest, start Mon 2026-12-28 → 2027-02-04', function () {
      var st = L.emptyState(168);
      var e = L.estimateFinish(st, TODAY, { newPerDay: 5, sundayCleanup: true, targetRetention: 0.8 });
      eq(e.dateKey, '2027-02-04'); eq(e.done, false); eq(e.days, 38); near(e.weeks, 5.4, 0.05);
      var st2 = L.emptyState(168);
      var e2 = L.estimateFinish(st2, SUN, { newPerDay: 5, sundayCleanup: true, targetRetention: 0.8 });
      eq(e2.dateKey, '2027-02-04', 'Sunday start skips today');
      var e3 = L.estimateFinish(st, TODAY, { newPerDay: 10, sundayCleanup: true, targetRetention: 0.8 });
      assert(e3.days < 38 && e3.dateKey < '2027-02-04', 'more per day finishes sooner');
    });

    test('retentionBucket colors: ≥85% green, 70~84% yellow, <70% red', function () {
      eq(L.retentionBucket(0.9), 'green'); eq(L.retentionBucket(0.85), 'green');
      eq(L.retentionBucket(0.84), 'yellow'); eq(L.retentionBucket(0.70), 'yellow');
      eq(L.retentionBucket(0.69), 'red'); eq(L.retentionBucket(null), 'none');
    });

    /* ---------------- manual ops & merge ---------------- */
    test('manualGraduate / manualScheduleD1 / manualReset', function () {
      var g = L.manualGraduate({ stage: 2, stability: 10.35, ease: 2.3, reps: 2 }, T0, TR);
      eq(g.stage, 5); eq(g.nextDue, null); assert(g.interval >= 30);
      var d = L.manualScheduleD1({ stage: 0 }, T0, TODAY);
      eq(d.stage, 1); eq(d.nextDue, '2026-12-29'); eq(d.stability, 4.5);
      var r = L.manualReset(T0);
      eq(r.stage, 0); eq(r.updatedAt, T0); eq(r.stability, 0);
    });

    test('mergeStates: newer updatedAt wins per item; graduated reset tombstone overrides older progress', function () {
      var local = L.emptyState(3);
      local.items[1] = { stage: 2, stability: 10.35, ease: 2.3, reps: 2, wrongCount: 0, updatedAt: 200 };
      local.items[2] = { stage: 1, stability: 4.5, ease: 2.3, reps: 1, wrongCount: 1, updatedAt: 100 };
      var remote = { total: 3, items: {
        1: { stage: 1, stability: 4.5, ease: 2.3, reps: 1, wrongCount: 0, updatedAt: 150 },
        2: { stage: 3, stability: 23.8, ease: 2.3, reps: 3, wrongCount: 0, updatedAt: 300 },
        3: { stage: 1, stability: 4.5, ease: 2.3, reps: 1, wrongCount: 0, updatedAt: 50 }
      }, settingsUpdatedAt: 0 };
      var res = L.mergeStates(local, remote, 3);
      eq(res.state.items[1].stage, 2, 'local newer for #1');
      eq(res.state.items[2].stage, 3, 'remote newer for #2');
      eq(res.state.items[3].stage, 1, 'remote-only item kept');
      eq(res.localNewer, true); eq(res.remoteNewer, true);

      // reset tombstone (stage 0, newer) overrides older remote progress
      var local2 = L.emptyState(1);
      local2.items[1] = L.manualReset(999);
      var remote2 = { total: 1, items: { 1: { stage: 4, stability: 60, ease: 2.3, reps: 4, wrongCount: 0, updatedAt: 500 } } };
      var res2 = L.mergeStates(local2, remote2, 1);
      eq(res2.state.items[1].stage, 0, 'tombstone wins');
      eq(res2.localNewer, true); eq(res2.remoteNewer, false);

      // settings newer wins
      var local3 = L.emptyState(1); local3.settingsUpdatedAt = 100; local3.settings.newPerDay = 3;
      var remote3 = { total: 1, items: {}, settings: { newPerDay: 10, targetRetention: 0.9 }, settingsUpdatedAt: 200 };
      var res3 = L.mergeStates(local3, remote3, 1);
      eq(res3.state.settings.newPerDay, 10); eq(res3.state.settings.targetRetention, 0.9); eq(res3.remoteNewer, true);
    });

    test('normalizeState cleans invalid records and keeps tombstones', function () {
      var st = L.normalizeState({ items: { 1: { stage: 7, stability: 10, ease: 9 }, 2: { stage: 0, updatedAt: 5 }, 3: { stage: 0 }, 999: { stage: 1 } } }, 168);
      eq(st.items[1].stage, 5); eq(st.items[1].ease, 3.2);
      assert(!!st.items[2], 'tombstone kept');
      assert(!st.items[3], 'empty record dropped');
      assert(!st.items[999], 'out-of-range id dropped');
    });

    /* ---------------- v2 features: bookmark / copy practice / chunking ---------------- */
    test('normalizeRec: legacy record without bookmark/copy fields defaults to false / 0', function () {
      var r = L.normalizeRec({ stage: 2, stability: 10.35, ease: 2.3, reps: 2, wrongCount: 0, updatedAt: 100 });
      eq(r.bookmarked, false); eq(r.copyPracticeCount, 0); eq(r.stage, 2);
    });

    test('toggleBookmark / setBookmark: flips flag, bumps updatedAt, keeps SRS fields', function () {
      var r0 = L.normalizeRec({ stage: 3, stability: 23.8, ease: 2.3, reps: 3, wrongCount: 1, updatedAt: 100 });
      var r1 = L.toggleBookmark(r0, 500);
      eq(r1.bookmarked, true); eq(r1.updatedAt, 500); eq(r1.stage, 3); eq(r1.stability, 23.8); eq(r0.bookmarked, false, 'input not mutated');
      var r2 = L.toggleBookmark(r1, 600);
      eq(r2.bookmarked, false); eq(r2.updatedAt, 600);
      var r3 = L.setBookmark(r2, true, 700);
      eq(r3.bookmarked, true);
    });

    test('countBookmarks counts only bookmarked records (incl. bookmark-only, after normalizeState)', function () {
      var st = L.normalizeState({ total: 5, items: {
        1: { stage: 2, stability: 10, updatedAt: 100, bookmarked: true },
        2: { stage: 0, updatedAt: 200, bookmarked: true },
        3: { stage: 1, stability: 4.5, updatedAt: 300 }
      } }, 5);
      eq(st.items[2].stage, 0); eq(st.items[2].bookmarked, true, 'bookmark-only record kept');
      eq(L.countBookmarks(st), 2);
      eq(L.countBookmarks(L.emptyState(5)), 0);
    });

    test('bumpCopyPractice increments count only (SRS untouched) and survives normalizeRec', function () {
      var r = L.normalizeRec({ stage: 2, stability: 13.97, ease: 2.4, reps: 1, wrongCount: 0, updatedAt: 100, bookmarked: true });
      var r1 = L.bumpCopyPractice(r, 900);
      eq(r1.copyPracticeCount, 1); eq(r1.updatedAt, 900); eq(r1.bookmarked, true);
      eq(r1.stage, 2); eq(r1.stability, 13.97); eq(r1.ease, 2.4);
      var r2 = L.bumpCopyPractice(r1, 950); eq(r2.copyPracticeCount, 2);
      eq(L.normalizeRec(r2).copyPracticeCount, 2);
    });

    test('manualReset clears SRS + copy count but keeps bookmark', function () {
      var r = L.manualReset(T0, { stage: 3, bookmarked: true, copyPracticeCount: 2, updatedAt: 100 });
      eq(r.stage, 0); eq(r.bookmarked, true); eq(r.copyPracticeCount, 0); eq(r.updatedAt, T0);
      eq(L.manualReset(T0).bookmarked, false);
    });

    test('mergeStates: newer bookmarked record wins (bookmark sync included)', function () {
      var local = L.emptyState(2);
      local.items[1] = { stage: 2, stability: 10, ease: 2.3, updatedAt: 100, bookmarked: false };
      var remote = { total: 2, items: {
        1: { stage: 2, stability: 10, ease: 2.3, updatedAt: 200, bookmarked: true, copyPracticeCount: 2 }
      }, settingsUpdatedAt: 0 };
      var res = L.mergeStates(local, remote, 2);
      eq(res.state.items[1].bookmarked, true); eq(res.state.items[1].copyPracticeCount, 2); eq(res.remoteNewer, true);
    });

    test('copyCharStates: ok / bad / todo per char, case-insensitive', function () {
      var st = L.copyCharStates('Our cat.', 'our cXt');
      eq(st.join(','), 'ok,ok,ok,ok,ok,bad,ok,todo');
      eq(L.copyCharStates('abc', '').join(','), 'todo,todo,todo');
      eq(L.copyCharStates('abc', 'abcdef').join(','), 'ok,ok,ok');
    });

    test('isCopyMatch: exact (case-insensitive, trimmed) only; punctuation matters', function () {
      eq(L.isCopyMatch('Our cat.', '  our CAT. '), true);
      eq(L.isCopyMatch('Our cat.', 'our cat'), false);
      eq(L.isCopyMatch('Our cat.', 'our cxt.'), false);
      eq(L.isCopyMatch('Our cat.', ''), false);
    });

    test('chunkSentence: GoPTE example #021 → 2 natural chunks', function () {
      var cs = L.chunkSentence('Our professor is hosting the business development conference.');
      eq(cs.length, 2); eq(cs[0], 'Our professor is hosting'); eq(cs[1], 'the business development conference.');
      eq(L.chunkSentenceText('Our professor is hosting the business development conference.'), 'Our professor is hosting / the business development conference.');
    });

    test('chunkSentence: breaks before clause/preposition words (although / because / in / before)', function () {
      var a = L.chunkSentence('Although sustainable development is not easy, it is an unavoidable responsibility.');
      assert(a.length >= 2); assert(a[0].indexOf('Although') === 0);
      var b = L.chunkSentence('Remember to sign the attendance register before leaving the lecture hall.');
      assert(b.indexOf('before leaving the lecture hall.') >= 0, JSON.stringify(b));
      var c = L.chunkSentence('A group meeting will be held tomorrow in the library conference room.');
      assert(c.indexOf('in the library conference room.') >= 0, JSON.stringify(c));
    });

    test('chunkSentence: no 1-word chunks, no empty chunks, rejoins to original, ≤6 words mostly', function () {
      var sentences = [
        S1,
        'A group meeting will be held tomorrow in the library conference room.',
        'All industries are a system of inputs, processes, outputs and feedback.',
        'All of the assignments must be submitted in person to the faculty office.',
        'Most scientists believe that climate change threatens the lives on earth.',
        'I thought it was through the small meeting room.',
        'The summer course is canceled due to insufficient enrollment.',
        'Graduates from this course typically pursue careers in financial sector.',
        'Graduates from this course typically pursue careers in the financial sector with many opportunities.',
        'Food that contains antibiotics provides little or no nutritional value.'
      ];
      sentences.forEach(function (s) {
        var cs = L.chunkSentence(s);
        eq(cs.join(' '), s, 'rejoin');
        cs.forEach(function (c) {
          var n = c.trim().split(/\s+/).length;
          assert(n >= 2, '1-word chunk in: ' + s + ' → ' + JSON.stringify(cs));
          assert(c.trim().length > 0);
          assert(!/^\/|\/$/.test(c.trim()));
        });
        assert(L.chunkSentenceText(s).indexOf(' / / ') < 0, 'no consecutive slashes');
      });
      var long = L.chunkSentence('Graduates from this course typically pursue careers in financial sector.');
      long.forEach(function (c) { assert(c.split(/\s+/).length <= 7, 'too long: ' + c); });
      eq(L.chunkSentence('Hi.').length, 1);
      eq(L.chunkSentence('Short two words').join(' '), 'Short two words');
    });

    /* ---------------- excluded sentences (2026-12-31 정기 제외) ---------------- */
    test('excluded: buildQueue skips excluded ids completely (due, new, Sunday extra)', function () {
      var st = sampleState();
      var ex = { 2: true, 4: true, 7: true };
      var q = L.buildQueue(st, TODAY, T0, { newPerDay: 5, targetRetention: 0.8, sundayCleanup: true }, ex);
      assert(q.ids.indexOf(2) < 0, 'due excluded #2 not in queue');
      assert(q.ids.indexOf(4) < 0, 'due excluded #4 not in queue');
      assert(q.ids.indexOf(7) < 0, 'new excluded #7 not in queue');
      eq(q.counts.new, 1, 'only #1 new remains');
      eq(q.counts.total, 1);
      var st2 = sundayState();
      var qs = L.buildQueue(st2, SUN, T0 - DAY, { newPerDay: 5, targetRetention: 0.8, sundayCleanup: true }, { 2: true, 4: true });
      assert(qs.ids.indexOf(2) < 0 && qs.ids.indexOf(4) < 0, 'Sunday cleanup excludes too');
      eq(qs.ids.length, 1); eq(qs.ids[0], 3);
    });

    test('excluded: buildSummary & estimateFinish leave excluded ids out of counts and finish estimate', function () {
      var st = sampleState();
      var sAll = L.buildSummary(st, TODAY, T0, { newPerDay: 5, targetRetention: 0.8, sundayCleanup: true });
      var sEx = L.buildSummary(st, TODAY, T0, { newPerDay: 5, targetRetention: 0.8, sundayCleanup: true }, { 2: true, 7: true });
      eq(sAll.unlearned, 2, 'all: #1 + #7 unlearned');
      eq(sEx.unlearned, 1, 'excluded #7 not counted as unlearned');
      eq(sEx.started, 4, 'excluded #2 not counted as started');
      eq(sAll.counts.total, 4, 'all: due #2,#4 + new #1,#7');
      eq(sEx.counts.total, 2, 'excluded #2 (due) and #7 (new) removed → only #4 due + #1 new');
      var eAll = L.estimateFinish(st, TODAY, { newPerDay: 1, sundayCleanup: false }, null, null);
      var eEx = L.estimateFinish(st, TODAY, { newPerDay: 1, sundayCleanup: false }, null, { 2: true, 7: true });
      assert(eEx.dateKey <= eAll.dateKey, 'fewer active items never finishes later');
      var stDone = L.emptyState(5);
      for (var i = 1; i <= 4; i++) stDone.items[i] = { stage: 5, stability: 300, ease: 2.3, reps: 6, wrongCount: 0, lastReviewedAt: T0, nextDue: null, interval: 67, updatedAt: T0 };
      var eDone = L.estimateFinish(stDone, TODAY, { newPerDay: 5, sundayCleanup: true, targetRetention: 0.8 }, null, { 5: true });
      eq(eDone.done, true, 'the only unlearned item is excluded → done');
      eq(L.isExcluded(5, { 5: true }), true);
      eq(L.isExcluded(4, { 5: true }), false);
    });

    test('excluded: normalizeState keeps saved records for excluded ids (records preserved, not renumbered)', function () {
      var raw = { total: 5, items: { 2: { stage: 2, stability: 10.35, ease: 2.3, reps: 2, wrongCount: 0, lastReviewedAt: T0, nextDue: TODAY, interval: 2, updatedAt: T0 } } };
      var out = L.normalizeState(raw, 6);
      eq(out.total, 6);
      assert(out.items[2] && out.items[2].stage === 2, 'excluded id #2 record kept in state');
      eq(L.TOTAL_DEFAULT, 173);
    });

    if (root.console) {
      var passed = results.filter(function (r) { return r.ok; }).length;
      console.log('[logic tests] ' + passed + '/' + results.length + ' passed');
    }
    return results;
  };
})(typeof window !== 'undefined' ? window : globalThis);
