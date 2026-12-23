import io

from boltons.jsonutils import JSONLIterator


def probe():
    lines = '{"a": 1}\n\n{"b": 2}\n'
    return [list(JSONLIterator(io.StringIO(lines), reverse=reverse)) for reverse in (False, True)]
