/*
 * latex-for-x converter: turns a post mixing prose and LaTeX into Unicode plain text.
 * Shared by the web app (browser), the Node tests, and mirrored by scripts/latex_for_x.py.
 * The symbol tables live in shared/symbols.json (single source of truth).
 * Works as a classic script (global LatexForX) and as a CommonJS module.
 *
 * Output guarantee: maths is either mapped to Unicode, written in a readable
 * linear form (listed in "linearized"), or kept as its original LaTeX source
 * (listed in "flagged"). Nothing is silently dropped.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.LatexForX = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var ENV_OPEN = "\u27e6";
  var ENV_CLOSE = "\u27e7";
  var CELL = "\u27e8";

  function Converter(tables) {
    this.t = tables;
    this.symbols = tables.symbols;
    this.functions = {};
    tables.functions.forEach(function (f) { this.functions[f] = true; }, this);
  }

  // ---------- small helpers ----------
  function isLetter(ch) { return /[A-Za-z]/.test(ch); }
  function codePoints(s) { return Array.from(s); }

  Converter.prototype.note = function (ctx, list, kind, source, text, message) {
    ctx[list].push({ kind: kind, source: source, text: text, message: message });
  };

  // ---------- argument reading (on a math string) ----------
  // Reads one TeX argument starting at i (skipping spaces). Returns {raw, start, end} or null.
  Converter.prototype.readArg = function (s, i) {
    while (i < s.length && (s[i] === " " || s[i] === "\t" || s[i] === "\n")) i++;
    if (i >= s.length) return null;
    var start = i;
    if (s[i] === "{") {
      var depth = 0;
      for (var j = i; j < s.length; j++) {
        if (s[j] === "\\") { j++; continue; }
        if (s[j] === "{") depth++;
        else if (s[j] === "}") { depth--; if (depth === 0) return { raw: s.slice(i + 1, j), start: start, end: j + 1, group: true }; }
      }
      return { raw: s.slice(i + 1), start: start, end: s.length, group: true, unclosed: true };
    }
    if (s[i] === "\\") {
      var m = /^\\([A-Za-z]+|[\s\S])/.exec(s.slice(i));
      return { raw: m[0], start: start, end: i + m[0].length };
    }
    return { raw: s[i], start: start, end: i + 1 };
  };

  Converter.prototype.readOptional = function (s, i) {
    while (i < s.length && s[i] === " ") i++;
    if (s[i] !== "[") return null;
    var depth = 0;
    for (var j = i + 1; j < s.length; j++) {
      if (s[j] === "\\") { j++; continue; }
      if (s[j] === "{") depth++;
      else if (s[j] === "}") depth--;
      else if (s[j] === "]" && depth === 0) return { raw: s.slice(i + 1, j), end: j + 1 };
    }
    return null;
  };

  // ---------- math conversion ----------
  // Converts a math source string. Returns a string that may contain environment markers.
  Converter.prototype.math = function (s, ctx, depth) {
    depth = depth || 0;
    if (depth > 64) { ctx.malformed.push({ kind: "too-deep", source: s, message: "Nesting is too deep; kept as source." }); return s; }
    var out = "";
    var i = 0;
    while (i < s.length) {
      var ch = s[i];
      if (ch === "\\") {
        var r = this.command(s, i, ctx, depth);
        out += r.text; i = r.end; continue;
      }
      if (ch === "^" || ch === "_") {
        var arg = this.readArg(s, i + 1);
        if (!arg) { // trailing ^ or _
          ctx.malformed.push({ kind: "missing-script", source: ch, message: "'" + ch + "' has nothing after it; kept as source." });
          out += ch; i++; continue;
        }
        if (arg.unclosed) ctx.malformed.push({ kind: "unclosed-brace", source: s.slice(i, arg.end), message: "Unclosed '{' in script; kept as source." });
        if (arg.unclosed) { out += s.slice(i, arg.end); i = arg.end; continue; }
        out += this.script(ch, arg.raw, ctx, depth);
        i = arg.end; continue;
      }
      if (ch === "{") {
        var g = this.readArg(s, i);
        if (g.unclosed) {
          ctx.malformed.push({ kind: "unclosed-brace", source: s.slice(i), message: "Unclosed '{'; braces are unbalanced." });
          out += this.math(g.raw, ctx, depth + 1); i = g.end; continue;
        }
        out += this.math(g.raw, ctx, depth + 1); i = g.end; continue;
      }
      if (ch === "}") {
        ctx.malformed.push({ kind: "stray-brace", source: "}", message: "Extra '}' with no matching '{'; kept as source." });
        out += "}"; i++; continue;
      }
      if (ch === "'") {
        var primes = "";
        while (s[i] === "'") { primes += "\u2032"; i++; }
        out += primes; continue;
      }
      if (ch === "~") { out += " "; i++; continue; }
      if (ch === "-") { out += "\u2212"; i++; continue; }
      if (ch === "&") { out += CELL; i++; continue; }
      if (ch === "$") { out += ""; i++; continue; }
      out += ch; i++;
    }
    return out;
  };

  Converter.prototype.script = function (kind, raw, ctx, depth) {
    var inner = this.math(raw, ctx, depth + 1);
    var map = kind === "^" ? this.t.superscript : this.t.subscript;
    var cps = codePoints(inner);
    var ok = cps.length > 0 && !hasMarkers(inner);
    var mapped = "";
    for (var k = 0; ok && k < cps.length; k++) {
      var c = cps[k];
      if (c === "\u2212") c = "-";
      if (Object.prototype.hasOwnProperty.call(map, c)) mapped += map[c];
      else ok = false;
    }
    var marker = kind === "^" ? "^" : "_";
    if (ok) return mapped;
    if (cps.length === 0) return "";
    var simple = cps.length === 1 || /^[A-Za-z0-9]+$/.test(inner);
    var text = simple ? marker + inner : marker + "(" + inner + ")";
    var missing = cps.filter(function (c) { return !Object.prototype.hasOwnProperty.call(map, c === "\u2212" ? "-" : c); });
    var why = hasMarkers(inner) ? "contains a structure Unicode cannot script"
      : "Unicode has no " + (kind === "^" ? "superscript" : "subscript") + " form for " + missing.map(function (c) { return "'" + c + "'"; }).join(", ");
    this.note(ctx, "linearized", "script", marker + (raw.length === 1 ? raw : "{" + raw + "}"), text,
      (kind === "^" ? "Superscript" : "Subscript") + " written inline because " + why + ".");
    return text;
  };

  function hasMarkers(s) { return s.indexOf(ENV_OPEN) >= 0 || s.indexOf(CELL) >= 0; }

  // Linear fraction / binomial helpers
  function isSimpleAtom(s) {
    var cps = codePoints(s);
    if (cps.length === 0) return false;
    if (cps.length === 1) return true;
    if (/^[0-9]+(\.[0-9]+)?$/.test(s)) return true;
    if (/^[A-Za-z][\u2080-\u2089\u2090-\u209c\u1d62-\u1d6a]*$/.test(s)) return true;
    if (/^[A-Za-z\u0370-\u03ff][\u2070-\u209f\u1d2c-\u1d6a\u00b2\u00b3\u00b9\u2032]+$/.test(s)) return true;
    if (/^[\u2070-\u209f\u00b2\u00b3\u00b9]+$/.test(s)) return false;
    return false;
  }
  function wrapIfNeeded(s) {
    s = s.trim();
    if (isSimpleAtom(s)) return s;
    if (/^\(.*\)$/.test(s) && balancedOuter(s, "(", ")")) return s;
    return "(" + s + ")";
  }
  function balancedOuter(s, o, c) {
    var d = 0;
    for (var i = 0; i < s.length; i++) {
      if (s[i] === o) d++;
      else if (s[i] === c) { d--; if (d === 0 && i < s.length - 1) return false; }
    }
    return d === 0;
  }

  Converter.prototype.command = function (s, i, ctx, depth) {
    var self = this;
    var m = /^\\([A-Za-z]+|[\s\S]?)/.exec(s.slice(i));
    var name = m[1];
    var end = i + m[0].length;
    var srcOf = function (e) { return s.slice(i, e); };
    var keep = function (e, kind, message) {
      var src = srcOf(e);
      ctx.flagged.push({ kind: kind || "unsupported", source: src, text: src, message: message || ("\\" + name + " has no plain-text form here; kept as LaTeX source. Use the image for this part.") });
      return { text: src, end: e };
    };
    if (name === undefined || name === "") return { text: "\\", end: i + 1 };

    // line breaks
    if (name === "\\") return { text: "\n", end: end };
    if (name === "\\*") return { text: "\n", end: end };

    // escaped literals and spacing
    if (Object.prototype.hasOwnProperty.call(this.t.spacing, name) && name.length === 1 && !isLetter(name)) {
      return { text: this.t.spacing[name], end: end };
    }
    if (Object.prototype.hasOwnProperty.call(this.t.spacing, name) && isLetter(name[0])) {
      return { text: this.t.spacing[name], end: end };
    }
    if (Object.prototype.hasOwnProperty.call(this.symbols, name) && !(name.length > 1 && isLetter(name[0]) === false)) {
      return { text: this.symbols[name], end: end };
    }

    if (this.functions[name]) {
      var fname = name === "bmod" || name === "pmod" ? "mod" : name;
      var after = "";
      if (name === "pmod") {
        var pa = this.readArg(s, end);
        if (pa) { var innerP = this.math(pa.raw, ctx, depth + 1); return { text: "(mod " + innerP + ")", end: pa.end }; }
      }
      if (end < s.length && isLetter(s[end])) after = " ";
      return { text: fname + after, end: end };
    }

    if (name === "left" || name === "right" || name === "middle") {
      var j = end;
      while (j < s.length && s[j] === " ") j++;
      if (s[j] === ".") return { text: "", end: j + 1 };
      if (s[j] === "\\") {
        var dm = /^\\([A-Za-z]+|[\s\S])/.exec(s.slice(j));
        var dn = dm[1];
        if (Object.prototype.hasOwnProperty.call(this.symbols, dn)) return { text: this.symbols[dn], end: j + dm[0].length };
        if (this.t.size_commands.indexOf(dn) >= 0) return this.command(s, j, ctx, depth);
        return { text: "\\" + dn, end: j + dm[0].length };
      }
      return { text: s[j] || "", end: j + 1 };
    }
    if (this.t.size_commands.indexOf(name) >= 0) return { text: "", end: end };
    if (this.t.style_commands.indexOf(name) >= 0) return { text: "", end: end };

    // fractions
    if (name === "frac" || name === "dfrac" || name === "tfrac" || name === "cfrac") {
      var a1 = this.readArg(s, end);
      var a2 = a1 ? this.readArg(s, a1.end) : null;
      if (!a1 || !a2) return keep(a1 ? a1.end : end, "malformed", "\\" + name + " needs two arguments; kept as source.");
      if (a1.unclosed || a2.unclosed) {
        ctx.malformed.push({ kind: "unclosed-brace", source: srcOf(a2.end), message: "Unclosed '{' in \\" + name + "." });
      }
      var n = this.math(a1.raw, ctx, depth + 1), d = this.math(a2.raw, ctx, depth + 1);
      var ft = wrapIfNeeded(n) + "/" + wrapIfNeeded(d);
      this.note(ctx, "linearized", "fraction", srcOf(a2.end), ft, "Stacked fraction written inline as a/b.");
      return { text: ft, end: a2.end };
    }
    if (name === "binom" || name === "dbinom" || name === "tbinom" || name === "choose") {
      var b1 = this.readArg(s, end);
      var b2 = b1 ? this.readArg(s, b1.end) : null;
      if (!b1 || !b2) return keep(b1 ? b1.end : end, "malformed", "\\" + name + " needs two arguments; kept as source.");
      var bn = this.math(b1.raw, ctx, depth + 1).trim(), bd = this.math(b2.raw, ctx, depth + 1).trim();
      var bt = "C(" + bn + ", " + bd + ")";
      this.note(ctx, "linearized", "binomial", srcOf(b2.end), bt, "Binomial coefficient written as C(n, k).");
      return { text: bt, end: b2.end };
    }
    if (name === "sqrt") {
      var opt = this.readOptional(s, end);
      var sa = this.readArg(s, opt ? opt.end : end);
      if (!sa) return keep(end, "malformed", "\\sqrt needs an argument; kept as source.");
      var body = this.math(sa.raw, ctx, depth + 1).trim();
      var rad = "\u221a";
      var prefixSrc = "";
      if (opt) {
        var idx = this.math(opt.raw, ctx, depth + 1).trim();
        prefixSrc = "[" + opt.raw + "]";
        if (idx === "3") rad = "\u221b";
        else if (idx === "4") rad = "\u221c";
        else {
          var sup = this.script("^", opt.raw, ctx, depth + 1);
          rad = sup + "\u221a";
        }
      }
      var st = rad + (isSimpleAtom(body) ? body : "(" + body + ")");
      return { text: st, end: sa.end };
    }

    // alphabets
    if (Object.prototype.hasOwnProperty.call(this.t.alphabets, name)) {
      var fa = this.readArg(s, end);
      if (!fa) return { text: "", end: end };
      var table = this.t.alphabets[name];
      if (name === "mathnormal") return { text: this.math(fa.raw, ctx, depth + 1), end: fa.end };
      var content = fa.raw;
      var res = "", missing = [];
      var cps2 = codePoints(content);
      for (var q = 0; q < cps2.length; q++) {
        var c2 = cps2[q];
        if (Object.prototype.hasOwnProperty.call(table, c2)) res += table[c2];
        else if (c2 === " ") res += " ";
        else { res += c2; if (/[A-Za-z0-9]/.test(c2)) missing.push(c2); }
      }
      if (missing.length && name !== "mathit") {
        this.note(ctx, "linearized", "alphabet", srcOf(fa.end), res,
          "\\" + name + " has no Unicode style for " + missing.map(function (c) { return "'" + c + "'"; }).join(", ") + "; those characters are shown plain.");
      }
      return { text: res, end: fa.end };
    }

    // accents
    if (Object.prototype.hasOwnProperty.call(this.t.accents, name)) {
      var aa = this.readArg(s, end);
      if (!aa) return keep(end, "malformed", "\\" + name + " needs an argument; kept as source.");
      var acc = this.t.accents[name];
      var base = this.math(aa.raw, ctx, depth + 1);
      var bl = codePoints(base);
      if (bl.length === 1) return { text: base + acc.single, end: aa.end };
      if (acc.multi_ok && bl.length > 1 && !hasMarkers(base)) {
        return { text: bl.map(function (c) { return c === " " ? c : c + acc.multi; }).join(""), end: aa.end };
      }
      var lt = "\\" + name + "(" + base + ")";
      this.note(ctx, "linearized", "accent", srcOf(aa.end), lt, "Accent over several characters written as \\" + name + "(...).");
      return { text: lt, end: aa.end };
    }

    // text-like commands
    if (this.t.text_commands.indexOf(name) >= 0) {
      var ta = this.readArg(s, end);
      if (!ta) return { text: "", end: end };
      var txt = ta.raw.replace(/\\([&%_#$])/g, "$1").replace(/\\ /g, " ").replace(/~/g, " ").replace(/\\textbackslash\b ?/g, "\\");
      return { text: txt, end: ta.end };
    }

    if (name === "overset" || name === "stackrel" || name === "underset") {
      var o1 = this.readArg(s, end);
      var o2 = o1 ? this.readArg(s, o1.end) : null;
      if (!o1 || !o2) return keep(o1 ? o1.end : end, "malformed", "\\" + name + " needs two arguments; kept as source.");
      var top = this.math(o1.raw, ctx, depth + 1), bot = this.math(o2.raw, ctx, depth + 1);
      var ot = name === "underset" ? bot + "_(" + top + ")" : bot + "^(" + top + ")";
      this.note(ctx, "linearized", "overset", srcOf(o2.end), ot, "\\" + name + " written inline.");
      return { text: ot, end: o2.end };
    }

    if (name === "pmod ") { /* unreachable */ }

    if (name === "begin") {
      return this.environment(s, end, ctx, depth);
    }
    if (name === "end") {
      var ea = this.readArg(s, end);
      ctx.malformed.push({ kind: "stray-end", source: srcOf(ea ? ea.end : end), message: "\\end without matching \\begin; kept as source." });
      return { text: srcOf(ea ? ea.end : end), end: ea ? ea.end : end };
    }

    if (name === "not") {
      var na = this.readArg(s, end);
      if (!na) return { text: "", end: end };
      var inner = this.math(na.raw, ctx, depth + 1);
      var neg = { "=": "\u2260", "\u2208": "\u2209", "<": "\u226e", ">": "\u226f", "\u2264": "\u2270", "\u2265": "\u2271", "\u2282": "\u2284", "\u2286": "\u2288", "\u2261": "\u2262", "\u223c": "\u2241", "\u2248": "\u2249", "\u2223": "\u2224", "\u2225": "\u2226", "\u2192": "\u219b", "\u2190": "\u219a", "\u21d2": "\u21cf" };
      if (Object.prototype.hasOwnProperty.call(neg, inner)) return { text: neg[inner], end: na.end };
      var nt = "\u0338" ? inner + "\u0338" : inner;
      return { text: nt, end: na.end };
    }

    if (name === "boxed" || name === "fbox") {
      var xa = this.readArg(s, end);
      if (!xa) return keep(end);
      return { text: "[" + this.math(xa.raw, ctx, depth + 1) + "]", end: xa.end };
    }

    // unknown command: keep the source (command plus directly attached braced arguments)
    var e2 = end;
    for (;;) {
      var k2 = e2;
      while (k2 < s.length && s[k2] === " ") k2++;
      if (s[k2] === "{") { var ga = this.readArg(s, k2); e2 = ga.end; if (ga.unclosed) break; }
      else break;
    }
    return keep(e2);
  };

  Converter.prototype.environment = function (s, end, ctx, depth) {
    var na = this.readArg(s, end);
    if (!na) {
      ctx.malformed.push({ kind: "malformed", source: "\\begin", message: "\\begin without environment name." });
      return { text: "\\begin", end: end };
    }
    var env = na.raw.trim();
    // find matching \end{env}
    var re = /\\(begin|end)\s*\{([^{}]*)\}/g;
    re.lastIndex = na.end;
    var level = 1, m, closeStart = -1, closeEnd = -1;
    while ((m = re.exec(s))) {
      if (m[2].trim() !== env) continue;
      if (m[1] === "begin") level++;
      else { level--; if (level === 0) { closeStart = m.index; closeEnd = re.lastIndex; break; } }
    }
    var bodyEnd = closeStart >= 0 ? closeStart : s.length;
    var body = s.slice(na.end, bodyEnd);
    var fullEnd = closeStart >= 0 ? closeEnd : s.length;
    var src = s.slice(end - 6, fullEnd);
    if (closeStart < 0) ctx.malformed.push({ kind: "unclosed-env", source: src, message: "\\begin{" + env + "} has no matching \\end{" + env + "}." });

    var spec = Object.prototype.hasOwnProperty.call(this.t.environments, env) ? this.t.environments[env] : undefined;
    if (spec === undefined) {
      ctx.flagged.push({ kind: "unsupported-env", source: src, text: src, message: "Environment '" + env + "' has no plain-text form; kept as LaTeX source. Use the image for this part." });
      return { text: src, end: fullEnd };
    }
    if (spec === null) {
      // equation-like wrappers: just convert the body
      return { text: this.math(body, ctx, depth + 1).trim(), end: fullEnd };
    }
    // optional column spec for array
    var bodyStart = 0;
    if (env === "array") {
      var cs = this.readArg(body, 0);
      if (cs && cs.group) body = body.slice(cs.end);
    }
    var converted = this.math(body, ctx, depth + 1);
    // split rows on newlines produced by \\ and cells on CELL markers
    var rows = converted.split("\n").map(function (r) { return r.split(CELL).map(function (c) { return c.trim(); }); });
    while (rows.length && rows[rows.length - 1].every(function (c) { return c === ""; })) rows.pop();
    while (rows.length && rows[0].every(function (c) { return c === ""; })) rows.shift();
    var text;
    if (rows.length <= 1 && env !== "cases") {
      text = spec[0] + (rows[0] || []).join(", ") + spec[1];
    } else {
      text = ENV_OPEN + env + ":" + rows.map(function (r) { return r.join("\u00a0\u00a0"); }).join("\u23ce")  + ENV_CLOSE;
      text = spec[0] + text + spec[1];
    }
    this.note(ctx, "linearized", "environment", src, "", "Environment '" + env + "' written as rows of plain text.");
    ctx._envNotes = ctx._envNotes || [];
    ctx._envNotes.push(ctx.linearized[ctx.linearized.length - 1]);
    return { text: text, end: fullEnd };
  };

  // After conversion, resolve environment markers into multi-line text with aligned columns.
  function resolveEnvironments(s) {
    // innermost first
    var guard = 0;
    while (s.indexOf(ENV_OPEN) >= 0 && guard++ < 1000) {
      var open = s.lastIndexOf(ENV_OPEN);
      var close = s.indexOf(ENV_CLOSE, open);
      if (close < 0) { s = s.slice(0, open) + s.slice(open + 1); continue; }
      var inner = s.slice(open + 1, close);
      var colon = inner.indexOf(":");
      var env = inner.slice(0, colon);
      var rows = inner.slice(colon + 1).split("\u23ce").map(function (r) { return r.split("\u00a0\u00a0"); });
      var widths = [];
      rows.forEach(function (r) { r.forEach(function (c, k) { widths[k] = Math.max(widths[k] || 0, codePoints(c).length); }); });
      var lines = rows.map(function (r) {
        return r.map(function (c, k) {
          if (k === r.length - 1) return c;
          var pad = widths[k] - codePoints(c).length;
          return c + " ".repeat(Math.max(0, pad));
        }).join("   ");
      });
      var block;
      if (env === "cases") block = lines.join("\n");
      else block = lines.join("\n");
      s = s.slice(0, open) + block + s.slice(close + 1);
    }
    return s.split(CELL).join(" ");
  }

  // ---------- document segmentation ----------
  function isSpace(ch) { return ch === " " || ch === "\t" || ch === "\n" || ch === "\r"; }

  // Finds the closing delimiter of a math span. Returns {at, bad} where bad=true means an
  // inline span met a '$' that cannot close it (e.g. a second dollar amount), so the opener is literal.
  Converter.prototype.findClosing = function (s, from, close) {
    var i = from;
    while (i < s.length) {
      if (s[i] === "\\") {
        if (close === "\\]" && s[i + 1] === "]") return { at: i, bad: false };
        if (close === "\\)" && s[i + 1] === ")") return { at: i, bad: false };
        i += 2; continue;
      }
      if (close === "$" && s[i] === "$") {
        var prev = s[i - 1];
        var next = s[i + 1];
        if (!isSpace(prev) && !(next !== undefined && /[0-9]/.test(next))) return { at: i, bad: false };
        return { at: -1, bad: true };
      }
      if (close === "$" && s[i] === "\n" && s[i + 1] === "\n") return { at: -1, bad: false }; // blank line ends inline math
      if (close === "$$" && s[i] === "$" && s[i + 1] === "$") return { at: i, bad: false };
      i++;
    }
    return { at: -1, bad: false };
  };

  Converter.prototype.convert = function (input) {
    var s = String(input == null ? "" : input).replace(/\r\n?/g, "\n");
    var ctx = { linearized: [], flagged: [], malformed: [] };
    var segments = [];
    var i = 0;
    var proseStart = 0;
    var self = this;

    function flushProse(until) {
      if (until > proseStart) {
        var p = s.slice(proseStart, until);
        var conv = self.prose(p, ctx);
        segments.push({ type: "text", source: p, text: conv });
      }
    }
    function addMath(from, to, body, display) {
      flushProse(from);
      var conv = resolveEnvironments(self.math(body, ctx, 0));
      if (display) conv = conv.trim();
      segments.push({ type: "math", display: display, source: s.slice(from, to), tex: body, text: conv });
    }

    while (i < s.length) {
      var ch = s[i];
      if (ch === "\\") {
        var nx = s[i + 1];
        if (nx === "$") { i += 2; continue; }
        if (nx === "(" || nx === "[") {
          var cl = self.findClosing(s, i + 2, "\\" + (nx === "(" ? ")" : "]"));
          if (cl.at >= 0) {
            addMath(i, cl.at + 2, s.slice(i + 2, cl.at), nx === "[");
            i = cl.at + 2; proseStart = i; continue;
          }
          i += 2; continue; // prose() reports the unmatched delimiter
        }
        var bm = /^\\begin\s*\{([^{}]*)\}/.exec(s.slice(i));
        if (bm && Object.prototype.hasOwnProperty.call(self.t.environments, bm[1].trim())) {
          var r = self.environment(s, i + 6, ctx, 0);
          flushProse(i);
          segments.push({ type: "math", display: true, source: s.slice(i, r.end), tex: s.slice(i, r.end), text: resolveEnvironments(r.text).trim() });
          i = r.end; proseStart = i; continue;
        }
        i += nx === undefined ? 1 : 2; continue;
      }
      if (ch === "$") {
        var display = s[i + 1] === "$";
        var openLen = display ? 2 : 1;
        var nextCh = s[i + openLen];
        if (!display && (nextCh === undefined || isSpace(nextCh))) { i++; continue; }
        var found = self.findClosing(s, i + openLen, display ? "$$" : "$");
        if (found.at < 0 || found.at === i + openLen) { i += openLen; continue; }
        addMath(i, found.at + openLen, s.slice(i + openLen, found.at), display);
        i = found.at + openLen; proseStart = i; continue;
      }
      i++;
    }
    flushProse(s.length);
    return this.finish(s, segments, ctx);
  };

  Converter.prototype.finish = function (s, segments, ctx) {
    var text = segments.map(function (g) { return g.text; }).join("");
    var notes = ctx.linearized.concat(ctx.flagged, ctx.malformed);
    return {
      text: text,
      segments: segments,
      linearized: ctx.linearized,
      flagged: ctx.flagged,
      malformed: ctx.malformed,
      notes: notes,
      imageRecommended: notes.length > 0
    };
  };

  // Prose: copy text, but convert bare LaTeX commands (\alpha, \frac{a}{b}, \mathbb{R}).
  // Also handles \( \) and \[ \] which start with a backslash.
  Converter.prototype.prose = function (p, ctx) {
    var out = "";
    var i = 0;
    while (i < p.length) {
      var ch = p[i];
      if (ch !== "\\") { out += ch; i++; continue; }
      var nx = p[i + 1];
      if (nx === "$") { out += "$"; i += 2; continue; }
      if (nx === "(" || nx === "[") {
        var close = "\\" + (nx === "(" ? ")" : "]");
        var at = this.findClosing(p, i + 2, close);
        if (at >= 0) {
          var body = p.slice(i + 2, at);
          out += resolveEnvironments(this.math(body, ctx, 0));
          i = at + 2; continue;
        }
        ctx.malformed.push({ kind: "unclosed-delimiter", source: "\\" + nx, message: "\\" + nx + " has no matching " + close + "; kept as source." });
        out += "\\" + nx; i += 2; continue;
      }
      if (nx === ")" || nx === "]") {
        ctx.malformed.push({ kind: "stray-delimiter", source: "\\" + nx, message: "\\" + nx + " without opening delimiter; kept as source." });
        out += "\\" + nx; i += 2; continue;
      }
      var m = /^\\([A-Za-z]+)/.exec(p.slice(i));
      if (!m) {
        // \\ or \ followed by punctuation in prose: keep as typed, except known escaped symbols like \% \&
        if (nx !== undefined && Object.prototype.hasOwnProperty.call(this.symbols, nx) && "{}$&#_%".indexOf(nx) >= 0) { out += this.symbols[nx]; i += 2; continue; }
        out += ch; i++; continue;
      }
      var name = m[1];
      var known = Object.prototype.hasOwnProperty.call(this.symbols, name) || this.functions[name] ||
        Object.prototype.hasOwnProperty.call(this.t.alphabets, name) || Object.prototype.hasOwnProperty.call(this.t.accents, name) ||
        Object.prototype.hasOwnProperty.call(this.t.spacing, name) ||
        ["frac","dfrac","tfrac","cfrac","sqrt","binom","dbinom","tbinom","left","right","text","mathrm","operatorname","overset","underset","stackrel","not","boxed"].indexOf(name) >= 0;
      if (!known) {
        // Unknown command in prose. If it carries a braced argument it is almost certainly LaTeX:
        // keep it verbatim and flag it. Otherwise (e.g. \Users in a path, \n) leave prose alone.
        var ua = this.readArg(p, i + m[0].length);
        if (ua && ua.group && p[i + m[0].length] === "{") {
          var usrc = p.slice(i, ua.end);
          ctx.flagged.push({ kind: "unsupported", source: usrc, text: usrc, message: "\\" + name + " is not supported; kept as LaTeX source. Use the image for this part." });
          out += usrc; i = ua.end; continue;
        }
        out += m[0]; i += m[0].length; continue;
      }
      // convert this command plus attached scripts
      var r = this.command(p, i, ctx, 0);
      var piece = r.text;
      var j = r.end;
      while (j < p.length && (p[j] === "^" || p[j] === "_")) {
        var arg = this.readArg(p, j + 1);
        if (!arg) break;
        piece += this.script(p[j], arg.raw, ctx, 0);
        j = arg.end;
      }
      out += resolveEnvironments(piece);
      i = j;
    }
    return out;
  };

  // ---------- character counting (X weighted length) ----------
  // Uses the vendored official twitter-text library (v3 rules) when present.
  function countCharacters(text, twitterText) {
    var lib = twitterText || (typeof globalThis !== "undefined" ? globalThis.TwitterText : null);
    var cps = codePoints(String(text)).length;
    if (lib && typeof lib.parseTweet === "function") {
      var r = lib.parseTweet(String(text));
      return { weighted: r.weightedLength, codePoints: cps, limit: 280, valid: r.valid, method: "twitter-text" };
    }
    return { weighted: null, codePoints: cps, limit: 280, valid: null, method: "unavailable" };
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function intentUrl(text) {
    return "https://x.com/intent/tweet?text=" + encodeURIComponent(text);
  }

  return {
    create: function (tables) { return new Converter(tables); },
    countCharacters: countCharacters,
    escapeHtml: escapeHtml,
    intentUrl: intentUrl,
    version: "0.1.0"
  };
});
