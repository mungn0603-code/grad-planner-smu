from ontology_entities import add_entities, chat_body, norm, notice_term, terms_in


def doc(key, title, body, dept='가나학과', posted=''):
    return {'doc': key, 'folder': key.split('/')[0], 'title': title, 'body': body, 'dept': dept, 'posted': posted}


def test_norm_matches_roman_and_digits():
    assert norm('회로망론Ⅰ') == norm('회로망론 1') == norm('회로망론I(PBL)') == '회로망론1'


def test_terms():
    assert terms_in('2024학년도 제2학기 졸업시험') == {'2024-2'}
    assert terms_in('2018-2 외국어 졸업인증') == {'2018-2'}
    assert terms_in('23학번 3학년 1학기') == set()
    assert notice_term(doc('15_학과공지/a.md', '졸업 안내', '2024학년도 1학기, 2024학년도 2학기')) is None


def test_edges():
    docs = [doc('11_교육과정/desc-1.md', '해설', '## 회로망론Ⅰ (HBJN2149)\n내용'),
            doc('15_학과공지/a.md', '2024학년도 1학기 졸업시험', '', posted='2024-04-01'),
            doc('15_학과공지/b.md', '2024학년도 2학기 졸업시험', '', posted='2024-10-01')]
    graph = {'nodes': {}, 'edges': [], 'stats': {'nodes_by_type': {}}}
    add_entities(docs, [(d['doc'], d['body']) for d in docs], [d['doc'] + '#0' for d in docs], graph)
    got = {(e['src'], e['rel'], e['dst']) for e in graph['edges']}
    assert ('doc:11_교육과정/desc-1.md', 'teaches', 'course:회로망론1') in got
    assert ('doc:15_학과공지/a.md', 'held_in', 'term:2024-1') in got
    assert ('doc:15_학과공지/b.md', 'newer_than', 'doc:15_학과공지/a.md') in got


def test_general_ed_rows_become_readable_lines():
    raw = '# 천안 2026 균형교양\n\n구분 영역 학수번호\n균형교양 인문 HBLA0340 e ● 문명속의수학 90 계당교양교육원 2 1,2'
    assert chat_body('13_교양/천안_2026_균형교양.md', raw).endswith('- 문명속의수학 (HBLA0340): 2학점, 1·2학기 개설, 균형교양 인문, 주관 계당교양교육원')
    assert chat_body('13_교양/ge-2026.md', raw) == raw
