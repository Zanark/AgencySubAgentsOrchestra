"use strict";

const $ = id => document.getElementById(id);
const viewport = $("viewport");
const world = $("world");
const minimap = $("minimap").firstElementChild;
const SHELL = {w: 224, h: 84}, AGENT = {w: 320, h: 118}, CONDUCTOR = {w: 400, h: 146}, PAD = 24;
const TREE_X_GAP = SHELL.w / 2, TREE_Y_GAP = SHELL.h / 2;
const CONTROL_STEP = AGENT.w + TREE_X_GAP;
const cardSize = node => node.kind === "session" ? CONDUCTOR : node.kind === "shell" ? SHELL : AGENT;
const sideOf = status => ({failed: -1, success: 1}[status] ?? 0);
const zoom = {x: 0, y: 0, k: 1};
const cards = new Map(), frames = new Map(), wires = new Map(), successSpines = new Map();
let positions = new Map(), custom = {}, nodes = new Map(), groups = new Map(), links = new Map();
let bandPlans = new Map();
let hoveredSection;
const handlesAt = new Map();
let state, snapshot, signature, topology, layoutId, selected, drag, request, miniProject, bounds, frameId;
let scope = "", savedScopes = {}, hiddenNodes = new Set(), collapsed = new Set(), visiblePoints = [];
let expandedAggregates = new Set();
let needsLayout = false, didFit = false;
let autoAlign = read("orchestra.autoAlign") !== false;
let showShells = read("orchestra.showShells") !== false;
let groupShells = read("orchestra.groupShells") === true;
let groupFailures = read("orchestra.groupFailures") === true;
let showRoutine = read("orchestra.showRoutine") === true;
const cardFilters = window.orchestraCardFilters?.create({onChange() {
  needsLayout = true;
  if (state && cardFilters) refresh();
}});
if (cardFilters) $("theme").before(cardFilters.element);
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
function roleCategory(node) {
  if (node.kind === "session") return "conductor";
  if (node.kind === "shell") return node.shell === "Bash" ? "bash" : "powershell";
  return nodes.get(node.parent)?.kind === "session" ? "agent" : "subagent";
}
function matchesFilters(node) {
  return (node.kind !== "shell" || showShells) && (cardFilters?.allows(roleCategory(node), phase(node)) ?? true);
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
  savedScopes[scope] = {custom, collapsed: [...collapsed], expandedAggregates: [...expandedAggregates]};
  save("orchestra.layout", {id: layoutId, scopes: savedScopes});
}
function restoreScope() {
  const saved = savedScopes[scope];
  custom = saved?.custom ?? {};
  collapsed = new Set(saved?.collapsed ?? []);
  expandedAggregates = new Set(saved?.expandedAggregates ?? []);
  positions.clear();
  bandPlans.clear();
  topology = null;
  selected = null;
  didFit = false;
}
function folded(id) {
  return groups.get(id)?.aggregate ? !expandedAggregates.has(id) : collapsed.has(id);
}
function setFolded(id, value) {
  const states = groups.get(id)?.aggregate ? expandedAggregates : collapsed;
  if (groups.get(id)?.aggregate ? !value : value) states.add(id); else states.delete(id);
}
function pinButton(id) {
  const pin = el("button", "◇", "pin");
  pin.type = "button";
  pin.addEventListener("click", () => {
    const p = positions.get(id);
    custom[id] = {...custom[id], ...(p ? {x: p.x, y: p.y} : {}), pinned: !pinned(id)};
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
  if (group.aggregate) outline.dataset.aggregate = group.aggregate;
  const handle = el("div", undefined, group.aggregate ? "aggregate-card" : "group-label");
  if (group.aggregate) {
    handle.dataset.aggregate = group.aggregate;
    handle.dataset.id = id;
  } else {
    handle.dataset.drag = id;
    handle.addEventListener("pointerenter", () => { hoveredSection = id; highlightSection(); });
    handle.addEventListener("pointerleave", () => {
      if (hoveredSection === id) hoveredSection = null;
      highlightSection();
    });
    handle.addEventListener("focusin", () => { hoveredSection = id; highlightSection(); });
    handle.addEventListener("focusout", event => {
      if (!handle.contains(event.relatedTarget) && hoveredSection === id) hoveredSection = null;
      highlightSection();
    });
  }
  const button = el("button", group.title);
  button.type = "button";
  const pin = pinButton(id);
  const fold = el("button", "−", "fold");
  fold.type = "button";
  const toggle = () => {
    setFolded(id, !folded(id));
    if (group.aggregate) selected = id;
    persist();
    needsLayout = true;
    refresh();
  };
  if (group.aggregate) {
    button.addEventListener("click", toggle);
    handle.append(button);
  } else {
    button.classList.add("section-title");
    handle.addEventListener("click", event => {
      if (!event.target.closest(".fold,.pin")) select(id);
    });
    fold.addEventListener("click", toggle);
    handle.append(button, fold, pin);
  }
  $("groups").append(outline);
  $("group-labels").append(handle);
  return {outline, handle, button, pin, fold};
}
function makeWire(id, relation) {
  const path = svg("path", `edge${relation.shell ? " shell-edge" : ""}`);
  const flow = svg("path", "flow");
  flow.setAttribute("pathLength", "100");
  const tip = svg("path", "arrow-glow");
  tip.setAttribute("d", "M-12 -6.75 L1.5 0 -12 6.75 -9 0 Z");
  tip.setAttribute("aria-hidden", "true");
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
    item.dataset.phase = relation.aggregate === "failed" ? "failed" : "quiet";
    if (relation.aggregate !== "failed") path.setAttribute("marker-end", "url(#arrow-quiet)");
  } else {
    item.dataset.phase = phase(nodes.get(relation.to));
  }
  item.setAttribute("role", "button");
  item.setAttribute("tabindex", "0");
  item.append(path, flow, tip, gate, hit);
  item.addEventListener("click", () => select(id));
  item.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      select(id);
    }
  });
  $("links").append(item);
  return {item, path, flow, tip, gate, hit};
}

function positionArrowGlow(path, tip, distance, travel) {
  const length = path.getTotalLength();
  if (!length) return;
  const end = path.getPointAtLength(length);
  const before = path.getPointAtLength(Math.max(0, length - 2));
  const angle = Math.atan2(end.y - before.y, end.x - before.x) * 180 / Math.PI;
  tip.setAttribute("transform", `translate(${end.x} ${end.y}) rotate(${angle})`);
  if (distance !== undefined) tip.style.setProperty("--tip-delay", .74 * (distance + length) / travel);
  else tip.style.removeProperty("--tip-delay");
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
    const aggregates = [];
    for (const owner of group.members) {
      const buckets = {shell: [], failed: []};
      for (const child of children.get(owner) ?? []) {
        const node = nodes.get(child);
        if (!matchesFilters(node)) continue;
        if (groupFailures && phase(node) === "failed") buckets.failed.push(child);
        else if (groupShells && node.kind === "shell") buckets.shell.push(child);
      }
      for (const [type, members] of Object.entries(buckets)) {
        if (!members.length) continue;
        const aggregate = grouping(`aggregate-${type}-${owner}`, type === "shell" ? "Shell work" : "Failed work", members);
        Object.assign(aggregate, {aggregate: type, owner});
        aggregates.push(aggregate);
        links.set(`edge-${aggregate.id}`, {from: owner, to: aggregate.id, shell: type === "shell", summary: true,
          aggregate: type});
      }
    }
    return {root, unlinkedGroup, group, aggregates};
  });
  for (const [id, kids] of children) {
    const agents = kids.filter(key => nodes.get(key).kind === "agent");
    if (agents.length) grouping(`group-${id}`, `SUBAGENTS · ${nodes.get(id).title}`, agents);
  }
  return {children, bands};
}

function hiddenForGroups(includeFilters = true) {
  const hidden = new Set([...groups.values()].filter(g => folded(g.id)).flatMap(g => g.members));
  if (includeFilters) for (const [id, node] of nodes) if (!matchesFilters(node)) hidden.add(id);
  return hidden;
}

function treePlan(id, size, branches) {
  const left = [], middle = [], right = [];
  for (const {side, plan} of branches) {
    (side < 0 ? left : side > 0 ? right : middle).push(plan);
  }
  const span = plans => plans.reduce((width, plan) => width + plan.right - plan.left, 0) +
    Math.max(0, plans.length - 1) * TREE_X_GAP;
  const y = (size === CONDUCTOR ? CONDUCTOR.h : size.w ? AGENT.h : 0) + TREE_Y_GAP;
  function pack(plans, cursor) {
    return plans.map(plan => {
      const x = cursor - plan.left;
      cursor += plan.right - plan.left + TREE_X_GAP;
      return {plan, x, y};
    });
  }
  const center = middle.length === 1 ? [{plan: middle[0], x: 0, y}] : pack(middle, -span(middle) / 2);
  const leftLimit = Math.min(-size.w / 2, ...center.map(child => child.x + child.plan.left)) - TREE_X_GAP;
  const rightLimit = Math.max(size.w / 2, ...center.map(child => child.x + child.plan.right)) + TREE_X_GAP;
  const children = [...pack(left, leftLimit - span(left)), ...center, ...pack(right, rightLimit)];
  return {id, size, children, left: Math.min(-size.w / 2, ...children.map(c => c.x + c.plan.left)),
    right: Math.max(size.w / 2, ...children.map(c => c.x + c.plan.right)),
    bottom: Math.max(size.h, ...children.map(c => c.y + c.plan.bottom))};
}

function autoLayout({children, bands}, preservePositions) {
  const hidden = hiddenForGroups();
  const held = new Set([...groups.values()].filter(g => pinned(g.id)).flatMap(g => g.members));
  const shifts = new Map();
  for (const group of groups.values()) {
    const saved = custom[group.id];
    if (group.band || group.aggregate || !Number.isFinite(saved?.dx) || !Number.isFinite(saved?.dy)) continue;
    for (const id of group.members) {
      const shift = shifts.get(id) ?? {x: 0, y: 0};
      shifts.set(id, {x: shift.x + saved.dx, y: shift.y + saved.dy});
    }
  }
  const previous = positions;
  const foldedCards = hiddenForGroups(false);
  const aggregatePositions = new Map();
  if (preservePositions) {
    for (const {aggregatePlans} of bandPlans.values()) {
      for (const {id, entry} of aggregatePlans) {
        const group = groups.get(id);
        if (group && !foldedCards.has(group.owner)) {
          aggregatePositions.set(id, entry);
        }
      }
    }
  }
  positions = new Map();
  for (const [id, node] of nodes) {
    const saved = custom[id];
    if ((pinned(id) || held.has(id)) && Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
      positions.set(id, {x: saved.x, y: saved.y, ...cardSize(node)});
    } else if (preservePositions && previous.has(id)) {
      positions.set(id, previous.get(id));
    }
  }
  const obstacles = [...positions].filter(([id]) => preservePositions || !hidden.has(id)).map(([, rect]) => rect);
  obstacles.push(...aggregatePositions.values());
  function place(id, size, x, y, floor) {
    const existing = positions.get(id) ?? aggregatePositions.get(id);
    if (existing) return existing;
    const shift = shifts.get(id) ?? {x: 0, y: 0};
    const rect = {x: x + shift.x, y: Math.max(y + shift.y, floor), ...size};
    let blockers;
    while ((blockers = obstacles.filter(other => overlaps(rect, other, TREE_X_GAP, TREE_Y_GAP))).length) {
      rect.y = Math.max(...blockers.map(other => other.y + other.h + TREE_Y_GAP));
    }
    if (nodes.has(id)) positions.set(id, rect);
    obstacles.push(rect);
    return rect;
  }
  bandPlans = new Map();
  let bandY = 0;
  for (const {root, group, unlinkedGroup, aggregates} of bands) {
    const saved = custom[group.id];
    const x = Number.isFinite(saved?.sectionX) ? saved.sectionX : 0;
    const top = Number.isFinite(saved?.sectionY) ? saved.sectionY : bandY;
    const controls = [unlinkedGroup?.id, ...group.members.filter(id => children.get(id)?.some(
      child => nodes.get(child).kind === "agent")).map(id => `group-${id}`)].filter(Boolean);
    const aggregatePlans = [];
    const byOwner = new Map(), grouped = new Set();
    for (const aggregate of aggregates) {
      if (foldedCards.has(aggregate.owner)) continue;
      if (!byOwner.has(aggregate.owner)) byOwner.set(aggregate.owner, []);
      byOwner.get(aggregate.owner).push(aggregate);
      for (const id of aggregate.roots) grouped.add(id);
    }
    const priority = id => ({waiting: 0, running: 1}[phase(nodes.get(id))] ?? 2);
    const branch = id => ({side: sideOf(phase(nodes.get(id))), plan: planNode(id)});
    function planNode(id) {
      const direct = (children.get(id) ?? []).filter(child => !grouped.has(child) && !foldedCards.has(child))
        .sort((a, b) => priority(a) - priority(b)).map(branch);
      for (const aggregate of byOwner.get(id) ?? []) {
        const members = folded(aggregate.id) ? [] : aggregate.roots.filter(child => !hidden.has(child)).map(branch);
        const side = aggregate.aggregate === "failed" ? -1 :
          aggregate.roots.every(child => phase(nodes.get(child)) === "success") ? 1 : 0;
        direct.push({side, plan: treePlan(aggregate.id, SHELL, members)});
      }
      const size = hidden.has(id) ? {w: 0, h: 0} : cardSize(nodes.get(id));
      return treePlan(id, size, direct);
    }
    const trees = folded(group.id) ? [] : [planNode(root),
      ...(unlinkedGroup?.roots ?? []).filter(id => !foldedCards.has(id)).map(planNode)];
    const left = Math.min(-AGENT.w / 2, ...trees.map(plan => plan.left));
    const right = Math.max(AGENT.w / 2, ...trees.map(plan => plan.right));
    const width = Math.max(right - left + 2 * PAD, 2 * PAD + 3 * CONTROL_STEP);
    const axis = x + PAD - left + (width - (right - left + 2 * PAD)) / 2;
    let bottom = top + 56 + Math.ceil(controls.length / 3) * 32;
    function placeTree(plan, cx, y, floor = -Infinity) {
      const {id, size} = plan;
      const group = groups.get(id);
      const entry = size.w ? place(id, size, cx - size.w / 2, y, floor) : null;
      const childFloor = entry ? entry.y + entry.h + TREE_Y_GAP : floor;
      const contents = entry ? [entry] : [];
      for (const child of plan.children) {
        contents.push(...placeTree(child.plan, cx + child.x, y + child.y, childFloor));
      }
      if (group?.aggregate) {
        const rect = !folded(id) && union(contents);
        aggregatePlans.push({id, entry, rect: rect && {x: rect.x - 10, y: rect.y - 10,
          w: rect.w + 20, h: rect.h + 20}});
      }
      return contents;
    }
    for (const tree of trees) {
      const rects = placeTree(tree, axis, bottom);
      bottom = Math.max(bottom + tree.bottom, ...rects.map(rect => rect.y + rect.h)) + TREE_Y_GAP;
    }
    const rect = {x, y: top, w: width, h: bottom - top + PAD};
    bandPlans.set(group.id, {rect, controls, aggregatePlans});
    bandY = Math.max(bandY, rect.y + rect.h + SHELL.h);
  }
}

function overlaps(a, b, xGap = 0, yGap = xGap) {
  return a.x < b.x + b.w + xGap && a.x + a.w + xGap > b.x &&
    a.y < b.y + b.h + yGap && a.y + a.h + yGap > b.y;
}

function refresh(forceAlign = false) {
  if (drag) {
    needsLayout = true;
    return;
  }
  const model = buildModel();
  const structure = JSON.stringify([[...nodes.values()].map(n => [n.id, n.kind, phase(n)]), [...links.values()]]);
  if (topology !== structure || needsLayout) {
    autoLayout(model, !autoAlign && !forceAlign);
    topology = structure;
    sync(cards, nodes, makeCard);
    sync(frames, groups, makeGroup);
    sync(wires, links, makeWire);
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
    card.role.textContent = {conductor: "Conductor", agent: "Agent", subagent: "Subagent",
      powershell: node.shell, bash: node.shell}[roleCategory(node)];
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
  if (y2 > y1 + 10) {
    const start = x1 + Math.max(-a.w * .34, Math.min(a.w * .34, (x2 - x1) / 3));
    const bend = y1 + (y2 - y1) / 2;
    return `M${start},${y1} C${start},${bend} ${x2},${bend} ${x2},${y2}`;
  }
  if (a.x + a.w < b.x || b.x + b.w < a.x) {
    const side = b.x > a.x ? 1 : -1;
    const end = b.x + (side === 1 ? -4 : b.w + 4);
    const start = a.x + (side === 1 ? a.w + 3 : -3);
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

function sharedSuccessRoutes(routes) {
  const byOwner = new Map(), active = new Set();
  for (const [id, {edge, from, to}] of routes) {
    if (edge.summary || !edge.shell || phase(nodes.get(edge.to)) !== "success" ||
      to.x < from.x + from.w + 12 || to.y < from.y + from.h + 12) continue;
    if (!byOwner.has(edge.from)) byOwner.set(edge.from, []);
    byOwner.get(edge.from).push({id, from, to});
  }
  for (const [owner, branches] of byOwner) {
    if (branches.length < 2) continue;
    const {from} = branches[0];
    const x = from.x + from.w / 2, y = from.y + from.h + 3;
    const elbow = Math.min(y + TREE_Y_GAP / 2, ...branches.map(({to}) => (y + to.y) / 2));
    const last = Math.max(...branches.map(({to}) => to.x + to.w / 2));
    const travel = Math.max(...branches.map(({to}) => to.x + to.w / 2 - x + to.y - 4 - y)) + 48;
    let shared = successSpines.get(owner);
    if (!shared) {
      const item = svg("g", "edge-item success-spine");
      item.dataset.phase = "success";
      item.setAttribute("aria-hidden", "true");
      const path = svg("path", "edge"), flow = svg("path", "flow");
      item.append(path, flow);
      $("links").prepend(item);
      shared = {item, path, flow};
      successSpines.set(owner, shared);
    }
    active.add(owner);
    const trunk = `M${x},${y} V${elbow} H${last}`;
    shared.path.setAttribute("d", trunk);
    shared.flow.setAttribute("d", trunk);
    shared.item.style.setProperty("--tree-travel", travel);
    for (const {id, to} of branches) {
      const branchX = to.x + to.w / 2;
      const route = routes.get(id);
      route.d = `M${branchX},${elbow} V${to.y - 4}`;
      route.distance = elbow - y + branchX - x;
      route.travel = travel;
      route.spine = shared;
    }
  }
  for (const [owner, shared] of successSpines) if (!active.has(owner)) {
    shared.item.remove();
    successSpines.delete(owner);
  }
}

function draw() {
  hiddenNodes = hiddenForGroups();
  visiblePoints = [];
  handlesAt.clear();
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
    const shut = folded(id);
    group.handle.hidden = obscured;
    handlesAt.set(id, {x, y});
    if (obscured) return;
    group.handle.toggleAttribute("data-folded", shut);
    box(group.handle, {x, y});
    group.fold.textContent = shut ? "+" : "−";
    group.fold.setAttribute("aria-expanded", String(!shut));
    group.fold.setAttribute("aria-label", `${shut ? "Expand" : "Collapse"} ${groups.get(id).title}`);
  }
  const entries = new Map();
  for (const [id, {rect, controls, aggregatePlans}] of bandPlans) {
    const shut = folded(id), {outline} = frames.get(id);
    const members = groups.get(id).members.filter(member => !hiddenNodes.has(member));
    const frame = union([rect, ...members.map(member => {
      const {x, y, w, h} = positions.get(member);
      return {x: x - PAD, y: y - PAD, w: w + 2 * PAD, h: h + 2 * PAD};
    })]);
    outline.hidden = shut;
    box(outline, frame);
    drawHandle(id, rect.x + 10, rect.y + 8, false);
    visibleFrames.push(shut ? {x: rect.x + 10, y: rect.y + 8, w: 300, h: 38} : frame);
    controls.forEach((key, index) => {
      frames.get(key).outline.hidden = true;
      const obscured = shut || [...groups.values()].some(parent => parent.id !== key &&
        folded(parent.id) && groups.get(key).roots.every(root => parent.members.includes(root)));
      const saved = custom[key];
      const offset = drag?.sectionControls?.has(key) ? drag.sectionShift : null;
      const x = Number.isFinite(saved?.headerX) ? saved.headerX : PAD + index % 3 * CONTROL_STEP;
      const y = Number.isFinite(saved?.headerY) ? saved.headerY : 42 + Math.floor(index / 3) * 32;
      drawHandle(key, rect.x + x + (offset?.x ?? 0), rect.y + y + (offset?.y ?? 0), obscured);
    });
    for (const plan of aggregatePlans) {
      entries.set(plan.id, plan.entry);
      const {outline, handle, button} = frames.get(plan.id);
      handle.hidden = false;
      box(handle, plan.entry);
      button.setAttribute("aria-expanded", String(Boolean(plan.rect)));
      outline.hidden = !plan.rect;
      if (plan.rect) box(outline, plan.rect);
    }
  }
  const grouped = new Set();
  for (const group of groups.values()) if (group.aggregate) {
    for (const id of group.roots) grouped.add(id);
    if (!entries.has(group.id)) {
      const {outline, handle} = frames.get(group.id);
      outline.hidden = handle.hidden = true;
    }
  }
  const routes = new Map();
  for (const [id, edge] of links) {
    const {item} = wires.get(id);
    if (!edge.summary) item.dataset.phase = phase(nodes.get(edge.to));
    const hidden = hiddenNodes.has(edge.from) || (edge.summary ?
      !entries.has(edge.to) : hiddenNodes.has(edge.to) || grouped.has(edge.to));
    const revealed = item.style.display === "none" && !hidden;
    item.style.display = hidden ? "none" : "";
    if (hidden) continue;
    item.setAttribute("aria-label", `${nodes.get(edge.from).title} to ${edge.summary ? groups.get(edge.to).title : nodes.get(edge.to).title}`);
    const from = positions.get(edge.from), to = edge.summary ? entries.get(edge.to) : positions.get(edge.to);
    routes.set(id, {edge, from, to, revealed, d: route(from, to)});
  }
  sharedSuccessRoutes(routes);
  const joins = [];
  for (const [id, {d, distance, travel, spine, revealed}] of routes) {
    const {path, flow, hit, tip, item} = wires.get(id);
    if (spine && (revealed || !item.classList.contains("success-branch"))) joins.push({flow, tip, spine});
    item.classList.toggle("success-branch", distance !== undefined);
    if (distance !== undefined) {
      flow.removeAttribute("pathLength");
      item.style.setProperty("--tree-distance", distance);
      item.style.setProperty("--tree-travel", travel);
    } else {
      flow.setAttribute("pathLength", "100");
    }
    for (const line of [path, flow, hit]) line.setAttribute("d", d);
    if (["waiting", "failed"].includes(item.dataset.phase)) positionGate(wires.get(id));
    if (["running", "success"].includes(item.dataset.phase)) positionArrowGlow(path, tip, distance, travel);
  }
  for (const {flow, tip, spine} of joins) {
    const [branch] = flow.getAnimations();
    const [arrow] = tip.getAnimations();
    const [trunk] = spine.flow.getAnimations();
    if (trunk?.startTime != null) {
      if (branch) branch.startTime = trunk.startTime;
      if (arrow) arrow.startTime = trunk.startTime;
    }
  }
  if (hiddenNodes.has(selected) || (links.has(selected) && wires.get(selected).item.style.display === "none") ||
      (groups.get(selected)?.aggregate && !entries.has(selected))) selected = null;
  bounds = union([...visiblePoints, ...visibleFrames]);
  $("collapse").disabled = ![...groups.keys()].some(id => !folded(id));
  $("expand").disabled = ![...groups.keys()].some(folded);
  updateGroups();
  highlightSection();
  paintView();
}

function highlightSection() {
  const active = drag?.moved && groups.has(drag.id) ? drag.id : hoveredSection;
  const section = groups.get(active);
  const members = new Set(section?.members ?? []);
  for (const [id, {card}] of cards) card.toggleAttribute("data-section-member", members.has(id));
  for (const [id, {outline, handle}] of frames) {
    const model = groups.get(id);
    if (model.aggregate) continue;
    const highlight = active === id && !handle.hidden;
    outline.toggleAttribute("data-highlighted", highlight);
    if (model.band) continue;
    const rects = model.members.filter(key => !hiddenNodes.has(key)).map(key => positions.get(key)).filter(Boolean);
    outline.hidden = !highlight || !rects.length;
    if (!outline.hidden) {
      const {x, y, w, h} = union(rects);
      box(outline, {x: x - PAD, y: y - PAD, w: w + 2 * PAD, h: h + 2 * PAD});
    }
  }
}

function updateGroups() {
  for (const [id, model] of groups) {
    const button = frames.get(id).button;
    if (model.aggregate) {
      const glyph = el("span", model.aggregate === "shell" ? ">_" : "✕", "glyph");
      glyph.setAttribute("aria-hidden", "true");
      const label = el("span", undefined, "aggregate-label");
      const owner = nodes.get(model.owner).title;
      label.append(el("strong", `${model.roots.length} ${model.aggregate === "shell" ? "shell" : "failed"} ${model.roots.length === 1 ? "card" : "cards"}`),
        el("small", owner));
      const toggle = el("span", folded(id) ? "+" : "−", "aggregate-toggle");
      toggle.setAttribute("aria-hidden", "true");
      button.replaceChildren(glyph, label, toggle);
      button.title = `${folded(id) ? "Expand" : "Collapse"} ${model.title.toLowerCase()} for ${owner}`;
      continue;
    }
    const title = folded(id) ? `${model.title} · ${model.members.length} nodes` : model.title;
    if (!model.band) {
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
    button.classList.add("band-header");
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
  if (group?.aggregate) detail = `${group.roots.length} ${group.title.toLowerCase()} ${group.roots.length === 1 ? "card" : "cards"}. ` +
    `Owner: ${nodes.get(group.owner).title}. Select the count card to ${folded(group.id) ? "expand" : "collapse"} it.`;
  else if (group) detail = group.band ? `${group.members.length} observed nodes from the same Agency session. ` +
    "Unlinked work belongs to this session, but its immediate owner is unknown." :
    selected.startsWith("unlinked-") ? "No supported owner event links these roots to another node." :
      `${group.roots.length} explicitly linked subagent(s), with their observed work.`;
  if (link?.summary) detail = `${nodes.get(link.from).title} → ${groups.get(link.to).title}. ` +
    "One summary link for cards with the same recorded owner.";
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
    if (!groups.get(id).aggregate) {
      button.setAttribute("aria-pressed", String(id === selected));
      updatePin(id, groups.get(id).title, pin);
    }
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
  if (event.button !== 0 || drag || event.target.closest(".pin,.fold,.edge-item,.aggregate-card")) return;
  const handle = event.target.closest("[data-drag]");
  const id = handle?.dataset.drag;
  if (id && (pinned(id) || [...groups.values()].some(group => pinned(group.id) &&
      group.members.includes(groups.get(id)?.roots[0] ?? id)))) return;
  const members = (groups.get(id)?.members || (id ? [id] : []))
    .filter(key => positions.has(key) && !pinned(key) && !heldInGroup(key));
  const plan = bandPlans.get(id);
  const sectionControls = groups.has(id) && !plan ? new Set([...groups.values()]
    .filter(group => !group.band && !group.aggregate && group.roots.every(root => groups.get(id).members.includes(root)))
    .map(group => group.id)) : null;
  const title = handle?.querySelector(".section-title");
  drag = {id, title, pointer: event.pointerId, x: event.clientX, y: event.clientY,
    vx: zoom.x, vy: zoom.y, plan: plan && {...plan},
    sectionControls, startHandles: sectionControls && new Map([...sectionControls].map(key => [key, handlesAt.get(key)])),
    members: members.map(key => [key, {...positions.get(key)}])};
  // The title's status badges can be replaced while a pointer interaction is in flight.
  if (title && event.isTrusted) title.setPointerCapture(event.pointerId);
});
function moveDrag(event) {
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
      plan.aggregatePlans = drag.plan.aggregatePlans.map(group => ({...group, entry: move(group.entry),
        ...(group.rect ? {rect: move(group.rect)} : {})}));
    }
    if (drag.sectionControls) drag.sectionShift = {x: dx / zoom.k, y: dy / zoom.k};
  } else {
    zoom.x = drag.vx + dx;
    zoom.y = drag.vy + dy;
  }
  if (!frameId) frameId = requestAnimationFrame(() => {
    frameId = null;
    if (drag?.id) draw(); else paintView();
  });
}
window.addEventListener("pointermove", moveDrag);
function endDrag(event) {
  if (!drag || drag.pointer !== event.pointerId) return;
  const cancelled = event.type !== "pointerup";
  if (!cancelled && drag.title) moveDrag(event);
  const moved = drag.moved;
  const sectionClick = drag.title && !moved && !cancelled;
  if (drag.moved) {
    if (!cancelled) {
      viewport.addEventListener("click", suppressClick, {capture: true, once: true});
      setTimeout(() => viewport.removeEventListener("click", suppressClick, true), 0);
    }
    if (drag.id) {
      const moving = new Set(drag.members.map(([id]) => id));
      const sectionMove = drag.plan || drag.sectionShift;
      const others = [...positions].filter(([id]) => !moving.has(id) &&
        (!autoAlign || pinned(id) || heldInGroup(id) || (!sectionMove && !hiddenNodes.has(id)))).map(([, p]) => p);
      if (cancelled || drag.members.some(([id]) =>
        !hiddenNodes.has(id) && others.some(other => overlaps(positions.get(id), other, 8)))) {
        for (const [id, rect] of drag.members) positions.set(id, rect);
        if (drag.plan) Object.assign(bandPlans.get(drag.id), drag.plan);
      } else if (drag.plan) {
        const {rect} = bandPlans.get(drag.id);
        custom[drag.id] = {...custom[drag.id], sectionX: rect.x, sectionY: rect.y};
        persist();
        needsLayout = true;
      } else if (drag.sectionShift) {
        const band = [...bandPlans.values()].find(plan => plan.controls.includes(drag.id));
        if (band) {
          for (const id of drag.sectionControls) {
            const point = drag.startHandles.get(id);
            if (!point) continue;
            custom[id] = {...custom[id], headerX: point.x + drag.sectionShift.x - band.rect.x,
              headerY: point.y + drag.sectionShift.y - band.rect.y};
          }
          const saved = custom[drag.id] ?? {};
          custom[drag.id] = {...saved, dx: (saved.dx ?? 0) + drag.sectionShift.x,
            dy: (saved.dy ?? 0) + drag.sectionShift.y};
          persist();
          needsLayout = true;
        }
      }
    }
  }
  drag = null;
  viewport.classList.remove("dragging");
  if (needsLayout && sectionClick) {
    // Let the browser dispatch click before a pending refresh replaces the pressed badge.
    setTimeout(() => { if (needsLayout) refresh(); }, 0);
  } else if (needsLayout) refresh();
  else if (moved) draw();
}
function suppressClick(event) { event.stopPropagation(); }
window.addEventListener("pointerup", endDrag);
window.addEventListener("pointercancel", endDrag);
viewport.addEventListener("lostpointercapture", event => {
  if (event.target === drag?.title) endDrag(event);
});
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
  refresh(true);
  fit();
};
$("clear").onclick = () => select(null);
const alignmentControls = [$("auto-align"), $("settings-auto-align")];
function syncAlignmentControls() {
  for (const input of alignmentControls) input.checked = autoAlign;
}
syncAlignmentControls();
for (const input of alignmentControls) {
  input.onchange = () => {
    autoAlign = input.checked;
    syncAlignmentControls();
    save("orchestra.autoAlign", autoAlign);
    if (autoAlign && state) {
      needsLayout = true;
      refresh();
    }
  };
}
$("show-shells").checked = showShells;
$("group-shells").checked = groupShells;
$("group-failures").checked = groupFailures;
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
$("group-failures").onchange = event => {
  groupFailures = event.target.checked;
  save("orchestra.groupFailures", groupFailures);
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
  for (const id of groups.keys()) setFolded(id, true);
  persist();
  needsLayout = true;
  refresh();
  fit();
  renderSelection();
};
$("expand").onclick = () => {
  for (const id of groups.keys()) setFolded(id, false);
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

const pollInterval = 1000;
const countdown = $("refresh-countdown");
let pollTimer, countdownTimer, nextPoll;
function showCountdown() {
  clearTimeout(countdownTimer);
  const remaining = nextPoll == null ? 0 : nextPoll - performance.now();
  const label = document.hidden ? "Refresh paused" : remaining > 0 ?
    `Next refresh in ${(Math.ceil(remaining / 100) / 10).toFixed(1)}s` : "Refreshing…";
  if (countdown.textContent !== label) countdown.textContent = label;
  if (!document.hidden && remaining > 0) countdownTimer = setTimeout(showCountdown, Math.min(100, remaining));
}
async function update() {
  if (document.hidden || request) return;
  nextPoll = null;
  showCountdown();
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
    if (!document.hidden) {
      nextPoll = performance.now() + pollInterval;
      pollTimer = setTimeout(update, pollInterval);
    }
    showCountdown();
  }
}
document.addEventListener("visibilitychange", () => {
  clearTimeout(pollTimer);
  nextPoll = null;
  applyMotion();
  if (document.hidden) request?.abort();
  else update();
  showCountdown();
});
showCountdown();
update();
