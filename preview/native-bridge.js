/* native-bridge.js — AquaRestore iOS Native Bridge + StoreKit 2 Supporter Unlock (Capacitor 9)
 * 職責：
 * 1. 偵測原生 iOS 環境，設定深海色狀態欄與啟動頁隱藏。
 * 2. 原生相簿儲存（@capacitor-community/media + @capacitor/filesystem）及系統分享（@capacitor/share）。
 * 3. 原生 Apple StoreKit 2 非消耗型內購（AquaStoreKit）：支持作者並永久解鎖「人像美白與磨皮」＋恢復購買。
 * 4. 觸覺反饋（@capacitor/haptics）與內置離線私隱／支援面板。
 * 原則：完全唔掂像素還原管線、模型推理或色溫參數。
 */
(function () {
  "use strict";

  var cap = typeof window !== "undefined" ? window.Capacitor : null;
  var isNative = !!(cap && typeof cap.isNativePlatform === "function" && cap.isNativePlatform());
  var isAndroid = !!(cap && typeof cap.getPlatform === "function" && cap.getPlatform() === "android");
  var plugins = (cap && cap.Plugins) ? cap.Plugins : {};
  var exportArtifact = { uri: null, fileName: null, exportId: 0, sharing: false, pendingDelete: null };
  var androidAlbumId = null;

  // ---- 收費開關（現階段關閉：全功能免費開放，先打磨好 App；日後決定收費再開啟） ----
  var ENABLE_IAP_GATE = false;

  // ---- 人像美膚支持包（Non-Consumable IAP，待日後啟用） ----
  var iapState = {
    unlocked: !ENABLE_IAP_GATE,
    displayPrice: "",
    productId: "com.nokiakei.aquarestore.portrait_beauty",
    busy: false
  };

  function isPreviewFrame() {
    try { return !isNative && window.parent && window.parent !== window; } catch (e) { return false; }
  }

  function haptic(kind) {
    if (!isNative || !plugins.Haptics) return;
    try {
      if (kind === "success") {
        plugins.Haptics.notification({ type: "SUCCESS" }).catch(function () {});
      } else if (kind === "warning") {
        plugins.Haptics.notification({ type: "WARNING" }).catch(function () {});
      } else if (kind === "medium") {
        plugins.Haptics.impact({ style: "MEDIUM" }).catch(function () {});
      } else {
        plugins.Haptics.impact({ style: "LIGHT" }).catch(function () {});
      }
    } catch (e) {}
  }

  function setSupportMsg(text, isErr) {
    var el = document.getElementById("supportStatusMsg");
    if (!el) return;
    el.textContent = text || "";
    el.style.color = isErr ? "var(--danger)" : "var(--accent)";
  }

  function updatePortraitLockUI() {
    if (!ENABLE_IAP_GATE) {
      document.querySelectorAll(".pro-lock-badge").forEach(function (b) { b.style.display = "none"; });
      var fBtn = document.getElementById("openSupportModalBtn");
      if (fBtn) fBtn.style.display = "none";
      return;
    }
    var unlocked = !!iapState.unlocked;
    ["whiten", "smoothSkin"].forEach(function (id) {
      var input = document.getElementById(id);
      if (!input) return;
      var row = input.closest(".row");
      if (row) row.classList.toggle("iap-locked", !unlocked);
      if (!unlocked && parseFloat(input.value) > 0) {
        input.value = 0;
        var valEl = document.getElementById(id + "Val");
        if (valEl) valEl.textContent = "0%";
      }
    });
    document.querySelectorAll(".pro-lock-badge").forEach(function (b) {
      b.textContent = unlocked ? "✨ 已解鎖" : "🔒 支持解鎖";
      b.classList.toggle("unlocked", unlocked);
    });
    var buyBtn = document.getElementById("supportBuyBtn");
    if (buyBtn) {
      buyBtn.textContent = unlocked
        ? "已永久解鎖人像美膚（感謝支持）"
        : (iapState.displayPrice
            ? ("支持作者並永久解鎖（" + iapState.displayPrice + "）")
            : "支持作者並永久解鎖");
      buyBtn.disabled = unlocked || iapState.busy;
    }
    var footerSupportBtn = document.getElementById("openSupportModalBtn");
    if (footerSupportBtn) {
      footerSupportBtn.textContent = unlocked ? "💛 已支持作者（人像美膚已解鎖）" : "☕ 支持作者・解鎖人像美白";
    }
    if (isPreviewFrame()) {
      try {
        window.parent.postMessage({ type: "UW_IAP_STATE", unlocked: unlocked, displayPrice: iapState.displayPrice }, window.location.origin);
      } catch (e) {}
    }
  }

  function openSupportModal() {
    haptic("light");
    setSupportMsg("", false);
    updatePortraitLockUI();
    var modal = document.getElementById("supportModal");
    if (modal) modal.classList.remove("hidden");
  }

  function closeSupportModal() {
    var modal = document.getElementById("supportModal");
    if (modal) modal.classList.add("hidden");
  }

  async function refreshEntitlement() {
    if (isNative && plugins.AquaStoreKit && typeof plugins.AquaStoreKit.getStatus === "function") {
      try {
        var res = await plugins.AquaStoreKit.getStatus();
        if (res) {
          iapState.unlocked = !!res.unlocked;
          if (res.displayPrice) iapState.displayPrice = String(res.displayPrice);
        }
      } catch (e) {}
    } else if (isPreviewFrame()) {
      try {
        iapState.unlocked = localStorage.getItem("uw_preview_portrait_unlocked") === "1";
      } catch (e) {}
    }
    updatePortraitLockUI();
  }

  async function purchasePortraitPack() {
    if (iapState.unlocked || iapState.busy) return;
    iapState.busy = true;
    updatePortraitLockUI();
    setSupportMsg("正在連接 App Store…", false);

    try {
      if (isNative && plugins.AquaStoreKit && typeof plugins.AquaStoreKit.purchase === "function") {
        var res = await plugins.AquaStoreKit.purchase();
        if (res && res.unlocked) {
          iapState.unlocked = true;
          haptic("success");
          setSupportMsg("🎉 多謝支持！人像美白與磨皮已永久解鎖。", false);
          setTimeout(closeSupportModal, 900);
        } else if (res && res.status === "cancelled") {
          setSupportMsg("已取消購買，核心水下還原功能仍可免費使用。", false);
        } else if (res && res.status === "pending") {
          setSupportMsg("等待家長／裝置批准購買，批准後會自動解鎖。", false);
        }
      } else if (isPreviewFrame()) {
        // 電腦預覽模式：請外層 iPhone 模擬器彈出仿真 Apple Pay / Face ID 確認視窗
        setSupportMsg("請喺模擬 iPhone 畫面確認付款測試…", false);
        window.parent.postMessage({
          type: "UW_REQUEST_SIMULATED_PAY",
          productName: "人像美白與磨皮支持包（一次性買斷）",
          price: iapState.displayPrice
        }, window.location.origin);
      } else {
        setSupportMsg("此為瀏覽器預覽環境，請使用 iPhone 模擬器殼或真機測試 App Store 內購。", true);
      }
    } catch (e) {
      haptic("warning");
      setSupportMsg((e && e.message) ? e.message : "無法完成購買，請稍後再試。", true);
    } finally {
      iapState.busy = false;
      updatePortraitLockUI();
    }
  }

  async function restorePortraitPack() {
    if (iapState.busy) return;
    iapState.busy = true;
    updatePortraitLockUI();
    setSupportMsg("正在向 App Store 核對購買記錄…", false);

    try {
      if (isNative && plugins.AquaStoreKit && typeof plugins.AquaStoreKit.restore === "function") {
        var res = await plugins.AquaStoreKit.restore();
        if (res && res.unlocked) {
          iapState.unlocked = true;
          haptic("success");
          setSupportMsg("✅ 已成功恢復購買！人像美白與磨皮已解鎖。", false);
          setTimeout(closeSupportModal, 900);
        } else {
          setSupportMsg("未搵到此 Apple ID 嘅購買記錄。", true);
        }
      } else if (isPreviewFrame()) {
        var has = false;
        try { has = localStorage.getItem("uw_preview_portrait_unlocked") === "1"; } catch (e) {}
        iapState.unlocked = has;
        setSupportMsg(has ? "✅ 模擬恢復成功！已解鎖人像美膚。" : "模擬記錄：目前未購買。可先點上方測試模擬付款。", !has);
      }
    } catch (e) {
      setSupportMsg((e && e.message) ? e.message : "恢復購買失敗，請確認網絡連線。", true);
    } finally {
      iapState.busy = false;
      updatePortraitLockUI();
    }
  }

  function bindPortraitGate() {
    ["whiten", "smoothSkin"].forEach(function (id) {
      var input = document.getElementById(id);
      if (!input) return;

      function interceptIfLocked(ev) {
        if (iapState.unlocked) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
        input.value = 0;
        var valEl = document.getElementById(id + "Val");
        if (valEl) valEl.textContent = "0%";
        openSupportModal();
      }

      input.addEventListener("pointerdown", interceptIfLocked, true);
      input.addEventListener("touchstart", interceptIfLocked, true);
      input.addEventListener("mousedown", interceptIfLocked, true);
      input.addEventListener("input", interceptIfLocked, true);
      input.addEventListener("change", interceptIfLocked, true);

      var row = input.closest(".row");
      if (row) {
        row.addEventListener("click", function (ev) {
          if (!iapState.unlocked) {
            ev.preventDefault();
            openSupportModal();
          }
        });
      }
    });

    var buyBtn = document.getElementById("supportBuyBtn");
    var restoreBtn = document.getElementById("supportRestoreBtn");
    var closeBtn = document.getElementById("supportCloseBtn");
    var openBtn = document.getElementById("openSupportModalBtn");
    var modal = document.getElementById("supportModal");

    if (buyBtn) buyBtn.addEventListener("click", purchasePortraitPack);
    if (restoreBtn) restoreBtn.addEventListener("click", restorePortraitPack);
    if (closeBtn) closeBtn.addEventListener("click", function () { haptic("light"); closeSupportModal(); });
    if (openBtn) openBtn.addEventListener("click", openSupportModal);
    if (modal) {
      modal.addEventListener("click", function (ev) {
        if (ev.target === modal) closeSupportModal();
      });
    }

    // 原生 StoreKit 2 背景交易更新（Ask-to-Buy / 中斷後補收）
    if (isNative && plugins.AquaStoreKit && typeof plugins.AquaStoreKit.addListener === "function") {
      try {
        plugins.AquaStoreKit.addListener("entitlementUpdated", function (ev) {
          if (ev && typeof ev.unlocked === "boolean") {
            iapState.unlocked = ev.unlocked;
            updatePortraitLockUI();
          }
        });
      } catch (e) {}
    }

    // 僅限本機開發預覽外殼（非原生 iOS 且同源）才接受模擬訊息
    if (isPreviewFrame() && !isNative) {
      window.addEventListener("message", function (ev) {
        if (ev.origin !== window.location.origin) return;
        var d = ev.data || {};
        if (d.type === "UW_SIMULATED_PAY_RESULT") {
          iapState.busy = false;
          if (d.approved) {
            iapState.unlocked = true;
            try { localStorage.setItem("uw_preview_portrait_unlocked", "1"); } catch (e) {}
            setSupportMsg("模擬付款成功，人像美白與磨皮已解鎖。", false);
            updatePortraitLockUI();
            setTimeout(closeSupportModal, 800);
          } else {
            setSupportMsg("已取消模擬付款。", false);
            updatePortraitLockUI();
          }
        } else if (d.type === "UW_PREVIEW_SET_UNLOCKED") {
          iapState.unlocked = !!d.unlocked;
          try { localStorage.setItem("uw_preview_portrait_unlocked", iapState.unlocked ? "1" : "0"); } catch (e) {}
          updatePortraitLockUI();
        }
      });
    }
  }

  // ---- 原生相片導出（iOS Photos + Share Sheet） ----
  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onloadend = function () {
        var res = String(reader.result || "");
        var comma = res.indexOf(",");
        if (comma < 0) return reject(new Error("base64 轉換失敗"));
        resolve(res.slice(comma + 1));
      };
      reader.onerror = function () { reject(new Error("讀取相片數據失敗")); };
      reader.readAsDataURL(blob);
    });
  }

  function sanitizeFilename(fname) {
    var clean = String(fname || "underwater_restored.jpg").replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.jpe?g$/i, "");
    if (clean.length > 72) clean = clean.slice(0, 72);
    return "uw_" + Date.now() + "_" + (clean || "photo") + ".jpg";
  }

  async function deleteCacheFile(pathName) {
    if (!pathName || !plugins.Filesystem) return;
    try {
      await plugins.Filesystem.deleteFile({ path: pathName, directory: "CACHE" });
    } catch (e) {}
  }

  async function clearExportArtifact() {
    var oldName = exportArtifact.fileName;
    exportArtifact.uri = null;
    exportArtifact.exportId = 0;
    exportArtifact.fileName = null;
    if (oldName) {
      if (exportArtifact.sharing) {
        exportArtifact.pendingDelete = oldName;
      } else {
        await deleteCacheFile(oldName);
      }
    }
  }

  async function ensureAndroidAlbumId() {
    if (!isAndroid || !plugins.Media) return null;
    if (androidAlbumId) return androidAlbumId;
    var albumName = "AquaRestore";
    try {
      var res = await plugins.Media.getAlbums();
      var list = (res && Array.isArray(res.albums)) ? res.albums : [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].name === albumName && list[i].identifier) {
          androidAlbumId = list[i].identifier;
          return androidAlbumId;
        }
      }
      if (typeof plugins.Media.createAlbum === "function") {
        await plugins.Media.createAlbum({ name: albumName });
        var res2 = await plugins.Media.getAlbums();
        var list2 = (res2 && Array.isArray(res2.albums)) ? res2.albums : [];
        for (var j = 0; j < list2.length; j++) {
          if (list2[j] && list2[j].name === albumName && list2[j].identifier) {
            androidAlbumId = list2[j].identifier;
            return androidAlbumId;
          }
        }
      }
      if (typeof plugins.Media.getAlbumsPath === "function") {
        var p = await plugins.Media.getAlbumsPath();
        if (p && p.path) {
          androidAlbumId = p.path;
          return androidAlbumId;
        }
      }
    } catch (e) {}
    return null;
  }

  async function saveToDeviceGallery(uri) {
    if (isAndroid) {
      var aid = await ensureAndroidAlbumId();
      if (!aid) throw new Error("無法建立 Android 相簿資料夾");
      await plugins.Media.savePhoto({ path: uri, albumIdentifier: aid });
    } else {
      await plugins.Media.savePhoto({ path: uri });
    }
  }

  async function exportPhoto(blob, fname, exportId) {
    if (!isNative || !plugins.Filesystem) {
      return { saved: false, reason: "not_native" };
    }
    var eid = exportId || Date.now();
    await clearExportArtifact();

    var safeName = sanitizeFilename(fname);
    var base64 = await blobToBase64(blob);
    var written = await plugins.Filesystem.writeFile({
      path: safeName,
      data: base64,
      directory: "CACHE"
    });
    var uri = written && written.uri ? written.uri : null;
    if (!uri) {
      throw new Error("寫入暫存檔失敗");
    }
    exportArtifact.uri = uri;
    exportArtifact.fileName = safeName;
    exportArtifact.exportId = eid;

    if (plugins.Media && typeof plugins.Media.savePhoto === "function") {
      try {
        await saveToDeviceGallery(uri);
        haptic("success");
        return { saved: true, via: "photos", uri: uri, exportId: eid };
      } catch (mediaErr) {
        var msg = String((mediaErr && mediaErr.message) || mediaErr || "");
        haptic("warning");
        return { saved: false, via: "denied", uri: uri, exportId: eid, error: msg };
      }
    }
    return { saved: false, via: "no_plugin", uri: uri, exportId: eid };
  }

  async function retrySaveToPhotos(expectedExportId) {
    if (!isNative || !plugins.Media || typeof plugins.Media.savePhoto !== "function") {
      return { saved: false, via: "no_plugin" };
    }
    if (!exportArtifact.uri || !expectedExportId || exportArtifact.exportId !== expectedExportId) {
      return { saved: false, via: "stale" };
    }
    try {
      await saveToDeviceGallery(exportArtifact.uri);
      haptic("success");
      return { saved: true, via: "photos", uri: exportArtifact.uri, exportId: expectedExportId };
    } catch (err) {
      haptic("warning");
      return { saved: false, via: "denied", error: String((err && err.message) || err || "") };
    }
  }

  async function shareLastExport(fname, expectedExportId) {
    if (!isNative || !plugins.Share || typeof plugins.Share.share !== "function") return { opened: false, reason: "no_plugin" };
    if (exportArtifact.sharing || !exportArtifact.uri) return { opened: false, reason: "busy_or_empty" };
    if (expectedExportId && exportArtifact.exportId !== expectedExportId) return { opened: false, reason: "stale" };
    var uriToShare = exportArtifact.uri;
    exportArtifact.sharing = true;
    haptic("light");
    try {
      await plugins.Share.share({
        title: fname || "AquaRestore 水下還原相片",
        files: [uriToShare],
        dialogTitle: "分享還原相片"
      });
      return { opened: true };
    } catch (e) {
      return { opened: false, cancelled: true };
    } finally {
      exportArtifact.sharing = false;
      if (exportArtifact.pendingDelete) {
        var toDel = exportArtifact.pendingDelete;
        exportArtifact.pendingDelete = null;
        deleteCacheFile(toDel);
      }
    }
  }

  function setStatusBarTheme(isDark) {
    if (!isNative || !plugins.StatusBar) return;
    try {
      plugins.StatusBar.setStyle({ style: isDark ? "DARK" : "LIGHT" }).catch(function () {});
      plugins.StatusBar.setBackgroundColor({ color: isDark ? "#000000" : "#eef7f8" }).catch(function () {});
    } catch (e) {}
  }

  function initNativeChrome() {
    if (!isNative) return;
    document.documentElement.classList.add(isAndroid ? "android-native" : "ios-native");
    var isDark = true;
    try { if (localStorage.getItem("uw_theme") === "light") isDark = false; } catch (e) {}
    setStatusBarTheme(isDark);
    if (plugins.SplashScreen) {
      setTimeout(function () {
        try { plugins.SplashScreen.hide().catch(function () {}); } catch (e) {}
      }, 300);
    }
  }

  function bindUiEnhancements() {
    ["aiReoptBtn", "aiAutoBtn", "resetBtn", "skinBtn", "skinMaskBtn", "wbBtn", "newPhotoBtn"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener("click", function () { haptic("light"); });
    });
  }

  window.__UW_NATIVE__ = {
    isNative: isNative,
    isAndroid: isAndroid,
    haptic: haptic,
    setStatusBarTheme: setStatusBarTheme,
    exportPhoto: exportPhoto,
    retrySaveToPhotos: retrySaveToPhotos,
    shareLastExport: shareLastExport,
    clearExportArtifact: clearExportArtifact,
    isSharing: function () { return !!exportArtifact.sharing; },
    isPortraitUnlocked: function () { return !!iapState.unlocked; },
    openSupportModal: openSupportModal
  };

  function boot() {
    initNativeChrome();
    bindUiEnhancements();
    if (ENABLE_IAP_GATE) {
      bindPortraitGate();
      refreshEntitlement();
    } else {
      updatePortraitLockUI();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
