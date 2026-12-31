"""학생 정보가 챗봇 자료에 들어가지 않는지 본다(ADR 0056). 학생은 모두 지어낸 값이다."""
import pytest

import collect_rules as cr
import convert_guide as cg

RAW = '1 학사 209912345 홍길동 가나학과\n재학\n2 학사 200012345 김가짜 가나학과\n3 학사 200112345 이가짜 가나학과'


@pytest.mark.parametrize('text', [
    RAW.replace('2099', '2019'),
    '1 | 학사 | 20192**45 | 홍*동\n2 | 학사 | 20192**46 | 김*짜',
    '1 *****1234 홍길동\n2 *****1235 김가짜\n3 *****1236 이가짜',
    '성명 홍*동 김*짜 이* 박*',
    '학번 20191234* 20191235* 20191236*',
    '2017****** 홍길동\n2017****** 김가짜\n2018****** 이가짜',
])
def test_roster_by_content(text):
    assert cr.is_roster('첨부.pdf', text)


def test_roster_by_file_name():
    assert cr.is_roster('2099학년도 지도교수님 배정 표.pdf', '홍길동 김가짜')


@pytest.mark.parametrize('text', [
    '신입생: 학번 앞 4자리숫자(2026******)\n졸업논문_2017****** 홍길동 으로 제출',
    '문의 041-550-5112, 2026-11-27, 20261127, HBEC0005',
    '**2026** 학년도 **2027** 학년도 **2028** 학년도 **20261127** **20261128** **20261129**',
])
def test_general_text_is_kept(text):
    assert not cr.is_roster('졸업논문 시행 안내.pdf', text)
    assert cr.hide_students(text) == text


@pytest.mark.parametrize('text, hidden', [
    ('홍길동 201912345', '*** *********'),
    ('논문_201912345_홍길동.hwp', '논문_*********_***.hwp'),
    ('홍길동(201912345)', '***(*********)'),
    ('홍길동-201912345', '***-*********'),
    ('20192**45 홍길동', '********* ***'),
    ('논문_20192**45_홍길동.hwp', '논문_*********_***.hwp'),
    ('홍길 201912345', '*** *********'),
    ('남궁가짜 201912345', '*** *********'),
    ('홍길동201912345', '************'),
    ('가나다라전공 201912345', '가나다라전공 *********'),
])
def test_name_next_to_id(text, hidden):
    assert cr.mask_students(text) == hidden


def test_save_masks_title(tmp_path, monkeypatch):
    monkeypatch.setattr(cr, 'OUT', tmp_path)
    index = []
    cr.save('a', 't', '첨부: 201912345_홍길동.pdf', 'u', '본문', index)
    assert '홍길동' not in (tmp_path / 'a/t.md').read_text(encoding='utf-8') + str(index)


def test_save_hides_students(tmp_path, monkeypatch):
    monkeypatch.setattr(cr, 'OUT', tmp_path)
    index = []
    cr.save('a', 'one', '안내', 'u', '제목: [졸업논문] 201912345 홍길동\n마감 11월', index)
    cr.save('a', 'many', '안내', 'u', '심사 일정\n1팀 | 홍*동, 김*짜 | 통과\n2팀 | 201912345 | 이가짜\n끝', index)
    one, many = ((tmp_path / 'a' / f'{n}.md').read_text(encoding='utf-8') for n in ('one', 'many'))
    assert '제목: [졸업논문] ********* ***\n마감 11월' in one
    assert many.endswith('심사 일정\n끝\n')


@pytest.mark.parametrize('title, skip', [
    ('2099학년도 제1학기 졸업논문 지도교수님 안내', True),
    ('졸업논문 지도교수 배정 결과 안내', True),
    ('2099년 졸업심사 결과 및 전시회 안내', True),
    ('졸업논문 지도교수 신청 안내(~11/27)', False),
    ('졸업논문 심사 통과 요건', False),
    ('졸업논문 시행 안내', False),
])
def test_notice_title(title, skip):
    assert bool(cg.SKIP_NOTICE.search(title)) is skip


def test_notices_skips_known_and_drops_roster(tmp_path, monkeypatch):
    """예전에 받은 글을 다시 받아도 배정 공지와 명단 첨부는 저장되지 않는다."""
    (tmp_path / 'index-guide.json').write_text(
        '[{"category": "15_학과공지", "url": "https://x/community/notice.do?mode=view&articleNo=1"},'
        ' {"category": "15_학과공지", "url": "https://x/community/notice.do?mode=view&articleNo=2"}]', encoding='utf-8')
    page = '<div class="board-view-title-wrap">{}</div><div class="board-view-content-wrap">본문</div><a href="?mode=download&no=1">{}</a>'

    def get(url):
        if 'articleNo=1' in url:
            return page.format('졸업논문 지도교수님 안내', '배정표.pdf').encode()
        if 'articleNo=2' in url:
            return page.format('졸업논문 시행 안내', '논문.pdf').encode()
        return b'%PDF' if 'download' in url else b''

    for m in (cr, cg):
        monkeypatch.setattr(m, 'OUT', tmp_path)
    monkeypatch.setattr(cg, 'FILES', tmp_path / '_files')
    monkeypatch.setattr(cg, 'get', get)
    monkeypatch.setattr(cg, 'attach_text', lambda data, path: RAW.replace('2099', '2019'))
    index = []
    cg.notices({'가나학과': {'site': 'https://x/index.do'}}, index)
    assert [x['file'] for x in index] == ['15_학과공지/가나학과-2.md']
    text = (tmp_path / index[0]['file']).read_text(encoding='utf-8')
    assert '본문' in text and '첨부' not in text
