---
name: latex-for-x
description: LaTeX for X (unofficial). Convert a post that mixes prose and LaTeX into Unicode plain text for X with scripts/latex_for_x.py, see which parts were written inline or kept as LaTeX, estimate the X weighted character count, and point to the installable web app for PNG export. Offline, no tokens. Never posts to X.
license: MIT
---

# LaTeX for X (unofficial)

Turns LaTeX in a post into Unicode text (for example `$x \in \mathbb{R}$` to `x ∈ ℝ`). Unofficial; not affiliated with X.

## Convert

```bash
python3 scripts/latex_for_x.py convert --text post.txt   # converted text only
python3 scripts/latex_for_x.py convert post.txt          # JSON: text, segments, linearized, flagged, malformed
python3 scripts/latex_for_x.py count "text"              # {"weighted": N, "codePoints": N, "limit": 280}
```

Input can be a file or stdin.

## Read the JSON honestly

- `linearized`: maths written in a readable linear form (fractions as a/b, missing subscripts as `y_b`, matrices as rows). Meaning is kept, layout is not.
- `flagged`: unsupported commands or environments kept as their LaTeX source. Tell the user, and suggest the image version from the web app.
- `malformed`: unbalanced braces or unmatched delimiters.
- Never describe a linearized or flagged result as an exact rendering.

## Character count

`count` follows X's documented twitter-text v3 weights. Call it an estimate; Premium posts can exceed 280.

## Changing the conversion

Edit `shared/symbols.json` for symbols, and keep `shared/converter.js` and `scripts/latex_for_x.py` in step. Add cases to `shared/cases.json`, run `python3 scripts/sync_web_assets.py`, then `python3 -m unittest discover -s tests -v`.

## Rules

- Never post to X or open the X composer on someone's behalf without their explicit approval.
- No tokens are needed. Do not add analytics, accounts or external calls to the web app.
