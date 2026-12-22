# LaTeX for X

**Unofficial, open-source companion app.** It is not made, endorsed or affiliated with X Corp.

**Live app:** https://benfrohman.github.io/latex-for-x/ (installable on a phone, works offline)

X has no way for other developers to add a button to its composer, so this is a companion: paste a post that mixes prose and LaTeX, get a Unicode plain-text version you can copy or open in X, and get a crisp typeset PNG for anything plain text cannot show well.

## What the app does

1. **Paste** a whole post. Math can be written as `$…$`, `$$…$$`, `\(…\)`, `\[…\]`, as `\begin{…}` environments, or as bare commands such as `\alpha` in prose.
2. **Unicode text**, updated live, for example `$x \in \mathbb{R}$` becomes `x ∈ ℝ` and `$r_1^2$` becomes `r₁²`. **Copy text** copies it; **Open in X** opens `https://x.com/intent/tweet?text=…` with the text filled in.
3. **Character count** using X's documented weighted rules (twitter-text v3): most characters count 1, characters outside a few Unicode ranges (including many math symbols such as ∈ ℝ ₁ ∑) count 2, each emoji counts 2, and each link counts 23. Standard posts allow 280; Premium allows more. It is a close estimate, not a guarantee of what the X composer shows.
4. **Plain-text limits are shown, never hidden.** Anything Unicode cannot show is either written in a readable linear form, for example `\frac{a+b}{c}` becomes `(a+b)/c` and matrices become rows of aligned text, or kept as its original LaTeX source. Each such spot is listed under "Plain text limits", with a suggestion to use the image.
5. **Image version**: the post is typeset with KaTeX, in a dark or light theme, and exported as a PNG at 2x resolution. **Save PNG** downloads it; **Share PNG** uses the Web Share API with the file where the browser supports it, otherwise it falls back to saving.

Everything runs on the device. There is no backend, no analytics, no accounts, no tokens, and no network calls to other sites. KaTeX 0.19.1 (MIT) and twitter-text 3.1.0 (Apache-2.0) are vendored in `web/vendor/` with their licenses.

Dollar amounts are left alone: in `Costs $5 and $10 today` the dollar signs stay as typed. The rule follows Pandoc: an opening `$` must be followed by a non-space, a closing `$` must be preceded by a non-space and not followed by a digit, and inline math may not contain another `$`. A dollar sign directly wrapped around digits, like `$5$`, is treated as math.

## Install on a phone

- **iPhone/iPad (Safari):** open the live app, tap Share, then **Add to Home Screen**.
- **Android (Chrome):** open the live app, then use **Install** or the menu's **Install app** / **Add to Home screen**.

## Command line

Standard library only (Python 3.9+). No network access.

```bash
git clone https://github.com/BenFrohman/latex-for-x
cd latex-for-x
python3 scripts/latex_for_x.py convert --text examples/post.txt
python3 scripts/latex_for_x.py convert examples/post.txt      # JSON with text, segments and notes
python3 scripts/latex_for_x.py count "x ∈ ℝ 👾"                # X weighted character count
```

Run the web app locally:

```bash
python3 -m http.server 8000 --directory web
# open http://localhost:8000/
```

## One converter, two implementations

- `shared/symbols.json` is the single symbol mapping (Greek letters, operators, superscripts, subscripts, alphabets, accents, environments).
- `shared/converter.js` is the converter used by the web app and by Node.
- `scripts/latex_for_x.py` is a Python port of the same converter for the CLI.
- `shared/cases.json` holds the shared test cases. CI runs them through both implementations and fails if they differ.
- `web/converter.js` and `web/symbols.js` are generated copies; `python3 scripts/sync_web_assets.py --check` verifies them.

## Tests

```bash
python3 -m unittest discover -s tests -v
```

The tests cover conversion correctness, unsupported commands and environments, malformed and nested braces, dollar amounts mixed with prose, HTML escaping (user text is only ever written with `textContent`, and KaTeX runs with `trust: false`), agreement between Python and Node, the Python character count against the official twitter-text library, the manifest, the service worker asset list, and the absence of runtime external calls. Node is needed for the cross-implementation and twitter-text checks.

## Known conversion limits

- Stacked fractions become `a/b` with parentheses where needed; binomials become `C(n, k)`.
- Subscripts and superscripts use Unicode forms where they exist. Unicode has no subscript for b, c, d, f, g, q, w, y, z or Greek letters, and no superscript for q, so those are written inline (`y_b`, `A^T`, `e^(iπ)`).
- Matrices, `cases` and `aligned` become rows of plain text separated by line breaks.
- Accents over more than one character (except `\overline` and `\underline`) are written as `\hat(xy)`.
- Unknown commands are kept as source and flagged. In prose, an unknown command is only flagged when it has a braced argument, so paths like `C:\Users` are left alone.
- How Unicode math symbols look depends on the reader's fonts.

## Repository layout

```
web/            installable web app (manifest, service worker, icons, vendored KaTeX and twitter-text)
shared/         symbols.json, converter.js, cases.json, counting data
scripts/        latex_for_x.py CLI, sync and test helpers
examples/       sample post
tests/          unittest suite
skill/SKILL.md  agent skill
.github/workflows/ci.yml, pages.yml
```

## License

MIT, see [LICENSE](LICENSE). Vendored: KaTeX (MIT), twitter-text (Apache-2.0), and the twemoji-parser emoji regex (MIT) stored in `shared/emoji-regex.json`.
