/* =========================================================
   THEME LOADER
   Reads the theme saved from admin.html (via the Theme Apps Script)
   and applies colors, fonts, images and text to the page.
   Load order in index.html:  config.js → theme.js → app.js
   ========================================================= */
(function () {
  "use strict";

  var CFG = window.LEADERBOARD_CONFIG = window.LEADERBOARD_CONFIG || {};
  CFG.assets = CFG.assets || {};
  // Which campaign: index.html → main campaign, index.html?c=holiday → "holiday"
  var params = new URLSearchParams(location.search);
  var CAMPAIGN = String(params.get("c") || params.get("campaign") || "").toLowerCase().trim()
    .replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  var CACHE_KEY = "leaderboard-theme-v2:" + CAMPAIGN;
  var previewLock = false;           // true while admin.html is sending a live preview
  var current = {};

  // A non-main campaign must never show the main campaign's data by accident
  var DEFAULT_SOURCE = { apps: CFG.appsScriptUrl || "", sheet: CFG.sheetUrl || "", min: CFG.minSpend };
  if (CAMPAIGN) { CFG.appsScriptUrl = ""; CFG.sheetUrl = ""; }

  var resolveReady;
  window.LeaderboardThemeReady = new Promise(function (r) { resolveReady = r; });

  /* ---------- helpers ---------- */
  function hexToRgb(h) {
    h = String(h || "").trim().replace("#", "");
    if (h.length === 3) h = h.split("").map(function (c) { return c + c; }).join("");
    if (!/^[0-9a-f]{6}$/i.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function isColor(v) { return !!hexToRgb(v); }
  function lum(rgb) {
    var a = rgb.map(function (v) { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); });
    return .2126 * a[0] + .7152 * a[1] + .0722 * a[2];
  }
  function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); }
  // text color for a card: whichever of the light / dark brand colors reads better
  function textOn(bgHex, light, dark) {
    var bg = hexToRgb(bgHex), l = hexToRgb(light), d = hexToRgb(dark);
    if (!bg || !l || !d) return null;
    return contrast(bg, l) >= contrast(bg, d) ? light : dark;
  }
  function mix(a, b, t) { return a.map(function (v, i) { return Math.round(v + (b[i] - v) * t); }); }
  function rgbStr(c) { return "rgb(" + c.join(",") + ")"; }
  function rgba(c, a) { return "rgba(" + c.join(",") + "," + a + ")"; }
  function yes(v) { return /^(1|y|yes|ya|true|on|show|tampil)$/i.test(String(v).trim()); }
  function no(v) { return /^(0|n|no|tidak|false|off|hide|sembunyi)$/i.test(String(v).trim()); }

  // Google Drive share links → direct image link
  function imageUrl(v) {
    v = String(v || "").trim();
    var m = v.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([\w-]{20,})/);
    if (m) return "https://lh3.googleusercontent.com/d/" + m[1];
    return v;
  }

  /* ---------- fonts ---------- */
  var loadedFonts = {};
  function fontStack(value, slot, fallback) {
    value = String(value || "").trim();
    if (!value) return null;
    // a font file: fonts/MyFont.woff2 or https://.../font.ttf
    if (/\.(woff2?|ttf|otf)(\?.*)?$/i.test(value)) {
      var fam = "Theme " + slot;
      var id = "theme-font-" + slot;
      var el = document.getElementById(id) || document.head.appendChild(Object.assign(document.createElement("style"), { id: id }));
      el.textContent = '@font-face{font-family:"' + fam + '";src:url("' + value.replace(/"/g, "") + '");font-display:swap;font-weight:100 900;}';
      return '"' + fam + '", ' + fallback;
    }
    // otherwise: a Google Fonts family name
    var name = value.replace(/["<>;{}]/g, "");
    if (!loadedFonts[name]) {
      loadedFonts[name] = true;
      var link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "https://fonts.googleapis.com/css2?family=" + encodeURIComponent(name).replace(/%20/g, "+") +
        ":ital,wght@0,400;0,500;0,600;0,700;1,400&display=swap";
      link.onerror = function () { // some families have no italic/weights: retry plain
        link.href = "https://fonts.googleapis.com/css2?family=" + encodeURIComponent(name).replace(/%20/g, "+") + "&display=swap";
        link.onerror = null;
      };
      document.head.appendChild(link);
    }
    return '"' + name + '", ' + fallback;
  }

  /* ---------- styles the theme can switch ---------- */
  var base = document.createElement("style");
  base.id = "theme-base";
  base.textContent =
    "body{background-color:var(--bg);background-image:var(--bg-image,none);background-size:cover;background-position:center;background-attachment:fixed;}" +
    ".hero{background:var(--card1,var(--plum));color:var(--card1-text,var(--cream));}" +
    ".podium__card--2{background:var(--card2,var(--gold));color:var(--card2-text,#FFFDF8);}" +
    ".podium__card--3{background:var(--card3,var(--sky));color:var(--card3-text,var(--plum));}" +
    ".hero__amount,.hero__rank{color:var(--card1-accent,var(--gold));}" +
    "body.theme-no-flowers .bloom{display:none;}" +
    "body.theme-no-badge .badge{display:none;}" +
    "body.theme-no-marquee .marquee{visibility:hidden;}";
  document.head.appendChild(base);

  var vars = document.createElement("style");
  vars.id = "theme-vars";
  document.head.appendChild(vars);

  /* ---------- apply ---------- */
  var TEXT_KEYS = ["brandName", "headline", "campaignTitle", "prizeName", "campaignPeriod", "footerNote"];
  var IMAGE_KEYS = ["logo", "prize", "icons"];

  // what config.js says, so an empty theme field falls back to it
  var DEFAULTS = { text: {}, assets: {} };
  TEXT_KEYS.forEach(function (k) { DEFAULTS.text[k] = CFG[k]; });
  IMAGE_KEYS.forEach(function (k) { DEFAULTS.assets[k] = CFG.assets[k]; });

  function filled(v) { return v != null && String(v).trim() !== ""; }

  function parseNumber(v) {
    var d = String(v || "").replace(/[^\d]/g, "");
    return d ? parseInt(d, 10) : null;
  }

  // returns true when the data link changed
  function applyConfig(t) {
    TEXT_KEYS.forEach(function (k) { CFG[k] = filled(t[k]) ? String(t[k]) : DEFAULTS.text[k]; });
    IMAGE_KEYS.forEach(function (k) { CFG.assets[k] = filled(t[k]) ? imageUrl(t[k]) : DEFAULTS.assets[k]; });

    var min = parseNumber(t.minSpend);
    CFG.minSpend = min != null ? min : DEFAULT_SOURCE.min;

    var before = (CFG.appsScriptUrl || "") + "|" + (CFG.sheetUrl || "");
    var src = filled(t.dataUrl) ? String(t.dataUrl).trim() : "";
    if (src) {
      var isScript = /script\.google(usercontent)?\.com/.test(src);
      CFG.appsScriptUrl = isScript ? src : "";
      CFG.sheetUrl = isScript ? "" : src;
    } else if (CAMPAIGN) {
      CFG.appsScriptUrl = ""; CFG.sheetUrl = "";        // no link yet → demo data
    } else {
      CFG.appsScriptUrl = DEFAULT_SOURCE.apps; CFG.sheetUrl = DEFAULT_SOURCE.sheet;
    }
    return before !== (CFG.appsScriptUrl || "") + "|" + (CFG.sheetUrl || "");
  }

  function applyStyles(t) {
    var css = [];
    var bg = hexToRgb(t.color_background), tx = hexToRgb(t.color_text), ac = hexToRgb(t.color_accent);
    if (bg) css.push("--cream:" + t.color_background, "--bg:" + t.color_background, "--surface:" + rgbStr(mix(bg, [255, 255, 255], .45)));
    if (tx) css.push("--plum:" + t.color_text, "--text:" + t.color_text, "--line:" + rgba(tx, .12));
    if (ac) css.push("--gold:" + t.color_accent, "--text-2:" + t.color_accent, "--gold-soft:" + rgba(ac, .2));
    var light = t.color_background && isColor(t.color_background) ? t.color_background : "#F2ECE0";
    var dark = t.color_text && isColor(t.color_text) ? t.color_text : "#563643";
    ["card1", "card2", "card3"].forEach(function (c) {
      var v = t["color_" + c];
      if (isColor(v)) {
        css.push("--" + c + ":" + v, "--" + c + "-text:" + textOn(v, light, dark));
      }
    });
    // #1 card accent (amount + crown): the accent color unless it would be hard to read
    var c1 = isColor(t.color_card1) ? t.color_card1 : (isColor(t.color_text) ? t.color_text : "#563643");
    var acc = isColor(t.color_accent) ? t.color_accent : "#AD9676";
    if (hexToRgb(c1) && hexToRgb(acc)) css.push("--card1-accent:" + (contrast(hexToRgb(c1), hexToRgb(acc)) >= 2.5 ? acc : textOn(c1, light, dark)));
    if (isColor(t.color_flower)) css.push("--petal:" + t.color_flower);
    if (isColor(t.color_flower2)) css.push("--petal-2:" + t.color_flower2);
    if (t.background && String(t.background).trim()) css.push('--bg-image:url("' + imageUrl(t.background).replace(/"/g, "") + '")');

    var fd = fontStack(t.font_display, "display", '"Bodoni Moda", "Didot", serif');
    var fb = fontStack(t.font_body, "body", '"Jost", "Helvetica Neue", Arial, sans-serif');
    if (fd) css.push("--font-display:" + fd);
    if (fb) css.push("--font-body:" + fb);

    vars.textContent = css.length ? ":root{" + css.join(";") + "}" : "";
    if (isColor(t.color_background)) {
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", t.color_background);
    }
  }

  function applyToggles(t) {
    var b = document.body;
    if (!b) return;
    b.classList.toggle("theme-no-flowers", no(t.show_flowers));
    b.classList.toggle("theme-no-badge", no(t.show_badge));
    b.classList.toggle("theme-no-marquee", no(t.show_icons));
  }

  // Updates elements already on the page (after app.js has started)
  function applyDom(t, prev) {
    TEXT_KEYS.forEach(function (k) {
      if (!CFG[k]) return;
      document.querySelectorAll('[data-text="' + k + '"]').forEach(function (el) {
        if (el.classList.contains("headline")) {
          if (el.getAttribute("aria-label") !== CFG[k] && el.textContent !== CFG[k]) { el.removeAttribute("aria-label"); el.textContent = CFG[k]; }
        } else if (el.textContent !== CFG[k]) el.textContent = CFG[k];
      });
    });
    document.querySelectorAll("img[data-asset]").forEach(function (img) {
      var src = CFG.assets[img.getAttribute("data-asset")];
      if (src && img.getAttribute("src") !== src) {
        img.onload = function () { img.classList.remove("is-missing"); };
        img.onerror = function () { img.classList.add("is-missing"); };
        img.src = src;
      }
    });
    var badge = document.querySelectorAll(".badge__text > *");
    if (badge.length === 3) {
      DEFAULTS.badge = DEFAULTS.badge || [badge[0].textContent, badge[1].textContent, badge[2].textContent];
      ["badge_top", "badge_number", "badge_bottom"].forEach(function (k, i) {
        badge[i].textContent = filled(t[k]) ? t[k] : DEFAULTS.badge[i];
      });
    }
    // icon strip
    if (CFG.assets.icons && (!prev || prev.icons !== t.icons)) {
      var track = document.getElementById("marquee");
      if (track && track.children.length) {
        track.querySelectorAll(".ico").forEach(function (s) { s.style.backgroundImage = 'url("' + CFG.assets.icons + '")'; });
      }
    }
    if (CFG.campaignTitle) document.title = (CFG.headline || "") + " · " + CFG.campaignTitle;
    applyToggles(t);
  }

  var readyDone = false;
  function markReady() { if (!readyDone) { readyDone = true; resolveReady(); } }

  function apply(t, live) {
    t = t || {};
    var prev = current;
    current = t;
    var sourceChanged = applyConfig(t);
    applyStyles(t);
    if (live) applyDom(t, prev);
    else document.addEventListener("DOMContentLoaded", function () { applyDom(t, null); });
    // data already loading from another link → tell app.js to switch
    if (sourceChanged && readyDone) window.dispatchEvent(new Event("leaderboard:source-changed"));
  }

  /* ---------- 1) instant: last saved theme from this browser ---------- */
  try {
    var cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (cached) { apply(cached, false); markReady(); }
  } catch (e) { /* storage blocked: fine */ }

  /* ---------- 2) live: the theme saved in Google Sheets ---------- */
  function themeFromJson(j) {
    if (!j) return null;
    if (j.theme && typeof j.theme === "object") return j.theme;
    if (j.config && typeof j.config === "object" && Object.keys(j.config).length) return j.config;
    return null;
  }
  var jsonpN = 0;
  function jsonp(url) {
    return new Promise(function (resolve, reject) {
      var name = "__themeCb" + (++jsonpN) + "_" + Date.now();
      var el = document.createElement("script");
      var timer = setTimeout(function () { done(); reject(new Error("theme timeout")); }, 15000);
      function done() { clearTimeout(timer); delete window[name]; el.remove(); }
      window[name] = function (j) { done(); resolve(j); };
      el.onerror = function () { done(); reject(new Error("theme link could not be loaded")); };
      el.src = url + "&callback=" + name;
      document.head.appendChild(el);
    });
  }
  function fetchTheme() {
    var url = (CFG.themeUrl || "").trim();
    if (!url) { markReady(); return; }
    if (previewLock) return;
    var full = url + (url.indexOf("?") > -1 ? "&" : "?") + "campaign=" + encodeURIComponent(CAMPAIGN) + "&_cb=" + Date.now();
    fetch(full, { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .catch(function () { return jsonp(full); })   // blocked request → load as a script instead
      .then(function (j) {
        if (j && j.exists === false) console.warn('[Theme] campaign "' + CAMPAIGN + '" not found in the dashboard');
        var t = themeFromJson(j) || {};
        if (previewLock) return;
        if (JSON.stringify(t) !== JSON.stringify(current)) {
          try { localStorage.setItem(CACHE_KEY, JSON.stringify(t)); } catch (e) { /* ignore */ }
          apply(t, document.readyState !== "loading");
        }
        markReady();
      })
      .catch(function (err) { console.warn("[Theme]", err.message); markReady(); });
  }
  fetchTheme();
  // check for theme changes every minute, so TV screens update without a reload
  setInterval(function () { if (!document.hidden) fetchTheme(); }, 60000);

  /* ---------- 3) preview: admin.html sends the theme while you edit ---------- */
  window.addEventListener("message", function (e) {
    if (e.origin !== location.origin || !e.data || e.data.type !== "leaderboard-theme") return;
    previewLock = true;
    apply(e.data.theme || {}, true);
    markReady();
  });

  window.LeaderboardTheme = { apply: function (t) { apply(t, true); }, imageUrl: imageUrl, campaign: CAMPAIGN };
})();
