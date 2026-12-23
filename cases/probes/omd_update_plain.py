from boltons.dictutils import OrderedMultiDict


def probe():
    d = OrderedMultiDict([("a", 1), ("a", 2)])
    d.update({"a": 3}, b=4)
    return d.items(multi=True)
