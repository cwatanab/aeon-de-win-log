/**
 * AEON de WINE Log — Service Worker (background.js)
 *
 * ツールバーアイコンのクリックで設定画面（データ管理）を開く。
 */

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});
