(() => {
  "use strict";

  const storageKey = "orchestra.card-filters.v1";
  const categories = [
    ["powershell", "PowerShell", ">_"], ["bash", "Bash", "$_"], ["conductor", "Conductors", "♛"],
    ["agent", "Agents", "◇"], ["subagent", "Subagents", "↳"],
  ];
  const phases = [
    ["running", "Running", "▶", "Run"], ["success", "Succeeded", "✓", "Pass"],
    ["failed", "Failed", "✕", "Fail"], ["waiting", "Console input", "Ⅱ", "Input"],
    ["quiet", "Idle/unknown", "−", "Idle"],
  ];
  const phaseKeys = new Set(phases.map(([key]) => key));

  function create({onChange} = {}) {
    let saved;
    try { saved = JSON.parse(window.localStorage.getItem(storageKey)); } catch {}

    const state = Object.fromEntries(categories.map(([key]) => [key, {
      enabled: saved?.[key]?.enabled !== false,
      phases: Object.fromEntries(phases.map(([phase]) => [phase, saved?.[key]?.phases?.[phase] !== false])),
    }]));

    function updateReset() {
      reset.disabled = !Object.values(state).some(category =>
        !category.enabled || Object.values(category.phases).some(value => !value));
    }

    function changed() {
      try { window.localStorage.setItem(storageKey, JSON.stringify(state)); } catch {}
      updateReset();
      onChange?.();
    }

    const element = document.createElement("details");
    element.className = "card-filters";
    const summary = document.createElement("summary");
    summary.textContent = "Card filters";
    const panel = document.createElement("div");
    panel.className = "card-filters-panel";
    const header = document.createElement("div");
    header.className = "card-filters-header";
    const heading = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = "Canvas visibility";
    const subtitle = document.createElement("small");
    subtitle.textContent = "Choose roles and statuses independently.";
    heading.append(title, subtitle);
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "card-filters-reset";
    reset.textContent = "Reset filters";
    header.append(heading, reset);
    const matrix = document.createElement("div");
    matrix.className = "card-filters-matrix";
    const headers = document.createElement("div");
    headers.className = "card-filter-row card-filter-columns";
    headers.setAttribute("aria-hidden", "true");
    const roleHead = document.createElement("span");
    roleHead.textContent = "Category";
    headers.append(roleHead);
    for (const [phase, label, icon, short] of phases) {
      const col = document.createElement("span");
      col.dataset.phase = phase;
      col.title = label;
      const mark = document.createElement("b");
      mark.textContent = icon;
      const labelText = document.createElement("span");
      labelText.className = "card-filter-full";
      labelText.textContent = label;
      const shortText = document.createElement("span");
      shortText.className = "card-filter-short";
      shortText.textContent = short;
      col.append(mark, labelText, shortText);
      headers.append(col);
    }
    const groups = document.createElement("div");
    groups.className = "card-filters-groups";
    matrix.append(headers, groups);
    panel.append(header, matrix);
    element.append(summary, panel);

    function checkbox(parent, text, checked, onToggle, options = {}) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = checked;
      input.addEventListener("change", () => onToggle(input.checked));
      label.title = text;
      if (options.phase) {
        label.className = "card-filter-state";
        label.dataset.phase = options.phase;
      } else {
        label.className = "card-filter-role";
        const glyph = document.createElement("span");
        glyph.className = "card-filter-glyph";
        glyph.setAttribute("aria-hidden", "true");
        glyph.textContent = options.glyph;
        label.append(glyph);
      }
      const name = document.createElement("span");
      name.textContent = options.name ?? text;
      label.append(input, name);
      input.setAttribute("aria-label", text);
      parent.append(label);
      return input;
    }

    const inputs = [];
    for (const [key, name, glyph] of categories) {
      const group = document.createElement("div");
      group.className = "card-filter-row";
      group.dataset.category = key;
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", name);
      groups.append(group);

      const category = state[key];
      const master = checkbox(group, `Show ${name}`, category.enabled, (checked) => {
        category.enabled = checked;
        for (const input of phaseInputs) input.disabled = !checked;
        changed();
      }, {glyph, name});
      const phaseInputs = phases.map(([phase, label]) => {
        const input = checkbox(group, `${name}: ${label}`, category.phases[phase], (checked) => {
          category.phases[phase] = checked;
          changed();
        }, {phase});
        input.disabled = !category.enabled;
        return input;
      });
      inputs.push({category, master, phaseInputs});
    }
    updateReset();
    reset.addEventListener("click", () => {
      summary.focus();
      for (const {category, master, phaseInputs} of inputs) {
        category.enabled = master.checked = true;
        phases.forEach(([phase], index) => {
          category.phases[phase] = phaseInputs[index].checked = true;
          phaseInputs[index].disabled = false;
        });
      }
      changed();
    });

    element.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !element.open) return;
      event.preventDefault();
      event.stopPropagation();
      element.open = false;
      summary.focus();
    });

    return {
      element,
      allows(category, phase) {
        if (!Object.hasOwn(state, category)) return true;
        const config = state[category];
        return config.enabled && config.phases[phaseKeys.has(phase) ? phase : "quiet"];
      },
    };
  }

  window.orchestraCardFilters = {create};
})();
