/* native-ui.js — Native iOS 3-Zone Pro Photo Editor Controller (v3 — Team A & B Audited)
 * 1. 精準 fitStageCanvas()（完整支援 rot90 90°/270° 寬高互換＋零裁切＋零雙重變換）。
 * 2. 6 大原生分頁（AI / 基礎 / 色彩 / 人像 / 細節 / 構圖）與 More Menu (•••) 防誤觸設計。
 * 3. exitToHome() 乾淨釋放記憶體緩衝與直方圖狀態；trySampleBtn 保留錯誤提示不被 finally 覆蓋。
 */
(function () {
  "use strict";

  function $(id) { return document.getElementById(id); }

  function haptic(kind) {
    if (window.__UW_NATIVE__ && typeof window.__UW_NATIVE__.haptic === "function") {
      window.__UW_NATIVE__.haptic(kind || "light");
    }
  }

  // H04 輕量浮動 Toast 提示（GPU 合成、零外部依賴）
  var toastTimer = null;
  function showToast(msg) {
    var el = $("iosToast");
    if (!el || !msg) return;
    el.textContent = String(msg);
    el.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove("show");
      toastTimer = null;
    }, 1750);
  }
  window.__UW_TOAST__ = showToast;

  // 原生液態玻璃確認彈窗（取代 window.confirm，適用於 F04 重新還原與離頁確認）
  function openConfirmDialog(opts) {
    return new Promise(function (resolve) {
      var d = $("confirmDialog");
      var titleEl = $("confirmTitle");
      var descEl = $("confirmDesc");
      var okBtn = $("confirmOkBtn");
      var cancelBtn = $("confirmCancelBtn");
      if (!d || !okBtn || !cancelBtn) {
        resolve(true);
        return;
      }
      if (titleEl) titleEl.textContent = (opts && opts.title) || "確認操作";
      if (descEl) descEl.textContent = (opts && opts.message) || "";
      okBtn.textContent = (opts && opts.okText) || "確定";
      cancelBtn.textContent = (opts && opts.cancelText) || "取消";
      okBtn.classList.toggle("danger", !!(opts && opts.danger));

      var settled = false;
      function finish(val) {
        if (settled) return;
        settled = true;
        okBtn.removeEventListener("click", onOk);
        cancelBtn.removeEventListener("click", onCancel);
        d.removeEventListener("cancel", onCancel);
        d.removeEventListener("close", onClose);
        if (d.open) d.close();
        resolve(val);
      }
      function onOk() { haptic("medium"); finish(true); }
      function onCancel() { haptic("light"); finish(false); }
      function onClose() { if (d.open) return; finish(false); }

      okBtn.addEventListener("click", onOk);
      cancelBtn.addEventListener("click", onCancel);
      d.addEventListener("cancel", onCancel);
      d.addEventListener("close", onClose);
      if (typeof d.showModal === "function") d.showModal();
      else d.setAttribute("open", "");
    });
  }
  window.__UW_CONFIRM__ = openConfirmDialog;

  // 預設專業純黑暗房（含氣泡微光）× 1鍵切換日光海霧白
  function initThemeToggle() {
    var isDark = true;
    try {
      if (localStorage.getItem("uw_theme") === "light") isDark = false;
    } catch (e) {}

    var metaTheme = document.querySelector('meta[name="theme-color"]');
    var homeBtn = $("homeThemeBtn");
    var homeTxt = $("homeThemeText");
    var moreBtn = $("moreThemeBtn");
    var moreTxt = $("moreThemeText");
    var moreDialog = $("moreMenuDialog");

    function applyTheme(dark, silent) {
      isDark = !!dark;
      document.body.classList.toggle("darkroom-mode", isDark);
      if (metaTheme) metaTheme.setAttribute("content", isDark ? "#000000" : "#eef7f8");
      if (window.__UW_NATIVE__ && typeof window.__UW_NATIVE__.setStatusBarTheme === "function") {
        window.__UW_NATIVE__.setStatusBarTheme(isDark);
      }
      if (homeTxt) homeTxt.textContent = isDark ? "日光" : "暗房";
      if (homeBtn) homeBtn.setAttribute("aria-label", isDark ? "切換日光白模式" : "切換暗房模式");
      if (moreTxt) moreTxt.textContent = isDark ? "切換日光白模式" : "切換暗房模式";
      try { localStorage.setItem("uw_theme", isDark ? "dark" : "light"); } catch (e) {}
      if (!silent) {
        haptic("light");
        showToast(isDark ? "已切換專業純黑暗房" : "已切換日光海霧白");
      }
    }

    applyTheme(isDark, true);

    if (homeBtn) {
      homeBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        applyTheme(!isDark, false);
      });
    }
    if (moreBtn) {
      moreBtn.addEventListener("click", function () {
        if (moreDialog && moreDialog.open) moreDialog.close();
        applyTheme(!isDark, false);
      });
    }
  }

  // 主頁即時 Before / After 拖拉對比卡（獨立手勢，不誤觸選相）
  function initHeroCompare() {
    var card = $("heroCompareCard");
    var beforeEl = $("hcBefore");
    var afterEl = $("hcAfter");
    var splitEl = $("hcSplit");
    if (!card || !beforeEl || !afterEl || !splitEl) return;

    var dragging = false;
    function setSplit(pct) {
      var p = Math.max(6, Math.min(94, pct));
      splitEl.style.left = p.toFixed(1) + "%";
      beforeEl.style.clipPath = "inset(0 " + (100 - p).toFixed(1) + "% 0 0)";
      afterEl.style.clipPath = "inset(0 0 0 " + p.toFixed(1) + "%)";
    }
    function updateFromClientX(clientX) {
      var r = card.getBoundingClientRect();
      if (!r.width) return;
      setSplit(((clientX - r.left) / r.width) * 100);
    }

    card.addEventListener("click", function (ev) { ev.stopPropagation(); });
    card.addEventListener("pointerdown", function (ev) {
      ev.stopPropagation();
      dragging = true;
      try { card.setPointerCapture(ev.pointerId); } catch (e) {}
      updateFromClientX(ev.clientX);
    });
    card.addEventListener("pointermove", function (ev) {
      if (!dragging) return;
      ev.stopPropagation();
      updateFromClientX(ev.clientX);
    });
    function endDrag(ev) {
      if (!dragging) return;
      dragging = false;
      try { card.releasePointerCapture(ev.pointerId); } catch (e) {}
    }
    card.addEventListener("pointerup", endDrag);
    card.addEventListener("pointercancel", endDrag);
  }

  function isExporting() {
    return !!(typeof window.__UW_IS_EXPORTING__ === "function" && window.__UW_IS_EXPORTING__());
  }

  function setupDialogLightDismiss() {
    // 導出期間阻止原生 Esc / 點擊背景提前關閉 #exportDialog，防記憶體釋放競態
    var expD = $("exportDialog");
    if (expD) {
      expD.addEventListener("cancel", function (e) {
        if (isExporting()) e.preventDefault();
      });
      expD.addEventListener("click", function (e) {
        if (e.target === expD && isExporting()) { e.preventDefault(); e.stopPropagation(); }
      }, true);
    }
    if ("closedBy" in HTMLDialogElement.prototype) return;
    function outside(e, dialog) {
      var r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    }
    document.querySelectorAll('dialog[closedby="any"]').forEach(function (dialog) {
      var pressedOutside = false;
      dialog.addEventListener("pointerdown", function (e) { pressedOutside = outside(e, dialog); });
      dialog.addEventListener("pointerup", function (e) {
        if (dialog.id === "exportDialog" && isExporting()) return;
        if (pressedOutside && outside(e, dialog)) dialog.close();
      });
    });
  }

  var dimPill = null;
  function fitStageCanvas() {
    var frameWrap = $("canvasStageWrap");
    var stage = $("stage");
    var resCanvas = $("resultCanvas");
    var origCanvas = $("origCanvas");
    if (!frameWrap || !stage || !resCanvas || stage.classList.contains("hidden")) return;

    var iw = resCanvas.width || 0;
    var ih = resCanvas.height || 0;
    if (!iw || !ih) return;

    var swap = !!(window.__UW_EXT__ && window.__UW_EXT__.isRotated90 && window.__UW_EXT__.isRotated90());
    var effW = swap ? ih : iw;
    var effH = swap ? iw : ih;

    var availW = Math.max(80, frameWrap.clientWidth - 20);
    var availH = Math.max(80, frameWrap.clientHeight - 20);
    var scale = Math.min(availW / effW, availH / effH);

    // stage 尺寸等於旋轉後可見盒；canvas 尺寸等於未旋轉比例（居中於 stage 內再由 CSS rotate）
    var stageW = Math.max(1, Math.floor(effW * scale));
    var stageH = Math.max(1, Math.floor(effH * scale));
    var canvasW = Math.max(1, Math.floor(iw * scale));
    var canvasH = Math.max(1, Math.floor(ih * scale));

    stage.style.width = stageW + "px";
    stage.style.height = stageH + "px";
    resCanvas.style.width = canvasW + "px";
    resCanvas.style.height = canvasH + "px";
    if (origCanvas) {
      origCanvas.style.width = canvasW + "px";
      origCanvas.style.height = canvasH + "px";
    }

    if (dimPill) {
      dimPill.textContent = "預覽 " + effW + " × " + effH;
      dimPill.classList.remove("hidden");
    }
    if (window.__UW_EXT__ && typeof window.__UW_EXT__.updateGeoPreview === "function") {
      window.__UW_EXT__.updateGeoPreview();
    }
    window.dispatchEvent(new Event("resize"));
  }

  window.__UW_FIT_STAGE__ = fitStageCanvas;

  function organizeTabs() {
    var controls = $("controls");
    if (!controls || controls.dataset.tabbed === "1") return;
    controls.dataset.tabbed = "1";

    var panes = {
      ai: document.createElement("div"),
      basic: document.createElement("div"),
      color: document.createElement("div"),
      skin: document.createElement("div"),
      detail: document.createElement("div"),
      crop: document.createElement("div")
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

    // Tab 1: AI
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

    // Tab 2: 基礎
    moveRowOf("temp", panes.basic);
    moveRowOf("tint", panes.basic);
    moveRowOf("bright", panes.basic);
    var legacyWrap = $("legacyBright") ? $("legacyBright").closest(".note") : null;
    if (legacyWrap) panes.basic.appendChild(legacyWrap);

    // Tab 4: 人像（皮膚強度 -> 美白 -> 磨皮 置頂）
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

    // Tab 5: 細節（水下散射去霧＋點消微粒置頂）
    var dehazeSpotBlock = $("proDehazeSpotBlock");
    if (dehazeSpotBlock) panes.detail.appendChild(dehazeSpotBlock);

    // Tab 6: 構圖（裁剪比例＋水平拉直＋旋轉翻轉）
    var cropBlock = $("proCropBlock");
    if (cropBlock) panes.crop.appendChild(cropBlock);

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
          var subD = document.createElement("div");
          subD.className = "sub-section-title";
          subD.textContent = "銳化與降噪";
          panes.detail.appendChild(subD);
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

    Array.prototype.slice.call(controls.children).forEach(function (ch) {
      ch.style.display = "none";
    });
    Object.keys(panes).forEach(function (k) {
      controls.appendChild(panes[k]);
    });

    var tabs = document.querySelectorAll(".ios-tab[data-tab]");
    function selectTab(targetKey, silent) {
      if (targetKey !== "ai" && typeof window.__UW_CANCEL_WB_SAMPLING__ === "function") {
        window.__UW_CANCEL_WB_SAMPLING__();
      }
      if (targetKey === "skin" && typeof window.__UW_ENSURE_PERSON_NOW__ === "function") {
        window.__UW_ENSURE_PERSON_NOW__();
      }
      tabs.forEach(function (t) {
        var active = t.getAttribute("data-tab") === targetKey;
        t.classList.toggle("active", active);
        t.setAttribute("aria-selected", active ? "true" : "false");
      });
      Object.keys(panes).forEach(function (k) {
        panes[k].classList.toggle("active", k === targetKey);
      });
      document.body.classList.remove("dock-compact");
      controls.scrollTop = 0;
      if (!silent) setTimeout(fitStageCanvas, 40);
    }
    window.__UW_RESET_TAB__ = function () { selectTab("ai", true); };

    tabs.forEach(function (btn) {
      btn.addEventListener("click", function () {
        haptic("light");
        selectTab(btn.getAttribute("data-tab"), false);
      });
    });
  }

  // F07：SPA 瀏覽器返回歷史管理＋未匯出離開確認
  var inEditorHistory = false;
  var exitingConfirmBusy = false;

  function pushEditorHistory() {
    if (inEditorHistory) return;
    try {
      if (!history.state || history.state.aquaView !== "home") {
        history.replaceState({ aquaView: "home" }, "");
      }
      history.pushState({ aquaView: "editor" }, "");
      inEditorHistory = true;
    } catch (e) {}
  }

  function exitToHome(fromPopstate) {
    if (isExporting()) return;
    haptic("light");
    ["exportDialog", "moreMenuDialog", "appInfoModal", "confirmDialog"].forEach(function (id) {
      var d = $(id);
      if (d && d.open) d.close();
    });

    var dz = $("dropzone");
    var stage = $("stage");
    var controls = $("controls");
    var actions = $("actions");
    var rawBadge = $("rawBadge");
    var dlResult = $("dlResult");
    var sampleHint = $("sampleHint");

    if (stage) {
      stage.classList.add("hidden");
      stage.classList.remove("cropping", "spot-healing");
    }
    if (controls) controls.classList.add("hidden");
    if (actions) actions.classList.add("hidden");
    if (rawBadge) rawBadge.classList.add("hidden");
    if (dlResult) dlResult.classList.add("hidden");
    if (sampleHint) sampleHint.classList.remove("on");
    if (dimPill) dimPill.classList.add("hidden");

    if (window.__UW_EXT__) {
      if (typeof window.__UW_EXT__.setHistVisible === "function") window.__UW_EXT__.setHistVisible(false);
      if (typeof window.__UW_EXT__.resetForNewPhoto === "function") window.__UW_EXT__.resetForNewPhoto();
    }
    if (typeof window.__UW_EXIT_HOOK__ === "function") {
      window.__UW_EXIT_HOOK__();
    } else if (typeof window.__UW_RELEASE_HOOK__ === "function") {
      window.__UW_RELEASE_HOOK__();
    }

    if (dz) dz.classList.remove("hidden");
    document.body.classList.remove("editor-active");
    document.body.classList.remove("dock-compact");

    if (fromPopstate) {
      inEditorHistory = false;
    } else if (inEditorHistory) {
      inEditorHistory = false;
      try {
        if (history.state && history.state.aquaView === "editor") {
          history.replaceState({ aquaView: "home" }, "");
        }
      } catch (e) {}
    }
  }

  function requestExitToHome(fromPopstate) {
    if (isExporting() || exitingConfirmBusy) return;
    var hasUnsaved = !!(typeof window.__UW_HAS_UNSAVED__ === "function" && window.__UW_HAS_UNSAVED__());
    if (!hasUnsaved) {
      exitToHome(!!fromPopstate);
      return;
    }
    if (fromPopstate) {
      // 先補回 editor 歷史紀錄防止瀏覽器真離站，待用戶確認先決定留或走
      try { history.pushState({ aquaView: "editor" }, ""); inEditorHistory = true; } catch (e) {}
    }
    exitingConfirmBusy = true;
    openConfirmDialog({
      title: "放棄未匯出的調整？",
      message: "你對相片所作的調整尚未匯出，離開編輯器將會遺失目前進度。",
      okText: "放棄離開",
      cancelText: "繼續編輯",
      danger: true
    }).then(function (ok) {
      exitingConfirmBusy = false;
      if (ok) exitToHome(false);
    });
  }

  function bindNativeShellEvents() {
    dimPill = $("dimPill");
    var frameWrap = $("canvasStageWrap");

    var dz = $("dropzone");
    var resCanvas = $("resultCanvas");
    function syncEditorMode() {
      var active = !!(dz && dz.classList.contains("hidden"));
      document.body.classList.toggle("editor-active", active);
      if (!active) {
        document.body.classList.remove("dock-compact");
      } else {
        pushEditorHistory();
        requestAnimationFrame(function () {
          fitStageCanvas();
          setTimeout(fitStageCanvas, 120);
        });
      }
    }

    window.addEventListener("popstate", function () {
      if (document.body.classList.contains("editor-active")) {
        requestExitToHome(true);
      } else if (history.state && history.state.aquaView === "editor") {
        // 前進鍵誤入無相片嘅 editor 歷史時保持留於主畫面
        inEditorHistory = false;
        try { history.replaceState({ aquaView: "home" }, ""); } catch (e) {}
      }
    });
    if (dz) {
      new MutationObserver(syncEditorMode).observe(dz, { attributes: true, attributeFilter: ["class"] });
      syncEditorMode();
    }
    if (resCanvas) {
      new MutationObserver(function () {
        requestAnimationFrame(fitStageCanvas);
      }).observe(resCanvas, { attributes: true, attributeFilter: ["width", "height"] });
    }
    if (frameWrap && typeof ResizeObserver !== "undefined") {
      new ResizeObserver(function () {
        requestAnimationFrame(fitStageCanvas);
      }).observe(frameWrap);
    }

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
      if (navStatus && !(window.__UW_EXT__ && window.__UW_EXT__.isSpotMode())) {
        var inCrop = $("stage") && $("stage").classList.contains("cropping");
        navStatus.classList.toggle("busy", !!isBusy);
        var nextTxt = isBusy ? txt : (inCrop ? "調整裁剪比例與水平角度" : "拖動中線對比原圖");
        if (navStatus.textContent !== nextTxt) {
          navStatus.classList.add("swap-fade");
          navStatus.textContent = nextTxt;
          requestAnimationFrame(function () {
            setTimeout(function () { navStatus.classList.remove("swap-fade"); }, 90);
          });
        }
      }
    }
    if (mStatus) {
      new MutationObserver(syncStatus).observe(mStatus, {
        attributes: true, childList: true, subtree: true, characterData: true
      });
      syncStatus();
    }

    // 頂欄：‹ 返回 / ••• 更多選單（換相、重置全部、私隱說明）/ 導出
    var navBack = $("navBackBtn");
    var navMore = $("navMoreBtn");
    var navExport = $("navExportBtn");
    var moreDialog = $("moreMenuDialog");
    var moreClose = $("moreDialogClose");
    var moreSwapBtn = $("moreSwapBtn");
    var moreResetBtn = $("moreResetBtn");
    var moreInfoBtn = $("moreInfoBtn");
    var exportDialog = $("exportDialog");
    var exportClose = $("exportDialogClose");

    if (navBack) navBack.addEventListener("click", function () { requestExitToHome(false); });

    if (navMore && moreDialog) {
      navMore.addEventListener("click", function () {
        haptic("light");
        if (typeof moreDialog.showModal === "function") moreDialog.showModal();
        else moreDialog.setAttribute("open", "");
      });
    }
    if (moreClose && moreDialog) {
      moreClose.addEventListener("click", function () { haptic("light"); moreDialog.close(); });
    }
    if (moreSwapBtn) {
      moreSwapBtn.addEventListener("click", function () {
        if (isExporting()) return;
        haptic("light");
        if (moreDialog && moreDialog.open) moreDialog.close();
        var fi = $("fileInput");
        if (fi) fi.click();
      });
    }
    if (moreResetBtn) {
      moreResetBtn.addEventListener("click", function () {
        if (isExporting()) return;
        haptic("medium");
        if (moreDialog && moreDialog.open) moreDialog.close();
        var orig = $("resetBtn");
        if (orig) orig.click();
      });
    }
    if (moreInfoBtn) {
      moreInfoBtn.addEventListener("click", function () {
        haptic("light");
        if (moreDialog && moreDialog.open) moreDialog.close();
        var infoD = $("appInfoModal");
        if (infoD) {
          if (typeof infoD.showModal === "function") infoD.showModal();
          else infoD.setAttribute("open", "");
        }
      });
    }

    var exportHost = $("exportSheetBody");
    var actions = $("actions");
    var dlResult = $("dlResult");
    if (exportHost && actions) exportHost.appendChild(actions);
    if (exportHost && dlResult) exportHost.appendChild(dlResult);

    if (navExport && exportDialog) {
      navExport.addEventListener("click", function () {
        haptic("light");
        if (typeof window.__UW_UPDATE_DL_NOTES__ === "function") window.__UW_UPDATE_DL_NOTES__();
        if (typeof exportDialog.showModal === "function") exportDialog.showModal();
        else exportDialog.setAttribute("open", "");
      });
    }
    if (exportClose && exportDialog) {
      exportClose.addEventListener("click", function () {
        if (isExporting()) return;
        haptic("light");
        exportDialog.close();
      });
    }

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
      infoClose.addEventListener("click", function () { haptic("light"); infoDialog.close(); });
    }

    // Dock 頂部把手（含鍵盤無障礙支持）
    var grabber = $("dockGrabber");
    if (grabber) {
      function toggleDock() {
        haptic("light");
        document.body.classList.toggle("dock-compact");
        setTimeout(fitStageCanvas, 40);
      }
      grabber.addEventListener("click", toggleDock);
      grabber.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggleDock(); }
      });
    }

    var rawBadge = $("rawBadge");
    if (rawBadge) {
      rawBadge.addEventListener("click", function () { rawBadge.classList.toggle("expanded"); });
    }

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
        if (isExporting()) return;
        haptic("medium");
        var labelSpan = sampleBtn.querySelector(".btn-label");
        var origText = labelSpan ? labelSpan.textContent : sampleBtn.textContent;
        var token = (typeof window.__UW_BEGIN_IMPORT_TOKEN__ === "function") ? window.__UW_BEGIN_IMPORT_TOKEN__() : 0;
        sampleBtn.disabled = true;
        if (labelSpan) labelSpan.textContent = "載入範例潛水相…";
        try {
          var res = await fetch("./sample-dive.jpg");
          if (!res.ok) throw new Error("無法載入範例相片");
          var blob = await res.blob();
          // 若等待期間用戶已自行選相或返回，直接丟棄遲返範例
          if (token && typeof window.__UW_IS_IMPORT_TOKEN_VALID__ === "function" && !window.__UW_IS_IMPORT_TOKEN_VALID__(token)) {
            if (labelSpan) labelSpan.textContent = origText;
            return;
          }
          var file = new File([blob], "sample_underwater_reef.jpg", { type: "image/jpeg" });
          if (typeof window.__UW_HANDLE_FILE__ === "function") {
            window.__UW_HANDLE_FILE__(file);
          } else {
            var fi = $("fileInput");
            if (fi && typeof DataTransfer !== "undefined") {
              var dt = new DataTransfer();
              dt.items.add(file);
              fi.files = dt.files;
              fi.dispatchEvent(new Event("change"));
            }
          }
          if (labelSpan) labelSpan.textContent = origText;
        } catch (err) {
          if (labelSpan) labelSpan.textContent = "載入失敗，請直接選取相片";
          setTimeout(function () { if (labelSpan) labelSpan.textContent = origText; }, 2200);
        } finally {
          sampleBtn.disabled = false;
        }
      });
    }
  }

  function init() {
    document.body.classList.add("native-shell");
    initThemeToggle();
    initHeroCompare();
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
