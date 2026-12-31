/* EMS Voynich Bench - desk script */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const FRAG_KINDS = ["hypothesis", "translation", "comparison", "visual", "botanical", "cipher", "question", "consideration", "note"];
  const SWATCHES = ["#1a1410", "#8a2818", "#1f4f9a", "#2f6b3a", "#b8954a", "#f2d24b"];

  const S = {
    folios: [], byId: new Map(), sections: [], stats: {},
    section: "all", query: "", searchIds: null, searchInfo: null,
    vellumSet: new Set(), notes: { word: [], line: [], folio: [], region: [] },
    cur: null, data: null,
    view: { scale: 1, px: 0, py: 0, rot: 0, fh: false, fv: false, contrast: 100, brightness: 100, black: 0, white: 100, gamma: 1, invert: false },
    script: "eva",
    gx: { mirror: false, rot: 0, mode: "char" },
    draw: { on: false, tool: "pan", color: "#8a2818", width: 4, visible: true, items: [], undo: [], selected: null, dirty: false, wordBox: null },
    wordBoxes: { show: false, boxes: [], hoverIdx: -1, hoverWord: null, hoverKey: null, selWord: null, selKey: null },
    note: null,
  };

  async function api(path, opts) {
    const r = await fetch(path, opts);
    if (!r.ok) throw new Error(path + " " + r.status);
    return r.json();
  }
  const put = (path, body) => api(path, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: path === "/api/paper-settings" });
  const post = (path) => api(path, { method: "POST" });
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function status(msg) { $("#status").textContent = msg || ""; }
  function folioName(f) { return f.label.startsWith("[") ? f.label : "f" + f.label; }

  // ------------------------------------------------------------ in-ROM dialogs
  function dialog({ title, text, input = false, value = "", ok = "OK", cancel = "Cancel", danger = false }) {
    return new Promise((resolve) => {
      const back = $("#modal-back");
      $("#modal-title").textContent = title;
      $("#modal-text").textContent = text || "";
      const inp = $("#modal-input");
      inp.hidden = !input;
      inp.value = value;
      $("#modal-ok").textContent = ok;
      $("#modal-cancel").textContent = cancel;
      $("#modal-cancel").hidden = !cancel;
      back.hidden = false;
      const done = (v) => {
        back.hidden = true;
        $("#modal-ok").onclick = $("#modal-cancel").onclick = null;
        inp.onkeydown = null;
        resolve(v);
      };
      $("#modal-ok").onclick = () => done(input ? inp.value : true);
      $("#modal-cancel").onclick = () => done(input ? null : false);
      inp.onkeydown = (e) => {
        if (e.key === "Enter") done(inp.value);
        if (e.key === "Escape") done(null);
      };
      if (input) setTimeout(() => { inp.focus(); inp.select(); }, 20);
      else setTimeout(() => $("#modal-ok").focus(), 20);
    });
  }

  // ------------------------------------------------------------ browser
  function renderSections() {
    const box = $("#sections");
    box.innerHTML = "";
    for (const [key, name] of S.sections) {
      const n = key === "all" ? S.folios.length : key === "foldouts" ? S.folios.filter((f) => f.foldout).length : S.folios.filter((f) => f.section === key).length;
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.section = key;
      b.innerHTML = esc(name) + '<span class="n">' + n + "</span>";
      b.classList.toggle("is-on", S.section === key);
      b.onclick = () => { S.section = key; renderSections(); renderThumbs(); };
      box.appendChild(b);
    }
  }

  function visibleFolios() {
    let list = S.folios;
    if (S.section === "foldouts") list = list.filter((f) => f.foldout);
    else if (S.section !== "all") list = list.filter((f) => f.section === S.section);
    if (S.searchIds) list = list.filter((f) => S.searchIds.has(f.id));
    return list;
  }

  function renderThumbs() {
    const box = $("#thumbs");
    const list = visibleFolios();
    box.innerHTML = "";
    for (const f of list) {
      const d = document.createElement("div");
      d.className = "thumb" + (S.cur === f.id ? " is-current" : "");
      d.dataset.id = f.id;
      d.title = folioName(f) + " · " + f.section_name + (f.foldout ? " · foldout" : "") + (f.pages.length ? " · EVA " + f.pages.join(", ") : "");
      const img = document.createElement("img");
      img.loading = "lazy";
      img.alt = folioName(f);
      img.onerror = () => { img.onerror = null; img.classList.add("missing"); };
      img.src = "/thumb/" + f.id + ".jpg";
      d.appendChild(img);
      if (f.saved) {
        const b = document.createElement("span");
        b.className = "badge";
        b.textContent = "saved";
        b.title = "saved locally, works offline";
        d.appendChild(b);
      }
      if (S.vellumSet.has(f.id)) {
        const b = document.createElement("span");
        b.className = "drawn";
        b.textContent = "drawn";
        d.appendChild(b);
      }
      const cap = document.createElement("div");
      cap.className = "cap";
      cap.textContent = folioName(f) + (f.foldout ? " ⟷" : "");
      d.appendChild(cap);
      d.onclick = () => openFolio(f.id);
      box.appendChild(d);
    }
    const note = $("#search-note");
    if (S.query) {
      note.hidden = false;
      const w = S.searchInfo && S.searchInfo.word;
      let t = list.length + " folio" + (list.length === 1 ? "" : "s") + ' for "' + S.query + '"';
      if (w && w.count) t += " · EVA " + w.word + ": " + w.count + " hits on " + w.folios + " folios";
      note.textContent = t;
    } else note.hidden = true;
    updateSavedCount();
  }

  function updateSavedCount() {
    const saved = S.folios.filter((f) => f.saved).length;
    $("#saved-count").textContent = saved + " / " + S.folios.length + " saved offline";
  }

  let searchTimer = null;
  async function runSearch() {
    const q = $("#search").value.trim();
    S.query = q;
    if (!q) { S.searchIds = null; S.searchInfo = null; renderThumbs(); return; }
    const res = await api("/api/search?q=" + encodeURIComponent(q));
    if ($("#search").value.trim() !== q) return;
    S.searchIds = new Set(res.folios);
    S.searchInfo = res;
    renderThumbs();
    if (res.word && res.word.count) showWordInspector(res.word.word);
  }

  // ------------------------------------------------------------ folio opening
  async function openFolio(id, jump) {
    if (!S.byId.has(id)) return;
    if (S.cur && S.cur !== id) await flushVellum();
    if (S.cur && S.cur !== id && S.draw.wordBox) cancelWordBox();
    const prev = S.cur;
    S.cur = id;
    const f = S.byId.get(id);
    $("#folio-title").textContent = folioName(f) + " · " + f.section_name + (f.foldout ? " · foldout" : "");
    const st = $("#img-state");
    st.className = "img-state";
    st.textContent = f.saved ? "loading from disk…" : "fetching from Yale…";
    const data = await api("/api/folio?id=" + encodeURIComponent(id));
    if (S.cur !== id) return;
    S.data = data;
    const img = $("#vellum");
    const sheet = $("#sheet");
    $("#stage-msg").hidden = true;
    await new Promise((resolve) => {
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = "/img/" + id + ".jpg?t=" + (f.saved ? "d" : Date.now());
    });
    if (S.cur !== id) return;
    const ok = img.naturalWidth > 0;
    if (ok) {
      sheet.hidden = false;
      sheet.style.width = img.naturalWidth + "px";
      sheet.style.height = img.naturalHeight + "px";
      $("#overlay").setAttribute("viewBox", "0 0 " + img.naturalWidth + " " + img.naturalHeight);
      $("#word-layer").setAttribute("viewBox", "0 0 " + img.naturalWidth + " " + img.naturalHeight);
      shownFolio = id;
      if (prev !== id) resetView(false);
      else restorePaperPrefs();
      applyView();
      f.saved = true;
      f.thumb_saved = true;
      st.className = "img-state saved";
      st.textContent = "saved locally · " + img.naturalWidth + "×" + img.naturalHeight;
    } else {
      sheet.hidden = true;
      shownFolio = id;
      restorePaperPrefs();
      applyView();
      $("#stage-msg").hidden = false;
      $("#stage-msg").textContent = "This folio is not saved locally and Yale could not be reached.";
      st.textContent = "not available offline yet";
    }
    S.draw.items = (data.vellum && data.vellum.items) || [];
    S.draw.undo = [];
    S.draw.selected = null;
    S.draw.dirty = false;
    if (S.draw.items.length) S.vellumSet.add(id);
    drawState("");
    loadWordBoxes(data, img.naturalWidth, img.naturalHeight, jump);
    renderWordLayer();
    renderOverlay();
    renderTranscription(data, jump);
    renderThumbs();
    const cur = document.querySelector('.thumb[data-id="' + id + '"]');
    if (cur) cur.scrollIntoView({ block: "nearest" });
    if (S.note && S.note.kind === "folio" && S.note.ref.folio !== id) closeNote();
  }

  function stepFolio(dir) {
    const list = visibleFolios();
    if (!list.length) return;
    let i = list.findIndex((f) => f.id === S.cur);
    i = i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + dir));
    openFolio(list[i].id);
  }

  // ------------------------------------------------------------ remembered contrast and brightness, per folio
  let shownFolio = null;
  const paperPrefs = new Map();
  const paperDirty = new Set();
  const paperClient = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
  let paperRevision = 0;
  let paperSaving = null;
  let paperInFlight = null;

  function restorePaperPrefs() {
    const p = (shownFolio && paperPrefs.get(shownFolio)) || { contrast: 100, brightness: 100 };
    S.view.contrast = p.contrast;
    S.view.brightness = p.brightness;
  }
  function sendPaperPrefs(fid) {
    const p = paperPrefs.get(fid);
    return put("/api/paper-settings", { folio: fid, contrast: p.contrast, brightness: p.brightness,
                                      client: paperClient, revision: ++paperRevision });
  }
  function savePaperPrefs() {
    if (paperSaving) return paperSaving;
    paperSaving = (async () => {
      await Promise.resolve();
      try {
        while (paperDirty.size) {
          const fid = paperDirty.values().next().value;
          paperDirty.delete(fid);
          paperInFlight = fid;
          try {
            await sendPaperPrefs(fid);
          } catch (err) {
            paperDirty.add(fid);
            status("");
            status("could not save contrast and brightness");
            break;
          } finally {
            paperInFlight = null;
          }
        }
      } finally {
        paperSaving = null;
      }
    })();
    return paperSaving;
  }
  function rememberPaperPrefs() {
    if (!shownFolio) return;
    paperPrefs.set(shownFolio, { contrast: S.view.contrast, brightness: S.view.brightness });
    paperDirty.add(shownFolio);
    savePaperPrefs();
  }
  function flushPaperPrefsOnClose() {
    const ids = new Set(paperDirty);
    if (paperInFlight) ids.add(paperInFlight);
    for (const fid of ids) sendPaperPrefs(fid).catch(() => {});
  }

  // ------------------------------------------------------------ view transform
  const stage = $("#stage");
  const sheet = $("#sheet");
  function applyView() {
    const v = S.view;
    const W = stage.clientWidth, H = stage.clientHeight;
    const sw = sheet.offsetWidth, sh = sheet.offsetHeight;
    sheet.style.transform = "translate(" + (W / 2 + v.px) + "px," + (H / 2 + v.py) + "px) rotate(" + v.rot + "deg) scale(" + (v.fh ? -v.scale : v.scale) + "," + (v.fv ? -v.scale : v.scale) + ") translate(" + (-sw / 2) + "px," + (-sh / 2) + "px)";
    const fl = [];
    if (levelsActive(v)) fl.push("url(#fx-levels)");
    if (v.contrast !== 100) fl.push("contrast(" + v.contrast / 100 + ")");
    if (v.brightness !== 100) fl.push("brightness(" + v.brightness / 100 + ")");
    if (v.invert) fl.push("invert(1)", "hue-rotate(180deg)");
    $("#vellum").style.filter = fl.join(" ");
    const pct = Math.round(v.scale * 100);
    $("#zoom-read").textContent = pct + "%";
    $("#zoom-slider").value = String(Math.max(25, Math.min(500, pct)));
    const deg = normAngle(v.rot);
    let r = deg > 180 ? deg - 360 : deg;
    $("#rot-read").textContent = (Math.round(r * 10) / 10) + "°";
    $("#rot-dial").value = String(Math.round(deg * 2) / 2 % 360);
    $("#flip-h").classList.toggle("is-on", v.fh);
    $("#flip-v").classList.toggle("is-on", v.fv);
    $("#fx-invert").classList.toggle("is-on", v.invert);
    for (const [id, val, txt] of [["contrast", v.contrast, v.contrast + "%"], ["brightness", v.brightness, v.brightness + "%"],
      ["black", v.black, v.black + "%"], ["white", v.white, v.white + "%"], ["gamma", v.gamma, v.gamma.toFixed(2)]]) {
      $("#fx-" + id).value = String(val);
      $("#fx-" + id + "-read").textContent = txt;
    }
    // badges: rotation / flip state, and a dot when any image adjustment is off its default
    const rb = $("#rot-badge");
    const bits = [];
    if (Math.round(r * 10) / 10 !== 0) bits.push((Math.round(r * 10) / 10) + "°");
    if (v.fh) bits.push("H");
    if (v.fv) bits.push("V");
    rb.hidden = !bits.length;
    rb.textContent = bits.join(" ");
    $("#fx-badge").hidden = !fxActive(v);
  }
  function normAngle(a) { return ((a % 360) + 360) % 360; }
  function levelsActive(v) { return v.black !== 0 || v.white !== 100 || v.gamma !== 1; }
  function fxActive(v) { return levelsActive(v) || v.contrast !== 100 || v.brightness !== 100 || v.invert; }
  // Levels: map [black, white] onto [0, 1], then gamma (out = in ^ (1 / gamma)), as an SVG table transfer.
  function updateLevels() {
    const v = S.view;
    const b = v.black / 100, w = Math.max(v.white / 100, b + 0.01);
    const vals = [];
    const N = 64;
    for (let i = 0; i <= N; i++) {
      const x = i / N;
      const t = Math.max(0, Math.min(1, (x - b) / (w - b)));
      vals.push((Math.pow(t, 1 / v.gamma)).toFixed(4));
    }
    for (const id of ["fx-lr", "fx-lg", "fx-lb"]) $("#" + id).setAttribute("tableValues", vals.join(" "));
  }
  function resetFx() {
    const v = S.view;
    v.contrast = 100; v.brightness = 100; v.black = 0; v.white = 100; v.gamma = 1; v.invert = false;
    updateLevels();
    applyView();
    rememberPaperPrefs();
  }
  function setZoom(scale) {
    zoomAt(Math.max(0.02, Math.min(12, scale)) / S.view.scale);
  }
  function closePops(except) {
    for (const [btn, pop] of [["#rot-btn", "#rot-pop"], ["#fx-btn", "#fx-pop"]]) {
      if (pop === except) continue;
      $(pop).hidden = true;
      $(btn).classList.remove("is-open");
      $(btn).setAttribute("aria-expanded", "false");
    }
  }
  function togglePop(btn, pop) {
    const open = $(pop).hidden;
    closePops(pop);
    $(pop).hidden = !open;
    $(btn).classList.toggle("is-open", open);
    $(btn).setAttribute("aria-expanded", String(open));
  }
  function fitScale() {
    const sw = sheet.offsetWidth, sh = sheet.offsetHeight;
    if (!sw || !sh) return 1;
    const a = (S.view.rot * Math.PI) / 180;
    const bw = Math.abs(sw * Math.cos(a)) + Math.abs(sh * Math.sin(a));
    const bh = Math.abs(sw * Math.sin(a)) + Math.abs(sh * Math.cos(a));
    return Math.min((stage.clientWidth - 16) / bw, (stage.clientHeight - 16) / bh);
  }
  function fitView() { S.view.scale = fitScale(); S.view.px = 0; S.view.py = 0; applyView(); }
  function resetView(keepFilters = false) {
    const v = S.view;
    v.rot = 0; v.fh = false; v.fv = false; v.px = 0; v.py = 0;
    if (!keepFilters) { restorePaperPrefs(); v.black = 0; v.white = 100; v.gamma = 1; v.invert = false; updateLevels(); }
    v.scale = fitScale();
    applyView();
  }
  function zoomAt(factor, cx, cy) {
    const v = S.view;
    const ns = Math.max(0.02, Math.min(12, v.scale * factor));
    const k = ns / v.scale;
    const rect = stage.getBoundingClientRect();
    const mx = (cx ?? rect.left + rect.width / 2) - rect.left - rect.width / 2;
    const my = (cy ?? rect.top + rect.height / 2) - rect.top - rect.height / 2;
    v.px = mx - (mx - v.px) * k;
    v.py = my - (my - v.py) * k;
    v.scale = ns;
    applyView();
  }
  stage.addEventListener("wheel", (e) => {
    if (sheet.hidden) return;
    e.preventDefault();
    zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
  }, { passive: false });

  // ------------------------------------------------------------ clickable word boxes (two-way EVA sync)
  const wordLayer = $("#word-layer");
  const wbPill = $("#wb-pill");
  function wbInteractive() {
    return Boolean(S.wordBoxes.boxes.length && !S.draw.wordBox && !(S.draw.on && S.draw.tool !== "pan"));
  }
  function loadWordBoxes(data, nw, nh, jump) {
    const wb = S.wordBoxes;
    wb.boxes = [];
    wb.hoverIdx = -1;
    wb.hoverWord = null;
    wb.hoverKey = null;
    if (wbPill) wbPill.hidden = true;
    stage.classList.remove("wb-hit");
    const scale = data.word_boxes_scale || 10000;
    const pages = data.word_boxes || [];
    if (nw > 0 && nh > 0 && pages.length) {
      for (const pg of pages) {
        const pName = pg.p || "";
        for (const raw of (pg.b || [])) {
          const x = (raw[0] / scale) * nw;
          const y = (raw[1] / scale) * nh;
          const w = (raw[2] / scale) * nw;
          const h = (raw[3] / scale) * nh;
          const word = raw[4] || "";
          const n = raw[5] || "";
          const i = raw[6] != null ? raw[6] : -1;
          const key = (pName && n && i >= 0) ? (pName + ":" + n + ":" + i) : "";
          wb.boxes.push({ x, y, w, h, area: w * h, word, page: pName, n, i, key, el: null });
        }
      }
    }
    if (jump && jump.word) {
      wb.selWord = jump.word;
      wb.selKey = (jump.page && jump.n && jump.i != null) ? (jump.page + ":" + jump.n + ":" + jump.i) : null;
    } else if (S.note && S.note.kind === "word" && S.note.ref && S.note.ref.word) {
      wb.selWord = S.note.ref.word;
      wb.selKey = null;
    } else {
      wb.selWord = null;
      wb.selKey = null;
    }
    syncWordBoxButton();
  }
  function syncWordBoxButton() {
    const btn = $("#toggle-word-boxes");
    if (!btn) return;
    const has = S.wordBoxes.boxes.length > 0;
    btn.hidden = !has;
    const on = has && S.wordBoxes.show;
    btn.setAttribute("aria-pressed", String(on));
    btn.classList.toggle("is-on", on);
    btn.setAttribute("data-tip", on ? "Hide word outlines on the vellum (W)" : "Show word outlines on the vellum (W)");
    wordLayer.classList.toggle("is-shown", on);
  }
  function renderWordLayer() {
    wordLayer.innerHTML = "";
    wordLayer.classList.toggle("is-shown", S.wordBoxes.show && S.wordBoxes.boxes.length > 0);
    const wordNotes = noteSet("word");
    const frag = document.createDocumentFragment();
    S.wordBoxes.boxes.forEach((b, idx) => {
      const r = el("rect", {
        x: b.x.toFixed(1),
        y: b.y.toFixed(1),
        width: Math.max(1, b.w).toFixed(1),
        height: Math.max(1, b.h).toFixed(1),
        rx: Math.max(2, Math.min(8, b.h * 0.14)).toFixed(1),
        class: "wb-rect" + (wordNotes.has(b.word) ? " wb-noted" : ""),
      });
      r.dataset.wb = String(idx);
      b.el = r;
      frag.appendChild(r);
    });
    wordLayer.appendChild(frag);
    syncWordLayerClasses();
  }
  function syncWordLayerClasses() {
    const wb = S.wordBoxes;
    for (let idx = 0; idx < wb.boxes.length; idx++) {
      const b = wb.boxes[idx];
      if (!b.el) continue;
      const isHover = (idx === wb.hoverIdx) || (wb.hoverKey && b.key === wb.hoverKey) || (!wb.hoverKey && wb.hoverWord && b.word === wb.hoverWord);
      const isExact = Boolean(wb.selKey && b.key === wb.selKey);
      const isSel = isExact || Boolean(wb.selWord && b.word === wb.selWord);
      b.el.classList.toggle("wb-hover", isHover);
      b.el.classList.toggle("wb-sel", isSel);
      b.el.classList.toggle("wb-exact", isExact);
    }
  }
  function hitWordBox(pt) {
    const boxes = S.wordBoxes.boxes;
    if (!boxes.length) return -1;
    const pad = Math.max(4, (sheet.offsetWidth || 2500) * 0.002);
    let best = -1;
    let bestArea = Infinity;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (pt.x >= b.x - pad && pt.x <= b.x + b.w + pad && pt.y >= b.y - pad && pt.y <= b.y + b.h + pad) {
        if (b.area < bestArea) { bestArea = b.area; best = i; }
      }
    }
    return best;
  }
  function panToWordBox(b) {
    if (!b || sheet.hidden) return;
    const pt = overlay.createSVGPoint();
    pt.x = b.x + b.w / 2;
    pt.y = b.y + b.h / 2;
    const m = overlay.getScreenCTM();
    if (!m) return;
    const sp = pt.matrixTransform(m);
    const sr = stage.getBoundingClientRect();
    const margin = 56;
    if (sp.x >= sr.left + margin && sp.x <= sr.right - margin && sp.y >= sr.top + margin && sp.y <= sr.bottom - margin) return;
    S.view.px += (sr.left + sr.width / 2) - sp.x;
    S.view.py += (sr.top + sr.height / 2) - sp.y;
    applyView();
  }
  function markEvaHover(b) {
    document.querySelectorAll(".w.is-wb-hover").forEach((x) => x.classList.remove("is-wb-hover"));
    if (!b) return;
    if (b.page && b.n && b.i >= 0) {
      const row = document.querySelector('.ln[data-page="' + b.page + '"][data-n="' + b.n + '"]');
      const exact = row && row.querySelector('.w[data-i="' + b.i + '"]');
      if (exact) { exact.classList.add("is-wb-hover"); return; }
    }
    document.querySelectorAll('.w[data-word="' + CSS.escape(b.word) + '"]').forEach((x) => x.classList.add("is-wb-hover"));
  }
  function placeWbPill(b, clientX, clientY) {
    if (!wbPill) return;
    if (!b) { wbPill.hidden = true; return; }
    const noted = noteSet("word").has(b.word);
    const loc = (b.page && b.n) ? (b.page + "." + b.n) : "";
    wbPill.innerHTML =
      '<span class="wb-pill-voy">' + esc(b.word) + '</span>' +
      '<span>' + esc(b.word) + '</span>' +
      (loc ? '<span class="wb-pill-meta">' + esc(loc) + '</span>' : '') +
      (noted ? '<span class="wb-pill-dot" aria-label="has note"></span>' : '');
    wbPill.hidden = false;
    const pr = wbPill.getBoundingClientRect();
    const x = Math.min(window.innerWidth - pr.width - 12, Math.max(12, clientX + 14));
    const y = Math.max(12, clientY - pr.height - 14);
    wbPill.style.left = x + "px";
    wbPill.style.top = y + "px";
  }
  function setWbHoverFromVellum(idx, e) {
    const wb = S.wordBoxes;
    const b = idx >= 0 ? wb.boxes[idx] : null;
    if (wb.hoverIdx !== idx) {
      wb.hoverIdx = idx;
      wb.hoverWord = null;
      wb.hoverKey = null;
      syncWordLayerClasses();
      markEvaHover(b);
      stage.classList.toggle("wb-hit", !!b);
    }
    if (b && e) placeWbPill(b, e.clientX, e.clientY);
    else if (wbPill) wbPill.hidden = true;
  }
  function setWbHoverFromEva(word, key) {
    const wb = S.wordBoxes;
    if (wb.hoverWord === word && wb.hoverKey === key && wb.hoverIdx === -1) return;
    wb.hoverIdx = -1;
    wb.hoverWord = word || null;
    wb.hoverKey = key || null;
    syncWordLayerClasses();
  }
  function selectWordBox(b) {
    if (!b) return;
    S.wordBoxes.selWord = b.word;
    S.wordBoxes.selKey = b.key || null;
    syncWordLayerClasses();
    if (b.page && b.n) {
      highlightJump({ page: b.page, n: b.n, word: b.word, i: b.i >= 0 ? b.i : undefined }, false);
    } else {
      markSelectedWord(b.word);
    }
    openNote("word", { word: b.word, page: b.page || undefined, n: b.n || undefined }, "EVA word · " + b.word);
  }

  // ------------------------------------------------------------ drawing overlay
  const overlay = $("#overlay");
  function svgPoint(e) {
    const pt = overlay.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const m = overlay.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = pt.matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }
  const NS = "http://www.w3.org/2000/svg";
  function el(name, attrs) {
    const n = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
    return n;
  }
  function pathOf(points) {
    if (!points.length) return "";
    if (points.length === 1) return "M" + points[0][0] + " " + points[0][1] + "l0.1 0";
    return points.map((p, i) => (i ? "L" : "M") + p[0] + " " + p[1]).join(" ");
  }
  function renderOverlay(temp) {
    overlay.innerHTML = "";
    overlay.style.display = S.draw.visible ? "" : "none";
    const unit = Math.max(1, sheet.offsetWidth / 900); // scale marks with image size
    const all = temp ? S.draw.items.concat([temp]) : S.draw.items;
    for (const it of all) {
      let node = null;
      if (it.type === "ink" || it.type === "highlight") {
        node = el("path", { d: pathOf(it.points || []), fill: "none", stroke: it.color, "stroke-width": it.width, "stroke-linecap": "round", "stroke-linejoin": "round" });
        if (it.type === "highlight") { node.setAttribute("opacity", "0.38"); node.setAttribute("style", "mix-blend-mode:multiply"); }
      } else if (it.type === "box") {
        const g = el("g", {});
        const r = el("rect", { x: it.x, y: it.y, width: it.w, height: it.h, fill: "rgba(255,255,255,0.001)", stroke: it.color, "stroke-width": Math.max(2, 3 * unit) });
        if (S.draw.selected === it.id) r.classList.add("sel");
        if (it.word) {
          g.classList.add("word-box");
          g.dataset.wordBox = it.word;
          if (S.note && S.note.kind === "word" && S.note.ref.word === it.word) r.classList.add("word-hot");
          if (S.draw.flash === it.id) r.classList.add("word-flash");
        }
        g.appendChild(r);
        if (it.label) {
          const t = el("text", { x: it.x + 4 * unit, y: it.y - 6 * unit, fill: it.color, "font-size": 26 * unit });
          t.classList.add("box-label");
          t.textContent = it.label;
          g.appendChild(t);
        }
        const noted = S.notes.region.some((x) => x.folio === S.cur && x.id === it.id);
        if (noted) g.dataset.noteRegion = it.id;
        if (noted) {
          const c = el("circle", { cx: it.x + it.w, cy: it.y, r: 9 * unit, fill: "#b8954a", stroke: "#1a1410", "stroke-width": 2 * unit });
          g.appendChild(c);
        }
        node = g;
      } else if (it.type === "label") {
        node = el("text", { x: it.x, y: it.y, fill: it.color, "font-size": it.size || 48 });
        node.classList.add("lbl");
        node.textContent = it.text;
      }
      if (node) {
        node.dataset.id = it.id;
        overlay.appendChild(node);
      }
    }
  }
  function drawState(msg) {
    $("#draw-state").textContent = msg ?? (S.draw.items.length ? S.draw.items.length + " mark" + (S.draw.items.length === 1 ? "" : "s") + " on this folio" : "");
  }
  let saveTimer = null;
  function queueVellumSave() {
    S.draw.dirty = true;
    drawState("saving…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushVellum, 350);
  }
  async function flushVellum() {
    if (!S.draw.dirty || !S.cur) return;
    clearTimeout(saveTimer);
    const fid = S.cur;
    S.draw.dirty = false;
    try {
      const res = await put("/api/vellum", { folio: fid, items: S.draw.items });
      if (S.draw.items.length) S.vellumSet.add(fid); else S.vellumSet.delete(fid);
      drawState("saved · " + res.path);
      renderThumbs();
    } catch (err) {
      S.draw.dirty = true;
      drawState("could not save");
    }
  }
  function snapshot() {
    S.draw.undo.push(JSON.stringify(S.draw.items));
    if (S.draw.undo.length > 60) S.draw.undo.shift();
  }
  function newId() { return Math.random().toString(36).slice(2, 10); }

  let gesture = null;
  let wordBoxClick = null;
  stage.addEventListener("pointerdown", (e) => {
    if (sheet.hidden || e.button !== 0) return;
    const wb = S.draw.wordBox;
    const drawing = !!wb || (S.draw.on && S.draw.tool !== "pan");
    stage.setPointerCapture(e.pointerId);
    if (!drawing) {
      // Boxes (word boxes and region boxes) and labels can be dragged to a new spot on the
      // vellum. A press that does not move stays a click (word box: open its Word Note;
      // region box in Select / Pan: open its region note).
      const hit = e.target.closest && e.target.closest("[data-id]");
      const hitIt = hit ? S.draw.items.find((x) => x.id === hit.dataset.id) : null;
      const panTool = S.draw.on && S.draw.tool === "pan";
      if (hitIt && (hitIt.type === "box" || hitIt.type === "label")) {
        const p = svgPoint(e);
        gesture = { kind: "move", it: hitIt, p0: p, x0: hitIt.x, y0: hitIt.y, cx: e.clientX, cy: e.clientY, moved: false, panTool };
        if (hitIt.word) wordBoxClick = { id: hitIt.id, word: hitIt.word, x: e.clientX, y: e.clientY };
        S.draw.selected = hitIt.id;
        renderOverlay();
        stage.classList.add("dragging");
        return;
      }
      if (panTool) { S.draw.selected = null; renderOverlay(); }
      gesture = { kind: "pan", x: e.clientX, y: e.clientY, px: S.view.px, py: S.view.py };
      stage.classList.add("dragging");
      return;
    }
    const p = svgPoint(e);
    const d = S.draw;
    if (d.tool === "ink" || d.tool === "highlight") {
      const w = d.tool === "highlight" ? d.width * Math.max(4, sheet.offsetWidth / 250) : d.width * Math.max(1, sheet.offsetWidth / 1000);
      gesture = { kind: "stroke", item: { id: newId(), type: d.tool, color: d.tool === "highlight" && d.color === "#8a2818" ? "#f2d24b" : d.color, width: Math.round(w * 10) / 10, points: [[Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]] } };
    } else if (wb || d.tool === "box") {
      gesture = { kind: "box", x0: p.x, y0: p.y, item: { id: newId(), type: "box", x: p.x, y: p.y, w: 0, h: 0, color: wb ? "#b8954a" : d.color, label: "" } };
      if (wb) gesture.word = wb.word;
    } else if (d.tool === "label") {
      gesture = { kind: "label", x: p.x, y: p.y };
    }
  });
  stage.addEventListener("pointerleave", () => { setWbHoverFromVellum(-1, null); });
  stage.addEventListener("pointermove", (e) => {
    if (!gesture) {
      if (!sheet.hidden && wbInteractive() && !(e.target.closest && e.target.closest("[data-id]"))) {
        setWbHoverFromVellum(hitWordBox(svgPoint(e)), e);
      } else if (S.wordBoxes.hoverIdx !== -1) {
        setWbHoverFromVellum(-1, null);
      }
      return;
    }
    if (S.wordBoxes.hoverIdx !== -1) setWbHoverFromVellum(-1, null);
    if (gesture.kind === "move") {
      if (!gesture.moved && Math.hypot(e.clientX - gesture.cx, e.clientY - gesture.cy) < 4) return;
      if (!gesture.moved) { gesture.moved = true; snapshot(); }
      const p = svgPoint(e);
      const it = gesture.it;
      it.x = Math.round((gesture.x0 + p.x - gesture.p0.x) * 10) / 10;
      it.y = Math.round((gesture.y0 + p.y - gesture.p0.y) * 10) / 10;
      renderOverlay();
    } else if (gesture.kind === "pan") {
      S.view.px = gesture.px + (e.clientX - gesture.x);
      S.view.py = gesture.py + (e.clientY - gesture.y);
      applyView();
    } else if (gesture.kind === "stroke") {
      const p = svgPoint(e);
      gesture.item.points.push([Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]);
      renderOverlay(gesture.item);
    } else if (gesture.kind === "box") {
      const p = svgPoint(e);
      const it = gesture.item;
      it.x = Math.min(gesture.x0, p.x); it.y = Math.min(gesture.y0, p.y);
      it.w = Math.abs(p.x - gesture.x0); it.h = Math.abs(p.y - gesture.y0);
      renderOverlay(it);
    }
  });
  async function endGesture(e) {
    if (!gesture) return;
    const g = gesture;
    gesture = null;
    stage.classList.remove("dragging");
    if (g.kind === "move") {
      const c = wordBoxClick;
      wordBoxClick = null;
      if (g.moved) {
        renderOverlay();
        queueVellumSave();
        status("moved " + (g.it.word ? 'the "' + g.it.word + '" box' : g.it.type === "label" ? "the label" : "the box") + " on the vellum");
        return;
      }
      if (c) {
        renderOverlay();
        showWordInspector(c.word);
        return;
      }
      if (g.panTool && g.it.type === "box") openNote("region", { folio: S.cur, id: g.it.id }, g.it.label ? "Region · " + g.it.label : "Region box");
      return;
    }
    if (wordBoxClick) {
      const c = wordBoxClick;
      wordBoxClick = null;
      if (Math.hypot(e.clientX - c.x, e.clientY - c.y) < 5) {
        S.draw.selected = c.id;
        renderOverlay();
        showWordInspector(c.word);
        return;
      }
    }
    if (g.kind === "pan" && wbInteractive() && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 5) {
      const idx = hitWordBox(svgPoint(e));
      if (idx >= 0) {
        selectWordBox(S.wordBoxes.boxes[idx]);
        return;
      }
    }
    if (g.kind === "stroke") {
      snapshot();
      S.draw.items.push(g.item);
      renderOverlay();
      queueVellumSave();
    } else if (g.kind === "box") {
      const it = g.item;
      if (g.word) {
        if (it.w < 8 || it.h < 8) { renderOverlay(); status('Drag a box around "' + g.word + '" on the vellum (Esc to cancel)'); return; }
        for (const k of ["x", "y", "w", "h"]) it[k] = Math.round(it[k] * 10) / 10;
        it.word = g.word;
        it.label = g.word;
        snapshot();
        S.draw.items.push(it);
        S.draw.selected = it.id;
        endWordBox();
        renderOverlay();
        queueVellumSave();
        if (S.note && S.note.kind === "word") renderNote();
        status('boxed "' + g.word + '" on the vellum');
        return;
      }
      if (it.w < 8 || it.h < 8) { renderOverlay(); return; }
      for (const k of ["x", "y", "w", "h"]) it[k] = Math.round(it[k] * 10) / 10;
      const label = await dialog({ title: "Region box", text: "Label for this glyph or region (optional). The box gets its own EMS note paper.", input: true, ok: "Place box" });
      if (label === null) { renderOverlay(); return; }
      it.label = label.trim();
      snapshot();
      S.draw.items.push(it);
      S.draw.selected = it.id;
      renderOverlay();
      queueVellumSave();
    } else if (g.kind === "label") {
      const text = await dialog({ title: "Pinned text label", text: "Text to pin on the vellum here.", input: true, ok: "Pin label" });
      if (!text || !text.trim()) return;
      snapshot();
      S.draw.items.push({ id: newId(), type: "label", x: Math.round(g.x * 10) / 10, y: Math.round(g.y * 10) / 10, color: S.draw.color, size: Math.round(Math.max(24, sheet.offsetWidth / 45)), text: text.trim() });
      renderOverlay();
      queueVellumSave();
    }
  }
  stage.addEventListener("pointerup", endGesture);
  stage.addEventListener("pointercancel", endGesture);

  function setTool(t) {
    S.draw.tool = t;
    document.querySelectorAll(".tool").forEach((b) => b.classList.toggle("is-on", b.dataset.tool === t));
    stage.classList.toggle("tool-draw", S.draw.on && t !== "pan");
    if (!wbInteractive()) setWbHoverFromVellum(-1, null);
  }
  function renderSwatches() {
    const box = $("#swatches");
    box.innerHTML = "";
    for (const c of SWATCHES) {
      const b = document.createElement("button");
      b.type = "button";
      b.title = c;
      b.style.cssText = "width:20px;height:20px;padding:0;background:" + c + ";border:2px solid " + (S.draw.color === c ? "#e8cf8a" : "#4a3828");
      b.onclick = () => { S.draw.color = c; renderSwatches(); };
      box.appendChild(b);
    }
  }

  // ------------------------------------------------------------ transcription
  function noteSet(kind) {
    const s = new Set();
    for (const r of S.notes[kind] || []) {
      if (kind === "word") s.add(r.word);
      else if (kind === "line") s.add(r.page + "." + r.n);
      else if (kind === "region") s.add(r.folio + "/" + r.id);
      else s.add(r.folio);
    }
    return s;
  }
  const SCRIPT_MODES = ["glyphs", "eva", "inter"];
  // Glyph transforms: Mirror (horizontal flip) and Rotate 90 degree steps, applied either
  // to each character in place (Char: letters keep their left-to-right order), to the
  // whole word as one unit (Word), or to each whole transcription line (Line, see below).
  // Display only; the EVA word data stays untouched.
  function gxActive() { return S.gx.mirror || S.gx.rot !== 0; }
  function gxTransform() {
    const parts = [];
    if (S.gx.mirror) parts.push("scaleX(-1)");
    if (S.gx.rot) parts.push("rotate(" + S.gx.rot + "deg)");
    return parts.join(" ");
  }
  // host: the element that carries the Voynich glyph text for one word.
  // Each turned piece (one character in Char mode, the whole word in Word mode) sits in a
  // .gx-cell wrapper. The wrapper is sized to the piece's real ink after the transform, so
  // tall strokes such as the gallows lids stay inside their own area instead of spilling
  // over (or being clipped by) neighbouring glyphs, lines and cards.
  function paintGlyph(host, w, specimen) {
    host.classList.remove("gx-word", "gx-chars", "gx-side");
    host.style.transform = "";
    host.style.margin = "";
    // in Line scope the transcription words stay plain: the whole line is turned instead
    if (!gxActive() || (S.gx.mode === "line" && !specimen)) { host.textContent = w; return; }
    const side = S.gx.rot === 90 || S.gx.rot === 270;
    if (side) host.classList.add("gx-side");
    host.textContent = "";
    const piece = (text, cls) => {
      const cell = document.createElement("span");
      cell.className = "gx-cell";
      const c = document.createElement("span");
      c.className = cls;
      c.textContent = text;
      cell.appendChild(c);
      return cell;
    };
    if (S.gx.mode === "char") {
      host.classList.add("gx-chars");
      for (const ch of Array.from(w)) host.appendChild(piece(ch, "gx-ch"));
    } else {
      host.classList.add("gx-word");
      host.appendChild(piece(w, "gx-ch gx-whole"));
    }
  }
  let gxCanvas = null;
  function gxInk(text, cs) {
    if (!gxCanvas) gxCanvas = document.createElement("canvas").getContext("2d");
    gxCanvas.font = cs.fontStyle + " " + cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
    const m = gxCanvas.measureText(text);
    return { left: m.actualBoundingBoxLeft, right: m.actualBoundingBoxRight, asc: m.actualBoundingBoxAscent, desc: m.actualBoundingBoxDescent, adv: m.width };
  }
  // Distance from the top of an inline-block's border box down to its text baseline.
  function gxBaseline(elm) {
    const probe = document.createElement("span");
    probe.className = "gx-base";
    elm.appendChild(probe);
    const b = probe.getBoundingClientRect().bottom - elm.getBoundingClientRect().top;
    probe.remove();
    return b;
  }
  function layoutCell(cell) {
    const ink = cell.firstElementChild;
    if (!ink) return;
    ink.style.transform = "";
    const cs = getComputedStyle(ink);
    const fs = parseFloat(cs.fontSize) || 16;
    const m = gxInk(ink.textContent, cs);
    const bw = ink.offsetWidth, bh = ink.offsetHeight;
    if (!bw || !bh) return;
    const base = gxBaseline(ink);
    // ink rectangle in the untransformed piece's own coordinates (origin: border-box top-left)
    const x0 = -m.left, x1 = Math.max(m.right, m.adv * 0);
    const y0 = base - m.asc, y1 = base + m.desc;
    const cx = bw / 2, cy = bh / 2;
    const a = (S.gx.rot * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
    const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => {
      const dx = x - cx, dy = y - cy;
      // CSS rotate() is clockwise in screen coords, then scaleX(-1) when mirrored
      let rx = dx * cos - dy * sin;
      const ry = dx * sin + dy * cos;
      if (S.gx.mirror) rx = -rx;
      return [cx + rx, cy + ry];
    });
    const minX = Math.min(...pts.map((q) => q[0])), maxX = Math.max(...pts.map((q) => q[0]));
    const minY = Math.min(...pts.map((q) => q[1])), maxY = Math.max(...pts.map((q) => q[1]));
    const pad = Math.max(1.5, fs * 0.07);
    cell.style.width = (maxX - minX + pad * 2).toFixed(1) + "px";
    cell.style.height = (maxY - minY + pad * 2).toFixed(1) + "px";
    ink.style.left = (pad - minX).toFixed(1) + "px";
    ink.style.top = (pad - minY).toFixed(1) + "px";
    ink.style.transform = gxTransform();
  }

  // Line scope: each transcription line's word content turns as one whole piece, as if a
  // mirror (or a turn) were held up to the manuscript line. The words keep their own
  // click targets (hit testing follows the transform), the line numbers stay upright in
  // the left margin, and the turned line sits in a box sized to its real ink after the
  // transform, so sideways lines (90 / 270) stand in their own space without clipping
  // tall gallows or running into the neighbouring lines.
  function gxLineOn() { return gxActive() && S.gx.mode === "line" && S.script !== "eva"; }
  function gxUnwrapLine(ws) {
    const box = ws.querySelector(":scope > .gx-line-box");
    if (!box) return;
    const ln = box.firstElementChild;
    while (ln && ln.firstChild) ws.appendChild(ln.firstChild);
    box.remove();
    ws.classList.remove("gx-line-host");
    ws.parentElement.classList.remove("gx-line-row");
  }
  function gxWrapLine(ws) {
    let box = ws.querySelector(":scope > .gx-line-box");
    if (!box) {
      box = document.createElement("span");
      box.className = "gx-line-box";
      const ln = document.createElement("span");
      ln.className = "gx-line";
      while (ws.firstChild) ln.appendChild(ws.firstChild);
      box.appendChild(ln);
      ws.appendChild(box);
    }
    ws.classList.add("gx-line-host");
    ws.parentElement.classList.add("gx-line-row");
    return box;
  }
  // Real ink bounds of one glyph word (Voynich glyphs in Glyphs view, the glyph over its
  // EVA letters in Interlinear) in viewport coordinates.
  function gxWordInk(wEl, out) {
    const g = S.script === "inter" ? wEl.querySelector(":scope > .g") : wEl;
    if (g) {
      const cs = getComputedStyle(g);
      const m = gxInk(g.textContent, cs);
      const base = gxBaseline(g);
      const r = g.getBoundingClientRect();
      // where the text starts: inline word spans have no offsetWidth, so use a text range
      let bl = r.left;
      try {
        const rg = document.createRange();
        rg.selectNodeContents(g);
        const rr = rg.getBoundingClientRect();
        if (rr.width) bl = rr.left;
      } catch (err) { /* fall back to the border box */ }
      const adv = m.adv;
      const top = r.top + g.clientTop;
      const x0 = Math.min(0, -m.left), x1 = Math.max(adv, m.right, m.adv);
      out.push([bl + x0, top + base - m.asc, bl + x1, top + base + m.desc]);
    }
    if (S.script === "inter") {
      const t = wEl.querySelector(":scope > .t");
      if (t) { const r = t.getBoundingClientRect(); out.push([r.left, r.top, r.right, r.bottom]); }
    }
  }
  function layoutLine(box) {
    const ln = box.firstElementChild;
    const ws = box.parentElement;
    ln.style.transform = "";
    ln.style.left = "";
    ln.style.top = "";
    ln.style.width = "";
    const avail = ws.clientWidth;
    if (!avail) return;
    ln.style.width = avail + "px";
    const lr = ln.getBoundingClientRect();
    const rects = [];
    ln.querySelectorAll(".w").forEach((w) => gxWordInk(w, rects));
    ln.querySelectorAll(".ln-kind").forEach((k) => { const r = k.getBoundingClientRect(); rects.push([r.left, r.top, r.right, r.bottom]); });
    const top = lr.top + ln.clientTop, bottom = top + ln.clientHeight;
    let x0 = lr.left, x1 = lr.left + ln.offsetWidth, y0 = top, y1 = bottom;
    if (rects.length) {
      x0 = Math.min(...rects.map((q) => q[0]));
      x1 = Math.max(...rects.map((q) => q[2]));
      y0 = Math.min(top, ...rects.map((q) => q[1]));
      y1 = Math.max(bottom, ...rects.map((q) => q[3]));
    }
    // small breathing room so strokes at the edges are never shaved off
    const pad = 3;
    x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
    const bw = ln.offsetWidth, bh = ln.offsetHeight;
    const cx = lr.left + ln.clientLeft + bw / 2, cy = top + bh / 2;
    const a = (S.gx.rot * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
    const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => {
      const dx = x - cx, dy = y - cy;
      // CSS rotate() is clockwise in screen coords, then scaleX(-1) when mirrored
      let rx = dx * cos - dy * sin;
      const ry = dx * sin + dy * cos;
      if (S.gx.mirror) rx = -rx;
      return [rx, ry];
    });
    const minX = Math.min(...pts.map((q) => q[0])), maxX = Math.max(...pts.map((q) => q[0]));
    const minY = Math.min(...pts.map((q) => q[1])), maxY = Math.max(...pts.map((q) => q[1]));
    const boxW = maxX - minX, boxH = maxY - minY;
    box.style.width = boxW.toFixed(1) + "px";
    box.style.height = boxH.toFixed(1) + "px";
    // a mirrored line reads from the right, so its box sits against the right edge
    box.classList.toggle("gx-line-right", S.gx.mirror && S.gx.rot % 180 === 0);
    // place the line so the transformed ink's top-left lands on the box's top-left
    ln.style.left = (boxW / 2 - bw / 2 - (minX + maxX) / 2).toFixed(1) + "px";
    ln.style.top = (boxH / 2 - bh / 2 - (minY + maxY) / 2).toFixed(1) + "px";
    ln.style.transform = gxTransform();
  }
  function layoutLines(root) {
    if (!root) return;
    const on = gxLineOn();
    root.querySelectorAll(".ln-words").forEach((ws) => {
      if (!on) { gxUnwrapLine(ws); return; }
      layoutLine(gxWrapLine(ws));
    });
    root.classList.toggle("gx-lines", on);
  }
  // lines re-wrap when the transcription column changes width (divider drag, pane toggles,
  // window resize), so turned lines are measured again
  let gxBodyWidth = 0;
  if (window.ResizeObserver) {
    new ResizeObserver(() => {
      const body = $("#trans-body");
      const w = body.clientWidth;
      if (w === gxBodyWidth) return;
      gxBodyWidth = w;
      if (gxActive() && S.script !== "eva") fitGlyphSpacing(body);
    }).observe($("#trans-body"));
  }
  function fitGlyphSpacing(root) {
    if (!root) return;
    root.querySelectorAll(".gx-cell").forEach(layoutCell);
    if (root.id === "trans-body") layoutLines(root);
  }
  function paintWord(s, w) {
    s.classList.remove("gx-word", "gx-chars", "gx-side");
    s.style.transform = "";
    s.style.margin = "";
    if (S.script === "inter") {
      s.innerHTML = "";
      const g = document.createElement("span");
      g.className = "g";
      paintGlyph(g, w);
      g.setAttribute("aria-hidden", "true");
      const t = document.createElement("span");
      t.className = "t";
      t.textContent = w;
      s.appendChild(g);
      s.appendChild(t);
    } else if (S.script === "glyphs") {
      paintGlyph(s, w);
    } else {
      s.textContent = w;
    }
  }
  function repaintGlyphs() {
    const body = $("#trans-body");
    body.querySelectorAll(".w").forEach((s) => paintWord(s, s.dataset.word));
    fitGlyphSpacing(body);
    const sg = document.querySelector("#note-body .ws-glyph");
    if (sg && S.note && S.note.kind === "word") {
      paintGlyph(sg, S.note.ref.word, true);
      fitGlyphSpacing(sg.parentElement);
    }
    $("#trans-body").classList.toggle("gx-active", gxActive() && S.script !== "eva");
    syncGxControls();
  }
  function syncGxControls() {
    const on = gxActive();
    document.querySelectorAll(".glyph-xform").forEach((bar) => {
      const m = bar.querySelector('[data-gx="mirror"]');
      m.classList.toggle("is-on", S.gx.mirror);
      m.setAttribute("aria-pressed", String(S.gx.mirror));
      const r = bar.querySelector('[data-gx="rot"]');
      r.textContent = S.gx.rot ? "Rotate " + S.gx.rot + "\u00b0" : "Rotate 90\u00b0";
      r.classList.toggle("is-on", S.gx.rot !== 0);
      bar.querySelectorAll("[data-gx-mode]").forEach((b) => {
        const sel = b.dataset.gxMode === S.gx.mode;
        b.classList.toggle("is-on", sel);
        b.setAttribute("aria-pressed", String(sel));
      });
      bar.querySelector('[data-gx="reset"]').hidden = !on;
    });
  }
  function glyphXformBar(where) {
    const bar = document.createElement("div");
    bar.className = "glyph-xform gx-" + where;
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Mirror and rotate the Voynich glyphs");
    bar.innerHTML = '<span class="gx-label">Glyph</span>'
      + '<button type="button" data-gx="mirror" data-tip="Mirror the glyphs left to right">Mirror</button>'
      + '<button type="button" data-gx="rot" data-tip="Turn 90\u00b0 clockwise: 0\u00b0, 90\u00b0, 180\u00b0, 270\u00b0">Rotate 90\u00b0</button>'
      + '<span class="gx-modes" role="group" data-tip="By character: each glyph turns in place, letters keep their order. By word: the whole word turns as one piece. By line: each transcription line turns as one piece.">'
      + '<button type="button" data-gx-mode="char" data-tip="By character: each glyph turns in place, letters keep their left-to-right order">Char</button>'
      + '<button type="button" data-gx-mode="word" data-tip="By word: the whole word turns as one piece">Word</button>'
      + '<button type="button" data-gx-mode="line" data-tip="By line: each transcription line turns as one piece; a mirrored line reads right to left. The Word Note word turns as a whole.">Line</button></span>'
      + '<button type="button" data-gx="reset" data-tip="Back to the plain glyphs" hidden>Reset</button>';
    const showGlyphs = () => { if (S.script === "eva") setScript("glyphs"); };
    bar.querySelector('[data-gx="mirror"]').onclick = () => { S.gx.mirror = !S.gx.mirror; if (gxActive()) showGlyphs(); repaintGlyphs(); };
    bar.querySelector('[data-gx="rot"]').onclick = () => { S.gx.rot = (S.gx.rot + 90) % 360; if (gxActive()) showGlyphs(); repaintGlyphs(); };
    bar.querySelectorAll("[data-gx-mode]").forEach((b) => { b.onclick = () => { S.gx.mode = b.dataset.gxMode; if (gxActive()) showGlyphs(); repaintGlyphs(); }; });
    bar.querySelector('[data-gx="reset"]').onclick = () => { S.gx.mirror = false; S.gx.rot = 0; repaintGlyphs(); };
    return bar;
  }
  function setScript(mode) {
    if (!SCRIPT_MODES.includes(mode)) mode = "eva";
    S.script = mode;
    const body = $("#trans-body");
    body.classList.toggle("script-glyphs", mode === "glyphs");
    body.classList.toggle("script-inter", mode === "inter");
    document.querySelectorAll("#script-toggle button").forEach((b) => b.classList.toggle("is-on", b.dataset.script === mode));
    body.querySelectorAll(".w").forEach((s) => paintWord(s, s.dataset.word));
    fitGlyphSpacing(body);
    body.classList.toggle("gx-active", gxActive() && mode !== "eva");
  }

  function renderTranscription(data, jump) {
    const body = $("#trans-body");
    $("#trans-title").textContent = "EVA transcription · " + folioName(data);
    body.innerHTML = "";
    const wordNotes = noteSet("word"), lineNotes = noteSet("line");
    if (!data.transcription.length) {
      body.innerHTML = '<div class="empty">No EVA transcription for this image' + (data.section === "binding" ? " (binding)." : ".") + "</div>";
      return;
    }
    for (const pg of data.transcription) {
      const h = document.createElement("div");
      h.className = "pg-head";
      const v = pg.vars || {};
      h.innerHTML = "<span>" + esc(pg.page) + "</span><small>" + esc([v.L ? "Currier " + v.L : "", v.H ? "hand " + v.H : "", pg.lines.length + " lines"].filter(Boolean).join(" · ")) + "</small>";
      body.appendChild(h);
      for (const ln of pg.lines) {
        const row = document.createElement("div");
        row.className = "ln";
        row.dataset.page = pg.page;
        row.dataset.n = ln.n;
        const no = document.createElement("span");
        no.className = "ln-no" + (lineNotes.has(pg.page + "." + ln.n) ? " has-note" : "");
        no.textContent = ln.n + (ln.at ? " " + ln.at : "");
        if (lineNotes.has(pg.page + "." + ln.n)) no.removeAttribute("title");
        else no.title = pg.page + " line " + ln.n + " · " + ln.kind + " · open line note paper";
        no.onclick = () => openNote("line", { page: pg.page, n: ln.n }, pg.page + " line " + ln.n);
        row.appendChild(no);
        const ws = document.createElement("span");
        ws.className = "ln-words";
        ln.words.forEach((w, i) => {
          const s = document.createElement("span");
          s.className = "w" + (wordNotes.has(w) ? " has-note" : "");
          paintWord(s, w);
          s.dataset.word = w;
          s.dataset.i = i;
          if (wordNotes.has(w)) s.removeAttribute("title");
          else s.title = w + " · open word note paper and concordance";
          s.onclick = () => {
            const key = pg.page + ":" + ln.n + ":" + i;
            S.wordBoxes.selWord = w;
            S.wordBoxes.selKey = key;
            syncWordLayerClasses();
            const exact = S.wordBoxes.boxes.find((b) => b.key === key) || S.wordBoxes.boxes.find((b) => b.word === w);
            if (exact) panToWordBox(exact);
            openNote("word", { word: w, page: pg.page, n: ln.n }, "EVA word · " + w);
          };
          ws.appendChild(s);
          const sep = ln.seps[i];
          if (sep) {
            const q = document.createElement("span");
            q.className = "w-sep" + (sep === "," ? " unsure" : "");
            q.textContent = sep === "," ? "," : " ";
            if (sep === ",") q.title = "uncertain word space";
            ws.appendChild(q);
          }
        });
        if (ln.kind && ln.kind !== "paragraph") {
          const k = document.createElement("span");
          k.className = "ln-kind";
          k.textContent = ln.kind;
          ws.appendChild(k);
        }
        row.appendChild(ws);
        body.appendChild(row);
      }
    }
    fitGlyphSpacing(body);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { fitGlyphSpacing($("#trans-body")); fitGlyphSpacing($("#note-body")); });
    if (jump) highlightJump(jump);
  }
  function highlightJump(jump, panVellum = true) {
    document.querySelectorAll(".w.is-sel").forEach((x) => x.classList.remove("is-sel"));
    const row = document.querySelector('.ln[data-page="' + jump.page + '"][data-n="' + jump.n + '"]');
    if (row) {
      const w = [...row.querySelectorAll(".w")].find((x) => x.dataset.word === jump.word && (jump.i == null || Number(x.dataset.i) === jump.i));
      if (w) w.classList.add("is-sel");
      row.scrollIntoView({ block: "center" });
    }
    if (jump && jump.word) {
      const key = (jump.page && jump.n && jump.i != null) ? (jump.page + ":" + jump.n + ":" + jump.i) : null;
      S.wordBoxes.selWord = jump.word;
      S.wordBoxes.selKey = key;
      syncWordLayerClasses();
      if (panVellum) {
        const b = (key && S.wordBoxes.boxes.find((x) => x.key === key)) || S.wordBoxes.boxes.find((x) => x.word === jump.word);
        if (b) panToWordBox(b);
      }
    }
  }
  function markSelectedWord(word) {
    document.querySelectorAll(".w.is-sel").forEach((x) => x.classList.remove("is-sel"));
    if (!word) return;
    document.querySelectorAll(".w").forEach((x) => { if (x.dataset.word === word) x.classList.add("is-sel"); });
  }

  // ------------------------------------------------------------ note hover card
  // Floating preview of saved note fragments over noted words, line numbers and region boxes.
  const hoverCard = document.createElement("div");
  hoverCard.id = "note-hover";
  hoverCard.hidden = true;
  document.body.appendChild(hoverCard);
  let hoverEl = null, hoverPtr = null;

  function noteRow(kind, match) { return (S.notes[kind] || []).find(match) || null; }
  function hoverInfo(el) {
    if (!el || !el.closest) return null;
    const w = el.closest(".w.has-note");
    if (w) {
      const r = noteRow("word", (x) => x.word === w.dataset.word);
      return r && { el: w, kind: "word", word: w.dataset.word, row: r };
    }
    const no = el.closest(".ln-no.has-note");
    if (no) {
      const row = no.closest(".ln");
      if (!row) return null;
      const r = noteRow("line", (x) => x.page === row.dataset.page && String(x.n) === String(row.dataset.n));
      return r && { el: no, kind: "line", label: row.dataset.page + "." + row.dataset.n, row: r };
    }
    const wb = el.closest("[data-word-box]");
    if (wb) {
      const r = noteRow("word", (x) => x.word === wb.dataset.wordBox) || { count: 0, preview: [] };
      return { el: wb, kind: "word", word: wb.dataset.wordBox, row: r };
    }
    const g = el.closest("[data-note-region]");
    if (g) {
      const r = noteRow("region", (x) => x.folio === S.cur && x.id === g.dataset.noteRegion);
      const it = S.draw.items.find((x) => x.id === g.dataset.noteRegion);
      return r && { el: g, kind: "region", label: it && it.label ? "Region · " + it.label : "Region box", row: r };
    }
    return null;
  }
  function fillHover(info) {
    const frags = info.row.preview || [];
    const total = info.row.count || frags.length;
    let h = '<div class="nh-head">';
    if (info.kind === "word") h += '<span class="voy nh-glyph" aria-hidden="true">' + esc(info.word) + '</span><span class="nh-word">' + esc(info.word) + "</span>";
    else h += '<span class="nh-word">' + esc(info.label) + "</span>";
    h += '<span class="nh-count">' + total + " fragment" + (total === 1 ? "" : "s") + "</span></div>";
    for (const f of frags) h += '<div class="nh-frag"><span class="nh-kind">' + esc(f.kind) + '</span><span class="nh-text">' + esc(f.text) + "</span></div>";
    if (total > frags.length) h += '<div class="nh-more">+' + (total - frags.length) + " more · click to open the note paper</div>";
    else if (info.kind === "word" && !total) h += '<div class="nh-more">click to open Word Note</div>';
    hoverCard.innerHTML = h;
  }
  function placeHover(el) {
    const rect = el.getBoundingClientRect();
    const M = 8;
    const cw = hoverCard.offsetWidth, ch = hoverCard.offsetHeight;
    let left = rect.left;
    if (left + cw > window.innerWidth - M) left = window.innerWidth - cw - M;
    left = Math.max(M, left);
    let top = rect.top - ch - 6;
    if (top < M) top = rect.bottom + 6;
    if (top + ch > window.innerHeight - M) top = window.innerHeight - ch - M;
    top = Math.max(M, top);
    hoverCard.style.left = Math.round(left) + "px";
    hoverCard.style.top = Math.round(top) + "px";
  }
  function showHover(info) {
    hoverEl = info.el;
    fillHover(info);
    hoverCard.hidden = false;
    placeHover(info.el);
  }
  function hideHover() { hoverEl = null; hoverCard.hidden = true; }
  function refreshHover() {
    if (!hoverPtr) { hideHover(); return; }
    const info = hoverInfo(document.elementFromPoint(hoverPtr.x, hoverPtr.y));
    if (info) showHover(info); else hideHover();
  }
  document.addEventListener("pointermove", (e) => { if (e.pointerType !== "touch") hoverPtr = { x: e.clientX, y: e.clientY }; }, true);
  document.addEventListener("mouseover", (e) => {
    const info = hoverInfo(e.target);
    if (info) { if (info.el !== hoverEl || hoverCard.hidden) showHover(info); }
    else if (hoverEl) hideHover();
  });
  document.addEventListener("mouseout", (e) => {
    if (!e.relatedTarget && hoverEl) { hideHover(); hoverPtr = null; }
  });
  document.addEventListener("pointerdown", () => hideHover(), true);
  document.addEventListener("scroll", () => hideHover(), true);
  window.addEventListener("blur", () => hideHover());

  // ------------------------------------------------------------ word boxes on the vellum
  // "Box on vellum" in a Word Note: one-shot box for that EVA word, saved as a box with word: <eva>.
  function wordBoxes(word) { return S.draw.items.filter((it) => it.type === "box" && it.word === word); }
  function wordBoxBar(word) {
    const bar = document.createElement("div");
    bar.className = "word-box-bar";
    const active = !!(S.draw.wordBox && S.draw.wordBox.word === word);
    const b = document.createElement("button");
    b.type = "button";
    b.className = "tiny wb-go" + (active ? " is-on" : "");
    b.textContent = active ? "Cancel box" : "Box on vellum";
    b.title = active ? "stop boxing this word (Esc)" : "draw a box around this word on the manuscript vellum";
    b.onclick = () => { if (S.draw.wordBox && S.draw.wordBox.word === word) cancelWordBox(); else startWordBox(word); };
    bar.appendChild(b);
    const list = wordBoxes(word);
    if (list.length) {
      const c = document.createElement("button");
      c.type = "button";
      c.className = "tiny wb-count";
      c.textContent = list.length + (list.length === 1 ? " box" : " boxes") + " on folio";
      c.title = list.length === 1 ? "show the box on the vellum" : "show the next box on the vellum";
      c.onclick = () => cycleWordBox(word);
      bar.appendChild(c);
    }
    return bar;
  }
  function startWordBox(word) {
    if (S.draw.wordBox) cancelWordBox();
    S.draw.wordBox = { word, prevTool: S.draw.tool };
    if (!S.draw.visible) { S.draw.visible = true; $("#draw-visible").textContent = "Hide Layer"; }
    stage.classList.add("word-boxing");
    renderOverlay();
    status('Drag on the vellum to box "' + word + '" (Esc to cancel)');
    if (S.note && S.note.kind === "word") renderNote();
  }
  function endWordBox() {
    const wb = S.draw.wordBox;
    if (!wb) return;
    S.draw.wordBox = null;
    stage.classList.remove("word-boxing");
    setTool(S.draw.on ? "pan" : wb.prevTool);
  }
  function cancelWordBox() {
    if (!S.draw.wordBox) return;
    const word = S.draw.wordBox.word;
    endWordBox();
    gesture = null;
    renderOverlay();
    status('box for "' + word + '" cancelled');
    if (S.note && S.note.kind === "word") renderNote();
  }
  let flashTimer = null;
  function cycleWordBox(word) {
    const list = wordBoxes(word);
    if (!list.length) return;
    const i = list.findIndex((it) => it.id === S.draw.cycleId);
    const it = list[(i + 1) % list.length];
    if (!S.draw.visible) { S.draw.visible = true; $("#draw-visible").textContent = "Hide Layer"; }
    // pan so the box centre sits in the middle of the stage
    const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
    const pt = overlay.createSVGPoint();
    pt.x = cx; pt.y = cy;
    const m = overlay.getScreenCTM();
    if (m) {
      const sp = pt.matrixTransform(m);
      const sr = stage.getBoundingClientRect();
      S.view.px += sr.left + sr.width / 2 - sp.x;
      S.view.py += sr.top + sr.height / 2 - sp.y;
      applyView();
    }
    S.draw.cycleId = it.id;
    S.draw.flash = it.id;
    renderOverlay();
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { S.draw.flash = null; renderOverlay(); }, 1600);
    if (list.length > 1) status("box " + (((i + 1) % list.length) + 1) + " of " + list.length + ' for "' + word + '"');
  }

  // ------------------------------------------------------------ note paper
  function noteQuery(kind, ref) {
    const q = new URLSearchParams({ kind });
    for (const [k, v] of Object.entries(ref)) if (v != null) q.set(k, v);
    return q.toString();
  }
  async function openNote(kind, ref, title) {
    if (S.note && S.note.dirty) await saveNote();
    const data = await api("/api/note?" + noteQuery(kind, ref));
    S.note = { kind, ref, title: title || data.title, data, fragments: JSON.parse(JSON.stringify(data.fragments || [])), dirty: false, editing: -1 };
    $("#note").hidden = false;
    $("#note-kind").textContent = kind === "word" ? "word note" : kind === "line" ? "line note" : kind === "region" ? "region note" : "folio note";
    paintNoteTitle();
    if (kind === "word") {
      markSelectedWord(ref.word);
      S.wordBoxes.selWord = ref.word;
      if (S.wordBoxes.selKey && !S.wordBoxes.boxes.some((b) => b.key === S.wordBoxes.selKey && b.word === ref.word)) {
        S.wordBoxes.selKey = null;
      }
      syncWordLayerClasses();
    }
    renderOverlay();
    await renderNote();
  }
  // Word Note header: the Voynich glyph spelling beside the EVA word.
  function paintNoteTitle() {
    const n = S.note;
    const t = $("#note-title");
    if (!n) return;
    t.innerHTML = "";
    if (n.kind === "word" && n.ref.word) {
      const g = document.createElement("span");
      g.className = "voy";
      g.textContent = n.ref.word;
      g.title = "Voynich script";
      g.setAttribute("aria-hidden", "true");
      t.appendChild(g);
      // narrow top bar: just the word (#note-kind already says WORD NOTE)
      t.appendChild(document.createTextNode(n.ref.word));
      return;
    }
    t.appendChild(document.createTextNode(n.title || n.data.title || ""));
  }
  function closeNote() {
    if (S.note && S.note.dirty) saveNote();
    S.note = null;
    $("#note").hidden = true;
    document.querySelectorAll(".w.is-sel").forEach((x) => x.classList.remove("is-sel"));
    S.wordBoxes.selWord = null;
    S.wordBoxes.selKey = null;
    syncWordLayerClasses();
    if (S.draw.wordBox) cancelWordBox();
    renderOverlay();
  }
  async function showWordInspector(word) {
    await openNote("word", { word }, "EVA word · " + word);
  }

  async function renderNote() {
    const n = S.note;
    if (!n) return;
    const body = $("#note-body");
    body.innerHTML = "";
    const meta = document.createElement("div");
    meta.className = "note-meta";
    meta.textContent = n.data.cite + " · " + n.data.path + "/file.md";
    body.appendChild(meta);
    if (n.kind === "word" && n.ref.word) {
      const spec = document.createElement("div");
      spec.className = "word-specimen";
      const sg = document.createElement("span");
      sg.className = "voy ws-glyph";
      paintGlyph(sg, n.ref.word, true);
      sg.setAttribute("aria-hidden", "true");
      const se = document.createElement("span");
      se.className = "ws-eva";
      se.innerHTML = '<span class="ws-label">EVA</span>';
      se.appendChild(document.createTextNode(n.ref.word));
      spec.appendChild(sg); spec.appendChild(se);
      spec.appendChild(glyphXformBar("note"));
      body.appendChild(spec);
      fitGlyphSpacing(spec);
      syncGxControls();
      body.appendChild(wordBoxBar(n.ref.word));
    }
    n.fragments.forEach((fr, i) => {
      const d = document.createElement("div");
      d.className = "frag";
      if (n.editing === i) {
        d.innerHTML = '<div class="frag-top"><select class="ek" spellcheck="false">' + kindOptions(fr.kind) + '</select></div><textarea class="et" spellcheck="true"></textarea><div class="frag-actions"><button type="button" class="tiny ok">Keep</button><button type="button" class="tiny no">Cancel</button></div>';
        d.querySelector("textarea").value = fr.text;
        d.querySelector(".ok").onclick = () => {
          fr.kind = d.querySelector("select").value;
          fr.text = d.querySelector("textarea").value;
          n.editing = -1; n.dirty = true; saveNote().then(renderNote);
        };
        d.querySelector(".no").onclick = () => { n.editing = -1; renderNote(); };
      } else {
        d.innerHTML = '<div class="frag-top"><span class="frag-kind">' + esc(fr.kind) + '</span><button type="button" class="tiny ed">Edit</button><button type="button" class="tiny rm">Drop</button></div><div class="frag-body">' + esc(fr.text) + "</div>";
        d.querySelector(".ed").onclick = () => { n.editing = i; renderNote(); };
        d.querySelector(".rm").onclick = async () => {
          const ok = await dialog({ title: "Drop fragment", text: "Drop this " + fr.kind + " fragment from the note paper?", ok: "Drop" });
          if (!ok) return;
          n.fragments.splice(i, 1); n.dirty = true; await saveNote(); renderNote();
        };
      }
      body.appendChild(d);
    });
    const add = document.createElement("div");
    add.className = "frag frag-new";
    add.innerHTML = '<div class="frag-top"><select class="nk">' + kindOptions("hypothesis") + '</select><span class="frag-kind" style="text-align:right">new fragment</span></div><textarea class="nt" spellcheck="true" placeholder="write on the note paper…"></textarea>';
    body.appendChild(add);
    const acts = document.createElement("div");
    acts.className = "note-actions";
    acts.innerHTML = '<button type="button" class="tiny add">Add fragment</button><span class="note-saved" id="note-saved"></span>';
    acts.querySelector(".add").onclick = async () => {
      const text = add.querySelector(".nt").value.trim();
      if (!text) return;
      n.fragments.push({ kind: add.querySelector(".nk").value, text });
      n.dirty = true;
      await saveNote();
      renderNote();
    };
    body.appendChild(acts);
    if (n.kind === "word") await renderConcordance(body, n.ref.word, n.ref.page, n.ref.n);
    if (n.kind === "region") {
      const it = S.draw.items.find((x) => x.id === n.ref.id);
      const p = document.createElement("div");
      p.className = "conc";
      p.innerHTML = "<h3>Region</h3><div class=\"sum\">" + (it ? "box at " + Math.round(it.x) + ", " + Math.round(it.y) + " · " + Math.round(it.w) + "×" + Math.round(it.h) + " px" + (it.label ? " · " + esc(it.label) : "") : "the box is no longer on the vellum") + "</div>";
      body.appendChild(p);
    }
  }
  function kindOptions(sel) {
    const kinds = FRAG_KINDS.includes(sel) || !sel ? FRAG_KINDS : [sel, ...FRAG_KINDS];
    return kinds.map((k) => '<option value="' + esc(k) + '"' + (k === sel ? " selected" : "") + ">" + esc(k) + "</option>").join("");
  }
  async function saveNote() {
    const n = S.note;
    if (!n || !n.dirty) return;
    n.dirty = false;
    try {
      const res = await put("/api/note", { kind: n.kind, ref: n.ref, fragments: n.fragments });
      n.data = res;
      S.notes = await api("/api/notes");
      const s = $("#note-saved");
      if (s) s.textContent = "saved";
      if (S.data) renderTranscription(S.data);
      renderWordLayer();
      renderOverlay();
      refreshHover();
    } catch (err) {
      n.dirty = true;
      status("note could not be saved");
    }
  }

  async function renderConcordance(body, word, page, n) {
    const c = await api("/api/concordance?word=" + encodeURIComponent(word) + (page ? "&page=" + encodeURIComponent(page) + "&n=" + encodeURIComponent(n) : ""));
    if (!S.note || S.note.kind !== "word" || S.note.ref.word !== word) return;
    const box = document.createElement("div");
    box.className = "conc";
    box.innerHTML = "<h3>Concordance · " + esc(word) + "</h3><div class=\"sum\">" + c.count + " occurrence" + (c.count === 1 ? "" : "s") + " on " + c.folios + " folio" + (c.folios === 1 ? "" : "s") + "</div>";
    const list = document.createElement("div");
    let shown = 0;
    const LIMIT = 60;
    const addRows = () => {
      const slice = c.rows.slice(shown, shown + LIMIT);
      for (const r of slice) {
        const row = document.createElement("div");
        row.className = "conc-row" + (r.here ? " here" : "");
        const line = r.line.replace(new RegExp("(^| )" + word.replace(/[.*+?^$()|[\]\\]/g, "\\$&") + "( |$)", "g"), "$1[" + word + "]$2");
        row.innerHTML = '<span class="conc-loc">' + esc(r.page) + "." + esc(r.n) + '</span><span class="conc-line">' + esc(line) + "</span>";
        row.title = "jump to " + r.page + " line " + r.n + (r.folio ? " (folio " + r.folio_label + ")" : "");
        row.onclick = async () => {
          if (!r.folio) return;
          $("#trans").classList.remove("hidden");
          if (S.cur !== r.folio) await openFolio(r.folio, { page: r.page, n: r.n, word });
          else highlightJump({ page: r.page, n: r.n, word, i: r.i });
        };
        list.appendChild(row);
      }
      shown += slice.length;
      const old = box.querySelector(".conc-more");
      if (old) old.remove();
      if (shown < c.rows.length) {
        const m = document.createElement("button");
        m.type = "button";
        m.className = "tiny conc-more";
        m.textContent = "show more (" + (c.rows.length - shown) + " left)";
        m.onclick = addRows;
        box.appendChild(m);
      }
    };
    box.appendChild(list);
    addRows();
    if (!c.count) box.querySelector(".sum").textContent = "no occurrences in the ZL transcription";
    body.appendChild(box);
  }

  // ------------------------------------------------------------ bulk download
  let dlTimer = null;
  async function pollDownload() {
    const s = await api("/api/download/status");
    const pct = s.total ? Math.round((s.done / s.total) * 100) : (s.state === "done" ? 100 : 0);
    $("#dl-fill").style.width = pct + "%";
    const cur = s.current && S.byId.get(s.current) ? folioName(S.byId.get(s.current)) : "";
    let t = "";
    if (s.state === "running") t = "Downloading folios · " + s.done + " / " + s.total + (cur ? " · " + cur : "");
    else if (s.state === "paused") t = "Paused · " + s.done + " / " + s.total;
    else if (s.state === "done") t = s.total ? "Done · " + s.saved + " / " + s.canvases + " saved offline" + (s.failed.length ? " · " + s.failed.length + " failed" : "") : "Every folio is already saved offline";
    else if (s.state === "cancelled") t = "Cancelled · " + s.saved + " / " + s.canvases + " saved offline";
    else t = s.saved + " / " + s.canvases + " saved offline";
    $("#dl-text").textContent = t;
    $("#dl-pause").textContent = s.state === "paused" ? "Resume" : "Pause";
    $("#dl-pause").disabled = !(s.state === "running" || s.state === "paused");
    $("#dl-cancel").disabled = !(s.state === "running" || s.state === "paused");
    const running = s.state === "running" || s.state === "paused";
    if (running || s.done) {
      const fresh = await api("/api/folios");
      S.folios = fresh.folios;
      S.byId = new Map(S.folios.map((f) => [f.id, f]));
      renderThumbs();
    }
    clearTimeout(dlTimer);
    if (running) dlTimer = setTimeout(pollDownload, 800);
  }

  // ------------------------------------------------------------ column splitters
  // Drag the divider beside a column to widen or narrow it; double-click puts that column back to its default width.
  // Widths are kept in localStorage so the layout you chose is still there next time.
  const COL_KEY = "evb.colWidths.v1";
  const COLS = {
    browser: { el: "#browser", split: "#split-browser", def: 250, min: 150, maxFrac: 0.45, dir: 1 },
    trans: { el: "#trans", split: "#split-trans", def: 330, min: 220, maxFrac: 0.65, dir: -1 },
    note: { el: "#note", split: "#split-note", def: 350, min: 240, maxFrac: 0.65, dir: -1 },
  };
  const STAGE_MIN = 180;
  const colW = { browser: 250, trans: 330, note: 350 };
  const work = $(".work");
  function colShown(name) {
    const el = $(COLS[name].el);
    return name === "note" ? !el.hidden : !el.classList.contains("hidden");
  }
  function colSplitsWidth() {
    let n = 0;
    for (const k of Object.keys(COLS)) if (colShown(k)) n += 7;
    return n;
  }
  function colClamp(name, px) {
    const c = COLS[name];
    let others = 0;
    for (const k of Object.keys(COLS)) if (k !== name && colShown(k)) others += colW[k];
    const room = work.clientWidth - others - colSplitsWidth() - STAGE_MIN;
    const max = Math.max(c.min, Math.min(Math.round(window.innerWidth * c.maxFrac), room));
    return Math.round(Math.max(c.min, Math.min(max, px)));
  }
  // split-screen widths (around 760 px) with the note paper open: the columns at their minimums plus the
  // vellum minimum are wider than the window, so the shown columns share the squeeze (never below COL_FLOOR)
  // and the window gets no horizontal scroll. The chosen widths in colW are left alone.
  const COL_FLOOR = { browser: 120, trans: 150, note: 160 };
  function colApply() {
    const shown = Object.keys(COLS).filter(colShown);
    const disp = {};
    for (const k of shown) disp[k] = colW[k];
    const room = work.clientWidth - colSplitsWidth();
    let used = shown.reduce((a, k) => a + disp[k], 0);
    let over = used + STAGE_MIN - room;
    // the folio rail (with the search box) gives way last
    for (const group of [shown.filter((k) => k !== "browser"), shown.filter((k) => k === "browser")]) {
      for (let i = 0; i < 12 && over > 0; i++) {
        let slack = 0;
        for (const k of group) slack += Math.max(0, disp[k] - COL_FLOOR[k]);
        if (slack <= 0) break;
        const take = Math.min(over, slack);
        for (const k of group) {
          const s = Math.max(0, disp[k] - COL_FLOOR[k]);
          if (s > 0) disp[k] -= take * s / slack;
        }
        used = shown.reduce((a, k) => a + disp[k], 0);
        over = used + STAGE_MIN - room;
      }
    }
    for (const k of Object.keys(COLS)) work.style.setProperty("--col-" + k, (disp[k] != null ? Math.floor(disp[k]) : colW[k]) + "px");
    fitSearchPlaceholder();
  }
  // narrow folio rail: keep the search placeholder readable instead of cut off mid-word
  const SEARCH_PH = "folio (f1r) or EVA word (daiin)";
  const SEARCH_PH_SHORT = "folio or EVA word";
  function fitSearchPlaceholder() {
    if (document.body.classList.contains("rw-posh")) { const i = document.querySelector("#search"); if (i && !i.value) i.placeholder = "folio or EVA word"; return; }
    const inp = $("#search");
    if (!inp || !inp.clientWidth) return;
    const cs = getComputedStyle(inp);
    const ctx = fitSearchPlaceholder.ctx || (fitSearchPlaceholder.ctx = document.createElement("canvas").getContext("2d"));
    const avail = inp.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
    inp.style.fontSize = "";
    ctx.font = cs.font;
    if (ctx.measureText(SEARCH_PH).width <= avail) { inp.placeholder = SEARCH_PH; return; }
    inp.placeholder = SEARCH_PH_SHORT;
    for (const px of [parseFloat(cs.fontSize), 12, 11, 10]) {
      inp.style.fontSize = px + "px";
      ctx.font = cs.font.replace(/\b[\d.]+px/, px + "px");
      if (ctx.measureText(SEARCH_PH_SHORT).width <= avail) return;
    }
  }
  // window or layout got smaller: pull the widest columns back in so the vellum keeps its minimum
  function colFitAll() {
    // narrow windows stack the panes and fold the rail, so the chosen column widths are left alone
    if (window.matchMedia("(max-width: 680px)").matches) { colApply(); return; }
    for (let i = 0; i < 8; i++) {
      let used = colSplitsWidth();
      for (const k of Object.keys(COLS)) if (colShown(k)) used += colW[k];
      const over = used + STAGE_MIN - work.clientWidth;
      if (over <= 0) break;
      let best = null, slack = 0;
      for (const k of Object.keys(COLS)) {
        if (!colShown(k)) continue;
        const s = colW[k] - COLS[k].min;
        if (s > slack) { slack = s; best = k; }
      }
      if (!best) break;
      colW[best] = Math.max(COLS[best].min, colW[best] - over);
    }
    colApply();
  }
  function colSyncSplits() {
    for (const k of Object.keys(COLS)) {
      const sp = $(COLS[k].split);
      sp.classList.toggle("is-off", !colShown(k));
      sp.setAttribute("aria-valuenow", String(colW[k]));
    }
  }
  function colSave() {
    try { localStorage.setItem(COL_KEY, JSON.stringify(colW)); } catch (e) { /* private mode */ }
  }
  function colLoad() {
    try {
      const v = JSON.parse(localStorage.getItem(COL_KEY) || "null");
      if (v && typeof v === "object") for (const k of Object.keys(COLS)) if (Number.isFinite(v[k]) && v[k] > 0) colW[k] = Math.round(v[k]);
    } catch (e) { /* ignore bad saved value */ }
  }
  function colSet(name, px, save) {
    colW[name] = colClamp(name, px);
    colApply();
    colSyncSplits();
    applyView();
    if (save) colSave();
  }
  function colLayoutChanged() {
    colSyncSplits();
    colFitAll();
    applyView();
  }
  function wireColumns() {
    colLoad();
    for (const name of Object.keys(COLS)) {
      const sp = $(COLS[name].split);
      const c = COLS[name];
      sp.setAttribute("aria-valuemin", String(c.min));
      let drag = null;
      sp.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        drag = { id: e.pointerId, x: e.clientX, w: $(c.el).getBoundingClientRect().width || colW[name] };
        try { sp.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
        sp.classList.add("is-drag");
        document.body.classList.add("col-resizing");
      });
      sp.addEventListener("pointermove", (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        colSet(name, drag.w + (e.clientX - drag.x) * c.dir, false);
      });
      const end = (e) => {
        if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
        drag = null;
        try { sp.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
        sp.classList.remove("is-drag");
        document.body.classList.remove("col-resizing");
        colSave();
        applyView();
      };
      sp.addEventListener("pointerup", end);
      sp.addEventListener("pointercancel", end);
      sp.addEventListener("lostpointercapture", end);
      sp.addEventListener("dblclick", (e) => { e.preventDefault(); colSet(name, c.def, true); });
      sp.addEventListener("keydown", (e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          colSet(name, colW[name] + (e.key === "ArrowRight" ? 1 : -1) * 16 * c.dir, true);
        } else if (e.key === "Home" || e.key === "Enter") {
          e.preventDefault();
          colSet(name, c.def, true);
        }
      });
    }
    // a pane opened or closed: hide its divider and re-check the fit
    const mo = new MutationObserver(colLayoutChanged);
    mo.observe($("#browser"), { attributes: true, attributeFilter: ["class"] });
    mo.observe($("#trans"), { attributes: true, attributeFilter: ["class"] });
    mo.observe($("#note"), { attributes: true, attributeFilter: ["hidden"] });
    window.addEventListener("resize", colLayoutChanged);
    colApply();
    colLayoutChanged();
  }

  // ------------------------------------------------------------ wiring
  function wire() {
    wireColumns();
    $("#toggle-browser").onclick = () => { $("#browser").classList.toggle("hidden"); $("#toggle-browser").classList.toggle("is-on", !$("#browser").classList.contains("hidden")); setTimeout(() => applyView(), 0); };
    $("#toggle-browser").classList.add("is-on");
    $("#toggle-trans").onclick = () => { $("#trans").classList.toggle("hidden"); $("#toggle-trans").classList.toggle("is-on", !$("#trans").classList.contains("hidden")); };
    $("#toggle-trans").classList.add("is-on");
    $("#toggle-vellum").onclick = () => {
      S.draw.on = !S.draw.on;
      $("#draw-tools").hidden = !S.draw.on;
      $("#toggle-vellum").classList.toggle("is-on", S.draw.on);
      if (S.draw.on && !S.draw.visible) { S.draw.visible = true; $("#draw-visible").textContent = "Hide Layer"; renderOverlay(); }
      setTool(S.draw.on ? "ink" : "pan");
    };
    $("#prev-folio").onclick = () => stepFolio(-1);
    $("#next-folio").onclick = () => stepFolio(1);
    $("#search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 220); });
    $("#search").addEventListener("keydown", async (e) => {
      if (e.key !== "Enter") return;
      // the search waits 220 ms after typing; Enter runs it now so the first match is the one that opens
      clearTimeout(searchTimer);
      const q = $("#search").value.trim();
      if (q !== S.query) await runSearch();
      if ($("#search").value.trim() !== q) return;
      const l = visibleFolios();
      if (l.length) openFolio(l[0].id);
    });
    $("#search-clear").onclick = () => { $("#search").value = ""; runSearch(); };

    $("#zoom-in").onclick = () => zoomAt(1.25);
    $("#zoom-out").onclick = () => zoomAt(0.8);
    $("#view-fit").onclick = fitView;
    $("#view-100").onclick = () => { S.view.scale = 1; S.view.px = 0; S.view.py = 0; applyView(); };
    $("#toggle-word-boxes").onclick = () => {
      if (!S.wordBoxes.boxes.length) return;
      S.wordBoxes.show = !S.wordBoxes.show;
      syncWordBoxButton();
    };
    $("#trans-body").addEventListener("pointerover", (e) => {
      const wEl = e.target.closest && e.target.closest(".w");
      if (!wEl) return;
      const row = wEl.closest(".ln");
      const key = row ? (row.dataset.page + ":" + row.dataset.n + ":" + wEl.dataset.i) : null;
      setWbHoverFromEva(wEl.dataset.word, key);
    });
    $("#trans-body").addEventListener("pointerout", (e) => {
      const wEl = e.target.closest && e.target.closest(".w");
      if (!wEl) return;
      if (e.relatedTarget && wEl.contains(e.relatedTarget)) return;
      setWbHoverFromEva(null, null);
    });
    $("#view-reset").onclick = () => resetView(false);
    $("#flip-h").onclick = () => { S.view.fh = !S.view.fh; applyView(); };
    $("#flip-v").onclick = () => { S.view.fv = !S.view.fv; applyView(); };
    $("#zoom-slider").oninput = (e) => setZoom(Number(e.target.value) / 100);
    $("#rot-btn").onclick = (e) => { e.stopPropagation(); togglePop("#rot-btn", "#rot-pop"); };
    $("#fx-btn").onclick = (e) => { e.stopPropagation(); togglePop("#fx-btn", "#fx-pop"); };
    for (const pop of ["#rot-pop", "#fx-pop"]) $(pop).addEventListener("pointerdown", (e) => e.stopPropagation());
    document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".pop-wrap")) closePops(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closePops(); if (S.draw.wordBox) cancelWordBox(); } });
    $("#rot-ccw").onclick = () => { S.view.rot -= 90; applyView(); };
    $("#rot-cw").onclick = () => { S.view.rot += 90; applyView(); };
    $("#rot-180").onclick = () => { S.view.rot += 180; applyView(); };
    $("#rot-dial").oninput = (e) => { S.view.rot = Number(e.target.value); applyView(); };
    $("#rot-reset").onclick = () => { S.view.rot = 0; S.view.fh = false; S.view.fv = false; applyView(); };
    for (const [id, key] of [["contrast", "contrast"], ["brightness", "brightness"], ["black", "black"], ["white", "white"], ["gamma", "gamma"]]) {
      $("#fx-" + id).oninput = (e) => { S.view[key] = Number(e.target.value); if (key === "black" || key === "white" || key === "gamma") updateLevels(); if (key === "contrast" || key === "brightness") rememberPaperPrefs(); applyView(); };
    }
    $("#fx-invert").onclick = () => { S.view.invert = !S.view.invert; applyView(); };
    $("#fx-reset").onclick = resetFx;
    document.querySelectorAll("#script-toggle button").forEach((b) => { b.onclick = () => setScript(b.dataset.script); });

    document.querySelectorAll(".tool").forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
    $("#pen-width").oninput = (e) => { S.draw.width = Number(e.target.value); };
    $("#draw-undo").onclick = () => {
      const prev = S.draw.undo.pop();
      if (prev == null) { drawState("nothing to undo"); return; }
      S.draw.items = JSON.parse(prev);
      S.draw.selected = null;
      renderOverlay();
      queueVellumSave();
    };
    $("#draw-visible").onclick = () => {
      S.draw.visible = !S.draw.visible;
      $("#draw-visible").textContent = S.draw.visible ? "Hide Layer" : "Show Layer";
      $("#draw-visible").classList.toggle("is-on", !S.draw.visible);
      renderOverlay();
    };
    $("#draw-clear").onclick = async () => {
      if (!S.draw.items.length) return;
      const ok = await dialog({ title: "Clear vellum", text: "Clear every drawing, highlight, region box and label on this folio? Undo can bring them back until you leave the folio.", ok: "Clear" });
      if (!ok) return;
      snapshot();
      S.draw.items = [];
      S.draw.selected = null;
      renderOverlay();
      queueVellumSave();
    };
    $("#folio-note").onclick = () => { if (S.cur) openNote("folio", { folio: S.cur }, "Folio note · " + folioName(S.byId.get(S.cur))); };
    $("#note-close").onclick = closeNote;

    $("#download-all").onclick = async () => {
      $("#dl-panel").hidden = false;
      await post("/api/download/start");
      pollDownload();
    };
    $("#dl-pause").onclick = async () => {
      const s = await api("/api/download/status");
      await post(s.state === "paused" ? "/api/download/start" : "/api/download/pause");
      pollDownload();
    };
    $("#dl-cancel").onclick = async () => { await post("/api/download/cancel"); setTimeout(pollDownload, 300); };
    $("#dl-close").onclick = () => { $("#dl-panel").hidden = true; };

    window.addEventListener("resize", () => applyView());
    window.addEventListener("keydown", (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
      if (typing || !$("#modal-back").hidden) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && S.draw.on) { e.preventDefault(); $("#draw-undo").click(); }
      if (e.key === "ArrowLeft" && e.altKey) stepFolio(-1);
      if (e.key === "ArrowRight" && e.altKey) stepFolio(1);
    });
    window.addEventListener("beforeunload", () => { flushVellum(); });
    window.addEventListener("pagehide", flushPaperPrefsOnClose);
  }

  async function boot() {
    $("#trans").insertBefore(glyphXformBar("trans"), $("#trans-body"));
    wire();
    renderSwatches();
    setScript("eva");
    const d = await api("/api/folios");
    S.folios = d.folios;
    S.byId = new Map(S.folios.map((f) => [f.id, f]));
    S.sections = d.sections;
    S.stats = d.stats;
    S.vellumSet = new Set(d.vellum || []);
    for (const [fid, p] of Object.entries(d.paper_settings || {})) paperPrefs.set(fid, p);
    S.notes = d.notes || S.notes;
    renderSections();
    renderThumbs();
    status(d.stats.canvases + " images · " + d.stats.eva_pages + " EVA pages · " + d.stats.words + " EVA words");
    if (d.paper_settings_error) setTimeout(() => status("could not read saved contrast and brightness"), 0);
    const want = new URLSearchParams(location.search).get("folio");
    await openFolio(want && S.byId.has(want) ? want : "f1r");
    const dl = await api("/api/download/status");
    if (dl.state === "running" || dl.state === "paused") { $("#dl-panel").hidden = false; pollDownload(); }
  }
  boot().catch((err) => status("could not load: " + err.message));
  window.EVB = S;
})();


/* ======================================================================
   Rosewood OS posh HIG pass (Dec 27, 2026) · emsVOYNICH
   Custom Rosewood tooltips (no browser title tooltips), host toast forwarding,
   title bar "emsVOYNICH · <folio>", rail toggle symmetry, quiet More menu,
   keyboard shortcuts sheet, sources & credits.
   ====================================================================== */
(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);

  // ---- no browser-default tooltips: move every title into data-tip ----
  function detitle(root) {
    if (!root || root.nodeType !== 1) return;
    const list = [];
    if (root.hasAttribute("title")) list.push(root);
    root.querySelectorAll("[title]").forEach((n) => list.push(n));
    for (const n of list) {
      const t = n.getAttribute("title");
      n.removeAttribute("title");
      if (t && !n.hasAttribute("data-tip")) n.setAttribute("data-tip", t);
      if (t && !n.hasAttribute("aria-label") && !n.textContent.trim()) n.setAttribute("aria-label", t);
    }
  }
  detitle(document.documentElement);
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "attributes") detitle(m.target);
      else m.addedNodes.forEach((n) => detitle(n));
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });

  // ---- Rosewood tooltip ----
  const tip = $("#rw-tip");
  let tipFor = null, tipTimer = null;
  function hideTip() { clearTimeout(tipTimer); tip.hidden = true; tipFor = null; }
  function showTip(node) {
    const text = node.getAttribute("data-tip");
    if (!text) return;
    tip.textContent = text;
    tip.hidden = false;
    const r = node.getBoundingClientRect();
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
    let top = r.bottom + 7;
    if (top + h > window.innerHeight - 8) top = r.top - h - 7;
    tip.style.left = left + "px";
    tip.style.top = Math.max(8, top) + "px";
  }
  document.addEventListener("pointerover", (e) => {
    const node = e.target.closest && e.target.closest("[data-tip]");
    if (!node || node === tipFor) return;
    hideTip();
    tipFor = node;
    tipTimer = setTimeout(() => { if (tipFor === node && node.isConnected) showTip(node); }, 420);
  });
  document.addEventListener("pointerout", (e) => {
    if (tipFor && !tipFor.contains(e.relatedTarget)) hideTip();
  });
  document.addEventListener("pointerdown", hideTip, true);
  // A panel that opens under a resting pointer must not raise a tooltip until the pointer moves again.
  document.addEventListener("pointermove", (e) => {
    if (tipFor && !tipFor.isConnected) hideTip();
    if (tipFor && !tip.hidden && !tipFor.matches(":hover")) hideTip();
  }, true);
  const tipWatch = setInterval(() => { if (tipFor && (!tipFor.isConnected || (!tip.hidden && !tipFor.matches(":hover")))) hideTip(); }, 300);
  document.addEventListener("keydown", hideTip, true);
  window.addEventListener("blur", hideTip);

  // ---- toasts: forward to Rosewood OS when embedded, else local top-center toast ----
  const toastEl = $("#rw-toast");
  let toastTimer = null;
  function toast(message, kind = "info") {
    if (!message) return;
    if (window.parent && window.parent !== window) {
      try { window.parent.postMessage({ type: "rosewood:toast", message, kind, rom: "elle.evb", source: "emsVOYNICH" }, "*"); } catch (e) {}
      return;
    }
    toastEl.textContent = message;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, kind === "warn" || kind === "error" ? 5200 : 3600);
  }
  window.EVBToast = toast;

  // status line changes become quiet toasts only for failures worth noticing
  const statusEl = $("#status");
  let lastStatus = statusEl.textContent;
  new MutationObserver(() => {
    const t = statusEl.textContent.trim();
    if (t && t !== lastStatus && /could not|not available/i.test(t)) toast(t, "error");
    lastStatus = t;
  }).observe(statusEl, { childList: true, characterData: true, subtree: true });

  // note saved -> toast
  document.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest(".note-actions .add, .frag .ok, .frag .rm");
    if (!b) return;
    setTimeout(() => {
      const s = $("#note-saved");
      if (b.classList.contains("rm")) return;
      if (s && s.textContent === "saved") toast("Note saved.", "success");
    }, 400);
  });

  // ---- title bar: emsVOYNICH · <folio> ----
  const winTitle = $("#rw-win-title");
  const folioTitle = $("#folio-title");
  function syncTitle() {
    const f = window.EVB && window.EVB.cur;
    const label = f ? "emsVOYNICH · " + f : "emsVOYNICH";
    if (winTitle.textContent !== label) winTitle.textContent = label;
    if (document.title !== label) document.title = label;
  }
  new MutationObserver(syncTitle).observe(folioTitle, { childList: true, characterData: true, subtree: true });
  syncTitle();

  // ---- folio rail toggle symmetry ----
  const browser = $("#browser");
  const hideBtn = $("#toggle-browser");
  const showBtn = $("#show-browser");
  function syncRail() {
    const shut = browser.classList.contains("hidden");
    showBtn.hidden = !shut;
    hideBtn.setAttribute("aria-pressed", String(!shut));
    hideBtn.setAttribute("aria-label", shut ? "Show the folio browser" : "Hide the folio browser");
    hideBtn.setAttribute("data-tip", shut ? "Show folios (Ctrl+B)" : "Hide folios (Ctrl+B)");
    hideBtn.classList.toggle("is-on", !shut);
    $("#toggle-trans").setAttribute("aria-pressed", String(!$("#trans").classList.contains("hidden")));
    $("#toggle-vellum").setAttribute("aria-pressed", String(!$("#draw-tools").hidden));
  }
  showBtn.addEventListener("click", () => { hideBtn.click(); syncRail(); });
  hideBtn.addEventListener("click", () => setTimeout(syncRail, 0));
  $("#toggle-trans").addEventListener("click", () => setTimeout(syncRail, 0));
  $("#toggle-vellum").addEventListener("click", () => setTimeout(syncRail, 0));
  syncRail();

  // ---- search clear only while there is something to clear ----
  const search = $("#search");
  const clearBtn = $("#search-clear");
  const syncClear = () => { clearBtn.hidden = !search.value; };
  search.addEventListener("input", syncClear);
  clearBtn.addEventListener("click", () => setTimeout(syncClear, 0));
  syncClear();

  // ---- Folio note: the same button closes the folio note it opened ----
  $("#folio-note").addEventListener("click", (e) => {
    const n = window.EVB && window.EVB.note;
    if (n && n.kind === "folio" && !$("#note").hidden && $("#folio-note").dataset.armed === "1") {
      e.stopImmediatePropagation();
      $("#note-close").click();
      $("#folio-note").dataset.armed = "0";
      $("#folio-note").classList.remove("is-on");
    } else {
      $("#folio-note").dataset.armed = "1";
      setTimeout(() => $("#folio-note").classList.add("is-on"), 0);
    }
  }, true);
  $("#note-close").addEventListener("click", () => { $("#folio-note").dataset.armed = "0"; $("#folio-note").classList.remove("is-on"); });

  // ---- quiet More menu (rare utilities only) ----
  const moreBtn = $("#more-btn");
  const morePop = $("#more-pop");
  function closeMore() { morePop.hidden = true; moreBtn.setAttribute("aria-expanded", "false"); }
  moreBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = morePop.hidden;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    morePop.hidden = !open;
    moreBtn.setAttribute("aria-expanded", String(open));
  });
  document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".rw-more-wrap")) closeMore(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMore(); });

  // ---- custom sheets built on the ROM's own modal ----
  let sheetKind = null; // "shortcuts" | "credits" while a posh sheet is open
  let sheetReturnFocus = null;
  function sheetOpen() { return sheetKind !== null && !$("#modal-back").hidden; }
  function closeSheet() {
    if (!sheetOpen()) return;
    const back = $("#modal-back");
    back.hidden = true;
    sheetKind = null;
    $("#modal-ok").onclick = null;
    $("#modal-text").textContent = "";
    if (sheetReturnFocus && sheetReturnFocus.isConnected) { try { sheetReturnFocus.focus({ preventScroll: true }); } catch (e) {} }
    sheetReturnFocus = null;
  }
  function sheet(title, html, kind) {
    const back = $("#modal-back");
    if (!sheetOpen()) sheetReturnFocus = document.activeElement;
    $("#modal-title").textContent = title;
    $("#modal-text").innerHTML = html;
    $("#modal-input").hidden = true;
    $("#modal-cancel").hidden = true;
    $("#modal-ok").textContent = "Close";
    back.hidden = false;
    sheetKind = kind;
    $("#modal-ok").onclick = closeSheet;
    setTimeout(() => $("#modal-ok").focus(), 20);
  }
  // Esc, the dimmed backdrop, and ? again all close the open sheet (toggle symmetry)
  $("#modal-back").addEventListener("pointerdown", (e) => { if (e.target === $("#modal-back") && sheetOpen()) closeSheet(); });
  window.addEventListener("keydown", (e) => {
    if (!sheetOpen()) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeSheet(); return; }
    if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey && sheetKind === "shortcuts") { e.preventDefault(); e.stopPropagation(); closeSheet(); }
  }, true);
  const SHORTCUTS = [
    ["Search folios or EVA words", "Ctrl K"],
    ["Open the first search match", "Enter"],
    ["Previous / next folio", "Alt ← / Alt →"],
    ["Show or hide the folio browser", "Ctrl B"],
    ["Show or hide the transcription", "Ctrl T"],
    ["Draw on vellum", "Ctrl D"],
    ["Show or hide word outlines", "W"],
    ["Undo a vellum mark", "Ctrl Z"],
    ["Zoom in / out", "Wheel"],
    ["Keyboard shortcuts", "?"],
    ["Close a menu or sheet", "Esc"],
  ];
  function showShortcuts() {
    closeMore();
    sheet("Keyboard shortcuts", '<div class="rw-shortcuts">' + SHORTCUTS.map(([a, k]) => "<span>" + a + "</span><kbd>" + k + "</kbd>").join("") + "</div>", "shortcuts");
  }
  function showCredits() {
    closeMore();
    sheet("Sources & credits",
      "<p>Yale Beinecke MS 408 images, Yale University Library, public domain.</p>" +
      "<p>ZL transliteration (IVTFF 2.0, EVA), voynich.nu, CC0.</p>" +
      "<p>Word bounding boxes: The Voynichese Project (Copyright 2014, Apache License 2.0) and Voynich Spatial Data for the Nine Rosettes foldout f85v–f86r (Alessandro Placa, CC BY 4.0).</p>" +
      "<p>The manuscript and the transcription are read only; the notes and drawings are ours.</p>", "credits");
  }
  $("#shortcuts-btn").addEventListener("click", showShortcuts);
  $("#credits-btn").addEventListener("click", showCredits);

  window.addEventListener("keydown", (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (browser.classList.contains("hidden")) hideBtn.click(); search.focus(); search.select(); syncRail(); return; }
    if (typing || !$("#modal-back").hidden) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") { e.preventDefault(); hideBtn.click(); syncRail(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "t") { e.preventDefault(); $("#toggle-trans").click(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") { e.preventDefault(); $("#toggle-vellum").click(); }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "w") { const wbBtn = $("#toggle-word-boxes"); if (wbBtn && !wbBtn.hidden) { e.preventDefault(); wbBtn.click(); } }
    if (e.key === "?" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); showShortcuts(); }
  });
})();


/* posh pass: when the note paper opens and the vellum column would be squeezed thin,
   fold the folio rail away (the Show folios button brings it back); restore it when the paper closes. */
(() => {
  const browser = document.querySelector("#browser");
  const note = document.querySelector("#note");
  const stageCol = document.querySelector(".stage-col");
  let foldedByNote = false;
  function adapt() {
    const noteOpen = !note.hidden;
    if (noteOpen && !browser.classList.contains("hidden") && stageCol.clientWidth < 380) {
      browser.classList.add("hidden");
      foldedByNote = true;
      const hb = document.querySelector("#toggle-browser");
      if (hb) { hb.setAttribute("aria-pressed", "false"); hb.setAttribute("aria-label", "Show the folio browser"); hb.setAttribute("data-tip", "Show folios (Ctrl+B)"); hb.classList.remove("is-on"); }
      window.dispatchEvent(new Event("resize"));
    } else if (!noteOpen && foldedByNote) {
      foldedByNote = false;
      if (browser.classList.contains("hidden")) {
        browser.classList.remove("hidden");
        const hb = document.querySelector("#toggle-browser");
        if (hb) { hb.setAttribute("aria-pressed", "true"); hb.setAttribute("aria-label", "Hide the folio browser"); hb.setAttribute("data-tip", "Hide folios (Ctrl+B)"); hb.classList.add("is-on"); }
        window.dispatchEvent(new Event("resize"));
      }
    }
  }
  new MutationObserver(() => setTimeout(adapt, 30)).observe(note, { attributes: true, attributeFilter: ["hidden"] });
  document.querySelector("#show-browser").addEventListener("click", () => { foldedByNote = false; });
})();


/* posh pass: narrow windows (<= 680 px) fold the folio rail to its 46 px strip on arrival; the toggle
   slides it over the bench and folds it again. Leaving the narrow width restores the earlier state. */
(() => {
  const browser = document.querySelector("#browser");
  const hideBtn = document.querySelector("#toggle-browser");
  const mq = window.matchMedia("(max-width: 680px)");
  let narrow = false, wasHidden = false;
  function sync() {
    const shut = browser.classList.contains("hidden");
    hideBtn.setAttribute("aria-pressed", String(!shut));
    hideBtn.setAttribute("aria-label", shut ? "Show the folio browser" : "Hide the folio browser");
    hideBtn.setAttribute("data-tip", shut ? "Show folios (Ctrl+B)" : "Hide folios (Ctrl+B)");
    hideBtn.classList.toggle("is-on", !shut);
  }
  function apply() {
    if (mq.matches && !narrow) {
      narrow = true;
      wasHidden = browser.classList.contains("hidden");
      if (!wasHidden) { browser.classList.add("hidden"); sync(); }
    } else if (!mq.matches && narrow) {
      narrow = false;
      if (!wasHidden && browser.classList.contains("hidden")) { browser.classList.remove("hidden"); sync(); }
    }
    window.dispatchEvent(new Event("resize"));
  }
  mq.addEventListener("change", apply);
  apply();
  // picking a folio from the slide-over folds it away again so the folio is in view
  document.querySelector("#thumbs").addEventListener("click", (e) => {
    if (!narrow || browser.classList.contains("hidden") || !e.target.closest(".thumb")) return;
    setTimeout(() => { browser.classList.add("hidden"); sync(); window.dispatchEvent(new Event("resize")); }, 0);
  });
})();
