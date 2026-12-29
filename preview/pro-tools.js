/* pro-tools.js — AquaRestore Pro Editing Extensions (v2 — Team A & B Audited)
 * 功能 1：多步 Undo/Redo（最多 30 步，含皮膚開關與構圖／點消）＋ 雙擊／雙點滑桿單獨歸零（防拖曳誤觸）
 * 功能 4：即時迷你 RGB 直方圖 ＋ 非破壞性裁剪／自動防黑邊水平拉直／90° 旋轉／翻轉（預覽與全解像導出數學 100% 一致）
 * 功能 5：分條零 OOM 水下散射去霧（Dehaze）＋ 局部區塊手指點消浮游微粒（Backscatter Spot Healing，零整圖讀回）
 */
(function () {
  "use strict";

  function $(id) { return document.getElementById(id); }

  function haptic(kind) {
    if (window.__UW_NATIVE__ && typeof window.__UW_NATIVE__.haptic === "function") {
      window.__UW_NATIVE__.haptic(kind || "light");
    }
  }

  function toast(msg) {
    if (typeof window.__UW_TOAST__ === "function") window.__UW_TOAST__(msg);
  }

  function triggerRender(fast) {
    if (typeof window.__UW_RENDER_HOOK__ === "function") {
      window.__UW_RENDER_HOOK__(!!fast);
    }
  }

  // ---- 1. 狀態 ----
  var state = {
    dehaze: 0,
    spots: [],
    spotMode: false,
    spotRadius: 0.015,
    geo: {
      ratio: "orig",
      angle: 0,
      rot90: 0,
      flipX: false
    },
    histVisible: false
  };

  var MAX_SPOTS = 120;
  var history = { stack: [], idx: -1, max: 30, restoring: false };
  var lastVeilFloor = 18; // 由預覽統計供分條導出共用，避免 16MP 全圖讀回

  function sliderDefault(el) {
    if (!el) return "0";
    if (el.id === "aiStrength") return "100";
    if (el.id === "skinStrength") return "70";
    if (el.id === "p_sharpR") return "1";
    if (el.id === "bright") {
      var lb = $("legacyBright");
      return (lb && lb.checked) ? "25" : "0";
    }
    var attr = el.getAttribute("value");
    return attr != null ? attr : "0";
  }

  // 更新滑桿軌道填充進度（單向由左起、雙向由中央 50% 向左右延伸）
  function updateSliderTrack(inp) {
    if (!inp || inp.type !== "range") return;
    var min = parseFloat(inp.min); if (isNaN(min)) min = 0;
    var max = parseFloat(inp.max); if (isNaN(max)) max = 100;
    var val = parseFloat(inp.value); if (isNaN(val)) val = 0;
    var span = (max - min) || 1;
    var pct = ((val - min) / span) * 100;
    var zeroPct = (min < 0 && max > 0) ? ((0 - min) / span) * 100 : 0;
    var from = Math.min(zeroPct, pct);
    var to = Math.max(zeroPct, pct);
    inp.style.setProperty("--fill-from", from.toFixed(1) + "%");
    inp.style.setProperty("--fill-to", to.toFixed(1) + "%");
  }

  function updateAllSliderTracks() {
    document.querySelectorAll('#controls input[type="range"]').forEach(updateSliderTrack);
  }

  // ---- 2. 水下散射去霧（Dehaze — 支援分條處理零額外 RAM） ----
  function estimateVeilFloor(imgData) {
    var d = imgData.data;
    var n = d.length;
    var hist = new Uint32Array(256);
    var total = 0;
    var stride = Math.max(4, Math.floor((n / 4) / 8000) * 4);
    for (var i = 0; i < n; i += stride) {
      var mn = d[i];
      if (d[i + 1] < mn) mn = d[i + 1];
      if (d[i + 2] < mn) mn = d[i + 2];
      hist[mn]++;
      total++;
    }
    var p2Target = Math.max(1, Math.floor(total * 0.02));
    var acc = 0, floorMin = 0;
    for (var b = 0; b < 256; b++) {
      acc += hist[b];
      if (acc >= p2Target) { floorMin = b; break; }
    }
    return floorMin;
  }

  function applyDehazeWithFloor(imgData, amount, floorMin) {
    if (!imgData || !amount || amount <= 0) return;
    var d = imgData.data;
    var n = d.length;
    var k = Math.min(1, Math.max(0, amount / 100));
    var veil = Math.min(58, floorMin * 0.85) * k;
    var contrastGain = 1 + k * 0.36;
    var satBoost = 1 + k * 0.14;

    for (var j = 0; j < n; j += 4) {
      var r = d[j], g = d[j + 1], bl = d[j + 2];
      var dark = r < g ? (r < bl ? r : bl) : (g < bl ? g : bl);
      var luma = 0.299 * r + 0.587 * g + 0.114 * bl;
      var hiProtect = luma > 205 ? Math.max(0.15, (255 - luma) / 50) : 1.0;
      var localVeil = Math.min(veil, dark * 0.65 * k) * hiProtect;

      r = (r - localVeil) * (1 + (contrastGain - 1) * hiProtect);
      g = (g - localVeil) * (1 + (contrastGain - 1) * hiProtect);
      bl = (bl - localVeil) * (1 + (contrastGain - 1) * hiProtect);

      var y2 = 0.299 * r + 0.587 * g + 0.114 * bl;
      r = y2 + (r - y2) * satBoost;
      g = y2 + (g - y2) * satBoost;
      bl = y2 + (bl - y2) * satBoost;

      d[j] = r < 0 ? 0 : (r > 255 ? 255 : (r + 0.5) | 0);
      d[j + 1] = g < 0 ? 0 : (g > 255 ? 255 : (g + 0.5) | 0);
      d[j + 2] = bl < 0 ? 0 : (bl > 255 ? 255 : (bl + 0.5) | 0);
    }
  }

  // ---- 3. 手指點消浮游微粒（防讀寫衝突：從未修改局部緩衝取樣外環） ----
  function healSpotInBuffer(d, w, h, cx, cy, rad, ox, oy) {
    var sampleR = Math.max(rad + 3, Math.round(rad * 1.45));
    var SAMPLES = 16;
    var ring = [];

    for (var k = 0; k < SAMPLES; k++) {
      var a = (k / SAMPLES) * Math.PI * 2;
      var sx = Math.min(w - 1, Math.max(0, Math.round(cx + Math.cos(a) * sampleR) - ox));
      var sy = Math.min(h - 1, Math.max(0, Math.round(cy + Math.sin(a) * sampleR) - oy));
      var si = (sy * w + sx) * 4;
      var lum = 0.299 * d[si] + 0.587 * d[si + 1] + 0.114 * d[si + 2];
      ring.push({ r: d[si], g: d[si + 1], b: d[si + 2], lum: lum });
    }
    ring.sort(function (a, b) { return a.lum - b.lum; });
    var start = 2, end = SAMPLES - 4;
    var sr = 0, sg = 0, sb = 0, cnt = 0;
    for (var m = start; m < end; m++) {
      sr += ring[m].r; sg += ring[m].g; sb += ring[m].b; cnt++;
    }
    if (!cnt) return;
    sr /= cnt; sg /= cnt; sb /= cnt;
    var bgLum = 0.299 * sr + 0.587 * sg + 0.114 * sb;

    // 僅複製局部包圍盒（避免於預覽對整張 5MB 畫布逐點 clone，降低 100 倍記憶體分配並根治象限偽影）
    var x0 = Math.max(0, cx - rad - ox), x1 = Math.min(w - 1, cx + rad - ox);
    var y0 = Math.max(0, cy - rad - oy), y1 = Math.min(h - 1, cy + rad - oy);
    var padBox = Math.ceil(sampleR) + 2;
    var bx0 = Math.max(0, cx - padBox - ox), bx1 = Math.min(w - 1, cx + padBox - ox);
    var by0 = Math.max(0, cy - padBox - oy), by1 = Math.min(h - 1, cy + padBox - oy);
    var bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
    var patchCopy = new Uint8ClampedArray(bw * bh * 4);
    for (var py = 0; py < bh; py++) {
      var srcOff = ((by0 + py) * w + bx0) * 4;
      patchCopy.set(d.subarray(srcOff, srcOff + bw * 4), py * bw * 4);
    }
    var invR = 1 / rad;

    for (var y = y0; y <= y1; y++) {
      var dy = (y + oy) - cy;
      for (var x = x0; x <= x1; x++) {
        var dx = (x + ox) - cx;
        var distPx = Math.sqrt(dx * dx + dy * dy);
        var dist = distPx * invR;
        if (dist >= 1) continue;
        var alpha = Math.min(1, 0.5 * (1 + Math.cos(dist * Math.PI)) * 1.15);

        // 沿徑向採樣外環點（保證落在微粒圓外，永不取到圓內白點）
        var dirX = distPx > 0.001 ? dx / distPx : 1;
        var dirY = distPx > 0.001 ? dy / distPx : 0;
        var rx = Math.min(bx1, Math.max(bx0, Math.round(cx + dirX * sampleR) - ox));
        var ry = Math.min(by1, Math.max(by0, Math.round(cy + dirY * sampleR) - oy));
        var oi = ((ry - by0) * bw + (rx - bx0)) * 4;
        var oLum = 0.299 * patchCopy[oi] + 0.587 * patchCopy[oi + 1] + 0.114 * patchCopy[oi + 2];
        var useGrad = oLum < bgLum + 26;
        var tr = useGrad ? (sr * 0.65 + patchCopy[oi] * 0.35) : sr;
        var tg = useGrad ? (sg * 0.65 + patchCopy[oi + 1] * 0.35) : sg;
        var tb = useGrad ? (sb * 0.65 + patchCopy[oi + 2] * 0.35) : sb;

        var pi = ((y - by0) * bw + (x - bx0)) * 4;
        var idx = (y * w + x) * 4;
        d[idx] = (patchCopy[pi] * (1 - alpha) + tr * alpha + 0.5) | 0;
        d[idx + 1] = (patchCopy[pi + 1] * (1 - alpha) + tg * alpha + 0.5) | 0;
        d[idx + 2] = (patchCopy[pi + 2] * (1 - alpha) + tb * alpha + 0.5) | 0;
      }
    }
  }

  function applySpotHealImageData(imgData, spots) {
    if (!imgData || !spots || !spots.length) return;
    var w = imgData.width, h = imgData.height;
    var minDim = Math.min(w, h);
    for (var s = 0; s < spots.length; s++) {
      var sp = spots[s];
      var cx = Math.round(sp.nx * w);
      var cy = Math.round(sp.ny * h);
      var rad = Math.max(3, Math.round(sp.nr * minDim));
      healSpotInBuffer(imgData.data, w, h, cx, cy, rad, 0, 0);
    }
  }

  // 導出專用：每粒微粒只讀寫細小包圍盒（~80×80px），零 16MP 全圖 RAM 峰值！
  function applySpotHealCanvasLocalized(canvas) {
    if (!canvas || !state.spots.length) return;
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("記憶體不足，無法套用微粒修補，請改用「手機高清」再試。");
    var W = canvas.width, H = canvas.height;
    var minDim = Math.min(W, H);
    for (var s = 0; s < state.spots.length; s++) {
      var sp = state.spots[s];
      var cx = Math.round(sp.nx * W);
      var cy = Math.round(sp.ny * H);
      var rad = Math.max(3, Math.round(sp.nr * minDim));
      var pad = Math.max(rad + 4, Math.round(rad * 1.55)) + 2;
      var bx = Math.max(0, cx - pad);
      var by = Math.max(0, cy - pad);
      var bx2 = Math.min(W, cx + pad + 1);
      var by2 = Math.min(H, cy + pad + 1);
      var bw = bx2 - bx, bh = by2 - by;
      if (bw <= 0 || bh <= 0) continue;
      var patch = ctx.getImageData(bx, by, bw, bh);
      healSpotInBuffer(patch.data, bw, bh, cx, cy, rad, bx, by);
      ctx.putImageData(patch, bx, by);
    }
  }

  // ---- 4. 構圖幾何（預覽與全解像導出 100% 共用同一條數學公式） ----
  function hasActiveGeo() {
    var g = state.geo;
    return g.ratio !== "orig" || Math.abs(g.angle) > 0.01 || (g.rot90 % 360) !== 0 || !!g.flipX;
  }

  function parseRatio(r) {
    if (r === "1:1") return 1;
    if (r === "4:5") return 4 / 5;
    if (r === "3:4") return 3 / 4;
    if (r === "16:9") return 16 / 9;
    if (r === "9:16") return 9 / 16;
    return 0;
  }

  function computeCropBox(w, h) {
    var swap = (state.geo.rot90 % 180) !== 0;
    var rw = swap ? h : w;
    var rh = swap ? w : h;
    var target = parseRatio(state.geo.ratio);
    if (!target) return { cw: rw, ch: rh, rw: rw, rh: rh, swap: swap };
    var cur = rw / rh;
    var cw, ch;
    if (cur > target) {
      ch = rh;
      cw = Math.max(1, Math.round(rh * target));
    } else {
      cw = rw;
      ch = Math.max(1, Math.round(rw / target));
    }
    return { cw: cw, ch: ch, rw: rw, rh: rh, swap: swap };
  }

  // 預覽與導出共用：計算旋轉 deg 時保證覆蓋目標框 (cw, ch) 且零黑角嘅最小放大倍率（含 0.8% 亞像素安全邊距防 1px 黑角）
  function requiredFillScale(rw, rh, cw, ch, deg) {
    var rad = Math.abs(deg) * Math.PI / 180;
    if (rad < 1e-4) return 1;
    var c = Math.cos(rad), s = Math.sin(rad);
    var base = Math.max(1, (cw * c + ch * s) / Math.max(1, rw), (cw * s + ch * c) / Math.max(1, rh));
    return base * 1.008;
  }

  function applyExportGeometry(srcCanvas) {
    if (!srcCanvas || !hasActiveGeo()) {
      return { canvas: srcCanvas, tw: srcCanvas ? srcCanvas.width : 0, th: srcCanvas ? srcCanvas.height : 0, transformed: false };
    }
    var sw = srcCanvas.width, sh = srcCanvas.height;
    var box = computeCropBox(sw, sh);
    var out = document.createElement("canvas");
    out.width = box.cw;
    out.height = box.ch;
    var ctx = out.getContext("2d");
    if (!ctx) {
      try { out.width = 0; out.height = 0; } catch (e) {}
      throw new Error("記憶體不足，無法套用裁剪／旋轉，請改用「手機高清」再試。");
    }

    var fillScale = requiredFillScale(box.rw, box.rh, box.cw, box.ch, state.geo.angle || 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.save();
    ctx.translate(box.cw / 2, box.ch / 2);
    if (state.geo.flipX) ctx.scale(-1, 1);
    ctx.scale(fillScale, fillScale);
    var totalRad = ((state.geo.rot90 || 0) + (state.geo.angle || 0)) * Math.PI / 180;
    ctx.rotate(totalRad);
    ctx.drawImage(srcCanvas, -sw / 2, -sh / 2, sw, sh);
    ctx.restore();

    try { srcCanvas.width = 0; srcCanvas.height = 0; } catch (e) {}
    return { canvas: out, tw: box.cw, th: box.ch, transformed: true };
  }

  // 精準逆變換：螢幕點擊 (clientX, clientY) -> 原始未變換相片歸一化座標 { nx, ny }（點消微粒＋水滴白平衡共用）
  function clientToSourceNorm(clientX, clientY) {
    var stage = $("stage");
    var rc = $("resultCanvas");
    if (!stage || !rc || !rc.offsetWidth || !rc.offsetHeight) return null;
    var sRect = stage.getBoundingClientRect();
    var cx = sRect.left + sRect.width / 2;
    var cy = sRect.top + sRect.height / 2;
    var dx = clientX - cx;
    var dy = clientY - cy;

    var w = rc.width || 1, h = rc.height || 1;
    var box = computeCropBox(w, h);
    var fillScale = requiredFillScale(box.rw, box.rh, box.cw, box.ch, state.geo.angle || 0);

    if (state.geo.flipX) dx = -dx;
    dx /= fillScale;
    dy /= fillScale;

    var totalRad = -((state.geo.rot90 || 0) + (state.geo.angle || 0)) * Math.PI / 180;
    var c = Math.cos(totalRad), s = Math.sin(totalRad);
    var ux = dx * c - dy * s;
    var uy = dx * s + dy * c;

    var nx = 0.5 + ux / rc.offsetWidth;
    var ny = 0.5 + uy / rc.offsetHeight;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
    return { nx: nx, ny: ny };
  }

  function updateGeoPreview() {
    var stage = $("stage");
    var resCanvas = $("resultCanvas");
    var origCanvas = $("origCanvas");
    var cropOverlay = $("cropOverlay");
    if (!stage || !resCanvas) return;

    var g = state.geo;
    var w = resCanvas.width || 1, h = resCanvas.height || 1;
    var box = computeCropBox(w, h);
    var fillScale = requiredFillScale(box.rw, box.rh, box.cw, box.ch, g.angle || 0);

    var tfParts = ["translate(-50%, -50%)"];
    if (g.flipX) tfParts.push("scaleX(-1)");
    if (fillScale > 1.0001) tfParts.push("scale(" + fillScale.toFixed(4) + ")");
    var totalDeg = (g.rot90 || 0) + (g.angle || 0);
    if (Math.abs(totalDeg) > 0.01) tfParts.push("rotate(" + totalDeg.toFixed(2) + "deg)");
    var tf = tfParts.join(" ");

    resCanvas.style.transform = tf;
    if (origCanvas) origCanvas.style.transform = tf;

    // 裁剪框（以旋轉後 stage 顯示尺寸計算，100% 吻合導出結果）
    if (cropOverlay) {
      var showFrame = g.ratio !== "orig" || Math.abs(g.angle) > 0.01;
      cropOverlay.classList.toggle("on", showFrame);
      if (showFrame) {
        var stW = stage.clientWidth || 1;
        var stH = stage.clientHeight || 1;
        var target = parseRatio(g.ratio);
        var fw = stW, fh = stH;
        if (target) {
          if (stW / stH > target) { fh = stH; fw = Math.round(stH * target); }
          else { fw = stW; fh = Math.round(stW / target); }
        }
        var frameEl = $("cropFrameBox");
        if (frameEl) {
          frameEl.style.width = fw + "px";
          frameEl.style.height = fh + "px";
        }
      }
    }

    // 同步更新導出選項卡片尺寸提示
    if (typeof window.__UW_UPDATE_DL_NOTES__ === "function") {
      window.__UW_UPDATE_DL_NOTES__();
    }

    // 更新尺寸標籤（放於畫布下方，旋轉 90°／裁剪後立即同步寬高與標記）
    var dimPill = $("dimPill");
    if (dimPill && w > 0 && h > 0 && !dimPill.classList.contains("hidden")) {
      var tags = [];
      if (g.ratio !== "orig") tags.push(g.ratio);
      if ((g.rot90 % 360) !== 0) tags.push(g.rot90 + "°");
      dimPill.textContent = hasActiveGeo()
        ? ("預覽 " + box.cw + " × " + box.ch + (tags.length ? " (" + tags.join(" · ") + ")" : ""))
        : ("預覽 " + w + " × " + h);
    }
  }

  // ---- 5. 即時迷你 RGB 直方圖（F15：高對比、抗尖峰壓縮、三通道清晰可讀） ----
  function updateHistogram() {
    var wrap = $("histOverlay");
    var hc = $("histCanvas");
    var rc = $("resultCanvas");
    if (!wrap || !hc || !rc || !state.histVisible || !rc.width || !rc.height) return;

    var ctx = rc.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    var w = rc.width, h = rc.height;
    var data;
    try { data = ctx.getImageData(0, 0, w, h).data; } catch (e) { return; }

    var rH = new Uint32Array(64);
    var gH = new Uint32Array(64);
    var bH = new Uint32Array(64);
    var step = Math.max(4, Math.floor((w * h) / 18000) * 4);
    var maxAll = 1, maxInner = 0;
    for (var i = 0; i < data.length; i += step) {
      var rb = data[i] >> 2, gb = data[i + 1] >> 2, bb = data[i + 2] >> 2;
      var rv = ++rH[rb], gv = ++gH[gb], bv = ++bH[bb];
      if (rv > maxAll) maxAll = rv;
      if (gv > maxAll) maxAll = gv;
      if (bv > maxAll) maxAll = bv;
      if (rb > 0 && rb < 63 && rv > maxInner) maxInner = rv;
      if (gb > 0 && gb < 63 && gv > maxInner) maxInner = gv;
      if (bb > 0 && bb < 63 && bv > maxInner) maxInner = bv;
    }
    var scaleMax = maxInner > 0 ? Math.max(maxInner * 1.05, maxAll * 0.25) : maxAll;

    var cw = hc.width, ch = hc.height;
    var hctx = hc.getContext("2d");
    hctx.clearRect(0, 0, cw, ch);

    // 參考刻度線（25% / 50% / 75%）
    hctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    hctx.lineWidth = 1;
    [0.25, 0.5, 0.75].forEach(function (frac) {
      var gx = Math.round(cw * frac) + 0.5;
      hctx.beginPath(); hctx.moveTo(gx, 0); hctx.lineTo(gx, ch); hctx.stroke();
    });

    hctx.globalCompositeOperation = "screen";
    function drawChan(arr, fillCol, strokeCol) {
      hctx.beginPath();
      hctx.moveTo(0, ch);
      for (var x = 0; x < 64; x++) {
        var px = (x / 63) * cw;
        var norm = Math.min(1, arr[x] / scaleMax);
        var py = ch - Math.pow(norm, 0.78) * (ch - 5);
        hctx.lineTo(px, py);
      }
      hctx.lineTo(cw, ch);
      hctx.closePath();
      hctx.fillStyle = fillCol;
      hctx.fill();

      hctx.beginPath();
      for (var x2 = 0; x2 < 64; x2++) {
        var px2 = (x2 / 63) * cw;
        var norm2 = Math.min(1, arr[x2] / scaleMax);
        var py2 = ch - Math.pow(norm2, 0.78) * (ch - 5);
        if (x2 === 0) hctx.moveTo(px2, py2);
        else hctx.lineTo(px2, py2);
      }
      hctx.strokeStyle = strokeCol;
      hctx.lineWidth = 1.4;
      hctx.stroke();
    }
    drawChan(rH, "rgba(255, 86, 86, 0.44)", "rgba(255, 118, 118, 0.92)");
    drawChan(gH, "rgba(56, 224, 134, 0.44)", "rgba(96, 240, 162, 0.92)");
    drawChan(bH, "rgba(74, 168, 255, 0.48)", "rgba(116, 194, 255, 0.95)");
    hctx.globalCompositeOperation = "source-over";
  }

  // ---- 6. Undo / Redo 歷史堆疊 ----
  function captureSnapshot() {
    var sliders = {};
    document.querySelectorAll('#controls input[type="range"]').forEach(function (inp) {
      if (inp.id) sliders[inp.id] = inp.value;
    });
    var lb = $("legacyBright");
    var skinState = (window.__UW_SKIN_HOOK__ && window.__UW_SKIN_HOOK__.get) ? window.__UW_SKIN_HOOK__.get() : true;
    return JSON.stringify({
      sliders: sliders,
      legacyBright: !!(lb && lb.checked),
      skinOn: !!skinState,
      dehaze: state.dehaze,
      geo: state.geo,
      spots: state.spots
    });
  }

  function updateUndoRedoButtons() {
    var u = $("navUndoBtn"), r = $("navRedoBtn");
    if (u) u.disabled = history.idx <= 0;
    if (r) r.disabled = history.idx >= history.stack.length - 1;
  }

  function pushSnapshot() {
    if (history.restoring) return;
    if (!document.body.classList.contains("editor-active")) return;
    var snap = captureSnapshot();
    if (history.idx >= 0 && history.stack[history.idx] === snap) return;
    if (history.idx < history.stack.length - 1) {
      history.stack = history.stack.slice(0, history.idx + 1);
    }
    history.stack.push(snap);
    if (history.stack.length > history.max) history.stack.shift();
    history.idx = history.stack.length - 1;
    updateUndoRedoButtons();
  }

  function applySnapshot(snapStr) {
    var snap;
    try { snap = JSON.parse(snapStr); } catch (e) { return; }
    history.restoring = true;
    try {
      var lb = $("legacyBright");
      if (lb) lb.checked = !!snap.legacyBright;
      if (window.__UW_SKIN_HOOK__ && typeof window.__UW_SKIN_HOOK__.set === "function") {
        window.__UW_SKIN_HOOK__.set(!!snap.skinOn);
      }
      Object.keys(snap.sliders || {}).forEach(function (id) {
        if (id === "p_dehaze" || id === "geoAngle") return;
        var el = $(id);
        if (el && el.value !== String(snap.sliders[id])) {
          el.value = String(snap.sliders[id]);
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      state.dehaze = Number(snap.dehaze || 0);
      var dh = $("p_dehaze"), dhv = $("p_dehazeVal");
      if (dh) dh.value = String(state.dehaze);
      if (dhv) dhv.textContent = String(state.dehaze);

      state.geo = Object.assign({ ratio: "orig", angle: 0, rot90: 0, flipX: false }, snap.geo || {});
      state.spots = Array.isArray(snap.spots) ? snap.spots.slice() : [];
      syncGeoUI();
      syncSpotUI();
      updateAllSliderTracks();
      if (typeof window.__UW_FIT_STAGE__ === "function") window.__UW_FIT_STAGE__();
      updateGeoPreview();
      triggerRender(false);
    } finally {
      history.restoring = false;
      updateUndoRedoButtons();
    }
  }

  function undo() {
    if (history.idx <= 0) return;
    haptic("light");
    history.idx--;
    applySnapshot(history.stack[history.idx]);
    toast("已撤銷上一步");
  }

  function redo() {
    if (history.idx >= history.stack.length - 1) return;
    haptic("light");
    history.idx++;
    applySnapshot(history.stack[history.idx]);
    toast("已重做");
  }

  // ---- 7. 雙擊／雙點滑桿單獨歸零（加入 10px 移動容差防拖動誤觸） ----
  function bindSliderResetAndHistory() {
    var controls = $("controls");
    if (!controls) return;
    var lastTap = { id: "", time: 0 };
    var touchStartPos = { x: 0, y: 0 };

    function resetOneSlider(inp) {
      if (!inp || inp.disabled) return;
      var def = sliderDefault(inp);
      if (inp.value === def) return;
      inp.value = def;
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      inp.dispatchEvent(new Event("change", { bubbles: true }));
      updateSliderTrack(inp);
      haptic("medium");
      var valEl = $(inp.id + "Val");
      if (valEl) {
        valEl.classList.add("val-flash");
        setTimeout(function () { valEl.classList.remove("val-flash"); }, 350);
      }
      var sfx = inp.getAttribute("data-suffix") || "";
      if (Number(def) === 0) toast("已歸零重設");
      else toast("已重設為預設值（" + def + sfx + "）");
      pushSnapshot();
    }

    controls.addEventListener("input", function (ev) {
      if (ev.target && ev.target.type === "range") updateSliderTrack(ev.target);
    });

    controls.addEventListener("dblclick", function (ev) {
      var t = ev.target;
      if (t && t.tagName === "INPUT" && t.type === "range") resetOneSlider(t);
      else if (t && t.tagName === "LABEL" && t.htmlFor) {
        var linked = $(t.htmlFor);
        if (linked && linked.type === "range") resetOneSlider(linked);
      }
    });

    controls.addEventListener("touchstart", function (ev) {
      if (ev.touches && ev.touches[0]) {
        touchStartPos.x = ev.touches[0].clientX;
        touchStartPos.y = ev.touches[0].clientY;
      }
    }, { passive: true });

    controls.addEventListener("touchend", function (ev) {
      var t = ev.target;
      var inp = null;
      if (t && t.tagName === "INPUT" && t.type === "range") inp = t;
      else if (t && t.tagName === "LABEL" && t.htmlFor) inp = $(t.htmlFor);
      if (!inp || inp.type !== "range") return;
      if (ev.changedTouches && ev.changedTouches[0]) {
        var moved = Math.hypot(
          ev.changedTouches[0].clientX - touchStartPos.x,
          ev.changedTouches[0].clientY - touchStartPos.y
        );
        if (moved > 10) return; // 拖動滑桿唔當雙點
      }
      var now = Date.now();
      if (lastTap.id === inp.id && (now - lastTap.time) < 320) {
        lastTap.id = "";
        lastTap.time = 0;
        resetOneSlider(inp);
      } else {
        lastTap.id = inp.id;
        lastTap.time = now;
      }
    }, { passive: true });

    // Bubble phase 確保 legacyBright 等原本監聽器先執行完再記快照
    controls.addEventListener("change", function (ev) {
      var t = ev.target;
      if (t && t.tagName === "INPUT" && (t.type === "range" || t.type === "checkbox")) {
        updateSliderTrack(t);
        setTimeout(pushSnapshot, 0);
      }
    });

    var skinBtn = $("skinBtn");
    if (skinBtn) skinBtn.addEventListener("click", function () { setTimeout(pushSnapshot, 0); });

    // F16：點擊任何滑桿數值 (.val) 開啟內聯精確數字輸入框（自動夾界、無效還原提示）
    controls.addEventListener("click", function (ev) {
      var valSpan = ev.target && ev.target.closest ? ev.target.closest(".row > .val") : null;
      if (!valSpan || valSpan.querySelector("input.val-edit-input")) return;
      var row = valSpan.closest(".row");
      var inp = row ? row.querySelector('input[type="range"]') : null;
      if (!inp || inp.disabled) return;

      ev.stopPropagation();
      var origVal = inp.value;
      var origText = valSpan.textContent;
      var minV = parseFloat(inp.min); if (isNaN(minV)) minV = -100;
      var maxV = parseFloat(inp.max); if (isNaN(maxV)) maxV = 100;
      var stepV = parseFloat(inp.step); if (isNaN(stepV) || stepV <= 0) stepV = 1;
      var decimals = (String(stepV).indexOf(".") >= 0) ? String(stepV).split(".")[1].length : 0;

      var editor = document.createElement("input");
      editor.type = "text";
      editor.setAttribute("inputmode", "decimal");
      editor.className = "val-edit-input";
      editor.value = origVal;
      editor.setAttribute("aria-label", "精確數值輸入");

      valSpan.textContent = "";
      valSpan.appendChild(editor);
      editor.focus();
      editor.select();

      var done = false;
      function finish(commit) {
        if (done) return;
        done = true;
        var raw = String(editor.value || "").trim();
        if (editor.parentNode === valSpan) valSpan.removeChild(editor);
        if (!commit) {
          valSpan.textContent = origText;
          return;
        }
        if (!raw || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(raw)) {
          valSpan.textContent = origText;
          toast("輸入無效，已還原原值");
          return;
        }
        var num = parseFloat(raw);
        if (!isFinite(num)) {
          valSpan.textContent = origText;
          toast("輸入無效，已還原原值");
          return;
        }
        var clamped = Math.max(minV, Math.min(maxV, num));
        var snapped = minV + Math.round((clamped - minV) / stepV) * stepV;
        snapped = Math.max(minV, Math.min(maxV, snapped));
        var formatted = decimals > 0 ? Number(snapped.toFixed(decimals)).toString() : String(Math.round(snapped));
        inp.value = formatted;
        inp.dispatchEvent(new Event("input", { bubbles: true }));
        inp.dispatchEvent(new Event("change", { bubbles: true }));
        updateSliderTrack(inp);
        if (valSpan.textContent === "") {
          var sfx = inp.getAttribute("data-suffix") || "";
          valSpan.textContent = formatted + sfx;
        }
        if (Math.abs(clamped - num) > 1e-6) {
          toast("已自動夾至有效範圍（" + formatted + "）");
        }
      }

      editor.addEventListener("keydown", function (ke) {
        if (ke.key === "Enter") { ke.preventDefault(); finish(true); }
        else if (ke.key === "Escape") { ke.preventDefault(); finish(false); }
      });
      editor.addEventListener("blur", function () { finish(true); });
    });
  }

  // ---- F16：相片預覽縮放（滾輪／雙指）與平移（僅作用於顯示層，不影響對比拖動與匯出） ----
  var zoomState = { scale: 1, tx: 0, ty: 0 };
  var pinchPointers = new Map();
  var pinchStart = null;
  var panDrag = null;

  function applyZoomTransform() {
    var st = $("stage");
    var zBtn = $("zoomResetBtn");
    if (!st) return;
    if (zoomState.scale <= 1.005) {
      zoomState.scale = 1; zoomState.tx = 0; zoomState.ty = 0;
      st.style.transform = "";
      st.classList.remove("zoomed");
      if (zBtn) zBtn.classList.add("hidden");
    } else {
      var maxTx = (st.offsetWidth || 300) * (zoomState.scale - 1) * 0.52;
      var maxTy = (st.offsetHeight || 300) * (zoomState.scale - 1) * 0.52;
      zoomState.tx = Math.max(-maxTx, Math.min(maxTx, zoomState.tx));
      zoomState.ty = Math.max(-maxTy, Math.min(maxTy, zoomState.ty));
      st.style.transform = "translate(" + zoomState.tx.toFixed(1) + "px, " + zoomState.ty.toFixed(1) + "px) scale(" + zoomState.scale.toFixed(3) + ")";
      st.classList.add("zoomed");
      if (zBtn) {
        zBtn.textContent = Math.round(zoomState.scale * 100) + "% · 重置";
        zBtn.classList.remove("hidden");
      }
    }
  }

  function setZoom(nextScale, nextTx, nextTy) {
    zoomState.scale = Math.max(1, Math.min(4, Number(nextScale) || 1));
    if (typeof nextTx === "number") zoomState.tx = nextTx;
    if (typeof nextTy === "number") zoomState.ty = nextTy;
    applyZoomTransform();
  }

  function resetZoom() {
    setZoom(1, 0, 0);
  }

  function bindStageZoomPan() {
    var wrap = $("canvasStageWrap");
    var st = $("stage");
    var zBtn = $("zoomResetBtn");
    if (zBtn) {
      zBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        haptic("light");
        resetZoom();
      });
    }
    if (!wrap || !st) return;

    wrap.addEventListener("wheel", function (ev) {
      if (!document.body.classList.contains("editor-active")) return;
      ev.preventDefault();
      var factor = ev.deltaY < 0 ? 1.15 : (1 / 1.15);
      setZoom(zoomState.scale * factor, zoomState.tx, zoomState.ty);
    }, { passive: false });

    wrap.addEventListener("dblclick", function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest("#zoomResetBtn")) return;
      if (zoomState.scale > 1.01) { resetZoom(); toast("已重置相片縮放"); }
    });

    st.addEventListener("pointerdown", function (ev) {
      if (state.spotMode || st.classList.contains("sampling")) return;
      pinchPointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pinchPointers.size === 2) {
        panDrag = null;
        var pts = Array.from(pinchPointers.values());
        pinchStart = {
          dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1,
          scale: zoomState.scale
        };
        return;
      }
      if (zoomState.scale > 1.01) {
        var div = $("divider");
        if (div) {
          var dr = div.getBoundingClientRect();
          if (Math.abs(ev.clientX - (dr.left + dr.width / 2)) <= 24) return;
        }
        panDrag = { id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, tx: zoomState.tx, ty: zoomState.ty };
        try { st.setPointerCapture(ev.pointerId); } catch (e) {}
      }
    });

    st.addEventListener("pointermove", function (ev) {
      if (pinchPointers.has(ev.pointerId)) {
        pinchPointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      }
      if (pinchPointers.size === 2 && pinchStart) {
        var pts = Array.from(pinchPointers.values());
        var dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        setZoom(pinchStart.scale * (dist / pinchStart.dist), zoomState.tx, zoomState.ty);
        return;
      }
      if (panDrag && panDrag.id === ev.pointerId) {
        zoomState.tx = panDrag.tx + (ev.clientX - panDrag.sx);
        zoomState.ty = panDrag.ty + (ev.clientY - panDrag.sy);
        applyZoomTransform();
      }
    });

    function clearPointer(ev) {
      pinchPointers.delete(ev.pointerId);
      if (pinchPointers.size < 2) pinchStart = null;
      if (panDrag && panDrag.id === ev.pointerId) panDrag = null;
    }
    st.addEventListener("pointerup", clearPointer);
    st.addEventListener("pointercancel", clearPointer);
  }

  // ---- 8. UI 同步 ----
  function syncSpotUI() {
    var toggleBtn = $("spotModeBtn");
    var undoBtn = $("spotUndoBtn");
    var clearBtn = $("spotClearBtn");
    var countEl = $("spotCountNote");
    var stage = $("stage");
    var navStatus = $("navCenterStatus");

    if (toggleBtn) {
      toggleBtn.classList.toggle("active", state.spotMode);
      toggleBtn.textContent = state.spotMode ? "點消微粒模式：開啟中" : "開啟手指點消微粒";
    }
    if (undoBtn) undoBtn.disabled = state.spots.length === 0;
    if (clearBtn) clearBtn.disabled = state.spots.length === 0;
    if (countEl) {
      countEl.textContent = state.spots.length
        ? ("已修補 " + state.spots.length + " 處懸浮微粒，導出全解像度時將同步套用。")
        : "開啟後直接點按相片上的白色懸浮微粒即可無痕修補，原始相片維持不變。";
    }
    if (stage) stage.classList.toggle("spot-healing", state.spotMode);
    if (navStatus) {
      navStatus.textContent = state.spotMode ? "點按相片微粒進行修補" : "拖動中線對比原圖";
    }
  }

  function syncGeoUI() {
    document.querySelectorAll(".ratio-chip[data-ratio]").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-ratio") === state.geo.ratio);
    });
    var ang = $("geoAngle"), angVal = $("geoAngleVal");
    if (ang) {
      ang.value = String(state.geo.angle);
      updateSliderTrack(ang);
    }
    if (angVal) angVal.textContent = (state.geo.angle > 0 ? "+" : "") + Number(state.geo.angle).toFixed(1) + "°";
    var flipBtn = $("geoFlipBtn");
    if (flipBtn) flipBtn.classList.toggle("active", !!state.geo.flipX);
  }

  function handleStageTap(ev) {
    if (!state.spotMode) return false;
    var pt = clientToSourceNorm(ev.clientX, ev.clientY);
    if (!pt) return true;
    if (state.spots.length >= MAX_SPOTS) state.spots.shift();
    state.spots.push({ nx: pt.nx, ny: pt.ny, nr: state.spotRadius });
    haptic("light");
    syncSpotUI();
    pushSnapshot();
    triggerRender(false);
    return true;
  }

  function setHistVisible(on) {
    state.histVisible = !!on;
    var hBtn = $("navHistBtn");
    var wrap = $("histOverlay");
    if (hBtn) hBtn.classList.toggle("active", state.histVisible);
    if (wrap) wrap.classList.toggle("hidden", !state.histVisible);
    if (typeof window.__UW_FIT_STAGE__ === "function") {
      requestAnimationFrame(window.__UW_FIT_STAGE__);
    }
    if (state.histVisible) updateHistogram();
  }

  function resetDehaze() {
    state.dehaze = 0;
    var dh = $("p_dehaze"), dhv = $("p_dehazeVal");
    if (dh) { dh.value = "0"; updateSliderTrack(dh); }
    if (dhv) dhv.textContent = "0";
  }

  function hasProAdjustments() {
    return state.dehaze !== 0 || state.spots.length > 0 || hasActiveGeo();
  }

  function resetProAdjustments() {
    resetDehaze();
    state.spots = [];
    state.spotMode = false;
    state.geo = { ratio: "orig", angle: 0, rot90: 0, flipX: false };
    syncSpotUI();
    syncGeoUI();
    updateAllSliderTracks();
    if (typeof window.__UW_FIT_STAGE__ === "function") window.__UW_FIT_STAGE__();
    updateGeoPreview();
  }

  function resetForNewPhoto() {
    resetZoom();
    resetDehaze();
    state.spots = [];
    state.spotMode = false;
    state.geo = { ratio: "orig", angle: 0, rot90: 0, flipX: false };
    syncSpotUI();
    syncGeoUI();
    updateGeoPreview();
    history.stack = [];
    history.idx = -1;
    updateUndoRedoButtons();
    updateAllSliderTracks();
  }

  function initBaselineSnapshot() {
    var dz = $("dropzone");
    if (!document.body.classList.contains("editor-active") && !(dz && dz.classList.contains("hidden"))) return;
    history.stack = [captureSnapshot()];
    history.idx = 0;
    updateUndoRedoButtons();
    updateAllSliderTracks();
  }

  function bindProControls() {
    var uBtn = $("navUndoBtn"), rBtn = $("navRedoBtn"), hBtn = $("navHistBtn");
    if (uBtn) uBtn.addEventListener("click", undo);
    if (rBtn) rBtn.addEventListener("click", redo);
    if (hBtn) {
      hBtn.addEventListener("click", function () {
        haptic("light");
        setHistVisible(!state.histVisible);
      });
    }

    var dh = $("p_dehaze"), dhv = $("p_dehazeVal");
    if (dh) {
      dh.addEventListener("input", function () {
        state.dehaze = parseInt(dh.value, 10) || 0;
        if (dhv) dhv.textContent = String(state.dehaze);
        updateSliderTrack(dh);
        triggerRender(true);
      });
      dh.addEventListener("change", function () {
        state.dehaze = parseInt(dh.value, 10) || 0;
        triggerRender(false);
        pushSnapshot();
      });
    }

    var spotToggle = $("spotModeBtn");
    var spotUndo = $("spotUndoBtn");
    var spotClear = $("spotClearBtn");
    if (spotToggle) {
      spotToggle.addEventListener("click", function () {
        haptic("light");
        state.spotMode = !state.spotMode;
        syncSpotUI();
      });
    }
    if (spotUndo) {
      spotUndo.addEventListener("click", function () {
        if (!state.spots.length) return;
        haptic("light");
        state.spots.pop();
        syncSpotUI();
        pushSnapshot();
        triggerRender(false);
      });
    }
    if (spotClear) {
      spotClear.addEventListener("click", function () {
        if (!state.spots.length) return;
        haptic("medium");
        state.spots = [];
        syncSpotUI();
        pushSnapshot();
        triggerRender(false);
      });
    }
    document.querySelectorAll(".brush-chip[data-r]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        haptic("light");
        state.spotRadius = parseFloat(btn.getAttribute("data-r")) || 0.015;
        document.querySelectorAll(".brush-chip[data-r]").forEach(function (b) {
          b.classList.toggle("active", b === btn);
        });
      });
    });

    document.querySelectorAll(".ratio-chip[data-ratio]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        haptic("light");
        state.geo.ratio = btn.getAttribute("data-ratio") || "orig";
        syncGeoUI();
        updateGeoPreview();
        if (typeof window.__UW_INVALIDATE_EXPORT__ === "function") window.__UW_INVALIDATE_EXPORT__();
        toast("裁剪比例：" + (state.geo.ratio === "orig" ? "原圖" : state.geo.ratio));
        pushSnapshot();
      });
    });
    var geoAngle = $("geoAngle");
    if (geoAngle) {
      geoAngle.addEventListener("input", function () {
        state.geo.angle = parseFloat(geoAngle.value) || 0;
        syncGeoUI();
        updateGeoPreview();
        if (typeof window.__UW_INVALIDATE_EXPORT__ === "function") window.__UW_INVALIDATE_EXPORT__();
      });
      geoAngle.addEventListener("change", function () { pushSnapshot(); });
    }
    var rotBtn = $("geoRotBtn");
    if (rotBtn) {
      rotBtn.addEventListener("click", function () {
        haptic("light");
        state.geo.rot90 = (state.geo.rot90 + 90) % 360;
        if (typeof window.__UW_FIT_STAGE__ === "function") window.__UW_FIT_STAGE__();
        updateGeoPreview();
        if (typeof window.__UW_INVALIDATE_EXPORT__ === "function") window.__UW_INVALIDATE_EXPORT__();
        toast("已旋轉 90°");
        pushSnapshot();
      });
    }
    var flipBtn = $("geoFlipBtn");
    if (flipBtn) {
      flipBtn.addEventListener("click", function () {
        haptic("light");
        state.geo.flipX = !state.geo.flipX;
        syncGeoUI();
        updateGeoPreview();
        if (typeof window.__UW_INVALIDATE_EXPORT__ === "function") window.__UW_INVALIDATE_EXPORT__();
        pushSnapshot();
      });
    }
    var geoResetBtn = $("geoResetBtn");
    if (geoResetBtn) {
      geoResetBtn.addEventListener("click", function () {
        haptic("medium");
        state.geo = { ratio: "orig", angle: 0, rot90: 0, flipX: false };
        syncGeoUI();
        if (typeof window.__UW_FIT_STAGE__ === "function") window.__UW_FIT_STAGE__();
        updateGeoPreview();
        if (typeof window.__UW_INVALIDATE_EXPORT__ === "function") window.__UW_INVALIDATE_EXPORT__();
        pushSnapshot();
      });
    }

    var resetBtn = $("resetBtn");
    if (resetBtn) {
      resetBtn.addEventListener("click", function () {
        state.dehaze = 0;
        state.spots = [];
        state.spotMode = false;
        state.geo = { ratio: "orig", angle: 0, rot90: 0, flipX: false };
        if (dh) dh.value = "0";
        if (dhv) dhv.textContent = "0";
        syncSpotUI();
        syncGeoUI();
        if (typeof window.__UW_FIT_STAGE__ === "function") window.__UW_FIT_STAGE__();
        updateGeoPreview();
        updateAllSliderTracks();
        setTimeout(pushSnapshot, 40);
      });
    }

    // 切換分頁離開「細節」時自動退出點消；進入「構圖」更新頂欄提示避免顯示「拖動中線對比原圖」
    document.querySelectorAll(".ios-tab[data-tab]").forEach(function (tab) {
      tab.addEventListener("click", function () {
        var key = tab.getAttribute("data-tab");
        if (key !== "detail" && state.spotMode) {
          state.spotMode = false;
          syncSpotUI();
        }
        var stage = $("stage");
        if (stage) stage.classList.toggle("cropping", key === "crop");
        var navStatus = $("navCenterStatus");
        if (navStatus && !state.spotMode) {
          var mStatus = $("modelStatus");
          var mText = $("modelStatusText");
          var isBusy = mStatus && mStatus.classList.contains("busy");
          if (!isBusy) {
            navStatus.textContent = (key === "crop") ? "調整裁剪比例與水平角度" : "拖動中線對比原圖";
          } else if (mText) {
            navStatus.textContent = mText.textContent;
          }
        }
      });
    });

    bindSliderResetAndHistory();
    bindStageZoomPan();
    syncSpotUI();
    syncGeoUI();
    updateUndoRedoButtons();
    updateAllSliderTracks();
  }

  window.__UW_EXT__ = {
    applyPostPixels: function (imgData) {
      if (state.dehaze > 0) {
        lastVeilFloor = estimateVeilFloor(imgData);
        applyDehazeWithFloor(imgData, state.dehaze, lastVeilFloor);
      }
      if (state.spots.length > 0) applySpotHealImageData(imgData, state.spots);
    },
    applyDehazeStrip: function (imgData) {
      if (state.dehaze > 0) applyDehazeWithFloor(imgData, state.dehaze, lastVeilFloor);
    },
    applySpotHealCanvas: applySpotHealCanvasLocalized,
    applyExportGeometry: applyExportGeometry,
    updateGeoPreview: updateGeoPreview,
    hasActiveGeo: hasActiveGeo,
    isRotated90: function () { return (state.geo.rot90 % 180) !== 0; },
    getGeoDims: function (w, h) {
      var b = computeCropBox(w, h);
      return { tw: b.cw, th: b.ch };
    },
    clientToSourceNorm: clientToSourceNorm,
    isSpotMode: function () { return !!state.spotMode; },
    handleStageTap: handleStageTap,
    setHistVisible: setHistVisible,
    pushSnapshot: pushSnapshot,
    initBaselineSnapshot: initBaselineSnapshot,
    updateAllSliderTracks: updateAllSliderTracks,
    cacheSig: function () {
      return state.dehaze + ":" + state.spots.length + ":" + JSON.stringify(state.spots);
    },
    onPreviewRendered: function () {
      updateGeoPreview();
      if (state.histVisible) updateHistogram();
    },
    resetDehaze: resetDehaze,
    hasProAdjustments: hasProAdjustments,
    resetProAdjustments: resetProAdjustments,
    resetForNewPhoto: resetForNewPhoto,
    isZoomed: function () { return zoomState.scale > 1.01; },
    getZoom: function () { return Object.assign({}, zoomState); },
    setZoom: setZoom,
    resetZoom: resetZoom,
    getState: function () {
      return {
        dehaze: state.dehaze,
        spotCount: state.spots.length,
        spotMode: state.spotMode,
        geo: Object.assign({}, state.geo),
        histVisible: state.histVisible,
        canUndo: history.idx > 0,
        canRedo: history.idx < history.stack.length - 1
      };
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindProControls);
  } else {
    bindProControls();
  }
})();
