/* native-ui.js — Native iOS 3-Zone Pro Photo Editor Controller (v2 — Verified Fit & Exit)
 * 職責：
 * 1. 將現有 47 條滑桿與 AI / RAW / HSL / 皮膚控件無縫歸類進 5 大原生 Tab（零改動原像素演算法）。
 * 2. fitStageCanvas() 以 ResizeObserver 精準等比適配 100% 完整相片（直圖、橫圖、方圖零裁切）並逐像素對齊原圖對比線。
 * 3. 提供真正原生「‹ 返回」退出回首頁（唔會強制逼用戶不停選相）＋獨立「換相」＋「導出」原生表單。
 */
(function () {
  "use strict";

  function $(id) { return document.getElementById(id); }

  function haptic(kind) {
    if (window.__UW_NATIVE__ && typeof window.__UW_NATIVE__.haptic === "function") {
      window.__UW_NATIVE__.haptic(kind || "light");
    }
  }

  // Safari fallback for <dialog closedby="any">
  function setupDialogLightDismiss() {
    if ("closedBy" in HTMLDialogElement.prototype) return;
    function outside(e, dialog) {
      var r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    }
    document.querySelectorAll('dialog[closedby="any"]').forEach(function (dialog) {
      var pressedOutside = false;
      dialog.addEventListener("pointerdown", function (e) { pressedOutside = outside(e, dialog); });
      dialog.addEventListener("pointerup", function (e) {
        if (pressedOutside && outside(e, dialog)) dialog.close();
      });
    });
  }

  // ---- 精準等比適配：確保整張相片 100% 完整顯示於 .canvas-zone 內（絕不裁切） ----
  var dimPill = null;
  function fitStageCanvas() {
    var zone = document.querySelector(".canvas-zone");
    var stage = $("stage");
    var resCanvas = $("resultCanvas");
    if (!zone || !stage || !resCanvas || stage.classList.contains("hidden")) return;

    var iw = resCanvas.width || 0;
    var ih = resCanvas.height || 0;
    if (!iw || !ih) return;

    var availW = Math.max(80, zone.clientWidth - 20);
    var availH = Math.max(80, zone.clientHeight - 20);
    var scale = Math.min(availW / iw, availH / ih);
    var dispW = Math.max(1, Math.floor(iw * scale));
    var dispH = Math.max(1, Math.floor(ih * scale));

    resCanvas.style.width = dispW + "px";
    resCanvas.style.height = dispH + "px";
    stage.style.width = dispW + "px";
    stage.style.height = dispH + "px";

    if (dimPill) {
      dimPill.textContent = iw + " × " + ih;
      dimPill.classList.remove("hidden");
    }

    // 觸發引擎原有 updateCompare() / syncOrigBox()，確保原圖對比層與中線逐像素對齊
    window.dispatchEvent(new Event("resize"));
  }

  function organizeTabs() {
    var controls = $("controls");
    if (!controls || controls.dataset.tabbed === "1") return;
    controls.dataset.tabbed = "1";

    var panes = {
      ai: document.createElement("div"),
      basic: document.createElement("div"),
      color: document.createElement("div"),
      skin: document.createElement("div"),
      detail: document.createElement("div")
    };
    Object.keys(panes).forEach(function (k) {
      panes[k].className = "tab-pane" + (k === "ai" ? " active" : "");
      panes[k].id = "tabPane-" + k;
    });

    function moveRowOf(id, target) {
      var el = $(id);
      if (!el) return;
      var row = el.closest(".row") || el.closest(".note") || el;
      if (row) target.appendChild(row);
    }

    // Tab 1: AI 還原 + 水滴白平衡
    moveRowOf("aiStrength", panes.ai);
    var aiBtnRow = $("aiReoptBtn") ? $("aiReoptBtn").closest(".btnrow") : null;
    if (aiBtnRow) panes.ai.appendChild(aiBtnRow);
    var wbBtnRow = $("wbBtn") ? $("wbBtn").closest(".btnrow") : null;
    if (wbBtnRow) {
      var wbTitle = document.createElement("div");
      wbTitle.className = "sub-section-title";
      wbTitle.textContent = "水滴白平衡取樣";
      panes.ai.appendChild(wbTitle);
      panes.ai.appendChild(wbBtnRow);
    }

    // Tab 2: 基礎調色（色溫 / 色調 / 亮度 / 舊預設 + Pro 基本）
    moveRowOf("temp", panes.basic);
    moveRowOf("tint", panes.basic);
    moveRowOf("bright", panes.basic);
    var legacyWrap = $("legacyBright") ? $("legacyBright").closest(".note") : null;
    if (legacyWrap) panes.basic.appendChild(legacyWrap);

    // Tab 4: 人像美膚（皮膚選區 + 美白 + 磨皮，均放最頂部免捲動）
    var selDetails = $("selDetails");
    if (selDetails) {
      var whitenRow = $("whiten") ? $("whiten").closest(".row") : null;
      var whitenNote = $("whitenNote");
      selDetails.open = true;
      var skinBody = selDetails.querySelector(".sel-body") || selDetails;
      var smoothInput = selDetails.querySelector("#smoothSkin");
      var smoothRow = smoothInput ? smoothInput.closest(".row") : null;
      if (whitenRow && smoothRow && smoothRow.parentNode) {
        smoothRow.parentNode.insertBefore(whitenRow, smoothRow);
      } else if (whitenRow) {
        skinBody.appendChild(whitenRow);
      }
      if (whitenNote) skinBody.appendChild(whitenNote);
      panes.skin.appendChild(selDetails);
    }

    // 分配 Pro Groups（基本 / 顏色+HSL / 細節 / 效果）
    var proHost = $("proGroups");
    if (proHost) {
      var groups = Array.prototype.slice.call(proHost.querySelectorAll("details.sel"));
      groups.forEach(function (det) {
        det.open = true;
        var sum = det.querySelector("summary");
        var title = sum ? sum.textContent : "";
        if (title.indexOf("基本") >= 0) {
          var sub = document.createElement("div");
          sub.className = "sub-section-title";
          sub.textContent = "進階曝光與光影";
          panes.basic.appendChild(sub);
          panes.basic.appendChild(det);
        } else if (title.indexOf("顏色") >= 0 || title.indexOf("色彩") >= 0 || det.querySelector(".hsl-chips")) {
          panes.color.appendChild(det);
        } else if (title.indexOf("細節") >= 0) {
          panes.detail.appendChild(det);
        } else if (title.indexOf("效果") >= 0) {
          var sub2 = document.createElement("div");
          sub2.className = "sub-section-title";
          sub2.textContent = "風格與質感效果";
          panes.detail.appendChild(sub2);
          panes.detail.appendChild(det);
        } else {
          panes.detail.appendChild(det);
        }
      });
    }

    // 隱藏舊的零散說明節點，只呈現 5 大分頁容器
    Array.prototype.slice.call(controls.children).forEach(function (ch) {
      ch.style.display = "none";
    });
    Object.keys(panes).forEach(function (k) {
      controls.appendChild(panes[k]);
    });

    // 底部 5 個 Tab 切換
    var tabs = document.querySelectorAll(".ios-tab[data-tab]");
    tabs.forEach(function (btn) {
      btn.addEventListener("click", function () {
        haptic("light");
        var targetKey = btn.getAttribute("data-tab");
        tabs.forEach(function (t) {
          var active = t === btn;
          t.classList.toggle("active", active);
          t.setAttribute("aria-selected", active ? "true" : "false");
        });
        Object.keys(panes).forEach(function (k) {
          panes[k].classList.toggle("active", k === targetKey);
        });
        document.body.classList.remove("dock-compact");
        controls.scrollTop = 0;
        setTimeout(fitStageCanvas, 40);
      });
    });
  }

  function exitToHome() {
    haptic("light");
    var exportDialog = $("exportDialog");
    if (exportDialog && exportDialog.open) exportDialog.close();

    var dz = $("dropzone");
    var stage = $("stage");
    var controls = $("controls");
    var actions = $("actions");
    var rawBadge = $("rawBadge");
    var dlResult = $("dlResult");
    var sampleHint = $("sampleHint");

    if (stage) stage.classList.add("hidden");
    if (controls) controls.classList.add("hidden");
    if (actions) actions.classList.add("hidden");
    if (rawBadge) rawBadge.classList.add("hidden");
    if (dlResult) dlResult.classList.add("hidden");
    if (sampleHint) sampleHint.classList.remove("on");
    if (dimPill) dimPill.classList.add("hidden");
    if (dz) dz.classList.remove("hidden");

    document.body.classList.remove("editor-active");
    document.body.classList.remove("dock-compact");
  }

  function bindNativeShellEvents() {
    // 在 canvas-zone 加入尺寸顯示膠囊
    var zone = document.querySelector(".canvas-zone");
    if (zone && !$("dimPill")) {
      dimPill = document.createElement("div");
      dimPill.id = "dimPill";
      dimPill.className = "dim-pill hidden";
      zone.appendChild(dimPill);
    }

    // 1. 監聽 #dropzone / #stage / #resultCanvas 變化，自動切換模式並重算完整相片尺寸
    var dz = $("dropzone");
    var resCanvas = $("resultCanvas");
    function syncEditorMode() {
      var active = !!(dz && dz.classList.contains("hidden"));
      document.body.classList.toggle("editor-active", active);
      if (!active) {
        document.body.classList.remove("dock-compact");
      } else {
        requestAnimationFrame(function () {
          fitStageCanvas();
          setTimeout(fitStageCanvas, 120);
        });
      }
    }
    if (dz) {
      new MutationObserver(syncEditorMode).observe(dz, { attributes: true, attributeFilter: ["class"] });
      syncEditorMode();
    }
    if (resCanvas) {
      new MutationObserver(function () {
        requestAnimationFrame(fitStageCanvas);
      }).observe(resCanvas, { attributes: true, attributeFilter: ["width", "height"] });
    }
    if (zone && typeof ResizeObserver !== "undefined") {
      new ResizeObserver(function () {
        requestAnimationFrame(fitStageCanvas);
      }).observe(zone);
    }

    // 2. 同步模型狀態文字
    var mStatus = $("modelStatus");
    var mText = $("modelStatusText");
    var homePill = $("homeEnginePill");
    var homePillText = $("homeEnginePillText");
    var navStatus = $("navCenterStatus");
    function syncStatus() {
      if (!mText) return;
      var txt = (mText.textContent || "").trim();
      var isReady = mStatus && mStatus.classList.contains("ready");
      var isBusy = mStatus && mStatus.classList.contains("busy");
      var isErr = mStatus && mStatus.classList.contains("error");
      if (homePill && homePillText) {
        homePill.classList.toggle("ready", !!isReady);
        homePill.classList.toggle("error", !!isErr);
        homePillText.textContent = isReady ? "AI 離線引擎就緒" : txt;
      }
      if (navStatus) {
        navStatus.classList.toggle("busy", !!isBusy);
        navStatus.textContent = isReady ? "拖動中線對比原圖" : txt;
      }
    }
    if (mStatus) {
      new MutationObserver(syncStatus).observe(mStatus, {
        attributes: true, childList: true, subtree: true, characterData: true
      });
      syncStatus();
    }

    // 3. 頂部原生導航列按鈕：‹ 返回（真正回首頁）/ ↺ 重置 / 換相 / 導出
    var navBack = $("navBackBtn");
    var navReset = $("navResetBtn");
    var navSwap = $("navSwapBtn");
    var navExport = $("navExportBtn");
    var exportDialog = $("exportDialog");
    var exportClose = $("exportDialogClose");

    if (navBack) navBack.addEventListener("click", exitToHome);
    if (navReset) navReset.addEventListener("click", function () {
      haptic("medium");
      var orig = $("resetBtn");
      if (orig) orig.click();
    });
    if (navSwap) navSwap.addEventListener("click", function () {
      haptic("light");
      var fi = $("fileInput");
      if (fi) fi.click();
    });

    // 將真實 #actions 與 #dlResult 移入原生 <dialog id="exportDialog">
    var exportHost = $("exportSheetBody");
    var actions = $("actions");
    var dlResult = $("dlResult");
    if (exportHost && actions) exportHost.appendChild(actions);
    if (exportHost && dlResult) exportHost.appendChild(dlResult);

    if (navExport && exportDialog) {
      navExport.addEventListener("click", function () {
        haptic("light");
        if (typeof exportDialog.showModal === "function") exportDialog.showModal();
        else exportDialog.setAttribute("open", "");
      });
    }
    if (exportClose && exportDialog) {
      exportClose.addEventListener("click", function () {
        haptic("light");
        exportDialog.close();
      });
    }

    // 4. 原生資訊與私隱 <dialog id="appInfoModal">
    var infoBtn = $("homeInfoBtn");
    var infoDialog = $("appInfoModal");
    var infoClose = $("appInfoClose");
    if (infoBtn && infoDialog) {
      infoBtn.addEventListener("click", function () {
        haptic("light");
        if (typeof infoDialog.showModal === "function") infoDialog.showModal();
        else infoDialog.setAttribute("open", "");
      });
    }
    if (infoClose && infoDialog) {
      infoClose.addEventListener("click", function () {
        haptic("light");
        infoDialog.close();
      });
    }

    // 5. Dock 頂部把手：點一下收起／展開面板放大睇全圖，並重算畫布比例
    var grabber = $("dockGrabber");
    if (grabber) {
      grabber.addEventListener("click", function () {
        haptic("light");
        document.body.classList.toggle("dock-compact");
        setTimeout(fitStageCanvas, 40);
      });
    }

    // 6. RAW Badge 點一下展開詳細說明
    var rawBadge = $("rawBadge");
    if (rawBadge) {
      rawBadge.addEventListener("click", function () {
        rawBadge.classList.toggle("expanded");
      });
    }

    // 7. 首頁主按鈕（選相）與「試用範例潛水相」按鈕
    var pickBtn = $("heroPickBtn");
    if (pickBtn) {
      pickBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        haptic("light");
        var fi = $("fileInput");
        if (fi) fi.click();
      });
    }

    var sampleBtn = $("trySampleBtn");
    if (sampleBtn) {
      sampleBtn.addEventListener("click", async function (ev) {
        ev.stopPropagation();
        haptic("medium");
        var origText = sampleBtn.textContent;
        sampleBtn.disabled = true;
        sampleBtn.textContent = "⏳ 載入範例潛水相…";
        try {
          var res = await fetch("./sample-dive.jpg");
          if (!res.ok) throw new Error("無法載入範例相片");
          var blob = await res.blob();
          var file = new File([blob], "sample_underwater_reef.jpg", { type: "image/jpeg" });
          var fi = $("fileInput");
          if (fi && typeof DataTransfer !== "undefined") {
            var dt = new DataTransfer();
            dt.items.add(file);
            fi.files = dt.files;
            fi.dispatchEvent(new Event("change"));
          }
        } catch (err) {
          sampleBtn.textContent = "載入失敗，請直接選取相片";
          setTimeout(function () { sampleBtn.textContent = origText; }, 2200);
        } finally {
          sampleBtn.disabled = false;
          sampleBtn.textContent = origText;
        }
      });
    }
  }

  function init() {
    document.body.classList.add("native-shell");
    setupDialogLightDismiss();
    organizeTabs();
    bindNativeShellEvents();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
