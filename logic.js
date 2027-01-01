/*
 * WFD SRS — pure logic module
 * - Ebbinghaus forgetting-curve SRS: R(t) = exp(-t / S)
 * - interval = max(1, round(-S * ln(targetRetention)))
 * - Word-level WFD grading (case/punctuation ignored, extra words not penalised)
 * Usage: browser <script> exposes window.WFDLogic; CommonJS module.exports also works.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.WFDLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MS_DAY = 86400000;
  var KST_OFFSET = 9 * 3600000;

  var S_FIRST = 4.5;            // first-learn Good → S=4.5 (~1 day at 80%)
  var EASE_DEFAULT = 2.3;
  var EASE_MIN = 1.3;
  var EASE_MAX = 3.2;
  var GRAD_INTERVAL = 30;       // next interval >= 30 days → Mastered (stage 5)
  var TOTAL_DEFAULT = 173;       // ID 공간 최대값 (제외 문장 #165 #167 #168 포함, 활성 170)

  var OUTCOMES = ['again', 'hard', 'good', 'easy'];
  var OUTCOME_KO = { again: '다시', hard: '어려움', good: '좋음', easy: '쉬움' };
  var OUTCOME_EN = { again: 'Again', hard: 'Hard', good: 'Good', easy: 'Easy' };
  var STAGE_LABEL = ['미학습', 'D+1', 'D+3', 'D+7', 'D+14', '졸업'];

  var DEFAULT_SETTINGS = {
    newPerDay: 5,
    sundayCleanup: true,
    targetRetention: 0.8,
    ignoreOrder: false,
    ttsSpeed: 1.0,
    ttsAccent: 'US',
    theme: 'system'
  };

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function round2(v) { return Math.round(v * 100) / 100; }
  function round4(v) { return Math.round(v * 10000) / 10000; }

  /* ------------------------------------------------------------------ *
   *  KST date helpers (YYYY-MM-DD keys)
   * ------------------------------------------------------------------ */
  function kstDateKey(ms) {
    if (ms === undefined || ms === null) ms = Date.now();
    return new Date(ms + KST_OFFSET).toISOString().slice(0, 10);
  }
  function parseKey(key) { return Date.parse(key + 'T00:00:00Z'); }
  function addDays(key, n) {
    return new Date(parseKey(key) + n * MS_DAY).toISOString().slice(0, 10);
  }
  function diffDays(a, b) { return Math.round((parseKey(b) - parseKey(a)) / MS_DAY); }
  function weekdayOf(key) { return new Date(parseKey(key)).getUTCDay(); }
  function isSunday(key) { return weekdayOf(key) === 0; }
  var WD_KO = ['일', '월', '화', '수', '목', '금', '토'];
  function fmtKoDate(key) {
    return Number(key.slice(5, 7)) + '월 ' + Number(key.slice(8, 10)) + '일 (' + WD_KO[weekdayOf(key)] + ')';
  }
  function fmtShortDate(key) {
    if (!key) return '';
    return Number(key.slice(5, 7)) + '/' + Number(key.slice(8, 10));
  }
  function fmtLongKoDate(key) {
    return key.slice(0, 4) + '년 ' + Number(key.slice(5, 7)) + '월 ' + Number(key.slice(8, 10)) + '일 (' + WD_KO[weekdayOf(key)] + ')';
  }

  /* ------------------------------------------------------------------ *
   *  Text tokens & grading
   * ------------------------------------------------------------------ */
  function tokenize(text) {
    return String(text == null ? '' : text)
      .replace(/[\u2018\u2019\u02bc`\u00b4]/g, "'")
      .replace(/[\u2013\u2014\u2212\/\\\-]/g, ' ')
      .toLowerCase()
      .replace(/[^a-z0-9'\s]/g, ' ')
      .replace(/'/g, '')
      .split(/\s+/)
      .filter(function (w) { return w.length > 0; });
  }

  function levenshtein(a, b) {
    a = String(a); b = String(b);
    var m = a.length, n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    var prev = new Array(n + 1), cur = new Array(n + 1);
    var i, j;
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur[0] = i;
      for (j = 1; j <= n; j++) {
        var cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      var tmp = prev; prev = cur; cur = tmp;
    }
    return prev[n];
  }

  /**
   * Word-level WFD grading.
   * opts.ignoreOrder — order-insensitive comparison (practice option, default false)
   * Returns per-reference-token status: correct | misspelled | missing, plus extras.
   */
  function grade(refText, userText, opts) {
    opts = opts || {};
    var refTokens = tokenize(refText);
    var userTokens = tokenize(userText);
    var ignoreOrder = !!opts.ignoreOrder;
    var m = refTokens.length, n = userTokens.length;
    var tokens = refTokens.map(function (w) { return { word: w, status: 'missing' }; });
    var extra = [];
    var matched = 0;

    if (ignoreOrder) {
      var refCount = {};
      refTokens.forEach(function (w) { refCount[w] = (refCount[w] || 0) + 1; });
      var quota = {};
      userTokens.forEach(function (w) { quota[w] = (quota[w] || 0) + 1; });
      tokens.forEach(function (t) {
        if (refCount[t.word] > 0 && quota[t.word] > 0) {
          refCount[t.word]--; quota[t.word]--; t.status = 'correct'; matched++;
        }
      });
      // leftovers of user tokens in original order
      var usedQuota = {};
      tokens.forEach(function (t) { if (t.status === 'correct') usedQuota[t.word] = (usedQuota[t.word] || 0) + 1; });
      userTokens.forEach(function (w) {
        if (usedQuota[w] > 0) usedQuota[w]--;
        else extra.push({ word: w, index: extra.length });
      });
    } else {
      // LCS DP
      var dp = [];
      var i, j;
      for (i = 0; i <= m; i++) { dp.push(new Array(n + 1).fill(0)); }
      for (i = m - 1; i >= 0; i--) {
        for (j = n - 1; j >= 0; j--) {
          if (refTokens[i] === userTokens[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
          else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      var anchors = [];
      i = 0; j = 0;
      while (i < m && j < n) {
        if (refTokens[i] === userTokens[j]) { anchors.push([i, j]); i++; j++; }
        else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
        else j++;
      }
      matched = anchors.length;
      var bounds = [[-1, -1]].concat(anchors, [[m, n]]);
      for (var a = 0; a < bounds.length - 1; a++) {
        var prev = bounds[a], next = bounds[a + 1];
        var refGap = [], userGap = [];
        for (var r = prev[0] + 1; r < next[0]; r++) refGap.push(r);
        for (var u = prev[1] + 1; u < next[1]; u++) userGap.push(u);
        if (a === bounds.length - 2) { /* last gap ends before sentinel [m,n] */ }
        // matched anchors (not sentinel) are correct
        if (next[0] < m && next[1] < n) {
          tokens[next[0]].status = 'correct';
        }
        if (refGap.length === 0 && userGap.length === 0) continue;
        // pair similar tokens in the gap (typo detection)
        var pairs = [];
        refGap.forEach(function (ri, ai) {
          userGap.forEach(function (uj, bi) {
            var rw = refTokens[ri], uw = userTokens[uj];
            var dist = levenshtein(rw, uw);
            var sim = 1 - dist / Math.max(rw.length, uw.length, 1);
            if (sim >= 0.5 || dist <= 2) pairs.push({ ai: ai, bi: bi, sim: sim, dist: dist });
          });
        });
        pairs.sort(function (x, y) { return y.sim - x.sim || x.dist - y.dist || x.ai - y.ai || x.bi - y.bi; });
        var takenA = {}, takenB = {};
        pairs.forEach(function (p) {
          if (takenA[p.ai] || takenB[p.bi]) return;
          takenA[p.ai] = true; takenB[p.bi] = true;
          var ri = refGap[p.ai], uj = userGap[p.bi];
          tokens[ri].status = 'misspelled';
          tokens[ri].typed = userTokens[uj];
        });
        userGap.forEach(function (uj, bi) {
          if (!takenB[bi]) extra.push({ word: userTokens[uj], index: extra.length });
        });
      }
    }

    var missing = 0, misspelled = 0;
    tokens.forEach(function (t) {
      if (t.status === 'missing') missing++;
      else if (t.status === 'misspelled') misspelled++;
    });
    var wrong = m - matched;
    var raw = String(userText == null ? '' : userText).trim();
    var firstAlpha = raw.match(/[A-Za-z]/);
    var firstCapital = !!(firstAlpha && /[A-Z]/.test(firstAlpha[0]));
    var endsPeriod = /[.!?]\s*$/.test(raw);

    return {
      refText: refText,
      userText: userText,
      refTokens: refTokens,
      userTokens: userTokens,
      tokens: tokens,
      extra: extra,
      matched: matched,
      total: m,
      wrong: wrong,
      missing: missing,
      misspelled: misspelled,
      extraCount: extra.length,
      accuracy: m ? matched / m : 0,
      accuracyPct: m ? Math.round((matched / m) * 100) : 0,
      firstCapital: firstCapital,
      endsPeriod: endsPeriod,
      ignoreOrder: ignoreOrder
    };
  }

  /**
   * Auto-recommendation from the grade result (Ebbinghaus 4-way).
   * - Again: accuracy < 70% OR 2+ wrong words
   * - Hard:  accuracy 70~89%
   * - Easy:  100% perfect AND 1~2 listens
   * - Good:  everything else that passed
   */
  function recommendOutcome(g, playCount) {
    var plays = (typeof playCount === 'number' && isFinite(playCount)) ? playCount : 0;
    if (!g || g.total === 0) return 'again';
    if (g.accuracy < 0.70 || g.wrong >= 2) return 'again';
    if (g.accuracy < 0.90) return 'hard';
    if (g.wrong === 0 && plays >= 1 && plays <= 2) return 'easy';
    return 'good';
  }

  /* ------------------------------------------------------------------ *
   *  Ebbinghaus forgetting curve engine
   * ------------------------------------------------------------------ */
  function emptyRec() {
    return {
      stage: 0,
      stability: 0,
      ease: EASE_DEFAULT,
      reps: 0,
      wrongCount: 0,
      lastReviewedAt: null,
      nextDue: null,
      interval: 0,
      firstAt: null,
      lastAt: null,
      lastResult: null,
      bookmarked: false,        // ★ 찜 (SRS 와 무관, 기존 기록에는 없으면 false 로 채움)
      copyPracticeCount: 0,     // ⌨️ 키보드로 따라 치기 완료 횟수 (기존 기록에는 없으면 0)
      updatedAt: 0
    };
  }

  function normalizeRec(raw) {
    var base = emptyRec();
    if (!raw || typeof raw !== 'object') return base;
    var out = base;
    out.stage = clamp(parseInt(raw.stage, 10) || 0, 0, 5);
    out.stability = Number(raw.stability) > 0 ? Number(raw.stability) : 0;
    out.ease = Number(raw.ease) > 0 ? clamp(Number(raw.ease), EASE_MIN, EASE_MAX) : EASE_DEFAULT;
    out.reps = Math.max(0, parseInt(raw.reps, 10) || 0);
    out.wrongCount = Math.max(0, parseInt(raw.wrongCount, 10) || 0);
    out.lastReviewedAt = Number(raw.lastReviewedAt) || null;
    out.nextDue = typeof raw.nextDue === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.nextDue) ? raw.nextDue : null;
    out.interval = Math.max(0, Math.round(Number(raw.interval) || 0));
    out.firstAt = Number(raw.firstAt) || null;
    out.lastAt = Number(raw.lastAt) || null;
    out.lastResult = OUTCOMES.indexOf(raw.lastResult) >= 0 ? raw.lastResult : null;
    out.bookmarked = raw.bookmarked === true;
    out.copyPracticeCount = Math.max(0, parseInt(raw.copyPracticeCount, 10) || 0);
    out.updatedAt = Number(raw.updatedAt) || 0;
    return out;
  }

  /* ------------------------------------------------------------------ *
   *  Bookmark / copy-practice counters (SRS 와 독립적인 보조 기록)
   * ------------------------------------------------------------------ */
  function setBookmark(rec, on, nowMs) {
    var now = nowMs == null ? Date.now() : nowMs;
    var out = normalizeRec(rec);
    out.bookmarked = !!on;
    out.updatedAt = now;
    return out;
  }

  function toggleBookmark(rec, nowMs) {
    var prev = normalizeRec(rec);
    return setBookmark(prev, !prev.bookmarked, nowMs);
  }

  /** 따라 치기 1회 완료 기록. SRS 필드(stage/stability 등)는 건드리지 않는다. */
  function bumpCopyPractice(rec, nowMs) {
    var now = nowMs == null ? Date.now() : nowMs;
    var out = normalizeRec(rec);
    out.copyPracticeCount = (out.copyPracticeCount || 0) + 1;
    out.updatedAt = now;
    return out;
  }

  function countBookmarks(state) {
    var n = 0;
    var items = state && state.items ? state.items : {};
    Object.keys(items).forEach(function (k) {
      var r = items[k];
      if (r && r.bookmarked === true) n++;
    });
    return n;
  }

  /* ------------------------------------------------------------------ *
   *  Keyboard copy-practice (글자 단위 실시간 하이라이트)
   * ------------------------------------------------------------------ */
  /**
   * 글자별 상태 배열 (참조 문장과 같은 길이).
   *   'ok'   — 입력한 글자가 정답과 일치 (대소문자 무시)
   *   'bad'  — 입력했지만 정답과 다름
   *   'todo' — 아직 안 친 글자
   */
  function copyCharStates(ref, typed) {
    ref = String(ref == null ? '' : ref);
    typed = String(typed == null ? '' : typed);
    var out = [];
    for (var i = 0; i < ref.length; i++) {
      if (i >= typed.length) out.push('todo');
      else out.push(typed.charAt(i).toLowerCase() === ref.charAt(i).toLowerCase() ? 'ok' : 'bad');
    }
    return out;
  }

  /** 따라 치기 완료 여부 — 대소문자·앞뒤 공백 무시, 글자(구두점 포함)는 정확히 일치해야 함. */
  function isCopyMatch(ref, typed) {
    var a = String(ref == null ? '' : ref).trim().toLowerCase();
    var b = String(typed == null ? '' : typed).trim().toLowerCase();
    return a.length > 0 && a === b;
  }

  /* ------------------------------------------------------------------ *
   *  끊어 읽기 — 규칙 기반 의미 덩어리(청크) 분리기
   * ------------------------------------------------------------------ */
  var CHUNK_PREP = toSet('in on at to for of with from by about into during between through without among across against along around behind below beneath beside beyond despite except inside onto outside over past per throughout toward towards under underneath unlike upon within via like');
  var CHUNK_CONJ = toSet('that which who whom whose because although though before after when while whereas unless until since if whether where as so but and or yet nor however therefore moreover meanwhile than');
  var CHUNK_AUX = toSet('is are was were be been being am has have had do does did will would shall should can could may might must');
  var CHUNK_DET = toSet('the a an this these those my our your his her its their some many most all each every no any both several few much another other such');
  var CHUNK_NO_BREAK_TO = toSet('due according related used close prior next opposed compared owing thanks back up down out over off add addition');
  var CHUNK_NO_BREAK_AS = toSet('long well soon much early');

  function toSet(words) {
    var o = {};
    words.split(' ').forEach(function (w) { if (w) o[w] = true; });
    return o;
  }
  function chunkNorm(w) { return String(w || '').toLowerCase().replace(/[^a-z']/g, ''); }

  /**
   * 영어 문장을 의미 덩어리(2~5단어 안팎)로 나눈다.
   * - 접속사·관계사·전치사·조동사·관사(앞 덩어리가 3단어 이상일 때) 앞에서 후보를 잡고,
   * - 쉼표 뒤도 후보로 두되, DP 로 「1단어 조각·연속 슬래시 없음, 5단어 초과 최소화」가 되게 고른다.
   * 반환: 청크 문자열 배열 (슬래시 없음). 문장을 그대로 이어붙이면 원문과 같다.
   */
  function chunkSentence(text) {
    var raw = String(text == null ? '' : text).trim();
    var words = raw.split(/\s+/).filter(Boolean);
    var n = words.length;
    if (n < 4) return raw ? [raw] : [];
    var cands = {};
    for (var i = 1; i < n; i++) {
      var w = chunkNorm(words[i]);
      var pw = chunkNorm(words[i - 1]);
      var prevComma = /,$/.test(words[i - 1]);
      var startable = i >= 3 && !CHUNK_PREP[pw] && !CHUNK_CONJ[pw] && !CHUNK_DET[pw];
      if (w === 'to' && CHUNK_NO_BREAK_TO[pw]) { /* due to / used to … 한 덩어리 */ }
      else if (w === 'as' && CHUNK_NO_BREAK_AS[pw]) { /* as long as / as well as */ }
      else if (CHUNK_PREP[w] || CHUNK_CONJ[w]) cands[i] = true;
      else if ((CHUNK_AUX[w] || CHUNK_DET[w]) && startable && !(CHUNK_AUX[w] && CHUNK_AUX[pw])) cands[i] = true;
      if (prevComma && i >= 2) cands[i] = true;
    }
    var pos = [0];
    Object.keys(cands).map(Number).sort(function (a, b) { return a - b; }).forEach(function (i) { pos.push(i); });
    pos.push(n);
    var m = pos.length;
    var INF = 1e9;
    var dp = [], back = [];
    for (var k = 0; k < m; k++) { dp.push(INF); back.push(-1); }
    dp[0] = 0;
    for (var a = 1; a < m; a++) {
      for (var b = 0; b < a; b++) {
        if (dp[b] >= INF) continue;
        var len = pos[a] - pos[b];
        if (len < 2) continue;               // 1단어 조각 금지
        var cost = 1 + (len > 5 ? 2 * (len - 5) : 0);   // 청크 수 + 긴 청크 벌점
        if (dp[b] + cost < dp[a]) { dp[a] = dp[b] + cost; back[a] = b; }
      }
    }
    if (dp[m - 1] >= INF) return [raw];
    var spans = [];
    var cur = m - 1;
    while (cur > 0) {
      var p = back[cur];
      spans.push([pos[p], pos[cur]]);
      cur = p;
    }
    spans.reverse();
    return spans.map(function (s) { return words.slice(s[0], s[1]).join(' '); });
  }

  function chunkSentenceText(text) {
    return chunkSentence(text).join(' / ');
  }

  /** Pure Ebbinghaus retention: R(t) = exp(-t / S). t in days. */
  function retentionAt(stability, tDays) {
    if (!(stability > 0)) return 0;
    return Math.exp(-Math.max(0, tDays) / stability);
  }

  /** Current retention of a record at nowMs (0..1), or null if never learned. */
  function retention(rec, nowMs) {
    if (!rec || !(rec.stability > 0) || !rec.lastReviewedAt) return null;
    var t = Math.max(0, ((nowMs == null ? Date.now() : nowMs) - rec.lastReviewedAt) / MS_DAY);
    return retentionAt(rec.stability, t);
  }

  /** Review interval in days from stability S and target retention. */
  function intervalDays(stability, targetRetention) {
    if (!(stability > 0)) return 0;
    var t = targetRetention;
    if (!(t > 0.01 && t < 1)) t = DEFAULT_SETTINGS.targetRetention;
    return Math.max(1, Math.round(-stability * Math.log(t)));
  }

  /** Map interval days → stage 1..5 (5 = graduated, interval >= 30). */
  function stageForInterval(interval) {
    if (interval < 3) return 1;
    if (interval < 7) return 2;
    if (interval < 15) return 3;
    if (interval < GRAD_INTERVAL) return 4;
    return 5;
  }

  /**
   * Compute the next record for an outcome WITHOUT mutating the input.
   * outcome: 'again' | 'hard' | 'good' | 'easy'
   * opts: { nowMs, targetRetention, todayKey }
   */
  function applyOutcome(rec, outcome, opts) {
    opts = opts || {};
    if (OUTCOMES.indexOf(outcome) < 0) outcome = 'good';
    var nowMs = opts.nowMs == null ? Date.now() : opts.nowMs;
    var target = opts.targetRetention || DEFAULT_SETTINGS.targetRetention;
    var todayKey = opts.todayKey || kstDateKey(nowMs);
    var prev = normalizeRec(rec);
    var learnedBefore = prev.stage >= 1 && prev.stability > 0;

    var S = prev.stability > 0 ? prev.stability : 0;
    var E = prev.ease;
    var reps = prev.reps;
    var wrong = prev.wrongCount;

    if (outcome === 'again') {
      S = S_FIRST;                      // reset to 4.5 (~D+1)
      E = clamp(E - 0.2, EASE_MIN, EASE_MAX);
      reps = 0;
      wrong += 1;
    } else if (outcome === 'hard') {
      S = (learnedBefore ? S : S_FIRST) * 1.15;
      E = clamp(E - 0.15, EASE_MIN, EASE_MAX);
      reps += 1;
    } else if (outcome === 'good') {
      S = learnedBefore ? S * E : S_FIRST;
      reps += 1;
    } else if (outcome === 'easy') {
      S = learnedBefore ? S * E * 1.35 : S_FIRST * E * 1.35;
      E = clamp(E + 0.1, EASE_MIN, EASE_MAX);
      reps += 1;
    }

    var interval = Math.max(1, Math.round(-S * Math.log(target)));
    var stage, nextDue;
    if (interval >= GRAD_INTERVAL) { stage = 5; nextDue = null; }
    else { stage = stageForInterval(interval); nextDue = addDays(todayKey, interval); }

    var out = normalizeRec(prev);
    out.stage = stage;
    out.stability = round2(S);
    out.ease = round2(E);
    out.reps = reps;
    out.wrongCount = wrong;
    out.interval = interval;
    out.lastReviewedAt = nowMs;
    out.nextDue = nextDue;
    out.firstAt = prev.firstAt || nowMs;
    out.lastAt = nowMs;
    out.lastResult = outcome;
    out.updatedAt = nowMs;
    return out;
  }

  /** Predict the effect of an outcome without touching schedules (for button labels). */
  function predictOutcome(rec, outcome, targetRetention, nowMs) {
    var now = nowMs == null ? Date.now() : nowMs;
    var out = applyOutcome(rec, outcome, { nowMs: now, targetRetention: targetRetention, todayKey: kstDateKey(now) });
    return {
      outcome: outcome,
      record: out,
      interval: out.interval,
      nextDue: out.nextDue,
      graduated: out.stage === 5,
      stability: out.stability,
      ease: out.ease
    };
  }

  /* ---- manual controls (All-168 tab) ---- */
  function manualGraduate(rec, nowMs, targetRetention) {
    var now = nowMs == null ? Date.now() : nowMs;
    var target = targetRetention || DEFAULT_SETTINGS.targetRetention;
    var out = normalizeRec(rec);
    var needS = -GRAD_INTERVAL / Math.log(target);
    out.stage = 5;
    out.stability = round2(Math.max(out.stability || 0, needS));
    out.interval = intervalDays(out.stability, target);
    out.nextDue = null;
    out.lastReviewedAt = out.lastReviewedAt || now;
    out.firstAt = out.firstAt || now;
    out.lastAt = out.lastAt || now;
    out.updatedAt = now;
    return out;
  }

  function manualScheduleD1(rec, nowMs, todayKey) {
    var now = nowMs == null ? Date.now() : nowMs;
    var today = todayKey || kstDateKey(now);
    var out = normalizeRec(rec);
    out.stage = 1;
    out.stability = Math.max(out.stability || 0, S_FIRST);
    out.interval = 1;
    out.nextDue = addDays(today, 1);
    out.lastReviewedAt = out.lastReviewedAt || now;
    out.firstAt = out.firstAt || now;
    if (out.stage === 0) out.stage = 1;
    out.updatedAt = now;
    return out;
  }

  function manualReset(nowMs, prev) {
    var now = nowMs == null ? Date.now() : nowMs;
    var out = emptyRec();
    out.updatedAt = now;   // tombstone so sync/merge clears it elsewhere
    // 학습 기록만 지우고 북마크(찜)는 남긴다
    if (prev && normalizeRec(prev).bookmarked) out.bookmarked = true;
    return out;
  }

  /* ------------------------------------------------------------------ *
   *  State helpers
   * ------------------------------------------------------------------ */
  function mergeSettings(raw) {
    var out = {};
    var s = raw && typeof raw === 'object' ? raw : {};
    var npd = parseInt(s.newPerDay, 10);
    out.newPerDay = [3, 5, 10, 15].indexOf(npd) >= 0 ? npd : DEFAULT_SETTINGS.newPerDay;
    out.sundayCleanup = s.sundayCleanup === undefined ? DEFAULT_SETTINGS.sundayCleanup : !!s.sundayCleanup;
    var tr = Number(s.targetRetention);
    out.targetRetention = [0.75, 0.8, 0.85, 0.9].indexOf(tr) >= 0 ? tr : DEFAULT_SETTINGS.targetRetention;
    out.ignoreOrder = !!s.ignoreOrder;
    var sp = Number(s.ttsSpeed);
    out.ttsSpeed = [0.75, 0.9, 1.0, 1.15, 1.3].indexOf(sp) >= 0 ? sp : DEFAULT_SETTINGS.ttsSpeed;
    out.ttsAccent = ['US', 'UK', 'AU'].indexOf(s.ttsAccent) >= 0 ? s.ttsAccent : DEFAULT_SETTINGS.ttsAccent;
    out.theme = ['system', 'light', 'dark'].indexOf(s.theme) >= 0 ? s.theme : DEFAULT_SETTINGS.theme;
    return out;
  }

  function emptyState(total) {
    return {
      v: 2,
      total: total || TOTAL_DEFAULT,
      items: {},
      settings: mergeSettings(null),
      settingsUpdatedAt: 0
    };
  }

  function normalizeState(raw, total) {
    var out = emptyState(total || (raw && raw.total) || TOTAL_DEFAULT);
    if (!raw || typeof raw !== 'object') return out;
    out.total = total || parseInt(raw.total, 10) || TOTAL_DEFAULT;
    out.settings = mergeSettings(raw.settings);
    out.settingsUpdatedAt = Number(raw.settingsUpdatedAt) || 0;
    out.items = {};
    if (raw.items && typeof raw.items === 'object') {
      Object.keys(raw.items).forEach(function (k) {
        var id = parseInt(k, 10);
        if (!id || id < 1 || id > out.total) return;
        var r = normalizeRec(raw.items[k]);
        // drop pure-empty records
        if (r.updatedAt === 0 && r.stage === 0 && !r.firstAt) return;
        out.items[id] = r;
      });
    }
    return out;
  }

  function recFor(state, id) {
    return normalizeRec(state && state.items ? state.items[id] : null);
  }

  /** 2026-12-31 정기 업데이트에서 제외된 문장(#165 #167 #168) — 기록은 보존하되 복습·큐·진행률에서는 뺀다. */
  function isExcluded(id, excluded) {
    return !!(excluded && excluded[id]);
  }

  /** True when an item needs review today: due date reached OR retention dropped below target. */
  function needsReview(rec, todayKey, nowMs, targetRetention) {
    if (!rec || rec.stage < 1 || rec.stage >= 5) return false;
    if (rec.nextDue && rec.nextDue <= todayKey) return true;
    var r = retention(rec, nowMs);
    return r != null && r < targetRetention;
  }

  function buildQueue(state, todayKey, nowMs, settings, excluded) {
    settings = mergeSettings(settings || state.settings);
    var total = (state && state.total) || TOTAL_DEFAULT;
    var now = nowMs == null ? Date.now() : nowMs;
    var target = settings.targetRetention;
    var sunday = settings.sundayCleanup && isSunday(todayKey);
    var due = [], sundayExtra = [], newIds = [];
    var startedToday = 0;

    for (var id = 1; id <= total; id++) {
      if (isExcluded(id, excluded)) continue;
      var rec = recFor(state, id);
      if (rec.firstAt && kstDateKey(rec.firstAt) === todayKey) startedToday++;
      if (rec.stage === 0) { newIds.push(id); continue; }
      if (rec.stage >= 5) continue;
      var r = retention(rec, now);
      var rr = r == null ? 0 : r;
      if (needsReview(rec, todayKey, now, target)) {
        due.push({ id: id, r: rr });
      } else if (sunday && rec.wrongCount > 0) {
        sundayExtra.push({ id: id, r: rr });
      }
    }
    due.sort(function (a, b) { return a.r - b.r || a.id - b.id; });
    sundayExtra.sort(function (a, b) { return a.r - b.r || a.id - b.id; });

    var reviewIds = due.map(function (x) { return x.id; });
    if (sunday) {
      reviewIds = reviewIds.concat(sundayExtra.map(function (x) { return x.id; }));
      newIds = [];   // Sunday cleanup mode: no new sentences at all
    } else {
      var remainingNew = Math.max(0, settings.newPerDay - startedToday);
      newIds = newIds.slice(0, remainingNew);
    }
    var queue = reviewIds.concat(newIds);

    var groups = { new: [], d1: [], d3: [], d7: [], d14: [] };
    queue.forEach(function (id) {
      var st = recFor(state, id).stage;
      if (st === 0) groups.new.push(id);
      else if (st === 1) groups.d1.push(id);
      else if (st === 2) groups.d3.push(id);
      else if (st === 3) groups.d7.push(id);
      else if (st === 4) groups.d14.push(id);
    });

    return {
      ids: queue,
      groups: groups,
      counts: {
        new: groups.new.length,
        d1: groups.d1.length,
        d3: groups.d3.length,
        d7: groups.d7.length,
        d14: groups.d14.length,
        total: queue.length
      },
      sunday: sunday,
      startedToday: startedToday
    };
  }

  function estimateFinish(state, todayKey, settings, startedTodayOpt, excluded) {
    settings = mergeSettings(settings || state.settings);
    var total = (state && state.total) || TOTAL_DEFAULT;
    var remaining = 0, startedToday = 0;
    for (var id = 1; id <= total; id++) {
      if (isExcluded(id, excluded)) continue;
      var rec = recFor(state, id);
      if (rec.stage === 0) remaining++;
      if (rec.firstAt && kstDateKey(rec.firstAt) === todayKey) startedToday++;
    }
    if (startedTodayOpt != null) startedToday = startedTodayOpt;
    if (remaining === 0) return { done: true, dateKey: todayKey, days: 0, weeks: 0 };
    var rem = remaining;
    var day = todayKey;
    var capToday = (settings.sundayCleanup && isSunday(day)) ? 0 : Math.max(0, settings.newPerDay - startedToday);
    if (capToday > 0) {
      rem -= Math.min(capToday, rem);
      if (rem <= 0) return { done: false, dateKey: day, days: 0, weeks: 1 };
    }
    var guard = 0;
    while (rem > 0 && guard < 5000) {
      guard++;
      day = addDays(day, 1);
      if (settings.sundayCleanup && isSunday(day)) continue;
      rem -= settings.newPerDay;
    }
    var d = diffDays(todayKey, day);
    return { done: false, dateKey: day, days: d, weeks: Math.max(1, Math.round((d / 7) * 10) / 10) };
  }

  function buildSummary(state, todayKey, nowMs, settings, excluded) {
    settings = mergeSettings(settings || state.settings);
    var total = (state && state.total) || TOTAL_DEFAULT;
    var now = nowMs == null ? Date.now() : nowMs;
    var target = settings.targetRetention;
    var q = buildQueue(state, todayKey, now, settings, excluded);

    var started = 0, graduated = 0, vulnerable = 0, unlearned = 0, doneToday = 0;
    var rsum = 0, rcount = 0, atRisk = 0;

    for (var id = 1; id <= total; id++) {
      if (isExcluded(id, excluded)) continue;
      var rec = recFor(state, id);
      if (rec.stage === 0) unlearned++;
      else {
        started++;
        if (rec.stage >= 5) graduated++;
        else {
          var r = retention(rec, now);
          if (r != null) {
            rsum += r; rcount++;
            if (r < target) atRisk++;
          }
          if (rec.wrongCount > 0) vulnerable++;
        }
      }
      if (rec.lastAt && kstDateKey(rec.lastAt) === todayKey) doneToday++;
    }

    return {
      counts: q.counts,
      queueIds: q.ids,
      sunday: q.sunday,
      started: started,
      graduated: graduated,
      vulnerable: vulnerable,
      unlearned: unlearned,
      doneToday: doneToday,
      avgRetention: rcount ? rsum / rcount : null,
      atRisk: atRisk,
      activeCount: rcount,
      remaining: unlearned,
      estimate: estimateFinish(state, todayKey, settings, q.startedToday, excluded)
    };
  }

  function retentionBucket(r) {
    if (r == null) return 'none';
    if (r >= 0.85) return 'green';
    if (r >= 0.70) return 'yellow';
    return 'red';
  }

  /* ------------------------------------------------------------------ *
   *  Merge (sync / backup import) — newer updatedAt wins per item
   * ------------------------------------------------------------------ */
  function mergeStates(local, remote, total) {
    var loc = normalizeState(local, total);
    var out = normalizeState(loc, total);
    var localNewer = false, remoteNewer = false;
    if (!remote || typeof remote !== 'object') {
      // nothing on the server: upload if we have any progress
      localNewer = Object.keys(loc.items).some(function (k) {
        var r = loc.items[k]; return r.stage > 0 || r.updatedAt > 0;
      });
      return { state: out, localNewer: localNewer, remoteNewer: false };
    }
    var rem = normalizeState(remote, total);
    var seen = {};
    Object.keys(loc.items).forEach(function (k) { seen[k] = true; });
    Object.keys(rem.items).forEach(function (k) { seen[k] = true; });

    Object.keys(seen).forEach(function (k) {
      var l = loc.items[k], r = rem.items[k];
      if (l && !r) {
        out.items[k] = l;
        if (l.stage > 0 || l.updatedAt > 0) localNewer = true;
      } else if (!l && r) {
        out.items[k] = r;
        remoteNewer = true;
      } else {
        var lu = l.updatedAt || 0, ru = r.updatedAt || 0;
        if (ru > lu) { out.items[k] = r; remoteNewer = true; }
        else {
          out.items[k] = l;
          if (lu > ru) localNewer = true;
          // equal timestamps: if contents differ, prefer local and push
          if (lu === ru && JSON.stringify(l) !== JSON.stringify(r)) localNewer = true;
        }
      }
    });

    var ls = loc.settingsUpdatedAt || 0, rs = rem.settingsUpdatedAt || 0;
    if (rs > ls) {
      out.settings = rem.settings;
      out.settingsUpdatedAt = rs;
      if (JSON.stringify(out.settings) !== JSON.stringify(loc.settings)) remoteNewer = true;
    } else if (ls > rs) {
      localNewer = true;
    } else if (JSON.stringify(loc.settings) !== JSON.stringify(rem.settings)) {
      localNewer = true;
    }
    out.settingsUpdatedAt = Math.max(ls, rs);
    return { state: out, localNewer: localNewer, remoteNewer: remoteNewer };
  }

  return {
    MS_DAY: MS_DAY,
    S_FIRST: S_FIRST,
    EASE_DEFAULT: EASE_DEFAULT,
    EASE_MIN: EASE_MIN,
    EASE_MAX: EASE_MAX,
    GRAD_INTERVAL: GRAD_INTERVAL,
    TOTAL_DEFAULT: TOTAL_DEFAULT,
    isExcluded: isExcluded,
    OUTCOMES: OUTCOMES,
    OUTCOME_KO: OUTCOME_KO,
    OUTCOME_EN: OUTCOME_EN,
    STAGE_LABEL: STAGE_LABEL,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,

    // dates
    kstDateKey: kstDateKey,
    addDays: addDays,
    diffDays: diffDays,
    weekdayOf: weekdayOf,
    isSunday: isSunday,
    fmtKoDate: fmtKoDate,
    fmtShortDate: fmtShortDate,
    fmtLongKoDate: fmtLongKoDate,

    // grading
    tokenize: tokenize,
    levenshtein: levenshtein,
    grade: grade,
    recommendOutcome: recommendOutcome,

    // ebbinghaus
    emptyRec: emptyRec,
    normalizeRec: normalizeRec,
    retentionAt: retentionAt,
    retention: retention,
    intervalDays: intervalDays,
    stageForInterval: stageForInterval,
    applyOutcome: applyOutcome,
    predictOutcome: predictOutcome,
    manualGraduate: manualGraduate,
    manualScheduleD1: manualScheduleD1,
    manualReset: manualReset,
    retentionBucket: retentionBucket,

    // bookmark / copy practice
    setBookmark: setBookmark,
    toggleBookmark: toggleBookmark,
    bumpCopyPractice: bumpCopyPractice,
    countBookmarks: countBookmarks,
    copyCharStates: copyCharStates,
    isCopyMatch: isCopyMatch,
    chunkSentence: chunkSentence,
    chunkSentenceText: chunkSentenceText,

    // state / queue
    mergeSettings: mergeSettings,
    emptyState: emptyState,
    normalizeState: normalizeState,
    recFor: recFor,
    needsReview: needsReview,
    buildQueue: buildQueue,
    buildSummary: buildSummary,
    estimateFinish: estimateFinish,
    mergeStates: mergeStates
  };
});
