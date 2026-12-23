"use strict";

const $ = id => document.getElementById(id);
const viewport = $("viewport");
const world = $("world");
const minimap = $("minimap").firstElementChild;
const W = 202, H = 72, GAP = 32, PAD = 18, LABEL = 42;
const zoom = {x: 0, y: 0, k: 1};
const cards = new Map(), frames = new Map(), wires = new Map();
let positions = new Map(), custom = {}, nodes = new Map(), groups = new Map(), links = new Map();
let state, snapshot, signature, topology, layoutId, selected, drag, timer, request, miniProject, bounds, frameId;
let scope = "", savedScopes = {}, hiddenNodes = new Set(), collapsed = new Set(), visiblePoints = [];
let needsLayout = false, didFit = false;
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Optional browser storage. */ }
}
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
    renderSelection();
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
  const icon = el("span", {session: "⌘", agent: "◇", shell: ">_"}[node.kind], "glyph");
  icon.setAttribute("aria-hidden", "true");
  const button = el("button");
  button.type = "button";
  const title = el("span", undefined, "node-title"), status = el("span", undefined, "node-status");
  button.append(title, status);
  button.addEventListener("click", () => select(id));
  const pin = pinButton(id);
  card.append(icon, button, pin);
  $("nodes").append(card);
  return {card, pin, title, status};
}
function makeGroup(id, group) {
  const outline = el("div", undefined, "frame");
  outline.dataset.id = id;
  if (id === "unlinked") outline.dataset.unlinked = "";
  const handle = el("div", undefined, "group-label");
  handle.dataset.drag = id;
  const button = el("button", group.title);
  button.type = "button";
  button.addEventListener("click", () => select(id));
  const pin = pinButton(id);
  const fold = el("button", "−", "fold");
  fold.type = "button";
  fold.addEventListener("click", () => {
    if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
    persist();
    draw();
    renderSelection();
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
  const hit = svg("path", "edge-hit");
  const item = svg("g", "edge-item");
  item.setAttribute("role", "button");
  item.setAttribute("tabindex", "0");
  item.append(path, flow, hit);
  item.addEventListener("click", () => select(id));
  item.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      select(id);
    }
  });
  $("links").append(item);
  return {item, path, flow, hit};
}
function buildModel() {
  nodes = new Map(state.items.map(node => [node.id, node]));
  const roots = state.items.filter(n => n.kind === "session" || n.id === scope).map(n => n.id);
  const children = new Map(), unlinked = [];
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
      unlinked.push(node.id);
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
  function grouping(id, title, roots) {
    const group = {id, title, roots, members: gather(roots)};
    groups.set(id, group);
    return group;
  }
  const orphanGroup = unlinked.length && grouping("unlinked", "UNLINKED WORK", unlinked);
  for (const [id, kids] of children) {
    const agents = kids.filter(key => nodes.get(key).kind === "agent");
    if (agents.length) grouping(`group-${id}`, "SUBAGENTS", agents);
  }
  return {children, orphanGroup, roots};
}

function autoLayout({children, orphanGroup, roots}) {
  function row(blocks, columns) {
    const points = [];
    let y = 0, width = 0;
    for (let i = 0; i < blocks.length; i += columns) {
      const line = blocks.slice(i, i + columns);
      let x = 0;
      for (const block of line) {
        points.push(...block.points.map(p => ({id: p.id, x: x + p.x, y: y + p.y})));
        x += block.w + GAP;
      }
      width = Math.max(width, x - GAP);
      y += Math.max(...line.map(b => b.h)) + GAP + 12;
    }
    return {w: width, h: Math.max(0, y - GAP - 12), points};
  }
  function cluster(group) {
    const block = row(group.roots.map(branch), 3);
    return {w: block.w + 2 * PAD, h: block.h + LABEL + PAD,
      points: block.points.map(p => ({id: p.id, x: p.x + PAD, y: p.y + LABEL}))};
  }
  function branch(id) {
    const group = groups.get(`group-${id}`);
    const commands = (children.get(id) || []).filter(key => nodes.get(key).kind === "shell");
    const blocks = [];
    if (group) blocks.push(cluster(group));
    if (commands.length) blocks.push(row(commands.map(branch), 3));
    const below = row(blocks, 2);
    const w = Math.max(W, below.w), lead = blocks.length ? H + 68 : 0;
    return {w, h: blocks.length ? lead + below.h : H,
      points: [{id, x: (w - W) / 2, y: 0},
        ...below.points.map(p => ({id: p.id, x: p.x, y: p.y + lead}))]};
  }
  const anchor = positions.get(roots[0]);
  const blocks = roots.map(branch);
  if (orphanGroup) blocks.push(cluster(orphanGroup));
  const grid = row(blocks, 3);
  const x = (anchor?.x ?? 0) - (grid.points[0]?.x ?? 0);
  const points = grid.points.map(p => ({...p, x: p.x + x}));
  positions = new Map(points.map(p => {
    const saved = custom[p.id];
    return [p.id, saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ?
      {x: saved.x, y: saved.y, w: W, h: H} : {...p, w: W, h: H}];
  }));
}

function refresh() {
  if (drag) {
    needsLayout = true;
    return;
  }
  const model = buildModel();
  const structure = JSON.stringify([[...nodes.keys()], [...links.values()]]);
  if (topology !== structure || needsLayout) {
    autoLayout(model);
    topology = structure;
    sync(cards, nodes, makeCard);
    sync(frames, groups, makeGroup);
    sync(wires, links, makeWire);
    draw();
  }
  for (const [id, node] of nodes) {
    const card = cards.get(id);
    card.title.textContent = node.cardTitle ?? node.title;
    card.status.textContent = node.sourceLabel ? `${node.status} · ${node.sourceLabel}` : node.status;
    card.status.dataset.status = node.status;
  }
  needsLayout = false;
  if (!didFit && bounds) {
    if (state.source !== "Catching up") didFit = true;
    fit();
  }
  renderSelection();
}

function route(a, b) {
  const downward = b.y >= a.y, dir = downward ? 1 : -1;
  const x1 = a.x + W / 2, x2 = b.x + W / 2;
  const y1 = a.y + (downward ? H + 3 : -3), y2 = b.y + (downward ? -4 : H + 4);
  if (Math.abs(b.y - a.y) < H + 22 && Math.abs(b.x - a.x) > W) {
    const side = b.x > a.x ? 1 : -1;
    const start = a.x + (side === 1 ? W + 3 : -3);
    const end = b.x + (side === 1 ? -4 : W + 4);
    const middle = (start + end) / 2;
    return `M${start},${a.y + H / 2} C${middle},${a.y + H / 2} ${middle},${b.y + H / 2} ${end},${b.y + H / 2}`;
  }
  const bend = Math.max(25, Math.abs(y2 - y1) / 2);
  return `M${x1},${y1} C${x1},${y1 + dir * bend} ${x2},${y2 - dir * bend} ${x2},${y2}`;
}
function draw() {
  hiddenNodes = new Set([...groups.values()].filter(g => collapsed.has(g.id)).flatMap(g => g.members));
  visiblePoints = [];
  for (const [id, item] of cards) {
    item.card.hidden = hiddenNodes.has(id);
    if (!item.card.hidden) {
      box(item.card, positions.get(id));
      visiblePoints.push(positions.get(id));
    }
  }
  const groupRects = new Map();
  function measure(id) {
    if (groupRects.has(id)) return groupRects.get(id);
    const group = groups.get(id);
    const inner = union(group.members.flatMap(member => groups.has(`group-${member}`) ?
      [positions.get(member), measure(`group-${member}`)] : [positions.get(member)]));
    const rect = {x: inner.x - PAD, y: inner.y - LABEL, w: inner.w + 2 * PAD, h: inner.h + LABEL + PAD};
    groupRects.set(id, rect);
    return rect;
  }
  const visibleFrames = [];
  for (const [id, group] of frames) {
    const folded = collapsed.has(id);
    const obscured = [...groups.values()].some(parent => parent.id !== id && collapsed.has(parent.id) &&
      groups.get(id).roots.every(root => parent.members.includes(root)));
    group.handle.hidden = obscured;
    group.outline.hidden = obscured || folded;
    if (obscured) continue;
    const rect = measure(id);
    group.handle.toggleAttribute("data-folded", folded);
    box(group.outline, rect);
    box(group.handle, {x: rect.x + 10, y: rect.y + 8});
    visibleFrames.push(folded ? {x: rect.x + 10, y: rect.y + 8, w: 215, h: 38} : rect);
    group.button.textContent = folded ? `${groups.get(id).title} · ${groups.get(id).members.length}` : groups.get(id).title;
    group.fold.textContent = folded ? "+" : "−";
    group.fold.setAttribute("aria-expanded", String(!folded));
    group.fold.setAttribute("aria-label", `${folded ? "Expand" : "Collapse"} ${groups.get(id).title}`);
  }
  for (const [id, edge] of links) {
    const {path, flow, hit, item} = wires.get(id);
    const hidden = hiddenNodes.has(edge.to) || hiddenNodes.has(edge.from);
    item.style.display = hidden ? "none" : "";
    if (hidden) continue;
    item.setAttribute("aria-label", `${nodes.get(edge.from).title} to ${nodes.get(edge.to).title}`);
    const d = route(positions.get(edge.from), positions.get(edge.to));
    for (const line of [path, flow, hit]) line.setAttribute("d", d);
  }
  if (hiddenNodes.has(selected)) selected = null;
  bounds = union([...visiblePoints, ...visibleFrames]);
  $("collapse").disabled = ![...groups.keys()].some(id => !collapsed.has(id));
  $("expand").disabled = ![...groups.keys()].some(id => collapsed.has(id));
  paintView();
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
    ctx.fillStyle = css.getPropertyValue(nodes.get(id).kind === "shell" ? "--shell" : "--agent");
    ctx.fillRect(dx + p.x * k, dy + p.y * k, W * k, H * k);
  }
  ctx.strokeStyle = css.getPropertyValue("--muted");
  ctx.strokeRect(dx - zoom.x / zoom.k * k, dy - zoom.y / zoom.k * k,
    viewport.clientWidth / zoom.k * k, viewport.clientHeight / zoom.k * k);
}
function fit() {
  if (!bounds) return;
  const w = viewport.clientWidth, h = viewport.clientHeight;
  const k = Math.min(1.25, (w - 55) / bounds.w, (h - 225) / bounds.h);
  Object.assign(zoom, {k, x: (w - bounds.w * k) / 2 - bounds.x * k,
    y: 91 + (h - 225 - bounds.h * k) / 2 - bounds.y * k});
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
    `${linkOwner(node.id)} Command text and output are not sent to this page.`;
  if (node?.lastActivity) detail += ` Last event: ${new Date(node.lastActivity).toLocaleTimeString()}.`;
  if (group) detail = selected === "unlinked" ? "No supported owner event links these roots to the session graph." :
    `${group.roots.length} explicitly linked subagent(s), with their observed work.`;
  if (link) detail = `${nodes.get(link.from).title} → ${nodes.get(link.to).title}. ` +
    `${link.shell ? "Observed shell owner." : "Explicit parent-agent relationship."} Direction is not a context handoff.`;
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
  const activityScope = group ? new Set(group.members) : link ? new Set([link.from, link.to]) :
    node ? new Set([selected, ...[...nodes.values()]
      .filter(n => n.kind === "shell" && n.parent === selected).map(n => n.id)]) : null;
  const rows = state.recent.filter(e => !activityScope || activityScope.has(e.node));
  $("activity").replaceChildren(...rows.map(entry => {
    const row = el("li", entry.activity);
    const time = entry.time ? new Date(entry.time).toLocaleTimeString() : "Time unavailable";
    row.append(el("small", `${time} · ${nodes.get(String(entry.node))?.title ?? "Unknown"}`));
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
  const members = groups.get(id)?.members || (id ? [id] : []);
  drag = {id, pointer: event.pointerId, x: event.clientX, y: event.clientY,
    vx: zoom.x, vy: zoom.y, members: members.map(key => [key, {...positions.get(key)}])};
});
window.addEventListener("pointermove", event => {
  if (!drag || drag.pointer !== event.pointerId) return;
  const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  viewport.classList.add("dragging");
  if (drag.id) {
    for (const [key, p] of drag.members) positions.set(key, {...p, x: p.x + dx / zoom.k, y: p.y + dy / zoom.k});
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
      for (const [id] of drag.members) remember(id);
      persist();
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
$("collapse").onclick = () => {
  for (const id of groups.keys()) collapsed.add(id);
  persist();
  draw();
  fit();
  renderSelection();
};
$("expand").onclick = () => {
  for (const id of groups.keys()) collapsed.delete(id);
  persist();
  draw();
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
function applyMotion() {
  world.classList.toggle("paused", !motion || document.hidden);
  $("motion").textContent = motion ? "Pause motion" : "Play motion";
}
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
    const sourceLabel = sessions.length > 1 ? `S${index + 1}` : "";
    const label = sourceLabel ? ` · ${sourceLabel}` : "";
    const key = value => value == null ? null : `${index + 1}:${value}`;
    items.push({id: key(0), kind: "session", parent: null, cardTitle: sourceLabel ? `Session ${index + 1}` : undefined,
      title: `Agency session${sessions.length > 1 ? ` ${index + 1}` : ""}`, status: session.root});
    for (const agent of session.nodes) items.push({...agent, id: key(agent.key), parent: key(agent.parent),
      kind: "agent", title: `Subagent ${agent.key}${label}`, cardTitle: `Subagent ${agent.key}`, sourceLabel});
    for (const cmd of session.commands) items.push({...cmd, id: key(cmd.key), parent: key(cmd.parent),
      kind: "shell", title: `${cmd.shell} ${cmd.key.slice(1)}${label}`,
      cardTitle: `${cmd.shell} ${cmd.key.slice(1)}`, sourceLabel});
    for (const entry of session.recent) recent.push({...entry, node: key(entry.node)});
  });
  const time = entry => entry.time ? Date.parse(entry.time) : 0;
  recent.sort((a, b) => time(b) - time(a));
  return {items, recent, source: sessions.some(s => s.source === "Catching up") ? "Catching up" : "Watching"};
}
function applyScope() {
  const {items, recent} = snapshot;
  const available = items.filter(n => n.kind !== "shell");
  if (scope && !available.some(n => n.id === scope)) {
    scope = "";
    restoreScope();
  }
  const options = [["", "Shared canvas"], ...available.map(n => [n.id, n.title])];
  const picker = $("scope");
  if (JSON.stringify(options) !== picker.dataset.options) {
    picker.replaceChildren(...options.map(([id, title]) => new Option(title, id)));
    picker.dataset.options = JSON.stringify(options);
  }
  picker.value = scope;
  const ancestry = new Map(items.map(n => [n.id, n.parent]));
  function belongs(id) {
    if (!scope) return true;
    const seen = new Set();
    while (id && !seen.has(id)) {
      if (id === scope) return true;
      seen.add(id);
      id = ancestry.get(id);
    }
    return false;
  }
  const members = items.filter(n => belongs(n.id) || (scope.endsWith(":0") &&
    n.id.split(":")[0] === scope.split(":")[0]));
  const keys = new Set(members.map(n => n.id));
  state = {...snapshot, items: members, recent: recent.filter(entry => keys.has(entry.node)).slice(0, 50)};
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
