from ontology_entities import add_entities, norm, notice_term, terms_in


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
