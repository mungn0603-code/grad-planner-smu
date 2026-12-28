"""학사안내를 대조하며 새로 찾은 학교 문서를 챗봇 검색용 문서로 바꾼다(ADR 0055).

  python etl/smu-cheonan/collect_extra.py
편입생 졸업요건, 다른 학과 과목 전공 인정 목록, 마이크로전공 현황·중복 인정 안내. 결과: rules-docs/03_학적, 04_다전공, index-extra.json
입학년도(years)에는 편입한 해가 아니라 편입생이 따르는 학번을 적는다. 원본은 rules-docs/_files/ (git 제외).
"""
import json
import re
from pathlib import Path

from bs4 import BeautifulSoup

from collect_rules import BASE, FILES, OUT, get, pdf_text, save, to_text

BOARD = f'{BASE}/kor/life/CourseRegistration.do?mode='
NOTICE = 'https://cklc.smu.ac.kr/me/community/notice.do?mode=view&articleNo=770704'
RAW = Path(__file__).parent / 'raw' / 'md-2026.json'
# (편입한 해, 따르는 학번, 주소, 시작 문구, 끝 문구). 지난 학사일정과 폐지된 외국어졸업인증제는 빼고 졸업요건·학점인정만 쓴다
TRANSFER = [
    (2023, '2021', f'{BOARD}download&articleNo=733930&attachNo=519961', '편입학(일반/학사)자 학점인정', '원격수업강좌 학습안내'),
    (2024, '2022', f'{BOARD}download&articleNo=747586&attachNo=536096', '편입학(일반/학사)자 학점인정', '문화예술교육사 신 교육과정'),
    (2025, '2023', f'{BASE}/_attach/file/2025/02//IZEcTSChnaoQPDRTpKSM.pdf', '1. 졸업이수학점(', '1. 대상자: 외국어졸업인증'),
    (2026, '2024', f'{BASE}/_attach/file/2026/02//TqXtydAGbfabOIqlVOfw.pdf', '1. 졸업이수학점(', '1. 대상자: 외국어졸업인증'),
]
# 다른 학과 과목 전공 인정 목록(학사안내 게시글 첨부)
RECOG = [(762540, 557557), (767412, 562605)]
ROW = re.compile(r'(2026-[12]) (\S+?) ?(H[A-Z]{3}\d{4}) ?(.+?) ?(\d) \d\.\d \d\.\d ?(.+?) ?(\d전[선심])')


def pdf(name: str, url: str) -> str:
    data = get(url)
    FILES.mkdir(parents=True, exist_ok=True)
    (FILES / f'{name}.pdf').write_bytes(data)
    return pdf_text(data)


def transfer(index: list):
    for year, basis, url, start, end in TRANSFER:
        t = pdf(f'transfer-{year}', url)
        a = t.index(start)
        body = re.sub(r'\n\s*- \d+ -\s*(?=\n)', '', t[a:t.index(end, a)])
        body = re.sub(r'\n[^\n]*외국어졸업인증제\s*$', '', body.rstrip()).strip()  # 잘라 낸 다음 장의 제목
        save('03_학적', f'transfer-{year}', f'{year}학년도 편입생 졸업요건·학점인정({basis}학번 기준)', url, body, index, campus='천안', years=basis)


def recognized(index: list):
    depts = {}
    for art, att in RECOG:
        url = f'{BOARD}download&articleNo={art}&attachNo={att}'
        t = pdf(f'recognized-{att}', url)
        rows = [ROW.match(r.replace('\n', '')) for r in re.split(r'(?=2026-[12] [^H]{2,30}?H[A-Z]{3}\d{4})', t)[1:]]  # 칸이 좁아 잘린 줄을 잇는다
        # 문서가 적은 학과별 학점 합계와 맞는지 본다
        assert all(rows) and sum(int(m[5]) for m in rows) == sum(map(int, re.findall(r'합계 (\d+)', t))), '읽지 못한 줄이 있다'
        for m in rows:
            depts.setdefault(m[2], (url, []))[1].append((m[1], m[3], m[4].strip(), m[5], m[6].replace(' ', ''), m[7]))
    for dept, (url, rows) in depts.items():
        body = (f'다른 학과가 여는 과목이지만 {dept} 전공학점으로 인정되는 과목이다. 인정 과목은 학기마다 바뀐다.\n\n'
                + '학기 | 학수번호 | 과목명 | 학점 | 여는 학과 | 인정 이수구분\n' + '\n'.join(' | '.join(r) for r in rows))
        save('04_다전공', f'recognized-{dept}', f'{dept} 타 학과 전공인정 교과목(2026학년도)', url, body, index, campus='천안', dept=dept)


def micro(index: list):
    node = BeautifulSoup(get(NOTICE), 'html.parser').select_one('.board-view-content-wrap')
    body = re.sub(r'\([^()\s]+@[^()\s]+\)', '', to_text(node))  # 담당자 메일은 뺀다
    save('04_다전공', 'micro-overlap-770704', '마이크로전공 중복 이수 인정 기준 변경 및 이수 신청 안내', NOTICE, f'근거: 「마이크로전공에 관한 시행세칙」\n\n{body}', index,
         campus='천안', dept='경영공학과', posted='2026-11-26')
    # 현황 PDF는 표가 줄 단위로 흩어져 읽혀 옮겨 적은 원본을 쓴다(과목 157개가 PDF와 같은 것을 2026-12-28 확인)
    majors = json.loads(RAW.read_text(encoding='utf-8'))['majors']
    body = '「마이크로전공에 관한 시행세칙」에 따라 아래 묶음의 모든 과목을 들어야 이수로 인정된다.\n\n' + '\n\n'.join(
        f'## {m["name"]} ({m["dept"]}, {m["credits"]}학점)\n' + '\n'.join(f'- {c["name"]} ({c["code"]}, {c["cr"]}학점)' for c in m['courses']) for m in majors)
    save('04_다전공', 'micro-list-2026', '2026학년도 천안캠퍼스 마이크로전공 현황(묶음별 교과목)', f'{NOTICE.split("?")[0]}?mode=download&articleNo=770704&attachNo=564485', body, index, campus='천안')


if __name__ == '__main__':
    index = []
    transfer(index)
    recognized(index)
    micro(index)
    (OUT / 'index-extra.json').write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding='utf-8', newline='\n')
    print(f'문서 {len(index)}개')
