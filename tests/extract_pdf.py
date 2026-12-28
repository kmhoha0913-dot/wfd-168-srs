#!/usr/bin/env python3
"""Extract the 168 WFD sentences from the GoPTE 2026 W52 PDF into data.js and verify every item.

Usage:
    python3 tests/extract_pdf.py /path/to/GoPTE_WFD_2026_W52-*.pdf [output_data.js]

Requires: pymupdf (pip install pymupdf)
Verification asserts:
  - exactly 168 items, ids 1..168 consecutive & unique, no duplicates
  - every item has non-empty English + Korean (Korean contains Hangul, English does not)
  - no header/footer noise (gopte.co, PDF-a6acdfc1, 'n / 10', '#NNN') in en/ko
  - all English sentences start uppercase and end with '.'
"""
import json
import re
import sys
from pathlib import Path

import pymupdf

NOISE = [r'^https://gopte\.co', r'^GoPTE WFD 기출문제', r'^ID: PDF-', r'^\d+ / 10$', r'^학습용$']
NOISE_BODY = re.compile(r'gopte\.co|PDF-a6ac|/ 10|^#\d')
HANGUL = re.compile(r'[\uac00-\ud7a3]')


def extract(pdf_path):
    doc = pymupdf.open(pdf_path)
    items, issues = [], []
    for pno, page in enumerate(doc):
        lines = [re.sub(r'\s+', ' ', l).strip() for l in page.get_text().splitlines()]
        body = [l for l in lines if l and not any(re.match(p, l) for p in NOISE)]
        i = 0
        while i < len(body):
            m = re.match(r'^#(\d{3})\s+(.+)$', body[i])
            if not m:
                issues.append((pno + 1, 'unexpected line', body[i]))
                i += 1
                continue
            num = int(m.group(1))
            en = m.group(2).strip()
            if i + 1 >= len(body) or re.match(r'^#\d{3}\s', body[i + 1]):
                issues.append((pno + 1, 'missing Korean line', num, en))
                i += 1
                continue
            items.append({'id': num, 'en': en, 'ko': body[i + 1].strip()})
            i += 2
    return items, issues


def verify(items, issues):
    assert not issues, f'parse issues: {issues[:10]}'
    assert len(items) == 168, f'expected 168 items, got {len(items)}'
    ids = [x['id'] for x in items]
    assert ids == list(range(1, 169)), 'ids are not 1..168 consecutive & unique'
    for x in items:
        assert x['en'].strip() and x['ko'].strip(), f'empty field in #{x["id"]}'
        assert HANGUL.search(x['ko']), f'ko has no Hangul in #{x["id"]}'
        assert not HANGUL.search(x['en']), f'en contains Hangul in #{x["id"]}'
        assert not NOISE_BODY.search(x['en']) and not NOISE_BODY.search(x['ko']), f'noise in #{x["id"]}'
        assert x['en'][0].isupper(), f'en not capitalised in #{x["id"]}'
        assert x['en'].endswith('.'), f'en does not end with period in #{x["id"]}'
    assert len({x['en'] for x in items}) == 168, 'duplicate English sentences found'
    # round-trip through JSON to make sure it is serialisable
    json.dumps(items, ensure_ascii=False)


def write_data_js(items, out_path):
    meta = {
        'title': 'GoPTE WFD 기출문제 2026년 52주차',
        'count': len(items),
        'source': 'GoPTE WFD 2026 W52 PDF (개인 학습용)',
        'week': '2026-W52',
        'note': '개인 학습용 데이터 · 무단 배포 금지',
    }
    out = ('/* GoPTE WFD 2026 W52 — 168 sentences (개인 학습용, 개인 학습 도구 전용)\n'
           ' * Extracted verbatim from the user-provided GoPTE PDF (#001~#168).\n'
           ' * Do not redistribute. */\n'
           'window.WFD_META = ' + json.dumps(meta, ensure_ascii=False) + ';\n'
           'window.WFD_DATA = [\n'
           + ',\n'.join('  ' + json.dumps(x, ensure_ascii=False) for x in items)
           + '\n];\n')
    Path(out_path).write_text(out, encoding='utf-8')


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    pdf_path = sys.argv[1]
    out_path = sys.argv[2] if len(sys.argv) > 2 else str(Path(__file__).resolve().parent.parent / 'data.js')
    items, issues = extract(pdf_path)
    verify(items, issues)
    write_data_js(items, out_path)
    print(f'OK: extracted & verified {len(items)} items → {out_path}')
    print('sample #001:', items[0]['en'], '|', items[0]['ko'])
    print('sample #168:', items[-1]['en'], '|', items[-1]['ko'])


if __name__ == '__main__':
    main()
