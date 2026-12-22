/* LaTeX for X service worker: caches the app so it works offline. Same-origin only; no external requests. */
"use strict";
var CACHE = "latex-for-x-v1";
var ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./converter.js",
  "./symbols.js",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./vendor/katex/katex.min.js",
  "./vendor/katex/katex.min.css",
  "./vendor/katex/katex-inline.css",
  "./vendor/twitter-text-3.1.0.bundle.js"
];
// KaTeX font files referenced by katex.min.css
var FONTS = ["AMS-Regular","Caligraphic-Bold","Caligraphic-Regular","Fraktur-Bold","Fraktur-Regular","Main-Bold","Main-BoldItalic","Main-Italic","Main-Regular","Math-BoldItalic","Math-Italic","SansSerif-Bold","SansSerif-Italic","SansSerif-Regular","Script-Regular","Size1-Regular","Size2-Regular","Size3-Regular","Size4-Regular","Typewriter-Regular"];
FONTS.forEach(function (f) { ASSETS.push("./vendor/katex/fonts/KaTeX_" + f + ".woff2"); });

self.addEventListener("install", function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) { return cache.addAll(ASSETS); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      }).catch(function () {
        if (req.mode === "navigate") return caches.match("./index.html");
        return Response.error();
      });
    })
  );
});
