from boltons.cacheutils import LRI


def probe():
    cache = LRI()
    cache.update({}, other_map=1)
    return sorted(cache.items())
