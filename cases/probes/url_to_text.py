from boltons.urlutils import URL


def probe():
    texts = ["http://a.com/x", "http://a.com", "mailto:me@a.com", "file:///etc/x", "http:////x", "//a.com/b", "/only/path"]
    return [URL(text).to_text() for text in texts]
