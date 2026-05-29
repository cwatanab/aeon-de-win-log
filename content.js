/**
 * AEON de WINE Log — AEON de WINE 用 拡張機能 (Content Script)
 *
 * 対象サイト: www.aeondewine.com
 *
 * 【機能】
 * - Like / Unlike ボタン: ワインの評価を記録（chrome.storage.local に保存）
 * - 一言メモ: + ボタンで開閉するメモ欄（自動保存）
 * - 購入済み表示: 購入履歴・注文確認ページからJANコードを自動収集し、
 *   過去に購入したワインに「✅購入済」バッジを表示
 * - 一覧 / 詳細ページ両対応
 *
 * 【データ保存先】
 * chrome.storage.local
 * - {URL}: "like" | "unlike"  (Like/Unlike状態)
 * - {URL}_memo: string        (メモ内容)
 * - purchased_jans: string[]  (購入済みJANコード一覧)
 */

// ---------------------------------------------------------------------------
// 定数
// ---------------------------------------------------------------------------

/** Like/Unlike の状態を表す値 */
const STATUS = Object.freeze({
  LIKE: "like",
  UNLIKE: "unlike",
});

/** 商品URLに含まれるパターン（このパターンにマッチするリンクだけを処理対象とする） */
const WINE_URL_PATTERN = "/shop/g/g";

/** 無視するリンクテキスト（商品名でないもの） */
const IGNORE_TEXT_PATTERNS = ["レビュー", "詳細"];

/** メモ用のストレージキー suffix */
const MEMO_KEY_SUFFIX = "_memo";

/**
 * URLからクエリパラメータとハッシュを除去して正規化する
 * @param {string} url - 元のURL
 * @returns {string} 正規化されたURL
 */
function getCleanUrl(url) {
  if (!url) return "";
  return url.split("?")[0].split("#")[0];
}

/** 購入済みJANコードのストレージキー */
const PURCHASED_JANS_KEY = "purchased_jans";

/**
 * ワインURLからJANコードを抽出する
 * URL例: https://www.aeondewine.com/shop/g/gA106-8032755133018/
 * @param {string} url - ワインのURL
 * @returns {string|null} JANコード、抽出できない場合はnull
 */
function extractJanFromUrl(url) {
  const m = url.match(/\/(?:g[A-Z]\d+-)?(\d{8,14})\/?$/);
  return m ? m[1] : null;
}

/** コンテナに付与するCSSクラス名 */
const CSS = Object.freeze({
  CONTAINER: "my-wine-liker-container",
  LIKE_BTN: "wine-btn like-btn",
  UNLIKE_BTN: "wine-btn unlike-btn",
  MEMO_WRAPPER: "wine-memo-wrapper",
  MEMO_TOGGLE: "wine-memo-toggle",
  MEMO_INPUT: "wine-memo-input",
  PURCHASED_BADGE: "wine-purchased-badge",
  LIKED_CONTAINER: "liked-wine-container",
  UNLIKED_CONTAINER: "unliked-wine-container",
});

// ---------------------------------------------------------------------------
// SVG アイコン
// ---------------------------------------------------------------------------
const SVG_ICONS = Object.freeze({
  LIKE: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>`,
  UNLIKE: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm12-13h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3"></path></svg>`,
  PLUS: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`,
  CHECK: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`
});

// ---------------------------------------------------------------------------
// Storage ユーティリティ
// ---------------------------------------------------------------------------

/**
 * chrome.storage.local から複数キーをまとめて取得する Promise ラッパー
 * @param {string[]} keys - 取得するキーの配列
 * @returns {Promise<Object>} キーと値のオブジェクト
 */
function storageGet(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (result) => {
      if (chrome.runtime.lastError) {
        console.error("Storage get error:", chrome.runtime.lastError);
      }
      resolve(result);
    });
  });
}

/**
 * chrome.storage.local にオブジェクトを保存する Promise ラッパー
 * @param {Object} data - 保存するキーと値のペア
 * @returns {Promise<void>}
 */
function storageSet(data) {
  return new Promise((resolve) => {
    chrome.storage.local.set(data, () => {
      if (chrome.runtime.lastError) {
        console.error("Storage set error:", chrome.runtime.lastError);
      }
      resolve();
    });
  });
}

// ---------------------------------------------------------------------------
// 購入履歴の収集
// 下記ページで自動実行:
//   - /shop/customer/historydetail.aspx  (購入履歴詳細)
//   - /shop/order/estimate.aspx          (注文確認画面)
// td.goods_ からJANコードを抽出し、purchased_jans に保存
// ---------------------------------------------------------------------------

/**
 * 購入済みJANコードのセットを取得する
 * @returns {Promise<Set<string>>} JANコードのSet
 */
async function getPurchasedJans() {
  const result = await storageGet([PURCHASED_JANS_KEY]);
  const jans = result[PURCHASED_JANS_KEY] || [];
  return new Set(jans);
}

/**
 * 購入済みJANコードを追加保存する
 * @param {string[]} newJans - 追加するJANコードの配列
 */
async function addPurchasedJans(newJans) {
  const existing = await getPurchasedJans();
  for (const jan of newJans) {
    existing.add(jan);
  }
  const data = {};
  data[PURCHASED_JANS_KEY] = Array.from(existing);
  await storageSet(data);
  console.log("Purchased JANs updated:", existing.size, "total");
}

/**
 * 購入履歴詳細ページからJANコードを収集する
 * テーブルの td.goods_ からJANコードを抽出
 */
function scrapeHistoryDetailPage() {
  const janCells = document.querySelectorAll("td.goods_");
  const jans = [];
  for (const cell of janCells) {
    const jan = cell.textContent.trim();
    // JANコードは8〜14桁の数字
    if (/^\d{8,14}$/.test(jan)) {
      jans.push(jan);
    }
  }
  return jans;
}

/**
 * 購入履歴の収集完了を通知するバナーを表示する
 * @param {number} count - 収集した件数
 */
function showCollectBanner(count) {
  const banner = document.createElement("div");
  banner.className = "wine-collect-banner";
  banner.innerHTML = `
    <span class="wine-collect-banner-icon">${SVG_ICONS.CHECK}</span>
    <span class="wine-collect-banner-text">AEON de WINE Log: ${count}件の購入履歴を記録しました</span>
  `;
  document.body.appendChild(banner);
  // 4秒後に自動で消える
  setTimeout(() => {
    if (banner.parentNode) banner.parentNode.removeChild(banner);
  }, 4000);
}

// ---------------------------------------------------------------------------
// 状態の保存・復元
// ---------------------------------------------------------------------------

/**
 * Like/Unlike の状態を保存し、UIを更新する
 * @param {string} wineId - ワインの識別子（商品URL）
 * @param {string} status - STATUS.LIKE または STATUS.UNLIKE
 * @param {HTMLElement} clickedBtn - クリックされたボタン要素
 * @param {HTMLElement} otherBtn - もう一方のボタン要素
 * @param {HTMLElement|null} parentContainer - 親コンテナ要素
 */
async function saveStatus(wineId, status, clickedBtn, otherBtn, parentContainer) {
  // トグル: 既にactiveなら解除、そうでなければセット
  clickedBtn.classList.toggle("active");
  otherBtn.classList.remove("active");

  const currentStatus = clickedBtn.classList.contains("active") ? status : null;
  const data = {};
  data[wineId] = currentStatus;

  await storageSet(data);
  console.log("Saved:", wineId, currentStatus);

  if (parentContainer) {
    parentContainer.classList.remove(CSS.UNLIKED_CONTAINER, CSS.LIKED_CONTAINER);

    if (currentStatus === STATUS.UNLIKE) {
      parentContainer.classList.add(CSS.UNLIKED_CONTAINER);
    } else if (currentStatus === STATUS.LIKE) {
      parentContainer.classList.add(CSS.LIKED_CONTAINER);
    }
  }
}

/**
 * 保存されたLike/Unlike状態・メモを読み取り、UIに反映する
 * @param {string} wineId - ワインの識別子
 * @param {string} memoKey - メモ用のストレージキー
 * @param {HTMLElement} likeBtn - Likeボタン要素
 * @param {HTMLElement} unlikeBtn - Unlikeボタン要素
 * @param {HTMLInputElement} memoInput - メモ入力欄
 * @param {HTMLElement} memoToggle - メモ開閉ボタン
 * @param {HTMLElement} memoWrapper - メモのラッパー要素
 * @param {HTMLElement|null} parentContainer - 親コンテナ要素
 */
async function restoreState(wineId, memoKey, likeBtn, unlikeBtn, memoInput, memoToggle, memoWrapper, parentContainer) {
  const result = await storageGet([wineId, memoKey]);

  // Like/Unlike の状態を復元
  if (result[wineId] === STATUS.LIKE) {
    likeBtn.classList.add("active");
    if (parentContainer) {
      parentContainer.classList.add(CSS.LIKED_CONTAINER);
    }
  }
  if (result[wineId] === STATUS.UNLIKE) {
    unlikeBtn.classList.add("active");
    if (parentContainer) {
      parentContainer.classList.add(CSS.UNLIKED_CONTAINER);
    }
  }

  // メモの内容を復元（メモがあれば自動展開して表示）
  if (result[memoKey]) {
    memoInput.value = result[memoKey];
    memoWrapper.classList.add("expanded");
    memoToggle.title = "メモを閉じる";
    memoToggle.classList.add("has-memo");
  }
}

// ---------------------------------------------------------------------------
// UI 構築
// ---------------------------------------------------------------------------

/**
 * 単一のワイン商品に対して Like/Unlike ボタンとメモ入力欄を構築し、DOMに挿入する
 * @param {string} wineId - ワインの識別子（URL）
 * @param {HTMLElement} referenceNode - この要素の直後にUIを挿入する
 * @param {HTMLElement} [parentContainer] - 状態スタイルを適用する親コンテナ（省略時は自動検出）
 */
function buildWineControls(wineId, referenceNode, parentContainer) {
  // --- コンテナ ---
  const container = document.createElement("div");
  container.className = CSS.CONTAINER;

  // --- Like ボタン ---
  const likeBtn = document.createElement("button");
  likeBtn.innerHTML = SVG_ICONS.LIKE;
  likeBtn.className = CSS.LIKE_BTN;
  likeBtn.title = "良いね";

  // --- Unlike ボタン ---
  const unlikeBtn = document.createElement("button");
  unlikeBtn.innerHTML = SVG_ICONS.UNLIKE;
  unlikeBtn.className = CSS.UNLIKE_BTN;
  unlikeBtn.title = "イマイチ";

  // --- メモ UI（トグルボタン + 入力欄） ---
  const memoWrapper = document.createElement("span");
  memoWrapper.className = CSS.MEMO_WRAPPER;

  const memoToggle = document.createElement("button");
  memoToggle.innerHTML = SVG_ICONS.PLUS;
  memoToggle.className = CSS.MEMO_TOGGLE;
  memoToggle.title = "メモを追加";

  const memoInput = document.createElement("input");
  memoInput.type = "text";
  memoInput.placeholder = "一言メモ...";
  memoInput.className = CSS.MEMO_INPUT;

  const memoKey = wineId + MEMO_KEY_SUFFIX;

  // --- 親コンテナの取得（スタイル適用先） ---
  if (!parentContainer) {
    parentContainer = referenceNode.closest(".list_container") || referenceNode.closest("li");
  }

  // --- 保存された状態を復元 ---
  restoreState(wineId, memoKey, likeBtn, unlikeBtn, memoInput, memoToggle, memoWrapper, parentContainer);

  // --- イベント: Like クリック ---
  likeBtn.addEventListener("click", (e) => {
    e.preventDefault();
    saveStatus(wineId, STATUS.LIKE, likeBtn, unlikeBtn, parentContainer);
  });

  // --- イベント: Unlike クリック ---
  unlikeBtn.addEventListener("click", (e) => {
    e.preventDefault();
    saveStatus(wineId, STATUS.UNLIKE, unlikeBtn, likeBtn, parentContainer);
  });

  // --- イベント: メモ開閉トグル ---
  memoToggle.addEventListener("click", (e) => {
    e.preventDefault();
    const expanded = memoWrapper.classList.toggle("expanded");
    memoToggle.title = expanded ? "メモを閉じる" : "メモを追加";
    if (expanded) {
      memoInput.focus();
    }
  });

  // --- イベント: メモの変更を自動保存 ---
  memoInput.addEventListener("change", () => {
    const data = {};
    data[memoKey] = memoInput.value;
    storageSet(data).then(() => {
      console.log("Memo saved:", memoKey, memoInput.value);
      if (memoInput.value) {
        memoToggle.classList.add("has-memo");
      } else {
        memoToggle.classList.remove("has-memo");
        memoWrapper.classList.remove("expanded");
        memoToggle.title = "メモを追加";
      }
    });
  });

  // --- イベント: メモ欄クリックでリンク遷移を防止 ---
  memoInput.addEventListener("click", (e) => {
    e.preventDefault();
  });

  // --- DOM に挿入 ---
  memoWrapper.appendChild(memoToggle);
  memoWrapper.appendChild(memoInput);
  container.appendChild(likeBtn);
  container.appendChild(unlikeBtn);
  container.appendChild(memoWrapper);
  referenceNode.parentNode.insertBefore(container, referenceNode.nextSibling);

  // --- 購入済みチェック ---
  const jan = extractJanFromUrl(wineId);
  if (jan) {
    getPurchasedJans().then((purchasedJans) => {
      if (purchasedJans.has(jan)) {
        const badge = document.createElement("span");
        badge.className = CSS.PURCHASED_BADGE;
        badge.innerHTML = `${SVG_ICONS.CHECK} 購入済`;
        badge.title = "過去に購入したワインです";
        container.appendChild(badge);
      }
    });
  }
}

// ---------------------------------------------------------------------------
// メイン処理
// ---------------------------------------------------------------------------

/** 二重初期化を防ぐフラグ */
let initialized = false;

/**
 * ページ内のワイン商品を検出し、各商品にLike/Unlikeボタンとメモ欄を追加する
 */
function initWineLiker() {
  if (initialized) return;
  initialized = true;

  const currentUrl = getCleanUrl(window.location.href);

  // 0. 購入履歴または注文確認ページならJANコードを収集
  if (
    currentUrl.includes("/shop/customer/historydetail.aspx") ||
    currentUrl.includes("/shop/order/estimate.aspx")
  ) {
    const jans = scrapeHistoryDetailPage();
    if (jans.length > 0) {
      addPurchasedJans(jans).then(() => {
        showCollectBanner(jans.length);
      });
    }
  }
  const allLinks = document.querySelectorAll("a");
  const processedUrls = new Set();

  // 1. ページ内のワイン商品リンクにボタンを追加（商品リスト内のリンクのみ対象）
  for (const link of allLinks) {
    if (!link.href || !link.href.includes(WINE_URL_PATTERN)) continue;

    // .list_container 内のリンクだけを対象とする（レビュー欄などは除外）
    if (!link.closest(".list_container")) continue;

    const wineId = getCleanUrl(link.href);
    const linkText = link.textContent.trim();

    // 商品名でないテキストはスキップ
    if (linkText === "" || IGNORE_TEXT_PATTERNS.some((p) => linkText.includes(p))) {
      continue;
    }

    // 現在のページ自体へのリンクはスキップ（詳細ページ対応で別途処理）
    if (wineId === currentUrl) continue;

    // 同一URLを重複処理しない
    if (processedUrls.has(wineId)) continue;
    processedUrls.add(wineId);

    buildWineControls(wineId, link);
  }

  // 2. 現在のページがワイン詳細ページなら、商品名の横にボタンを追加
  if (currentUrl.includes(WINE_URL_PATTERN)) {
    // 商品名の見出しを特定（h1/h2/h3 のうち、レビュー欄以外で最初に出てくるもの）
    const allHeadings = document.querySelectorAll("h1, h2, h3");
    let productHeading = null;
    for (const h of allHeadings) {
      // レビュー欄の中にある見出しはスキップ
      if (h.closest(".review, .review_section, [class*=\"review\"], #review")) continue;
      // 商品名らしいテキストを持つ見出しを採用
      const text = h.textContent.trim();
      if (text.length > 0 && !text.includes("レビュー")) {
        productHeading = h;
        break;
      }
    }

    if (productHeading && !processedUrls.has(currentUrl)) {
      processedUrls.add(currentUrl);
      const parentContainer = productHeading.closest("#sectionImg") || productHeading.parentElement;
      buildWineControls(currentUrl, productHeading, parentContainer);
    }
  }
}

// document_idle ではDOM構築済みのため、直接実行する
initWineLiker();
