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
 * - 動的に追加された商品にも対応（MutationObserver による再走査）
 * - 別タブ・別ページでの変更を即時反映（chrome.storage.onChanged）
 *
 * 【データ保存仕様】
 * chrome.storage.local
 * - {URL}: "like" | "unlike"  (Like/Unlike状態。解除時はキーごと削除)
 * - {URL}_memo: string        (メモ内容。空にするとキーごと削除)
 * - purchased_jans: string[]  (購入済みJANコード一覧)
 *
 * ※ 既存ユーザーのデータと互換を保つため、キー形式（商品ページの絶対URL）は変更しないこと。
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

/** 購入済みJANコードのストレージキー */
const PURCHASED_JANS_KEY = "purchased_jans";

/** JANコードを自動収集するページのパス（小文字で比較） */
const HISTORY_PAGE_PATHS = [
  "/shop/customer/historydetail.aspx", // 購入履歴詳細
  "/shop/order/estimate.aspx",         // 注文確認画面
];

/** DOM変化後に再走査するまでのデバウンス時間（ミリ秒） */
const RESCAN_DEBOUNCE_MS = 300;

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
// 汎用ユーティリティ
// ---------------------------------------------------------------------------

/**
 * URLからクエリパラメータとハッシュを除去して正規化する
 * @param {string} url - 元のURL
 * @returns {string} 正規化されたURL
 */
function getCleanUrl(url) {
  if (!url) return "";
  return url.split("?")[0].split("#")[0];
}

/**
 * ワインURLからJANコードを抽出する
 * URL例: https://www.aeondewine.com/shop/g/gA106-8032755133018/
 *        https://www.aeondewine.com/shop/g/g4901234567890/
 * @param {string} url - ワインのURL
 * @returns {string|null} JANコード、抽出できない場合はnull
 */
function extractJanFromUrl(url) {
  const m = url.match(/\/g(?:[A-Z0-9]+-)?(\d{8,14})\/?$/i);
  return m ? m[1] : null;
}

/**
 * 連続呼び出しをまとめるデバウンス
 * @param {Function} fn - 実行する関数
 * @param {number} ms - 待機時間（ミリ秒）
 * @returns {Function} デバウンスされた関数
 */
function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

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
        console.error("AEON de WINE Log: storage get error:", chrome.runtime.lastError);
      }
      resolve(result || {});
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
        console.error("AEON de WINE Log: storage set error:", chrome.runtime.lastError);
      }
      resolve();
    });
  });
}

/**
 * chrome.storage.local からキーを削除する Promise ラッパー
 * @param {string|string[]} keys - 削除するキー
 * @returns {Promise<void>}
 */
function storageRemove(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.remove(keys, () => {
      if (chrome.runtime.lastError) {
        console.error("AEON de WINE Log: storage remove error:", chrome.runtime.lastError);
      }
      resolve();
    });
  });
}

// ---------------------------------------------------------------------------
// 購入履歴の収集
// HISTORY_PAGE_PATHS のページで自動実行し、td.goods_ からJANコードを抽出して
// purchased_jans に保存する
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
 * 購入済みJANコードを追加保存する（既存分と重複しないものだけ追加）
 * @param {string[]} newJans - 追加するJANコードの配列
 * @returns {Promise<{added: number, total: number}>} 新規追加件数と累計件数
 */
async function addPurchasedJans(newJans) {
  const existing = await getPurchasedJans();
  const before = existing.size;
  for (const jan of newJans) {
    existing.add(jan);
  }
  const added = existing.size - before;
  if (added > 0) {
    await storageSet({ [PURCHASED_JANS_KEY]: Array.from(existing) });
  }
  return { added, total: existing.size };
}

/**
 * 購入履歴詳細ページからJANコードを収集する
 * テーブルの td.goods_ からJANコードを抽出
 * @returns {string[]} JANコードの配列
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
 * @param {number} added - 新規に記録した件数
 * @param {number} total - 累計件数
 */
function showCollectBanner(added, total) {
  const banner = document.createElement("div");
  banner.className = "wine-collect-banner";
  banner.setAttribute("role", "status");

  const icon = document.createElement("span");
  icon.className = "wine-collect-banner-icon";
  icon.innerHTML = SVG_ICONS.CHECK;

  const text = document.createElement("span");
  text.className = "wine-collect-banner-text";
  text.textContent = `AEON de WINE Log: 新たに${added}件の購入履歴を記録しました（累計${total}件）`;

  banner.append(icon, text);
  document.body.appendChild(banner);
  // 4秒後に自動で消える
  setTimeout(() => banner.remove(), 4000);
}

/**
 * 購入履歴・注文確認ページならJANコードを収集する（ページ読み込み時に1回だけ）
 */
function collectPurchaseHistory() {
  const path = window.location.pathname.toLowerCase();
  if (!HISTORY_PAGE_PATHS.includes(path)) return;

  const jans = scrapeHistoryDetailPage();
  if (jans.length === 0) return;

  addPurchasedJans(jans).then(({ added, total }) => {
    // 新規に取得できたJANがあるときだけ通知（再訪問時のノイズを防ぐ）
    if (added > 0) {
      showCollectBanner(added, total);
    }
  });
}

// ---------------------------------------------------------------------------
// UI 状態の適用
// ---------------------------------------------------------------------------

/**
 * 構築済みコントロールのレジストリ: 商品URL → UI要素一式
 * DOMが差し替えられた場合は isConnected が false になるため再構築できる
 * @type {Map<string, Object>}
 */
const wineControls = new Map();

/**
 * Like/Unlike の状態をUIに反映する（保存はしない）
 * @param {Object} controls - buildWineControls が生成したUI要素一式
 * @param {string|null} status - STATUS.LIKE / STATUS.UNLIKE / null（未評価）
 */
function applyStatusUI(controls, status) {
  const { likeBtn, unlikeBtn, parentContainer } = controls;
  const liked = status === STATUS.LIKE;
  const unliked = status === STATUS.UNLIKE;

  likeBtn.classList.toggle("active", liked);
  unlikeBtn.classList.toggle("active", unliked);
  likeBtn.setAttribute("aria-pressed", String(liked));
  unlikeBtn.setAttribute("aria-pressed", String(unliked));

  if (parentContainer) {
    parentContainer.classList.toggle(CSS.LIKED_CONTAINER, liked);
    parentContainer.classList.toggle(CSS.UNLIKED_CONTAINER, unliked);
  }
}

/**
 * メモ欄の開閉状態を切り替える
 * @param {Object} controls - UI要素一式
 * @param {boolean} expanded - 開くなら true
 */
function setMemoExpanded(controls, expanded) {
  const { memoWrapper, memoToggle } = controls;
  memoWrapper.classList.toggle("expanded", expanded);
  memoToggle.title = expanded ? "メモを閉じる" : "メモを追加";
  memoToggle.setAttribute("aria-expanded", String(expanded));
}

/**
 * メモの内容をUIに反映する（保存はしない）
 * 入力中（フォーカス中）の欄は上書きしない
 * @param {Object} controls - UI要素一式
 * @param {string} memo - メモ内容
 */
function applyMemoUI(controls, memo) {
  const { memoInput, memoToggle } = controls;
  const hasMemo = typeof memo === "string" && memo.trim() !== "";

  memoToggle.classList.toggle("has-memo", hasMemo);

  if (document.activeElement !== memoInput) {
    memoInput.value = hasMemo ? memo : "";
    setMemoExpanded(controls, hasMemo);
  }
}

/**
 * Like/Unlike をトグルして保存し、UIを更新する
 * @param {Object} controls - UI要素一式
 * @param {string} status - クリックされた側の STATUS.LIKE / STATUS.UNLIKE
 */
async function saveStatus(controls, status) {
  const clickedBtn = status === STATUS.LIKE ? controls.likeBtn : controls.unlikeBtn;
  // 既にactiveなら解除、そうでなければセット
  const next = clickedBtn.classList.contains("active") ? null : status;

  applyStatusUI(controls, next);

  if (next) {
    await storageSet({ [controls.wineId]: next });
  } else {
    // 解除時はキーを残さない（ストレージにゴミを溜めない）
    await storageRemove(controls.wineId);
  }
}

/**
 * 保存されたLike/Unlike状態・メモを読み取り、UIに反映する
 * @param {Object} controls - UI要素一式
 */
async function restoreState(controls) {
  const result = await storageGet([controls.wineId, controls.memoKey]);
  applyStatusUI(controls, result[controls.wineId] || null);
  applyMemoUI(controls, result[controls.memoKey] || "");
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
  likeBtn.type = "button"; // サイト側フォーム（ASP.NET）の送信を防ぐ
  likeBtn.innerHTML = SVG_ICONS.LIKE;
  likeBtn.className = CSS.LIKE_BTN;
  likeBtn.title = "良いね";
  likeBtn.setAttribute("aria-label", "良いね");

  // --- Unlike ボタン ---
  const unlikeBtn = document.createElement("button");
  unlikeBtn.type = "button";
  unlikeBtn.innerHTML = SVG_ICONS.UNLIKE;
  unlikeBtn.className = CSS.UNLIKE_BTN;
  unlikeBtn.title = "イマイチ";
  unlikeBtn.setAttribute("aria-label", "イマイチ");

  // --- メモ UI（トグルボタン + 入力欄） ---
  const memoWrapper = document.createElement("span");
  memoWrapper.className = CSS.MEMO_WRAPPER;

  const memoToggle = document.createElement("button");
  memoToggle.type = "button";
  memoToggle.innerHTML = SVG_ICONS.PLUS;
  memoToggle.className = CSS.MEMO_TOGGLE;
  memoToggle.title = "メモを追加";
  memoToggle.setAttribute("aria-label", "一言メモ");
  memoToggle.setAttribute("aria-expanded", "false");

  const memoInput = document.createElement("input");
  memoInput.type = "text";
  memoInput.placeholder = "一言メモ...";
  memoInput.className = CSS.MEMO_INPUT;
  memoInput.setAttribute("aria-label", "一言メモ");

  const memoKey = wineId + MEMO_KEY_SUFFIX;

  // --- 親コンテナの取得（スタイル適用先） ---
  if (!parentContainer) {
    parentContainer = referenceNode.closest(".list_container") || referenceNode.closest("li");
  }

  const controls = {
    wineId,
    memoKey,
    container,
    likeBtn,
    unlikeBtn,
    memoWrapper,
    memoToggle,
    memoInput,
    parentContainer,
  };

  // --- イベント: コンテナ内のクリックを親に伝播させない ---
  // 商品カード全体がリンクになっているレイアウトでも、評価操作でページ遷移
  // やサイト側フォームの送信が起きないよう、ここで一括して抑止する
  container.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  // --- イベント: Like / Unlike クリック ---
  likeBtn.addEventListener("click", () => saveStatus(controls, STATUS.LIKE));
  unlikeBtn.addEventListener("click", () => saveStatus(controls, STATUS.UNLIKE));

  // --- イベント: メモ開閉トグル ---
  memoToggle.addEventListener("click", () => {
    const expanded = !memoWrapper.classList.contains("expanded");
    setMemoExpanded(controls, expanded);
    if (expanded) {
      memoInput.focus();
    }
  });

  // --- イベント: メモの変更を自動保存（フォーカスアウト時） ---
  memoInput.addEventListener("change", async () => {
    const value = memoInput.value.trim();
    memoInput.value = value;
    memoToggle.classList.toggle("has-memo", value !== "");
    if (value) {
      await storageSet({ [memoKey]: value });
    } else {
      // 空にしたらキーごと削除して閉じる
      setMemoExpanded(controls, false);
      await storageRemove(memoKey);
    }
  });

  // --- イベント: Enterキーで確定（サイト側フォームの送信＝ページ再読込を防ぐ） ---
  memoInput.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      memoInput.blur(); // blur で change が発火して保存される
    }
  });

  // --- DOM に挿入 ---
  // 走査開始後にAJAX等で参照ノードがDOMから外れていた場合は何もしない
  if (!referenceNode.parentNode) return;

  memoWrapper.appendChild(memoToggle);
  memoWrapper.appendChild(memoInput);
  container.appendChild(likeBtn);
  container.appendChild(unlikeBtn);
  container.appendChild(memoWrapper);
  referenceNode.parentNode.insertBefore(container, referenceNode.nextSibling);

  wineControls.set(wineId, controls);

  // --- 保存された状態を復元 ---
  restoreState(controls);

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
// ページ走査
// ---------------------------------------------------------------------------

/**
 * 指定URLのコントロールが既にページ上に存在するか
 * （DOMがAJAX等で差し替えられた場合は false を返し、再構築を許可する）
 * @param {string} wineId - ワインの識別子（URL）
 * @returns {boolean}
 */
function hasLiveControls(wineId) {
  const controls = wineControls.get(wineId);
  return Boolean(controls && controls.container.isConnected);
}

/**
 * 商品詳細ページの商品名見出しを特定する
 * @returns {HTMLElement|null}
 */
function findProductHeading() {
  // 商品エリア（#sectionImg）内の見出しを最優先で採用
  const inSection = document.querySelector("#sectionImg h1, #sectionImg h2, #sectionImg h3");
  if (inSection) return inSection;

  // フォールバック: レビュー欄以外で最初に出てくる見出し
  for (const h of document.querySelectorAll("h1, h2, h3")) {
    if (h.closest('.review, .review_section, [class*="review"], #review')) continue;
    const text = h.textContent.trim();
    if (text !== "" && !text.includes("レビュー")) {
      return h;
    }
  }
  return null;
}

/**
 * ページ内のワイン商品を検出し、各商品にLike/Unlikeボタンとメモ欄を追加する
 * 何度呼んでも安全（構築済みの商品はスキップ）
 */
function processPage() {
  const currentUrl = getCleanUrl(window.location.href);

  // 1. ページ内のワイン商品リンクにボタンを追加（商品リスト内のリンクのみ対象）
  for (const link of document.querySelectorAll(`a[href*="${WINE_URL_PATTERN}"]`)) {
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

    // 構築済みならスキップ
    if (hasLiveControls(wineId)) continue;

    buildWineControls(wineId, link);
  }

  // 2. 現在のページがワイン詳細ページなら、商品名の横にボタンを追加
  if (currentUrl.includes(WINE_URL_PATTERN) && !hasLiveControls(currentUrl)) {
    const productHeading = findProductHeading();
    if (productHeading) {
      const parentContainer = productHeading.closest("#sectionImg") || productHeading.parentElement;
      buildWineControls(currentUrl, productHeading, parentContainer);
    }
  }
}

// ---------------------------------------------------------------------------
// ストレージ変更の同期
// 別タブ（詳細ページで評価→一覧タブに戻る等）や設定画面での変更を即時反映する
// ---------------------------------------------------------------------------
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;

  for (const [key, change] of Object.entries(changes)) {
    if (key === PURCHASED_JANS_KEY) continue;

    if (key.endsWith(MEMO_KEY_SUFFIX)) {
      const controls = wineControls.get(key.slice(0, -MEMO_KEY_SUFFIX.length));
      if (controls) applyMemoUI(controls, change.newValue || "");
    } else {
      const controls = wineControls.get(key);
      if (controls) applyStatusUI(controls, change.newValue || null);
    }
  }
});

// ---------------------------------------------------------------------------
// 初期化（document_idle で実行されるため、DOMは構築済み）
// ---------------------------------------------------------------------------
collectPurchaseHistory();
processPage();

// ページネーションやAJAXで後から追加された商品にも対応する
new MutationObserver(debounce(processPage, RESCAN_DEBOUNCE_MS))
  .observe(document.body, { childList: true, subtree: true });
