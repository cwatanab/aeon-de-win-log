/**
 * AEON de WINE Log — 設定画面ロジック (options.js)
 *
 * 統計表示・エクスポート・インポート・全データ消去を担当する。
 * データ仕様は content.js のヘッダーコメントを参照。
 */

document.addEventListener("DOMContentLoaded", () => {
  // 拡張機能コンテキスト外（file:// での直接プレビュー等）では初期化しない
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
    console.warn("AEON de WINE Log: chrome.storage が利用できないため、設定画面を初期化できません。");
    return;
  }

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

  // 定数（content.js のデータ仕様と一致させること）
  const PURCHASED_JANS_KEY = "purchased_jans";
  const MEMO_KEY_SUFFIX = "_memo";
  const VALID_STATUSES = new Set(["like", "unlike"]);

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
    toast.setAttribute("role", "status");

    const icon = document.createElement("span");
    icon.className = "toast-icon";
    icon.innerHTML = type === "success" ? TOAST_SVGS.SUCCESS : TOAST_SVGS.ERROR;

    const text = document.createElement("span");
    text.className = "toast-text";
    text.textContent = message;

    toast.append(icon, text);
    toastContainer.appendChild(toast);

    // フェードアウトアニメーション（〜3.0秒）の完了後にDOMから削除
    setTimeout(() => toast.remove(), 3100);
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
        if (key === PURCHASED_JANS_KEY) {
          purchasedCount = Array.isArray(value) ? value.length : 0;
        } else if (key.endsWith(MEMO_KEY_SUFFIX)) {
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

  // 設定画面を開いたままサイト側で評価しても統計が追従するようにする
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local") updateStats();
  });

  // ---------------------------------------------------------------------------
  // エクスポート (エクスポート実行ボタン)
  // ---------------------------------------------------------------------------
  btnExport.addEventListener("click", () => {
    chrome.storage.local.get(null, (data) => {
      try {
        const jsonString = JSON.stringify(data, null, 2);
        const blob = new Blob([jsonString], { type: "application/json" });
        const url = URL.createObjectURL(blob);

        // ローカルタイムゾーンの日付（toISOStringはUTCのため日本では日付がずれる）
        const d = new Date();
        const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        const filename = `aeon-de-wine-log-backup_${date}.json`;

        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();

        // クリーンアップ
        setTimeout(() => {
          a.remove();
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

  /**
   * インポートされたJSONからデータ仕様に合致するエントリだけを抽出する
   * @param {Object} imported - パース済みのインポートデータ
   * @returns {{statuses: Object, memos: Object, jans: string[], skipped: number}}
   */
  function sanitizeImport(imported) {
    const statuses = {};
    const memos = {};
    let jans = [];
    let skipped = 0;

    for (const [key, value] of Object.entries(imported)) {
      if (key === PURCHASED_JANS_KEY) {
        jans = Array.isArray(value)
          ? value.filter((v) => typeof v === "string" && /^\d{8,14}$/.test(v))
          : [];
      } else if (key.endsWith(MEMO_KEY_SUFFIX)) {
        if (typeof value === "string" && value.trim() !== "") {
          memos[key] = value;
        } else {
          skipped++;
        }
      } else if (VALID_STATUSES.has(value)) {
        statuses[key] = value;
      } else {
        // 仕様外の値（旧バージョンのnull等）は取り込まない
        skipped++;
      }
    }
    return { statuses, memos, jans, skipped };
  }

  function resetFileInput() {
    fileImport.value = "";
    fileNameDisplay.textContent = "選択されていません";
  }

  fileImport.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) {
      resetFileInput();
      return;
    }

    fileNameDisplay.textContent = file.name;

    const reader = new FileReader();
    reader.onerror = () => {
      showToast("ファイルの読み込みに失敗しました", "error");
      resetFileInput();
    };
    reader.onload = (event) => {
      try {
        const imported = JSON.parse(event.target.result);
        if (!imported || typeof imported !== "object" || Array.isArray(imported)) {
          throw new Error("ファイルの内容が正しい形式ではありません。");
        }

        const { statuses, memos, jans, skipped } = sanitizeImport(imported);
        const statusCount = Object.keys(statuses).length;
        const memoCount = Object.keys(memos).length;

        if (statusCount === 0 && memoCount === 0 && jans.length === 0) {
          showToast("インポートできるデータが見つかりませんでした", "error");
          resetFileInput();
          return;
        }
        if (skipped > 0) {
          console.warn(`AEON de WINE Log: 仕様外のエントリ ${skipped}件 をスキップしました。`);
        }

        // 購入履歴は既存分と結合し、評価・メモはインポート側で上書きマージ
        chrome.storage.local.get(PURCHASED_JANS_KEY, (current) => {
          const currentJans = Array.isArray(current[PURCHASED_JANS_KEY]) ? current[PURCHASED_JANS_KEY] : [];
          const payload = { ...statuses, ...memos };
          const mergedJans = Array.from(new Set([...currentJans, ...jans]));
          if (mergedJans.length > 0) {
            payload[PURCHASED_JANS_KEY] = mergedJans;
          }

          chrome.storage.local.set(payload, () => {
            showToast(`インポートしました（評価${statusCount}件・メモ${memoCount}件・購入履歴${jans.length}件）`, "success");
            updateStats();
            resetFileInput();
          });
        });
      } catch (err) {
        showToast("インポートに失敗しました。正しいJSONファイルかご確認ください。", "error");
        console.error("Import error:", err);
        resetFileInput();
      }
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
