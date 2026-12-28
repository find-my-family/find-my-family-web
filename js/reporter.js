// 網頁開著時也回報自己的位置(規則與 App 相同,門檻由伺服器下發):
// 移動超過 report_distance_m 才送一個點;靜止時每 heartbeat_minutes 分鐘送一次心跳。
// 這個人的手機最近有回報時,伺服器會忽略網頁的點(筆電的定位常常只靠 Wi-Fi,不準);手機安靜下來之後,
// 伺服器在心跳的回答裡請網頁再送一次(send_location),停在原地的電腦才接得上。
import { call } from "./api.js";
import { distanceM } from "./geo.js";

const RETRY_MS = 60000;

export function startReporting(config, onStatus) {
  if (!("geolocation" in navigator)) {
    onStatus("這個瀏覽器不支援定位，網頁不會回報你的位置。");
    return;
  }
  let newest = null;   // 最近一次定位;還沒有,或不允許定位時是 null
  let tried = null;    // 最近一次送出去的位置,不管有沒有被收下:離它夠遠才再送
  let sending = false;
  let retry = null;

  async function send() {
    if (sending || !newest) return;
    clearTimeout(retry);
    sending = true;
    tried = newest;
    try {
      const r = await call("POST", "/api/v1/locations", { source: "web", points: [tried] }, { timeoutMs: 30000 });
      if (r.ignored) onStatus("你的手機正在回報位置，網頁的位置不採用。");
      else if (r.rejected) {
        // 剛打開時常常先拿到很粗略的位置,準確的那一個離它太遠,會先被當成定位錯誤;過一下再送就會收下。
        onStatus("位置沒有被收下：這台電腦的時間不對，或定位一下子跳得太遠。等一下會再試。");
        retry = setTimeout(sendAgain, RETRY_MS);
      } else onStatus("正在分享你的位置（網頁開著時）。");
    } catch (e) {
      onStatus("位置送不出去：" + e.message);
      retry = setTimeout(send, RETRY_MS);
    } finally {
      sending = false;
    }
    if (movedSince(tried)) send(); // 送的時候又移動了
  }

  // 瀏覽器只在位置變了才通知,所以最近一次定位就是現在的位置。
  function sendAgain() {
    if (newest) newest = { ...newest, recorded_at_ms: Date.now() };
    return send();
  }

  function movedSince(p) {
    return newest !== null && distanceM(p, newest) >= config.report_distance_m;
  }

  navigator.geolocation.watchPosition((pos) => {
    newest = {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy_m: Math.min(pos.coords.accuracy, 5000),
      recorded_at_ms: Math.round(pos.timestamp),
    };
    if (!tried || movedSince(tried)) send();
  }, (err) => {
    const denied = err.code === err.PERMISSION_DENIED;
    if (denied) newest = null;
    onStatus(denied
      ? "你沒有允許這個網頁取得位置，所以不會回報你的位置（看地圖不受影響）。"
      : "暫時取得不到你的位置。");
  }, { enableHighAccuracy: true, maximumAge: 30000, timeout: 60000 });

  setInterval(async () => {
    // 不知道自己在哪裡的網頁不送心跳:家人會以為他的手機還連得上。
    if (document.visibilityState !== "visible" || !newest) return;
    try {
      const r = await call("POST", "/api/v1/heartbeat", { source: "web" }, { timeoutMs: 30000 });
      if (r.send_location) sendAgain();
    } catch (e) { /* 下一次再送 */ }
  }, config.heartbeat_minutes * 60000);
}
