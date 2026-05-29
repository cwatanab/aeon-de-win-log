/**
 * AEON de WINE Log — 設定画面ロジック (options.js)
 */

// Mock chrome extension API for local preview & screenshots
if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
  window.chrome = {
    storage: {
      local: {
        get: (keys, callback) => {
          callback({
            "https://www.aeondewine.com/shop/g/gA106-8032755133018/": "like",
            "https://www.aeondewine.com/shop/g/gA106-8032755133019/": "like",
            "https://www.aeondewine.com/shop/g/gA106-8032755133020/": "unlike",
            "https://www.aeondewine.com/shop/g/gA106-8032755133021_memo": "フルーティーで飲みやすいボルドー赤ワイン。",
            "https://www.aeondewine.com/shop/g/gA106-8032755133022_memo": "少し渋みが強い。肉料理となら合うかも。",
            "purchased_jans": ["8032755133018", "8032755133019", "8032755133023", "8032755133024", "8032755133025"]
          });
        },
        set: (data, callback) => { if (callback) callback(); },
        clear: (callback) => { if (callback) callback(); }
      }
    }
  };
}

document.addEventListener("DOMContentLoaded", () => {
  // DOM要素の取得
  const countLike = document.getElementById("count-like");
  const countUnlike = document.getElementById("count-unlike");
  const countMemo = document.getElementById("count-memo");
  const countPurchased = document.getElementById("count-purchased");

  const btnExport = document.getElementById("btn-export");
  const fileImport = document.getElementById("file-import");
  const fileNameDisplay = document.getElementById("file-name-display");

  const btnClearInit = document.getElementById("btn-clear-init");
  const clearConfirmContainer = document.getElementById("clear-confirm-container");
  const btnClearConfirm = document.getElementById("btn-clear-confirm");
  const btnClearCancel = document.getElementById("btn-clear-cancel");

  const toastContainer = document.getElementById("toast-container");

  // SVGチェック＆警告アイコン (トースト用)
  const TOAST_SVGS = {
    SUCCESS: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`,
    ERROR: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`
  };

  // ---------------------------------------------------------------------------
  // トースト表示ユーティリティ
  // ---------------------------------------------------------------------------
  function showToast(message, type = "success") {
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    const icon = type === "success" ? TOAST_SVGS.SUCCESS : TOAST_SVGS.ERROR;
    
    toast.innerHTML = `
      <span class="toast-icon">${icon}</span>
      <span class="toast-text">${message}</span>
    `;

    toastContainer.appendChild(toast);

    // 3秒後にDOMから自動削除（フェードアウトアニメーションの時間を含む）
    setTimeout(() => {
      if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
    }, 3000);
  }

  // ---------------------------------------------------------------------------
  // 統計データの更新
  // ---------------------------------------------------------------------------
  function updateStats() {
    chrome.storage.local.get(null, (data) => {
      let likeCount = 0;
      let unlikeCount = 0;
      let memoCount = 0;
      let purchasedCount = 0;

      for (const [key, value] of Object.entries(data)) {
        if (key === "purchased_jans") {
          purchasedCount = Array.isArray(value) ? value.length : 0;
        } else if (key.endsWith("_memo")) {
          if (typeof value === "string" && value.trim().length > 0) {
            memoCount++;
          }
        } else if (value === "like") {
          likeCount++;
        } else if (value === "unlike") {
          unlikeCount++;
        }
      }

      countLike.textContent = likeCount;
      countUnlike.textContent = unlikeCount;
      countMemo.textContent = memoCount;
      countPurchased.textContent = purchasedCount;
    });
  }

  // 初期読み込み
  updateStats();

  // ---------------------------------------------------------------------------
  // エクスポート (エクスポート実行ボタン)
  // ---------------------------------------------------------------------------
  btnExport.addEventListener("click", () => {
    chrome.storage.local.get(null, (data) => {
      try {
        const jsonString = JSON.stringify(data, null, 2);
        const blob = new Blob([jsonString], { type: "application/json" });
        const url = URL.createObjectURL(blob);

        const date = new Date().toISOString().split("T")[0];
        const filename = `aeon-de-wine-log-backup_${date}.json`;

        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        
        // クリーンアップ
        setTimeout(() => {
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        }, 100);

        showToast("バックアップファイルを出力しました！", "success");
      } catch (err) {
        showToast("エクスポート中にエラーが発生しました", "error");
        console.error("Export error:", err);
      }
    });
  });

  // ---------------------------------------------------------------------------
  // インポート (ファイル選択イベント)
  // ---------------------------------------------------------------------------
  fileImport.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) {
      fileNameDisplay.textContent = "選択されていません";
      return;
    }

    fileNameDisplay.textContent = file.name;

    const reader = new FileReader();
    reader.onload = (event) => {
      chrome.storage.local.get(null, (currentData) => {
        try {
          const imported = JSON.parse(event.target.result);
          if (!imported || typeof imported !== "object" || Array.isArray(imported)) {
            throw new Error("ファイルの内容が正しい形式ではありません。");
          }

          // データマージロジック
          const merged = { ...currentData };
          for (const [key, value] of Object.entries(imported)) {
            if (key === "purchased_jans") {
              const currentJans = Array.isArray(currentData.purchased_jans) ? currentData.purchased_jans : [];
              const importedJans = Array.isArray(value) ? value : [];
              merged.purchased_jans = Array.from(new Set([...currentJans, ...importedJans]));
            } else {
              merged[key] = value;
            }
          }

          // マージされたデータを保存
          chrome.storage.local.set(merged, () => {
            showToast("データを正常にインポートしました！", "success");
            updateStats();
            // 入力のリセット
            fileImport.value = "";
            fileNameDisplay.textContent = "選択されていません";
          });
        } catch (err) {
          showToast("インポートに失敗しました。正しいJSONファイルかご確認ください。", "error");
          console.error("Import error:", err);
          fileImport.value = "";
          fileNameDisplay.textContent = "選択されていません";
        }
      });
    };
    reader.readAsText(file);
  });

  // ---------------------------------------------------------------------------
  // 全データ消去 (ダブル確認フロー)
  // ---------------------------------------------------------------------------
  btnClearInit.addEventListener("click", () => {
    btnClearInit.style.display = "none";
    clearConfirmContainer.classList.add("active");
  });

  btnClearCancel.addEventListener("click", () => {
    clearConfirmContainer.classList.remove("active");
    btnClearInit.style.display = "inline-flex";
  });

  btnClearConfirm.addEventListener("click", () => {
    chrome.storage.local.clear(() => {
      showToast("すべてのデータを完全に消去しました", "success");
      updateStats();
      clearConfirmContainer.classList.remove("active");
      btnClearInit.style.display = "inline-flex";
    });
  });
});
