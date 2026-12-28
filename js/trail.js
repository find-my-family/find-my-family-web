// 軌跡:選一位家人,看他 24 小時內的路線與停留點,可以動態回放(播放、暫停、調速度、拖時間軸)。
// 停留點只顯示時間與座標,不換成地名:換地名要把座標送給外部服務。
import { call } from "./api.js";
import { positionAt } from "./geo.js";
import { createMap, lngLatBounds, plainMarker } from "./map.js";
import { clockText, distanceText, el, minutesText, mountShell } from "./shell.js";

const $ = (id) => document.getElementById(id);
const EMPTY = { type: "FeatureCollection", features: [] };

function line(coords) {
  return { type: "FeatureCollection", features: coords.length > 1
    ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } }] : [] };
}

mountShell({
  onReady() {
    const map = createMap($("map"));
    // 路線。地圖的樣式載好之前先記在這裡,載不進來時就只是沒有線:文字、停留點與時間軸都不等它。
    const lines = { full: EMPTY, played: EMPTY };
    let drawable = false;
    let latest = 0;   // 最後選的那一位的序號:比較慢的舊回應晚回來時丟掉,不會畫成別人的軌跡
    let trail = null;
    let t = 0;
    let playing = false;
    let lastFrame = 0;
    let stayMarkers = [];
    const headNode = el("div", { class: "trail-head" });
    const head = plainMarker(headNode);

    // 樣式載好就能加圖層,不用等所有圖磚下載完("load" 要等圖磚,網路慢時會讓軌跡晚好幾秒才出現)。
    map.once("style.load", () => {
      for (const [id, data] of Object.entries(lines)) map.addSource(id, { type: "geojson", data });
      map.addLayer({ id: "full", type: "line", source: "full",
        paint: { "line-color": "#888", "line-width": 3, "line-opacity": 0.35 } });
      map.addLayer({ id: "played", type: "line", source: "played",
        paint: { "line-color": ["get", "color"], "line-width": 5 },
        layout: { "line-cap": "round", "line-join": "round" } });
      drawable = true;
    });

    function setLine(id, data) {
      lines[id] = data;
      if (drawable) map.getSource(id).setData(data);
    }

    function draw() {
      if (!trail) return;
      const pts = trail.points;
      const pos = positionAt(pts, t);
      const coords = pos ? [...pts.slice(0, pos.index + 1).map((p) => [p.lng, p.lat]), [pos.lng, pos.lat]] : [];
      const played = line(coords);
      for (const f of played.features) f.properties.color = trail.member.color;
      setLine("played", played);
      if (pos) head.setLngLat([pos.lng, pos.lat]).addTo(map);
      else head.remove();
      $("slider").value = String(t);
      $("clock").textContent = clockText(t);
    }

    function frame(now) {
      if (!playing) return;
      const dt = lastFrame ? now - lastFrame : 0;
      lastFrame = now;
      t = Math.min(trail.end, t + dt * Number($("speed").value));
      draw();
      if (t >= trail.end) return setPlaying(false);
      requestAnimationFrame(frame);
    }

    function setPlaying(on) {
      playing = on && !!trail && trail.points.length > 0;
      $("play").textContent = playing ? "暫停" : "播放";
      if (playing) {
        if (t >= trail.end) t = trail.start;
        lastFrame = 0;
        requestAnimationFrame(frame);
      }
    }

    // 換人的時候先清掉上一個人的:載入失敗時,不能在這個人的名字下面留著別人的軌跡。
    function clear() {
      setPlaying(false);
      trail = null;
      for (const m of stayMarkers) m.remove();
      stayMarkers = [];
      head.remove();
      setLine("full", EMPTY);
      setLine("played", EMPTY);
      $("stays").replaceChildren();
      $("slider").disabled = true;
      $("clock").textContent = "--:--";
    }

    async function load(memberId) {
      const mine = ++latest;
      clear();
      history.replaceState(null, "", `?member=${memberId}`);
      $("summary").textContent = "載入中…";
      let data;
      try {
        data = await call("GET", `/api/v1/trail/${memberId}`);
      } catch (e) {
        if (mine === latest) $("summary").textContent = e.message;
        return;
      }
      if (mine !== latest) return;
      const pts = data.points;
      trail = { ...data, start: pts.length ? pts[0].recorded_at_ms : data.from_ms, end: data.now_ms };
      headNode.style.setProperty("--person-color", data.member.color);
      setLine("full", line(pts.map((p) => [p.lng, p.lat])));
      stayMarkers = data.stays.map((s) => {
        const node = el("div", { class: "stay-marker", title: "" },
          el("span", { text: `${clockText(s.start_ms)}–${s.ongoing ? "現在" : clockText(s.end_ms)}` }));
        return plainMarker(node).setLngLat([s.lng, s.lat]).addTo(map);
      });
      const slider = $("slider");
      slider.min = String(trail.start);
      slider.max = String(trail.end);
      slider.disabled = !pts.length;
      t = trail.end;
      if (pts.length) map.fitBounds(lngLatBounds(pts), { padding: 60, maxZoom: 16, duration: 0 });
      $("summary").textContent = pts.length
        ? `${pts.length} 個點，移動 ${distanceText(data.distance_m)}，停留 ${data.stays.length} 處`
        : data.still_at ? "過去 24 小時沒有移動，一直在這裡" : "過去 24 小時沒有位置紀錄";
      const list = $("stays");
      list.replaceChildren(...data.stays.map((s) => {
        const item = el("li", {},
          el("strong", { text: `${clockText(s.start_ms)}–${s.ongoing ? "現在" : clockText(s.end_ms)}` }),
          el("span", { class: "muted small", text: `　停留 ${minutesText(s.minutes * 60000)}` }));
        item.onclick = () => { map.flyTo({ center: [s.lng, s.lat], zoom: 17 }); t = s.start_ms; draw(); };
        return item;
      }));
      draw();
      if (data.still_at) {
        const at = [data.still_at.lng, data.still_at.lat];
        head.setLngLat(at).addTo(map);
        map.jumpTo({ center: at, zoom: 15 });
      }
    }

    $("play").onclick = () => setPlaying(!playing);
    $("slider").oninput = (ev) => { t = Number(ev.target.value); draw(); };
    $("member").onchange = (ev) => load(ev.target.value);

    (async () => {
      const family = await call("GET", "/api/v1/family");
      const select = $("member");
      select.replaceChildren(...family.members.map((p) =>
        el("option", { value: String(p.id), text: p.display_name + (p.is_me ? "（我）" : "") })));
      const wanted = new URLSearchParams(location.search).get("member");
      const first = family.members.find((p) => String(p.id) === wanted) || family.members[0];
      if (first) {
        select.value = String(first.id);
        load(first.id);
      }
    })().catch((e) => { $("summary").textContent = e.message; });
  },
});
