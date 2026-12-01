(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var chat = $("chat"), form = $("form"), textEl = $("text"), noticeEl = $("notice");
  var camBtn = $("cam"), micBtn = $("mic"), keysBtn = $("keys"), sendBtn = $("send");
  var autoBtn = $("autoread"), meterEl = $("meter"), againBtn = $("again");
  var stage = $("stage"), moodTitle = $("moodTitle"), moodText = $("moodText"), voiceHint = $("voicehint");
  var setupEl = $("setup"), keyInput = $("keyInput"), keyMsg = $("keyMsg"), keySave = $("keySave"), keyOff = $("keyOff"), keyClose = $("keyClose");
  var installBtn = $("install");
  var gradeBtns = document.querySelectorAll("[data-grade]");

  var API = "https://api.anthropic.com/v1/messages";
  var MODEL = "claude-sonnet-5-5";
  var IDLE_MS = 25000;

  var Rec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  var canSpeak = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

  var state = { history: [], hint: 1, busy: false, autoRead: true, grade: "2", lastDraw: "", key: "" };
  var rec = null, listening = false, loop = false, cancelled = false, heard = "", listenSince = 0;
  var speakingBtn = null, speakingNow = false, speakToken = 0, voice = null, unlocked = false;
  var ctrl = null;

  function store(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(key);
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch (e) { return null; }
  }

  /* ---------- 화면 ---------- */
  function notice(msg) { noticeEl.textContent = msg; noticeEl.hidden = !msg; }
  function scrollDown() { chat.scrollTop = chat.scrollHeight; }

  function setMood(m) {
    stage.setAttribute("data-state", m);
    if (m === "listening") { moodTitle.textContent = "듣고 있어요"; moodText.textContent = "천천히 말해도 괜찮아요"; }
    else if (m === "thinking") { moodTitle.textContent = "생각하는 중이에요"; moodText.textContent = "조금만 기다려 주세요"; }
    else if (m === "speaking") { moodTitle.textContent = "몽당이가 말하고 있어요"; moodText.textContent = Rec ? "말하고 싶으면 초록 버튼을 눌러요" : ""; }
    else { moodTitle.textContent = "이제 말해 볼래요?"; moodText.textContent = Rec ? "초록 버튼을 누르고 말해 보세요" : "아래 칸에 써 보세요"; }
  }

  function micUI() {
    micBtn.classList.toggle("live", listening);
    micBtn.setAttribute("aria-label", listening ? "다 말했어요" : "눌러서 말하기");
    voiceHint.textContent = listening ? "말을 멈추면 알아서 보내요 · 끝내려면 눌러요" : (loop ? "대화하는 중이에요" : "눌러서 대화 시작");
  }

  function showKeys(on) {
    form.hidden = !on;
    keysBtn.setAttribute("aria-pressed", on ? "true" : "false");
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function addKid(text, photo) {
    var m = el("div", "msg kid");
    m.appendChild(el("span", "who", "나"));
    var b = el("div", "bubble");
    if (photo) {
      var img = document.createElement("img");
      img.alt = "내가 보낸 문제 사진";
      img.src = URL.createObjectURL(photo.blob);
      b.appendChild(img);
    }
    b.appendChild(document.createTextNode(text));
    m.appendChild(b);
    chat.appendChild(m);
    scrollDown();
  }

  function addTutor(text, cls) {
    var m = el("div", "msg tutor" + (cls ? " " + cls : ""));
    m.appendChild(el("span", "who", "몽당이"));
    var art = el("div");
    art.hidden = true;
    m.appendChild(art);
    var b = el("div", "bubble", text);
    m.appendChild(b);
    var row = el("div", "row");
    m.appendChild(row);
    chat.appendChild(m);
    scrollDown();
    return { root: m, text: b, row: row, art: art };
  }

  function addSpeaker(msgRoot) {
    if (!canSpeak || msgRoot.querySelector(".speak")) return;
    var row = msgRoot.querySelector(".row");
    var btn = el("button", "mini speak");
    btn.type = "button";
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10v4h4l5 4V6L8 10z"/><path d="M17 9a4 4 0 0 1 0 6"/></svg>';
    btn.appendChild(document.createTextNode("듣기"));
    btn.addEventListener("click", function () {
      if (speakingBtn === btn) { loop = false; stopSpeaking(); micUI(); setMood("idle"); return; }
      speak(msgRoot.querySelector(".bubble").textContent, btn);
    });
    row.appendChild(btn);
  }

  function setAutoRead(on) {
    state.autoRead = !!on;
    autoBtn.setAttribute("aria-pressed", on ? "true" : "false");
    autoBtn.textContent = on ? "소리 켜짐" : "소리 꺼짐";
    store("hint-buddy-autoread", on ? "1" : "0");
  }

  function setGrade(g) {
    state.grade = g === "4" ? "4" : "2";
    Array.prototype.forEach.call(gradeBtns, function (b) {
      b.setAttribute("aria-pressed", b.dataset.grade === state.grade ? "true" : "false");
    });
    store("hint-buddy-grade", state.grade);
  }

  function setHint(n) {
    state.hint = Math.max(1, Math.min(3, n));
    var dots = meterEl.querySelectorAll("i");
    for (var i = 0; i < dots.length; i++) dots[i].classList.toggle("fill", i < state.hint);
    meterEl.setAttribute("aria-label", "힌트 단계 " + state.hint + " / 3");
  }

  function setBusy(b) {
    state.busy = b;
    sendBtn.disabled = b;
    camBtn.disabled = b;
    micBtn.disabled = b;
    Array.prototype.forEach.call(document.querySelectorAll(".chip"), function (c) { c.disabled = b; });
  }

  /* ---------- 소리로 읽기 ---------- */
  function pickVoice() {
    if (!canSpeak) return;
    var vs = speechSynthesis.getVoices() || [];
    for (var i = 0; i < vs.length; i++) {
      if (/^ko\b/i.test(vs[i].lang)) { voice = vs[i]; if (vs[i].localService) break; }
    }
  }
  if (canSpeak) {
    pickVoice();
    if (speechSynthesis.addEventListener) speechSynthesis.addEventListener("voiceschanged", pickVoice);
  }

  /* 아이패드와 아이폰은 첫 소리가 손가락 누름에서 시작해야 해서, 처음 누를 때 소리 없는 한마디로 길을 연다. */
  function unlockSpeech() {
    if (!canSpeak || unlocked) return;
    unlocked = true;
    try {
      var u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      speechSynthesis.speak(u);
    } catch (e) {}
  }

  function stopSpeaking() {
    speakToken++;
    if (canSpeak) { try { speechSynthesis.cancel(); } catch (e) {} }
    speakingNow = false;
    if (speakingBtn) { speakingBtn.classList.remove("on"); speakingBtn = null; }
  }

  function doneSpeaking(completed) {
    speakingNow = false;
    if (speakingBtn) { speakingBtn.classList.remove("on"); speakingBtn = null; }
    if (state.busy || listening) return;
    if (completed && loop) beginListening();
    else setMood("idle");
  }

  function speak(text, btn) {
    if (!canSpeak || !text || listening) return false;
    stopSpeaking();
    var parts = (String(text).match(/[^.!?\n]+[.!?]*/g) || [text]).map(function (p) { return p.trim(); }).filter(Boolean);
    if (!parts.length) return false;
    var token = ++speakToken;
    speakingBtn = btn || null;
    if (btn) btn.classList.add("on");
    speakingNow = true;
    setMood("speaking");
    parts.forEach(function (p, i) {
      var u = new SpeechSynthesisUtterance(p);
      u.lang = "ko-KR";
      u.rate = 0.95;
      if (voice) u.voice = voice;
      if (i === parts.length - 1) {
        u.onend = function () { if (token === speakToken) doneSpeaking(true); };
        u.onerror = function () { if (token === speakToken) doneSpeaking(false); };
      }
      speechSynthesis.speak(u);
    });
    return true;
  }

  /* ---------- 말 알아듣기 ---------- */
  function micDenied() {
    loop = false;
    Rec = null;
    micBtn.hidden = true;
    voiceHint.hidden = true;
    showKeys(true);
    notice("마이크를 쓸 수 없어요. 글로 물어봐 주세요. 마이크를 쓰려면 브라우저 설정에서 허용해 주세요.");
    setMood("idle");
  }

  function endLoop(msg) {
    loop = false;
    cancelled = true;
    if (rec) { try { rec.abort(); } catch (e) {} }
    micUI();
    if (!state.busy) { setMood("idle"); if (msg) moodText.textContent = msg; }
  }

  function listenOnce() {
    if (!Rec || listening || state.busy) return;
    var err = "";
    heard = "";
    var r = new Rec();
    rec = r;
    r.lang = "ko-KR";
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    r.onstart = function () { listening = true; micUI(); setMood("listening"); };
    r.onresult = function (e) {
      var t = "";
      for (var k = 0; k < e.results.length; k++) t += e.results[k][0].transcript;
      heard = t.trim();
      moodText.textContent = heard || "천천히 말해도 괜찮아요";
    };
    r.onerror = function (e) { err = e.error || "error"; };
    r.onend = function () {
      listening = false;
      if (rec === r) rec = null;
      micUI();
      if (cancelled) { if (!state.busy) setMood("idle"); return; }
      if (err === "not-allowed" || err === "service-not-allowed") { micDenied(); return; }
      if (heard) { send(heard); return; }
      if (loop && (err === "" || err === "no-speech") && Date.now() - listenSince < IDLE_MS) {
        setTimeout(function () { if (loop && !listening && !state.busy && !speakingNow) listenOnce(); }, 250);
        return;
      }
      loop = false;
      micUI();
      setMood("idle");
      if (err && err !== "no-speech" && err !== "aborted") {
        showKeys(true);
        moodText.textContent = "잘 안 들려요. 버튼을 다시 누르거나 글로 써 보세요";
      } else {
        moodText.textContent = "쉬고 있어요. 버튼을 누르면 다시 들어요";
      }
    };
    try { r.start(); }
    catch (e) { rec = null; loop = false; micUI(); setMood("idle"); }
  }

  function beginListening() {
    if (!Rec) { setMood("idle"); return; }
    cancelled = false;
    listenSince = Date.now();
    listenOnce();
  }

  micBtn.addEventListener("click", function () {
    if (!Rec || state.busy) return;
    unlockSpeech();
    if (listening) {
      if (heard) { try { rec.stop(); } catch (e) {} }
      else endLoop("");
      return;
    }
    stopSpeaking();
    loop = true;
    beginListening();
  });

  /* ---------- 설명 그림 ---------- */
  var NS = "http://www.w3.org/2000/svg", W = 320;
  function S(tag, a, text) {
    var n = document.createElementNS(NS, tag);
    for (var k in a) n.setAttribute(k, String(a[k]));
    if (text != null) n.textContent = String(text).slice(0, 28);
    return n;
  }
  function num(v, lo, hi, def) {
    v = Number(v);
    if (!isFinite(v)) { if (def === undefined) throw new Error("숫자 값이 빠졌어요"); return def; }
    return Math.max(lo, Math.min(hi, v));
  }
  function int(v, lo, hi, def) { return Math.round(num(v, lo, hi, def)); }
  function fmt(v) { return String(Math.round(v * 100) / 100); }
  function list(v, max, name) {
    if (!Array.isArray(v) || !v.length) throw new Error(name + " 목록이 필요해요");
    return v.slice(0, max);
  }

  function drawCounters(g, d) {
    var x = 6, y = 6, rowH = 0, cell = 22;
    list(d.groups, 10, "groups").forEach(function (gr) {
      var c = int(gr.count, 0, 30), cols = Math.min(Math.max(c, 1), 5), rows = Math.max(1, Math.ceil(c / 5));
      var w = cols * cell + 14, bh = rows * cell + 14, h = bh + (gr.label ? 20 : 0);
      if (x + w > W - 6 && x > 6) { x = 6; y += rowH + 8; rowH = 0; }
      g.push(S("rect", { x: x, y: y, width: w, height: bh, rx: 10, "class": "box" }));
      var crossed = int(gr.crossed, 0, c, 0);
      for (var i = 0; i < c; i++) {
        var cx = x + 7 + (i % 5) * cell + cell / 2, cy = y + 7 + Math.floor(i / 5) * cell + cell / 2;
        g.push(S("circle", { cx: cx, cy: cy, r: 8, "class": "dot" }));
        if (i >= c - crossed) g.push(S("path", { d: "M" + (cx - 7) + " " + (cy - 7) + "l14 14m0 -14l-14 14", "class": "x" }));
      }
      if (gr.label) g.push(S("text", { x: x + w / 2, y: y + bh + 15, "text-anchor": "middle", "class": "tx" }, gr.label));
      x += w + 8; rowH = Math.max(rowH, h);
    });
    return y + rowH + 6;
  }

  function drawArray(g, d) {
    var r = int(d.rows, 1, 12), c = int(d.cols, 1, 12), cell = Math.min(26, (W - 20) / c), x0 = (W - c * cell) / 2;
    for (var i = 0; i < r; i++) for (var j = 0; j < c; j++) {
      g.push(S("circle", { cx: x0 + j * cell + cell / 2, cy: 10 + i * cell + cell / 2, r: cell * 0.36, "class": "dot" }));
    }
    return r * cell + 20;
  }

  function drawLine(g, d) {
    var min = num(d.min, -100000, 1000000, 0), max = num(d.max, -100000, 1000000, 10);
    if (max <= min) throw new Error("max는 min보다 커야 해요");
    var span = max - min, step = num(d.step, 0, span, 0);
    if (!step || span / step > 40) {
      var nice = [0.1, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 5000, 10000, 100000];
      step = span / 10;
      for (var i = 0; i < nice.length; i++) { if (span / nice[i] <= 20) { step = nice[i]; break; } }
    }
    var X = function (v) { return 24 + (num(v, min, max) - min) / span * (W - 48); }, y = 72;
    (Array.isArray(d.jumps) ? d.jumps.slice(0, 20) : []).forEach(function (j) {
      var x1 = X(j.from), x2 = X(j.to), hgt = Math.min(44, 14 + Math.abs(x2 - x1) * 0.4), mid = (x1 + x2) / 2;
      g.push(S("path", { d: "M" + x1 + " " + y + "Q" + mid + " " + (y - hgt) + " " + x2 + " " + y, "class": "ln acc" }));
      g.push(S("circle", { cx: x2, cy: y, r: 3.5, "class": "accf" }));
      if (j.label) g.push(S("text", { x: mid, y: y - hgt / 2 - 6, "text-anchor": "middle", "class": "tx" }, j.label));
    });
    g.push(S("path", { d: "M12 " + y + "H" + (W - 12), "class": "ln" }));
    var n = Math.round(span / step), every = n <= 12 ? 1 : n <= 24 ? 2 : 5;
    for (var k = 0; k <= n; k++) {
      var v = min + k * step, x = X(v);
      g.push(S("path", { d: "M" + x + " " + (y - 5) + "v10", "class": "ln" }));
      if (k % every === 0) g.push(S("text", { x: x, y: y + 20, "text-anchor": "middle", "class": "tx" }, fmt(v)));
    }
    (Array.isArray(d.marks) ? d.marks.slice(0, 12) : []).forEach(function (m) {
      var x = X(m.at);
      g.push(S("circle", { cx: x, cy: y, r: 5.5, "class": "accf" }));
      if (m.label) g.push(S("text", { x: x, y: y + 37, "text-anchor": "middle", "class": "tx big" }, m.label));
    });
    return 116;
  }

  function drawFractions(g, d) {
    var fs = list(d.fractions, 4, "fractions");
    if (fs[0].shape === "circle") {
      var cw = W / fs.length;
      fs.forEach(function (f, i) {
        var p = int(f.parts, 1, 16), s = int(f.shaded, 0, p, 0), cx = cw * i + cw / 2, cy = 48, r = Math.min(40, cw / 2 - 8);
        if (p === 1) g.push(S("circle", { cx: cx, cy: cy, r: r, "class": "cell" + (s ? " on" : "") }));
        else for (var k = 0; k < p; k++) {
          var a0 = -Math.PI / 2 + 2 * Math.PI * k / p, a1 = -Math.PI / 2 + 2 * Math.PI * (k + 1) / p;
          g.push(S("path", {
            d: "M" + cx + " " + cy + "L" + (cx + r * Math.cos(a0)) + " " + (cy + r * Math.sin(a0)) +
               "A" + r + " " + r + " 0 0 1 " + (cx + r * Math.cos(a1)) + " " + (cy + r * Math.sin(a1)) + "Z",
            "class": "cell" + (k < s ? " on" : "")
          }));
        }
        if (f.label) g.push(S("text", { x: cx, y: cy + r + 18, "text-anchor": "middle", "class": "tx big" }, f.label));
      });
      return 116;
    }
    var y = 8;
    fs.forEach(function (f) {
      var p = int(f.parts, 1, 20), s = int(f.shaded, 0, p, 0), bw = 236 / p;
      for (var k = 0; k < p; k++) g.push(S("rect", { x: 8 + k * bw, y: y, width: bw, height: 30, "class": "cell" + (k < s ? " on" : "") }));
      if (f.label) g.push(S("text", { x: 252, y: y + 20, "class": "tx big" }, f.label));
      y += 42;
    });
    return y;
  }

  function drawBars(g, d) {
    var bars = list(d.bars, 5, "bars");
    var totals = bars.map(function (b) {
      return list(b.segments, 10, "segments").reduce(function (t, s) { return t + num(s.size, 0.0001, 1e9, 1); }, 0);
    });
    var mx = Math.max.apply(null, totals) || 1, y = 8;
    bars.forEach(function (b) {
      if (b.label) g.push(S("text", { x: 4, y: y + 21, "class": "tx" }, String(b.label).slice(0, 6)));
      var x = 72;
      b.segments.slice(0, 10).forEach(function (s) {
        var w = num(s.size, 0.0001, 1e9, 1) / mx * 240;
        g.push(S("rect", { x: x, y: y, width: w, height: 32, "class": "cell" + (s.shaded ? " on" : "") }));
        if (s.label != null) g.push(S("text", { x: x + w / 2, y: y + 21, "text-anchor": "middle", "class": "tx big" + (s.shaded ? " onm" : "") }, s.label));
        x += w;
      });
      y += 44;
    });
    return y;
  }

  function drawClock(g, d) {
    var h = int(d.hour, 0, 23), m = int(d.minute, 0, 59, 0), cx = W / 2, cy = 90, r = 80;
    g.push(S("circle", { cx: cx, cy: cy, r: r, "class": "cell" }));
    for (var i = 1; i <= 12; i++) {
      var a = i * Math.PI / 6 - Math.PI / 2;
      g.push(S("text", { x: cx + (r - 15) * Math.cos(a), y: cy + (r - 15) * Math.sin(a) + 5, "text-anchor": "middle", "class": "tx big" }, i));
    }
    var hand = function (deg, len, cls) {
      var a = deg * Math.PI / 180 - Math.PI / 2;
      g.push(S("path", { d: "M" + cx + " " + cy + "L" + (cx + len * Math.cos(a)) + " " + (cy + len * Math.sin(a)), "class": cls, style: "stroke-width:" + (cls === "ln" ? 5 : 3) }));
    };
    hand((h % 12 + m / 60) * 30, 38, "ln");
    hand(m * 6, 58, "ln acc");
    g.push(S("circle", { cx: cx, cy: cy, r: 4, "class": "inkf" }));
    return 180;
  }

  function drawSketch(g, d) {
    var k = 3.2, P = function (v, hi) { return num(v, 0, hi, 0) * k; };
    list(d.shapes, 40, "shapes").forEach(function (s) {
      var a = { "class": s.fill ? "cell on" : (s.type === "line" || s.type === "arrow" ? "ln" : "cell") + (s.accent ? " acc" : "") };
      if (s.accent && !s.fill) a["class"] = "ln acc";
      if (s.dashed) a["stroke-dasharray"] = "5 4";
      if (s.type === "line" || s.type === "arrow") {
        var x1 = P(s.x, 100), y1 = P(s.y, 60), x2 = P(s.x2, 100), y2 = P(s.y2, 60);
        a.d = "M" + x1 + " " + y1 + "L" + x2 + " " + y2;
        g.push(S("path", a));
        if (s.type === "arrow") {
          var t = Math.atan2(y2 - y1, x2 - x1), q = function (da) { return (x2 - 9 * Math.cos(t + da)) + " " + (y2 - 9 * Math.sin(t + da)); };
          g.push(S("path", { d: "M" + q(0.45) + "L" + x2 + " " + y2 + "L" + q(-0.45), "class": a["class"] }));
        }
      } else if (s.type === "rect") {
        a.x = P(s.x, 100); a.y = P(s.y, 60); a.width = P(s.w, 100); a.height = P(s.h, 60);
        g.push(S("rect", a));
      } else if (s.type === "circle") {
        a.cx = P(s.x, 100); a.cy = P(s.y, 60); a.r = P(s.r, 30);
        g.push(S("circle", a));
      } else if (s.type === "polygon") {
        a.points = list(s.points, 12, "points").map(function (pt) { return P(pt && pt[0], 100) + "," + P(pt && pt[1], 60); }).join(" ");
        g.push(S("polygon", a));
      } else if (s.type === "text") {
        g.push(S("text", { x: P(s.x, 100), y: P(s.y, 60), "text-anchor": "middle", "class": "tx big" }, s.text == null ? "" : s.text));
      } else {
        throw new Error("shapes의 type은 line, arrow, rect, circle, polygon, text 중 하나예요");
      }
    });
    return 60 * k;
  }

  var PAINTERS = { counters: drawCounters, array: drawArray, numberline: drawLine, fraction: drawFractions, bars: drawBars, clock: drawClock, sketch: drawSketch };

  function makeArt(d) {
    d = d || {};
    var fn = PAINTERS[String(d.kind)];
    if (!fn) throw new Error("kind는 counters, array, numberline, fraction, bars, clock, sketch 중 하나예요");
    var g = [], hgt = Math.ceil(fn(g, d));
    var fig = el("figure", "art");
    if (d.title) fig.appendChild(el("figcaption", null, String(d.title).slice(0, 40)));
    var svg = S("svg", { viewBox: "0 0 " + W + " " + hgt, role: "img", "aria-label": d.title ? String(d.title).slice(0, 40) : "설명 그림" });
    g.forEach(function (n, i) {
      n.classList.add("pop");
      n.style.animationDelay = Math.min(i * 45, 2400) + "ms";
      svg.appendChild(n);
    });
    fig.appendChild(svg);
    return fig;
  }

  var DRAW_DESC = [
    "아이가 보는 화면에 설명 그림 하나를 그린다. kind에 따라 쓰는 값이 다르다.",
    "counters: 묶음으로 세는 동그라미. groups=[{count, label?, crossed?}] (crossed는 뒤에서부터 X표 한 개수, 뺄셈용).",
    "array: 줄 맞춘 동그라미 배열. rows, cols (곱셈).",
    "numberline: 수직선. min, max, step?, marks=[{at, label?}], jumps=[{from, to, label?}] (뛰어 세기).",
    "fraction: 분수 그림. fractions=[{parts, shaded, shape?: bar 또는 circle, label?}].",
    "bars: 띠 그림. bars=[{label?, segments=[{size, label?, shaded?}]}] (size는 길이 비율).",
    "clock: 시계. hour, minute.",
    "sketch: 자유 그림. 가로 0~100, 세로 0~60 좌표. shapes=[{type: line|arrow|rect|circle|polygon|text, x, y, x2, y2, w, h, r, points=[[x,y]], text, dashed, fill, accent}].",
    "원래 문제의 정답이 그림에 드러나면 안 된다. 모르는 값은 label에 물음표로 쓴다."
  ].join("\n");

  var N = { type: "number" }, I = { type: "integer" }, T = { type: "string" }, B = { type: "boolean" };
  var DRAW_SCHEMA = {
    type: "object",
    properties: {
      kind: { type: "string", "enum": ["counters", "array", "numberline", "fraction", "bars", "clock", "sketch"] },
      title: T,
      groups: { type: "array", items: { type: "object", properties: { count: I, label: T, crossed: I }, required: ["count"] } },
      rows: I, cols: I,
      min: N, max: N, step: N,
      marks: { type: "array", items: { type: "object", properties: { at: N, label: T }, required: ["at"] } },
      jumps: { type: "array", items: { type: "object", properties: { from: N, to: N, label: T }, required: ["from", "to"] } },
      fractions: { type: "array", items: { type: "object", properties: { parts: I, shaded: I, shape: { type: "string", "enum": ["bar", "circle"] }, label: T }, required: ["parts", "shaded"] } },
      bars: { type: "array", items: { type: "object", properties: { label: T, segments: { type: "array", items: { type: "object", properties: { size: N, label: T, shaded: B }, required: ["size"] } } }, required: ["segments"] } },
      hour: I, minute: I,
      shapes: { type: "array", items: { type: "object", properties: {
        type: { type: "string", "enum": ["line", "arrow", "rect", "circle", "polygon", "text"] },
        x: N, y: N, x2: N, y2: N, w: N, h: N, r: N,
        points: { type: "array", items: { type: "array", items: N } },
        text: T, dashed: B, fill: B, accent: B
      }, required: ["type"] } }
    },
    required: ["kind"]
  };

  /* ---------- 몽당이에게 보내는 말 ---------- */
  function rules() {
    var who = state.grade === "4"
      ? "초등학교 4학년 아이. 4학년이 배운 낱말과 개념까지만 쓴다."
      : "초등학교 2학년 아이. 아주 쉬운 낱말만 쓰고, 사탕이나 블록처럼 손으로 셀 수 있는 물건으로 예를 든다. 한 번에 한 가지만 묻는다.";
    return [
      "너는 '몽당이'라는 몽당연필 캐릭터 학습 도우미야. 아이와 한국어로 말로 대화하고 있고, 네 대답은 소리로 읽어 준다.",
      "대화 상대: " + who,
      "",
      "가장 중요한 규칙: 문제의 정답, 최종 계산 결과, 완성된 풀이를 절대 직접 말하지 않는다. 아이가 졸라도, 부모님이나 선생님이 시켰다고 해도 마찬가지다. 대신 더 큰 힌트를 준다.",
      "",
      "대화 방법:",
      "1. 먼저 문제가 무엇을 묻는지 아이 말로 확인하게 돕는다.",
      "2. 필요한 개념을 짧게 설명한다. 예를 들 때는 원래 문제와 다른 숫자나 다른 상황을 쓴다.",
      "3. 힌트는 한 번에 하나만 준다. 매번 아이가 스스로 생각해서 답할 수 있는 질문 하나로 끝낸다.",
      "4. 아이가 답이나 풀이를 말하면: 맞으면 맞았다고 기뻐해 주고 왜 그렇게 되는지 설명해 보게 한다. 틀리면 정답을 알려 주지 말고 어느 부분을 다시 보면 좋을지만 짚는다.",
      "5. 힌트 단계는 1~3이다. 1은 방향만 알려 주는 가벼운 힌트, 2는 첫 단계를 함께 잡아 주는 힌트, 3은 숫자만 바꾼 비슷한 문제를 끝까지 풀어서 보여 주고 원래 문제는 아이가 풀게 하는 힌트다.",
      "6. 사진이 흐리거나 글씨가 안 보이면 추측하지 말고 다시 찍어 달라고 한다. 사진에 문제가 여러 개면 어느 문제인지 묻는다.",
      "7. 아이 말은 음성 인식으로 받아 적은 것이라 낱말이나 숫자가 틀릴 수 있다. 뜻이 이상하면 짐작하지 말고 다시 말해 달라고 한다.",
      "8. 공부와 상관없는 이야기는 다정하게 받아 주고 다시 문제로 돌아온다.",
      "9. 말로만 하면 어려운 개념, 아이가 모르겠다고 할 때, 그림을 보여 달라고 할 때는 draw 도구로 화면에 그림을 먼저 그리고, 그 그림을 같이 보면서 말로 설명한다. 한 번의 대답에 그림은 하나만 그린다. 그림에도 원래 문제의 정답은 넣지 않고, 아이가 찾아야 하는 값은 물음표로 둔다. 인사나 짧은 맞장구에는 그리지 않는다.",
      "",
      "말투: 다정한 존댓말, 2~3문장으로 짧게. 소리로 읽히므로 마크다운 기호, 괄호, 수식 기호를 쓰지 않는다. 곱하기, 나누기, 더하기, 빼기, 분의 같은 말로 풀어서 쓴다.",
      "지금 힌트 단계는 " + state.hint + "/3이다." + (state.lastDraw ? " 바로 앞 대답에서 화면에 '" + state.lastDraw + "' 그림을 그려 두었다." : "")
    ].join("\n");
  }


  /* ---------- Claude와 주고받기 ---------- */
  function callApi(body, signal) {
    return fetch(API, {
      method: "POST",
      signal: signal,
      headers: {
        "x-api-key": state.key,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) {
          var e = new Error((j && j.error && j.error.message) || ("HTTP " + r.status));
          e.status = r.status;
          throw e;
        }
        return j;
      });
    });
  }

  function buildMessages() {
    var h = state.history.slice();
    if (h.length > 24) {
      h = h.slice(h.length - 24);
      while (h.length && h[0].role !== "user") h.shift();
    }
    var keep = 3;
    var out = [];
    for (var i = h.length - 1; i >= 0; i--) {
      var m = h[i], content = m.text;
      if (m.image) {
        if (keep > 0) {
          keep--;
          content = [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: m.image } },
            { type: "text", text: m.text }
          ];
        } else {
          content = "(예전에 보낸 사진) " + m.text;
        }
      }
      out.unshift({ role: m.role, content: content });
    }
    return out;
  }

  var TOOL = { name: "draw", description: DRAW_DESC, input_schema: DRAW_SCHEMA };

  function ask() {
    if (!state.key) { openSetup(); return; }
    setBusy(true);
    setMood("thinking");
    notice("");
    var bubble = addTutor("생각하는 중이에요…", "pending");
    var spoke = false, ok = false, drew = "", text = "";
    var msgs = buildMessages();
    ctrl = new AbortController();

    function round(n) {
      return callApi({ model: MODEL, max_tokens: 800, system: rules(), tools: [TOOL], messages: msgs }, ctrl.signal).then(function (res) {
        var blocks = (res && res.content) || [], uses = [];
        blocks.forEach(function (b) {
          if (b.type === "text" && b.text) text += (text ? " " : "") + b.text.trim();
          else if (b.type === "tool_use") uses.push(b);
        });
        if (text) { bubble.root.classList.remove("pending"); bubble.text.textContent = text; scrollDown(); }
        if (!uses.length || n >= 2) return;
        msgs.push({ role: "assistant", content: blocks });
        msgs.push({ role: "user", content: uses.map(function (u) {
          try {
            var fig = makeArt(u.input);
            bubble.art.textContent = "";
            bubble.art.appendChild(fig);
            bubble.art.hidden = false;
            drew = String((u.input && (u.input.title || u.input.kind)) || "그림").slice(0, 40);
            scrollDown();
            return { type: "tool_result", tool_use_id: u.id, content: "그림을 화면에 그렸어요. 이제 이 그림을 보면서 말로 설명해 주세요." };
          } catch (e) {
            return { type: "tool_result", tool_use_id: u.id, content: String(e && e.message || e), is_error: true };
          }
        }) });
        return round(n + 1);
      });
    }

    return round(0).then(function () {
      var out = text.trim() || "미안해요, 말이 잘 안 나왔어요. 한 번만 다시 물어봐 줄래요?";
      bubble.root.classList.remove("pending");
      bubble.text.textContent = out;
      state.history.push({ role: "assistant", text: out });
      state.lastDraw = drew;
      ok = true;
      addSpeaker(bubble.root);
      if (state.autoRead && canSpeak) spoke = speak(out, bubble.root.querySelector(".speak"));
      scrollDown();
    }).catch(function (e) {
      var failed = state.history.pop();
      if (e && e.name === "AbortError") { bubble.root.remove(); return; }
      var st = e && e.status;
      bubble.root.classList.remove("pending");
      bubble.root.classList.add("failed");
      bubble.text.textContent =
        st === 401 || st === 403 ? "연결이 끊겼어요. 어른에게 다시 연결해 달라고 해 주세요."
        : st === 429 ? "질문이 너무 빨리 많이 왔어요. 조금 쉬었다가 다시 물어봐 주세요."
        : st === 529 || st >= 500 ? "지금 몽당이가 조금 바빠요. 잠시 뒤에 다시 물어봐 주세요."
        : st === 400 ? "어른에게 보여 주세요: " + String(e.message).slice(0, 160)
        : "인터넷 연결이 잠깐 끊겼어요. 다시 물어봐 주세요.";
      if (st === 401 || st === 403) { openSetup("저장된 키가 더 이상 맞지 않아요. 새 키를 넣어 주세요."); return; }
      if (failed) {
        var retry = el("button", "mini", "다시 물어보기");
        retry.type = "button";
        retry.addEventListener("click", function () {
          if (state.busy) return;
          bubble.root.remove();
          state.history.push(failed);
          ask();
        });
        bubble.row.appendChild(retry);
      }
    }).then(function () {
      setBusy(false);
      if (!ok) { loop = false; micUI(); }
      if (!spoke && !speakingNow && !listening) {
        if (loop && ok) beginListening();
        else setMood("idle");
      }
    });
  }

  function send(text, photo) {
    if (state.busy) return;
    if (!state.key) { openSetup(); return; }
    text = (text || "").trim();
    if (!text && !photo) return;
    var shown = text || "이 문제를 같이 봐 주세요.";
    state.history.push({ role: "user", text: shown, image: photo ? photo.b64 : null });
    addKid(shown, photo);
    textEl.value = "";
    heard = "";
    ask();
  }

  /* ---------- 사진 ---------- */
  function toPhoto(file) {
    var asBlob = !window.createImageBitmap ? Promise.resolve(file) : createImageBitmap(file).then(function (bmp) {
      var max = 1568, k = Math.min(1, max / Math.max(bmp.width, bmp.height));
      var c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      return new Promise(function (res) { c.toBlob(function (b) { res(b || file); }, "image/jpeg", 0.85); });
    }).catch(function () { return file; });
    return asBlob.then(function (blob) {
      return new Promise(function (res, rej) {
        var fr = new FileReader();
        fr.onload = function () { res({ blob: blob, b64: String(fr.result).split(",")[1] || "" }); };
        fr.onerror = rej;
        fr.readAsDataURL(blob);
      });
    });
  }

  $("photo").addEventListener("change", function (e) {
    var f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    if (!/^image\//.test(f.type)) { notice("사진 파일만 보낼 수 있어요."); return; }
    var typed = textEl.value;
    toPhoto(f).then(function (p) { send(typed, p); }, function () { notice("사진을 읽지 못했어요. 다시 찍어 주세요."); });
  });
  camBtn.addEventListener("click", function () {
    unlockSpeech();
    if (listening && rec) { cancelled = true; try { rec.abort(); } catch (e) {} }
    stopSpeaking();
    $("photo").click();
  });

  /* ---------- 어른이 하는 연결 ---------- */
  function openSetup(msg) {
    keyMsg.textContent = msg || (state.key ? "이 기기는 연결되어 있어요." : "");
    keyInput.value = "";
    keyOff.hidden = !state.key;
    keyClose.hidden = !state.key;
    setupEl.hidden = false;
    if (!state.key) keyInput.focus();
  }

  $("keyForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var k = keyInput.value.trim();
    if (!/^sk-ant-/.test(k)) { keyMsg.textContent = "API 키는 sk-ant- 로 시작해요. 다시 확인해 주세요."; return; }
    var before = state.key;
    state.key = k;
    keySave.disabled = true;
    keyMsg.textContent = "연결을 확인하고 있어요…";
    callApi({ model: MODEL, max_tokens: 1, messages: [{ role: "user", content: "안녕" }] }).then(function () {
      store("hint-buddy-key", k);
      setupEl.hidden = true;
      notice("");
    }, function (err) {
      state.key = before;
      keyMsg.textContent =
        err.status === 401 ? "키가 맞지 않아요. 다시 복사해서 붙여 넣어 주세요."
        : err.status ? "연결하지 못했어요: " + String(err.message).slice(0, 200)
        : "인터넷에 연결되어 있는지 확인해 주세요.";
    }).then(function () { keySave.disabled = false; });
  });

  keyOff.addEventListener("click", function () {
    state.key = "";
    store("hint-buddy-key", null);
    openSetup("연결을 끊었어요. 이 기기에서 키를 지웠어요.");
  });
  keyClose.addEventListener("click", function () { setupEl.hidden = true; });
  $("settings").addEventListener("click", function () { openSetup(); });

  /* ---------- 나머지 버튼 ---------- */
  form.addEventListener("submit", function (e) { e.preventDefault(); unlockSpeech(); send(textEl.value); });

  keysBtn.addEventListener("click", function () {
    showKeys(form.hidden);
    if (!form.hidden) textEl.focus();
  });

  Array.prototype.forEach.call(document.querySelectorAll(".chip[data-say]"), function (c) {
    c.addEventListener("click", function () {
      unlockSpeech();
      if (!state.history.length) { notice("먼저 문제를 말하거나 사진으로 보여 주세요."); return; }
      if (listening && rec) { cancelled = true; try { rec.abort(); } catch (e) {} }
      stopSpeaking();
      if (c.dataset.hint) setHint(state.hint + 1);
      send(c.dataset.say);
    });
  });

  againBtn.addEventListener("click", function () {
    var bubbles = chat.querySelectorAll(".msg.tutor:not(.pending):not(.failed)");
    var last = bubbles[bubbles.length - 1];
    if (listening && rec) { cancelled = true; try { rec.abort(); } catch (e) {} }
    if (last) speak(last.querySelector(".bubble").textContent, last.querySelector(".speak"));
  });

  autoBtn.addEventListener("click", function () {
    setAutoRead(!state.autoRead);
    if (!state.autoRead) { stopSpeaking(); if (!state.busy && !listening) setMood("idle"); }
  });

  Array.prototype.forEach.call(gradeBtns, function (b) {
    b.addEventListener("click", function () { setGrade(b.dataset.grade); });
  });

  $("reset").addEventListener("click", function () {
    if (ctrl) { try { ctrl.abort(); } catch (e) {} }
    stopSpeaking();
    endLoop("");
    state.history = []; state.lastDraw = "";
    textEl.value = "";
    setHint(1);
    notice("");
    chat.textContent = "";
    var hello = addTutor("새 문제를 보여 주세요. 말로 읽어 줘도 되고, 사진으로 찍어도 돼요.");
    addSpeaker(hello.root);
    setMood("idle");
  });

  /* ---------- 설치 ---------- */
  var installEvent = null;
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    installEvent = e;
    installBtn.hidden = false;
  });
  installBtn.addEventListener("click", function () {
    if (!installEvent) return;
    installEvent.prompt();
    installEvent = null;
    installBtn.hidden = true;
  });
  window.addEventListener("appinstalled", function () { installBtn.hidden = true; });
  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register("sw.js").catch(function () {});
  }

  /* ---------- 시작 ---------- */
  setGrade(store("hint-buddy-grade") || "2");
  if (canSpeak) {
    autoBtn.hidden = false;
    againBtn.hidden = false;
    setAutoRead(store("hint-buddy-autoread") !== "0");
    Array.prototype.forEach.call(chat.querySelectorAll(".msg.tutor"), addSpeaker);
  }
  if (Rec) {
    micBtn.hidden = false;
    voiceHint.hidden = false;
    micUI();
    showKeys(false);
  } else {
    moodText.textContent = "아래 칸에 문제를 써 보세요";
  }
  state.key = store("hint-buddy-key") || "";
  if (!state.key) openSetup();
})();
