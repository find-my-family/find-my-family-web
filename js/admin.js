// 後台(只有管理員):家人名單、移出成員的資料、操作紀錄與登入紀錄。
// 這一頁的限制只是畫面;真正擋人的是後端每一支管理員 API 的權限檢查。
import { call } from "./api.js";
import { signOut } from "./auth.js";
import { dateTimeText, el, mountShell } from "./shell.js";

const $ = (id) => document.getElementById(id);

const ANDROID = "android";
const LOGIN_RESULTS = { ok: "成功", not_member: "不在名單", removed: "已移出", account_mismatch: "Google 帳號不符" };
const ACTIONS = {
  add_member: "新增家人", update_member: "修改家人", delete_locations: "刪除位置資料",
  revoke_member_passes: "登出所有裝置", export_locations: "下載位置資料", list_members: "查看名單", audit_page: "查看操作紀錄", login_page: "查看登入紀錄",
  update_app_version: "設定 App 版本", list_app_versions: "查看 App 版本",
};
const AUDIT_PAGE = 50; // 後端一次最多回幾筆操作紀錄

// 操作紀錄的對象多半是 email;還沒查到是誰就被拒絕的請求,記的是網址裡的編號或平台。
function targetText(target) {
  const member = /^member_id=(\d+)$/.exec(target);
  if (member) return `家人（編號 ${member[1]}）`;
  return target.replace(/^platform=/, "") === ANDROID ? "Android" : target;
}

// 名單上還沒存的修改:家人的編號 → { 欄位: { value 改成的內容, was 開始改的時候存著的內容 } }。
// 儲存別列之後名單會重畫,這裡記著的要放回去;was 一起送給後端,別人這段時間改過同一個欄位的話就不蓋掉。
const unsaved = new Map();

function editable(m, key) {
  const mine = unsaved.get(m.id) || {};
  return {
    value: key in mine ? mine[key].value : m[key],
    change(value) {
      const edits = unsaved.get(m.id) || {};
      const was = edits[key]?.was ?? m[key];
      if (value === was) delete edits[key];
      else edits[key] = { value, was };
      if (Object.keys(edits).length) unsaved.set(m.id, edits);
      else unsaved.delete(m.id);
    },
  };
}

// 版本 a(x.y.z)是不是比 b 新。不是這個寫法的都不算,後端會拒絕。
function newerVersion(a, b) {
  const [x, y] = [a, b].map((v) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split(".").map(Number) : null));
  const at = x && y ? x.findIndex((n, i) => n !== y[i]) : -1;
  return at >= 0 && x[at] > y[at];
}

function flash(text, isError = false) {
  const box = $("flash");
  box.textContent = text;
  box.className = "flash" + (isError ? " error" : "");
  box.hidden = !text;
}

async function guarded(fn) {
  try {
    await fn();
  } catch (e) {
    flash(e.message, true);
  }
}

function download(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = el("a", { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function memberRow(m, me, reload) {
  const [names, colors, admins] = ["display_name", "color", "is_admin"].map((key) => editable(m, key));
  const name = el("input", { value: names.value, maxlength: "20", "aria-label": "名字", oninput: () => names.change(name.value) });
  const color = el("input", { type: "color", value: colors.value, "aria-label": "代表色", oninput: () => colors.change(color.value) });
  const admin = el("input", { type: "checkbox", "aria-label": "管理員", onchange: () => admins.change(admin.checked) });
  admin.checked = admins.value;
  admin.disabled = m.is_first_admin;

  const save = el("button", { class: "btn small primary", text: "儲存" });
  save.onclick = () => guarded(async () => {
    const edits = Object.entries(unsaved.get(m.id) || {});
    if (!edits.length) return flash("沒有要儲存的修改");
    const sent = Object.fromEntries(edits.map(([key, edit]) => [key, edit.value]));
    const was = Object.fromEntries(edits.map(([key, edit]) => [key, edit.was]));
    try {
      await call("PATCH", `/api/v1/admin/members/${m.id}`, { ...sent, was });
    } catch (e) {
      // 勾選被拒絕就回到實際的樣子,留著會看起來像存好了;打的文字留著。
      if (e.code === "last_admin" || e.code === "first_admin") {
        admins.change(m.is_admin);
        admin.checked = m.is_admin;
      }
      throw e;
    }
    const left = unsaved.get(m.id) || {};
    for (const [key, value] of Object.entries(sent)) {
      if (!(key in left)) continue;
      if (left[key].value === value) delete left[key];
      else left[key].was = typeof value === "string" ? value.trim() : value; // 儲存的時候又改了:現在存著的是剛才送出去的
    }
    if (!Object.keys(left).length) unsaved.delete(m.id);
    flash(`已儲存 ${name.value}`);
    await reload();
  });

  const actions = el("div", { class: "actions" }, save);
  if (m.status === "active") {
    if (!m.is_first_admin) {
      const remove = el("button", { class: "btn small danger", text: "移出" });
      remove.onclick = () => guarded(async () => {
        if (!confirm(`把「${m.display_name}」移出家人名單？\n\n他的所有裝置會立刻登出，不能登入、不能看地圖。他的位置資料會保留，之後由管理員決定是否刪除。`)) return;
        await call("PATCH", `/api/v1/admin/members/${m.id}`, { status: "removed" });
        flash(`已移出 ${m.display_name}`);
        await reload();
      });
      actions.append(remove);
    }
  } else {
    const restore = el("button", { class: "btn small", text: "恢復" });
    restore.onclick = () => guarded(async () => {
      const kept = m.stored_points > 0
        ? `\n\n移出之後留著的 ${m.stored_points} 筆位置資料，超過 24 小時的會自動刪除，刪除後無法復原。需要保存的話，先按「下載位置資料」。` : "";
      if (!confirm(`把「${m.display_name}」恢復成使用中的家人？\n\n他重新登入之後就能用，也會回到大家的地圖上。${kept}`)) return;
      await call("PATCH", `/api/v1/admin/members/${m.id}`, { status: "active" });
      flash(`已恢復 ${m.display_name}。他要重新登入才能使用。`);
      await reload();
    });
    actions.append(restore);
  }
  if (m.status === "active" && m.signed_in_before) {
    const revoke = el("button", { class: "btn small danger", text: "登出他的所有裝置" });
    revoke.onclick = () => guarded(async () => {
      if (!confirm(`登出「${m.display_name}」的所有裝置？\n\n手機掉了時使用。他的手機會停止回報位置，地圖上的位置不會再更新，直到他重新登入。`)) return;
      await call("POST", `/api/v1/admin/members/${m.id}/revoke-passes`);
      if (m.id === me.id) return signOut(); // 登出的是自己:這個瀏覽器的通行證也失效了
      flash(`已登出 ${m.display_name} 的所有裝置。請他重新登入，手機才會繼續回報位置。`);
    });
    actions.append(revoke);
  }
  const exportBtn = el("button", { class: "btn small", text: "下載位置資料" });
  exportBtn.onclick = () => guarded(async () => {
    const data = await call("GET", `/api/v1/admin/members/${m.id}/locations`);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    download(`find-my-family-${m.id}-${stamp}.json`, data);
  });
  actions.append(exportBtn);
  if (m.status === "removed" && m.stored_points > 0) {
    const del = el("button", { class: "btn small danger", text: "刪除位置資料" });
    del.onclick = () => guarded(async () => {
      if (!confirm(`永久刪除「${m.display_name}」的 ${m.stored_points} 筆位置資料？\n\n刪除後無法復原。需要保存的話，先按「下載位置資料」。`)) return;
      const r = await call("DELETE", `/api/v1/admin/members/${m.id}/locations`);
      flash(`已刪除 ${r.deleted} 筆位置資料`);
      await reload();
    });
    actions.append(del);
  }

  if (m.status === "active" && m.signed_in_before) {
    actions.append(el("div", { class: "muted small note", text: "登出所有裝置後，他的手機會停止回報位置，重新登入後才恢復。" }));
  }

  const status = m.status === "active"
    ? (m.signed_in_before ? "使用中" : "還沒登入過")
    : `已移出（${dateTimeText(m.removed_at_ms)}）`;
  // 窄螢幕沒有標題列,每一格自己寫出名稱(css 的 .cell-label)。
  const label = (text) => el("span", { class: "cell-label", text });
  return el("tr", { class: m.status === "removed" ? "removed" : "" },
    el("td", { class: "line" }, name, el("div", { class: "muted small", text: m.email })),
    el("td", {}, label("代表色 "), color),
    el("td", {}, label("管理員 "), admin, m.is_first_admin ? el("div", { class: "muted small", text: "第一位管理員" }) : null),
    el("td", { text: status }),
    el("td", {}, label("位置資料 "), String(m.stored_points), label(" 筆")),
    el("td", { class: "line" }, actions));
}

// 正在打字的那一格換成新的一列之後,游標還在原來的地方。
function replaceRow(old, row) {
  const typing = old.contains(document.activeElement) ? document.activeElement : null;
  const [from, to] = typing?.matches("input[maxlength]") ? [typing.selectionStart, typing.selectionEnd] : [null, null];
  old.replaceWith(row);
  const same = typing?.getAttribute("aria-label") && row.querySelector(`[aria-label="${typing.getAttribute("aria-label")}"]`);
  if (!same) return;
  same.focus({ preventScroll: true });
  if (from !== null) same.setSelectionRange(from, to);
}

mountShell({
  adminOnly: true,
  onReady(me) {
    // 每一份資料最後一次載入的序號:比較慢的舊回應晚回來時丟掉,不蓋掉新的畫面。
    const latest = { members: 0, audit: 0, logins: 0, versions: 0 };
    async function fresh(name, path) {
      const mine = ++latest[name];
      const data = await call("GET", path);
      return mine === latest[name] ? data : null;
    }

    let rows = new Map(); // 編號 → 畫在名單上的那一列
    async function loadMembers() {
      const data = await fresh("members", "/api/v1/admin/members");
      if (!data) return;
      for (const m of data.members) {
        const row = memberRow(m, me, loadMembers);
        if (rows.has(m.id)) replaceRow(rows.get(m.id), row);
        else $("members").append(row);
        rows.set(m.id, row);
      }
    }
    // 打開分頁:從存著的內容重新開始。
    function openMembers() {
      unsaved.clear();
      rows = new Map();
      $("members").replaceChildren();
      return loadMembers();
    }

    function auditRow(r) {
      const action = ACTIONS[r.action.split(".").pop()] || r.action;
      const result = { ok: "成功", denied: "被拒絕", failed: "失敗" }[r.result] || r.result;
      return el("tr", {}, el("td", { text: dateTimeText(Date.parse(r.at)) }), el("td", { text: r.actor }),
        el("td", { text: action }), el("td", { text: targetText(r.target) }), el("td", { text: result }));
    }

    async function loadAudit(before) {
      const data = await fresh("audit", "/api/v1/admin/audit" + (before ? `?before=${before}` : ""));
      if (!data) return;
      if (!before) $("audit").replaceChildren();
      $("audit").append(...data.rows.map(auditRow));
      const older = $("audit-older");
      older.hidden = data.rows.length < AUDIT_PAGE;
      older.onclick = () => guarded(() => loadAudit(data.rows.at(-1).id));
    }

    async function loadLogins() {
      const data = await fresh("logins", "/api/v1/admin/logins");
      if (!data) return;
      $("logins").replaceChildren(...data.rows.map((r) => el("tr", {},
        el("td", { text: dateTimeText(r.at_ms) }), el("td", { text: r.email }),
        el("td", { text: LOGIN_RESULTS[r.result] || r.result }))));
    }

    const form = $("version-form");
    const typed = () => ({
      min_version: form.min_version.value.trim(), force_reason: form.force_reason.value, update_url: form.update_url.value.trim(),
    });
    let version = null; // 畫面打開時存著的設定(saved),和剛畫好時欄位裡的樣子(drawn)
    async function loadVersions() {
      const data = await fresh("versions", "/api/v1/admin/app-versions");
      if (!data) return;
      const row = data.platforms.find((p) => p.platform === ANDROID);
      form.min_version.value = row.min_version;
      form.force_reason.value = row.force_reason;
      form.update_url.value = row.update_url;
      form.update_url.placeholder = row.default_update_url;
      version = { saved: row, drawn: typed() };
      const latestText = data.latest_android ? `GitHub 上最新的版本：${data.latest_android}。` : "查不到 GitHub 上的最新版本。";
      const by = row.updated_by ? `上次由 ${row.updated_by} 在 ${dateTimeText(row.updated_at_ms)} 修改。` : "";
      $("version-info").textContent = latestText + by;
    }

    form.onsubmit = (ev) => {
      ev.preventDefault();
      if (!version) return;
      const { saved, drawn } = version;
      const now = typed();
      // 只送出改過的欄位:這一頁開了很久的話,其他欄位別人可能改過了。
      const keys = Object.keys(now).filter((key) => now[key] !== drawn[key]);
      if (!keys.length) return flash("沒有要儲存的修改");
      const pick = (from) => Object.fromEntries(keys.map((key) => [key, from[key]]));
      const reasonGone = !now.force_reason.trim()
        && (saved.force_reason.trim() !== "" || newerVersion(now.min_version, saved.min_version));
      if (reasonGone && !confirm("沒有寫強制更新的原因，手機上的更新畫面會沒有說明。還是要儲存嗎？")) return;
      guarded(async () => {
        await call("PUT", `/api/v1/admin/app-versions/${ANDROID}`, { ...pick(now), was: pick(saved) });
        flash(`已儲存：${now.min_version} 以前的 Android App 會被要求更新`);
        await loadVersions();
      });
    };

    let adding = false; // 新增還在處理:再按一次不能再送一次
    $("add").onsubmit = (ev) => {
      ev.preventDefault();
      if (adding) return;
      adding = true;
      const f = ev.target;
      guarded(async () => {
        await call("POST", "/api/v1/admin/members", {
          email: f.email.value, display_name: f.display_name.value, color: f.color.value, is_admin: f.is_admin.checked,
        });
        flash(`已新增 ${f.display_name.value}。請他用 ${f.email.value} 的 Google 帳號登入。`);
        f.reset();
        await loadMembers();
      }).finally(() => { adding = false; });
    };

    const tabs = { members: openMembers, audit: () => loadAudit(), logins: loadLogins, versions: loadVersions };
    function show(tab) {
      if (!tabs[tab]) tab = "members";
      for (const b of document.querySelectorAll("#tabs button")) b.classList.toggle("active", b.dataset.tab === tab);
      for (const name of Object.keys(tabs)) $(`tab-${name}`).hidden = name !== tab;
      history.replaceState(null, "", `?tab=${tab}`);
      guarded(tabs[tab]);
    }
    $("tabs").onclick = (ev) => {
      const b = ev.target.closest("button");
      if (b) show(b.dataset.tab);
    };
    show(new URLSearchParams(location.search).get("tab"));
  },
});
