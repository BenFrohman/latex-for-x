/* LaTeX for X app logic. Runs entirely in the browser; no network calls except loading its own cached files. */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var input = $("input");
  var output = $("output");
  var countEl = $("count");
  var notesCard = $("notesCard");
  var notesEl = $("notes");
  var statusEl = $("status");
  var imgStatus = $("imgStatus");
  var copyBtn = $("copyBtn");
  var openX = $("openX");
  var preview = $("preview");
  var previewEmpty = $("previewEmpty");
  var downloadBtn = $("downloadBtn");
  var shareBtn = $("shareBtn");

  var converter = LatexForX.create(window.LATEX_FOR_X_TABLES);
  var state = { result: null, png: null, theme: "dark", katexCss: null, renderSeq: 0 };
  var STORE_KEY = "latex-for-x:draft";

  var EXAMPLE = "Euler's identity: $e^{i\\pi} + 1 = 0$.\n\nFor $x \\in \\mathbb{R}$, $r_1^2 + r_2^2 \\le 1$, and\n$$\\int_0^1 \\frac{x^2}{\\sqrt{1-x}}\\,dx$$\nCosts $5 and $10 are not math.";

  function setStatus(el, msg) { el.textContent = msg || ""; }

  // ---------- text output ----------
  function renderText(result) {
    output.textContent = result.text; // textContent: input can never inject HTML
    var c = LatexForX.countCharacters(result.text, window.TwitterText);
    if (c.weighted === null) {
      countEl.textContent = c.codePoints + " chars";
    } else {
      countEl.textContent = c.weighted + " / " + c.limit;
      countEl.classList.toggle("over", c.weighted > c.limit);
    }
    openX.setAttribute("href", LatexForX.intentUrl(result.text));
    var hasText = result.text.length > 0;
    copyBtn.disabled = !hasText;
    openX.setAttribute("aria-disabled", hasText ? "false" : "true");
  }

  function renderNotes(result) {
    notesEl.textContent = "";
    var items = [];
    result.linearized.forEach(function (n) { items.push(["lin", n]); });
    result.flagged.forEach(function (n) { items.push(["flag", n]); });
    result.malformed.forEach(function (n) { items.push(["bad", n]); });
    if (!items.length) { notesCard.hidden = true; return; }
    notesCard.hidden = false;
    items.forEach(function (pair) {
      var li = document.createElement("li");
      li.className = pair[0];
      var label = document.createElement("strong");
      label.textContent = pair[0] === "lin" ? "Written inline: " : pair[0] === "flag" ? "Kept as LaTeX: " : "Check syntax: ";
      li.appendChild(label);
      var code = document.createElement("code");
      code.textContent = pair[1].source;
      li.appendChild(code);
      li.appendChild(document.createTextNode(" " + pair[1].message));
      notesEl.appendChild(li);
    });
    if (result.flagged.length) {
      var li2 = document.createElement("li");
      li2.className = "flag";
      li2.textContent = "Parts kept as LaTeX will show their source in the text. The image below typesets them properly.";
      notesEl.appendChild(li2);
    }
  }

  // ---------- image rendering ----------
  var THEMES = {
    dark: { bg: "#0a0e10", fg: "#e8f0ec", border: "#1f3b2f", accent: "#2fd18b" },
    light: { bg: "#ffffff", fg: "#0b1210", border: "#cfe6da", accent: "#0f8a57" }
  };

  function loadKatexCss() {
    if (state.katexCss) return Promise.resolve(state.katexCss);
    return fetch("vendor/katex/katex-inline.css").then(function (r) { return r.text(); }).then(function (t) {
      state.katexCss = t; return t;
    });
  }

  // Split a prose segment into plain runs and bare LaTeX command runs (which KaTeX can typeset).
  function splitBare(src) {
    var runs = [];
    var i = 0, plain = "";
    var tables = window.LATEX_FOR_X_TABLES;
    function known(name) {
      return Object.prototype.hasOwnProperty.call(tables.symbols, name) || tables.functions.indexOf(name) >= 0 ||
        Object.prototype.hasOwnProperty.call(tables.alphabets, name) || Object.prototype.hasOwnProperty.call(tables.accents, name) ||
        ["frac", "dfrac", "tfrac", "sqrt", "binom", "left", "not", "overset", "underset", "stackrel"].indexOf(name) >= 0;
    }
    function readGroupEnd(s, j) {
      // consume following {...} groups, [..] and ^/_ scripts
      var changed = true;
      while (changed) {
        changed = false;
        while (s[j] === " ") { if (/^\s*[{\[^_]/.test(s.slice(j))) { j++; } else break; }
        if (s[j] === "{") {
          var d = 0;
          for (var k = j; k < s.length; k++) {
            if (s[k] === "\\") { k++; continue; }
            if (s[k] === "{") d++;
            else if (s[k] === "}") { d--; if (d === 0) { j = k + 1; changed = true; break; } }
          }
          if (d !== 0) return s.length;
        } else if (s[j] === "[") {
          var e = s.indexOf("]", j);
          if (e >= 0) { j = e + 1; changed = true; }
        } else if (s[j] === "^" || s[j] === "_") {
          j++;
          if (s[j] === "{") { continue; }
          if (s[j] === "\\") { var m2 = /^\\([A-Za-z]+|[\s\S])/.exec(s.slice(j)); j += m2 ? m2[0].length : 1; changed = true; }
          else if (j < s.length) { j++; changed = true; }
        }
      }
      return j;
    }
    while (i < src.length) {
      if (src[i] === "\\") {
        var m = /^\\([A-Za-z]+)/.exec(src.slice(i));
        if (m && known(m[1])) {
          var end = readGroupEnd(src, i + m[0].length);
          // include \left...\right pairs
          if (m[1] === "left") {
            var rIdx = src.indexOf("\\right", end);
            if (rIdx >= 0) end = readGroupEnd(src, rIdx + 6);
          }
          if (plain) { runs.push({ type: "text", text: plain }); plain = ""; }
          var tex = src.slice(i, end);
          if (m[1] === "left") tex = tex.replace(/^\\left\s*/, "").length ? tex : tex;
          runs.push({ type: "bare", tex: tex });
          i = end; continue;
        }
        if (src[i + 1] === "$") { plain += "$"; i += 2; continue; }
        var sym = src[i + 1];
        if (sym && "{}$&#_%".indexOf(sym) >= 0) { plain += sym; i += 2; continue; }
      }
      plain += src[i]; i++;
    }
    if (plain) runs.push({ type: "text", text: plain });
    return runs;
  }

  function katexSpan(tex, display) {
    var span = document.createElement(display ? "div" : "span");
    if (display) span.style.textAlign = "center";
    try {
      span.innerHTML = katex.renderToString(tex, { displayMode: !!display, throwOnError: false, trust: false, strict: "ignore", output: "html" });
    } catch (e) {
      span.textContent = tex;
    }
    return span;
  }

  function buildCard(result, themeName) {
    var th = THEMES[themeName];
    var card = document.createElement("div");
    card.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
    card.style.cssText = "display:inline-block;box-sizing:border-box;width:680px;padding:36px 40px;background:" + th.bg +
      ";color:" + th.fg + ";font:30px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,'Noto Sans',sans-serif;" +
      "border-top:6px solid " + th.accent + ";";
    result.segments.forEach(function (seg) {
      if (seg.type === "math") {
        if (seg.display) {
          var d = katexSpan(seg.tex, true);
          d.style.margin = "14px 0";
          card.appendChild(d);
        } else {
          card.appendChild(katexSpan(seg.tex, false));
        }
        return;
      }
      splitBare(seg.source).forEach(function (run) {
        if (run.type === "bare") { card.appendChild(katexSpan(run.tex, false)); return; }
        var s = document.createElement("span");
        s.style.whiteSpace = "pre-wrap";
        s.textContent = run.text;
        card.appendChild(s);
      });
    });
    return card;
  }

  function renderPng(result, themeName) {
    return loadKatexCss().then(function (css) {
      var holder = document.createElement("div");
      holder.style.cssText = "position:absolute;left:-10000px;top:0;";
      var card = buildCard(result, themeName);
      holder.appendChild(card);
      document.body.appendChild(holder);
      return document.fonts.ready.then(function () {
        var rect = card.getBoundingClientRect();
        var w = Math.ceil(rect.width), h = Math.ceil(rect.height);
        var html = new XMLSerializer().serializeToString(card);
        document.body.removeChild(holder);
        var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><foreignObject width="100%" height="100%">' +
          '<div xmlns="http://www.w3.org/1999/xhtml"><style><![CDATA[' + css + ']]></style>' + html + '</div></foreignObject></svg>';
        return new Promise(function (resolve, reject) {
          var img = new Image();
          img.onload = function () {
            var scale = 2;
            var canvas = document.createElement("canvas");
            canvas.width = w * scale; canvas.height = h * scale;
            var ctx = canvas.getContext("2d");
            ctx.scale(scale, scale);
            ctx.drawImage(img, 0, 0, w, h);
            canvas.toBlob(function (blob) {
              if (!blob) { reject(new Error("PNG export failed")); return; }
              resolve({ blob: blob, width: canvas.width, height: canvas.height });
            }, "image/png");
          };
          img.onerror = function () { reject(new Error("Could not render the image")); };
          img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
        });
      });
    });
  }

  var previewUrl = null;
  function updateImage() {
    var seq = ++state.renderSeq;
    state.png = null;
    if (!state.result || !input.value.trim()) {
      preview.hidden = true; previewEmpty.hidden = false;
      downloadBtn.disabled = true; shareBtn.disabled = true;
      return;
    }
    renderPng(state.result, state.theme).then(function (png) {
      if (seq !== state.renderSeq) return;
      state.png = png;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(png.blob);
      preview.src = previewUrl;
      preview.hidden = false; previewEmpty.hidden = true;
      downloadBtn.disabled = false; shareBtn.disabled = false;
      setStatus(imgStatus, "");
    }).catch(function (e) {
      if (seq !== state.renderSeq) return;
      setStatus(imgStatus, e.message || "Image export failed");
    });
  }

  // ---------- actions ----------
  function copyText() {
    var text = state.result ? state.result.text : "";
    if (!text) return;
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text; ta.setAttribute("readonly", "");
      ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      setStatus(statusEl, ok ? "Copied." : "Copy failed. Select the text above and copy it.");
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { setStatus(statusEl, "Copied."); }, fallback);
    } else fallback();
  }

  function savePng() {
    if (!state.png) return;
    var a = document.createElement("a");
    var url = URL.createObjectURL(state.png.blob);
    a.href = url; a.download = "latex-for-x-" + state.theme + ".png";
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
    setStatus(imgStatus, "PNG saved (" + state.png.width + "×" + state.png.height + ").");
  }

  function sharePng() {
    if (!state.png) return;
    var file = new File([state.png.blob], "latex-for-x-" + state.theme + ".png", { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
      navigator.share({ files: [file] }).then(function () { setStatus(imgStatus, "Shared."); }, function (e) {
        if (e && e.name !== "AbortError") setStatus(imgStatus, "Share failed. Use Save PNG instead.");
      });
    } else {
      savePng();
      setStatus(imgStatus, "Sharing files isn't supported in this browser, so the PNG was saved instead.");
    }
  }

  function setTheme(name) {
    state.theme = name;
    $("themeDark").setAttribute("aria-checked", name === "dark" ? "true" : "false");
    $("themeLight").setAttribute("aria-checked", name === "light" ? "true" : "false");
    updateImage();
  }

  var timer = null;
  function update() {
    state.result = converter.convert(input.value);
    renderText(state.result);
    renderNotes(state.result);
    try { localStorage.setItem(STORE_KEY, input.value); } catch (e) { /* private mode */ }
    clearTimeout(timer);
    timer = setTimeout(updateImage, 250);
  }

  input.addEventListener("input", update);
  copyBtn.addEventListener("click", copyText);
  downloadBtn.addEventListener("click", savePng);
  shareBtn.addEventListener("click", sharePng);
  $("themeDark").addEventListener("click", function () { setTheme("dark"); });
  $("themeLight").addEventListener("click", function () { setTheme("light"); });
  $("exampleBtn").addEventListener("click", function () { input.value = EXAMPLE; update(); input.focus(); });
  $("clearBtn").addEventListener("click", function () { input.value = ""; update(); setStatus(statusEl, ""); input.focus(); });
  openX.addEventListener("click", function (e) {
    if (!state.result || !state.result.text) { e.preventDefault(); return; }
    // also copy so the text is on the clipboard if the X app opens without the prefilled text
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(state.result.text).catch(function () {});
  });

  try { var saved = localStorage.getItem(STORE_KEY); if (saved) input.value = saved; } catch (e) { /* ignore */ }
  update();

  // ---------- install prompt ----------
  var deferredPrompt = null;
  var installBtn = $("installBtn");
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault(); deferredPrompt = e; installBtn.hidden = false;
  });
  installBtn.addEventListener("click", function () {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    deferredPrompt = null; installBtn.hidden = true;
  });

  // ---------- offline ----------
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () { /* offline install unavailable */ });
    });
  }

  // exposed for automated browser tests
  window.LatexForXApp = { renderPng: function (theme) { return renderPng(state.result, theme || state.theme); }, getState: function () { return state; } };
})();
