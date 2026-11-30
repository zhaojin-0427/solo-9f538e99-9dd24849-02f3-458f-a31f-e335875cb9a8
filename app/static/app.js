"use strict";

const MAX_DARTS = 3;

const state = {
  data: null,          // 服务器快照
  selected: null,      // { side, x, walk, pending }
  mapping: null,       // 最近一次已返回的 /api/map 结果
  mapSeq: 0,           // 每次点选/折法变化递增，只认最新一次点选
  registerPending: false,
  pendingConfig: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "html") node.innerHTML = value;
    else if (key.startsWith("data-")) node.setAttribute(key, value);
    else node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined) continue;
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function csrfToken() {
  const meta = document.querySelector('meta[name="csrf-token"]');
  if (meta && meta.content) return meta.content;
  const match = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function api(path, options = {}) {
  const init = { method: options.method || "GET", headers: {}, credentials: "same-origin" };
  if (init.method !== "GET") {
    init.headers["Content-Type"] = "application/json";
    init.headers["X-CSRF-Token"] = csrfToken();
  }
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  const response = await fetch(path, init);
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = { ok: false, error: `服务器返回异常（HTTP ${response.status}）` };
  }
  if (payload && payload.config && payload.sides && payload.alignment) {
    // 大多数接口都会带上完整快照，顺手同步
    if (options.snapshot !== false) applySnapshot(payload);
  }
  return { ok: response.ok && payload.ok !== false, status: response.status, data: payload };
}

let toastTimer = null;
function toast(message, isError = false) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.toggle("error", isError);
  node.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("show"), 3800);
}

function showErrors(selector, messages) {
  const list = $(selector);
  list.textContent = "";
  for (const message of [].concat(messages || [])) {
    list.appendChild(el("li", { text: message }));
  }
}

// ---------- 快照渲染 ----------

function mappingIsCurrent() {
  return Boolean(
    state.mapping &&
    state.data &&
    state.mapping.mapping_token !== undefined &&
    state.mapping.mapping_token === state.data.mapping_token &&
    !(state.selected && state.selected.pending)
  );
}

function applySnapshot(data) {
  // 折法或会话被改过（含另一标签页改省、恢复示例）时，旧点选与旧对位全部作废。
  // 录入区里尚未提交的编辑不在这里强拆，只有明确被拒绝时才按当前折法重填。
  const tokenChanged = !state.data || state.data.mapping_token !== data.mapping_token;
  state.data = data;
  if (tokenChanged) {
    state.mapSeq += 1;
    state.selected = null;
    state.mapping = null;
  }
  renderConfig();
  renderRulers();
  renderMapping();
  renderMarks();
  renderAlignment();
  updateRegisterButton();
}

function renderAlignment() {
  const box = $("#alignment-status");
  const { alignment } = state.data;
  box.textContent = alignment.state === "ready"
    ? `折后等长：A ${alignment.folded_a} mm = B ${alignment.folded_b} mm`
    : `对位暂停：A ${alignment.folded_a} mm / B ${alignment.folded_b} mm，相差 ${alignment.difference} mm`;
  box.classList.toggle("ready", alignment.state === "ready");
  box.classList.toggle("paused", alignment.state !== "ready");
}

function configFromForm() {
  const readInt = (value) => {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    const n = Number(value);
    return Number.isInteger(n) ? n : NaN;
  };
  const buildSide = (side) => {
    const length = readInt($(`#length-${side}`).value);
    const darts = [];
    for (const row of $$(`#darts-${side} .dart-row`)) {
      const start = readInt(row.querySelector(".dart-start").value);
      const end = readInt(row.querySelector(".dart-end").value);
      if (start === null && end === null) continue;
      darts.push({ start, end });
    }
    return { length, darts };
  };
  return { side_a: buildSide("a"), side_b: buildSide("b") };
}

function renderConfig() {
  const { config } = state.data;
  if (state.pendingConfig) return; // 用户正在编辑，不覆盖
  for (const side of ["a", "b"]) {
    const input = $(`#length-${side}`);
    if (document.activeElement !== input) input.value = config[`side_${side}`].length;
    renderDartRows(side, config[`side_${side}`].darts);
  }
}

function renderDartRows(side, darts) {
  const host = $(`#darts-${side}`);
  const focused = document.activeElement;
  const focusInfo = focused && host.contains(focused)
    ? { cls: focused.className, idx: [...host.querySelectorAll("input")].indexOf(focused) }
    : null;
  host.textContent = "";
  if (!darts.length) {
    host.appendChild(el("p", { class: "darts-empty", text: "无省道" }));
  }
  darts.forEach((dart, index) => {
    const row = el("div", { class: "dart-row" }, [
      el("span", { text: `省${index + 1}` }),
      el("input", {
        type: "number", class: "dart-start", step: "1",
        value: dart.start ?? "", placeholder: "起", "aria-label": `省${index + 1}起点 mm`,
      }),
      el("span", { text: "→" }),
      el("input", {
        type: "number", class: "dart-end", step: "1",
        value: dart.end ?? "", placeholder: "终", "aria-label": `省${index + 1}终点 mm`,
      }),
      el("button", {
        type: "button", class: "remove", text: "✕",
        "aria-label": `删除省${index + 1}`, "data-index": String(index),
      }),
    ]);
    host.appendChild(row);
  });
  if (focusInfo && focusInfo.idx >= 0) {
    const inputs = [...host.querySelectorAll("input")];
    inputs[Math.min(focusInfo.idx, inputs.length - 1)]?.focus();
  }
  host.querySelectorAll(".remove").forEach((button) => {
    button.addEventListener("click", () => {
      state.pendingConfig = true;
      const sideDarts = collectDarts(side);
      sideDarts.splice(Number(button.dataset.index), 1);
      renderDartRows(side, sideDarts);
      markPending();
    });
  });
  host.querySelectorAll("input").forEach((input) => {
    input.addEventListener("input", () => {
      state.pendingConfig = true;
      markPending();
    });
  });
}

function collectDarts(side) {
  const result = [];
  for (const row of $$(`#darts-${side} .dart-row`)) {
    const s = row.querySelector(".dart-start").value;
    const e = row.querySelector(".dart-end").value;
    result.push({
      start: s === "" ? null : Number(s),
      end: e === "" ? null : Number(e),
    });
  }
  return result;
}

function markPending() {
  $("#apply-config").textContent = "更新折法并复核 • 有未提交修改";
}

// ---------- 标尺 ----------

function xToPercent(x, length) {
  return Math.max(0, Math.min(100, (x / length) * 100));
}

function renderRulers() {
  const { sides, config, marks, alignment } = state.data;
  const paused = alignment.state !== "ready";
  for (const side of ["a", "b"]) {
    const data = sides[side];
    const length = config[`side_${side}`].length;
    const ruler = $(`#ruler-${side}`);
    ruler.classList.toggle("paused", paused);
    ruler.textContent = "";

    ruler.appendChild(el("div", { class: "seam-line" }));

    for (const dart of data.darts) {
      const zone = el("div", {
        class: "dart-zone",
        style: `left:${xToPercent(dart.start, length)}%; width:${xToPercent(dart.end - dart.start, length)}%`,
        "data-label": `${dart.start}–${dart.end}`,
      });
      ruler.appendChild(zone);
    }
    for (const fold of data.fold_points) {
      // 展开标尺上省道两端即折点两端；折后它们并在同一走缝位置。
      for (const x of [fold.start, fold.end]) {
        ruler.appendChild(el("div", {
          class: "fold-pin",
          style: `left:${xToPercent(x, length)}%`,
          title: `折点：原位 ${fold.start} / ${fold.end} mm → 折后 ${fold.walk} mm`,
        }));
      }
    }

    // 已登记记号（不含当前选中）
    for (const mark of marks) {
      for (const x of mark[side]) {
        const kind = mark.status === "registered" ? "registered" : "redraw";
        const pin = el("div", {
          class: `pin mark ${kind === "redraw" ? "redraw" : ""} ${paused ? "dim" : ""}`,
          style: `left:${xToPercent(x, length)}%`,
          title: `记号 ${mark.id.slice(0, 4)}：${x} mm`,
        });
        ruler.appendChild(pin);
      }
    }

    const selectedHere = state.selected && state.selected.side === side;
    const targets = [];
    if (state.mapping && state.mapping.target.side === side) {
      // 迟到的旧对位不得出现在标尺上：只画与当前快照折法一致的结果。
      if (state.mapping.mapping_token === state.data.mapping_token) {
        for (const point of state.mapping.target.points) targets.push(point);
      }
    }

    if (selectedHere) {
      ruler.appendChild(el("div", {
        class: `pin source ${state.selected.pending ? "pending" : ""}`,
        style: `left:${xToPercent(state.selected.x, length)}%`,
        title: state.selected.pending ? "等待对位结果…" : undefined,
      }));
      const label = el("div", {
        class: "pin-label",
        style: `left:${xToPercent(state.selected.x, length)}%`,
        text: state.selected.pending
          ? `${state.selected.x} mm · 查询中…`
          : `${state.selected.x} mm`,
      });
      ruler.appendChild(label);
    }
    targets.forEach((point, index) => {
      ruler.appendChild(el("div", {
        class: `pin target ${point.kind}`,
        style: `left:${xToPercent(point.x, length)}%`,
        title: `${point.label}：${point.x} mm`,
      }));
      // 折点两端相隔很近，标签上下错开避免重叠
      const bottom = targets.length > 1 ? (index === 0 ? 40 : 6) : 12;
      ruler.appendChild(el("div", {
        class: "pin-label",
        style: `left:${xToPercent(point.x, length)}%; bottom:${bottom}px`,
        text: `${point.x} mm · ${point.label}`,
      }));
    });

    renderTicks(side, length, data);
    $(`#meta-${side}`).textContent =
      `展开 ${length} mm · 省道 ${data.total_dart_width} mm · 折后 ${data.folded_length} mm`;
  }
}

function renderTicks(side, length, data) {
  const host = $(`#ticks-${side}`);
  host.textContent = "";
  const step = niceStep(length);
  for (let x = 0; x <= length; x += step) {
    host.appendChild(el("span", {
      style: `left:${xToPercent(x, length)}%`,
      text: String(x),
    }));
  }
  if (length % step !== 0) {
    host.appendChild(el("span", {
      style: `left:100%`, text: String(length),
    }));
  }
}

function niceStep(length) {
  const raw = length / 6;
  const candidates = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000];
  for (const c of candidates) if (c >= raw) return c;
  return 10000;
}

function pointToMm(event, side) {
  const ruler = $(`#ruler-${side}`);
  const rect = ruler.getBoundingClientRect();
  const length = state.data.config[`side_${side}`].length;
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  return Math.round(ratio * length);
}

function isInsideDart(x, darts) {
  return darts.some((d) => x > d.start && x < d.end);
}

async function selectPoint(side, x) {
  if (!state.data) return;
  if (state.data.alignment.state !== "ready") {
    toast("两侧折后不等长，对位暂停；请先调整折法让两侧等长。", true);
    return;
  }
  const darts = state.data.config[`side_${side}`].darts;
  if (isInsideDart(x, darts)) {
    const dart = darts.find((d) => x > d.start && x < d.end);
    toast(`省道内部（${dart.start}–${dart.end} mm）不可选；可点省道两端。`, true);
    return;
  }
  showErrors("#map-errors", []);

  // 每次点选都有序号：先点的结果无论多晚返回，只要之后又点过，就一律丢弃；
  // 新点选在等待结果时，上一次的对位立即作废，不能再登记。
  const seq = ++state.mapSeq;
  const tokenAtRequest = state.data.mapping_token;
  state.selected = { side, x, walk: null, pending: true };
  state.mapping = null;
  renderRulers();
  renderMapping();
  updateRegisterButton();

  const result = await api("/api/map", {
    method: "POST",
    body: { side, x },
    snapshot: false,
  });
  if (seq !== state.mapSeq) return;  // 已有更新的点选或折法变化，这次结果作废

  if (!result.ok) {
    state.selected = null;
    state.mapping = null;
    toast(result.data.error || "对位失败", true);
    showErrors("#map-errors", [result.data.error || "对位失败"]);
    renderRulers();
    renderMapping();
    updateRegisterButton();
    return;
  }
  if (result.data.mapping_token !== tokenAtRequest) {
    // 请求期间折法已被改过（可能来自另一标签页），结果不能再用。
    state.selected = null;
    state.mapping = null;
    toast("折法已在别处更新，这次对位已失效；请按当前折法重新点选。", true);
    const fresh = await api("/api/state", { snapshot: false });
    if (fresh.ok) applySnapshot(fresh.data);
    return;
  }
  state.selected = { side, x, walk: result.data.source.walk, pending: false };
  state.mapping = result.data;
  renderRulers();
  renderMapping();
  updateRegisterButton();
}

function renderMapping() {
  const host = $("#mapping");
  if (!state.data) return;
  host.textContent = "";
  const paused = state.data.alignment.state !== "ready";
  host.classList.toggle("paused", paused);

  if (!state.mapping) {
    host.appendChild(el("p", {
      class: "placeholder",
      text: paused
        ? "两侧折后不等长，对位暂停。记号仍保留在纸样原位。"
        : state.selected && state.selected.pending
          ? `正在查找 ${state.selected.x} mm 的对侧原位…`
          : "尚未点选。点标尺上任一可走缝位置开始对位。",
    }));
    return;
  }

  const { source, target } = state.mapping;
  const sideName = (s) => (s === "a" ? "缝线 A" : "缝线 B");
  const fold = target.fold;
  const pointsText = target.points
    .map((p) => `${p.x} mm（${p.label}）`)
    .join(" + ");

  host.appendChild(el("dl", { class: "map-grid" }, [
    el("dt", { text: "点选" }),
    el("dd", { text: `${sideName(source.side)} 展开原位 ${source.x} mm` }),
    el("dt", { text: "走缝距离" }),
    el("dd", { text: `${source.walk} mm（从起缝点起算）` }),
    el("dt", { text: "对侧原位" }),
    el("dd", { text: `${sideName(target.side)} ${pointsText}` }),
  ]));
  host.appendChild(el("p", {
    class: "map-note",
    text: fold
      ? "此处是折点：对侧省道两端折后并到同一点，两个端位都要标出。"
      : `对侧同一走缝距离的原位：${target.points[0].x} mm。`,
  }));
}

function updateRegisterButton() {
  const button = $("#register-mark");
  const paused = !state.data || state.data.alignment.state !== "ready";
  button.disabled = paused || state.registerPending || !mappingIsCurrent();
}

async function registerMark() {
  if (state.registerPending || !mappingIsCurrent()) return;
  const { source, target, mapping_token } = state.mapping;
  const a = [], b = [];
  for (const p of target.points) {
    if (target.side === "a") a.push(p.x); else b.push(p.x);
  }
  if (source.side === "a") a.push(source.x); else b.push(source.x);
  state.registerPending = true;
  updateRegisterButton();
  let result;
  try {
    result = await api("/api/marks", {
      method: "POST",
      body: { a, b, mapping_token },
      snapshot: false,
    });
  } finally {
    state.registerPending = false;
  }
  if (!result.ok) {
    if (result.data.stale) {
      // 这次对位按旧折法算出的，跨页改省/恢复示例后不再登记；
      // 清掉旧对位，按服务器当前折法刷新页面（含录入区），提示重新点选。
      state.mapSeq += 1;
      state.selected = null;
      state.mapping = null;
      state.pendingConfig = false;
      $("#apply-config").textContent = "更新折法并复核";
      if (result.data.config && result.data.sides && result.data.alignment) {
        applySnapshot(result.data);
      }
      renderConfig();
      renderRulers();
      renderMapping();
      updateRegisterButton();
      toast(result.data.error || "折法已更新，请重新点选。", true);
      showErrors("#map-errors", [result.data.error || "折法已更新，请重新点选。"]);
      return;
    }
    toast(result.data.error || "登记失败", true);
    showErrors("#map-errors", [result.data.error || "登记失败"]);
    updateRegisterButton();
    return;
  }
  showErrors("#map-errors", []);
  toast(result.data.message || "记号已登记");
  state.selected = null;
  state.mapping = null;
  applySnapshot(result.data);
}

// ---------- 记号列表 ----------

function renderMarks() {
  const { marks } = state.data;
  const host = $("#mark-list");
  host.textContent = "";
  const summary = $("#marks-summary");
  const redraw = marks.filter((m) => m.status !== "registered").length;
  const paused = state.data.alignment.state !== "ready";

  if (paused) {
    summary.textContent = `对位暂停，${marks.length} 个记号保留原位，评估结果暂不更新。`;
  } else if (!marks.length) {
    summary.textContent = "还没有登记记号。";
  } else if (redraw) {
    summary.textContent = `${marks.length} 个记号中 ${redraw} 个待重画，其余对得上。`;
  } else {
    summary.textContent = `${marks.length} 个记号全部对得上。`;
  }

  if (!marks.length) {
    host.appendChild(el("li", { class: "marks-empty", text: "登记后这里会列出纸样记号。" }));
    return;
  }

  for (const mark of marks) {
    const statusText = paused
      ? "暂停评估"
      : mark.status === "registered" ? "对得上" : "待重画";
    const badgeClass = paused ? "paused" : mark.status;
    const item = el("li", { class: `mark-item ${paused ? "" : mark.status}` }, [
      el("div", {}, [
        el("div", {
          class: "coords",
          text: `A: ${mark.a.join(" + ")} mm ↔ B: ${mark.b.join(" + ")} mm`,
        }),
        el("div", { class: "reason", text: mark.reason }),
      ]),
      el("div", { style: "display:flex;gap:.4rem;align-items:flex-start" }, [
        el("span", { class: `badge ${badgeClass}`, text: statusText }),
        el("button", {
          type: "button", class: "del", text: "删除",
          "data-id": mark.id, "aria-label": "删除该记号",
        }),
      ]),
    ]);
    host.appendChild(item);
  }

  host.querySelectorAll(".del").forEach((button) => {
    button.addEventListener("click", async () => {
      const result = await api(`/api/marks/${encodeURIComponent(button.dataset.id)}`, {
        method: "DELETE",
      });
      if (!result.ok) {
        toast(result.data.error || "删除失败", true);
        return;
      }
      toast(result.data.message || "记号已删除");
      applySnapshot(result.data);
    });
  });
}

// ---------- 事件绑定 ----------

function bind() {
  $$(".ruler").forEach((ruler) => {
    const side = ruler.parentElement.parentElement.dataset.side;
    ruler.addEventListener("click", (event) => {
      if (event.target.classList.contains("dart-zone")) {
        const x = pointToMm(event, side);
        if (isInsideDart(x, state.data.config[`side_${side}`].darts)) {
          toast("省道内部不可选；可点省道两端。", true);
          return;
        }
      }
      const x = pointToMm(event, side);
      selectPoint(side, x);
    });
    ruler.addEventListener("keydown", (event) => {
      const { length } = state.data.config[`side_${side}`];
      const cursor = Number(ruler.dataset.cursor ?? 0);
      let next = cursor;
      const step = event.shiftKey ? 10 : 1;
      if (event.key === "ArrowRight") next = Math.min(length, cursor + step);
      else if (event.key === "ArrowLeft") next = Math.max(0, cursor - step);
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = length;
      else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectPoint(side, cursor);
        return;
      } else return;
      event.preventDefault();
      ruler.dataset.cursor = String(next);
      selectPoint(side, next);
    });
  });

  $$(".add-dart").forEach((button) => {
    button.addEventListener("click", () => {
      const side = button.dataset.side;
      const darts = collectDarts(side);
      if (darts.length >= MAX_DARTS) {
        toast(`每侧最多 ${MAX_DARTS} 段省道。`, true);
        return;
      }
      darts.push({ start: null, end: null });
      state.pendingConfig = true;
      renderDartRows(side, darts);
      markPending();
    });
  });

  $("#apply-config").addEventListener("click", async () => {
    showErrors("#config-errors", []);
    const config = configFromForm();
    const result = await api("/api/config", { method: "POST", body: { config } });
    if (!result.ok) {
      showErrors("#config-errors", result.data.errors || [result.data.error]);
      toast(result.data.error || "折法未通过校验", true);
      return;
    }
    state.pendingConfig = false;
    $("#apply-config").textContent = "更新折法并复核";
    // applySnapshot 会因 mapping_token 变化清掉旧点选与旧对位
    applySnapshot(result.data);
    toast(result.data.message || "折法已更新");
  });

  $("#reset-all").addEventListener("click", async () => {
    if (!window.confirm("清空当前折法和所有记号，恢复示例数据？")) return;
    const result = await api("/api/reset", { method: "POST" });
    if (!result.ok) {
      toast(result.data.error || "清空失败", true);
      return;
    }
    state.pendingConfig = false;
    // 恢复示例会换新会话对象，mapping_token 必变，旧对位与在途点选一并作废。
    applySnapshot(result.data);
    $("#apply-config").textContent = "更新折法并复核";
    toast(result.data.message || "已清空");
  });

  $("#register-mark").addEventListener("click", registerMark);

  $("#recheck").addEventListener("click", async () => {
    const result = await api("/api/recheck", { method: "POST" });
    if (result.status === 409) {
      toast(result.data.message || "对位暂停", true);
    } else if (!result.ok) {
      toast(result.data.error || "复核失败", true);
    } else {
      toast(result.data.message || "已复核");
    }
    applySnapshot(result.data);
  });

  window.addEventListener("resize", () => {
    if (!state.data) return;
    renderRulers();
  });

  // 另一标签页改省或恢复示例后，回到本页立即按服务器当前折法刷新，
  // 旧点选/旧对位随之作废，不会让迟到的旧结果重新出现在标尺上。
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.data) {
      refreshState();
    }
  });
  window.addEventListener("focus", () => {
    if (state.data) refreshState();
  });
}

async function refreshState() {
  const seq = state.mapSeq;
  const result = await api("/api/state", { snapshot: false });
  if (!result.ok) return;
  if (state.mapSeq !== seq) return;  // 期间已有新的点选，勿用旧快照覆盖
  applySnapshot(result.data);
}

async function boot() {
  bind();
  const result = await api("/api/state");
  if (!result.ok) {
    toast("无法读取状态，请刷新页面重试。", true);
    return;
  }
  applySnapshot(result.data);
}

boot();
