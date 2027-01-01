// Asking the Decaid app to leave the skin or to show another one.
// The app only listens to a page whose last load began at the skin's own address. A page that was reached over
// port 3000, as Decaid's plugin pages send people back, is refused without any answer. Loading the page again from
// its own address puts that right, so a request nothing came of is made once more after such a reload.

const KEY = 'de1-glass-ask';
const WAIT_MS = 2500; // the app normally takes the page away well within this time
const FRESH_MS = 30_000;
const TEXT = {
  dashboard: { busy: 'Decaid 대시보드로 나가는 중…', failed: 'Decaid가 응답하지 않습니다. 화면 왼쪽 가장자리에서 오른쪽으로 밀면 대시보드로 나갈 수 있습니다.' },
  streamline: { busy: 'Streamline으로 바꾸는 중…', failed: 'Decaid가 응답하지 않습니다. 화면 왼쪽 가장자리에서 오른쪽으로 밀어 대시보드로 나간 뒤 Skins에서 Streamline을 골라 주세요.' },
};

export function createAppRequests({ app, inApp, storage, reload, say, later = (fn) => setTimeout(fn, WAIT_MS), now = Date.now }) {
  const call = (what) => {
    try { return (what === 'dashboard' ? app().exitToDashboard() : app().switchSkin('streamline.js')) !== false; } catch { return false; }
  };

  function ask(what, again = false) {
    if (!inApp() || !app()) return say('이 기능은 Decaid 앱 안에서만 됩니다.');
    say(TEXT[what].busy);
    const unanswered = () => {
      if (!again) {
        try { storage.setItem(KEY, JSON.stringify({ what, at: now() })); return reload(); } catch { /* cannot remember the request: say so below */ }
      }
      say(TEXT[what].failed);
    };
    if (call(what)) later(unanswered); else unanswered();
  }

  // After the reload: make the request the page was loaded again for.
  function resume() {
    let kept = null;
    try { kept = JSON.parse(storage.getItem(KEY)); storage.removeItem(KEY); } catch { /* nothing to go on with */ }
    if (kept && TEXT[kept.what] && now() - kept.at < FRESH_MS) ask(kept.what, true);
  }

  return { ask, resume };
}
