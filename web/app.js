"use strict";

const $ = id => document.getElementById(id);
const viewport = $("viewport");
const world = $("world");
const minimap = $("minimap").firstElementChild;
const SHELL = {w: 224, h: 84}, AGENT = {w: 320, h: 118}, GAP = 28, PAD = 24;
const LANE_WIDTH = AGENT.w, LANE_GAP = SHELL.w;
const laneNames = ["Failed", "In progress / other", "Succeeded"];
const cardSize = node => node.kind === "shell" ? SHELL : AGENT;
const laneOf = node => ({failed: 0, success: 2}[phase(node)] ?? 1);
const zoom = {x: 0, y: 0, k: 1};
const cards = new Map(), frames = new Map(), wires = new Map();
const lanes = new Map();
let positions = new Map(), custom = {}, nodes = new Map(), groups = new Map(), links = new Map();
let bandPlans = new Map();
let state, snapshot, signature, topology, layoutId, selected, drag, timer, request, miniProject, bounds, frameId;
let scope = "", savedScopes = {}, hiddenNodes = new Set(), collapsed = new Set(), visiblePoints = [];
let needsLayout = false, didFit = false;
let showShells = read("orchestra.showShells") !== false;
let groupShells = read("orchestra.groupShells") === true;
let showRoutine = read("orchestra.showRoutine") === true;
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const phases = {
  running: {symbol: "▶", label: "Running"},
  success: {symbol: "✓", label: "Succeeded"},
  failed: {symbol: "✕", label: "Failed"},
  waiting: {symbol: "Ⅱ", label: "Console input"},
  quiet: {symbol: "−", label: "Idle / unknown"},
};
function phase(node) {
  if (node.attention) return "waiting";
  if (["Active", "Started", "Running"].includes(node.status)) return "running";
  if (node.status === "Completed") return "success";
  if (["Failed", "Launch failed"].includes(node.status)) return "failed";
  return "quiet";
}
for (const name of Object.keys(phases)) {
  const marker = $("arrow").cloneNode(true);
  marker.id = `arrow-${name}`;
  marker.dataset.phase = name;
  $("arrow").after(marker);
}

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Optional browser storage. */ }
}

const divider = $("inspector-divider");
const workspace = divider.closest("main");
const defaultInspectorWidth = 300, minInspectorWidth = 240;
const storedWidth = read("orchestra.inspectorWidth");
let preferredWidth = Number.isFinite(storedWidth) ? storedWidth : defaultInspectorWidth;
let resizeDrag;
const maxInspectorWidth = () => Math.max(minInspectorWidth,
  Math.floor(Math.min(workspace.clientWidth * .6, workspace.clientWidth - 360)));
function sizeInspector(width) {
  const max = maxInspectorWidth();
  const applied = Math.round(Math.min(max, Math.max(minInspectorWidth, width)));
  workspace.style.setProperty("--inspector-width", `${applied}px`);
  divider.setAttribute("aria-valuemax", max);
  divider.setAttribute("aria-valuenow", applied);
  divider.setAttribute("aria-valuetext", `${applied} pixels`);
  return applied;
}
function saveInspector(width) {
  preferredWidth = sizeInspector(width);
  save("orchestra.inspectorWidth", preferredWidth);
}
divider.addEventListener("pointerdown", event => {
  if (event.button !== 0 || resizeDrag) return;
  resizeDrag = {id: event.pointerId, x: event.clientX, width: $("inspector").getBoundingClientRect().width};
  divider.classList.add("resizing");
  document.body.classList.add("inspector-resizing");
});
window.addEventListener("pointermove", event => {
  if (resizeDrag?.id !== event.pointerId) return;
  if (!event.buttons && event.pointerType === "mouse") finishInspectorResize();
  else sizeInspector(resizeDrag.width + resizeDrag.x - event.clientX);
});
function finishInspectorResize(event) {
  if (!resizeDrag || (event && resizeDrag.id !== event.pointerId)) return;
  if (event?.type === "pointercancel") sizeInspector(preferredWidth);
  else {
    const width = Number(divider.getAttribute("aria-valuenow"));
    if (width !== resizeDrag.width) saveInspector(width);
  }
  resizeDrag = null;
  divider.classList.remove("resizing");
  document.body.classList.remove("inspector-resizing");
}
for (const event of ["pointerup", "pointercancel"]) {
  window.addEventListener(event, finishInspectorResize);
}
window.addEventListener("blur", () => finishInspectorResize());
divider.addEventListener("dblclick", () => saveInspector(defaultInspectorWidth));
divider.addEventListener("keydown", event => {
  const current = Number(divider.getAttribute("aria-valuenow")), step = event.shiftKey ? 64 : 16;
  const width = {ArrowLeft: current + step, ArrowRight: current - step, Home: minInspectorWidth,
    End: maxInspectorWidth()}[event.key];
  if (width === undefined) return;
  event.preventDefault();
  saveInspector(width);
});
window.addEventListener("resize", () => {
  if (!resizeDrag) sizeInspector(preferredWidth);
});
sizeInspector(preferredWidth);

function el(tag, text, cls) {
  const result = document.createElement(tag);
  if (text !== undefined) result.textContent = text;
  if (cls) result.className = cls;
  return result;
}
function svg(tag, cls) {
  const result = document.createElementNS("http://www.w3.org/2000/svg", tag);
  if (cls) result.setAttribute("class", cls);
  return result;
}
function box(node, rect) {
  node.style.left = `${rect.x}px`;
  node.style.top = `${rect.y}px`;
  if (rect.w) node.style.width = `${rect.w}px`;
  if (rect.h) node.style.height = `${rect.h}px`;
}
function union(list) {
  const x = Math.min(...list.map(r => r.x)), y = Math.min(...list.map(r => r.y));
  return {x, y, w: Math.max(...list.map(r => r.x + r.w)) - x,
    h: Math.max(...list.map(r => r.y + r.h)) - y};
}
function sync(map, model, create) {
  for (const [id, item] of map) {
    if (model.has(id)) continue;
    for (const element of Object.values(item)) if (element instanceof Element) element.remove();
    map.delete(id);
  }
  for (const [id, value] of model) if (!map.has(id)) map.set(id, create(id, value));
}
function pinned(id) { return custom[id]?.pinned === true; }
function heldInGroup(id) {
  return [...groups.values()].some(group => pinned(group.id) && group.members.includes(id));
}
function persist() {
  savedScopes[scope] = {custom, collapsed: [...collapsed]};
  save("orchestra.layout", {id: layoutId, scopes: savedScopes});
}
function restoreScope() {
  const saved = savedScopes[scope];
  custom = saved?.custom ?? {};
  collapsed = new Set(saved?.collapsed ?? []);
  positions.clear();
  topology = null;
  selected = null;
  didFit = false;
}
function pinButton(id) {
  const pin = el("button", "◇", "pin");
  pin.type = "button";
  pin.addEventListener("click", () => {
    const p = positions.get(id);
    custom[id] = {...(p ? {x: p.x, y: p.y} : {}), pinned: !pinned(id)};
    if (groups.has(id) && pinned(id)) {
      for (const member of groups.get(id).members) remember(member);
    }
    persist();
    needsLayout = true;
    refresh();
  });
  return pin;
}
function remember(id) {
  const p = positions.get(id);
  if (p) custom[id] = {x: p.x, y: p.y, pinned: pinned(id)};
}
function makeCard(id, node) {
  const card = el("article", undefined, "card");
  card.dataset.kind = node.kind;
  card.dataset.id = id;
  card.dataset.drag = id;
  const icon = el("span", {session: "♛", agent: "◇", shell: ">_"}[node.kind], "glyph");
  icon.setAttribute("aria-hidden", "true");
  const button = el("button");
  button.type = "button";
  const role = el("span", undefined, "node-role");
  const title = el("span", undefined, "node-title"), status = el("span", undefined, "node-status");
  button.append(role, title, status);
  button.addEventListener("click", () => select(id));
  const pin = pinButton(id);
  const badge = el("span", undefined, "outcome-badge");
  const burst = el("span", "✦", "success-burst");
  badge.setAttribute("aria-hidden", "true");
  burst.setAttribute("aria-hidden", "true");
  card.append(icon, button, pin, badge, burst);
  $("nodes").append(card);
  return {card, pin, role, title, status, badge};
}
function makeGroup(id, group) {
  const outline = el("div", undefined, "frame");
  outline.dataset.id = id;
  if (id.startsWith("unlinked-")) outline.dataset.unlinked = "";
  if (group.band) outline.dataset.band = "";
  if (group.shells) outline.dataset.shellGroup = "";
  const handle = el("div", undefined, "group-label");
  if (!group.shells) handle.dataset.drag = id;
  const button = el("button", group.title);
  button.type = "button";
  button.addEventListener("click", () => select(id));
  const pin = pinButton(id);
  if (group.shells) pin.hidden = true;
  const fold = el("button", "−", "fold");
  fold.type = "button";
  fold.addEventListener("click", () => {
    if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
    persist();
    needsLayout = true;
    refresh();
  });
  handle.append(button, fold, pin);
  $("groups").append(outline);
  $("group-labels").append(handle);
  return {outline, handle, button, pin, fold};
}
function makeWire(id, relation) {
  const path = svg("path", `edge${relation.shell ? " shell-edge" : ""}`);
  const flow = svg("path", "flow");
  flow.setAttribute("pathLength", "100");
  const gate = svg("g", "flow-gate");
  const stop = svg("path", "stop-sign");
  stop.setAttribute("d", "M-6 -13H6L13 -6V6L6 13H-6L-13 6V-6Z");
  const cross = svg("path", "stop-cross");
  cross.setAttribute("d", "M-4 -4L4 4M4 -4L-4 4");
  const wait = svg("circle", "wait-sign");
  wait.setAttribute("r", "12");
  const pause = svg("path", "wait-bars");
  pause.setAttribute("d", "M-3 -5V5M3 -5V5");
  gate.append(stop, cross, wait, pause);
  gate.setAttribute("aria-hidden", "true");
  const hit = svg("path", "edge-hit");
  const item = svg("g", "edge-item");
  if (relation.summary) {
    item.dataset.phase = "quiet";
    path.setAttribute("marker-end", "url(#arrow-quiet)");
  }
  item.setAttribute("role", "button");
  item.setAttribute("tabindex", "0");
  item.append(path, flow, gate, hit);
  item.addEventListener("click", () => select(id));
  item.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      select(id);
    }
  });
  $("links").append(item);
  return {item, path, flow, gate, hit};
}

function positionGate({path, flow, gate}) {
  const length = path.getTotalLength();
  if (!length) return;
  const distance = Math.min(length * .86, Math.max(length * .5, length - 26));
  const point = path.getPointAtLength(distance);
  gate.setAttribute("transform", `translate(${point.x} ${point.y})`);
  const stop = Math.max(0, (distance - 10) / length * 100 - 13);
  flow.style.setProperty("--gate-offset", -stop);
}
function buildModel() {
  nodes = new Map(state.items.map(node => [node.id, node]));
  const roots = state.items.filter(n => n.kind === "session").map(n => n.id);
  const children = new Map(), unlinked = new Map();
  links = new Map();
  for (const node of nodes.values()) {
    if (roots.includes(node.id)) continue;
    let ancestor = node.parent;
    const seen = new Set([node.id]);
    while (ancestor !== null && nodes.has(ancestor) && !seen.has(ancestor)) {
      seen.add(ancestor);
      ancestor = nodes.get(ancestor).parent ?? null;
    }
    if (!nodes.has(node.parent) || ancestor !== null) {
      if (!unlinked.has(node.sourceId)) unlinked.set(node.sourceId, []);
      unlinked.get(node.sourceId).push(node.id);
      continue;
    }
    if (!children.has(node.parent)) children.set(node.parent, []);
    children.get(node.parent).push(node.id);
    links.set(`edge-${node.id}`, {from: node.parent, to: node.id, shell: node.kind === "shell"});
  }
  groups = new Map();
  function gather(roots) {
    return roots.flatMap(id => [id, ...gather(children.get(id) || [])]);
  }
  function grouping(id, title, roots, band = false) {
    const group = {id, title, roots, members: gather(roots), band};
    groups.set(id, group);
    return group;
  }
  const bands = roots.map(root => {
    const orphans = unlinked.get(nodes.get(root).sourceId) ?? [];
    const unlinkedGroup = orphans.length ? grouping(`unlinked-${root}`, "UNLINKED", orphans) : null;
    const node = nodes.get(root);
    const group = grouping(`band-${root}`, `BAND ${node.sourceId}: ${node.sessionName}`, [root, ...orphans], true);
    const shells = group.members.filter(id => nodes.get(id).kind === "shell");
    const shellGroup = showShells && groupShells && shells.length ?
      grouping(`shells-${root}`, "SHELL WORK", shells) : null;
    if (shellGroup) {
      shellGroup.shells = true;
      links.set(`edge-${shellGroup.id}`, {from: root, to: shellGroup.id, shell: true, summary: true});
    }
    return {root, unlinkedGroup, group, shellGroup};
  });
  for (const [id, kids] of children) {
    const agents = kids.filter(key => nodes.get(key).kind === "agent");
    if (agents.length) grouping(`group-${id}`, `SUBAGENTS · ${nodes.get(id).title}`, agents);
  }
  return {children, bands};
}

function autoLayout({children, bands}) {
  const held = new Set([...groups.values()].filter(g => pinned(g.id)).flatMap(g => g.members));
  positions = new Map();
  for (const [id, node] of nodes) {
    const saved = custom[id];
    if ((pinned(id) || held.has(id)) && Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
      positions.set(id, {x: saved.x, y: saved.y, ...cardSize(node)});
    }
  }
  const obstacles = [...positions.values()];
  function place(id, x, y) {
    if (positions.has(id)) return positions.get(id);
    const rect = {x, y, ...cardSize(nodes.get(id))};
    let blockers;
    while ((blockers = obstacles.filter(other => overlaps(rect, other, GAP))).length) {
      rect.y = Math.max(...blockers.map(other => other.y + other.h + GAP));
    }
    positions.set(id, rect);
    obstacles.push(rect);
    return rect;
  }
  const step = LANE_WIDTH + LANE_GAP;
  const width = 3 * LANE_WIDTH + 2 * LANE_GAP + 2 * PAD;
  bandPlans = new Map();
  let bandY = 0;
  for (const {root, group, unlinkedGroup, shellGroup} of bands) {
    const controls = [unlinkedGroup?.id, ...group.members.filter(id => children.get(id)?.some(
      child => nodes.get(child).kind === "agent")).map(id => `group-${id}`)].filter(Boolean);
    const lead = place(root, PAD + step, bandY + 56 + Math.ceil(controls.length / 3) * 32);
    const laneY = Math.max(bandY + 56 + Math.ceil(controls.length / 3) * 32 + AGENT.h, lead.y + lead.h) + 52;
    const ordered = group.members.filter(id => id !== root &&
      (showShells || nodes.get(id).kind !== "shell")).sort((a, b) => {
      const priority = id => ({waiting: 0, running: 1}[phase(nodes.get(id))] ?? 2);
      return priority(a) - priority(b);
    });
    function placeLanes(ids, start) {
      const next = [start, start, start];
      for (const id of ids) {
        const node = nodes.get(id), lane = laneOf(node);
        const rect = place(id, PAD + lane * step + (LANE_WIDTH - cardSize(node).w) / 2, next[lane]);
        if (!held.has(id) && !pinned(id)) next[lane] = rect.y + rect.h + GAP;
      }
      return Math.max(...next);
    }
    const upper = shellGroup ? ordered.filter(id => nodes.get(id).kind !== "shell") : ordered;
    let bottom = placeLanes(upper, laneY + 34);
    let shellPlan;
    if (shellGroup) {
      const y = bottom + 45;
      const folded = collapsed.has(shellGroup.id);
      bottom = folded ? y + 42 : placeLanes(ordered.filter(id => nodes.get(id).kind === "shell"), y + 90);
      shellPlan = {id: shellGroup.id, rect: {x: 10, y, w: width - 20, h: bottom - y},
        entry: {x: PAD + step, y, w: AGENT.w, h: 36}, laneY: y + 56};
    }
    const rect = {x: 0, y: bandY, w: width, h: bottom - bandY + PAD};
    bandPlans.set(group.id, {rect, controls, laneY, shellPlan});
    bandY = rect.y + rect.h + SHELL.h;
  }
}

function overlaps(a, b, gap = 0) {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x &&
    a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;
}

function refresh() {
  if (drag) {
    needsLayout = true;
    return;
  }
  const model = buildModel();
  const structure = JSON.stringify([[...nodes.values()].map(n => [n.id, n.kind, phase(n)]), [...links.values()]]);
  if (topology !== structure || needsLayout) {
    autoLayout(model);
    topology = structure;
    sync(cards, nodes, makeCard);
    sync(frames, groups, makeGroup);
    sync(wires, links, makeWire);
    sync(lanes, bandPlans, () => {
      const strip = el("div", undefined, "lane-strip");
      laneNames.forEach((title, index) => {
        const label = el("span", title);
        label.dataset.phase = ["failed", "running", "success"][index];
        label.style.left = `${index * (LANE_WIDTH + LANE_GAP)}px`;
        label.style.width = `${LANE_WIDTH}px`;
        strip.append(label);
      });
      const shellStrip = strip.cloneNode(true);
      $("groups").append(strip, shellStrip);
      return {strip, shellStrip};
    });
    draw();
  }
  for (const [id, node] of nodes) {
    const card = cards.get(id);
    const step = phase(node);
    const edge = wires.get(`edge-${id}`);
    if (edge) {
      if (edge.item.dataset.phase !== step && !hiddenNodes.has(id) && ["waiting", "failed"].includes(step)) {
        positionGate(edge);
      }
      edge.item.dataset.phase = step;
      edge.path.setAttribute("marker-end", ["waiting", "failed"].includes(step) ? "none" : `url(#arrow-${step})`);
    }
    card.card.dataset.phase = step;
    card.badge.textContent = phases[step].symbol;
    card.role.textContent = {session: "Conductor", agent: "Subagent", shell: node.shell}[node.kind];
    card.title.textContent = node.cardTitle ?? node.title;
    card.title.title = node.title;
    const status = step === "quiet" ? ({Observed: "Status unknown", "Session observed": "Idle",
      "Turn ended": "Idle · turn ended", "Exit pending": "Exit unconfirmed"}[node.status] ?? node.status) :
      (step === "waiting" ? (node.attention === "Console approval" ? "Approve in console" : "Answer in console") :
        phases[step].label);
    card.status.textContent = `${phases[step].symbol} ${status}`;
    card.status.title = status;
  }
  updateGroups();
  paintView();
  needsLayout = false;
  if (!didFit && bounds) {
    if (state.source !== "Catching up") didFit = true;
    fit(true);
  }
  renderSelection();
}

function route(a, b) {
  const downward = b.y >= a.y, dir = downward ? 1 : -1;
  const x1 = a.x + a.w / 2, x2 = b.x + b.w / 2;
  const y1 = a.y + (downward ? a.h + 3 : -3), y2 = b.y + (downward ? -4 : b.h + 4);
  if (a.x + a.w < b.x || b.x + b.w < a.x) {
    const side = b.x > a.x ? 1 : -1;
    const start = a.x + (side === 1 ? a.w + 3 : -3);
    const end = b.x + (side === 1 ? -4 : b.w + 4);
    const middle = (start + end) / 2;
    return `M${start},${a.y + a.h / 2} C${middle},${a.y + a.h / 2} ${middle},${b.y + b.h / 2} ${end},${b.y + b.h / 2}`;
  }
  if (Math.abs(y2 - y1) > Math.max(a.h, b.h) && Math.abs(x2 - x1) < Math.max(a.w, b.w)) {
    const outside = Math.max(a.x + a.w, b.x + b.w) + 60;
    const bend = Math.min(42, Math.abs(b.y + b.h / 2 - a.y - a.h / 2) / 3);
    const from = a.y + a.h / 2, to = b.y + b.h / 2;
    return `M${a.x + a.w + 3},${from} Q${outside},${from} ${outside},${from + dir * bend} ` +
      `L${outside},${to - dir * bend} Q${outside},${to} ${b.x + b.w + 4},${to}`;
  }
  const bend = Math.max(25, Math.abs(y2 - y1) / 2);
  return `M${x1},${y1} C${x1},${y1 + dir * bend} ${x2},${y2 - dir * bend} ${x2},${y2}`;
}
function draw() {
  hiddenNodes = new Set([...groups.values()].filter(g => collapsed.has(g.id)).flatMap(g => g.members));
  if (!showShells) for (const [id, node] of nodes) if (node.kind === "shell") hiddenNodes.add(id);
  visiblePoints = [];
  for (const [id, item] of cards) {
    item.card.hidden = hiddenNodes.has(id);
    if (!item.card.hidden) {
      box(item.card, positions.get(id));
      visiblePoints.push(positions.get(id));
    }
  }
  const visibleFrames = [];
  function drawHandle(id, x, y, obscured) {
    const group = frames.get(id);
    const folded = collapsed.has(id);
    group.handle.hidden = obscured;
    if (obscured) return;
    group.handle.toggleAttribute("data-folded", folded);
    box(group.handle, {x, y});
    group.fold.textContent = folded ? "+" : "−";
    group.fold.setAttribute("aria-expanded", String(!folded));
    group.fold.setAttribute("aria-label", `${folded ? "Expand" : "Collapse"} ${groups.get(id).title}`);
  }
  for (const [id, {rect, controls, laneY, shellPlan}] of bandPlans) {
    const folded = collapsed.has(id), {outline} = frames.get(id), {strip, shellStrip} = lanes.get(id);
    const members = groups.get(id).members.filter(member => !hiddenNodes.has(member));
    const frame = union([rect, ...members.map(member => {
      const {x, y, w, h} = positions.get(member);
      return {x: x - PAD, y: y - PAD, w: w + 2 * PAD, h: h + 2 * PAD};
    })]);
    outline.hidden = strip.hidden = folded;
    box(outline, frame);
    box(strip, {x: rect.x + PAD, y: laneY});
    drawHandle(id, rect.x + 10, rect.y + 8, false);
    visibleFrames.push(folded ? {x: rect.x + 10, y: rect.y + 8, w: 300, h: 38} : frame);
    controls.forEach((key, index) => {
      frames.get(key).outline.hidden = true;
      const obscured = folded || [...groups.values()].some(parent => parent.id !== key &&
        collapsed.has(parent.id) && groups.get(key).roots.every(root => parent.members.includes(root)));
      drawHandle(key, rect.x + PAD + index % 3 * (LANE_WIDTH + LANE_GAP),
        rect.y + 42 + Math.floor(index / 3) * 32, obscured);
    });
    shellStrip.hidden = !shellPlan || folded || collapsed.has(shellPlan.id);
    if (shellPlan) {
      const shellFrame = frames.get(shellPlan.id);
      shellFrame.outline.hidden = shellStrip.hidden;
      box(shellFrame.outline, shellPlan.rect);
      box(shellStrip, {x: rect.x + PAD, y: shellPlan.laneY});
      drawHandle(shellPlan.id, shellPlan.entry.x + 10, shellPlan.entry.y + 8, folded);
    }
  }
  const shellEntries = new Map([...bandPlans.values()].flatMap(({shellPlan}) => shellPlan ?
    [[shellPlan.id, shellPlan.entry]] : []));
  for (const [id, edge] of links) {
    const {path, flow, hit, item} = wires.get(id);
    const hidden = hiddenNodes.has(edge.to) || hiddenNodes.has(edge.from) ||
      (groupShells && edge.shell && !edge.summary);
    item.style.display = hidden ? "none" : "";
    if (hidden) continue;
    item.setAttribute("aria-label", `${nodes.get(edge.from).title} to ${edge.summary ? "shell group" : nodes.get(edge.to).title}`);
    const d = route(positions.get(edge.from), edge.summary ? shellEntries.get(edge.to) : positions.get(edge.to));
    for (const line of [path, flow, hit]) line.setAttribute("d", d);
    if (["waiting", "failed"].includes(item.dataset.phase)) positionGate(wires.get(id));
  }
  if (hiddenNodes.has(selected) || (links.has(selected) && wires.get(selected).item.style.display === "none")) selected = null;
  bounds = union([...visiblePoints, ...visibleFrames]);
  $("collapse").disabled = ![...groups.keys()].some(id => !collapsed.has(id));
  $("expand").disabled = ![...groups.keys()].some(id => collapsed.has(id));
  updateGroups();
  paintView();
}

function updateGroups() {
  for (const [id, model] of groups) {
    const button = frames.get(id).button;
    const title = model.shells ? `SHELL WORK · ${model.members.length}` :
      collapsed.has(id) ? `${model.title} · ${model.members.length} nodes` : model.title;
    if (!model.band && !model.shells) {
      button.textContent = title;
      continue;
    }
    const statuses = model.members.map(key => phase(nodes.get(key)));
    const text = el("span", title, "band-name");
    const counts = ["running", "waiting", "failed", "success"].flatMap(step => {
      const count = statuses.filter(value => value === step).length;
      if (!count) return [];
      const badge = el("span", `${phases[step].symbol} ${count}`, "band-count");
      badge.dataset.phase = step;
      badge.title = `${count} ${phases[step].label.toLowerCase()}`;
      badge.setAttribute("aria-label", badge.title);
      return [badge];
    });
    button.replaceChildren(text, ...counts);
    button.title = title;
    button.classList.add(model.shells ? "shell-group-header" : "band-header");
  }
}
function paintView() {
  world.style.transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.k})`;
  viewport.style.backgroundPosition = `${zoom.x % 24}px ${zoom.y % 24}px`;
  $("zoom").value = `${Math.round(zoom.k * 100)}%`;
  if (!bounds) return;
  const ctx = minimap.getContext("2d"), css = getComputedStyle(document.documentElement);
  const {width: w, height: h} = minimap;
  const k = Math.min((w - 14) / bounds.w, (h - 14) / bounds.h);
  const dx = (w - bounds.w * k) / 2 - bounds.x * k;
  const dy = (h - bounds.h * k) / 2 - bounds.y * k;
  miniProject = {k, dx, dy};
  ctx.clearRect(0, 0, w, h);
  for (const [id, p] of positions) {
    if (hiddenNodes.has(id)) continue;
    ctx.fillStyle = css.getPropertyValue(`--state-${phase(nodes.get(id))}`);
    ctx.fillRect(dx + p.x * k, dy + p.y * k, p.w * k, p.h * k);
  }
  ctx.strokeStyle = css.getPropertyValue("--muted");
  ctx.strokeRect(dx - zoom.x / zoom.k * k, dy - zoom.y / zoom.k * k,
    viewport.clientWidth / zoom.k * k, viewport.clientHeight / zoom.k * k);
}
function fit(readable = false) {
  if (!bounds) return;
  const w = viewport.clientWidth, h = viewport.clientHeight, top = w <= 1050 ? 136 : 100;
  const widthScale = Math.min(1.25, (w - 55) / bounds.w);
  const heightScale = (h - top - 128) / bounds.h;
  const k = Math.max(.05, Math.min(widthScale, readable === true ? Math.max(.72, heightScale) : heightScale));
  Object.assign(zoom, {k, x: (w - bounds.w * k) / 2 - bounds.x * k,
    y: top + Math.max(0, (h - top - 128 - bounds.h * k) / 2) - bounds.y * k});
  paintView();
}
function scale(factor, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
  const k = Math.min(2.5, Math.max(Math.min(.15, zoom.k), zoom.k * factor));
  zoom.x = x - (x - zoom.x) * k / zoom.k;
  zoom.y = y - (y - zoom.y) * k / zoom.k;
  zoom.k = k;
  paintView();
}
function select(id) {
  selected = id;
  renderSelection();
}
function renderSelection() {
  if (!state) return;
  const node = nodes.get(selected), group = groups.get(selected), link = links.get(selected);
  const title = node?.title ?? group?.title ?? (link ? "Observed relationship" : "Session overview");
  $("selection").textContent = title;
  $("clear").hidden = !selected;
  let detail = "Select an agent, command, group, or arrow to inspect it.";
  if (node?.kind === "session") detail = `${node.status}. Shell work without an agent ID is attributed to the session.`;
  if (node?.kind === "agent") detail = `${node.status}. ${linkOwner(node.id)}`;
  if (node?.kind === "shell") detail = `${node.status}${node.exitCode == null ? "" : ` · Exit code ${node.exitCode}`}. ` +
    `${linkOwner(node.id)} ${node.label ? "Recorded shell description. " : "No shell description shown. "}` +
    "Command text and output are not sent to this page.";
  if (node?.kind === "session" && node.sessionName) detail = `${node.sessionName}. ${detail}`;
  if (node?.attention) detail = `Waiting for ${node.attention.toLowerCase()}. Respond in the Agency console. ${detail}`;
  if (node?.lastActivity) detail += ` Last event: ${new Date(node.lastActivity).toLocaleTimeString()}.`;
  if (group?.shells) detail = `${group.members.length} observed shell tasks from this conductor's band. ` +
    "This group has one summary link; each shell's Inspector still shows its recorded owner.";
  else if (group) detail = group.band ? `${group.members.length} observed nodes from the same Agency session. ` +
    "Unlinked work belongs to this session, but its immediate owner is unknown." :
    selected.startsWith("unlinked-") ? "No supported owner event links these roots to another node." :
      `${group.roots.length} explicitly linked subagent(s), with their observed work.`;
  if (link?.summary) detail = `${nodes.get(link.from).title} → Shell work. ` +
    "Summary link for the band, not an individual owner link.";
  else if (link) detail = `${nodes.get(link.from).title} → ${nodes.get(link.to).title}. ` +
    `${link.shell ? "Observed shell owner." : "Observed agent owner."} The line reflects the destination's state, not traffic.`;
  $("details").textContent = detail;
  const commands = [...nodes.values()].filter(n => n.kind === "shell");
  const terminal = commands.filter(cmd => ["Completed", "Failed", "Stopped"].includes(cmd.status)).length;
  $("counts").replaceChildren(...[`${[...nodes.values()].filter(n => n.kind === "agent").length} subagents`, `${commands.length} shell`,
    `${terminal} shell ended`].map(value => el("span", value)));

  for (const [id, {card, pin}] of cards) {
    card.setAttribute("aria-current", String(id === selected));
    updatePin(id, nodes.get(id).title, pin);
  }
  for (const [id, {button, pin}] of frames) {
    button.setAttribute("aria-pressed", String(id === selected));
    updatePin(id, groups.get(id).title, pin);
  }
  for (const [id, {item}] of wires) item.setAttribute("aria-pressed", String(id === selected));
  const activityScope = group ? new Set(group.members) : link?.summary ? new Set(groups.get(link.to).members) :
    link ? new Set([link.from, link.to]) :
    node ? new Set([selected]) : null;
  const noteworthy = row => row.outcome?.startsWith("Waiting") || /^(Failed|Could not start)/.test(row.outcome ?? "");
  const rows = state.recent.filter(e => (!activityScope || activityScope.has(e.node) ||
    activityScope.has(e.owner)) && (showRoutine || !e.routine || noteworthy(e)));
  rows.sort((a, b) => Number(b.outcome?.startsWith("Waiting") ?? false) -
    Number(a.outcome?.startsWith("Waiting") ?? false));
  $("activity").replaceChildren(...rows.map(entry => {
    const actor = nodes.get(entry.owner ?? entry.node);
    const row = el("li", entry.activity === "Subagent" && actor ? actor.title : entry.activity);
    if (entry.outcome) {
      const approval = entry.outcome === "Running" && nodes.get(entry.node)?.attention;
      const status = approval ? `Waiting · ${approval.toLowerCase()}` : entry.outcome;
      const outcome = el("span", status, "activity-outcome");
      outcome.dataset.phase = status.startsWith("Waiting") ? "waiting" :
        noteworthy(entry) ? "failed" :
          ({Completed: "success", Succeeded: "success", Running: "running"}[status] ?? "quiet");
      row.append(outcome);
    }
    const time = entry.time ? new Date(entry.time).toLocaleTimeString() : "Time unavailable";
    row.append(el("small", `${time} · ${entry.activity === "Subagent" && actor ? "Subagent" : actor?.title ?? "Owner unavailable"}`));
    return row;
  }));
  if (!rows.length) $("activity").append(el("li", "No recent events for this selection."));
}
function linkOwner(id) {
  const link = links.get(`edge-${id}`);
  return link ? `Owner: ${nodes.get(link.from).title}.` : "Owner link not observed.";
}
function updatePin(id, title, pin) {
  const value = pinned(id);
  pin.textContent = value ? "◆" : "◇";
  pin.title = `${value ? "Unpin" : "Pin"} ${title}`;
  pin.setAttribute("aria-label", pin.title);
  pin.setAttribute("aria-pressed", String(value));
}

viewport.addEventListener("pointerdown", event => {
  if (event.button !== 0 || drag || event.target.closest(".pin,.fold,.edge-item")) return;
  const id = event.target.closest("[data-drag]")?.dataset.drag;
  if (id && (pinned(id) || [...groups.values()].some(group => pinned(group.id) &&
      group.members.includes(groups.get(id)?.roots[0] ?? id)))) return;
  const members = (groups.get(id)?.members || (id ? [id] : [])).filter(key => positions.has(key));
  if (members.some(key => pinned(key) || heldInGroup(key))) return;
  const plan = bandPlans.get(id);
  drag = {id, pointer: event.pointerId, x: event.clientX, y: event.clientY,
    vx: zoom.x, vy: zoom.y, plan: plan && {...plan},
    members: members.map(key => [key, {...positions.get(key)}])};
});
window.addEventListener("pointermove", event => {
  if (!drag || drag.pointer !== event.pointerId) return;
  const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  viewport.classList.add("dragging");
  if (drag.id) {
    for (const [key, p] of drag.members) positions.set(key, {...p, x: p.x + dx / zoom.k, y: p.y + dy / zoom.k});
    if (drag.plan) {
      const plan = bandPlans.get(drag.id);
      const move = rect => ({...rect, x: rect.x + dx / zoom.k, y: rect.y + dy / zoom.k});
      plan.rect = move(drag.plan.rect);
      plan.laneY = drag.plan.laneY + dy / zoom.k;
      if (drag.plan.shellPlan) {
        const {rect, entry, laneY, id} = drag.plan.shellPlan;
        plan.shellPlan = {id, rect: move(rect), entry: move(entry), laneY: laneY + dy / zoom.k};
      }
    }
  } else {
    zoom.x = drag.vx + dx;
    zoom.y = drag.vy + dy;
  }
  if (!frameId) frameId = requestAnimationFrame(() => {
    frameId = null;
    if (drag?.id) draw(); else paintView();
  });
});
function endDrag(event) {
  if (!drag || drag.pointer !== event.pointerId) return;
  if (drag.moved) {
    viewport.addEventListener("click", suppressClick, {capture: true, once: true});
    setTimeout(() => viewport.removeEventListener("click", suppressClick, true), 0);
    if (drag.id) {
      const moving = new Set(drag.members.map(([id]) => id));
      const others = [...positions].filter(([id]) => !moving.has(id) &&
        (!hiddenNodes.has(id) || pinned(id) || heldInGroup(id))).map(([, p]) => p);
      if (event.type === "pointercancel" || drag.members.some(([id]) =>
        !hiddenNodes.has(id) && others.some(other => overlaps(positions.get(id), other, 8)))) {
        for (const [id, rect] of drag.members) positions.set(id, rect);
        if (drag.plan) Object.assign(bandPlans.get(drag.id), drag.plan);
      }
      draw();
    }
  }
  drag = null;
  viewport.classList.remove("dragging");
  if (needsLayout) refresh();
}
function suppressClick(event) { event.stopPropagation(); }
window.addEventListener("pointerup", endDrag);
window.addEventListener("pointercancel", endDrag);
viewport.addEventListener("wheel", event => {
  event.preventDefault();
  if (drag) return;
  const rect = viewport.getBoundingClientRect();
  scale(event.deltaY < 0 ? 1.14 : 1 / 1.14, event.clientX - rect.left, event.clientY - rect.top);
}, {passive: false});
viewport.addEventListener("keydown", event => {
  if (event.target !== viewport) return;
  const delta = {ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40]}[event.key];
  if (!delta) return;
  event.preventDefault();
  zoom.x += delta[0];
  zoom.y += delta[1];
  paintView();
});
$("in").onclick = () => scale(1.2);
$("out").onclick = () => scale(1 / 1.2);
$("fit").onclick = fit;
$("layout").onclick = () => {
  if (!state || drag) return;
  const held = new Set([...groups.values()].filter(g => pinned(g.id)).flatMap(g => g.members));
  for (const id of Object.keys(custom)) if (!pinned(id) && !held.has(id)) delete custom[id];
  persist();
  needsLayout = true;
  refresh();
  fit();
};
$("clear").onclick = () => select(null);
$("show-shells").checked = showShells;
$("group-shells").checked = groupShells;
$("group-shells").disabled = !showShells;
$("show-shells").onchange = event => {
  showShells = event.target.checked;
  $("group-shells").disabled = !showShells;
  save("orchestra.showShells", showShells);
  needsLayout = true;
  if (state) refresh();
};
$("group-shells").onchange = event => {
  groupShells = event.target.checked;
  save("orchestra.groupShells", groupShells);
  needsLayout = true;
  if (state) {
    refresh();
    fit(true);
  }
};
$("routine-activity").checked = showRoutine;
$("routine-activity").onchange = event => {
  showRoutine = event.target.checked;
  save("orchestra.showRoutine", showRoutine);
  renderSelection();
};
$("collapse").onclick = () => {
  for (const id of groups.keys()) collapsed.add(id);
  persist();
  needsLayout = true;
  refresh();
  fit();
  renderSelection();
};
$("expand").onclick = () => {
  for (const id of groups.keys()) collapsed.delete(id);
  persist();
  needsLayout = true;
  refresh();
  fit();
  renderSelection();
};
$("minimap").onclick = event => {
  if (!miniProject || event.detail === 0) return fit();
  const rect = minimap.getBoundingClientRect(), {k, dx, dy} = miniProject;
  const x = ((event.clientX - rect.left) * minimap.width / rect.width - dx) / k;
  const y = ((event.clientY - rect.top) * minimap.height / rect.height - dy) / k;
  zoom.x = viewport.clientWidth / 2 - x * zoom.k;
  zoom.y = viewport.clientHeight / 2 - y * zoom.k;
  paintView();
};
const html = document.documentElement;
function applyTheme(theme) {
  html.dataset.theme = theme;
  $("theme").setAttribute("aria-checked", String(theme === "light"));
  $("theme").title = theme === "light" ? "Switch to DeepSeaFoam" : "Switch to Harbor Daylight";
  paintView();
}
applyTheme(read("orchestra.theme") === "light" ? "light" : "dark");
$("theme").onclick = () => {
  const theme = html.dataset.theme === "light" ? "dark" : "light";
  applyTheme(theme);
  save("orchestra.theme", theme);
};
let motion = reduced.matches ? false : read("orchestra.motion") !== false;
const motionStates = [...$("motion-states").querySelectorAll("input")];
const disabledMotion = read("orchestra.disabledMotion");
for (const input of motionStates) {
  input.checked = !Array.isArray(disabledMotion) || !disabledMotion.includes(input.value);
}
function applyMotion() {
  const paused = !motion || document.hidden;
  world.classList.toggle("paused", paused);
  world.dataset.noMotion = motionStates.filter(input => !input.checked).map(input => input.value).join(" ");
  $("motion").textContent = motion ? "Pause motion" : "Play motion";
}
$("motion-states").addEventListener("change", () => {
  applyMotion();
  save("orchestra.disabledMotion", world.dataset.noMotion.split(" ").filter(Boolean));
});
$("motion").onclick = () => {
  motion = !motion;
  save("orchestra.motion", motion);
  applyMotion();
};
reduced.addEventListener("change", () => {
  motion = !reduced.matches && read("orchestra.motion") !== false;
  applyMotion();
});
new ResizeObserver(paintView).observe(viewport);
applyMotion();

function mergeSessions(sessions) {
  const items = [], recent = [];
  sessions.forEach((session, index) => {
    const sourceId = index + 1;
    const key = value => value == null ? null : `${index + 1}:${value}`;
    const sessionName = session.sessionName || `Unnamed session ${sourceId}`;
    items.push({id: key(0), sourceId, kind: "session", parent: null, sessionName,
      title: session.rootName || sessionName, status: session.root, attention: session.rootAttention});
    for (const agent of session.nodes) items.push({...agent, id: key(agent.key), sourceId, parent: key(agent.parent),
      kind: "agent", title: agent.name || `Unnamed subagent ${agent.key}`});
    for (const cmd of session.commands) items.push({...cmd, id: key(cmd.key), sourceId, parent: key(cmd.parent),
      kind: "shell", title: cmd.label ?? `${cmd.shell} · No description (#${cmd.key.slice(1)})`});
    for (const entry of session.recent) recent.push({...entry, node: key(entry.node), owner: key(entry.owner)});
  });
  const time = entry => entry.time ? Date.parse(entry.time) : 0;
  const waiting = entry => Number(entry.outcome?.startsWith("Waiting") ?? false);
  recent.sort((a, b) => waiting(b) - waiting(a) || time(b) - time(a));
  return {items, recent, source: sessions.some(s => s.source === "Catching up") ? "Catching up" : "Watching"};
}
function applyScope() {
  const {items, recent} = snapshot;
  const available = items.filter(n => n.kind === "session");
  if (scope && !available.some(n => n.id === scope)) {
    scope = "";
    restoreScope();
  }
  const options = [["", "Shared canvas"], ...available.map(n => [n.id, n.sessionName])];
  const picker = $("scope");
  if (JSON.stringify(options) !== picker.dataset.options) {
    picker.replaceChildren(...options.map(([id, title]) => new Option(title, id)));
    picker.dataset.options = JSON.stringify(options);
  }
  picker.value = scope;
  const source = available.find(item => item.id === scope)?.sourceId;
  const members = items.filter(n => !source || n.sourceId === source);
  const keys = new Set(members.map(n => n.id));
  state = {...snapshot, items: members, recent: recent.filter(entry =>
    keys.has(entry.node) || keys.has(entry.owner)).slice(0, 50)};
  refresh();
}
$("scope").onchange = () => {
  if (!snapshot || drag) {
    $("scope").value = scope;
    return;
  }
  persist();
  scope = $("scope").value;
  restoreScope();
  applyScope();
};

async function update() {
  if (document.hidden || request) return;
  request = new AbortController();
  const deadline = setTimeout(() => request?.abort(), 2500);
  try {
    const response = await fetch("/state", {signal: request.signal});
    if (!response.ok) throw new Error("Viewer unavailable");
    const next = await response.json(), sessions = next.sessions ?? [next];
    const nextSignature = JSON.stringify(sessions);
    const warnings = [["Unavailable", s => s.source === "Unavailable"],
      ["Partial history", s => s.limitedHistory], ["Display limit reached", s => s.nodeLimitReached || s.commandLimitReached]]
      .filter(([, check]) => sessions.some(check)).map(([label]) => label);
    $("mode").textContent = sessions[0].demo ? "Synthetic demo" : "Local";
    $("connection").textContent = [`${sessions.length} source${sessions.length === 1 ? "" : "s"}`,
      `${sessions.reduce((sum, s) => sum + s.nodes.length, 0)} subagents`,
      `${sessions.reduce((sum, s) => sum + s.commands.length, 0)} shell`, ...warnings].join(" · ");
    if (signature !== nextSignature) {
      const identity = sessions.map(s => s.layoutId).join("/");
      if (layoutId !== identity) {
        drag = null;
        viewport.classList.remove("dragging");
        layoutId = identity;
        const saved = read("orchestra.layout");
        savedScopes = saved?.id === layoutId ? saved.scopes ?? {"": {custom: saved.custom}} : {};
        restoreScope();
      }
      snapshot = mergeSessions(sessions);
      signature = nextSignature;
      applyScope();
    }
  } catch {
    if (!document.hidden) $("connection").textContent = "Local viewer disconnected; showing the last snapshot.";
  } finally {
    clearTimeout(deadline);
    request = null;
    if (!document.hidden) timer = setTimeout(update, 1000);
  }
}
document.addEventListener("visibilitychange", () => {
  clearTimeout(timer);
  applyMotion();
  if (document.hidden) request?.abort();
  else update();
});
update();
