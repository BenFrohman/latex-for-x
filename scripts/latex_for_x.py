#!/usr/bin/env python3
"""latex-for-x: convert a post mixing prose and LaTeX into Unicode plain text.

Python port of shared/converter.js. Both read shared/symbols.json and are tested
against shared/cases.json in CI, so the CLI and the web app give the same output.

Usage:
  scripts/latex_for_x.py convert [FILE]      # FILE or stdin -> JSON result
  scripts/latex_for_x.py convert --text      # print only the converted text
  echo 'x \\in \\mathbb{R}' | scripts/latex_for_x.py convert --text
  scripts/latex_for_x.py count "some text"   # X weighted character count

Standard library only. No network access, no tokens.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DEFAULT_TABLES = os.path.join(ROOT, "shared", "symbols.json")

ENV_OPEN = "\u27e6"
ENV_CLOSE = "\u27e7"
CELL = "\u27e8"

_LETTER = re.compile(r"[A-Za-z]")
_CMD = re.compile(r"\\([A-Za-z]+|[\s\S]?)")
_CMD_WORD = re.compile(r"\\([A-Za-z]+)")
_BEGIN = re.compile(r"\\begin\s*\{([^{}]*)\}")
_BEGIN_END = re.compile(r"\\(begin|end)\s*\{([^{}]*)\}")


def _is_space(ch):
    return ch in (" ", "\t", "\n", "\r")


def _has_markers(s):
    return ENV_OPEN in s or CELL in s


def _cp_len(s):
    return len(s)  # Python 3 strings are sequences of code points


class Converter:
    def __init__(self, tables):
        self.t = tables
        self.symbols = tables["symbols"]
        self.functions = set(tables["functions"])

    # ---------- argument reading ----------
    def read_arg(self, s, i):
        n = len(s)
        while i < n and s[i] in (" ", "\t", "\n"):
            i += 1
        if i >= n:
            return None
        start = i
        if s[i] == "{":
            depth = 0
            j = i
            while j < n:
                if s[j] == "\\":
                    j += 2
                    continue
                if s[j] == "{":
                    depth += 1
                elif s[j] == "}":
                    depth -= 1
                    if depth == 0:
                        return {"raw": s[i + 1:j], "start": start, "end": j + 1, "group": True}
                j += 1
            return {"raw": s[i + 1:], "start": start, "end": n, "group": True, "unclosed": True}
        if s[i] == "\\":
            m = _CMD.match(s, i)
            return {"raw": m.group(0), "start": start, "end": i + len(m.group(0))}
        return {"raw": s[i], "start": start, "end": i + 1}

    def read_optional(self, s, i):
        n = len(s)
        while i < n and s[i] == " ":
            i += 1
        if i >= n or s[i] != "[":
            return None
        depth = 0
        j = i + 1
        while j < n:
            if s[j] == "\\":
                j += 2
                continue
            if s[j] == "{":
                depth += 1
            elif s[j] == "}":
                depth -= 1
            elif s[j] == "]" and depth == 0:
                return {"raw": s[i + 1:j], "end": j + 1}
            j += 1
        return None

    # ---------- math conversion ----------
    def math(self, s, ctx, depth=0):
        if depth > 64:
            ctx["malformed"].append({"kind": "too-deep", "source": s, "message": "Nesting is too deep; kept as source."})
            return s
        out = []
        i = 0
        n = len(s)
        while i < n:
            ch = s[i]
            if ch == "\\":
                text, i = self.command(s, i, ctx, depth)
                out.append(text)
                continue
            if ch in ("^", "_"):
                arg = self.read_arg(s, i + 1)
                if arg is None:
                    ctx["malformed"].append({"kind": "missing-script", "source": ch, "message": "'%s' has nothing after it; kept as source." % ch})
                    out.append(ch)
                    i += 1
                    continue
                if arg.get("unclosed"):
                    ctx["malformed"].append({"kind": "unclosed-brace", "source": s[i:arg["end"]], "message": "Unclosed '{' in script; kept as source."})
                    out.append(s[i:arg["end"]])
                    i = arg["end"]
                    continue
                out.append(self.script(ch, arg["raw"], ctx, depth))
                i = arg["end"]
                continue
            if ch == "{":
                g = self.read_arg(s, i)
                if g.get("unclosed"):
                    ctx["malformed"].append({"kind": "unclosed-brace", "source": s[i:], "message": "Unclosed '{'; braces are unbalanced."})
                    out.append(self.math(g["raw"], ctx, depth + 1))
                    i = g["end"]
                    continue
                out.append(self.math(g["raw"], ctx, depth + 1))
                i = g["end"]
                continue
            if ch == "}":
                ctx["malformed"].append({"kind": "stray-brace", "source": "}", "message": "Extra '}' with no matching '{'; kept as source."})
                out.append("}")
                i += 1
                continue
            if ch == "'":
                while i < n and s[i] == "'":
                    out.append("\u2032")
                    i += 1
                continue
            if ch == "~":
                out.append(" ")
                i += 1
                continue
            if ch == "-":
                out.append("\u2212")
                i += 1
                continue
            if ch == "&":
                out.append(CELL)
                i += 1
                continue
            if ch == "$":
                i += 1
                continue
            out.append(ch)
            i += 1
        return "".join(out)

    def script(self, kind, raw, ctx, depth):
        inner = self.math(raw, ctx, depth + 1)
        table = self.t["superscript"] if kind == "^" else self.t["subscript"]
        cps = list(inner)
        ok = len(cps) > 0 and not _has_markers(inner)
        mapped = []
        for c in cps:
            if not ok:
                break
            if c == "\u2212":
                c = "-"
            if c in table:
                mapped.append(table[c])
            else:
                ok = False
        marker = "^" if kind == "^" else "_"
        if ok:
            return "".join(mapped)
        if len(cps) == 0:
            return ""
        simple = len(cps) == 1 or re.fullmatch(r"[A-Za-z0-9]+", inner) is not None
        text = marker + inner if simple else marker + "(" + inner + ")"
        missing = [c for c in cps if ("-" if c == "\u2212" else c) not in table]
        if _has_markers(inner):
            why = "contains a structure Unicode cannot script"
        else:
            why = "Unicode has no %s form for %s" % ("superscript" if kind == "^" else "subscript", ", ".join("'%s'" % c for c in missing))
        src = marker + (raw if len(raw) == 1 else "{" + raw + "}")
        ctx["linearized"].append({"kind": "script", "source": src, "text": text,
                                  "message": "%s written inline because %s." % ("Superscript" if kind == "^" else "Subscript", why)})
        return text

    def command(self, s, i, ctx, depth):
        n = len(s)
        m = _CMD.match(s, i)
        name = m.group(1)
        end = i + len(m.group(0))

        def src_of(e):
            return s[i:e]

        def keep(e, kind="unsupported", message=None):
            src = src_of(e)
            ctx["flagged"].append({"kind": kind, "source": src, "text": src,
                                   "message": message or ("\\%s has no plain-text form here; kept as LaTeX source. Use the image for this part." % name)})
            return src, e

        if not name:
            return "\\", i + 1
        if name in ("\\", "*"):
            return "\n", end
        spacing = self.t["spacing"]
        if name in spacing:
            return spacing[name], end
        if name in self.symbols:
            return self.symbols[name], end
        if name in self.functions:
            fname = "mod" if name in ("bmod", "pmod") else name
            if name == "pmod":
                pa = self.read_arg(s, end)
                if pa:
                    return "(mod " + self.math(pa["raw"], ctx, depth + 1) + ")", pa["end"]
            after = " " if end < n and _LETTER.match(s[end]) else ""
            return fname + after, end
        if name in ("left", "right", "middle"):
            j = end
            while j < n and s[j] == " ":
                j += 1
            if j < n and s[j] == ".":
                return "", j + 1
            if j < n and s[j] == "\\":
                dm = _CMD.match(s, j)
                dn = dm.group(1)
                if dn in self.symbols:
                    return self.symbols[dn], j + len(dm.group(0))
                if dn in self.t["size_commands"]:
                    return self.command(s, j, ctx, depth)
                return "\\" + dn, j + len(dm.group(0))
            return (s[j] if j < n else ""), j + 1
        if name in self.t["size_commands"] or name in self.t["style_commands"]:
            return "", end

        if name in ("frac", "dfrac", "tfrac", "cfrac"):
            a1 = self.read_arg(s, end)
            a2 = self.read_arg(s, a1["end"]) if a1 else None
            if not a1 or not a2:
                return keep(a1["end"] if a1 else end, "malformed", "\\%s needs two arguments; kept as source." % name)
            if a1.get("unclosed") or a2.get("unclosed"):
                ctx["malformed"].append({"kind": "unclosed-brace", "source": src_of(a2["end"]), "message": "Unclosed '{' in \\%s." % name})
            num = self.math(a1["raw"], ctx, depth + 1)
            den = self.math(a2["raw"], ctx, depth + 1)
            ft = _wrap_if_needed(num) + "/" + _wrap_if_needed(den)
            ctx["linearized"].append({"kind": "fraction", "source": src_of(a2["end"]), "text": ft, "message": "Stacked fraction written inline as a/b."})
            return ft, a2["end"]

        if name in ("binom", "dbinom", "tbinom", "choose"):
            b1 = self.read_arg(s, end)
            b2 = self.read_arg(s, b1["end"]) if b1 else None
            if not b1 or not b2:
                return keep(b1["end"] if b1 else end, "malformed", "\\%s needs two arguments; kept as source." % name)
            bt = "C(" + self.math(b1["raw"], ctx, depth + 1).strip() + ", " + self.math(b2["raw"], ctx, depth + 1).strip() + ")"
            ctx["linearized"].append({"kind": "binomial", "source": src_of(b2["end"]), "text": bt, "message": "Binomial coefficient written as C(n, k)."})
            return bt, b2["end"]

        if name == "sqrt":
            opt = self.read_optional(s, end)
            sa = self.read_arg(s, opt["end"] if opt else end)
            if not sa:
                return keep(end, "malformed", "\\sqrt needs an argument; kept as source.")
            body = self.math(sa["raw"], ctx, depth + 1).strip()
            rad = "\u221a"
            if opt:
                idx = self.math(opt["raw"], ctx, depth + 1).strip()
                if idx == "3":
                    rad = "\u221b"
                elif idx == "4":
                    rad = "\u221c"
                else:
                    rad = self.script("^", opt["raw"], ctx, depth + 1) + "\u221a"
            return rad + (body if _is_simple_atom(body) else "(" + body + ")"), sa["end"]

        alphabets = self.t["alphabets"]
        if name in alphabets:
            fa = self.read_arg(s, end)
            if not fa:
                return "", end
            if name == "mathnormal":
                return self.math(fa["raw"], ctx, depth + 1), fa["end"]
            table = alphabets[name]
            res = []
            missing = []
            for c in fa["raw"]:
                if c in table:
                    res.append(table[c])
                elif c == " ":
                    res.append(" ")
                else:
                    res.append(c)
                    if re.match(r"[A-Za-z0-9]", c):
                        missing.append(c)
            text = "".join(res)
            if missing and name != "mathit":
                ctx["linearized"].append({"kind": "alphabet", "source": src_of(fa["end"]), "text": text,
                                          "message": "\\%s has no Unicode style for %s; those characters are shown plain." % (name, ", ".join("'%s'" % c for c in missing))})
            return text, fa["end"]

        accents = self.t["accents"]
        if name in accents:
            aa = self.read_arg(s, end)
            if not aa:
                return keep(end, "malformed", "\\%s needs an argument; kept as source." % name)
            acc = accents[name]
            base = self.math(aa["raw"], ctx, depth + 1)
            bl = list(base)
            if len(bl) == 1:
                return base + acc["single"], aa["end"]
            if acc.get("multi_ok") and len(bl) > 1 and not _has_markers(base):
                return "".join(c if c == " " else c + acc["multi"] for c in bl), aa["end"]
            lt = "\\" + name + "(" + base + ")"
            ctx["linearized"].append({"kind": "accent", "source": src_of(aa["end"]), "text": lt,
                                      "message": "Accent over several characters written as \\%s(...)." % name})
            return lt, aa["end"]

        if name in self.t["text_commands"]:
            ta = self.read_arg(s, end)
            if not ta:
                return "", end
            txt = ta["raw"]
            txt = re.sub(r"\\([&%_#$])", r"\1", txt)
            txt = txt.replace("\\ ", " ").replace("~", " ")
            txt = re.sub(r"\\textbackslash\b ?", "\\\\", txt)
            return txt, ta["end"]

        if name in ("overset", "stackrel", "underset"):
            o1 = self.read_arg(s, end)
            o2 = self.read_arg(s, o1["end"]) if o1 else None
            if not o1 or not o2:
                return keep(o1["end"] if o1 else end, "malformed", "\\%s needs two arguments; kept as source." % name)
            top = self.math(o1["raw"], ctx, depth + 1)
            bot = self.math(o2["raw"], ctx, depth + 1)
            ot = bot + "_(" + top + ")" if name == "underset" else bot + "^(" + top + ")"
            ctx["linearized"].append({"kind": "overset", "source": src_of(o2["end"]), "text": ot, "message": "\\%s written inline." % name})
            return ot, o2["end"]

        if name == "begin":
            return self.environment(s, end, ctx, depth)
        if name == "end":
            ea = self.read_arg(s, end)
            e = ea["end"] if ea else end
            ctx["malformed"].append({"kind": "stray-end", "source": src_of(e), "message": "\\end without matching \\begin; kept as source."})
            return src_of(e), e

        if name == "not":
            na = self.read_arg(s, end)
            if not na:
                return "", end
            inner = self.math(na["raw"], ctx, depth + 1)
            neg = {"=": "\u2260", "\u2208": "\u2209", "<": "\u226e", ">": "\u226f", "\u2264": "\u2270", "\u2265": "\u2271",
                   "\u2282": "\u2284", "\u2286": "\u2288", "\u2261": "\u2262", "\u223c": "\u2241", "\u2248": "\u2249",
                   "\u2223": "\u2224", "\u2225": "\u2226", "\u2192": "\u219b", "\u2190": "\u219a", "\u21d2": "\u21cf"}
            if inner in neg:
                return neg[inner], na["end"]
            return inner + "\u0338", na["end"]

        if name in ("boxed", "fbox"):
            xa = self.read_arg(s, end)
            if not xa:
                return keep(end)
            return "[" + self.math(xa["raw"], ctx, depth + 1) + "]", xa["end"]

        # unknown command: keep the source (command plus directly attached braced arguments)
        e2 = end
        while True:
            k2 = e2
            while k2 < n and s[k2] == " ":
                k2 += 1
            if k2 < n and s[k2] == "{":
                ga = self.read_arg(s, k2)
                e2 = ga["end"]
                if ga.get("unclosed"):
                    break
            else:
                break
        return keep(e2)

    def environment(self, s, end, ctx, depth):
        na = self.read_arg(s, end)
        if not na:
            ctx["malformed"].append({"kind": "malformed", "source": "\\begin", "message": "\\begin without environment name."})
            return "\\begin", end
        env = na["raw"].strip()
        level = 1
        close_start = -1
        close_end = -1
        for m in _BEGIN_END.finditer(s, na["end"]):
            if m.group(2).strip() != env:
                continue
            if m.group(1) == "begin":
                level += 1
            else:
                level -= 1
                if level == 0:
                    close_start = m.start()
                    close_end = m.end()
                    break
        body_end = close_start if close_start >= 0 else len(s)
        body = s[na["end"]:body_end]
        full_end = close_end if close_start >= 0 else len(s)
        src = s[end - 6:full_end]
        if close_start < 0:
            ctx["malformed"].append({"kind": "unclosed-env", "source": src, "message": "\\begin{%s} has no matching \\end{%s}." % (env, env)})
        envs = self.t["environments"]
        if env not in envs:
            ctx["flagged"].append({"kind": "unsupported-env", "source": src, "text": src,
                                   "message": "Environment '%s' has no plain-text form; kept as LaTeX source. Use the image for this part." % env})
            return src, full_end
        spec = envs[env]
        if spec is None:
            return self.math(body, ctx, depth + 1).strip(), full_end
        if env == "array":
            cs = self.read_arg(body, 0)
            if cs and cs.get("group"):
                body = body[cs["end"]:]
        converted = self.math(body, ctx, depth + 1)
        rows = [[c.strip() for c in r.split(CELL)] for r in converted.split("\n")]
        while rows and all(c == "" for c in rows[-1]):
            rows.pop()
        while rows and all(c == "" for c in rows[0]):
            rows.pop(0)
        if len(rows) <= 1 and env != "cases":
            text = spec[0] + ", ".join(rows[0] if rows else []) + spec[1]
        else:
            text = ENV_OPEN + env + ":" + "\u23ce".join("\u00a0\u00a0".join(r) for r in rows) + ENV_CLOSE
            text = spec[0] + text + spec[1]
        ctx["linearized"].append({"kind": "environment", "source": src, "text": "",
                                  "message": "Environment '%s' written as rows of plain text." % env})
        return text, full_end

    # ---------- delimiters ----------
    def find_closing(self, s, frm, close):
        i = frm
        n = len(s)
        while i < n:
            if s[i] == "\\":
                if close == "\\]" and i + 1 < n and s[i + 1] == "]":
                    return i, False
                if close == "\\)" and i + 1 < n and s[i + 1] == ")":
                    return i, False
                i += 2
                continue
            if close == "$" and s[i] == "$":
                prev = s[i - 1]
                nxt = s[i + 1] if i + 1 < n else None
                if not _is_space(prev) and not (nxt is not None and "0" <= nxt <= "9"):
                    return i, False
                return -1, True
            if close == "$" and s[i] == "\n" and i + 1 < n and s[i + 1] == "\n":
                return -1, False
            if close == "$$" and s[i] == "$" and i + 1 < n and s[i + 1] == "$":
                return i, False
            i += 1
        return -1, False

    def convert(self, text):
        s = "" if text is None else str(text)
        s = s.replace("\r\n", "\n").replace("\r", "\n")
        ctx = {"linearized": [], "flagged": [], "malformed": []}
        segments = []
        i = 0
        n = len(s)
        prose_start = 0

        def flush_prose(until):
            if until > prose_start:
                p = s[prose_start:until]
                segments.append({"type": "text", "source": p, "text": self.prose(p, ctx)})

        def add_math(frm, to, body, display):
            flush_prose(frm)
            conv = resolve_environments(self.math(body, ctx, 0))
            if display:
                conv = _js_trim(conv)
            segments.append({"type": "math", "display": display, "source": s[frm:to], "tex": body, "text": conv})

        while i < n:
            ch = s[i]
            if ch == "\\":
                nx = s[i + 1] if i + 1 < n else None
                if nx == "$":
                    i += 2
                    continue
                if nx in ("(", "["):
                    at, _bad = self.find_closing(s, i + 2, "\\" + (")" if nx == "(" else "]"))
                    if at >= 0:
                        add_math(i, at + 2, s[i + 2:at], nx == "[")
                        i = at + 2
                        prose_start = i
                        continue
                    i += 2
                    continue
                bm = _BEGIN.match(s, i)
                if bm and bm.group(1).strip() in self.t["environments"]:
                    r_text, r_end = self.environment(s, i + 6, ctx, 0)
                    flush_prose(i)
                    segments.append({"type": "math", "display": True, "source": s[i:r_end], "tex": s[i:r_end],
                                     "text": _js_trim(resolve_environments(r_text))})
                    i = r_end
                    prose_start = i
                    continue
                i += 1 if nx is None else 2
                continue
            if ch == "$":
                display = i + 1 < n and s[i + 1] == "$"
                open_len = 2 if display else 1
                next_ch = s[i + open_len] if i + open_len < n else None
                if not display and (next_ch is None or _is_space(next_ch)):
                    i += 1
                    continue
                at, _bad = self.find_closing(s, i + open_len, "$$" if display else "$")
                if at < 0 or at == i + open_len:
                    i += open_len
                    continue
                add_math(i, at + open_len, s[i + open_len:at], display)
                i = at + open_len
                prose_start = i
                continue
            i += 1
        flush_prose(n)
        text_out = "".join(g["text"] for g in segments)
        notes = ctx["linearized"] + ctx["flagged"] + ctx["malformed"]
        return {
            "text": text_out,
            "segments": segments,
            "linearized": ctx["linearized"],
            "flagged": ctx["flagged"],
            "malformed": ctx["malformed"],
            "notes": notes,
            "imageRecommended": len(notes) > 0,
        }

    def prose(self, p, ctx):
        out = []
        i = 0
        n = len(p)
        while i < n:
            ch = p[i]
            if ch != "\\":
                out.append(ch)
                i += 1
                continue
            nx = p[i + 1] if i + 1 < n else None
            if nx == "$":
                out.append("$")
                i += 2
                continue
            if nx in ("(", "["):
                close = "\\" + (")" if nx == "(" else "]")
                at, _ = self.find_closing(p, i + 2, close)
                if at >= 0:
                    out.append(resolve_environments(self.math(p[i + 2:at], ctx, 0)))
                    i = at + 2
                    continue
                ctx["malformed"].append({"kind": "unclosed-delimiter", "source": "\\" + nx, "message": "\\%s has no matching %s; kept as source." % (nx, close)})
                out.append("\\" + nx)
                i += 2
                continue
            if nx in (")", "]"):
                ctx["malformed"].append({"kind": "stray-delimiter", "source": "\\" + nx, "message": "\\%s without opening delimiter; kept as source." % nx})
                out.append("\\" + nx)
                i += 2
                continue
            m = _CMD_WORD.match(p, i)
            if not m:
                if nx is not None and nx in self.symbols and nx in "{}$&#_%":
                    out.append(self.symbols[nx])
                    i += 2
                    continue
                out.append(ch)
                i += 1
                continue
            name = m.group(1)
            known = (name in self.symbols or name in self.functions or name in self.t["alphabets"] or name in self.t["accents"]
                     or name in self.t["spacing"]
                     or name in ("frac", "dfrac", "tfrac", "cfrac", "sqrt", "binom", "dbinom", "tbinom", "left", "right", "text",
                                 "mathrm", "operatorname", "overset", "underset", "stackrel", "not", "boxed"))
            if not known:
                ua = self.read_arg(p, i + len(m.group(0)))
                if ua and ua.get("group") and i + len(m.group(0)) < n and p[i + len(m.group(0))] == "{":
                    usrc = p[i:ua["end"]]
                    ctx["flagged"].append({"kind": "unsupported", "source": usrc, "text": usrc,
                                           "message": "\\%s is not supported; kept as LaTeX source. Use the image for this part." % name})
                    out.append(usrc)
                    i = ua["end"]
                    continue
                out.append(m.group(0))
                i += len(m.group(0))
                continue
            piece, j = self.command(p, i, ctx, 0)
            while j < n and p[j] in ("^", "_"):
                arg = self.read_arg(p, j + 1)
                if not arg:
                    break
                piece += self.script(p[j], arg["raw"], ctx, 0)
                j = arg["end"]
            out.append(resolve_environments(piece))
            i = j
        return "".join(out)


_JS_WS = "\t\n\x0b\x0c\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"


def _js_trim(s):
    return s.strip(_JS_WS)


def _is_simple_atom(s):
    cps = list(s)
    if not cps:
        return False
    if len(cps) == 1:
        return True
    if re.fullmatch(r"[0-9]+(\.[0-9]+)?", s):
        return True
    if re.fullmatch(r"[A-Za-z][\u2080-\u2089\u2090-\u209c\u1d62-\u1d6a]*", s):
        return True
    if re.fullmatch(r"[A-Za-z\u0370-\u03ff][\u2070-\u209f\u1d2c-\u1d6a\u00b2\u00b3\u00b9\u2032]+", s):
        return True
    return False


def _balanced_outer(s, o, c):
    d = 0
    for k, ch in enumerate(s):
        if ch == o:
            d += 1
        elif ch == c:
            d -= 1
            if d == 0 and k < len(s) - 1:
                return False
    return d == 0


def _wrap_if_needed(s):
    s = _js_trim(s)
    if _is_simple_atom(s):
        return s
    if re.fullmatch(r"\(.*\)", s, re.S) and _balanced_outer(s, "(", ")"):
        return s
    return "(" + s + ")"


def resolve_environments(s):
    guard = 0
    while ENV_OPEN in s and guard < 1000:
        guard += 1
        opn = s.rfind(ENV_OPEN)
        close = s.find(ENV_CLOSE, opn)
        if close < 0:
            s = s[:opn] + s[opn + 1:]
            continue
        inner = s[opn + 1:close]
        colon = inner.find(":")
        rows = [r.split("\u00a0\u00a0") for r in inner[colon + 1:].split("\u23ce")]
        widths = []
        for r in rows:
            for k, c in enumerate(r):
                while len(widths) <= k:
                    widths.append(0)
                widths[k] = max(widths[k], len(c))
        lines = []
        for r in rows:
            cells = []
            for k, c in enumerate(r):
                if k == len(r) - 1:
                    cells.append(c)
                else:
                    cells.append(c + " " * max(0, widths[k] - len(c)))
            lines.append("   ".join(cells))
        s = s[:opn] + "\n".join(lines) + s[close + 1:]
    return s.replace(CELL, " ")


def load_tables(path=DEFAULT_TABLES):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


# ---------- X weighted character count (twitter-text v3 rules) ----------
# Rules from https://docs.x.com/fundamentals/counting-characters and the
# twitter-text v3 configuration: NFC; code points in the ranges below weigh 1,
# everything else weighs 2; each emoji sequence weighs 2; each URL weighs 23.
WEIGHT_RANGES = ((0, 4351), (8192, 8205), (8208, 8223), (8242, 8247))


def _utf16_regex_to_codepoint_class(src):
    """Turn twemoji-parser's UTF-16 surrogate regex into a Python regex over code points."""
    out = []
    i = 0
    n = len(src)

    def read_unit(k):
        if src.startswith("\\u", k):
            return int(src[k + 2:k + 6], 16), k + 6
        return ord(src[k]), k + 1

    while i < n:
        c = src[i]
        if c == "[":
            # character class of low surrogates following a high surrogate, or BMP chars
            j = i + 1
            items = []
            while src[j] != "]":
                u, j2 = read_unit(j)
                if src[j2] == "-" and src[j2 + 1] != "]":
                    v, j3 = read_unit(j2 + 1)
                    items.append((u, v))
                    j = j3
                else:
                    items.append((u, u))
                    j = j2
            j += 1
            if out and out[-1][0] == "high":
                hi = out.pop()[1]
                parts = []
                for a, b in items:
                    lo1 = 0x10000 + ((hi - 0xD800) << 10) + (a - 0xDC00)
                    lo2 = 0x10000 + ((hi - 0xD800) << 10) + (b - 0xDC00)
                    parts.append(chr(lo1) if lo1 == lo2 else "%s-%s" % (chr(lo1), chr(lo2)))
                out.append(("txt", "[" + "".join(parts) + "]"))
            else:
                parts = [chr(a) if a == b else "%s-%s" % (chr(a), chr(b)) for a, b in items]
                out.append(("txt", "[" + "".join(parts) + "]"))
            i = j
            continue
        if c == "\\":
            u, j = read_unit(i)
            if 0xD800 <= u <= 0xDBFF:
                out.append(("high", u))
            elif 0xDC00 <= u <= 0xDFFF:
                if out and out[-1][0] == "high":
                    hi = out.pop()[1]
                    out.append(("txt", chr(0x10000 + ((hi - 0xD800) << 10) + (u - 0xDC00))))
                else:
                    raise ValueError("lone low surrogate in emoji regex")
            else:
                out.append(("txt", "\\u%04x" % u))
            i = j
            continue
        out.append(("txt", c))
        i += 1
    if any(k == "high" for k, _ in out):
        raise ValueError("lone high surrogate in emoji regex")
    return "".join(t for _, t in out)


def load_emoji_regex(path):
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    return re.compile(_utf16_regex_to_codepoint_class(data["emoji"]))


def _utf16_len(s):
    return len(s.encode("utf-16-le")) // 2


def _to_cp_index(s, u16_index):
    """Convert a UTF-16 code-unit index into a Python (code point) index."""
    return len(s.encode("utf-16-le")[: 2 * u16_index].decode("utf-16-le", "ignore"))


class UrlExtractor:
    """Port of twitter-text extractUrlsWithIndices (v3 defaults), using its regex sources."""

    def __init__(self, regexen):
        def rx(name):
            flags = re.I if "i" in regexen[name]["flags"] else 0
            return re.compile(regexen[name]["source"], flags)
        self.extract = rx("extractUrl")
        self.ascii_domain = rx("validAsciiDomain")
        self.invalid_before = rx("invalidUrlWithoutProtocolPrecedingChars")
        self.tco = rx("validTcoUrl")

    def spans(self, text):
        """Return URL spans as (start, end) in code-point indices of the NFC text."""
        if not text or "." not in text:
            return []
        urls = []
        pos = 0
        n16 = _utf16_len(text)
        while pos <= len(text):
            m = self.extract.search(text, pos)
            if not m:
                break
            before = m.group(2) or ""
            url = m.group(3)
            protocol = m.group(4)
            domain = m.group(5)
            path = m.group(7)
            end16 = _utf16_len(text[: m.end()])
            start16 = end16 - _utf16_len(url)
            if end16 == _utf16_len(text[: m.start()]):
                pos = m.start() + 1
                continue
            pos = m.end()
            start = _to_cp_index(text, start16)
            end = _to_cp_index(text, end16)
            if not protocol:
                if self.invalid_before.search(before):
                    continue
                last = None
                ascii_end = 0
                for am in self.ascii_domain.finditer(domain):
                    a_start = domain.index(am.group(0), ascii_end)
                    ascii_end = a_start + len(am.group(0))
                    s0 = start + a_start
                    last = [s0, start + ascii_end]
                    urls.append(last)
                if last is None:
                    continue
                if path:
                    last[1] = end
            else:
                if self.tco.match(url):
                    tm = self.tco.match(url)
                    slug = tm.group(1) if tm.groups() else None
                    if slug and _utf16_len(slug) > 40:
                        continue
                    matched = tm.group(0)
                    end = start + len(matched)
                urls.append([start, end])
        return [(a, b) for a, b in urls]


def weighted_length(text, url_spans, emoji_re):
    s = unicodedata.normalize("NFC", text)
    spans = []
    for a, b in url_spans:
        spans.append((a, b, 23))
    if emoji_re is not None:
        for m in emoji_re.finditer(s):
            if m.end() > m.start():
                spans.append((m.start(), m.end(), 2))
    spans.sort(key=lambda x: x[0])
    total = 0
    i = 0
    n = len(s)
    k = 0
    while i < n:
        while k < len(spans) and spans[k][0] < i:
            k += 1
        if k < len(spans) and spans[k][0] == i:
            a, b, w = spans[k]
            total += w
            i = max(b, a + 1)
            continue
        cp = ord(s[i])
        w = 2
        for a, b in WEIGHT_RANGES:
            if a <= cp <= b:
                w = 1
                break
        total += w
        i += 1
    return total


def main(argv=None):
    ap = argparse.ArgumentParser(description="Convert LaTeX in a post to Unicode plain text (offline).")
    sub = ap.add_subparsers(dest="cmd")
    c = sub.add_parser("convert", help="convert a post (FILE or stdin)")
    c.add_argument("file", nargs="?", help="input file (default: stdin)")
    c.add_argument("--text", action="store_true", help="print only the converted text")
    c.add_argument("--tables", default=DEFAULT_TABLES, help="path to shared/symbols.json")
    w = sub.add_parser("count", help="X weighted character count for FILE, argument, or stdin")
    w.add_argument("text", nargs="?")
    w.add_argument("--file")
    k = sub.add_parser("cases", help="run shared/cases.json and print JSON results (used by tests)")
    k.add_argument("cases", nargs="?", default=os.path.join(ROOT, "shared", "cases.json"))
    args = ap.parse_args(argv)
    if args.cmd == "convert":
        data = open(args.file, encoding="utf-8").read() if args.file else sys.stdin.read()
        res = Converter(load_tables(args.tables)).convert(data)
        if args.text:
            sys.stdout.write(res["text"] + "\n")
        else:
            json.dump(res, sys.stdout, ensure_ascii=False, indent=1)
            sys.stdout.write("\n")
        return 0
    if args.cmd == "count":
        if args.file:
            text = open(args.file, encoding="utf-8").read()
        elif args.text is not None:
            text = args.text
        else:
            text = sys.stdin.read()
        regexen = json.load(open(os.path.join(ROOT, "shared", "twitter-regexen.json"), encoding="utf-8"))
        import unicodedata as _u
        spans = UrlExtractor(regexen).spans(_u.normalize("NFC", text))
        weighted = weighted_length(text, spans, load_emoji_regex(os.path.join(ROOT, "shared", "emoji-regex.json")))
        json.dump({"weighted": weighted, "codePoints": len(text), "limit": 280}, sys.stdout)
        sys.stdout.write("\n")
        return 0
    if args.cmd == "cases":
        conv = Converter(load_tables())
        with open(args.cases, encoding="utf-8") as fh:
            cases = json.load(fh)["cases"]
        out = []
        for case in cases:
            r = conv.convert(case["input"])
            out.append({"id": case["id"], "text": r["text"], "linearized": len(r["linearized"]),
                        "flagged": len(r["flagged"]), "malformed": len(r["malformed"])})
        json.dump(out, sys.stdout, ensure_ascii=False)
        return 0
    ap.print_help()
    return 2


if __name__ == "__main__":
    sys.exit(main())
