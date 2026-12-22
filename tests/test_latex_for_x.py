"""Tests for latex-for-x.

Checks the shared cases against BOTH implementations (Python CLI and the browser
converter via Node), checks the Python X character counter against the vendored
official twitter-text library, and checks the web app files (escaping, PWA
manifest, service worker, vendored assets, no external requests).
"""
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import unittest
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import latex_for_x as L  # noqa: E402

NODE = shutil.which("node")
WEB = os.path.join(ROOT, "web")


def read(path):
    with open(os.path.join(ROOT, path), encoding="utf-8") as fh:
        return fh.read()


def load_cases():
    return json.loads(read("shared/cases.json"))["cases"]


class SharedCaseTests(unittest.TestCase):
    def test_python_cli_matches_shared_cases(self):
        conv = L.Converter(L.load_tables())
        for case in load_cases():
            with self.subTest(case=case["id"]):
                r = conv.convert(case["input"])
                self.assertEqual(r["text"], case["expected"])
                for key in ("linearized", "flagged", "malformed"):
                    if key in case:
                        self.assertEqual(len(r[key]), case[key], key)

    @unittest.skipIf(NODE is None, "node is required to run the browser converter")
    def test_browser_converter_matches_shared_cases(self):
        out = subprocess.check_output([NODE, os.path.join(ROOT, "scripts", "run_cases_js.js")])
        results = {r["id"]: r for r in json.loads(out)}
        for case in load_cases():
            with self.subTest(case=case["id"]):
                r = results[case["id"]]
                self.assertEqual(r["text"], case["expected"])
                for key in ("linearized", "flagged", "malformed"):
                    if key in case:
                        self.assertEqual(r[key], case[key], key)

    @unittest.skipIf(NODE is None, "node is required to run the browser converter")
    def test_python_and_browser_agree_exactly(self):
        js = json.loads(subprocess.check_output([NODE, os.path.join(ROOT, "scripts", "run_cases_js.js")]))
        py = json.loads(subprocess.check_output([sys.executable, os.path.join(ROOT, "scripts", "latex_for_x.py"), "cases"]))
        self.assertEqual(js, py)
        self.assertGreaterEqual(len(js), 60)

    def test_case_coverage(self):
        ids = {c["id"] for c in load_cases()}
        for needed in ("dollar-amounts", "dollar-amount-then-math", "html-injection", "unclosed-brace-frac",
                       "nested-braces", "stray-brace", "unsupported-bare", "matrix-pmatrix"):
            self.assertIn(needed, ids)


class HonestyTests(unittest.TestCase):
    def setUp(self):
        self.conv = L.Converter(L.load_tables())

    def test_unsupported_kept_as_source_and_flagged(self):
        r = self.conv.convert("$\\foo{x} + 1$")
        self.assertIn("\\foo{x}", r["text"])
        self.assertEqual(len(r["flagged"]), 1)
        self.assertTrue(r["imageRecommended"])

    def test_missing_scripts_use_linear_form(self):
        r = self.conv.convert("$y_b$")
        self.assertEqual(r["text"], "y_b")
        self.assertEqual(len(r["linearized"]), 1)

    def test_malformed_never_crashes(self):
        for s in ("$", "\\", "{", "}", "\\frac", "\\frac{", "\\sqrt[", "$\\begin{pmatrix}", "\\end{x}",
                  "^^^^^^", "______", "\\" * 50, "{" * 200 + "x" + "}" * 200, "$\\left", "\\mathbb"):
            with self.subTest(s=s):
                r = self.conv.convert(s)
                self.assertIsInstance(r["text"], str)

    def test_deep_nesting_is_bounded(self):
        s = "$" + "{" * 150 + "x" + "}" * 150 + "$"
        r = self.conv.convert(s)
        self.assertIn("x", r["text"])


class CountTests(unittest.TestCase):
    CORPUS = [
        "", "hello", "x ∈ ℝ", "r₁²", "👾", "👨‍👩‍👧‍👦", "☺️", "1️⃣", "👍🏽",
        "see https://example.com/very/long/path ok", "café", "cafe\u0301", "𝐀", "αβ", "√2", "∑", "′", "—", "…",
        "漢", "😀", "example.com", "www.example.com", "github.com/BenFrohman/latex-for-x", "foo.math",
        "https://例子.测试", "mail me at bob@example.com", "(https://a.io/x)", "t.co/abc", "etc.com", "U.S.A.",
        "For x ∈ ℝ, r₁² + r₂² ≤ 1.", "∫₀¹ x²/(√(1−x)) dx", "(a   b\nc   d)", "🙂🙃", "🏳️‍🌈", "🇰🇷",
    ]

    @unittest.skipIf(NODE is None, "node is required to compare with twitter-text")
    def test_python_count_matches_twitter_text(self):
        import random
        rnd = random.Random(7)
        pieces = ["a", "b", "x", "1", ".", "/", ":", " ", "-", "_", "?", "=", "&", "#", "(", ")", ",", "http://",
                  "https://", "www.", "com", "io", "org", "co", "$", "@", "é", "π", "😀", "\n", "'", "~", "∈", "ℝ"]
        corpus = list(self.CORPUS) + ["".join(rnd.choice(pieces) for _ in range(rnd.randint(1, 25))) for _ in range(1500)]
        ref = json.loads(subprocess.check_output([NODE, os.path.join(ROOT, "scripts", "count_twitter_text.js")],
                                                 input=json.dumps(corpus).encode("utf-8")))
        regexen = json.loads(read("shared/twitter-regexen.json"))
        ex = L.UrlExtractor(regexen)
        emoji = L.load_emoji_regex(os.path.join(ROOT, "shared", "emoji-regex.json"))
        import unicodedata
        bad = []
        for s, r in zip(corpus, ref):
            w = L.weighted_length(s, ex.spans(unicodedata.normalize("NFC", s)), emoji)
            if w != r["weighted"]:
                bad.append((s, w, r["weighted"]))
        self.assertEqual(bad[:10], [])

    def test_known_weights(self):
        regexen = json.loads(read("shared/twitter-regexen.json"))
        ex = L.UrlExtractor(regexen)
        emoji = L.load_emoji_regex(os.path.join(ROOT, "shared", "emoji-regex.json"))
        import unicodedata

        def w(s):
            return L.weighted_length(s, ex.spans(unicodedata.normalize("NFC", s)), emoji)
        self.assertEqual(w("hello"), 5)
        self.assertEqual(w("x ∈ ℝ"), 7)
        self.assertEqual(w("👾"), 2)
        self.assertEqual(w("👨‍👩‍👧‍👦"), 2)
        self.assertEqual(w("https://example.com/very/long/path"), 23)

    def test_cli_count(self):
        out = subprocess.check_output([sys.executable, os.path.join(ROOT, "scripts", "latex_for_x.py"), "count", "x ∈ ℝ"])
        self.assertEqual(json.loads(out)["weighted"], 7)


class CliTests(unittest.TestCase):
    def test_cli_text_output(self):
        out = subprocess.check_output([sys.executable, os.path.join(ROOT, "scripts", "latex_for_x.py"), "convert", "--text"],
                                      input="For $x \\in \\mathbb{R}$, $r_1^2$".encode("utf-8"))
        self.assertEqual(out.decode("utf-8"), "For x ∈ ℝ, r₁²\n")

    def test_cli_json_output(self):
        out = subprocess.check_output([sys.executable, os.path.join(ROOT, "scripts", "latex_for_x.py"), "convert"],
                                      input="$\\frac{a+b}{c}$".encode("utf-8"))
        data = json.loads(out)
        self.assertEqual(data["text"], "(a+b)/c")
        self.assertEqual(len(data["linearized"]), 1)

    def test_example_file(self):
        path = os.path.join(ROOT, "examples", "post.txt")
        out = subprocess.check_output([sys.executable, os.path.join(ROOT, "scripts", "latex_for_x.py"), "convert", "--text", path])
        self.assertIn("∈ ℝ", out.decode("utf-8"))


class _Collector(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []
        self.attrs = []
        self.inline_scripts = 0
        self._in_script = False

    def handle_starttag(self, tag, attrs):
        self.tags.append(tag)
        for k, v in attrs:
            self.attrs.append((tag, k, v))
        if tag == "script" and not dict(attrs).get("src"):
            self.inline_scripts += 1


class WebAppTests(unittest.TestCase):
    def test_generated_files_in_sync(self):
        self.assertEqual(read("web/converter.js"), read("shared/converter.js"))
        m = re.search(r"window\.LATEX_FOR_X_TABLES = (.*);\n$", read("web/symbols.js"), re.S)
        self.assertIsNotNone(m)
        self.assertEqual(json.loads(m.group(1)), json.loads(read("shared/symbols.json")))

    def test_index_structure(self):
        html = read("web/index.html")
        self.assertNotIn("<\\/script>", html)
        p = _Collector()
        p.feed(html)
        self.assertEqual(p.inline_scripts, 0)
        self.assertIn("manifest.webmanifest", html)
        self.assertIn("viewport-fit=cover", html)
        self.assertIn("unofficial", html.lower())
        ids = {v for tag, k, v in p.attrs if k == "id"}
        for needed in ("input", "output", "copyBtn", "openX", "count", "preview", "downloadBtn", "shareBtn", "notes"):
            self.assertIn(needed, ids)
        for tag, k, v in p.attrs:
            if tag in ("script", "link", "img") and k in ("src", "href") and v:
                self.assertFalse(v.startswith("http"), "external asset: " + v)

    def test_user_text_never_written_as_html(self):
        app = read("web/app.js")
        # innerHTML is used only for KaTeX output (trust:false escapes user input)
        for m in re.finditer(r"\.innerHTML\s*=\s*(.+)", app):
            self.assertIn("katex.renderToString", m.group(1))
        self.assertNotIn("insertAdjacentHTML", app)
        self.assertNotIn("document.write", app)
        self.assertIn("trust: false", app)
        self.assertIn("output.textContent = result.text", app)

    def test_manifest(self):
        m = json.loads(read("web/manifest.webmanifest"))
        self.assertEqual(m["display"], "standalone")
        self.assertIn("unofficial", m["name"].lower())
        for icon in m["icons"]:
            self.assertTrue(os.path.exists(os.path.join(WEB, icon["src"])), icon["src"])
        sizes = {i["sizes"] for i in m["icons"]}
        self.assertIn("192x192", sizes)
        self.assertIn("512x512", sizes)

    def test_service_worker_assets_exist(self):
        sw = read("web/sw.js")
        assets = re.findall(r'"\./([^"]*)"', sw)
        self.assertGreater(len(assets), 10)
        for a in assets:
            if a == "" or a.endswith("KaTeX_"):
                continue  # font paths are built at runtime; checked below
            self.assertTrue(os.path.exists(os.path.join(WEB, a)), a)
        fonts = ["KaTeX_" + f for f in re.findall(r'"([^"]+)"', sw.split("var FONTS = ")[1].split("]")[0])]
        on_disk = sorted(os.path.basename(f)[:-6] for f in glob.glob(os.path.join(WEB, "vendor", "katex", "fonts", "*.woff2")))
        self.assertEqual(sorted(fonts), on_disk)

    def test_no_runtime_external_calls(self):
        for name in ("web/app.js", "web/sw.js", "web/converter.js"):
            src = read(name)
            self.assertNotIn("XMLHttpRequest", src)
            self.assertNotIn("sendBeacon", src)
        app = read("web/app.js")
        for m in re.finditer(r"fetch\(([^)]*)\)", app):
            self.assertNotIn("http", m.group(1))
        css = read("web/vendor/katex/katex-inline.css")
        self.assertNotIn("url(fonts/", css)
        self.assertNotIn("http", css.replace("http://www.w3.org", ""))

    def test_vendored_licenses_present(self):
        self.assertIn("MIT", read("web/vendor/katex/LICENSE-KaTeX-MIT.txt"))
        self.assertIn("Apache License", read("web/vendor/LICENSE-twitter-text-Apache-2.0.txt"))

    def test_inputs_are_16px_or_more(self):
        css = read("web/styles.css")
        m = re.search(r"textarea\s*\{[^}]*font:\s*(\d+)px", css)
        self.assertIsNotNone(m)
        self.assertGreaterEqual(int(m.group(1)), 16)
        self.assertIn("safe-area-inset", css)
        self.assertIn("overflow-x: hidden", css)


if __name__ == "__main__":
    unittest.main()
