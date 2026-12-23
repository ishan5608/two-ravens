from boltons.tbutils import _DeferredLine


def probe():
    a, b, c = _DeferredLine("f.py", 1), _DeferredLine("f.py", 1), _DeferredLine("f.py", 2)
    return [a != b, a != c, a == b, a == c]
