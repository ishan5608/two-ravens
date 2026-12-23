from boltons.dictutils import OrderedMultiDict


def probe():
    d = OrderedMultiDict()
    d.update({}, other=1)
    return sorted(d.items())
