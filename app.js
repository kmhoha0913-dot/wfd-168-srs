/* WFD SRS — app (UI + state + TTS + sync) */
(function () {
  'use strict';

  var L = window.WFDLogic;
  var DATA = window.WFD_DATA || [];
  var META = window.WFD_META || {};
  var TOTAL = DATA.length || 173;        // ID 공간 최대값 (제외 문장 포함 — 상태의 id 상한)
  var byId = {};
  var EXCLUDED = {};
  DATA.forEach(function (d) { byId[d.id] = d; if (d.excluded) EXCLUDED[d.id] = true; });
  var ADDED = {};
  (META.addedIds || []).forEach(function (id) { ADDED[id] = true; });
  // 2026-12-31 정기 제외 3문장(#165 #167 #168)은 기록만 보존하고 복습·진행률·큐에서는 뺀다.
  var ACTIVE = DATA.filter(function (d) { return !d.excluded; }).length || TOTAL;
  var EXCLUDED_COUNT = TOTAL - ACTIVE;

  var LS_STATE = 'wfd168_state_v2';
  var LS_SYNC = 'wfd168_sync_code';
  var LS_CHUNK = 'wfd168_chunk_mode';
  var COPY_TARGET = 2;          // 따라 치기 반복 목표 횟수 (암기 완료까지 N회)
  var SHADOW_PAUSE_MS = 3000;   // 쉐도잉: TTS 재생 후 따라 말하기 무음 텀
  // Separate Firebase RTDB path — NEVER touches the existing daily-english sync/mh298 node.
  var SYNC_ROOT = 'https://daily-english-d2143-default-rtdb.firebaseio.com/sync/wfd168_';
  var BASE_URL = location.origin + location.pathname;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function pad3(n) { return String(n).padStart(3, '0'); }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

  /* ---------------- state ---------------- */
  function loadState() {
    var raw = null;
    try { raw = JSON.parse(lsGet(LS_STATE) || 'null'); } catch (e) { raw = null; }
    var st = L.normalizeState(raw, TOTAL);
    st.total = TOTAL;
    return st;
  }
  function saveState() {
    try { localStorage.setItem(LS_STATE, JSON.stringify(state)); } catch (e) {}
  }
  var state = loadState();

  var ui = {
    tab: 'home',
    session: null,
    allFilter: 'all',
    allQuery: '',
    allSort: 'id',
    chunkOn: lsGet(LS_CHUNK) === '1',
    copy: null          // { open, typed, counted, done } — 현재 결과 카드의 따라 치기 상태
  };

  /* ---------------- toast ---------------- */
  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('is-show'); }, 2400);
  }

  /* ---------------- theme ---------------- */
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function resolvedTheme() {
    var t = state.settings.theme;
    if (t === 'dark' || t === 'light') return t;
    return (mq && mq.matches) ? 'dark' : 'light';
  }
  function applyTheme() {
    var t = resolvedTheme();
    document.documentElement.setAttribute('data-theme', t);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#0B120E' : '#0E3A23');
    var btn = $('themeBtn');
    if (btn) {
      btn.textContent = state.settings.theme === 'dark' ? '🌙' : state.settings.theme === 'light' ? '☀️' : '🌓';
      btn.title = '테마: ' + ({ system: '시스템', light: '라이트', dark: '다크' })[state.settings.theme];
    }
  }
  if (mq) {
    if (mq.addEventListener) mq.addEventListener('change', applyTheme);
    else if (mq.addListener) mq.addListener(applyTheme);
  }

  /* ---------------- settings ---------------- */
  function updateSettings(patch) {
    var merged = {};
    Object.keys(state.settings).forEach(function (k) { merged[k] = state.settings[k]; });
    Object.keys(patch).forEach(function (k) { merged[k] = patch[k]; });
    state.settings = L.mergeSettings(merged);
    state.settingsUpdatedAt = Date.now();
    saveState();
    renderAll();
    scheduleSyncPush();
  }

  /* ---------------- bookmark (★ 찜) ---------------- */
  function isBookmarked(id) {
    return L.recFor(state, id).bookmarked === true;
  }
  function bookmarkBtnHTML(on) {
    return on ? '★ 북마크됨' : '+ 북마크';
  }
  function refreshBookmarkUI() {
    var s = ui.session;
    var on = !!(s && s.currentId && isBookmarked(s.currentId));
    var b1 = $('btnBookmark');
    if (b1) {
      b1.textContent = bookmarkBtnHTML(on);
      b1.classList.toggle('is-on', on);
      b1.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    var b2 = $('btnBookmarkRes');
    if (b2) {
      b2.textContent = bookmarkBtnHTML(on);
      b2.classList.toggle('is-on', on);
      b2.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    var bm = $('homeBookmarkCount');
    if (bm) bm.textContent = '★ 북마크 ' + L.countBookmarks(state) + '문장';
  }
  function toggleBookmarkFor(id) {
    var rec = L.recFor(state, id);
    var next = L.toggleBookmark(rec, Date.now());
    state.items[id] = next;
    saveState();
    scheduleSyncPush();
    refreshBookmarkUI();
    toast(next.bookmarked ? '★ #' + pad3(id) + ' 북마크에 추가했어요' : '#' + pad3(id) + ' 북마크 해제');
    return next.bookmarked;
  }

  /* ============================================================
   *  SVG forgetting curve
   * ============================================================ */
  function curveSVG(opts) {
    var W = 440, H = 176, x0 = 38, y0 = 14, x1 = W - 12, y1 = H - 28;
    var pw = x1 - x0, ph = y1 - y0;
    var days = Math.max(1, opts.days);
    function px(t) { return x0 + (t / days) * pw; }
    function py(r) { return y0 + (1 - r) * ph; }
    var parts = [];

    [0, 0.5, 1].forEach(function (r) {
      parts.push('<line x1="' + x0 + '" y1="' + py(r).toFixed(1) + '" x2="' + x1 + '" y2="' + py(r).toFixed(1) + '" class="cv-grid"/>');
      parts.push('<text x="' + (x0 - 5) + '" y="' + (py(r) + 3).toFixed(1) + '" text-anchor="end" class="cv-text">' + Math.round(r * 100) + '%</text>');
    });

    var target = opts.target;
    if (target > 0 && target < 1) {
      var ty = py(target);
      parts.push('<line x1="' + x0 + '" y1="' + ty.toFixed(1) + '" x2="' + x1 + '" y2="' + ty.toFixed(1) + '" class="cv-target"/>');
      parts.push('<text x="' + x1 + '" y="' + (ty - 4).toFixed(1) + '" text-anchor="end" class="cv-text cv-target-text">목표 ' + Math.round(target * 100) + '%</text>');
    }

    var ticks = 4;
    for (var k = 0; k <= ticks; k++) {
      var tt = Math.round(days * k / ticks);
      parts.push('<line x1="' + px(tt).toFixed(1) + '" y1="' + y1 + '" x2="' + px(tt).toFixed(1) + '" y2="' + (y1 + 4) + '" class="cv-axis"/>');
      parts.push('<text x="' + px(tt).toFixed(1) + '" y="' + (y1 + 17) + '" text-anchor="middle" class="cv-text">' + tt + '일</text>');
    }

    (opts.curves || []).forEach(function (c) {
      if (!(c.S > 0)) return;
      var pts = [], N = 80;
      for (var i = 0; i <= N; i++) {
        var t = days * i / N;
        var r = Math.exp(-t / c.S);
        pts.push(px(t).toFixed(1) + ',' + py(r).toFixed(1));
      }
      if (c.fill) {
        parts.push('<polygon points="' + x0 + ',' + y1 + ' ' + pts.join(' ') + ' ' + x1 + ',' + y1 + '" class="cv-fill"/>');
      }
      parts.push('<polyline points="' + pts.join(' ') + '" class="cv-line ' + (c.cls === 'prev' ? 'cv-line-prev' : 'cv-line-new') + '"/>');
    });

    if (opts.marker && opts.marker.day != null && opts.marker.S > 0) {
      var md = Math.min(days, opts.marker.day);
      var mx = px(md);
      var mr = Math.exp(-md / opts.marker.S);
      var my = py(mr);
      parts.push('<line x1="' + mx.toFixed(1) + '" y1="' + y0 + '" x2="' + mx.toFixed(1) + '" y2="' + y1 + '" class="cv-marker"/>');
      parts.push('<circle cx="' + mx.toFixed(1) + '" cy="' + my.toFixed(1) + '" r="4.5" class="cv-dot"/>');
      var anchor = mx > x1 - 86 ? 'end' : 'start';
      var lx = anchor === 'end' ? mx - 7 : mx + 7;
      parts.push('<text x="' + lx.toFixed(1) + '" y="' + (y0 + 12) + '" text-anchor="' + anchor + '" class="cv-text cv-label-strong">' + esc(opts.marker.label) + '</text>');
    }
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="에빙하우스 망각곡선 그래프">' + parts.join('') + '</svg>';
  }

  /* ============================================================
   *  HOME / DASHBOARD
   * ============================================================ */
  function setChip(id, numId, val) {
    $(numId).textContent = val;
    $(id).classList.toggle('is-zero', !val);
  }

  function avgActiveStability() {
    var sum = 0, n = 0;
    for (var id = 1; id <= TOTAL; id++) {
      if (EXCLUDED[id]) continue;
      var rec = L.recFor(state, id);
      if (rec.stage >= 1 && rec.stage <= 4 && rec.stability > 0) { sum += rec.stability; n++; }
    }
    return n ? sum / n : 0;
  }

  function renderHome() {
    var now = Date.now(), today = L.kstDateKey(now);
    var s = L.buildSummary(state, today, now, state.settings, EXCLUDED);
    var targetPct = Math.round(state.settings.targetRetention * 100);
    var sS = state.settings;

    $('homeDate').textContent = L.fmtLongKoDate(today) + ' · KST';
    $('sundayBadge').hidden = !s.sunday;
    var bmEl = $('homeBookmarkCount');
    if (bmEl) bmEl.textContent = '★ 북마크 ' + L.countBookmarks(state) + '문장';

    setChip('chipNew', 'statNew', s.counts.new);
    setChip('chipD1', 'statD1', s.counts.d1);
    setChip('chipD3', 'statD3', s.counts.d3);
    setChip('chipD7', 'statD7', s.counts.d7);
    setChip('chipD14', 'statD14', s.counts.d14);
    setChip('chipDone', 'statDone', s.doneToday);

    var startBtn = $('btnStartSession');
    if (s.counts.total > 0) {
      startBtn.disabled = false;
      startBtn.innerHTML = '오늘의 세션 시작 <span id="sessionCount">(' + s.counts.total + '문장)</span>';
      var reviewN = s.counts.total - s.counts.new;
      $('heroNote').textContent = s.sunday
        ? '일요일 청소 모드 — 신규 0개 · 망각 위험(R<' + targetPct + '%)·오답 누적 문장 ' + reviewN + '개를 기억 보유율 낮은 순으로 복습해요.'
        : '복습 ' + reviewN + '문장(R 낮은 순, 잊기 직전부터) + 신규 ' + s.counts.new + '문장 · 약 ' + Math.max(5, s.counts.total * 6) + '분 예상';
    } else {
      startBtn.disabled = true;
      startBtn.textContent = '오늘 할 일 끝! 🎉';
      var nextDue = findNextDue(today);
      $('heroNote').textContent = nextDue
        ? '오늘 큐는 비었어요. 다음 복습일은 ' + L.fmtKoDate(nextDue) + ' (' + nextDue + ') — 자동으로 다시 채워져요.'
        : (s.sunday ? '일요일 청소 모드 — 복습할 문장이 없어요. 내일 새 문장이 기다려요.' : '모든 문장을 다 익혔어요! 전체 ' + ACTIVE + ' 탭에서 연습할 수 있어요.');
    }

    // avg retention & risk
    var avgEl = $('avgRetention');
    if (s.avgRetention == null) avgEl.innerHTML = '—';
    else avgEl.innerHTML = Math.round(s.avgRetention * 100) + '<small>%</small>';
    $('avgRetentionSub').textContent = s.activeCount
      ? '복습 중 ' + s.activeCount + '문장 평균 · 졸업 제외 (목표 ' + targetPct + '%)'
      : '아직 복습 중인 문장이 없어요 (목표 ' + targetPct + '%)';
    var risk = $('riskBadge');
    risk.classList.toggle('has-risk', s.atRisk > 0);
    risk.innerHTML = (s.atRisk > 0 ? '⚠️ 망각 위험 ' : '✅ 망각 위험 ') + s.atRisk + '문장 <small>(R &lt; 목표 ' + targetPct + '%)</small>';

    // progress (제외 3문장 뺀 활성 170문장 기준)
    var pctStart = Math.round((s.started / ACTIVE) * 100);
    var pctGrad = Math.round((s.graduated / ACTIVE) * 100);
    var pctVuln = Math.round((s.vulnerable / ACTIVE) * 100);
    $('progStartText').textContent = s.started + ' / ' + ACTIVE;
    $('progStartFill').style.width = pctStart + '%';
    $('progGradText').textContent = s.graduated + ' / ' + ACTIVE;
    $('progGradFill').style.width = pctGrad + '%';
    $('progVulnText').textContent = s.vulnerable + '문장';
    $('progVulnFill').style.width = Math.max(pctVuln, s.vulnerable ? 2 : 0) + '%';

    // estimate
    if (s.estimate.done) {
      $('estDate').textContent = '완주! 🎉';
      $('estSub').textContent = ACTIVE + '문장 모두 학습 시작';
    } else {
      $('estDate').textContent = L.fmtLongKoDate(s.estimate.dateKey);
      $('estSub').textContent = '· 약 ' + s.estimate.weeks + '주 (주 6일 × 하루 ' + sS.newPerDay + '문장' + (sS.sundayCleanup ? ', 일요일 휴식' : '') + ')';
    }

    // curve card
    var avgS = avgActiveStability();
    $('curveLegendPill').textContent = '목표 보유율 ' + targetPct + '%';
    var curves = avgS > 0
      ? [{ S: L.S_FIRST, cls: 'prev' }, { S: Math.max(avgS, L.S_FIRST), cls: 'new', fill: true }]
      : [{ S: L.S_FIRST, cls: 'prev' }, { S: 23.8, cls: 'new', fill: true }];
    $('homeCurve').innerHTML = curveSVG({ days: 30, target: state.settings.targetRetention, curves: curves });
    if (avgS > 0) {
      $('curveExplain').textContent = 'R(t)=e^(−t/S) · 지금 복습 중 문장의 평균 안정성 S=' + (Math.round(avgS * 10) / 10) + ' (첫 학습 S=4.5) — 복습할 때마다 S가 커져 곡선이 완만해지고, 목표 ' + targetPct + '%까지 버티는 시간이 다음 복습일이 돼요.';
    } else {
      $('curveExplain').textContent = 'R(t)=e^(−t/S) · 첫 학습(좋음/Good)은 S=4.5로 시작해 약 1일 뒤 ' + targetPct + '%까지 떨어져요. 복습할 때마다 S가 ×ease로 커져 곡선이 점점 완만해지고, 간격도 1→3→7→14→30일+로 늘어나요.';
    }
  }

  function findNextDue(today) {
    var best = null;
    for (var id = 1; id <= TOTAL; id++) {
      if (EXCLUDED[id]) continue;
      var rec = L.recFor(state, id);
      if (rec.stage >= 1 && rec.stage <= 4 && rec.nextDue && rec.nextDue > today) {
        if (!best || rec.nextDue < best) best = rec.nextDue;
      }
    }
    return best;
  }

  /* ============================================================
   *  TTS (Web Speech API)
   * ============================================================ */
  var tts = {
    supported: !!(window.speechSynthesis && window.SpeechSynthesisUtterance),
    voices: [],
    timer: null
  };

  function loadVoices() {
    if (!tts.supported) return;
    try {
      tts.voices = window.speechSynthesis.getVoices().filter(function (v) { return /^en([-_]|$)/i.test(v.lang || ''); });
    } catch (e) { tts.voices = []; }
    updateVoiceInfo();
  }
  if (tts.supported) {
    loadVoices();
    try {
      if (window.speechSynthesis.addEventListener) window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
      else window.speechSynthesis.onvoiceschanged = loadVoices;
    } catch (e) {}
  }

  function accentPrefix(accent) {
    return ({ US: 'en-us', UK: 'en-gb', AU: 'en-au' })[accent] || 'en-us';
  }
  function findVoice(accent) {
    var list = tts.voices;
    if (!list.length) return null;
    var want = accentPrefix(accent);
    function norm(v) { return String(v.lang || '').replace('_', '-').toLowerCase(); }
    var exact = list.filter(function (v) { return norm(v) === want; });
    if (exact.length) {
      var d = exact.filter(function (v) { return v.default; })[0];
      return d || exact.filter(function (v) { return v.localService; })[0] || exact[0];
    }
    return null;
  }
  function findAnyEnglishVoice() {
    var list = tts.voices;
    if (!list.length) return null;
    return list.filter(function (v) { return v.default; })[0] || list[0];
  }

  function updateVoiceInfo() {
    var el = $('voiceInfo');
    if (!el) return;
    if (!tts.supported) {
      el.textContent = '이 브라우저는 음성 합성(TTS)을 지원하지 않아요. Chrome / Safari / Edge 최신 버전에서 열어 보세요.';
      return;
    }
    if (!tts.voices.length) {
      el.textContent = '영어 음성을 불러오는 중… (기기에 TTS 영어 음성이 없으면 다른 음성으로 대체되거나 재생되지 않을 수 있어요)';
      return;
    }
    var want = state.settings.ttsAccent;
    var v = findVoice(want);
    if (v) {
      el.textContent = '이 기기 영어 음성 ' + tts.voices.length + '개 · ' + want + ' 선택 → “' + v.name + '” (' + v.lang + ')';
    } else {
      var any = findAnyEnglishVoice();
      el.textContent = '이 기기 영어 음성 ' + tts.voices.length + '개 · ' + want + ' 전용 음성이 없어 기본 영어 음성' + (any ? ' “' + any.name + '” (' + any.lang + ')' : '') + '(으)로 재생돼요.';
    }
  }

  function showTtsNote(msg) {
    var n = $('ttsNote');
    n.textContent = msg;
    n.hidden = false;
  }
  function hideTtsNote() { $('ttsNote').hidden = true; }

  function buildUtterance(text) {
    if (!tts.voices.length) loadVoices();
    var accent = state.settings.ttsAccent;
    var voice = findVoice(accent) || findAnyEnglishVoice();
    var u = new SpeechSynthesisUtterance(text);
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    else u.lang = ({ US: 'en-US', UK: 'en-GB', AU: 'en-AU' })[accent] || 'en-US';
    u.rate = state.settings.ttsSpeed;
    u.pitch = 1;
    u.volume = 1;
    var words = String(text).split(/\s+/).length;
    var expectMs = Math.max(2500, (words * 420) / Math.max(0.5, u.rate) + 2200);
    return { u: u, expectMs: expectMs };
  }

  /* ---------------- 쉐도잉 모드 (정답 문장 자동 반복 재생) ---------------- */
  var shadow = { on: false, phase: 'idle', timer: null, itemId: null };

  function updateShadowUI() {
    var btn = $('btnShadow');
    if (btn) {
      btn.textContent = shadow.on ? '■ 쉐도잉 중지' : '🔁 쉐도잉';
      btn.classList.toggle('is-on', shadow.on);
      btn.setAttribute('aria-pressed', shadow.on ? 'true' : 'false');
    }
    var st = $('shadowStatus');
    if (st) {
      if (!shadow.on) { st.hidden = true; st.textContent = ''; }
      else {
        st.hidden = false;
        st.textContent = shadow.phase === 'pause'
          ? '🗣 따라 말하기 시간… ' + Math.round(SHADOW_PAUSE_MS / 1000) + '초 뒤 다시 재생'
          : '🔊 재생 중 — 들으면서 그대로 따라 말해보세요';
        st.dataset.phase = shadow.phase;
      }
    }
  }

  function shadowStop() {
    clearTimeout(shadow.timer);
    shadow.timer = null;
    var was = shadow.on;
    shadow.on = false;
    shadow.phase = 'idle';
    shadow.itemId = null;
    try { if (tts.supported) window.speechSynthesis.cancel(); } catch (e) {}
    if (was || $('btnShadow')) updateShadowUI();
  }

  function shadowSpeak() {
    if (!shadow.on || shadow.itemId == null) return;
    var item = byId[shadow.itemId];
    if (!item) { shadowStop(); return; }
    try { window.speechSynthesis.cancel(); } catch (e) {}
    shadow.phase = 'speaking';
    updateShadowUI();
    var built = buildUtterance(item.en);
    var finished = false;
    function onDone() {
      if (finished) return;
      finished = true;
      clearTimeout(shadow.timer);
      shadow.timer = null;
      if (!shadow.on) return;
      shadow.phase = 'pause';
      updateShadowUI();
      shadow.timer = setTimeout(function () {
        shadow.timer = null;
        if (!shadow.on) return;
        shadowSpeak();
      }, SHADOW_PAUSE_MS);
    }
    built.u.onend = onDone;
    built.u.onerror = onDone;
    shadow.timer = setTimeout(onDone, built.expectMs);
    try { window.speechSynthesis.speak(built.u); } catch (e) { onDone(); }
  }

  function shadowStart() {
    var s = ui.session;
    if (!s || !s.attempt) return;
    if (!tts.supported) { toast('이 브라우저는 음성 합성(TTS)을 지원하지 않아요'); return; }
    clearTimeout(shadow.timer); shadow.timer = null;
    shadow.on = true;
    shadow.itemId = s.attempt.id;
    shadowSpeak();
  }

  function toggleShadow() {
    if (shadow.on) shadowStop();
    else shadowStart();
  }

  function playAnswerAudio() {
    var s = ui.session;
    if (!s || !s.attempt) return;
    var item = byId[s.attempt.id];
    if (!item) return;
    if (!tts.supported) { toast('이 브라우저는 음성 합성(TTS)을 지원하지 않아요'); return; }
    if (shadow.on) shadowStop();
    try { window.speechSynthesis.cancel(); } catch (e) {}
    var built = buildUtterance(item.en);
    var btn = $('btnAnsPlay');
    if (btn) {
      btn.classList.add('is-playing');
      setTimeout(function () { if (btn) btn.classList.remove('is-playing'); }, Math.min(built.expectMs, 1400));
    }
    try { window.speechSynthesis.speak(built.u); } catch (e) {}
  }

  function playAudio() {
    var s = ui.session;
    if (!s || !s.currentId) return;
    var item = byId[s.currentId];
    if (!item) return;
    if (!tts.supported) {
      showTtsNote('이 브라우저는 음성 합성(TTS)을 지원하지 않아요. 문장을 소리 내어 읽거나 "힌트·해석 보기"로 정답을 확인하세요.');
      return;
    }
    hideTtsNote();
    try { window.speechSynthesis.cancel(); } catch (e) {}
    var built = buildUtterance(item.en);
    var u = built.u;

    s.playCount = (s.playCount || 0) + 1;
    updatePlayBadge();
    var btn = $('btnPlay');
    btn.classList.add('is-playing');
    $('btnPlayLabel').textContent = '재생 중…';

    var finished = false;
    function done() {
      if (finished) return;
      finished = true;
      clearTimeout(tts.timer);
      btn.classList.remove('is-playing');
      if (ui.session === s) $('btnPlayLabel').textContent = s.playCount ? '다시 듣기' : '재생';
    }
    u.onend = done;
    u.onerror = function (ev) {
      done();
      var err = ev && ev.error;
      if (err && err !== 'interrupted' && err !== 'canceled') {
        showTtsNote('음성 재생에 실패했어요 (' + err + '). 다시 눌러 보거나 설정에서 다른 억양을 골라 보세요.');
      }
    };
    // safety reset if onend never fires (some headless/older engines)
    clearTimeout(tts.timer);
    tts.timer = setTimeout(done, built.expectMs);

    try {
      window.speechSynthesis.speak(u);
    } catch (e) {
      done();
      showTtsNote('음성 재생 중 오류가 발생했어요: ' + (e && e.message ? e.message : e));
    }
  }

  /* ============================================================
   *  PRACTICE
   * ============================================================ */
  var SPEEDS = [0.75, 0.9, 1.0, 1.15, 1.3];
  var ACCENTS = ['US', 'UK', 'AU'];

  function renderPracticeSegs() {
    var sp = $('pSpeedSeg'), ac = $('pAccentSeg');
    if (!sp || !ac) return;
    sp.innerHTML = SPEEDS.map(function (v) {
      return '<button type="button" data-speed="' + v + '" class="' + (Math.abs(v - state.settings.ttsSpeed) < 1e-9 ? 'is-on' : '') + '">' + v + 'x</button>';
    }).join('');
    ac.innerHTML = ACCENTS.map(function (v) {
      return '<button type="button" data-accent="' + v + '" class="' + (v === state.settings.ttsAccent ? 'is-on' : '') + '">' + v + '</button>';
    }).join('');
  }

  function startSession(ids, origin) {
    var now = Date.now(), today = L.kstDateKey(now);
    if (!ids) ids = L.buildQueue(state, today, now, state.settings, EXCLUDED).ids.slice();
    else ids = ids.filter(function (id) { return !EXCLUDED[id]; });   // 제외 문장은 연습 대상에서 제외
    if (!ids.length) { toast('오늘 복습할 문장이 없어요'); return; }
    ui.session = {
      origin: origin || 'session',
      initialTotal: ids.length,
      queue: ids.slice(),
      currentId: null,
      playCount: 0,
      graded: false,
      attempt: null,
      log: [],
      skipStreak: 0,
      startedAt: now
    };
    ui.tab = 'home';
    setActiveTab('home');
    loadQuestion(ids[0]);
  }

  function endSession() {
    shadowStop();
    ui.copy = null;
    try { if (tts.supported) window.speechSynthesis.cancel(); } catch (e) {}
    ui.session = null;
    hideTtsNote();
    showDashboard();
    renderHome();
  }

  function stageType(rec, r) {
    if (rec.stage === 0) return { label: '신규', cls: 'pill-new' };
    if (rec.stage >= 5) return { label: '졸업 문장 연습', cls: 'pill-grad' };
    if (rec.wrongCount > 0) return { label: L.STAGE_LABEL[rec.stage] + ' 복습 · 취약', cls: 'pill-risk' };
    if (r != null && r < state.settings.targetRetention) return { label: L.STAGE_LABEL[rec.stage] + ' 복습 · 망각 위험', cls: 'pill-risk' };
    return { label: L.STAGE_LABEL[rec.stage] + ' 복습', cls: 'pill-soft' };
  }

  function loadQuestion(id) {
    var s = ui.session;
    if (!s) return;
    shadowStop();
    ui.copy = null;
    s.currentId = id;
    s.playCount = 0;
    s.graded = false;
    s.attempt = null;
    var item = byId[id];
    var rec = L.recFor(state, id);
    var r = L.retention(rec, Date.now());
    var tp = stageType(rec, r);

    $('pType').textContent = tp.label;
    $('pType').className = 'pill ' + tp.cls;
    $('pId').textContent = '#' + pad3(id);
    $('pSStatus').textContent = (rec.stage > 0 && r != null)
      ? 'R ' + Math.round(r * 100) + '% · S ' + rec.stability + ' · ease ' + rec.ease
      : '';

    updatePlayBadge();
    $('btnPlayLabel').textContent = '재생';
    $('btnPlay').classList.remove('is-playing');

    var input = $('answerInput');
    input.value = '';
    input.disabled = false;
    $('pasteWarn').hidden = true;
    $('hintPanel').hidden = true;
    $('btnHint').setAttribute('aria-expanded', 'false');
    $('btnHint').textContent = '힌트·해석 보기';
    $('peekAnswer').hidden = true;
    $('resultCard').hidden = true;
    $('resultCard').innerHTML = '';
    $('practiceCard').hidden = false;
    $('sessionDone').hidden = true;
    $('btnGrade').disabled = false;
    $('btnSkip').disabled = false;
    hideTtsNote();

    // hint data
    var toks = L.tokenize(item.en);
    $('hintKo').textContent = item.ko;
    $('hintCount').textContent = '단어 ' + toks.length + '개 · 첫 글자 대문자, 끝 마침표로 시작해요';
    $('hintMask').textContent = toks.map(function (w) { return w.charAt(0).toUpperCase() + '_'.repeat(Math.max(0, w.length - 1)); }).join(' ');
    $('peekAnswer').textContent = item.en;

    renderPracticeSegs();
    updateProgressBar();
    refreshBookmarkUI();
    showPracticeView();

    var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (!coarse && window.innerWidth > 760) {
      setTimeout(function () { try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); } }, 20);
    }
  }

  function updatePlayBadge() {
    var n = ui.session ? ui.session.playCount || 0 : 0;
    var badge = $('pPlayBadge');
    if (n === 0) badge.textContent = '재생 0회 · 2번 듣고 정답 확인';
    else if (n === 1) badge.textContent = '재생 1회 · 한 번 더 들어보세요';
    else if (n === 2) badge.textContent = '재생 2회 · 이제 받아쓰기!';
    else badge.textContent = '재생 ' + n + '회 · 초보는 2번까지가 좋아요';
    if (!ui.session || !ui.session.playCount) $('btnPlayLabel').textContent = '재생';
  }

  function updateProgressBar() {
    var s = ui.session;
    if (!s) return;
    var pos = s.initialTotal - s.queue.length + 1;
    $('pIndex').textContent = pos + ' / ' + s.initialTotal;
    var frac = (pos - 1 + (s.graded ? 1 : 0)) / s.initialTotal;
    $('pBarFill').style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%';
  }

  function doGrade() {
    var s = ui.session;
    if (!s || s.graded) return;
    var id = s.currentId;
    var item = byId[id];
    var rawInput = $('answerInput').value;
    if (!rawInput.trim()) {
      toast('먼저 문장을 받아 적어 주세요');
      $('answerInput').focus();
      return;
    }
    var g = L.grade(item.en, rawInput, { ignoreOrder: state.settings.ignoreOrder });
    var plays = s.playCount || 0;
    var recBefore = L.normalizeRec(state.items && state.items[id]);
    var recommended = L.recommendOutcome(g, plays);
    var now = Date.now(), today = L.kstDateKey(now);
    var recAfter = L.applyOutcome(recBefore, recommended, { nowMs: now, targetRetention: state.settings.targetRetention, todayKey: today });

    s.attempt = {
      id: id,
      grade: g,
      playCount: plays,
      recommended: recommended,
      selected: recommended,
      recBefore: recBefore,
      recAfter: recAfter,
      now: now,
      today: today,
      qf: null,
      qfOpen: false
    };
    state.items[id] = recAfter;
    s.graded = true;
    recordLog(s, id, g, recommended);

    $('answerInput').disabled = true;
    $('btnGrade').disabled = true;
    shadowStop();
    ui.copy = null;
    try { if (tts.supported) window.speechSynthesis.cancel(); } catch (e) {}
    $('btnPlay').classList.remove('is-playing');
    updateProgressBar();
    renderResult();
    saveState();
    scheduleSyncPush();
    setTimeout(function () {
      var nx = $('btnNext');
      if (nx) { try { nx.focus({ preventScroll: true }); } catch (e) {} }
    }, 30);
  }

  function recordLog(s, id, g, outcome) {
    s.log = (s.log || []).filter(function (e) { return e.id !== id; });
    s.log.push({ id: id, accuracyPct: g.accuracyPct, wrong: g.wrong, outcome: outcome });
  }

  function selectOutcome(outcome) {
    var s = ui.session;
    if (!s || !s.attempt) return;
    var a = s.attempt;
    if (!a.recBefore) return;
    var recAfter = L.applyOutcome(a.recBefore, outcome, { nowMs: a.now, targetRetention: state.settings.targetRetention, todayKey: a.today });
    // 북마크·따라 치기 횟수는 SRS 재계산과 무관하게 현재 저장값을 유지
    var cur = L.recFor(state, a.id);
    recAfter.bookmarked = cur.bookmarked;
    recAfter.copyPracticeCount = Math.max(recAfter.copyPracticeCount || 0, cur.copyPracticeCount || 0);
    a.selected = outcome;
    a.recAfter = recAfter;
    a.qfOpen = false;
    a.qf = null;
    state.items[a.id] = recAfter;
    recordLog(s, a.id, a.grade, outcome);
    saveState();
    scheduleSyncPush();
    renderResult();
    setTimeout(function () {
      var nx = $('btnNext');
      if (nx) { try { nx.focus({ preventScroll: true }); } catch (e) {} }
    }, 20);
  }

  function outcomeButtonHTML(o, a, preds) {
    var p = preds[o];
    var sel = a.selected === o;
    var days = p.graduated ? '🎓 졸업' : '+' + p.interval + '일';
    var sub = p.graduated ? 'S ' + p.stability + ' · 30일+ 안정' : 'S ' + p.stability + ' · ease ' + p.ease;
    return '<button type="button" class="outcome-btn' + (sel ? ' is-selected' : '') + '" data-outcome="' + o + '" aria-pressed="' + (sel ? 'true' : 'false') + '">' +
      (o === a.recommended ? '<span class="ob-star">추천</span>' : '') +
      '<span class="ob-title">' + L.OUTCOME_KO[o] + ' <small>' + L.OUTCOME_EN[o] + '</small></span>' +
      '<span class="ob-days">' + days + '</span>' +
      '<span class="ob-sub">' + sub + '</span>' +
      '</button>';
  }

  function outcomeBrief(o, a, p) {
    var until = p.graduated ? '졸업 🎓 (다음 복습 없음)' : '다음 복습 ' + L.fmtKoDate(p.nextDue) + ' (+' + p.interval + '일)';
    var before = a.recBefore.stability > 0 ? a.recBefore.stability : 0;
    if (o === 'again') return '기억 안정성 S를 4.5로 리셋 · 오답 +1 · ease ' + before + '→' + p.ease + ' — 내일(D+1) 다시 복습';
    if (o === 'hard') return 'S ' + before + '→' + p.stability + ' (×1.15) · ease −0.15 — 짧게 재복습, ' + until;
    if (o === 'good') return (a.recBefore.stability > 0 ? 'S ' + before + '→' + p.stability + ' (× ease ' + a.recBefore.ease + ')' : '첫 학습 S=4.5') + ' — ' + until;
    return (a.recBefore.stability > 0 ? 'S ' + before + '→' + p.stability + ' (× ease ×1.35)' : '첫 학습 S=4.5×' + a.recBefore.ease + '×1.35 → ' + p.stability) + ' · ease +0.1 — ' + until;
  }

  /* ---------------- 정답 패널 · 끊어 읽기 · 따라 치기 ---------------- */
  function resAttemptItem() {
    var s = ui.session;
    if (!s || !s.attempt) return null;
    return byId[s.attempt.id] || null;
  }
  function setChunkMode(on) {
    ui.chunkOn = !!on;
    lsSet(LS_CHUNK, ui.chunkOn ? '1' : '0');
    var t = $('chunkToggle');
    if (t) t.checked = ui.chunkOn;
    renderAnswerDisplay();
  }
  function renderAnswerDisplay() {
    var el = $('ansSentence');
    var item = resAttemptItem();
    if (!el || !item) return;
    if (ui.chunkOn) {
      var chunks = L.chunkSentence(item.en);
      el.innerHTML = chunks.map(esc).join('<span class="chunk-sep"> / </span>');
      el.classList.add('is-chunked');
      el.dataset.chunked = '1';
    } else {
      el.textContent = item.en;
      el.classList.remove('is-chunked');
      el.dataset.chunked = '0';
    }
  }
  function copyBadgeText(count) {
    count = count || 0;
    if (count <= 0) return '암기 완료까지 ' + COPY_TARGET + '회 남음';
    if (count < COPY_TARGET) return '암기 완료까지 ' + (COPY_TARGET - count) + '회 남음';
    return '🎓 암기 완료 (' + count + '회 완료)';
  }
  function renderCopyRef() {
    var el = $('copyRef');
    var item = resAttemptItem();
    if (!el || !item) return;
    var ref = item.en;
    var typed = (ui.copy && ui.copy.typed) || '';
    var states = L.copyCharStates(ref, typed);
    var html = '', ok = 0, bad = 0, todo = 0;
    for (var i = 0; i < ref.length; i++) {
      var st = states[i];
      if (st === 'ok') ok++; else if (st === 'bad') bad++; else todo++;
      html += '<span class="cc ' + st + '">' + esc(ref.charAt(i)) + '</span>';
    }
    if (typed.length > ref.length) {
      html += '<span class="cc bad cp-extra">' + esc(typed.slice(ref.length)) + '</span>';
    }
    el.innerHTML = html;
    el.dataset.ok = String(ok); el.dataset.bad = String(bad); el.dataset.todo = String(todo);
  }
  function updateCopyStatus() {
    var st = $('copyStatus');
    var item = resAttemptItem();
    var a = ui.session && ui.session.attempt;
    if (!st || !item || !a) return;
    var rec = L.recFor(state, a.id);
    if (ui.copy && ui.copy.done) {
      st.textContent = '✅ 따라 치기 완료! (' + rec.copyPracticeCount + '회 완료 · ' + copyBadgeText(rec.copyPracticeCount) + ')';
      st.classList.add('is-done');
    } else {
      st.textContent = '';
      st.classList.remove('is-done');
    }
    var badge = $('copyBadge');
    if (badge) badge.textContent = copyBadgeText(rec.copyPracticeCount);
  }
  function renderCopyUI() {
    var cp = $('copyPanel');
    var item = resAttemptItem();
    if (!cp || !item) return;
    if (!ui.copy) ui.copy = { open: false, typed: '', counted: false, done: false };
    cp.hidden = !ui.copy.open;
    var tg = $('btnCopyToggle');
    if (tg) {
      tg.textContent = ui.copy.open ? '⌨️ 따라 치기 닫기' : '⌨️ 키보드로 따라 쳐보세요';
      tg.setAttribute('aria-expanded', ui.copy.open ? 'true' : 'false');
    }
    var input = $('copyInput');
    if (input && input.value !== ui.copy.typed) input.value = ui.copy.typed;
    renderCopyRef();
    updateCopyStatus();
  }
  function toggleCopyPanel(open) {
    if (!ui.copy) return;
    ui.copy.open = open === undefined ? !ui.copy.open : !!open;
    renderCopyUI();
    if (ui.copy.open) {
      var inp = $('copyInput');
      if (inp) setTimeout(function () { try { inp.focus({ preventScroll: true }); } catch (e) {} }, 30);
    }
  }
  function clearCopyInput() {
    if (!ui.copy) return;
    ui.copy.typed = '';
    ui.copy.counted = false;
    ui.copy.done = false;
    var inp = $('copyInput');
    if (inp) inp.value = '';
    renderCopyRef();
    updateCopyStatus();
    if (inp) { try { inp.focus({ preventScroll: true }); } catch (e) {} }
  }
  function onCopyInput(val) {
    var s = ui.session, a = s && s.attempt;
    var item = resAttemptItem();
    if (!a || !item || !ui.copy) return;
    ui.copy.typed = val;
    renderCopyRef();
    var matched = L.isCopyMatch(item.en, val);
    if (matched && !ui.copy.counted) {
      ui.copy.counted = true;
      var rec = L.recFor(state, a.id);
      var next = L.bumpCopyPractice(rec, Date.now());
      state.items[a.id] = next;
      saveState();
      scheduleSyncPush();
      toast('✅ 따라 치기 완료! (' + next.copyPracticeCount + '회)');
    }
    ui.copy.done = matched;
    updateCopyStatus();
  }

  function renderResult() {
    var s = ui.session;
    if (!s || !s.attempt) return;
    var a = s.attempt;
    var g = a.grade;
    var item = byId[a.id];
    var target = state.settings.targetRetention;
    var targetPct = Math.round(target * 100);
    var pct = g.accuracyPct;
    var ringCls = pct >= 90 ? '' : (pct >= 70 ? ' mid' : ' low');

    var preds = {};
    ['again', 'hard', 'good', 'easy'].forEach(function (o) {
      preds[o] = L.predictOutcome(a.recBefore, o, target, a.now);
    });
    var after = a.recAfter;
    var selP = preds[a.selected];

    var headline = a.selected === 'again' ? '아쉬워요, 다시 도전!'
      : a.selected === 'hard' ? '간신히 맞혔어요 — 어려움'
      : a.selected === 'good' ? '좋아요, 기억에 남았어요!'
      : '완벽해요! 아주 쉬웠어요';

    // word-by-word
    var wordsHTML = g.tokens.map(function (t) {
      if (t.status === 'correct') return '<span class="w correct">' + esc(t.word) + '</span>';
      if (t.status === 'misspelled') return '<span class="w wrong">' + esc(t.word) + '<span class="typed">' + esc(t.typed || '') + '</span></span>';
      return '<span class="w wrong">' + esc(t.word) + '<span class="fix">빠짐</span></span>';
    }).join(' ');

    var extraHTML = g.extraCount
      ? '<div class="extra-row">추가로 쓴 단어 (' + g.extraCount + '개 · 감점 없음): ' + g.extra.map(function (e) { return '<span class="w-extra">' + esc(e.word) + '</span>'; }).join('') + '</div>'
      : '<p class="no-extra">추가로 쓴 단어 없음 — 깔끔해요.</p>';

    var tipHTML =
      '<span class="tip ' + (g.firstCapital ? 'ok' : 'bad') + '">' + (g.firstCapital ? '첫 글자 대문자 ✓' : '첫 글자 소문자 — 실전에선 대문자로') + '</span>' +
      '<span class="tip ' + (g.endsPeriod ? 'ok' : 'bad') + '">' + (g.endsPeriod ? '끝 마침표 ✓' : '끝 마침표 ✗ — 실전에선 꼭 찍어요') + '</span>';

    // curve
    var prevS = a.recBefore.stability > 0 ? a.recBefore.stability : 0.5;
    var newS = after.stability;
    var graduated = after.stage === 5;
    var days = graduated ? 30 : Math.max(8, Math.min(120, Math.ceil(Math.max(after.interval || 1, 4) * 2)));
    var marker = graduated ? null : { day: after.interval, S: newS, label: '다음 복습 D+' + after.interval + (after.nextDue ? ' · ' + L.fmtShortDate(after.nextDue) : '') };
    var svg = curveSVG({
      days: days,
      target: target,
      curves: [{ S: prevS, cls: 'prev' }, { S: newS, cls: 'new', fill: true }],
      marker: marker
    });
    var curveText = graduated
      ? 'R(t)=e^(−t/S) · 점선(복습 전 S=' + (a.recBefore.stability > 0 ? a.recBefore.stability : 0) + ') → 실선(복습 후 S=' + newS + '). 다음 간격이 30일 이상이라 🎓 졸업 — 안정적으로 굳었어요!'
      : 'R(t)=e^(−t/S) · 점선은 복습 전 곡선(S=' + (a.recBefore.stability > 0 ? a.recBefore.stability : '0') + ', 빠르게 꺾임), 실선은 방금 복습으로 강화된 곡선(S=' + newS + ', 완만). 목표 ' + targetPct + '% 기준선에 닿는 날이 다음 복습일 D+' + after.interval + '이에요.';

    var quickBtn = g.wrong > 0
      ? '<button type="button" class="btn btn-soft" id="btnQuickFix">틀린 단어만 다시 치기 (' + g.wrong + ')</button>'
      : '';
    var nextLabel = s.queue.length <= 1 ? '세션 마치기 →' : '다음 문장 →';
    var isBm = L.recFor(state, a.id).bookmarked === true;
    if (!ui.copy) ui.copy = { open: pct < 100, typed: '', counted: false, done: false };

    var topHTML =
      '<div class="res-top">' +
        '<span class="res-id" id="resId">#' + pad3(a.id) + ' / ' + ACTIVE + '</span>' +
        '<button type="button" class="bm-btn' + (isBm ? ' is-on' : '') + '" id="btnBookmarkRes" aria-pressed="' + (isBm ? 'true' : 'false') + '" title="이 문장 북마크">' + bookmarkBtnHTML(isBm) + '</button>' +
      '</div>';

    var answerPanelHTML =
      '<section class="answer-panel" id="answerPanel" aria-label="정답 문장과 따라하기">' +
        '<div class="ap-head">' +
          '<div class="ap-title">' +
            '<span class="ap-label">정답</span>' +
            '<button type="button" class="ap-play" id="btnAnsPlay" aria-label="정답 문장 다시 듣기">🔊 다시 듣기</button>' +
          '</div>' +
          '<div class="ap-tools">' +
            '<button type="button" class="shadow-btn" id="btnShadow" aria-pressed="false" title="정답 문장을 자동으로 반복 재생">🔁 쉐도잉</button>' +
            '<label class="chunk-toggle" title="의미 덩어리로 끊어 읽기">' +
              '<span class="ct-label">끊어 읽기</span>' +
              '<span class="switch switch-sm"><input type="checkbox" id="chunkToggle" aria-label="끊어 읽기"' + (ui.chunkOn ? ' checked' : '') + '><span></span></span>' +
            '</label>' +
          '</div>' +
        '</div>' +
        '<p class="ap-sentence" id="ansSentence"></p>' +
        '<p class="ap-ko" id="ansKo">' + esc(item.ko) + '</p>' +
        '<p class="shadow-status" id="shadowStatus" hidden></p>' +
        '<div class="ap-copy-row">' +
          '<button type="button" class="btn btn-soft btn-sm" id="btnCopyToggle" aria-expanded="false">⌨️ 키보드로 따라 쳐보세요</button>' +
        '</div>' +
        '<div class="copy-panel" id="copyPanel" hidden>' +
          '<div class="cp-head">' +
            '<span class="cp-title">⌨️ 키보드로 따라 쳐보세요</span>' +
            '<span class="cp-badge" id="copyBadge"></span>' +
            '<button type="button" class="cp-close" id="btnCopyClose" aria-label="따라 치기 닫기">× 닫기</button>' +
          '</div>' +
          '<p class="cp-ref" id="copyRef" aria-hidden="true"></p>' +
          '<label class="sr-only" for="copyInput">정답 문장 따라 치기</label>' +
          '<textarea id="copyInput" class="cp-input" rows="2" placeholder="위 문장을 그대로 따라 쳐보세요…" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off"></textarea>' +
          '<div class="cp-foot">' +
            '<span class="cp-status" id="copyStatus" role="status" aria-live="polite"></span>' +
            '<button type="button" class="btn btn-ghost btn-sm" id="btnCopyClear">다시 치기</button>' +
          '</div>' +
        '</div>' +
      '</section>';

    var html = '' +
      topHTML +
      '<div class="result-head">' +
        '<div class="score-ring' + ringCls + '" style="--pct:' + pct + '"><span>' + pct + '%</span></div>' +
        '<div>' +
          '<h2>' + esc(headline) + ' <span class="rec-badge">추천: ' + L.OUTCOME_KO[a.recommended] + ' ' + L.OUTCOME_EN[a.recommended] + (a.selected !== a.recommended ? ' → 직접 ' + L.OUTCOME_KO[a.selected] + ' 선택' : '') + '</span></h2>' +
          '<p class="result-meta">맞은 단어 ' + g.matched + '/' + g.total + ' · 틀린 단어 ' + g.wrong + ' (빠짐 ' + g.missing + ' · 스펠링 ' + g.misspelled + ') · 추가 단어 ' + g.extraCount + ' (감점 없음) · 재생 ' + a.playCount + '회</p>' +
          '<div class="tip-badges">' + tipHTML + '</div>' +
        '</div>' +
      '</div>' +
      answerPanelHTML +
      '<div class="words" aria-label="단어별 채점 결과">' + wordsHTML + '</div>' +
      extraHTML +
      '<div class="srs-panel">' +
        '<div class="srs-head"><h3>다음 복습 정하기 — 에빙하우스 망각곡선</h3>' +
          '<p>목표 기억 보유율 <b>' + targetPct + '%</b> · 안정성 S <b>' + (a.recBefore.stability > 0 ? a.recBefore.stability : 0) + ' → ' + newS + '</b> · ease <b>' + a.recBefore.ease + ' → ' + after.ease + '</b> · 연속 성공 <b>' + after.reps + '회</b></p></div>' +
        '<div class="outcome-grid" role="group" aria-label="복습 결과 선택">' +
          ['again', 'hard', 'good', 'easy'].map(function (o) { return outcomeButtonHTML(o, a, preds); }).join('') +
        '</div>' +
        '<p class="outcome-note" id="outcomeNote">' + esc(outcomeBrief(a.selected, a, selP)) + (a.selected === a.recommended ? ' · 채점 결과로 자동 추천했어요 (다른 버튼으로 바꿀 수 있어요)' : ' · 직접 선택한 판정이에요') + '</p>' +
        '<div class="curve-wrap">' + svg + '</div>' +
        '<p class="curve-explain">' + esc(curveText) + '</p>' +
      '</div>' +
      '<div class="result-actions">' +
        quickBtn +
        '<button type="button" class="btn btn-ghost" id="btnRedo">↺ 다시 도전</button>' +
        '<button type="button" class="btn btn-primary" id="btnNext">' + nextLabel + ' <kbd>Enter</kbd></button>' +
      '</div>' +
      '<details class="answer-details"><summary>정답 문장 · 한국어 해석 보기</summary>' +
        '<p class="ans-en">' + esc(item.en) + '</p><p class="ans-ko">' + esc(item.ko) + '</p></details>' +
      '<div id="quickFix" class="quick-fix"' + (a.qfOpen ? '' : ' hidden') + '>' + (a.qfOpen ? quickFixHTML(a) : '') + '</div>';

    var card = $('resultCard');
    card.innerHTML = html;
    card.hidden = false;
    renderAnswerDisplay();
    renderCopyUI();
    updateShadowUI();
    if (a.qfOpen) {
      setTimeout(function () {
        var inp = card.querySelector('.qf-input:not([disabled])');
        if (inp) { try { inp.focus({ preventScroll: true }); } catch (e) {} }
      }, 30);
    }
  }

  function maskWord(word) {
    if (!word) return '';
    return word.charAt(0) + '-'.repeat(Math.max(0, word.length - 1));
  }

  function quickFixHTML(a) {
    var items = (a.qf && a.qf.items) || [];
    var done = items.filter(function (x) { return x.solved; }).length;
    var rows = items.map(function (it, i) {
      return '<div class="qf-row' + (it.solved ? ' is-done' : '') + '" data-qi="' + i + '">' +
        '<span class="qf-mask">' + esc(maskWord(it.word)) + ' <small>(' + it.word.length + '글자)</small></span>' +
        (it.typed ? '<span class="qf-old">내 답: ' + esc(it.typed) + '</span>' : '') +
        '<input class="qf-input" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" ' +
          'value="' + (it.solved ? esc(it.word) : '') + '" ' + (it.solved ? 'disabled' : '') +
          ' data-qi="' + i + '" aria-label="틀린 단어 다시 쓰기" placeholder="다시 써 보세요">' +
        (it.solved ? '<span class="qf-ok">✓</span>' : '<button type="button" class="qf-reveal" data-qf-reveal="' + i + '">정답 보기</button>') +
        '</div>';
    }).join('');
    var allDone = items.length > 0 && done === items.length;
    return '<h4>틀린 단어만 다시 치기 — ' + done + ' / ' + items.length + '</h4>' +
      '<p>놓치거나 틀린 단어만 빠르게 다시 써 보세요. 다 쓰면 이 문장은 끝!</p>' +
      rows +
      (allDone ? '<p class="qf-done-msg">🎉 틀린 단어 ' + items.length + '개 모두 확인! 이제 이 문장은 굳었어요.</p>' : '');
  }

  function openQuickFix() {
    var s = ui.session;
    if (!s || !s.attempt) return;
    var a = s.attempt;
    var wrongTokens = a.grade.tokens.filter(function (t) { return t.status !== 'correct'; });
    if (!wrongTokens.length) return;
    a.qf = {
      items: wrongTokens.map(function (t) {
        return { word: t.word, type: t.status, typed: t.typed || '', solved: false, revealed: false };
      })
    };
    a.qfOpen = true;
    var qf = $('quickFix');
    if (qf) {
      qf.innerHTML = quickFixHTML(a);
      qf.hidden = false;
      setTimeout(function () {
        var inp = qf.querySelector('.qf-input:not([disabled])');
        if (inp) { try { inp.focus({ preventScroll: true }); inp.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {} }
      }, 30);
    }
  }

  function checkQuickInput(inp) {
    var s = ui.session;
    if (!s || !s.attempt || !s.attempt.qf) return;
    var i = parseInt(inp.dataset.qi, 10);
    var it = s.attempt.qf.items[i];
    if (!it || it.solved) return;
    var typed = L.tokenize(inp.value).join(' ');
    if (typed === it.word) {
      it.solved = true;
      inp.disabled = true;
      var row = inp.closest('.qf-row');
      if (row) row.classList.add('is-done');
      var rev = row ? row.querySelector('.qf-reveal') : null;
      if (rev) rev.outerHTML = '<span class="qf-ok">✓</span>';
      refreshQuickFix();
      // focus next unsolved
      var next = document.querySelector('#quickFix .qf-input:not([disabled])');
      if (next) { try { next.focus({ preventScroll: true }); } catch (e) {} }
    } else if (typed.length > 0) {
      var row2 = inp.closest('.qf-row');
      if (row2) {
        row2.classList.add('is-wrong');
        setTimeout(function () { row2.classList.remove('is-wrong'); }, 300);
      }
    }
  }

  function refreshQuickFix() {
    var s = ui.session;
    if (!s || !s.attempt || !s.attempt.qf) return;
    var qf = $('quickFix');
    if (!qf) return;
    var items = s.attempt.qf.items;
    var done = items.filter(function (x) { return x.solved; }).length;
    var h4 = qf.querySelector('h4');
    if (h4) h4.textContent = '틀린 단어만 다시 치기 — ' + done + ' / ' + items.length;
    if (done === items.length && !qf.querySelector('.qf-done-msg')) {
      var p = document.createElement('p');
      p.className = 'qf-done-msg';
      p.textContent = '🎉 틀린 단어 ' + items.length + '개 모두 확인! 이제 이 문장은 굳었어요.';
      qf.appendChild(p);
    }
  }

  function revealQuickWord(i, btn) {
    var s = ui.session;
    if (!s || !s.attempt || !s.attempt.qf) return;
    var it = s.attempt.qf.items[i];
    if (!it) return;
    it.revealed = true;
    var row = btn.closest('.qf-row');
    var mask = row ? row.querySelector('.qf-mask') : null;
    if (mask) mask.innerHTML = esc(it.word) + ' <small>(' + it.word.length + '글자 · 이제 써 보세요)</small>';
    var inp = row ? row.querySelector('.qf-input') : null;
    if (inp) { try { inp.focus(); } catch (e) {} }
  }

  function redoCurrent() {
    var s = ui.session;
    if (!s || !s.attempt) return;
    shadowStop();
    ui.copy = null;
    var a = s.attempt;
    var restored = L.normalizeRec(a.recBefore);
    var cur = L.recFor(state, a.id);
    restored.bookmarked = cur.bookmarked;
    restored.copyPracticeCount = cur.copyPracticeCount;
    restored.updatedAt = Date.now();
    state.items[a.id] = restored;
    s.log = (s.log || []).filter(function (e) { return e.id !== a.id; });
    s.graded = false;
    s.attempt = null;
    $('resultCard').hidden = true;
    $('resultCard').innerHTML = '';
    var input = $('answerInput');
    input.disabled = false;
    $('btnGrade').disabled = false;
    updateProgressBar();
    var rec = L.recFor(state, a.id);
    $('pSStatus').textContent = (rec.stage > 0 && L.retention(rec, Date.now()) != null)
      ? 'R ' + Math.round(L.retention(rec, Date.now()) * 100) + '% · S ' + rec.stability + ' · ease ' + rec.ease
      : '';
    saveState();
    scheduleSyncPush();
    setTimeout(function () { try { input.focus({ preventScroll: true }); } catch (e) {} }, 30);
  }

  function goNext() {
    var s = ui.session;
    if (!s) return;
    if (!s.graded) { toast('먼저 채점해 주세요'); return; }
    s.queue.shift();
    s.skipStreak = 0;
    if (!s.queue.length) { showDoneCard(); return; }
    loadQuestion(s.queue[0]);
  }

  function skipQuestion() {
    var s = ui.session;
    if (!s || s.graded) return;
    if (s.queue.length <= 1) {
      toast('마지막 문장이에요 — 건너뛰면 세션을 마쳐요');
      showDoneCard();
      return;
    }
    s.skipStreak = (s.skipStreak || 0) + 1;
    if (s.skipStreak >= s.queue.length) {
      showDoneCard();
      return;
    }
    var id = s.queue.shift();
    s.queue.push(id);
    loadQuestion(s.queue[0]);
    toast('이 문장은 세션 맨 뒤로 보냈어요');
  }

  function showDoneCard() {
    var s = ui.session;
    if (!s) return;
    shadowStop();
    $('practiceCard').hidden = true;
    $('resultCard').hidden = true;
    $('sessionDone').hidden = false;
    $('pBarFill').style.width = '100%';
    var graded = s.log ? s.log.length : 0;
    var avg = graded ? Math.round(s.log.reduce(function (acc, e) { return acc + e.accuracyPct; }, 0) / graded) : 0;
    var c = { again: 0, hard: 0, good: 0, easy: 0 };
    s.log.forEach(function (e) { c[e.outcome] = (c[e.outcome] || 0) + 1; });
    $('doneEmoji').textContent = graded ? '🎉' : '👋';
    $('doneTitle').textContent = graded ? '오늘의 세션 완료!' : '오늘 세션을 마쳤어요';
    $('doneStats').textContent = graded
      ? graded + '문장 풀이 · 평균 정확도 ' + avg + '% · 다시 ' + c.again + ' / 어려움 ' + c.hard + ' / 좋음 ' + c.good + ' / 쉬움 ' + c.easy
      : '아직 채점한 문장이 없어요. 대시보드에서 다시 시작할 수 있어요.';
    setTimeout(function () { var b = $('btnDoneHome'); if (b) b.focus(); }, 20);
  }

  /* ============================================================
   *  ALL (활성 170 + 제외 3 보관)
   * ============================================================ */
  var ALL_FILTERS = [
    { k: 'all', label: '전체' },
    { k: 'bookmark', label: '★ 북마크' },
    { k: 'new', label: '미학습' },
    { k: 'due', label: '오늘 복습' },
    { k: 'd1', label: 'D+1' },
    { k: 'd3', label: 'D+3' },
    { k: 'd7', label: 'D+7' },
    { k: 'd14', label: 'D+14' },
    { k: 'vuln', label: '취약' },
    { k: 'grad', label: '졸업' },
    { k: 'excluded', label: '제외', inactive: true }
  ];

  function itemPassesFilter(rec, r, f, today, now, target, id) {
    // 제외 문장은 '제외' 필터에서만 보인다 (기록 열람용). 나머지 필터·복습 대상에서는 빠진다.
    if (EXCLUDED[id]) return f === 'excluded';
    switch (f) {
      case 'all': return true;
      case 'bookmark': return rec.bookmarked === true;
      case 'new': return rec.stage === 0;
      case 'due': return L.needsReview(rec, today, now, target);
      case 'd1': return rec.stage === 1;
      case 'd3': return rec.stage === 2;
      case 'd7': return rec.stage === 3;
      case 'd14': return rec.stage === 4;
      case 'vuln': return rec.wrongCount >= 1;
      case 'grad': return rec.stage === 5;
      case 'excluded': return false;
      default: return true;
    }
  }

  function renderAllFilters(counts) {
    $('allFilters').innerHTML = ALL_FILTERS.map(function (f) {
      return '<button type="button" class="fchip' + (ui.allFilter === f.k ? ' is-on' : '') + (f.inactive ? ' is-inactive' : '') + '" data-filter="' + f.k + '">' + f.label + '<em>' + (counts[f.k] || 0) + '</em></button>';
    }).join('');
  }

  function renderAllList() {
    var now = Date.now(), today = L.kstDateKey(now), target = state.settings.targetRetention;
    var recs = {}, rets = {};
    var counts = {};
    for (var id = 1; id <= TOTAL; id++) {
      var rec = L.recFor(state, id);
      recs[id] = rec;
      rets[id] = L.retention(rec, now);
      ALL_FILTERS.forEach(function (f) {
        if (itemPassesFilter(rec, rets[id], f.k, today, now, target, id)) counts[f.k] = (counts[f.k] || 0) + 1;
      });
    }
    renderAllFilters(counts);

    var q = ui.allQuery.trim().toLowerCase();
    var qNum = q.replace(/^#/, '');
    var rows = [];
    for (id = 1; id <= TOTAL; id++) {
      if (!itemPassesFilter(recs[id], rets[id], ui.allFilter, today, now, target, id)) continue;
      var d = byId[id];
      if (q) {
        var hit = String(id) === qNum || String(id).indexOf(qNum) === 0 && /^\d+$/.test(qNum) ||
          ('#' + pad3(id)) === q || d.en.toLowerCase().indexOf(q) >= 0 || d.ko.toLowerCase().indexOf(q) >= 0;
        if (!hit) continue;
      }
      rows.push({ id: id, rec: recs[id], r: rets[id], en: d.en, ko: d.ko, excluded: !!d.excluded, badge: d.badge || '' });
    }

    if (ui.allSort === 'risk') {
      rows.sort(function (a, b) {
        function grp(x) { if (x.rec.stage >= 1 && x.rec.stage <= 4) return 0; if (x.rec.stage === 5) return 1; return 2; }
        var ga = grp(a), gb = grp(b);
        if (ga !== gb) return ga - gb;
        var ra = a.r == null ? 9 : a.r, rb = b.r == null ? 9 : b.r;
        if (ra !== rb) return ra - rb;
        return a.id - b.id;
      });
    } else if (ui.allSort === 'due') {
      rows.sort(function (a, b) {
        var da = a.rec.nextDue || '9999-99-99', db = b.rec.nextDue || '9999-99-99';
        if (da !== db) return da < db ? -1 : 1;
        return a.id - b.id;
      });
    } else {
      rows.sort(function (a, b) { return a.id - b.id; });
    }

    var scopeTxt = ui.allFilter === 'excluded'
      ? ('제외 ' + EXCLUDED_COUNT + '문장')
      : ('활성 ' + ACTIVE + '문장' + (EXCLUDED_COUNT ? ' (+제외 ' + EXCLUDED_COUNT + ' 보관)' : ''));
    $('allCount').textContent = scopeTxt + ' 중 ' + rows.length + '개 표시 · ' + L.fmtLongKoDate(today) + ' 기준 (목표 R ' + Math.round(target * 100) + '%)';

    if (!rows.length) {
      $('allList').innerHTML = '<div class="empty-list">조건에 맞는 문장이 없어요.<br>검색어를 지우거나 다른 필터를 눌러 보세요.</div>';
      return;
    }

    $('allList').innerHTML = rows.map(function (x) {
      var rec = x.rec, r = x.r;
      var pill, dueTxt = '';
      if (rec.stage === 0) {
        pill = '<span class="spill st-new">미학습</span>';
      } else if (rec.stage >= 5) {
        pill = '<span class="spill st-grad">🎓 졸업</span>';
        dueTxt = rec.lastReviewedAt ? '마지막 복습 ' + L.fmtShortDate(L.kstDateKey(rec.lastReviewedAt)) : '';
      } else {
        var isDue = L.needsReview(rec, today, now, target);
        pill = '<span class="spill st-review">' + L.STAGE_LABEL[rec.stage] + '</span>';
        if (rec.wrongCount > 0) pill += '<span class="spill st-grad">취약</span>';
        if (r != null && r < target) pill += '<span class="spill st-risk">망각 위험</span>';
        if (rec.nextDue) dueTxt = (rec.nextDue <= today ? '오늘 복습' : '다음 복습 ' + L.fmtShortDate(rec.nextDue)) + ' · +' + (rec.interval || 0) + '일 간격';
      }
      if (ADDED[x.id]) pill += '<span class="spill st-grad">' + esc(x.badge || '수시 복귀') + '</span>';
      if (x.excluded) {
        pill = '<span class="spill st-excl">' + esc(x.badge || '제외') + '</span>' + pill;
        dueTxt = '복습 대상 아님 · 기존 기록만 보관';
      }
      var pct = r == null ? null : Math.round(r * 100);
      var bucket = L.retentionBucket(r);
      var gauge = r == null
        ? '<div class="ret-bar"><i style="width:0%"></i></div><span class="ret-val"><b>R —</b> · S 0</span>'
        : '<div class="ret-bar"><i class="' + bucket + '" style="width:' + pct + '%"></i></div><span class="ret-val"><b>R ' + pct + '%</b> · S ' + rec.stability + ' · ease ' + rec.ease + '</span>';
      var actions = x.excluded
        ? '<div class="srow-actions"><span class="excl-note">제외됨<br>열람만</span></div>'
        : '<div class="srow-actions">' +
            '<button type="button" class="mini-btn" data-act="practice">연습</button>' +
            '<button type="button" class="mini-btn" data-act="graduate">졸업</button>' +
            '<button type="button" class="mini-btn" data-act="d1">D+1</button>' +
            '<button type="button" class="mini-btn" data-act="reset">초기화</button>' +
          '</div>';
      return '<article class="srow' + (x.excluded ? ' is-excluded' : '') + '" data-id="' + x.id + '" tabindex="0">' +
        '<div class="srow-main">' +
          '<div class="srow-top"><span class="snum">#' + pad3(x.id) + '</span>' +
            '<button type="button" class="bm-star' + (rec.bookmarked ? ' is-on' : '') + '" data-act="bookmark" aria-pressed="' + (rec.bookmarked ? 'true' : 'false') + '" aria-label="' + (rec.bookmarked ? '북마크 해제' : '북마크 추가') + '" title="북마크">' + (rec.bookmarked ? '★' : '☆') + '</button>' +
            pill + '<span class="sdue">' + esc(dueTxt) + '</span></div>' +
          '<p class="sen">' + esc(x.en) + '</p>' +
          '<p class="sko">' + esc(x.ko) + '</p>' +
          '<div class="ret-row">' + gauge + '</div>' +
        '</div>' +
        actions +
      '</article>';
    }).join('');
  }

  var armed = null, armedTimer = null;
  function armOrRun(btn, label, fn) {
    if (armed !== btn) {
      if (armed) { armed.classList.remove('is-armed'); armed.textContent = armed.dataset.origText || armed.textContent; }
      clearTimeout(armedTimer);
      armed = btn;
      btn.dataset.origText = btn.textContent;
      btn.classList.add('is-armed');
      btn.textContent = label;
      armedTimer = setTimeout(function () {
        if (armed === btn) { btn.classList.remove('is-armed'); btn.textContent = btn.dataset.origText; armed = null; }
      }, 2600);
      return false;
    }
    clearTimeout(armedTimer);
    btn.classList.remove('is-armed');
    btn.textContent = btn.dataset.origText;
    armed = null;
    fn();
    return true;
  }

  function handleAllClick(e) {
    var btn = e.target.closest('button[data-act]');
    if (btn) {
      e.stopPropagation();
      var row = btn.closest('.srow');
      var id = parseInt(row.dataset.id, 10);
      var act = btn.dataset.act;
      if (act === 'bookmark') { toggleBookmarkFor(id); renderAllList(); return; }
      if (act === 'practice') { startSession([id], 'single'); return; }
      if (act === 'graduate') {
        armOrRun(btn, '한 번 더?', function () {
          var now = Date.now();
          state.items[id] = L.manualGraduate(L.recFor(state, id), now, state.settings.targetRetention);
          saveState(); scheduleSyncPush();
          toast('#' + pad3(id) + ' 졸업 처리 🎓'); renderAllList();
        });
        return;
      }
      if (act === 'd1') {
        armOrRun(btn, '한 번 더?', function () {
          var now = Date.now();
          state.items[id] = L.manualScheduleD1(L.recFor(state, id), now, L.kstDateKey(now));
          saveState(); scheduleSyncPush();
          toast('#' + pad3(id) + ' 내일(D+1) 복습 예약'); renderAllList();
        });
        return;
      }
      if (act === 'reset') {
        armOrRun(btn, '한 번 더?', function () {
          state.items[id] = L.manualReset(Date.now(), L.recFor(state, id));
          saveState(); scheduleSyncPush();
          toast('#' + pad3(id) + ' 학습 기록 초기화'); renderAllList();
        });
        return;
      }
      return;
    }
    var r = e.target.closest('.srow');
    if (r) {
      var rid = parseInt(r.dataset.id, 10);
      if (EXCLUDED[rid]) { toast('#' + pad3(rid) + ' 는 2026-12-31 정기 업데이트에서 제외된 문장이에요 (기록만 보관)'); return; }
      startSession([rid], 'single');
    }
  }

  /* ============================================================
   *  SETTINGS UI
   * ============================================================ */
  function renderSettingsUI() {
    var s = state.settings;
    document.querySelectorAll('#setNewPerDay button').forEach(function (b) {
      b.classList.toggle('is-on', Number(b.dataset.newpd) === s.newPerDay);
    });
    var sun = $('setSunday');
    if (sun) sun.checked = !!s.sundayCleanup;
    document.querySelectorAll('#setTarget button').forEach(function (b) {
      b.classList.toggle('is-on', Math.abs(Number(b.dataset.target) - s.targetRetention) < 1e-9);
    });
    var io = $('setIgnoreOrder');
    if (io) io.checked = !!s.ignoreOrder;
    document.querySelectorAll('#setSpeed button').forEach(function (b) {
      b.classList.toggle('is-on', Math.abs(Number(b.dataset.speed) - s.ttsSpeed) < 1e-9);
    });
    document.querySelectorAll('#setAccent button').forEach(function (b) {
      b.classList.toggle('is-on', b.dataset.accent === s.ttsAccent);
    });
    document.querySelectorAll('#setTheme button').forEach(function (b) {
      b.classList.toggle('is-on', b.dataset.themeopt === s.theme);
    });
    updateVoiceInfo();
    renderSyncUI();
  }

  /* ============================================================
   *  SYNC (Firebase Realtime Database REST, separate wfd168_ path)
   * ============================================================ */
  var syncCode = '';
  var syncStatus = 'off';
  var syncDirty = false;
  var syncGen = 0;
  var pushInFlight = 0, pushSeq = 0, pushQueued = false, pullSeq = 0;
  var lastAutoSyncAt = 0;
  var pushTimer = null;

  function normalizeSyncCode(raw) {
    if (raw === null || raw === undefined) return '';
    var s = String(raw).trim();
    s = s.replace(/[.#$\[\]\/\s]+/g, '');
    return s.slice(0, 64);
  }
  function syncUrl(code) {
    return SYNC_ROOT + encodeURIComponent(code) + '.json';
  }
  function setSyncMsg(text, isErr) {
    var m = $('syncMsg');
    if (!m) return;
    m.textContent = text || '';
    m.classList.toggle('err', !!isErr);
  }
  function renderSyncUI() {
    var chipState = 'off', chipText = '기기별 저장';
    if (syncCode) {
      if (syncStatus === 'syncing') { chipState = 'syncing'; chipText = '동기화 중 · ' + syncCode; }
      else if (syncStatus === 'error') { chipState = 'error'; chipText = '동기화 오류 · ' + syncCode; }
      else { chipState = 'ok'; chipText = '동기화 연결 · ' + syncCode; }
    }
    var chip = $('headerSyncChip');
    if (chip) { chip.dataset.state = chipState; chip.title = chipText + ' · 눌러서 동기화 설정'; }
    $('headerSyncText').textContent = chipText;
    var line = $('syncStatusLine');
    if (line) line.dataset.state = chipState;
    $('syncStatusText').textContent = !syncCode ? '기기별 저장 (동기화 꺼짐)'
      : syncStatus === 'syncing' ? '동기화 중… (' + syncCode + ')'
      : syncStatus === 'error' ? '동기화 오류 (' + syncCode + ') — 네트워크 확인 후 다시 시도'
      : '동기화 연결됨 · ' + syncCode;
    var inp = $('syncCodeInput');
    if (inp && document.activeElement !== inp) inp.value = syncCode;
    var path = $('syncPath');
    if (path) path.textContent = 'DB 경로: sync/wfd168_' + (syncCode || '{코드}') + (syncCode ? ' (기존 sync/mh298와 분리)' : ' — 기존 sync/mh298와 겹치지 않는 별도 경로');
    $('btnSyncNow').disabled = !syncCode;
    $('btnSyncClear').disabled = !syncCode;
  }
  function setSyncStatus(st) {
    syncStatus = syncCode ? (st || 'ok') : 'off';
    renderSyncUI();
  }
  function updateUrlSyncParam(code) {
    try {
      var u = new URL(location.href);
      if (code) u.searchParams.set('sync', code);
      else u.searchParams.delete('sync');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (e) {}
  }
  function buildPayload(updatedAt) {
    return {
      app: 'wfd168',
      v: 2,
      updatedAt: updatedAt || Date.now(),
      total: TOTAL,
      items: state.items,
      settings: state.settings,
      settingsUpdatedAt: state.settingsUpdatedAt || 0
    };
  }
  function scheduleSyncPush() {
    if (!syncCode) return;
    syncDirty = true;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(function () { if (syncCode && syncDirty && pushInFlight === 0) doPush(false); }, 700);
  }
  function doPush(initialUpload) {
    if (!syncCode) return;
    var code = syncCode, gen = syncGen;
    var payload = buildPayload(Date.now());
    pushSeq++;
    var mySeq = pushSeq;
    pushInFlight++;
    setSyncStatus('syncing');
    fetch(syncUrl(code), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store'
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function () {
      if (gen !== syncGen) return;
      pushInFlight--;
      if (code !== syncCode) return;
      if (pushQueued) { pushQueued = false; doPush(false); return; }
      if (mySeq === pushSeq) {
        syncDirty = false;
        setSyncStatus('ok');
        setSyncMsg(initialUpload ? '이 기기의 기록을 서버에 처음 올렸어요.' : '서버에 저장했어요.');
      }
    }).catch(function (err) {
      if (gen !== syncGen) return;
      pushInFlight--;
      pushQueued = false;
      if (code !== syncCode) return;
      syncDirty = true;
      setSyncStatus('error');
      setSyncMsg('서버에 저장하지 못했어요 (' + (err && err.message ? err.message : '네트워크') + '). 다시 동기화를 눌러 주세요.', true);
    });
  }
  function applyRemoteState(merged) {
    state = merged;
    state.total = TOTAL;
    saveState();
    renderAll();
    if (ui.tab === 'all') renderAllList();
    refreshBookmarkUI();
    if (ui.session && ui.session.currentId) {
      var rec = L.recFor(state, ui.session.currentId);
      var r = L.retention(rec, Date.now());
      if (!ui.session.graded) {
        $('pSStatus').textContent = (rec.stage > 0 && r != null) ? 'R ' + Math.round(r * 100) + '% · S ' + rec.stability + ' · ease ' + rec.ease : '';
      }
    }
  }
  function pullServer(opts) {
    opts = opts || {};
    if (!syncCode) return;
    var code = syncCode, gen = syncGen;
    var mySeq = ++pullSeq;
    setSyncStatus('syncing');
    fetch(syncUrl(code), { method: 'GET', cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (gen !== syncGen || code !== syncCode || mySeq !== pullSeq) return;
        if (pushInFlight > 0) { pushQueued = true; return; }
        var hasLocal = Object.keys(state.items || {}).some(function (k) {
          var r = state.items[k];
          return r && (r.stage > 0 || r.updatedAt > 0);
        }) || (state.settingsUpdatedAt || 0) > 0;
        if (data === null || typeof data !== 'object') {
          if (hasLocal) { doPush(true); }
          else {
            syncDirty = false;
            setSyncStatus('ok');
            if (opts.fromUser) setSyncMsg('서버에 저장된 기록이 없어요. 문장을 채점하면 자동으로 올라가요.');
          }
          return;
        }
        var res = L.mergeStates(state, data, TOTAL);
        res.state.total = TOTAL;
        var msg = '';
        if (res.remoteNewer) {
          applyRemoteState(res.state);
          msg = '서버 기록을 불러와 합쳤어요.';
        }
        if (res.localNewer) {
          syncDirty = true;
          doPush(false);
          msg = res.remoteNewer ? '서버 기록과 합치고 최신 상태를 올렸어요.' : (opts.fromUser ? '이 기기의 최신 기록을 서버에 올렸어요.' : '');
          if (res.remoteNewer && opts.fromUser) setSyncMsg(msg);
        } else {
          syncDirty = false;
          setSyncStatus('ok');
          if (opts.fromUser) setSyncMsg(msg || '이미 최신 상태예요.');
        }
      })
      .catch(function (err) {
        if (gen !== syncGen || mySeq !== pullSeq) return;
        setSyncStatus('error');
        if (opts.fromUser) setSyncMsg('서버에 연결하지 못했어요 (' + (err && err.message ? err.message : '네트워크') + ').', true);
      });
  }
  function syncNow() {
    if (!syncCode) { setSyncMsg('먼저 동기화 코드를 입력하고 저장해 주세요.', true); return; }
    if (pushInFlight > 0) { setSyncMsg('동기화 중…'); return; }
    setSyncMsg('동기화 중…');
    if (syncDirty) doPush(false);
    else pullServer({ fromUser: true });
  }
  function applySyncCode(raw) {
    var newCode = normalizeSyncCode(raw);
    if (!newCode) { setSyncMsg('동기화 코드를 입력해 주세요.', true); return; }
    if (newCode === syncCode) { syncNow(); return; }
    syncGen++;
    syncCode = newCode;
    lsSet(LS_SYNC, newCode);
    updateUrlSyncParam(newCode);
    pushSeq++; pullSeq++;
    pushInFlight = 0; pushQueued = false; syncDirty = false;
    $('syncCodeInput').value = newCode;
    setSyncStatus('syncing');
    setSyncMsg('동기화 코드를 연결하는 중…');
    pullServer({ fromUser: true });
  }
  function clearSyncCode() {
    syncGen++;
    syncCode = '';
    lsDel(LS_SYNC);
    updateUrlSyncParam('');
    pushSeq++; pullSeq++;
    pushInFlight = 0; pushQueued = false; syncDirty = false;
    $('syncCodeInput').value = '';
    setSyncStatus('off');
    setSyncMsg('연동을 해제했어요. 이제 이 기기에만 저장돼요.');
  }
  function autoSync() {
    if (!syncCode || document.hidden) return;
    var now = Date.now();
    if (now - lastAutoSyncAt < 1500) return;
    lastAutoSyncAt = now;
    if (pushInFlight > 0) return;
    if (syncDirty) { doPush(false); return; }
    pullServer({});
  }
  function copyText(text, okMsg) {
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.focus(); ta.select();
        var ok = document.execCommand('copy');
        ta.remove();
        if (ok) toast(okMsg); else toast('복사 실패 — 길게 눌러 직접 복사해 주세요');
      } catch (e) { toast('복사 실패 — 길게 눌러 직접 복사해 주세요'); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(okMsg); }, fallback);
    } else fallback();
  }
  function initSync() {
    var urlCode = '';
    try {
      var sp = new URL(location.href).searchParams;
      if (sp.has('sync')) urlCode = normalizeSyncCode(sp.get('sync'));
    } catch (e) {}
    if (urlCode) lsSet(LS_SYNC, urlCode);
    syncCode = normalizeSyncCode(lsGet(LS_SYNC));
    if (syncCode) lsSet(LS_SYNC, syncCode);

    $('headerSyncChip').addEventListener('click', function () {
      switchTab('settings');
      var card = $('syncCard');
      if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setTimeout(function () { try { $('syncCodeInput').focus({ preventScroll: true }); } catch (e) {} }, 250);
    });
    $('btnSyncSave').addEventListener('click', function () { applySyncCode($('syncCodeInput').value); });
    $('syncCodeInput').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); applySyncCode($('syncCodeInput').value); }
    });
    $('btnSyncNow').addEventListener('click', syncNow);
    $('btnSyncClear').addEventListener('click', clearSyncCode);
    $('btnCopySyncLink').addEventListener('click', function () {
      var code = normalizeSyncCode($('syncCodeInput').value) || syncCode;
      if (!code) { setSyncMsg('먼저 동기화 코드를 입력해 주세요.', true); return; }
      copyText(BASE_URL + '?sync=' + encodeURIComponent(code), '동기화 링크를 복사했어요: ?sync=' + code);
    });
    $('btnCopyBaseLink').addEventListener('click', function () {
      copyText(BASE_URL, '기본 주소를 복사했어요');
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) autoSync();
      else if (shadow.on) shadowStop();
    });
    window.addEventListener('focus', autoSync);
    window.addEventListener('online', function () { if (syncCode) autoSync(); });
    window.addEventListener('pageshow', function (ev) { if (ev.persisted) autoSync(); });

    renderSyncUI();
    if (syncCode) pullServer({});
  }

  /* ---------------- backup / reset ---------------- */
  function exportJSON() {
    var payload = {
      app: 'wfd168',
      exportedAt: new Date().toISOString(),
      total: TOTAL,
      items: state.items,
      settings: state.settings,
      settingsUpdatedAt: state.settingsUpdatedAt || 0
    };
    var blob = new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'wfd168-backup-' + L.kstDateKey(Date.now()) + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    $('importMsg').textContent = 'JSON 파일로 내보냈어요 (다운로드 폴더 확인).';
    $('importMsg').classList.remove('err');
  }
  function importJSON(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var obj = JSON.parse(String(reader.result));
        if (!obj || typeof obj !== 'object' || !obj.items || typeof obj.items !== 'object') throw new Error('WFD 백업 JSON 형식이 아니에요');
        var res = L.mergeStates(state, obj, TOTAL);
        state = res.state;
        state.total = TOTAL;
        saveState();
        renderAll();
        if (ui.tab === 'all') renderAllList();
        scheduleSyncPush();
        $('importMsg').textContent = '불러오기 완료 — 최신 기록 기준으로 합쳤어요 (' + Object.keys(state.items).length + '개 기록).';
        $('importMsg').classList.remove('err');
        toast('백업을 불러왔어요');
      } catch (e) {
        $('importMsg').textContent = '불러오기 실패: ' + e.message;
        $('importMsg').classList.add('err');
      }
    };
    reader.readAsText(file);
  }

  var resetArmed = false, resetTimer = null;
  function initReset() {
    var btn = $('btnReset');
    btn.addEventListener('click', function () {
      if (!resetArmed) {
        resetArmed = true;
        btn.classList.add('is-armed');
        btn.textContent = '정말 초기화할까요? 다시 누르기';
        $('resetMsg').textContent = '한 번 더 누르면 ' + TOTAL + '문장 학습 기록이 모두 지워집니다. (설정·동기화 코드는 유지)';
        $('resetMsg').classList.remove('err');
        clearTimeout(resetTimer);
        resetTimer = setTimeout(function () {
          resetArmed = false; btn.classList.remove('is-armed'); btn.textContent = '전체 초기화';
        }, 4000);
        return;
      }
      clearTimeout(resetTimer);
      resetArmed = false;
      btn.classList.remove('is-armed');
      btn.textContent = '전체 초기화';
      var now = Date.now();
      var items = {};
      for (var id = 1; id <= TOTAL; id++) {
        items[id] = {
          stage: 0, stability: 0, ease: L.EASE_DEFAULT, reps: 0, wrongCount: 0,
          lastReviewedAt: null, nextDue: null, interval: 0, firstAt: null, lastAt: null, lastResult: null,
          bookmarked: L.recFor(state, id).bookmarked, copyPracticeCount: 0,
          updatedAt: now
        };
      }
      state.items = items;
      saveState();
      ui.session = null;
      ui.copy = null;
      shadowStop();
      showDashboard();
      renderAll();
      if (ui.tab === 'all') renderAllList();
      $('resetMsg').textContent = '학습 기록을 초기화했어요. (설정·동기화 코드는 유지)';
      $('resetMsg').classList.remove('err');
      scheduleSyncPush();
      toast('전체 초기화 완료');
    });
  }

  /* ============================================================
   *  TABS / RENDER ALL
   * ============================================================ */
  var TAB_VIEWS = { home: 'view-home', all: 'view-all', settings: 'view-settings' };

  function setActiveTab(tab) {
    document.querySelectorAll('.tabs .tab').forEach(function (b) {
      var on = b.dataset.tab === tab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    Object.keys(TAB_VIEWS).forEach(function (k) {
      $(TAB_VIEWS[k]).hidden = (k !== tab);
    });
  }

  function switchTab(tab) {
    if (tab !== 'home') shadowStop();
    ui.tab = tab;
    setActiveTab(tab);
    if (tab === 'home') {
      if (ui.session) { showPracticeView(); renderHome(); if (ui.session.attempt && ui.session.graded) renderResult(); }
      else { showDashboard(); renderHome(); }
    } else if (tab === 'all') {
      renderAllList();
    } else if (tab === 'settings') {
      renderSettingsUI();
    }
    window.scrollTo(0, 0);
  }

  function showDashboard() { $('homeDashboard').hidden = false; $('practiceView').hidden = true; }
  function showPracticeView() { $('homeDashboard').hidden = true; $('practiceView').hidden = false; }

  function renderAll() {
    applyTheme();
    renderHome();
    renderPracticeSegs();
    renderSettingsUI();
  }

  /* ============================================================
   *  EVENTS
   * ============================================================ */
  function initEvents() {
    // tabs
    document.querySelectorAll('.tabs .tab').forEach(function (b) {
      b.addEventListener('click', function () { switchTab(b.dataset.tab); });
    });
    // theme cycle
    $('themeBtn').addEventListener('click', function () {
      var order = ['system', 'light', 'dark'];
      var next = order[(order.indexOf(state.settings.theme) + 1) % order.length];
      updateSettings({ theme: next });
      toast('테마: ' + ({ system: '시스템', light: '라이트', dark: '다크' })[next]);
    });

    // home
    $('btnStartSession').addEventListener('click', function () { startSession(null, 'session'); });
    $('btnBackHome').addEventListener('click', function () { endSession(); });
    $('btnSkip').addEventListener('click', skipQuestion);

    // practice controls
    $('btnPlay').addEventListener('click', playAudio);
    $('btnBookmark').addEventListener('click', function () {
      if (!ui.session || !ui.session.currentId) return;
      toggleBookmarkFor(ui.session.currentId);
    });
    $('pSpeedSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-speed]');
      if (b) updateSettings({ ttsSpeed: Number(b.dataset.speed) });
    });
    $('pAccentSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-accent]');
      if (b) updateSettings({ ttsAccent: b.dataset.accent });
    });
    $('btnGrade').addEventListener('click', doGrade);
    $('btnHint').addEventListener('click', function () {
      var hp = $('hintPanel');
      hp.hidden = !hp.hidden;
      $('btnHint').setAttribute('aria-expanded', hp.hidden ? 'false' : 'true');
      $('btnHint').textContent = hp.hidden ? '힌트·해석 보기' : '힌트·해석 숨기기';
    });
    $('btnPeekAnswer').addEventListener('click', function () {
      $('peekAnswer').hidden = !$('peekAnswer').hidden;
      $('btnPeekAnswer').textContent = $('peekAnswer').hidden ? '정답 문장까지 보기' : '정답 숨기기';
    });
    $('btnClearInput').addEventListener('click', function () {
      var inp = $('answerInput');
      if (inp.disabled) return;
      inp.value = '';
      inp.focus();
    });
    $('answerInput').addEventListener('paste', function () {
      $('pasteWarn').hidden = false;
      setTimeout(function () { $('pasteWarn').hidden = true; }, 3000);
    });
    $('btnDoneHome').addEventListener('click', function () {
      var origin = ui.session && ui.session.origin;
      endSession();
      if (origin === 'single') switchTab('all'); else switchTab('home');
    });

    // result card (delegated)
    var rc = $('resultCard');
    rc.addEventListener('click', function (e) {
      var ob = e.target.closest('.outcome-btn');
      if (ob) { selectOutcome(ob.dataset.outcome); return; }
      if (e.target.closest('#btnBookmarkRes')) {
        if (ui.session && ui.session.attempt) toggleBookmarkFor(ui.session.attempt.id);
        return;
      }
      if (e.target.closest('#btnAnsPlay')) { playAnswerAudio(); return; }
      if (e.target.closest('#btnShadow')) { toggleShadow(); return; }
      if (e.target.closest('#btnCopyToggle')) { toggleCopyPanel(); return; }
      if (e.target.closest('#btnCopyClose')) { toggleCopyPanel(false); return; }
      if (e.target.closest('#btnCopyClear')) { clearCopyInput(); return; }
      if (e.target.closest('#btnQuickFix')) { openQuickFix(); return; }
      if (e.target.closest('#btnRedo')) { redoCurrent(); return; }
      if (e.target.closest('#btnNext')) { goNext(); return; }
      var rev = e.target.closest('[data-qf-reveal]');
      if (rev) { revealQuickWord(parseInt(rev.dataset.qfReveal, 10), rev); return; }
    });
    rc.addEventListener('change', function (e) {
      if (e.target && e.target.id === 'chunkToggle') { setChunkMode(e.target.checked); return; }
    });
    rc.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'copyInput') { onCopyInput(e.target.value); return; }
      if (e.target.classList && e.target.classList.contains('qf-input')) {
        var s = ui.session;
        if (s && s.attempt && s.attempt.qf) {
          var i = parseInt(e.target.dataset.qi, 10);
          var it = s.attempt.qf.items[i];
          if (it && !it.solved) {
            var typed = L.tokenize(e.target.value).join(' ');
            if (typed === it.word) checkQuickInput(e.target);
          }
        }
      }
    });
    rc.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('qf-input')) {
        e.preventDefault();
        e.stopPropagation();
        checkQuickInput(e.target);
      }
    });

    // all tab
    $('allSearch').addEventListener('input', function () { ui.allQuery = this.value; renderAllList(); });
    $('allSort').addEventListener('change', function () { ui.allSort = this.value; renderAllList(); });
    $('allFilters').addEventListener('click', function (e) {
      var b = e.target.closest('.fchip');
      if (!b) return;
      ui.allFilter = b.dataset.filter;
      renderAllList();
    });
    $('allList').addEventListener('click', handleAllClick);
    $('allList').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('srow')) {
        e.preventDefault();
        var kid = parseInt(e.target.dataset.id, 10);
        if (EXCLUDED[kid]) { toast('#' + pad3(kid) + ' 는 2026-12-31 정기 업데이트에서 제외된 문장이에요 (기록만 보관)'); return; }
        startSession([kid], 'single');
      }
    });

    // settings controls
    $('setNewPerDay').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-newpd]');
      if (b) updateSettings({ newPerDay: Number(b.dataset.newpd) });
    });
    $('setSunday').addEventListener('change', function () { updateSettings({ sundayCleanup: this.checked }); });
    $('setTarget').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-target]');
      if (b) updateSettings({ targetRetention: Number(b.dataset.target) });
    });
    $('setIgnoreOrder').addEventListener('change', function () { updateSettings({ ignoreOrder: this.checked }); });
    $('setSpeed').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-speed]');
      if (b) updateSettings({ ttsSpeed: Number(b.dataset.speed) });
    });
    $('setAccent').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-accent]');
      if (b) updateSettings({ ttsAccent: b.dataset.accent });
    });
    $('setTheme').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-themeopt]');
      if (b) updateSettings({ theme: b.dataset.themeopt });
    });

    // backup
    $('btnExport').addEventListener('click', exportJSON);
    $('importFile').addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (f) importJSON(f);
      this.value = '';
    });

    initReset();

    // global keyboard shortcuts
    document.addEventListener('keydown', function (e) {
      var key = e.key;
      var isReplayKey = ((e.ctrlKey && !e.metaKey) || (e.altKey && !e.metaKey))
        && !e.shiftKey
        && (e.code === 'KeyR' || (key && key.toLowerCase() === 'r'));
      if (isReplayKey) {
        if (ui.tab === 'home' && ui.session) {
          e.preventDefault();
          if (!ui.session.graded) playAudio();
        }
        return;
      }
      if (key !== 'Enter') return;
      if (ui.tab !== 'home' || !ui.session) return;
      var t = e.target;
      if (e.isComposing) return;
      if (t && t.id === 'answerInput') {
        if (e.shiftKey) return;
        e.preventDefault();
        if (!ui.session.graded) doGrade();
        else goNext();
        return;
      }
      if (t && t.classList && t.classList.contains('qf-input')) return; // handled on resultCard
      if (t && (t.tagName === 'BUTTON' || t.tagName === 'A' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
      if (!ui.session.graded) { e.preventDefault(); doGrade(); }
      else { e.preventDefault(); goNext(); }
    });
  }

  /* ============================================================
   *  INIT
   * ============================================================ */
  function applyMeta() {
    var weekLabel = String(META.week || '').replace('-W', ' W');
    var titleEl = document.getElementById('brandTitle');
    if (titleEl) titleEl.innerHTML = 'WFD ' + ACTIVE + ' <span>SRS</span>';
    var subEl = document.getElementById('brandSub');
    if (subEl) subEl.textContent = 'GoPTE WFD ' + (weekLabel || '2026 W52') + ' · ' + ACTIVE + '문장' + (EXCLUDED_COUNT ? ' (제외 ' + EXCLUDED_COUNT + ' 보관)' : '') + ' · 에빙하우스 망각곡선 복습';
    document.title = 'WFD ' + ACTIVE + ' SRS · GoPTE WFD ' + (weekLabel || '2026 W52') + ' 받아쓰기';
    var apple = document.querySelector('meta[name="apple-mobile-web-app-title"]');
    if (apple) apple.setAttribute('content', 'WFD ' + ACTIVE + ' SRS');
    var tabAll = document.getElementById('tabAll');
    if (tabAll) tabAll.textContent = '전체 ' + ACTIVE;
    var progEyebrow = document.getElementById('progCountEyebrow');
    if (progEyebrow) progEyebrow.textContent = '진행률 · ' + ACTIVE + '문장';
    var viewAll = document.getElementById('view-all');
    if (viewAll) viewAll.setAttribute('aria-label', '전체 ' + ACTIVE + '문장');
    var badge = document.getElementById('updateBadge');
    if (badge && META.updateShort) {
      badge.textContent = META.updateShort;
      badge.title = META.update || '';
      badge.hidden = false;
    }
  }

  function init() {
    applyMeta();
    initEvents();
    initSync();
    applyTheme();
    renderAll();
    showDashboard();
    setActiveTab('home');
    renderHome();
    if (ui.tab === 'all') renderAllList();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // Expose for tests/debug (read-only helpers)
  window.WFDApp = {
    getState: function () { return state; },
    getExcluded: function () { var o = {}; Object.keys(EXCLUDED).forEach(function (k) { o[k] = true; }); return o; },
    getActiveCount: function () { return ACTIVE; },
    getSession: function () { return ui.session; },
    getShadow: function () { return { on: shadow.on, phase: shadow.phase, hasTimer: !!shadow.timer, itemId: shadow.itemId }; },
    getCopy: function () { return ui.copy ? { open: ui.copy.open, typed: ui.copy.typed, counted: ui.copy.counted, done: ui.copy.done } : null; },
    isChunkOn: function () { return ui.chunkOn; },
    startSession: startSession,
    advanceDayForTests: function () {}
  };
})();
