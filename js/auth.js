// 登入狀態。用單一變數表示,不用好幾個布林值拼(拼起來的組合大多不合法,容易出錯):
//   checking   打開頁面、有通行證,正在向後端確認
//   signed_out 沒有通行證(或已失效),顯示 Google 登入按鈕
//   signed_in  名單上的家人
//   refused    Google 登入成功,但不在名單上或已被移出
//
// 開頁面時只看 localStorage 裡的通行證,不請 Google 自動登入:Google 的「自動登入」會因為我們控制
// 不了的原因拒絕,登入狀態不能靠它。
import { ApiError, TOKEN_KEY, call, onRefused, setToken, token } from "./api.js";
import { CONFIG } from "./config.js";

const listeners = [];
export const auth = { state: "checking", me: null, message: "" };

function set(state, me = null, message = "") {
  auth.state = state;
  auth.me = me;
  auth.message = message;
  for (const fn of listeners) fn(auth);
}

export function onAuth(fn) {
  listeners.push(fn);
  fn(auth);
}

// 開著的頁面被後端拒絕:通行證失效(登出所有裝置、被移出、過期),或不再是家人、不再是管理員。
// 不能只顯示訊息,畫面上還留著家人的位置:離開「已登入」,頁面會重新打開,從 start() 重新確認。
const LOST_ACCESS = ["not_member", "removed", "not_admin"];
onRefused((e) => {
  if (auth.state === "signed_in" && (e.status === 401 || LOST_ACCESS.includes(e.code))) set("checking");
});

// 在別的分頁登出了,這一頁也不能留著家人的位置(key 是 null:整個儲存空間被清掉)。
addEventListener("storage", (e) => {
  if ((e.key === TOKEN_KEY || e.key === null) && !token() && auth.state !== "signed_out") set("signed_out");
});

// 伺服器正在喚醒或啟動(連不上、503)時不算登出:保持「確認中」,隔幾秒再問一次。
const RETRY_MS = 5000;

async function checkMe() {
  const asked = token();
  try {
    const data = await call("GET", "/api/v1/me");
    // 等回答的時候,在別的分頁登出或重新登入了:以現在存著的為準,不把換來的新通行證放回去。
    if (token() !== asked) return start();
    if (data.renewed) setToken(data.renewed.token);
    set("signed_in", { ...data.member, config: data.config });
  } catch (e) {
    const refused = e instanceof ApiError ? e.status : 0;
    if (refused === 401 || token() !== asked) return start();
    if (refused === 403) return set("refused", null, e.message);
    set("checking", null, e.message);
    setTimeout(start, RETRY_MS);
  }
}

async function onCredential(resp) {
  set("checking", null, "確認中…（伺服器可能正在喚醒，最多約一分鐘）");
  try {
    const data = await call("POST", "/api/v1/session", undefined, { bearer: resp.credential });
    setToken(data.token);
  } catch (e) {
    // 存著的通行證不動:這一頁打開之後,別的分頁可能已經登入了。
    return set(e.status === 403 ? "refused" : "signed_out", null, e.message);
  }
  await checkMe();
}

export function signOut() {
  setToken(null);
  set("signed_out");
}

// 登出這個帳號的所有裝置,包含這個瀏覽器。失敗時丟出例外,登入狀態不變;通行證已經無效(401)就等於登出了。
export async function signOutEverywhere() {
  try {
    await call("POST", "/api/v1/session/revoke-all");
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 401)) throw e;
  }
  signOut();
}

// Google 登入元件由這裡載入,不在 HTML 裡用 onload 這類屬性:內容安全政策不允許行內的 script。
export function renderSignInButton(container) {
  if (!CONFIG.googleClientId) {
    container.textContent = "還沒設定 Google 用戶端 ID（js/config.js）。";
    return;
  }
  const draw = () => {
    window.google.accounts.id.initialize({ client_id: CONFIG.googleClientId, callback: onCredential, auto_select: false });
    container.replaceChildren();
    window.google.accounts.id.renderButton(container, { type: "standard", shape: "pill", text: "signin_with", size: "large" });
  };
  if (window.google?.accounts?.id) return draw();
  const s = document.createElement("script");
  s.src = "https://accounts.google.com/gsi/client";
  s.async = true;
  s.onload = draw;
  s.onerror = () => { container.textContent = "無法載入 Google 登入元件，請重新整理。"; };
  document.head.appendChild(s);
}

export function start() {
  if (token()) checkMe();
  else set("signed_out");
}
