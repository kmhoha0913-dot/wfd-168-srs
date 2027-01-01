#!/usr/bin/env python3
"""WFD 170 SRS — end-to-end test runner (Playwright + local HTTP server).

Covers:
  1. Data validation (173 entries = PDF 168 + 12/29 수시 복귀 #169 + 12/31 수시·정기 복귀 #170~#173 + 12/31 정기 제외 #165 #167 #168(excluded), active 170, en/ko present, no noise, existing id/en/ko unchanged)
  2. Logic unit tests (grading + Ebbinghaus forgetting curve SRS + queue + merge)
  3. UI flow on desktop (practice, grading, 4 outcome buttons, quick-fix, redo, tabs, settings)
  4. Firebase sync round-trip on separate sync/wfd168_<code> path + cross-device pull
  5. Mobile viewport rendering, horizontal-overflow checks, screenshots
  6. Screenshots saved to /workspace/downloads: wfd-168-desktop.png, wfd-168-mobile.png, wfd-168-result.png
"""
import functools
import hashlib
import http.server
import json
import os
import re
import sys
import threading
import time
import urllib.request
import urllib.parse

from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.environ.get('WFD_SITE', REPO_ROOT)
ITEMS_JSON = os.environ.get('WFD_ITEMS', '')
DOWNLOAD_DIR = os.environ.get('WFD_DOWNLOAD_DIR', os.path.join(REPO_ROOT, 'tests', 'screenshots'))
PORT = int(os.environ.get('WFD_PORT', '8791'))
FIREBASE = 'https://daily-english-d2143-default-rtdb.firebaseio.com/sync/'

RESULTS = []

# In headless Chromium no English TTS voices exist (speak fires an error) — stub speak() for screenshot/mobile contexts
# so the UI shows the normal 'playing → replay' behaviour instead of the graceful error notice.
TTS_STUB = """
(() => {
  try {
    if (window.speechSynthesis) {
      window.speechSynthesis.speak = function (u) { setTimeout(function () { try { u.onend && u.onend({}); } catch (e) {} }, 160); };
      window.speechSynthesis.cancel = function () {};
    }
  } catch (e) {}
})();
"""


def check(name, cond, detail=''):
    RESULTS.append((name, bool(cond), detail))
    print(('PASS  ' if cond else 'FAIL  ') + name + (('  — ' + str(detail)) if (detail and not cond) else ''))
    if not cond:
        raise AssertionError(name + (' :: ' + str(detail) if detail else ''))


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    handler = functools.partial(QuietHandler, directory=SITE)
    httpd = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd


def attach_errors(page, bucket):
    page.on('console', lambda msg: bucket.append('console.error: ' + msg.text) if msg.type == 'error' else None)
    page.on('pageerror', lambda err: bucket.append('pageerror: ' + str(err)))


def fb_get(code):
    with urllib.request.urlopen(FIREBASE + urllib.parse.quote('wfd168_' + code) + '.json', timeout=15) as r:
        return json.loads(r.read().decode())


def fb_delete(code):
    req = urllib.request.Request(FIREBASE + urllib.parse.quote('wfd168_' + code) + '.json', method='DELETE')
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status
    except Exception as e:
        print('fb_delete failed:', e)
        return None


def main():
    httpd = serve()
    BASE = f'http://127.0.0.1:{PORT}/'
    os.makedirs(DOWNLOAD_DIR, exist_ok=True)
    sync_code = 'selftestui' + str(int(time.time()))[-6:]
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()

            # ============================================================
            # 1) DATA + LOGIC TESTS
            # ============================================================
            print('\n=== 1. DATA + LOGIC ===')
            ctx = browser.new_context(viewport={'width': 1280, 'height': 900})
            page = ctx.new_page()
            errors = []
            attach_errors(page, errors)
            page.goto(BASE)
            page.wait_for_selector('#homeDashboard')
            page.evaluate('localStorage.clear()')

            data = page.evaluate(r"""() => {
              const d = window.WFD_DATA || [], meta = window.WFD_META || {};
              const out = {len: d.length, idsOk: true, empty: [], noise: [], koHangul: true, enHangul: false, cap: true, dot: true, dupEn: 0, meta, excluded: d.filter(x => x.excluded).map(x => x.id), active: d.filter(x => !x.excluded).length};
              out.idsOk = d.map(x => x.id).join(',') === Array.from({length: d.length}, (_, i) => i + 1).join(',');
              const noise = /gopte\.co|PDF-a6ac|\/ 10|^#\d/;
              const hangul = /[\uac00-\ud7a3]/;
              const ens = new Set();
              for (const x of d) {
                if (!String(x.en || '').trim() || !String(x.ko || '').trim()) out.empty.push(x.id);
                if (noise.test(x.en) || noise.test(x.ko)) out.noise.push(x.id);
                if (!hangul.test(x.ko)) out.koHangul = false;
                if (hangul.test(x.en)) out.enHangul = true;
                if (x.en[0] !== x.en[0].toUpperCase()) out.cap = false;
                if (!x.en.endsWith('.')) out.dot = false;
                if (ens.has(x.en)) out.dupEn++;
                ens.add(x.en);
              }
              return out;
            }""")
            check('data: 173 entries (170 active + 3 excluded)', data['len'] == 173 and data['active'] == 170, (data['len'], data['active']))
            check('data: ids 1..173 consecutive & unique', data['idsOk'])
            check('data: excluded ids are exactly #165 #167 #168', data['excluded'] == [165, 167, 168], data['excluded'])
            check('data: every item has non-empty en & ko', not data['empty'], data['empty'])
            check('data: no URL/page-noise mixed in', not data['noise'], data['noise'])
            check('data: ko contains hangul & en has none', data['koHangul'] and not data['enHangul'])
            check('data: all en start uppercase & end with period', data['cap'] and data['dot'])
            check('data: no duplicate English sentences', data['dupEn'] == 0, data['dupEn'])
            page_data = page.evaluate('() => window.WFD_DATA')
            if ITEMS_JSON and os.path.exists(ITEMS_JSON):
                extracted = json.load(open(ITEMS_JSON, encoding='utf-8'))
                check('data: data.js identical to pymupdf extraction JSON', page_data == extracted)
            check('data: meta marks personal-study / count 173 / activeCount 170 / excludedIds', data['meta'].get('count') == 173 and data['meta'].get('activeCount') == 170 and data['meta'].get('excludedIds') == [165, 167, 168] and '개인 학습용' in data['meta'].get('note', ''), data['meta'])
            base_keys = lambda items: [{'id': x['id'], 'en': x['en'], 'ko': x['ko']} for x in items]
            first168_sha = hashlib.sha256(json.dumps(base_keys(page_data[:168]), ensure_ascii=False, sort_keys=True).encode('utf-8')).hexdigest()
            check('data: existing 168 items id/en/ko unchanged (matches pre-update baseline)',
                  first168_sha == 'b10224da8a0a8cd6dd43f0990602380c78b06b5247a5c5f8ae20e62bc9a32e06', first168_sha)
            check('data: #169 is the 2026-12-29 GoPTE 수시 복귀 sentence with Korean translation',
                  page_data[168]['id'] == 169
                  and page_data[168]['en'] == 'The design of modern cities is a challenge for urban planners.'
                  and len(page_data[168]['ko'].strip()) > 0 and not page_data[168].get('excluded'), page_data[168])
            new_spec = [
                (170, 'Students are permitted to park at campus parking spaces.', '2026-12-31 수시 복귀'),
                (171, 'Plants are the living things that can grow on land or in water.', '2026-12-31 수시 복귀'),
                (172, 'Government reforms have been proposed at all levels.', '12/31~1/6 정기 복귀'),
                (173, 'Your term paper should be about a current social issue.', '12/31~1/6 정기 복귀'),
            ]
            for nid, nen, nbadge in new_spec:
                ni = page_data[nid - 1]
                check(f'data: #{nid} appended at the end with exact en/badge/Korean, not excluded',
                      ni['id'] == nid and ni['en'] == nen and ni.get('badge') == nbadge and not ni.get('excluded') and len(ni['ko'].strip()) > 0 and any('\uac00' <= ch <= '\ud7a3' for ch in ni['ko']), ni)
            for eid in (165, 167, 168):
                ei = page_data[eid - 1]
                check(f'data: excluded #{eid} keeps en/ko and has excluded:true + 2026-12-31 정기 제외 badge',
                      ei.get('excluded') is True and ei.get('badge') == '2026-12-31 정기 제외' and len(ei['en']) > 0 and len(ei['ko']) > 0, ei)
            check('data: meta addedIds [169..173] & updated 2026-12-31 & updateShort mentions 12/31',
                  data['meta'].get('addedIds') == [169, 170, 171, 172, 173] and data['meta'].get('updated') == '2026-12-31' and '12/31' in data['meta'].get('updateShort', ''), data['meta'])
            g169 = page.evaluate("""() => { const d = WFD_DATA.find(x => x.id === 169); const g = WFDLogic.grade(d.en, d.en); return {acc: g.accuracy, wrong: g.wrong, total: g.total, cap: g.firstCapital, dot: g.endsPeriod}; }""")
            check('data: #169 grades 100% (11 words) via WFDLogic.grade', g169['acc'] == 1 and g169['wrong'] == 0 and g169['total'] == 11 and g169['cap'] and g169['dot'], g169)
            gnew = page.evaluate("""() => [170, 171, 172, 173].map(id => { const d = WFD_DATA.find(x => x.id === id); const g = WFDLogic.grade(d.en, d.en); return {id, acc: g.accuracy, wrong: g.wrong, total: g.total, cap: g.firstCapital, dot: g.endsPeriod}; })""")
            check('data: #170~#173 all grade 100% via WFDLogic.grade', all(g['acc'] == 1 and g['wrong'] == 0 and g['total'] > 0 and g['cap'] and g['dot'] for g in gnew), gnew)
            sample = page_data[0]
            print('  sample #001:', sample['en'], '/', sample['ko'])
            print('  sample #173:', page_data[-1]['en'], '/', page_data[-1]['ko'])

            page.add_script_tag(url=BASE + 'tests/logic_tests.js')
            logic_results = page.evaluate('() => window.runLogicTests(window.WFDLogic)')
            failed = [r for r in logic_results if not r['ok']]
            for r in logic_results:
                print(('  PASS  ' if r['ok'] else '  FAIL  ') + r['name'] + ((' — ' + r.get('detail', '')) if not r['ok'] else ''))
            check(f'logic: {len(logic_results)} unit tests all pass', len(failed) == 0, failed)
            check('console errors == 0 (initial load)', len(errors) == 0, errors)
            ctx.close()

            # ============================================================
            # 1B) 2026-12-31 UPDATE (#170~#173 복귀 + #165/#167/#168 제외) + LEGACY STATE MIGRATION
            # ============================================================
            print('\n=== 1B. 2026-12-31 UPDATE (복귀 4 + 제외 3) ===')
            ctx = browser.new_context(viewport={'width': 1280, 'height': 900})
            ctx.add_init_script(TTS_STUB)
            page = ctx.new_page()
            errors = []
            attach_errors(page, errors)
            page.goto(BASE)
            page.wait_for_selector('#homeDashboard')
            meta_ui = page.evaluate("""() => ({
              brand: document.querySelector('#brandTitle').textContent.trim(),
              sub: document.querySelector('#brandSub').textContent,
              tabAll: document.querySelector('#tabAll').textContent,
              progEyebrow: document.querySelector('#progCountEyebrow').textContent,
              badge: document.querySelector('#updateBadge').textContent,
              badgeHidden: document.querySelector('#updateBadge').hidden,
              badgeTitle: document.querySelector('#updateBadge').title,
              docTitle: document.title,
              prog: document.querySelector('#progStartText').textContent,
              apple: document.querySelector('meta[name="apple-mobile-web-app-title"]').getAttribute('content'),
              allCount: document.querySelector('#allCount').textContent,
              excl: WFDApp.getExcluded(), active: WFDApp.getActiveCount()
            })""")
            check('1B ui: title/tab/count text updated to 활성 170 + 12/31 update badge shown',
                  meta_ui['brand'] == 'WFD 170 SRS' and meta_ui['tabAll'] == '전체 170'
                  and meta_ui['progEyebrow'] == '진행률 · 170문장' and meta_ui['prog'] == '0 / 170'
                  and meta_ui['badgeHidden'] is False and '12/31' in meta_ui['badge'] and '제외' in meta_ui['badge']
                  and '170' in meta_ui['docTitle'] and meta_ui['apple'] == 'WFD 170 SRS'
                  and '170문장' in meta_ui['sub'] and '제외 3' in meta_ui['sub'], meta_ui)
            check('1B wiring: app excluded map = {165,167,168}, active count 170',
                  meta_ui['excl'] == {'165': True, '167': True, '168': True} and meta_ui['active'] == 170, (meta_ui['excl'], meta_ui['active']))

            # legacy 169-total localStorage state must survive: item #1 record kept, #169/#170..#173 start fresh
            page.evaluate("""() => {
              const L = window.WFDLogic, now = Date.now();
              const st = {v: 2, total: 169, settings: L.mergeSettings(null), settingsUpdatedAt: 0, items: {}};
              st.items['1'] = {stage: 2, stability: 10.35, ease: 2.3, reps: 2, wrongCount: 0, lastReviewedAt: now, nextDue: L.kstDateKey(now + 86400000), interval: 2, firstAt: now, lastAt: now, lastResult: 'good', bookmarked: true, copyPracticeCount: 1, updatedAt: now};
              localStorage.setItem('wfd168_state_v2', JSON.stringify(st));
              localStorage.removeItem('wfd168_sync_code');
            }""")
            page.reload()
            page.wait_for_selector('#homeDashboard')
            mig = page.evaluate("""() => { const st = WFDApp.getState(); return {total: st.total, keys: Object.keys(st.items).length, i1: st.items['1'], i169: WFDLogic.recFor(st, 169), i170: WFDLogic.recFor(st, 170), i173: WFDLogic.recFor(st, 173), prog: document.querySelector('#progStartText').textContent}; }""")
            check('1B migration: old total=169 state keeps #1 record/bookmark, total→173, #169~#173 fresh (stage 0)',
                  mig['total'] == 173 and mig['keys'] == 1 and mig['i1']['stage'] == 2 and mig['i1']['bookmarked'] is True
                  and mig['i169']['stage'] == 0 and mig['i170']['stage'] == 0 and mig['i173']['stage'] == 0 and mig['prog'] == '1 / 170', mig)

            # excluded records: seed legacy records on #165/#167/#168 → must stay in state and show in 제외 filter only
            page.evaluate("""() => {
              const L = window.WFDLogic, now = Date.now();
              const st = JSON.parse(localStorage.getItem('wfd168_state_v2'));
              [165, 167, 168].forEach(id => {
                st.items[id] = {stage: 5, stability: 80, ease: 2.4, reps: 5, wrongCount: 0, lastReviewedAt: now, nextDue: null, interval: 45, firstAt: now - 86400000, lastAt: now, lastResult: 'good', bookmarked: false, copyPracticeCount: 0, updatedAt: now};
              });
              localStorage.setItem('wfd168_state_v2', JSON.stringify(st));
            }""")
            page.reload()
            page.wait_for_selector('#homeDashboard')
            exc_state = page.evaluate("""() => {
              const st = WFDApp.getState(); const L = window.WFDLogic; const today = L.kstDateKey(); const now = Date.now();
              const ex = WFDApp.getExcluded();
              const sum = L.buildSummary(st, today, now, st.settings, ex);
              // due-state probe: excluded ids that WOULD be due today → must drop from the app's queue via ex map
              const dueSt = {v: 2, total: st.total, settings: st.settings, settingsUpdatedAt: 0, items: {}};
              [165, 167, 168, 1].forEach(id => { dueSt.items[id] = {stage: 1, stability: 4.5, ease: 2.3, reps: 1, wrongCount: 1, lastReviewedAt: now - 86400000, nextDue: today, interval: 1, firstAt: now - 86400000, lastAt: now - 86400000, updatedAt: now}; });
              const qNo = L.buildQueue(dueSt, today, now, st.settings).ids;
              const qEx = L.buildQueue(dueSt, today, now, st.settings, ex).ids;
              const sumDueNo = L.buildSummary(dueSt, today, now, st.settings);
              const sumDueEx = L.buildSummary(dueSt, today, now, st.settings, ex);
              return {e165: st.items['165'] && st.items['165'].stage, e167: st.items['167'] && st.items['167'].stage, e168: st.items['168'] && st.items['168'].stage, graduated: sum.graduated, started: sum.started, progGrad: document.querySelector('#progGradText').textContent, qNo: qNo, qEx: qEx, dueNo: sumDueNo.counts.total, dueEx: sumDueEx.counts.total, est: sum.estimate};
            }""")
            check('1B excluded records preserved: #165/#167/#168 stage 5 kept in state, counted out of graduated/progress',
                  exc_state['e165'] == 5 and exc_state['e167'] == 5 and exc_state['e168'] == 5
                  and exc_state['graduated'] == 0 and exc_state['started'] == 1 and exc_state['progGrad'] == '0 / 170', exc_state)
            check('1B queue: due-state probe includes #165/#167/#168 without map, app excluded map drops them',
                  all(x in exc_state['qNo'] for x in (165, 167, 168)) and not any(x in exc_state['qEx'] for x in (165, 167, 168)) and 1 in exc_state['qEx']
                  and exc_state['dueNo'] - exc_state['dueEx'] == 3, {k: exc_state[k] for k in ('qNo', 'qEx', 'dueNo', 'dueEx')})
            check('1B estimate: excluded ids not counted as remaining (finish estimate uses 170 active)', exc_state['est']['done'] is False and exc_state['est']['days'] > 0, exc_state['est'])

            # all tab: 170 active rows by default (excluded only under 제외 filter)
            page.click('#tabAll')
            page.wait_for_selector('#view-all:not([hidden])')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 170")
            r170 = page.evaluate("""() => { const out = {}; [169, 170, 171, 172, 173].forEach(id => { const r = document.querySelector('#allList .srow[data-id="' + id + '"]'); out[id] = r ? {en: r.querySelector('.sen').textContent, top: r.querySelector('.srow-top').textContent} : null; }); return out; }""")
            r170 = {int(k): v for k, v in r170.items()}
            check('1B all: #170/#171 rows rendered with 2026-12-31 수시 복귀 badge',
                  r170[170] is not None and r170[170]['en'] == 'Students are permitted to park at campus parking spaces.' and '2026-12-31 수시 복귀' in r170[170]['top']
                  and r170[171] is not None and r170[171]['en'] == 'Plants are the living things that can grow on land or in water.' and '2026-12-31 수시 복귀' in r170[171]['top'], r170)
            check('1B all: #172/#173 rows rendered with 12/31~1/6 정기 복귀 badge',
                  r170[172] is not None and r170[172]['en'] == 'Government reforms have been proposed at all levels.' and '12/31~1/6 정기 복귀' in r170[172]['top']
                  and r170[173] is not None and r170[173]['en'] == 'Your term paper should be about a current social issue.' and '12/31~1/6 정기 복귀' in r170[173]['top'], r170)
            check('1B all: #169 keeps its 수시 복귀 badge', r170[169] is not None and '수시 복귀' in r170[169]['top'], r170[169])
            check('1B all: default 전체 list hides excluded #165/#167/#168',
                  all(r170.get(i) is None for i in (165, 167, 168)))
            excl_chip = page.locator('#allFilters .fchip[data-filter="excluded"]')
            check('1B all: 제외 filter chip present with count 3', excl_chip.count() == 1 and excl_chip.text_content().endswith('3'), excl_chip.text_content() if excl_chip.count() else None)
            page.click('#allFilters .fchip[data-filter="excluded"]')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 3")
            ex_rows = page.evaluate("""() => Array.from(document.querySelectorAll('#allList .srow')).map(r => ({id: r.dataset.id, cls: r.className, top: r.querySelector('.srow-top').textContent, due: r.querySelector('.sdue').textContent, acts: r.querySelectorAll('.srow-actions button').length, gauge: r.querySelector('.ret-val').textContent, note: (r.querySelector('.excl-note') || {}).textContent || ''}))""")
            check('1B all: 제외 filter shows #165/#167/#168 with 2026-12-31 정기 제외 badge, dimmed row, saved record visible, no action buttons',
                  [r['id'] for r in ex_rows] == ['165', '167', '168']
                  and all('is-excluded' in r['cls'] and '2026-12-31 정기 제외' in r['top'] and r['acts'] == 0 and '제외됨' in r['note'] and '%' in r['gauge'] for r in ex_rows), ex_rows)
            page.click('#allList .srow[data-id="165"] .sen')
            page.wait_for_timeout(120)
            check('1B all: clicking excluded row does not open practice', page.is_hidden('#practiceView') and page.is_visible('#view-all'))
            page.click('#allFilters .fchip[data-filter="all"]')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 170")
            page.fill('#allSearch', 'modern cities')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 1")
            check('1B all: search "modern cities" finds only #169', page.get_attribute('#allList .srow', 'data-id') == '169')
            page.fill('#allSearch', 'parking spaces')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 1")
            check('1B all: search "parking spaces" finds #170', page.get_attribute('#allList .srow', 'data-id') == '170')
            page.fill('#allSearch', 'term paper')
            page.wait_for_timeout(120)
            tp_ids = page.evaluate("() => Array.from(document.querySelectorAll('#allList .srow')).map(r => r.dataset.id)")
            check('1B all: search "term paper" finds #173 (and not excluded #168)', '173' in tp_ids and '168' not in tp_ids, tp_ids)
            page.fill('#allSearch', 'Textile manufacturing')
            page.wait_for_timeout(120)
            check('1B all: excluded #165 is not searchable from 전체 list (only via 제외 filter)', page.locator('#allList .empty-list').count() == 1)
            page.fill('#allSearch', '')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 170")
            page.click('#allList .srow[data-id="170"] .sen')
            page.wait_for_selector('#practiceView:not([hidden])')
            check('1B practice: #170 opens as single practice', page.text_content('#pId') == '#170' and page.text_content('#pIndex') == '1 / 1')
            page.click('#btnPlay')
            page.wait_for_timeout(250)
            page.fill('#answerInput', 'Students are permitted to park at campus parking spaces.')
            page.press('#answerInput', 'Enter')
            page.wait_for_selector('#resultCard:not([hidden])')
            page.wait_for_timeout(80)
            r170_res = page.evaluate("""() => { const c = document.querySelector('#resultCard'); return {resId: c.querySelector('#resId').textContent, pct: c.querySelector('.score-ring span').textContent, ko: c.querySelector('#ansKo').textContent, stage: WFDApp.getState().items['170'].stage, result: WFDApp.getState().items['170'].lastResult}; }""")
            check('1B practice: #170 exact answer → 100%, #170 / 170, Korean shown, SRS record saved',
                  r170_res['resId'] == '#170 / 170' and r170_res['pct'] == '100%' and len(r170_res['ko']) > 0
                  and r170_res['stage'] == 2 and r170_res['result'] == 'easy', r170_res)
            page.click('#btnBackHome')
            page.wait_for_selector('#homeDashboard:not([hidden])')
            check('1B console errors == 0', len(errors) == 0, errors)
            ctx.close()

            # ============================================================
            # 2) UI FLOW (desktop)
            # ============================================================
            print('\n=== 2. UI FLOW (desktop 1280x900) ===')
            ctx = browser.new_context(viewport={'width': 1280, 'height': 900}, accept_downloads=True)
            page = ctx.new_page()
            errors = []
            attach_errors(page, errors)
            reqs = []
            page.on('request', lambda r: reqs.append(r.url))
            page.goto(BASE)
            page.wait_for_selector('#homeDashboard')
            page.evaluate('localStorage.clear()')
            page.reload()
            page.wait_for_selector('#homeDashboard')
            page.wait_for_function("document.querySelector('#estDate').textContent.includes('2027')")

            today_info = page.evaluate("() => ({today: WFDLogic.kstDateKey(), p1: WFDLogic.addDays(WFDLogic.kstDateKey(), 1), p3: WFDLogic.addDays(WFDLogic.kstDateKey(), 3), sun: WFDLogic.isSunday(WFDLogic.kstDateKey())})")
            print('  today (KST):', today_info)

            home = page.evaluate("""() => ({
              date: document.querySelector('#homeDate').textContent,
              statNew: document.querySelector('#statNew').textContent,
              statD1: document.querySelector('#statD1').textContent,
              statDone: document.querySelector('#statDone').textContent,
              btn: document.querySelector('#btnStartSession').textContent,
              est: document.querySelector('#estDate').textContent,
              estSub: document.querySelector('#estSub').textContent,
              avg: document.querySelector('#avgRetention').textContent,
              risk: document.querySelector('#riskBadge').textContent,
              curveSvg: document.querySelectorAll('#homeCurve svg').length,
              curveLines: document.querySelectorAll('#homeCurve .cv-line').length,
              target: document.querySelectorAll('#homeCurve .cv-target').length,
              explain: document.querySelector('#curveExplain').textContent,
              sundayHidden: document.querySelector('#sundayBadge').hidden
            })""")
            print('  home:', {k: home[k] for k in ('statNew', 'btn', 'est', 'avg', 'risk', 'curveSvg', 'curveLines')})
            today_disp = page.evaluate("() => WFDLogic.fmtLongKoDate(WFDLogic.kstDateKey())")
            est_expected = page.evaluate("() => { const L = WFDLogic, st = WFDApp.getState(); return L.fmtLongKoDate(L.estimateFinish(st, L.kstDateKey(), st.settings, null, WFDApp.getExcluded()).dateKey); }")
            check('home: today date KST displayed', today_disp in home['date'], (today_disp, home['date']))
            check('home: fresh queue new=5', home['statNew'] == ('0' if today_info['sun'] else '5'), home['statNew'])
            check('home: start button shows today count', '오늘의 세션 시작' in home['btn'] and '문장' in home['btn'], home['btn'])
            check('home: estimated finish date matches WFDLogic.estimateFinish (170 active new, 5/day)', est_expected in home['est'], (est_expected, home['est']))
            check('home: avg retention placeholder shows —', '—' in home['avg'], home['avg'])
            check('home: forgetting-curve chart rendered (2 line curves + target)', home['curveSvg'] == 1 and home['curveLines'] == 2 and home['target'] == 1, home)
            check('home: curve explainer mentions R(t)=e^(−t/S)', 'e^(−t/S)' in home['explain'], home['explain'])

            # --- start session & practice screen ---
            page.click('#btnStartSession')
            page.wait_for_selector('#practiceView:not([hidden])')
            check('practice: dashboard hidden, practice view shown', page.is_hidden('#homeDashboard'))
            first = page.evaluate("""() => ({
              id: document.querySelector('#pId').textContent,
              type: document.querySelector('#pType').textContent,
              badge: document.querySelector('#pPlayBadge').textContent,
              index: document.querySelector('#pIndex').textContent,
              speedBtns: document.querySelectorAll('#pSpeedSeg button').length,
              accentBtns: document.querySelectorAll('#pAccentSeg button').length,
              placeholder: document.querySelector('#answerInput').placeholder
            })""")
            check('practice: loads first queued new sentence #001 as 신규', first['id'] == '#001' and first['type'] == '신규', first)
            check('practice: play badge "재생 0회 · 2번 듣고 정답 확인"', '재생 0회' in first['badge'] and '2번' in first['badge'], first['badge'])
            check('practice: speed 5 options & accent 3 options', first['speedBtns'] == 5 and first['accentBtns'] == 3, first)

            # play audio (TTS) — count increments; no console error even if headless TTS fails
            page.click('#btnPlay')
            page.wait_for_function("document.querySelector('#pPlayBadge').textContent.indexOf('재생 1회') === 0")
            check('tts: play count badge updates to 1회', '재생 1회' in page.text_content('#pPlayBadge'))
            check('tts: playCount recorded in session', page.evaluate('() => WFDApp.getSession().playCount') == 1)

            S1 = page.evaluate('() => WFD_DATA[0].en')
            S1_KO = page.evaluate('() => WFD_DATA[0].ko')
            # shortcut Ctrl+R calls play again → count 2
            page.keyboard.press('Control+r')
            page.wait_for_timeout(150)
            check('tts: Ctrl+R shortcut replays (playCount 2)', page.evaluate('() => WFDApp.getSession().playCount') == 2, page.evaluate('() => WFDApp.getSession().playCount'))

            # hint panel before grading
            page.click('#btnHint')
            check('hint: Korean translation shown on demand', page.text_content('#hintKo') == S1_KO)
            check('hint: answer sentence hidden until "정답 문장까지 보기"', page.is_hidden('#peekAnswer'))
            page.click('#btnPeekAnswer')
            check('hint: peek answer reveals sentence', page.text_content('#peekAnswer') == S1)
            page.click('#btnHint')

            # --- grade with a bad answer (Enter shortcut) ---
            page.fill('#answerInput', 'A good structure useful')
            page.press('#answerInput', 'Enter')
            page.wait_for_selector('#resultCard:not([hidden])')
            res1 = page.evaluate("""() => {
              const card = document.querySelector('#resultCard');
              const st = WFDApp.getState();
              const rec = st.items['1'];
              return {
                pct: card.querySelector('.score-ring span').textContent,
                recBadge: card.querySelector('.rec-badge').textContent,
                meta: card.querySelector('.result-meta').textContent,
                selected: card.querySelector('.outcome-btn.is-selected').dataset.outcome,
                outcomes: Array.from(card.querySelectorAll('.outcome-btn')).map(b => ({o: b.dataset.outcome, days: b.querySelector('.ob-days').textContent, star: !!b.querySelector('.ob-star')})),
                correct: card.querySelectorAll('.w.correct').length,
                wrong: card.querySelectorAll('.w.wrong').length,
                typed: Array.from(card.querySelectorAll('.w.wrong .typed')).map(e => e.textContent),
                extra: card.querySelectorAll('.w-extra').length,
                tips: Array.from(card.querySelectorAll('.tip')).map(e => e.textContent),
                curves: card.querySelectorAll('.cv-line').length,
                prevLine: card.querySelectorAll('.cv-line-prev').length,
                newLine: card.querySelectorAll('.cv-line-new').length,
                targetLine: card.querySelectorAll('.cv-target').length,
                dot: card.querySelectorAll('.cv-dot').length,
                markerLabel: card.querySelector('.cv-label-strong') ? card.querySelector('.cv-label-strong').textContent : '',
                note: card.querySelector('#outcomeNote').textContent,
                quickFixBtn: card.querySelector('#btnQuickFix') ? card.querySelector('#btnQuickFix').textContent : '',
                rec
              };
            }""")
            print('  result(bad):', {k: res1[k] for k in ('pct', 'selected', 'correct', 'wrong', 'extra', 'markerLabel')}, 'rec:', res1['rec'])
            check('grade: bad answer scored 40% with 4 correct / 6 wrong', res1['pct'] == '40%' and res1['correct'] == 4 and res1['wrong'] == 6, res1)
            check('grade: word-level red highlights show the 6 missing/misspelled reference words', res1['wrong'] == 6)
            check('grade: recommends Again for <70%', res1['selected'] == 'again' and '추천: 다시' in res1['recBadge'], res1['recBadge'])
            check('srs: Again → stage 1, S 4.5, ease 2.1, wrongCount 1, nextDue D+1 (KST)',
                  res1['rec']['stage'] == 1 and res1['rec']['stability'] == 4.5 and abs(res1['rec']['ease'] - 2.1) < 1e-9
                  and res1['rec']['wrongCount'] == 1 and res1['rec']['nextDue'] == today_info['p1'] and res1['rec']['interval'] == 1,
                  res1['rec'])
            check('result: 4 outcome buttons with predicted intervals (+1일 again/hard/good, +3일 easy)',
                  [o['o'] for o in res1['outcomes']] == ['again', 'hard', 'good', 'easy']
                  and res1['outcomes'][0]['days'] == '+1일' and res1['outcomes'][1]['days'] == '+1일'
                  and res1['outcomes'][2]['days'] == '+1일' and res1['outcomes'][3]['days'] == '+3일'
                  and res1['outcomes'][0]['star'], res1['outcomes'])
            check('result: forgetting-curve SVG has prev (dashed), new (solid), target line & D+1 marker',
                  res1['curves'] == 2 and res1['prevLine'] == 1 and res1['newLine'] == 1 and res1['targetLine'] == 1
                  and res1['dot'] == 1 and 'D+1' in res1['markerLabel'], {k: res1[k] for k in ('curves', 'prevLine', 'newLine', 'targetLine', 'dot', 'markerLabel')})
            check('result: quick-fix button offered for wrong words', '틀린 단어만 다시 치기 (6)' in res1['quickFixBtn'], res1['quickFixBtn'])

            # --- switch outcome to Easy ---
            page.click('.outcome-btn[data-outcome="easy"]')
            page.wait_for_function("document.querySelector('.outcome-btn.is-selected').dataset.outcome === 'easy'")
            res2 = page.evaluate("""() => {
              const card = document.querySelector('#resultCard');
              const rec = WFDApp.getState().items['1'];
              return {
                selected: card.querySelector('.outcome-btn.is-selected').dataset.outcome,
                recBadge: card.querySelector('.rec-badge').textContent,
                days: Array.from(card.querySelectorAll('.outcome-btn')).map(b => b.querySelector('.ob-days').textContent),
                markerLabel: card.querySelector('.cv-label-strong') ? card.querySelector('.cv-label-strong').textContent : '',
                note: card.querySelector('#outcomeNote').textContent,
                rec
              };
            }""")
            check('srs: switching to Easy → S≈13.97, ease 2.4, interval 3, nextDue D+3, wrongCount restored 0, stage 2',
                  res2['rec']['stage'] == 2 and abs(res2['rec']['stability'] - 13.97) < 0.02 and abs(res2['rec']['ease'] - 2.4) < 1e-9
                  and res2['rec']['interval'] == 3 and res2['rec']['nextDue'] == today_info['p3'] and res2['rec']['wrongCount'] == 0
                  and res2['rec']['lastResult'] == 'easy', res2['rec'])
            check('result: graph & labels update live after switching outcome (Easy → D+3)',
                  'D+3' in res2['markerLabel'] and res2['days'][3] == '+3일' and '직접 선택' in res2['note'], res2)

            # --- quick-fix mode ---
            page.click('#btnQuickFix')
            page.wait_for_selector('#quickFix:not([hidden])')
            qf_words = page.evaluate("() => WFDApp.getSession().attempt.qf.items.map(x => x.word)")
            check('quick-fix: one row per wrong word (6)', len(qf_words) == 6 and page.locator('#quickFix .qf-row').count() == 6, qf_words)
            for i, w in enumerate(qf_words):
                sel = '#quickFix .qf-row[data-qi="%d"] .qf-input' % i
                page.fill(sel, w)
            page.wait_for_selector('#quickFix .qf-done-msg')
            check('quick-fix: typing all wrong words marks rows done and shows completion message',
                  page.locator('#quickFix .qf-row.is-done').count() == 6 and '6개 모두 확인' in page.text_content('#quickFix .qf-done-msg'))
            check('quick-fix: does not change SRS state', page.evaluate("() => WFDApp.getState().items['1'].lastResult") == 'easy')

            # --- redo restores pre-attempt record, then grade exact sentence ---
            page.click('#btnRedo')
            page.wait_for_selector('#resultCard', state='hidden')
            check('redo: restores pre-attempt record (stage 0) & re-enables input',
                  page.evaluate("() => WFDApp.getState().items['1'].stage") == 0 and not page.is_disabled('#answerInput'))
            page.fill('#answerInput', S1)
            page.press('#answerInput', 'Enter')
            page.wait_for_selector('#resultCard:not([hidden])')
            res3 = page.evaluate("""() => {
              const card = document.querySelector('#resultCard');
              const rec = WFDApp.getState().items['1'];
              return {
                pct: card.querySelector('.score-ring span').textContent,
                selected: card.querySelector('.outcome-btn.is-selected').dataset.outcome,
                tips: Array.from(card.querySelectorAll('.tip')).map(e => e.textContent),
                noExtra: !!card.querySelector('.no-extra'),
                rec
              };
            }""")
            print('  result(exact, 1 listen):', {k: res3[k] for k in ('pct', 'selected', 'tips')}, 'rec:', res3['rec'])
            check('grade: exact answer → 100%, all green, no extra words', res3['pct'] == '100%' and res3['noExtra'])
            check('grade: capital & period tip badges both OK', len(res3['tips']) == 2 and all('✓' in t for t in res3['tips']), res3['tips'])
            check('srs: 100% & 1 listen → recommends Easy (S 13.97, D+3)',
                  res3['selected'] == 'easy' and abs(res3['rec']['stability'] - 13.97) < 0.02 and res3['rec']['nextDue'] == today_info['p3'], res3['rec'])

            # --- persistence after reload ---
            page.reload()
            page.wait_for_selector('#homeDashboard')
            page.wait_for_function("document.querySelector('#progStartText').textContent.indexOf('1 / 170') === 0")
            after_reload = page.evaluate("""() => ({
              prog: document.querySelector('#progStartText').textContent,
              statDone: document.querySelector('#statDone').textContent,
              statNew: document.querySelector('#statNew').textContent,
              avg: document.querySelector('#avgRetention').textContent,
              risk: document.querySelector('#riskBadge').textContent,
              est: document.querySelector('#estDate').textContent,
              rec: WFDApp.getState().items['1'],
              ls: JSON.parse(localStorage.getItem('wfd168_state_v2')).items['1'].stage
            })""")
            check('persist: progress/retention survive reload (localStorage)',
                  after_reload['prog'] == '1 / 170' and after_reload['statDone'] == '1' and after_reload['ls'] == 2 and after_reload['rec']['stage'] == 2,
                  after_reload)
            check('home: avg retention now shows a % value & curve explainer uses current avg S',
                  '%' in after_reload['avg'] and after_reload['statNew'] == '4', after_reload)

            # --- next session: skip, grading, Enter to advance, session done ---
            page.click('#btnStartSession')
            page.wait_for_selector('#practiceView:not([hidden])')
            check('session2: queue begins with #002 (since 5 new/day, 1 already started today)',
                  page.text_content('#pId') == '#002' and page.text_content('#pIndex') == '1 / 4',
                  (page.text_content('#pId'), page.text_content('#pIndex')))
            page.click('#btnSkip')
            page.wait_for_function("document.querySelector('#pId').textContent === '#003'")
            check('session2: skip moves #002 to the back', page.text_content('#pId') == '#003' and page.text_content('#pIndex') == '1 / 4')

            page.fill('#answerInput', 'totally wrong answer')
            page.press('#answerInput', 'Enter')
            page.wait_for_selector('#resultCard:not([hidden])')
            check('session2: wrong #003 → Again auto-applied', page.evaluate("() => WFDApp.getState().items['3'].lastResult") == 'again')
            # after grading, btnNext is focused → Enter advances
            page.keyboard.press('Enter')
            page.wait_for_function("document.querySelector('#pId').textContent === '#004'")
            check('session2: Enter after grading advances to #004', page.text_content('#pId') == '#004')
            for expected_next, target_id in (('#005', 4), ('#002', 5), (None, 2)):
                page.fill('#answerInput', page.evaluate(f'() => WFD_DATA.find(x => x.id === {target_id}).en'))
                page.press('#answerInput', 'Enter')
                page.wait_for_selector('#resultCard:not([hidden])')
                if expected_next:
                    page.keyboard.press('Enter')
                    page.wait_for_function(f"document.querySelector('#pId').textContent === '{expected_next}'")
                else:
                    page.click('#btnNext')
            page.wait_for_selector('#sessionDone:not([hidden])')
            done = page.evaluate("() => ({title: document.querySelector('#doneTitle').textContent, stats: document.querySelector('#doneStats').textContent, cardHidden: document.querySelector('#practiceCard').hidden})")
            check('session2: skipping & finishing all items reaches session-done card with stats',
                  '완료' in done['title'] and '4문장' in done['stats'] and done['cardHidden'], done)
            page.click('#btnDoneHome')
            page.wait_for_selector('#homeDashboard:not([hidden])')
            page.wait_for_function("document.querySelector('#statNew').textContent === '0'")
            home2 = page.evaluate("() => ({statNew: document.querySelector('#statNew').textContent, statDone: document.querySelector('#statDone').textContent, btn: document.querySelector('#btnStartSession').textContent, note: document.querySelector('#heroNote').textContent})")
            check('home: after 5 new today → 신규 0, 오늘 완료 5, CTA disabled', home2['statNew'] == '0' and home2['statDone'] == '5' and '끝' in home2['btn'] and page.is_disabled('#btnStartSession'), home2)

            # --- ALL 170 tab (활성 170, 제외 3은 별도 필터) ---
            page.click('#tabAll')
            page.wait_for_selector('#view-all:not([hidden])')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 170")
            all_info = page.evaluate("""() => ({
              rows: document.querySelectorAll('#allList .srow').length,
              bars: document.querySelectorAll('#allList .ret-bar i').length,
              green: document.querySelectorAll('#allList .ret-bar i.green').length,
              yellow: document.querySelectorAll('#allList .ret-bar i.yellow').length,
              red: document.querySelectorAll('#allList .ret-bar i.red').length,
              filters: Array.from(document.querySelectorAll('#allFilters .fchip')).map(b => b.textContent),
              countText: document.querySelector('#allCount').textContent,
              firstVal: document.querySelector('#allList .srow .ret-val').textContent
            })""")
            print('  all tab:', {k: all_info[k] for k in ('rows', 'bars', 'green', 'yellow', 'red')}, 'filters:', all_info['filters'])
            check('all: 170 active rows & each has a retention gauge bar', all_info['rows'] == 170 and all_info['bars'] == 170)
            check('all: retention gauge bars colored green for freshly reviewed items (5)', all_info['green'] == 5, all_info)
            check('all: 11 filter chips (incl. ★ 북마크, 제외) with counts', len(all_info['filters']) == 11 and any(f.startswith('제외') for f in all_info['filters']) and all(re.search(r'\d+$', f) for f in all_info['filters']), all_info['filters'])

            page.fill('#allSearch', 'library')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length < 170")
            n_search = page.locator('#allList .srow').count()
            all_contain = page.evaluate("() => Array.from(document.querySelectorAll('#allList .srow .sen')).every(e => e.textContent.toLowerCase().includes('library'))")
            check('all: search filters rows (library) and all matches contain it', 0 < n_search < 170 and all_contain, n_search)
            page.fill('#allSearch', '도서관')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length > 0")
            n_ko = page.locator('#allList .srow').count()
            check('all: Korean search works (도서관)', 0 < n_ko < 170, n_ko)
            page.fill('#allSearch', '')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 170")

            # filter: vuln
            page.click('#allFilters .fchip[data-filter="vuln"]')
            page.wait_for_function("document.querySelector('#allFilters .fchip.is-on').dataset.filter === 'vuln'")
            n_vuln = page.locator('#allList .srow').count()
            check('all: 취약 filter shows only wrongCount≥1 items (#003 graded wrong)', n_vuln == 1 and page.text_content('#allList .srow .sen').startswith('Educational level'), n_vuln)
            page.click('#allFilters .fchip[data-filter="grad"]')
            page.wait_for_selector('#allList .empty-list')
            check('all: 졸업 filter empty state message', '조건에 맞는' in page.text_content('#allList .empty-list'))
            page.click('#allFilters .fchip[data-filter="all"]')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 170")

            # sort: risk (R lowest first)
            page.select_option('#allSort', 'risk')
            page.wait_for_timeout(100)
            risk_vals = page.evaluate("""() => Array.from(document.querySelectorAll('#allList .srow')).map(r => {
              const m = (r.querySelector('.ret-val b').textContent.match(/R (\\d+)%/) || [])[1];
              return m ? parseInt(m, 10) : null;
            })""")
            active_vals = [v for v in risk_vals if v is not None]
            print('  risk sort first R values:', risk_vals[:8])
            check('all: 망각 위험순 sorts studied items by retention ascending, unlearned last',
                  len(active_vals) == 5 and all(active_vals[i] <= active_vals[i + 1] for i in range(len(active_vals) - 1))
                  and all(v is None for v in risk_vals[5:]), risk_vals[:8])
            page.select_option('#allSort', 'id')

            # manual controls: graduate / d1 / reset with two-step confirm
            row4 = '#allList .srow[data-id="4"]'
            page.click(row4 + ' button[data-act="graduate"]')
            page.click(row4 + ' button[data-act="graduate"]')
            st4 = page.evaluate("() => WFDApp.getState().items['4']")
            check('all: manual 졸업 → stage 5, nextDue null, interval ≥ 30', st4['stage'] == 5 and st4['nextDue'] is None and st4['interval'] >= 30, st4)
            page.click(row4 + ' button[data-act="d1"]')
            page.click(row4 + ' button[data-act="d1"]')
            st4 = page.evaluate("() => WFDApp.getState().items['4']")
            check('all: manual D+1 예약 → stage 1, nextDue tomorrow', st4['stage'] == 1 and st4['nextDue'] == today_info['p1'], st4)
            page.click(row4 + ' button[data-act="reset"]')
            page.click(row4 + ' button[data-act="reset"]')
            st4 = page.evaluate("() => WFDApp.getState().items['4']")
            check('all: manual 초기화 → stage 0', st4['stage'] == 0 and st4['stability'] == 0, st4)

            # clicking a row opens single practice
            page.click('#allList .srow[data-id="10"] .sen')
            page.wait_for_selector('#practiceView:not([hidden])')
            check('all: row click opens single practice for #010', page.text_content('#pId') == '#010' and page.text_content('#pIndex') == '1 / 1')
            page.click('#btnBackHome')
            page.wait_for_selector('#homeDashboard:not([hidden])')

            # --- SETTINGS ---
            page.click('#tabSettings')
            page.wait_for_selector('#view-settings:not([hidden])')
            page.click('#setTarget button[data-target="0.85"]')
            page.click('#setNewPerDay button[data-newpd="10"]')
            def set_check(sel, val):
                if page.is_checked(sel) != val:
                    page.locator(f'label.switch:has({sel})').click()
                    page.wait_for_timeout(60)

            set_check('#setSunday', False)
            set_check('#setIgnoreOrder', True)
            page.click('#setSpeed button[data-speed="1.15"]')
            page.click('#setAccent button[data-accent="UK"]')
            page.click('#setTheme button[data-themeopt="dark"]')
            s_set = page.evaluate("""() => ({s: WFDApp.getState().settings, theme: document.documentElement.dataset.theme, onTarget: document.querySelector('#setTarget button.is-on').dataset.target, voice: document.querySelector('#voiceInfo').textContent})""")
            check('settings: target 85%, newPerDay 10, Sunday off, ignoreOrder, speed 1.15, accent UK persist',
                  s_set['s']['targetRetention'] == 0.85 and s_set['s']['newPerDay'] == 10 and s_set['s']['sundayCleanup'] is False
                  and s_set['s']['ignoreOrder'] is True and abs(s_set['s']['ttsSpeed'] - 1.15) < 1e-9 and s_set['s']['ttsAccent'] == 'UK', s_set)
            check('settings: dark theme applied to <html data-theme="dark">', s_set['theme'] == 'dark', s_set['theme'])
            # order-insensitive grading active in practice
            page.click('#setTheme button[data-themeopt="light"]')
            check('settings: light theme toggles back', page.evaluate("() => document.documentElement.dataset.theme") == 'light')
            set_check('#setIgnoreOrder', False)  # uncheck again
            set_check('#setSunday', True)
            page.click('#setTarget button[data-target="0.8"]')
            page.click('#setNewPerDay button[data-newpd="5"]')
            page.click('#setSpeed button[data-speed="1"]')
            page.click('#setAccent button[data-accent="US"]')

            # --- SYNC round trip (separate Firebase path) ---
            page.fill('#syncCodeInput', sync_code)
            page.click('#btnSyncSave')
            page.wait_for_function("document.querySelector('#syncStatusLine').dataset.state === 'ok'", timeout=15000)
            sync_state = page.evaluate("() => ({chip: document.querySelector('#headerSyncChip').dataset.state, text: document.querySelector('#headerSyncText').textContent, path: document.querySelector('#syncPath').textContent, msg: document.querySelector('#syncMsg').textContent, url: location.href})")
            check('sync: connects to separate sync/wfd168_<code> path and shows connected state',
                  sync_state['chip'] == 'ok' and sync_code in sync_state['text'] and ('sync/wfd168_' + sync_code) in sync_state['path'], sync_state)
            check('sync: URL carries ?sync=<code>', ('sync=' + sync_code) in sync_state['url'], sync_state['url'])
            check('sync: requests only hit /sync/wfd168_ path (never /sync/mh298)',
                  any(('wfd168_' + sync_code) in u for u in reqs) and not any('/sync/mh298' in u for u in reqs))
            remote = fb_get(sync_code)
            def items_dict(items):
                if isinstance(items, list):
                    return {str(i): v for i, v in enumerate(items) if v}
                return items or {}

            local_sync = page.evaluate("() => ({item1: WFDApp.getState().items['1'], keys: Object.keys(WFDApp.getState().items).length, settings: WFDApp.getState().settings})")
            print('  local before remote check:', local_sync['item1']['stage'], 'keys', local_sync['keys'], 'newPerDay', local_sync['settings'].get('newPerDay'))
            remote_items = items_dict(remote.get('items') if isinstance(remote, dict) else None)
            print('  remote items type:', type(remote.get('items')).__name__ if isinstance(remote, dict) else None, 'ids:', sorted(remote_items.keys(), key=lambda x: int(x))[:8])
            check('sync: server payload has items & settings at sync/wfd168_<code>',
                  isinstance(remote, dict) and remote.get('app') == 'wfd168' and '1' in remote_items and remote_items['1']['stage'] == 2
                  and remote.get('settings', {}).get('newPerDay') == 5,
                  {'item1': remote_items.get('1'), 'settings': remote.get('settings') if isinstance(remote, dict) else remote, 'keys': list(remote_items.keys())[:5]})

            # cross-device pull in a fresh context
            ctx2 = browser.new_context(viewport={'width': 390, 'height': 844})
            page2 = ctx2.new_page()
            errors2 = []
            attach_errors(page2, errors2)
            page2.goto(BASE + '?sync=' + sync_code)
            try:
                page2.wait_for_function("document.querySelector('#progStartText').textContent.indexOf('4 / 170') === 0", timeout=15000)
            except Exception:
                print('  DEBUG page2 errors:', errors2)
                print('  DEBUG page2 state:', page2.evaluate("() => ({prog: document.querySelector('#progStartText').textContent, keys: Object.keys(WFDApp.getState().items).length, stages: Object.fromEntries(Object.entries(WFDApp.getState().items).map(([k,v]) => [k, v.stage])), syncCode: localStorage.getItem('wfd168_sync_code'), chip: document.querySelector('#headerSyncChip').dataset.state, msg: document.querySelector('#syncMsg').textContent, ls: localStorage.getItem('wfd168_state_v2').slice(0, 200)})"))
                raise
            pulled = page2.evaluate("() => ({prog: document.querySelector('#progStartText').textContent, rec: WFDApp.getState().items['1'], chip: document.querySelector('#headerSyncChip').dataset.state, url: location.href})")
            check('sync: second device with ?sync= pulls merged state (progress 4/170, item#1 stage 2, connected)',
                  pulled['prog'] == '4 / 170' and pulled['rec']['stage'] == 2 and pulled['chip'] == 'ok' and ('sync=' + sync_code) in pulled['url'], pulled)
            check('sync: console errors == 0 on second device', len(errors2) == 0, errors2)
            ctx2.close()

            # --- export / import JSON ---
            page.click('#tabSettings')
            with page.expect_download() as dl:
                page.click('#btnExport')
            dl_obj = dl.value
            fname = dl_obj.suggested_filename
            tmp_path = os.path.join(DOWNLOAD_DIR, '_test_exported.json')
            dl_obj.save_as(tmp_path)
            exported = json.load(open(tmp_path, encoding='utf-8'))
            check('backup: JSON export downloads wfd168-backup-*.json with 173-id item map & settings',
                  fname.startswith('wfd168-backup-') and fname.endswith('.json') and exported.get('app') == 'wfd168' and exported['items']['1']['stage'] == 2, fname)
            now_ms = int(time.time() * 1000) + 500000
            exported['items']['50'] = {'stage': 2, 'stability': 10.35, 'ease': 2.3, 'reps': 2, 'wrongCount': 0, 'lastReviewedAt': now_ms, 'nextDue': today_info['p3'], 'interval': 2, 'firstAt': now_ms, 'lastAt': now_ms, 'lastResult': 'good', 'updatedAt': now_ms}
            imp_path = os.path.join(DOWNLOAD_DIR, '_test_import.json')
            json.dump(exported, open(imp_path, 'w', encoding='utf-8'), ensure_ascii=False)
            page.set_input_files('#importFile', imp_path)
            page.wait_for_function("document.querySelector('#importMsg').textContent.indexOf('불러오기 완료') === 0")
            check('backup: JSON import merges newer record (#50 added)', page.evaluate("() => WFDApp.getState().items['50'].stage") == 2 and '불러오기 완료' in page.text_content('#importMsg'))

            # --- full reset (two-step confirm) ---
            page.click('#btnReset')
            check('reset: first click arms the button (no wipe yet)', 'is-armed' in page.get_attribute('#btnReset', 'class') and page.evaluate("() => WFDApp.getState().items['1'].stage") == 2)
            page.click('#btnReset')
            page.wait_for_function("document.querySelector('#resetMsg').textContent.indexOf('초기화했어요') >= 0")
            rst = page.evaluate("() => ({s1: WFDApp.getState().items['1'].stage, s50: WFDApp.getState().items['50'].stage, set: WFDApp.getState().settings.targetRetention, prog: document.querySelector('#progStartText').textContent})")
            check('reset: second click wipes all progress (stage 0) while settings & sync code stay', rst['s1'] == 0 and rst['s50'] == 0 and rst['set'] == 0.8 and rst['prog'] == '0 / 170', rst)
            page.wait_for_timeout(1200)  # let reset push to server
            remote_after = fb_get(sync_code)
            remote_after_items = items_dict(remote_after.get('items'))
            check('reset: tombstone pushed to server (item#1 stage 0)', remote_after_items.get('1', {}).get('stage') == 0, remote_after_items.get('1'))

            check('console errors == 0 (desktop flow)', len(errors) == 0, errors)
            ctx.close()

            # ============================================================
            # 2B) V2 FEATURES: copy-typing, shadowing, chunking, bookmark
            # ============================================================
            print('\n=== 2B. V2 FEATURES (desktop) ===')
            ctx = browser.new_context(viewport={'width': 1280, 'height': 900})
            ctx.add_init_script(TTS_STUB)
            page = ctx.new_page()
            errors = []
            attach_errors(page, errors)
            page.goto(BASE)
            page.wait_for_selector('#homeDashboard')
            page.evaluate('localStorage.clear()')
            page.reload()
            page.wait_for_selector('#homeDashboard')
            check('v2 home: bookmark count shown as 0', page.text_content('#homeBookmarkCount') == '★ 북마크 0문장', page.text_content('#homeBookmarkCount'))

            page.click('#btnStartSession')
            page.wait_for_selector('#practiceView:not([hidden])')
            check('v2 practice: bookmark button defaults to + 북마크', page.text_content('#btnBookmark') == '+ 북마크', page.text_content('#btnBookmark'))
            page.click('#btnBookmark')
            bm1 = page.evaluate("() => ({on: WFDApp.getState().items['1'].bookmarked, upd: WFDApp.getState().items['1'].updatedAt, btn: document.querySelector('#btnBookmark').textContent, count: document.querySelector('#homeBookmarkCount').textContent})")
            check('v2 bookmark: + 북마크 → ★ 북마크됨, state.items[1].bookmarked=true + updatedAt, home count 1',
                  bm1['on'] is True and bm1['upd'] > 0 and bm1['btn'] == '★ 북마크됨' and bm1['count'] == '★ 북마크 1문장', bm1)

            # shortcut regression: Ctrl+R and Option(Alt)+R both replay
            page.keyboard.press('Control+r'); page.wait_for_timeout(120)
            c1 = page.evaluate('() => WFDApp.getSession().playCount')
            page.keyboard.press('Alt+r'); page.wait_for_timeout(120)
            c2 = page.evaluate('() => WFDApp.getSession().playCount')
            check('v2 shortcut regression: Ctrl+R and Option(Alt)+R both replay (1 → 2)', c1 == 1 and c2 == 2, (c1, c2))

            S1 = page.evaluate('() => WFD_DATA[0].en')
            S1_KO = page.evaluate('() => WFD_DATA[0].ko')
            page.fill('#answerInput', 'A good structure useful')
            page.press('#answerInput', 'Enter')
            page.wait_for_selector('#resultCard:not([hidden])')
            page.wait_for_timeout(80)
            r0 = page.evaluate("""() => {
              const c = document.querySelector('#resultCard');
              const cp = c.querySelector('#copyPanel');
              return {
                resId: c.querySelector('#resId').textContent,
                bm: c.querySelector('#btnBookmarkRes').textContent,
                pct: c.querySelector('.score-ring span').textContent,
                copyHidden: cp.hidden,
                badge: c.querySelector('#copyBadge').textContent,
                sent: c.querySelector('#ansSentence').textContent,
                ko: c.querySelector('#ansKo').textContent,
                toggleTxt: c.querySelector('#btnCopyToggle').textContent,
                shadowTxt: c.querySelector('#btnShadow').textContent,
                redoTxt: c.querySelector('#btnRedo').textContent,
                chunkChecked: c.querySelector('#chunkToggle').checked,
                overflow: document.documentElement.scrollWidth - window.innerWidth
              };
            }""")
            check('v2 result: shows #001 / 170 + ★ 북마크됨 + 정답/해석', r0['resId'] == '#001 / 170' and r0['bm'] == '★ 북마크됨' and r0['sent'] == S1 and r0['ko'] == S1_KO, r0)
            check('v2 copy: panel auto-opens on a wrong answer (<100%) with 2회 badge', r0['pct'] == '40%' and r0['copyHidden'] is False and r0['badge'] == '암기 완료까지 2회 남음' and '따라 치기 닫기' in r0['toggleTxt'], r0)
            check('v2 result: 쉐도잉 / 끊어 읽기 / 다시 도전 controls present, no overflow', r0['shadowTxt'] == '🔁 쉐도잉' and '다시 도전' in r0['redoTxt'] and r0['chunkChecked'] is False and r0['overflow'] <= 1, r0)

            # --- real-time per-char highlight ---
            L1 = len(S1)
            page.fill('#copyInput', S1[:12])
            h1 = page.evaluate("""() => { const el = document.querySelector('#copyRef'); return {ok: el.querySelectorAll('.cc.ok').length, bad: el.querySelectorAll('.cc.bad').length, todo: el.querySelectorAll('.cc.todo').length, text: el.textContent}; }""")
            check('v2 copy: typing 12 correct chars → 12 green (ok), 0 red, rest gray; text matches sentence',
                  h1['ok'] == 12 and h1['bad'] == 0 and h1['todo'] == L1 - 12 and h1['text'] == S1, h1)
            page.fill('#copyInput', S1[:11] + 'X')
            h2 = page.evaluate("""() => { const el = document.querySelector('#copyRef'); return {ok: el.querySelectorAll('.cc.ok').length, bad: el.querySelectorAll('.cc.bad').length, todo: el.querySelectorAll('.cc.todo').length, cnt: WFDApp.getState().items['1'].copyPracticeCount, done: document.querySelector('#copyStatus').textContent}; }""")
            check('v2 copy: typo char highlighted red (11 ok / 1 bad), not counted as complete',
                  h2['ok'] == 11 and h2['bad'] == 1 and h2['cnt'] == 0 and '완료' not in h2['done'], h2)

            # exact typing → completion feedback + count (SRS untouched, next still allowed)
            page.fill('#copyInput', S1)
            page.wait_for_function("document.querySelector('#copyStatus').textContent.indexOf('따라 치기 완료') >= 0")
            h3 = page.evaluate("""() => ({status: document.querySelector('#copyStatus').textContent, badge: document.querySelector('#copyBadge').textContent, cnt: WFDApp.getState().items['1'].copyPracticeCount, ok: document.querySelectorAll('#copyRef .cc.ok').length, bad: document.querySelectorAll('#copyRef .cc.bad').length, stage: WFDApp.getState().items['1'].stage, stab: WFDApp.getState().items['1'].stability, nextDisabled: document.querySelector('#btnNext').disabled, bm: WFDApp.getState().items['1'].bookmarked})""")
            check('v2 copy: exact typing → ✅ 따라 치기 완료! + count 1 + 1회 남음 badge, SRS untouched, next allowed',
                  '✅ 따라 치기 완료!' in h3['status'] and '1회 완료' in h3['status'] and '암기 완료까지 1회 남음' in h3['badge'] and h3['cnt'] == 1
                  and h3['ok'] == L1 and h3['bad'] == 0 and h3['stage'] == 1 and h3['stab'] == 4.5 and h3['nextDisabled'] is False and h3['bm'] is True, h3)

            # clear & retype → second completion → 암기 완료
            page.click('#btnCopyClear')
            h4a = page.evaluate("""() => ({val: document.querySelector('#copyInput').value, todo: document.querySelectorAll('#copyRef .cc.todo').length, cnt: WFDApp.getState().items['1'].copyPracticeCount})""")
            check('v2 copy: 다시 치기 clears input and highlight (count kept)', h4a['val'] == '' and h4a['todo'] == L1 and h4a['cnt'] == 1, h4a)
            page.fill('#copyInput', S1)
            page.wait_for_function("document.querySelector('#copyStatus').textContent.indexOf('2회 완료') >= 0")
            h4 = page.evaluate("""() => ({status: document.querySelector('#copyStatus').textContent, badge: document.querySelector('#copyBadge').textContent, cnt: WFDApp.getState().items['1'].copyPracticeCount})""")
            check('v2 copy: second completion → count 2, 🎓 암기 완료 badge', h4['cnt'] == 2 and '2회 완료' in h4['status'] and '암기 완료' in h4['badge'], h4)

            # toggle close/open from button
            page.click('#btnCopyToggle')
            check('v2 copy: toggle button closes panel', page.is_hidden('#copyPanel') and '키보드로 따라 쳐보세요' in page.text_content('#btnCopyToggle'))
            page.click('#btnCopyToggle')
            page.wait_for_selector('#copyPanel:not([hidden])')
            check('v2 copy: toggle button re-opens panel with previous text intact', page.input_value('#copyInput') == S1)

            # --- 끊어 읽기 toggle ---
            page.click('label.chunk-toggle')
            page.wait_for_timeout(60)
            ch1 = page.evaluate("""() => ({txt: document.querySelector('#ansSentence').textContent, chunked: document.querySelector('#ansSentence').dataset.chunked, ls: localStorage.getItem('wfd168_chunk_mode'), on: WFDApp.isChunkOn(), expect: WFDLogic.chunkSentenceText(WFD_DATA[0].en), seps: document.querySelectorAll('#ansSentence .chunk-sep').length})""")
            check('v2 chunk: ON → answer shows " / " chunks (matches logic.chunkSentenceText), saved to localStorage',
                  ch1['on'] is True and ch1['chunked'] == '1' and ch1['ls'] == '1' and ' / ' in ch1['txt'] and ch1['txt'] == ch1['expect'] and ch1['seps'] >= 1, ch1)
            page.click('label.chunk-toggle')
            page.wait_for_timeout(60)
            ch2 = page.evaluate("""() => ({txt: document.querySelector('#ansSentence').textContent, chunked: document.querySelector('#ansSentence').dataset.chunked, ls: localStorage.getItem('wfd168_chunk_mode'), on: WFDApp.isChunkOn()})""")
            check('v2 chunk: OFF → original sentence, no separator, flag cleared', ch2['on'] is False and ch2['chunked'] == '0' and ch2['ls'] == '0' and ch2['txt'] == S1 and ' / ' not in ch2['txt'], ch2)
            page.click('label.chunk-toggle')  # leave ON to test carry-over to next sentence
            page.wait_for_timeout(60)

            # --- 쉐도잉 toggle ---
            page.click('#btnShadow')
            page.wait_for_timeout(60)
            sh1 = page.evaluate("() => ({btn: document.querySelector('#btnShadow').textContent, on: WFDApp.getShadow().on, phase: WFDApp.getShadow().phase, status: document.querySelector('#shadowStatus').textContent, hidden: document.querySelector('#shadowStatus').hidden})")
            check('v2 shadow: ON → button becomes ■ 쉐도잉 중지 with playing status',
                  sh1['on'] is True and sh1['btn'] == '■ 쉐도잉 중지' and sh1['hidden'] is False and ('재생 중' in sh1['status'] or '따라 말하기' in sh1['status']), sh1)
            page.wait_for_function("WFDApp.getShadow().phase === 'pause'", timeout=3000)
            sh2 = page.evaluate("() => ({phase: WFDApp.getShadow().phase, hasTimer: WFDApp.getShadow().hasTimer, status: document.querySelector('#shadowStatus').textContent, on: WFDApp.getShadow().on})")
            check('v2 shadow: after utterance ends → pause phase with 3s follow-along timer scheduled',
                  sh2['on'] is True and sh2['phase'] == 'pause' and sh2['hasTimer'] is True and '따라 말하기' in sh2['status'], sh2)
            page.click('#btnShadow')
            sh3 = page.evaluate("() => ({btn: document.querySelector('#btnShadow').textContent, on: WFDApp.getShadow().on, hasTimer: WFDApp.getShadow().hasTimer, hidden: document.querySelector('#shadowStatus').hidden})")
            check('v2 shadow: OFF → button back to 🔁 쉐도잉, timer cleared, status hidden',
                  sh3['on'] is False and sh3['hasTimer'] is False and sh3['btn'] == '🔁 쉐도잉' and sh3['hidden'] is True, sh3)

            # shadow ON then move to next sentence → cleanly stopped
            page.click('#btnShadow')
            page.wait_for_timeout(60)
            page.click('#btnNext')
            page.wait_for_function("document.querySelector('#pId').textContent === '#002'")
            page.wait_for_timeout(60)
            sh4 = page.evaluate("() => ({on: WFDApp.getShadow().on, hasTimer: WFDApp.getShadow().hasTimer, resHidden: document.querySelector('#resultCard').hidden})")
            check('v2 shadow: moving to next sentence stops shadowing and clears timers', sh4['on'] is False and sh4['hasTimer'] is False and sh4['resHidden'] is True, sh4)

            # grade #002 wrong → re-rendered result keeps chunk ON, copy auto-opens
            page.fill('#answerInput', 'A group meeting')
            page.press('#answerInput', 'Enter')
            page.wait_for_selector('#resultCard:not([hidden])')
            page.wait_for_timeout(60)
            r2 = page.evaluate("""() => ({on: WFDApp.isChunkOn(), checked: document.querySelector('#chunkToggle').checked, txt: document.querySelector('#ansSentence').textContent, expect: WFDLogic.chunkSentenceText(WFD_DATA[1].en), copyHidden: document.querySelector('#copyPanel').hidden, resId: document.querySelector('#resId').textContent, bm: document.querySelector('#btnBookmarkRes').textContent})""")
            check('v2 carry-over: next sentence keeps 끊어 읽기 ON (chunked) + copy auto-opens; bookmark shows + 북마크',
                  r2['on'] is True and r2['checked'] is True and r2['txt'] == r2['expect'] and ' / ' in r2['txt'] and r2['copyHidden'] is False and r2['resId'] == '#002 / 170' and r2['bm'] == '+ 북마크', r2)

            # bookmark from result → all-170 ★ 북마크 filter
            page.click('#btnBookmarkRes')
            bm2 = page.evaluate("() => ({on: WFDApp.getState().items['2'].bookmarked, btn: document.querySelector('#btnBookmarkRes').textContent})")
            check('v2 bookmark: result-screen + 북마크 toggles to ★ 북마크됨 (state.items[2])', bm2['on'] is True and bm2['btn'] == '★ 북마크됨', bm2)

            # redo (다시 도전) restores SRS record but keeps the bookmark
            page.click('#btnRedo')
            page.wait_for_selector('#resultCard', state='hidden')
            rd = page.evaluate("() => ({stage: WFDApp.getState().items['2'].stage, bm: WFDApp.getState().items['2'].bookmarked, btn: document.querySelector('#btnBookmark').textContent})")
            check('v2 redo (다시 도전): restores pre-attempt SRS (stage 0) but keeps bookmark', rd['stage'] == 0 and rd['bm'] is True and rd['btn'] == '★ 북마크됨', rd)
            page.click('#btnBackHome')
            page.wait_for_selector('#homeDashboard:not([hidden])')
            home_bm = page.text_content('#homeBookmarkCount')
            check('v2 home: bookmark count reflects 2 bookmarked sentences', home_bm == '★ 북마크 2문장', home_bm)

            # all 170 tab: filter chip + per-row star buttons
            page.click('#tabAll')
            page.wait_for_selector('#view-all:not([hidden])')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 170")
            flt = page.evaluate("() => ({chips: Array.from(document.querySelectorAll('#allFilters .fchip')).map(b => b.textContent), stars: document.querySelectorAll('#allList .srow .bm-star').length, onStars: document.querySelectorAll('#allList .srow .bm-star.is-on').length})")
            check('v2 all: 11 filter chips incl. ★ 북마크 + star toggle on every active row (2 active)',
                  len(flt['chips']) == 11 and any('북마크' in c for c in flt['chips']) and flt['stars'] == 170 and flt['onStars'] == 2, flt)
            page.click('#allFilters .fchip[data-filter="bookmark"]')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 2")
            bmrow = page.evaluate("() => Array.from(document.querySelectorAll('#allList .srow')).map(r => r.dataset.id)")
            check('v2 all: ★ 북마크 filter shows only bookmarked #001 and #002', bmrow == ['1', '2'], bmrow)
            page.click('#allList .srow[data-id="1"] button[data-act="bookmark"]')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 1")
            bm3 = page.evaluate("() => ({ids: Array.from(document.querySelectorAll('#allList .srow')).map(r => r.dataset.id), on1: WFDApp.getState().items['1'].bookmarked, count: document.querySelector('#homeBookmarkCount').textContent})")
            check('v2 all: one-click star removes #001 from ★ 북마크 filter (state false, count 1)', bm3['ids'] == ['2'] and bm3['on1'] is False and bm3['count'] == '★ 북마크 1문장', bm3)
            page.click('#allFilters .fchip[data-filter="all"]')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 170")
            page.click('#allList .srow[data-id="10"] button[data-act="bookmark"]')
            page.wait_for_timeout(80)
            bm4 = page.evaluate("() => ({on10: WFDApp.getState().items['10'].bookmarked, starred: document.querySelector('#allList .srow[data-id=\"10\"] .bm-star').classList.contains('is-on'), stayed: document.querySelectorAll('#allList .srow').length})")
            check('v2 all: one-click star adds #010 bookmark without leaving 전체 list', bm4['on10'] is True and bm4['starred'] is True and bm4['stayed'] == 170, bm4)

            # persistence after reload
            page.reload()
            page.wait_for_selector('#homeDashboard')
            page.wait_for_function("document.querySelector('#homeBookmarkCount').textContent === '★ 북마크 2문장'", timeout=5000)
            pr = page.evaluate("() => ({count: document.querySelector('#homeBookmarkCount').textContent, b2: WFDApp.getState().items['2'].bookmarked, b10: WFDApp.getState().items['10'].bookmarked, b1: WFDApp.getState().items['1'].bookmarked, chunk: WFDApp.isChunkOn(), ls: localStorage.getItem('wfd168_chunk_mode')})")
            check('v2 persist: bookmarks (#002, #010) and 끊어 읽기 flag survive reload (localStorage)',
                  pr['count'] == '★ 북마크 2문장' and pr['b2'] is True and pr['b10'] is True and pr['b1'] is False and pr['chunk'] is True and pr['ls'] == '1', pr)
            check('v2 console errors == 0 (new features)', len(errors) == 0, errors)
            ctx.close()

            # ============================================================
            # 3) SCREENSHOTS with seeded realistic progress
            # ============================================================
            print('\n=== 3. SCREENSHOTS (seeded state) ===')
            SEED_JS = r"""() => {
              const L = window.WFDLogic;
              const st = L.emptyState(173);
              const EX = {165: true, 167: true, 168: true};
              st.settings = L.mergeSettings({newPerDay: 5, targetRetention: 0.8, sundayCleanup: true, ttsSpeed: 1.0, ttsAccent: 'US', theme: 'light'});
              const DAY = 86400000, now = Date.now();
              const todayKey0 = L.kstDateKey(now);
              // Anchor the 18 simulated days at 11:00 KST ending 3 days ago, so the seed is deterministic at any time of day
              const start = Date.parse(todayKey0 + 'T11:00:00+09:00') - 20 * DAY;
              const outcomes = ['good','good','good','easy','good','hard','good','good','again','easy','good','good','easy','good','hard','good'];
              let k = 0;
              // simulate until 2 days ago so some reviews are overdue today (retention fell below target → yellow/red gauges, risk badge > 0)
              for (let d = 0; d < 18; d++) {
                const ms = start + d * DAY;
                const today = L.kstDateKey(ms);
                const q = L.buildQueue(st, today, ms, st.settings, EX);
                q.ids.slice(0, 12).forEach(id => {
                  const o = outcomes[(k++) % outcomes.length];
                  st.items[id] = L.applyOutcome(L.recFor(st, id), o, {nowMs: ms, targetRetention: st.settings.targetRetention, todayKey: today});
                });
              }
              // today: review 2 new sentences an hour ago (so 오늘 완료 shows 2) while leaving due reviews for the session
              {
                const todayKey = L.kstDateKey(now);
                const qNow = L.buildQueue(st, todayKey, now - 3600000, st.settings, EX);
                qNow.ids.slice(-2).forEach(id => {
                  st.items[id] = L.applyOutcome(L.recFor(st, id), 'good', {nowMs: now - 3600000, targetRetention: st.settings.targetRetention, todayKey: todayKey});
                });
              }
              st.settingsUpdatedAt = 1;
              localStorage.setItem('wfd168_state_v2', JSON.stringify(st));
              localStorage.removeItem('wfd168_sync_code');
              return Object.keys(st.items).length;
            }"""

            ctx = browser.new_context(viewport={'width': 1280, 'height': 950})
            ctx.add_init_script(TTS_STUB)
            page = ctx.new_page()
            errors = []
            attach_errors(page, errors)
            page.goto(BASE)
            page.wait_for_selector('#homeDashboard')
            seeded_n = page.evaluate(SEED_JS)
            page.reload()
            page.wait_for_function("document.querySelector('#progStartText').textContent.indexOf('/ 170') > 0 && document.querySelector('#progStartText').textContent.indexOf('0 / 170') < 0")
            seed_summary = page.evaluate("""() => ({
              prog: document.querySelector('#progStartText').textContent,
              grad: document.querySelector('#progGradText').textContent,
              vuln: document.querySelector('#progVulnText').textContent,
              avg: document.querySelector('#avgRetention').textContent,
              risk: document.querySelector('#riskBadge').textContent,
              statNew: document.querySelector('#statNew').textContent, statDone: document.querySelector('#statDone').textContent,
              btn: document.querySelector('#btnStartSession').textContent,
              curveLines: document.querySelectorAll('#homeCurve .cv-line').length,
              explain: document.querySelector('#curveExplain').textContent,
              overflow: document.documentElement.scrollWidth - window.innerWidth
            })""")
            print('  seeded summary:', seed_summary)
            check('seed: dashboard shows avg retention %, at-risk badge (>0), progress, curve & no horizontal overflow',
                  '%' in seed_summary['avg'] and '망각 위험' in seed_summary['risk'] and '망각 위험 0문장' not in seed_summary['risk']
                  and seed_summary['curveLines'] == 2 and seed_summary['overflow'] <= 1, seed_summary)
            page.screenshot(path=os.path.join(DOWNLOAD_DIR, 'wfd-168-desktop.png'), full_page=True)
            check('screenshot: wfd-168-desktop.png saved', os.path.exists(os.path.join(DOWNLOAD_DIR, 'wfd-168-desktop.png')))

            # result screenshot: practice a sentence with a couple of mistakes
            page.click('#btnStartSession')
            page.wait_for_selector('#practiceView:not([hidden])')
            page.click('#btnPlay')
            page.wait_for_timeout(200)
            cur_id = int(page.text_content('#pId').replace('#', ''))
            cur_en = page.evaluate(f'() => WFD_DATA.find(x => x.id === {cur_id}).en')
            words = cur_en.split(' ')
            # make an answer with 1 typo + 1 missing word so result shows green/red/typed highlights
            bad = []
            for i, w in enumerate(words):
                if i == 2:
                    bad.append(w[:max(2, len(w) - 3)] + 'x')   # typo
                elif i == len(words) - 2:
                    continue                                     # missing word
                else:
                    bad.append(w)
            page.fill('#answerInput', ' '.join(bad))
            page.press('#answerInput', 'Enter')
            page.wait_for_selector('#resultCard:not([hidden])')
            page.wait_for_timeout(150)
            res_info = page.evaluate("""() => {
              const c = document.querySelector('#resultCard');
              return {
                pct: c.querySelector('.score-ring span').textContent,
                words: c.querySelectorAll('.w.correct').length + '/' + c.querySelectorAll('.w.wrong').length,
                curves: c.querySelectorAll('.cv-line').length,
                dot: c.querySelectorAll('.cv-dot').length,
                outcomeBtns: c.querySelectorAll('.outcome-btn').length,
                rectCurve: (() => { const r = c.querySelector('.curve-wrap').getBoundingClientRect(); return {w: r.width, h: r.height}; })(),
                overflow: document.documentElement.scrollWidth - window.innerWidth
              };
            }""")
            print('  result screenshot state:', res_info)
            check('result: curve graph visibly sized, 4 outcome buttons, word highlights present',
                  res_info['curves'] == 2 and res_info['dot'] >= 1 and res_info['outcomeBtns'] == 4 and res_info['rectCurve']['w'] > 200 and res_info['rectCurve']['h'] > 100, res_info)

            # v2: show bookmark + shadowing + chunking + copy-typing in one screenshot
            page.click('#btnBookmarkRes')
            page.click('label.chunk-toggle')
            page.wait_for_timeout(60)
            page.click('#btnShadow')
            typed = cur_en[:max(10, int(len(cur_en) * 0.55))]
            typed = typed[:-1] + 'x'   # one typo → red highlight, rest gray
            page.fill('#copyInput', typed)
            page.wait_for_function("!document.querySelector('#toast').classList.contains('is-show')", timeout=4000)
            page.wait_for_timeout(150)
            v2_info = page.evaluate("""() => {
              const c = document.querySelector('#resultCard');
              return {bm: c.querySelector('#btnBookmarkRes').textContent, shadow: c.querySelector('#btnShadow').textContent, shadowStatus: c.querySelector('#shadowStatus').textContent, chunked: c.querySelector('#ansSentence').dataset.chunked, sent: c.querySelector('#ansSentence').textContent, copyHidden: c.querySelector('#copyPanel').hidden, ok: c.querySelectorAll('#copyRef .cc.ok').length, bad: c.querySelectorAll('#copyRef .cc.bad').length, todo: c.querySelectorAll('#copyRef .cc.todo').length, overflow: document.documentElement.scrollWidth - window.innerWidth};
            }""")
            print('  v2 result state:', v2_info)
            check('result-v2: bookmark/shadow/chunk/copy visible together with highlights and no overflow',
                  v2_info['bm'] == '★ 북마크됨' and '쉐도잉 중지' in v2_info['shadow'] and v2_info['chunked'] == '1' and ' / ' in v2_info['sent']
                  and v2_info['copyHidden'] is False and v2_info['ok'] > 0 and v2_info['bad'] == 1 and v2_info['todo'] > 0 and v2_info['overflow'] <= 1, v2_info)
            page.screenshot(path=os.path.join(DOWNLOAD_DIR, 'wfd-168-result.png'), full_page=True)
            page.screenshot(path=os.path.join(DOWNLOAD_DIR, 'wfd-168-result-v2.png'), full_page=True)
            check('screenshot: wfd-168-result.png & wfd-168-result-v2.png saved',
                  os.path.exists(os.path.join(DOWNLOAD_DIR, 'wfd-168-result.png')) and os.path.exists(os.path.join(DOWNLOAD_DIR, 'wfd-168-result-v2.png')))
            page.click('#btnShadow')          # stop shadowing loop
            page.click('label.chunk-toggle')  # back to plain sentence

            # all-tab screenshot (extra evidence, optional)
            page.click('#tabAll')
            page.wait_for_selector('#view-all:not([hidden])')
            page.wait_for_timeout(100)
            gauge = page.evaluate("""() => ({
              green: document.querySelectorAll('#allList .ret-bar i.green').length,
              yellow: document.querySelectorAll('#allList .ret-bar i.yellow').length,
              red: document.querySelectorAll('#allList .ret-bar i.red').length,
              gray: document.querySelectorAll('#allList .ret-bar i:not(.green):not(.yellow):not(.red)').length,
              first: Array.from(document.querySelectorAll('#allList .srow')).slice(0, 3).map(r => r.querySelector('.ret-val').textContent)
            })""")
            print('  seeded all-tab gauges:', gauge)
            check('seed: sentence cards show green/yellow/red retention gauge bars + S values', gauge['green'] >= 1 and gauge['yellow'] >= 1 and gauge['red'] >= 1 and all('S ' in s for s in gauge['first']), gauge)
            page.select_option('#allSort', 'risk')
            page.wait_for_timeout(100)
            risk_seed = page.evaluate("""() => Array.from(document.querySelectorAll('#allList .srow')).map(r => {
              const m = (r.querySelector('.ret-val b').textContent.match(/R (\\d+)%/) || [])[1];
              return m ? parseInt(m, 10) : null;
            }).filter(v => v !== null)""")
            print('  seeded risk-sort lowest 10 R%:', risk_seed[:10])
            check('seed: 망각 위험순 puts the lowest retention (red) sentence first',
                  len(risk_seed) > 20 and risk_seed[0] <= 70 and risk_seed[0] == min(risk_seed)
                  and all(risk_seed[i] <= risk_seed[i + 1] for i in range(min(30, len(risk_seed) - 1))), risk_seed[:10])
            page.select_option('#allSort', 'id')
            page.wait_for_timeout(80)
            page.screenshot(path=os.path.join(DOWNLOAD_DIR, 'wfd-168-all.png'), full_page=False)
            check('console errors == 0 (screenshot context)', len(errors) == 0, errors)
            ctx.close()

            # ============================================================
            # 4) MOBILE
            # ============================================================
            print('\n=== 4. MOBILE 390x844 ===')
            ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
            ctx.add_init_script(TTS_STUB)
            page = ctx.new_page()
            errors = []
            attach_errors(page, errors)
            page.goto(BASE)
            page.wait_for_selector('#homeDashboard')
            page.evaluate('localStorage.clear()')
            page.reload()
            page.wait_for_selector('#homeDashboard')
            m_home = page.evaluate("""() => ({
              overflow: document.documentElement.scrollWidth - window.innerWidth,
              chips: getComputedStyle(document.querySelector('.stat-chips')).gridTemplateColumns.split(' ').length,
              btnW: document.querySelector('#btnStartSession').getBoundingClientRect().width,
              curveW: document.querySelector('#homeCurve svg').getBoundingClientRect().width,
              tabs: document.querySelectorAll('.tabs .tab').length
            })""")
            check('mobile: home no horizontal overflow, 3-col chips, curve scales to width',
                  m_home['overflow'] <= 1 and m_home['chips'] == 3 and m_home['curveW'] <= 390 and m_home['tabs'] == 3, m_home)
            page.click('#btnStartSession')
            page.wait_for_selector('#practiceView:not([hidden])')
            page.click('#btnPlay')
            page.wait_for_timeout(200)
            page.fill('#answerInput', 'A good architectural structure')
            m_prac = page.evaluate("""() => ({
              overflow: document.documentElement.scrollWidth - window.innerWidth,
              inputW: document.querySelector('#answerInput').getBoundingClientRect().width,
              playVisible: document.querySelector('#btnPlay').getBoundingClientRect().width > 80,
              segBtns: document.querySelectorAll('#pSpeedSeg button').length
            })""")
            check('mobile: practice screen fits 390px width (no overflow)', m_prac['overflow'] <= 1 and m_prac['inputW'] <= 370 and m_prac['playVisible'], m_prac)
            page.screenshot(path=os.path.join(DOWNLOAD_DIR, 'wfd-168-mobile.png'), full_page=True)
            check('screenshot: wfd-168-mobile.png saved', os.path.exists(os.path.join(DOWNLOAD_DIR, 'wfd-168-mobile.png')))

            # grade on mobile → result overflow check
            page.fill('#answerInput', page.evaluate('() => WFD_DATA[0].en'))
            page.press('#answerInput', 'Enter')
            page.wait_for_selector('#resultCard:not([hidden])')
            page.wait_for_timeout(150)
            m_res = page.evaluate("""() => ({
              overflow: document.documentElement.scrollWidth - window.innerWidth,
              outcomeCols: getComputedStyle(document.querySelector('.outcome-grid')).gridTemplateColumns.split(' ').length,
              curveW: document.querySelector('#resultCard .curve-wrap svg').getBoundingClientRect().width,
              quickBtn: !!document.querySelector('#btnQuickFix')
            })""")
            print('  mobile result:', m_res)
            check('mobile: result view fits width, 2-col outcome grid, curve scales',
                  m_res['overflow'] <= 1 and m_res['outcomeCols'] == 2 and m_res['curveW'] <= 390, m_res)
            page.screenshot(path=os.path.join(DOWNLOAD_DIR, 'wfd-168-mobile-result.png'), full_page=True)

            # mobile: new v2 controls (copy panel, chunking) fit 390px
            page.click('#btnCopyToggle')
            page.wait_for_selector('#copyPanel:not([hidden])')
            page.click('label.chunk-toggle')
            page.wait_for_timeout(60)
            m_v2 = page.evaluate("""() => ({overflow: document.documentElement.scrollWidth - window.innerWidth, chunked: document.querySelector('#ansSentence').dataset.chunked, todo: document.querySelectorAll('#copyRef .cc.todo').length, ok: document.querySelectorAll('#copyRef .cc.ok').length, inputW: document.querySelector('#copyInput').getBoundingClientRect().width})""")
            check('mobile: copy panel + chunking fit 390px width, per-char spans render', m_v2['overflow'] <= 1 and m_v2['chunked'] == '1' and m_v2['todo'] > 0 and m_v2['inputW'] <= 370, m_v2)
            page.screenshot(path=os.path.join(DOWNLOAD_DIR, 'wfd-168-mobile-result-v2.png'), full_page=True)
            page.click('label.chunk-toggle')

            # mobile tabs: all 170 (+ 제외 3 filter), settings render without overflow
            page.click('#btnBackHome')
            page.click('#tabAll')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 170")
            m_all = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            check('mobile: all-170 tab no horizontal overflow', m_all <= 1, m_all)
            page.click('#allFilters .fchip[data-filter="excluded"]')
            page.wait_for_function("document.querySelectorAll('#allList .srow').length === 3")
            m_ex = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            check('mobile: 제외 3 rows (excluded badge/note) no horizontal overflow', m_ex <= 1, m_ex)
            page.screenshot(path=os.path.join(DOWNLOAD_DIR, 'wfd-170-mobile-excluded.png'), full_page=True)
            page.click('#tabSettings')
            page.wait_for_selector('#view-settings:not([hidden])')
            m_set = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            check('mobile: settings tab no horizontal overflow', m_set <= 1, m_set)
            check('console errors == 0 (mobile)', len(errors) == 0, errors)
            ctx.close()

            browser.close()

        print('\n=== SUMMARY ===')
        ok = sum(1 for _, c, _ in RESULTS if c)
        print(f'{ok}/{len(RESULTS)} checks passed')
    finally:
        fb_delete(sync_code)
        httpd.shutdown()


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print('\n!!! TEST RUN FAILED:', e)
        import traceback
        traceback.print_exc()
        sys.exit(1)
