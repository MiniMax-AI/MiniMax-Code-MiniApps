/** 通用展开式标签选择器：替代短枚举下拉框，减少用户点击次数并保持选项一眼可见。 */
function OptionPills({ options, value, onChange, label, labelledBy, disabled = false, className = "", compact = false, segmented = false }) {
  return h(
    "div",
    {
      className: cx("sk-pills", compact && "is-compact", segmented && "is-segmented", className),
      role: "group",
      "aria-label": labelledBy ? undefined : label,
      "aria-labelledby": labelledBy || undefined,
    },
    options.map((item) => {
      const opt = typeof item === "object" && item !== null ? item : { value: item, label: String(item) };
      const active = String(value ?? "") === String(opt.value ?? "");
      return h(
        "button",
        {
          key: String(opt.value),
          type: "button",
          className: cx("sk-pill", active && "is-on", opt.tone && "has-tone", opt.className),
          "aria-pressed": active,
          disabled: disabled || opt.disabled,
          title: opt.title || undefined,
          style: opt.tone ? { "--pill-tone": opt.tone } : undefined,
          onClick: () => { if (!disabled && !opt.disabled) onChange(opt.value); },
        },
        opt.dot ? h("span", { className: cx("sk-dot", opt.dot), "aria-hidden": "true" }) : null,
        opt.label,
        opt.count !== undefined && opt.count !== null ? h("span", { className: "sk-pill-count" }, opt.count) : null,
      );
    }),
  );
}

// Use the dialog's real width: a 320px dock inside a large window is still narrow.
// Render one interactive choice at a time. If resizing removes the focused control,
// return focus to its selected alternative (or to the overflow trigger), without writing.
function useRoomyPanel(rootRef, closestPanel) {
  const [roomy, setRoomy] = React.useState(false);
  const previous = React.useRef(false), pendingFocus = React.useRef(null);
  React.useLayoutEffect(() => {
    const panel = closestPanel ? rootRef.current?.closest(closestPanel) : rootRef.current;
    if (!panel?.ownerDocument || typeof panel.getBoundingClientRect !== "function") return;
    const win = panel.ownerDocument.defaultView;
    const measure = () => {
      const next = panel.getBoundingClientRect().width >= 500;
      if (previous.current === next) return;
      previous.current = next;
      const active = panel.ownerDocument.activeElement, group = active?.closest("[data-sk-reflow]");
      pendingFocus.current = group && panel.contains(group) ? { group, active } : null;
      setRoomy(next);
    };
    measure();
    if (win?.ResizeObserver) {
      const observer = new win.ResizeObserver(measure);
      observer.observe(panel);
      return () => observer.disconnect();
    }
    win?.addEventListener("resize", measure);
    return () => win?.removeEventListener("resize", measure);
  }, [rootRef, closestPanel]);
  React.useLayoutEffect(() => {
    const pending = pendingFocus.current;
    pendingFocus.current = null;
    if (!pending || pending.active.isConnected || !pending.group.isConnected) return;
    const doc = pending.group.ownerDocument;
    if (doc.activeElement !== doc.body) return;
    pending.group.querySelector('select:not(:disabled),button[aria-pressed="true"]:not(:disabled),button[aria-haspopup="menu"],button[data-sk-reflow-default]')?.focus({ preventScroll: true });
  }, [roomy]);
  return roomy;
}

function SurfacePicker({ value, onChange, className, label = t("看板形态") }) {
  return h(OptionPills, {
    label,
    value,
    onChange,
    segmented: true,
    className,
    options: Object.entries(SURFACES).map(([id, text]) => ({ value: id, label: text, title: SURFACE_HINTS[id] })),
  });
}

/** 看板工具栏里的形态切换：三个图标按钮，当前形态高亮。 */
function SurfaceSwitch({ value, onChange }) {
  return h("div", { className: "sk-surface-switch", role: "group", "aria-label": t("看板形态") },
    Object.entries(SURFACES).map(([id, text]) => h("button", {
      key: id, type: "button", "aria-pressed": value === id, "aria-label": text, title: `${text} · ${SURFACE_HINTS[id]}`,
      onClick: () => { if (value !== id) onChange(id); },
    }, h(Icon, { name: SURFACE_ICONS[id], size: 15 }))));
}

/* ================================ icons =============================== */

function Svg({ size = 16, children, ...props }) {
  return h(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.8,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      ...props,
    },
    children,
  );
}

const ICONS = {
  calendar: (p) => h(Svg, p, h("rect", { x: 3, y: 5, width: 18, height: 16, rx: 3 }), h("path", { d: "M7.5 3v4m9-4v4M3 10h18M8 15h3" })),
  clock: (p) => h(Svg, p, h("circle", { cx: 12, cy: 12, r: 9 }), h("path", { d: "M12 7v5l3.5 2" })),
  link: (p) => h(Svg, p, h("path", { d: "M9 15l6-6M10 7l3-3a5 5 0 0 1 7 7l-3 3M14 17l-3 3a5 5 0 0 1-7-7l3-3" })),
  bulb: (p) => h(Svg, p, h("path", { d: "M9 18h6m-5 3h4M8 14.5a6 6 0 1 1 8 0c-.7.7-1 1.2-1 2h-6c0-.8-.3-1.3-1-2Z" })),
  chat: (p) => h(Svg, p, h("path", { d: "M20 5H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h5l4 3.5V17h7a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z" })),
  board: (p) =>
    h(Svg, p, h("rect", { x: 3, y: 4, width: 5, height: 16, rx: 1.5 }), h("rect", { x: 9.5, y: 4, width: 5, height: 10, rx: 1.5 }), h("rect", { x: 16, y: 4, width: 5, height: 13, rx: 1.5 })),
  filter: (p) => h(Svg, p, h("path", { d: "M4 5.5h16l-6.2 7.2v5.6l-3.6 1.8v-7.4z" })),
  more: (p) => h(Svg, p, h("circle", { cx: 5, cy: 12, r: 1, fill: "currentColor", stroke: "none" }), h("circle", { cx: 12, cy: 12, r: 1, fill: "currentColor", stroke: "none" }), h("circle", { cx: 19, cy: 12, r: 1, fill: "currentColor", stroke: "none" })),
  back: (p) => h(Svg, p, h("path", { d: "m15 18-6-6 6-6" })),
  stop: (p) => h(Svg, p, h("rect", { x: 6.5, y: 6.5, width: 11, height: 11, rx: 2 })),
  chevronDown: (p) => h(Svg, p, h("path", { d: "m6 9 6 6 6-6" })),
  copy: (p) => h(Svg, p, h("rect", { x: 9, y: 9, width: 11, height: 11, rx: 2 }), h("path", { d: "M5.5 14.5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h8.5a1 1 0 0 1 1 1v.5" })),
  play: (p) => h(Svg, p, h("path", { d: "M7 5.2 18 12 7 18.8z" })),
  target: (p) => h(Svg, p, h("circle", { cx: 12, cy: 12, r: 8.5 }), h("circle", { cx: 12, cy: 12, r: 4.4 }), h("circle", { cx: 12, cy: 12, r: 1.1 })),
  layout: (p) => h(Svg, p, h("rect", { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2 }), h("path", { d: "M9.5 4.5v15" })),
  panelRight: (p) => h(Svg, p, h("rect", { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2 }), h("path", { d: "M14.5 4.5v15" }), h("path", { d: "M14.5 8.5h6" })),
  surfacePage: (p) => h(Svg, p, h("rect", { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2 }), h("path", { d: "M3.5 9h17" })),
  surfaceFloat: (p) => h(Svg, p, h("path", { d: "M20.5 10V6.5a2 2 0 0 0-2-2h-13a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2H9" }), h("rect", { x: 12, y: 12.5, width: 8.5, height: 7, rx: 1.5 })),
  pin: (p) => h(Svg, p, h("path", { d: "M9 4h6l-1 6 3.5 3.5h-11L10 10z" }), h("path", { d: "M12 13.5V20" })),
  expand: (p) => h(Svg, p, h("path", { d: "M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" })),
  shrink: (p) => h(Svg, p, h("path", { d: "M20 10h-6V4M4 14h6v6M14 10l6-6M10 14l-6 6" })),
  eyeOff: (p) => h(Svg, p, h("path", { d: "M3 3l18 18M10.6 6.2A9.6 9.6 0 0 1 12 6c5 0 8.5 4 9.5 6a13 13 0 0 1-2.6 3.4M6.5 7.6A13.5 13.5 0 0 0 2.5 12c1 2 4.5 6 9.5 6a9.3 9.3 0 0 0 4-.9M9.9 10a3 3 0 0 0 4.1 4.1" })),
  eye: (p) => h(Svg, p, h("path", { d: "M2.5 12c1-2 4.5-6 9.5-6s8.5 4 9.5 6c-1 2-4.5 6-9.5 6s-8.5-4-9.5-6z" }), h("circle", { cx: 12, cy: 12, r: 3 })),
  sideLeft: (p) => h(Svg, p, h("path", { d: "M11 6 5 12l6 6M5 12h14" })),
  refresh: (p) => h(Svg, p, h("path", { d: "M20 11a8 8 0 1 0-2.34 5.66" }), h("path", { d: "M20 4v7h-7" })),
  plus: (p) => h(Svg, p, h("path", { d: "M12 5v14M5 12h14" })),
  settings: (p) => h(Svg, p, h("circle", { cx: 12, cy: 12, r: 3.2 }), h("path", { d: "M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z" })),
  close: (p) => h(Svg, p, h("path", { d: "M18 6 6 18M6 6l12 12" })),
  edit: (p) => h(Svg, p, h("path", { d: "M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17z" }), h("path", { d: "m13.5 6.5 4 4" })),
  search: (p) => h(Svg, p, h("circle", { cx: 11, cy: 11, r: 7 }), h("path", { d: "m20 20-3.5-3.5" })),
  user: (p) => h(Svg, p, h("circle", { cx: 12, cy: 8, r: 3.6 }), h("path", { d: "M4.5 20a7.5 7.5 0 0 1 15 0" })),
  bot: (p) => h(Svg, p, h("rect", { x: 4, y: 7, width: 16, height: 12, rx: 3 }), h("path", { d: "M12 3v4M8 13h.01M16 13h.01M9 17h6" })),
  tool: (p) => h(Svg, p, h("path", { d: "M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17v3h3l5.3-5.3a4 4 0 0 0 5.4-5.4l-2.1 2.1-2.2-2.2z" })),
  check: (p) => h(Svg, p, h("path", { d: "M20 6 9 17l-5-5" })),
  file: (p) => h(Svg, p, h("path", { d: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" }), h("path", { d: "M14 3v6h6" })),
  folder: (p) => h(Svg, p, h("path", { d: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" })),
  send: (p) => h(Svg, p, h("path", { d: "m22 2-7 20-4-9-9-4z" }), h("path", { d: "M22 2 11 13" })),
  alert: (p) => h(Svg, p, h("path", { d: "M12 9v4M12 17h.01" }), h("path", { d: "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" })),
  lock: (p) => h(Svg, p, h("rect", { x: 4.5, y: 10, width: 15, height: 10, rx: 2 }), h("path", { d: "M8 10V7a4 4 0 0 1 8 0v3" })),
  unlock: (p) => h(Svg, p, h("rect", { x: 4.5, y: 10, width: 15, height: 10, rx: 2 }), h("path", { d: "M8 10V7a4 4 0 0 1 7.5-2" })),
  archive: (p) => h(Svg, p, h("rect", { x: 3, y: 4, width: 18, height: 4, rx: 1 }), h("path", { d: "M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" })),
  trash: (p) => h(Svg, p, h("path", { d: "M4 7h16M10 11v6M14 11v6M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13M9 7V4h6v3" })),
  spark: (p) => h(Svg, p, h("path", { d: "M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" })),
  chevron: (p) => h(Svg, p, h("path", { d: "m9 18 6-6-6-6" })),
  arrow: (p) => h(Svg, p, h("path", { d: "M5 12h14M13 6l6 6-6 6" })),
};

function Icon({ name, size = 16, style, className }) {
  const render = ICONS[name] || ICONS.spark;
  return render({ size, style, className });
}

function sessionStateGlyph(kind) {
  const svgProps = { className: "sk-session-badge-icon", viewBox: "0 0 14 14", width: 14, height: 14, "aria-hidden": "true" };
  switch (kind) {
    case "pending":
      return h("svg", svgProps,
        h("circle", { cx: 7, cy: 7, r: 5.5, fill: "currentColor" }),
        h("path", { d: "M7 4.1v3.2", stroke: "var(--sk-session-badge-cut, var(--sk-bg, #fff))", strokeWidth: 1.6, strokeLinecap: "round" }),
        h("circle", { cx: 7, cy: 9.8, r: 0.85, fill: "var(--sk-session-badge-cut, var(--sk-bg, #fff))" }));
    case "running":
      return h("svg", svgProps,
        h("circle", { className: "sk-session-badge-halo", cx: 7, cy: 7, r: 5.5, fill: "currentColor" }),
        h("circle", { cx: 7, cy: 7, r: 3.1, fill: "currentColor" }));
    case "estimated":
      return h("svg", svgProps,
        h("circle", { cx: 7, cy: 7, r: 4.5, fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeDasharray: "2.6 2" }));
    case "error":
      return h("svg", svgProps,
        h("path", { d: "M4.1 4.1 9.9 9.9M9.9 4.1 4.1 9.9", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round" }));
    case "interrupted":
      return h("svg", svgProps,
        h("circle", { cx: 7, cy: 7, r: 5.2, fill: "none", stroke: "currentColor", strokeWidth: 1.4 }),
        h("path", { d: "M5.6 5v4M8.4 5v4", fill: "none", stroke: "currentColor", strokeWidth: 1.45, strokeLinecap: "round" }));
    case "archived":
      return h("svg", svgProps,
        h("rect", { x: 2, y: 2.5, width: 10, height: 2.5, rx: 0.8, fill: "none", stroke: "currentColor", strokeWidth: 1.3 }),
        h("path", { d: "M3 5v5.8a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V5M5.6 7.8h2.8", fill: "none", stroke: "currentColor", strokeWidth: 1.3, strokeLinecap: "round", strokeLinejoin: "round" }));
    case "completed":
      return h("svg", svgProps,
        h("circle", { cx: 7, cy: 7, r: 5.5, fill: "none", stroke: "currentColor", strokeWidth: 1.3 }),
        h("path", { d: "M4.4 7.1 6.2 9 9.7 5.2", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" }));
    case "unknown":
      return h("svg", svgProps,
        h("path", { d: "M4.7 4.6a2.3 2.3 0 1 1 3.5 2Q7 7.3 7 8.2", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" }),
        h("circle", { cx: 7, cy: 11, r: 0.9, fill: "currentColor" }));
    default:
      return h("svg", svgProps,
        h("circle", { cx: 7, cy: 7, r: 3.4, fill: "none", stroke: "currentColor", strokeWidth: 1.5 }));
  }
}

function SessionStateBadge({ state, showLabel = false, className = "" }) {
  if (!state?.label) return null;
  const count = (state.kind === "running" || state.kind === "pending") && state.count > 1 && !showLabel
    ? (state.count > 9 ? "9+" : String(state.count))
    : "";
  const tip = state.tooltip || state.label || undefined;
  return h(
    "span",
    {
      className: cx("sk-session-badge", "is-" + state.kind, showLabel && "has-label", className),
      "data-session-state": state.kind,
      title: tip,
      role: showLabel ? undefined : "img",
      "aria-label": showLabel ? undefined : (state.label || tip),
    },
    sessionStateGlyph(state.kind),
    count ? h("span", { className: "sk-session-badge-count", "aria-hidden": "true" }, count) : null,
    showLabel && state.label ? h("span", { className: "sk-session-badge-text" }, state.label) : null,
  );
}

/* ================================ styles ============================== */

// Top-layer menus and hints use viewport coordinates; embedded owners may be
// offset from either edge and can resize without resizing the host window.
function visibleOverlayBox(pane) {
  const rect = pane?.getBoundingClientRect();
  return { left: Math.max(0, rect?.left ?? 0), top: Math.max(0, rect?.top ?? 0),
    right: Math.min(window.innerWidth, rect?.right ?? window.innerWidth), bottom: Math.min(window.innerHeight, rect?.bottom ?? window.innerHeight) };
}

// One non-interactive, top-layer hint for this plugin. Never bind per-card
// listeners or touch the host's own buttons. Native titles elsewhere keep
// their normal mouse behavior; keyboard users can read those hints too.
function installActionHints(lifetime) {
  const doc = document, win = window;
  if (!doc.addEventListener || !doc.body) return () => {};
  const scope = ".sk-page,.sk-floating,.sk-overlay-host,.sk-host-header";
  let button = null, tip = null, timer = 0, watch = null, resize = null;
  const tipId = "sk-action-hint-" + Math.random().toString(36).slice(2);
  const hide = () => {
    clearTimeout(timer); timer = 0; watch?.disconnect(); watch = null; resize?.disconnect(); resize = null;
    if (button?.hasAttribute("aria-describedby")) {
      const ids = button.getAttribute("aria-describedby").split(/\s+/);
      if (ids.includes(tipId)) {
        const rest = ids.filter(id => id !== tipId).join(" ");
        if (rest) button.setAttribute("aria-describedby", rest);
        else button.removeAttribute("aria-describedby");
      }
    }
    tip?.remove(); tip = null; button = null;
  };
  function hint(el, keyboard) {
    if (!el || !el.closest(scope) || el.matches(":disabled,[aria-expanded=true]")) return "";
    if (el.dataset.skTip) return el.dataset.skTip === el.textContent.trim() ? "" : el.dataset.skTip;
    if (el.title) return keyboard && el.title !== el.textContent.trim() ? el.title : "";
    return el.textContent.trim() ? "" : el.getAttribute("aria-label") || "";
  }
  function show(target, keyboard) {
    const el = target?.closest?.("button");
    const label = hint(el, keyboard);
    if (!label) { hide(); return; }
    if (button === el && (tip || timer)) return;
    hide(); button = el;
    const render = () => {
      timer = 0;
      if (!lifetime.active || !el.isConnected || !el.getClientRects().length || !hint(el, keyboard)) { hide(); return; }
      tip = doc.createElement("div"); tip.className = "sk-action-hint";
      tip.id = tipId; tip.setAttribute("role", "tooltip"); tip.textContent = hint(el, keyboard);
      if (tip.textContent !== (el.getAttribute("aria-label") || el.textContent.trim())) {
        const descriptions = el.getAttribute("aria-describedby");
        el.setAttribute("aria-describedby", descriptions ? descriptions + " " + tipId : tipId);
      }
      // Local tooltip tokens inherit the actual panel's host theme. A manual
      // popover escapes its clipping/stacking context but never takes focus.
      const topLayer = typeof tip.showPopover === "function";
      if (topLayer) tip.setAttribute("popover", "manual");
      (topLayer ? el.closest(scope) : doc.body).appendChild(tip);
      if (topLayer) { try { tip.showPopover(); } catch { hide(); return; } }
      const pane = el.closest(".sk-page.is-side"), gap = 6, edge = 5;
      const place = () => {
        if (!tip || !el.isConnected) return;
        const box = visibleOverlayBox(pane), anchor = el.getBoundingClientRect();
        if (pane) tip.style.maxWidth = "min(28rem," + Math.max(1, box.right - box.left - edge * 2) + "px)";
        const {width,height} = tip.getBoundingClientRect();
        const x = Math.max(box.left + edge, Math.min(box.right - width - edge, anchor.left + (anchor.width - width) / 2));
        const y = anchor.bottom + gap + height <= box.bottom - edge ? anchor.bottom + gap : anchor.top - gap - height;
        tip.style.left = x + "px"; tip.style.top = Math.max(box.top + edge, y) + "px";
      };
      place();
      if (pane && typeof ResizeObserver === "function") { resize = new ResizeObserver(place); resize.observe(pane); }
      if (typeof IntersectionObserver === "function") {
        // Only watch the current anchor, not every change in a streaming session.
        watch = new IntersectionObserver(([entry]) => { if (button === el && (!entry.isIntersecting || !el.isConnected)) hide(); });
        watch.observe(el);
      }
    };
    if (keyboard) render(); else timer = setTimeout(render, 260);
  }
  const over = e => { if (e.pointerType !== "touch") show(e.target, false); };
  const out = e => { if (button && !(e.relatedTarget?.nodeType && button.contains(e.relatedTarget))) hide(); };
  const focus = e => { if (e.target?.matches?.(":focus-visible")) show(e.target, true); else hide(); };
  const key = e => { if (e.key === "Escape" || e.key === "Enter" || e.key === " ") hide(); };
  const events = [[doc,"pointerover",over],[doc,"pointerout",out],[doc,"pointerdown",hide],
    [doc,"focusin",focus],[doc,"focusout",hide],[doc,"keydown",key],[win,"scroll",hide],[win,"resize",hide],[win,"blur",hide]];
  for (const [owner,name,fn] of events) owner.addEventListener(name, fn, true);
  return () => { for (const [owner,name,fn] of events) owner.removeEventListener(name, fn, true); hide(); };
}

function ensureStyle() {
  const tagId = "dsh-super-kanban/style.css";
  let tag = document.querySelector(`style[data-plugin-css="${tagId}"]`);
  if (!tag) {
    tag = document.createElement("style");
    tag.dataset.plugin = "dsh-super-kanban";
    tag.dataset.pluginCss = tagId;
    tag.textContent = CSS;
    document.head.appendChild(tag);
  }
  return tag;
}

/* =============================== hooks ================================ */

/* -------------------- 对话框基础：焦点 / Esc / 滚动锁定 -------------------- */

// 所有打开中的对话框按挂载顺序入栈；只有栈顶对话框响应 Esc 和焦点逃逸，
// 保证「抽屉 → 继续此任务」这类嵌套浮层的层级正确。
// One document can briefly contain dialogs from two independently evaluated plugin factories.
const modalStateKey = Symbol.for("dsh-super-kanban/modal-layers");
const ownedModalCleanups = new Map();
function modalState(doc) {
  return doc[modalStateKey] ||= { stack: [], locks: new Set(), previousOverflow: "" };
}
function updateDialogCount(state) {
  for (const store of new Set([dialogCountStore, ...state.stack.map(layer => layer.store)])) store.set(state.stack.length);
}
function retireModalLayers(lifetime) {
  // Disconnect immediately; later React cleanup for the same layer is a no-op.
  for (const [release, owner] of [...ownedModalCleanups]) if (owner === lifetime) release(false);
}
function hasOpenDialog(root) {
  return typeof document !== "undefined" && Boolean(document[modalStateKey]?.stack.some(layer => !layer.pane || layer.pane === root));
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "details > summary:first-of-type",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusableIn(node) {
  if (!node) return [];
  return [...node.querySelectorAll(FOCUSABLE_SELECTOR)].filter(
    (element) => element.tabIndex >= 0 && !element.matches(":disabled") && element.getClientRects().length > 0,
  );
}

// WebKit leaves focus on the document when a pointer opens a button's
// dialog. Capture the actual trigger before React mounts or replaces it.
function focusClickedButton(event) {
  if (event.detail < 1) return;
  const button = event.target.closest?.("button:enabled");
  if (button && button.ownerDocument.activeElement === button.ownerDocument.body) {
    button.focus({ preventScroll: true });
  }
}

/** 对话框：初始焦点 + Tab 焦点陷阱 + 关闭后焦点归还；Esc 交给最上层对话框。 */
function useDialogFocus(rootRef, onEscape, returnFocus) {
  const lifetime = React.useRef(boardLifetime).current;
  // A side dialog is modal to its board, not to the whole DSH document. This
  // also reapplies the accessibility scope when a nested modal reveals its parent.
  React.useLayoutEffect(() => {
    const node = rootRef.current;
    if (node?.getAttribute?.("aria-modal") === "true" && node.closest?.(".sk-page.is-side")) node.setAttribute("aria-modal", "false");
  });
  const escapeRef = React.useRef(onEscape);
  // The document listener must use the visible dialog state even for the first
  // Escape after a save, before passive effects run.
  React.useLayoutEffect(() => {
    escapeRef.current = onEscape;
  }, [onEscape]);
  React.useEffect(() => {
    if (!lifetime.active) return;
    const node = rootRef.current;
    const doc = node?.ownerDocument || document, state = modalState(doc);
    const pane = node?.closest?.(".sk-page.is-side") || null;
    const token = { node, pane, store: dialogCountStore };
    const ownsEvent = target => state.stack.findLast(layer => !layer.pane || layer.pane.contains(target)) === token;
    const previous = returnFocus?.current || doc.activeElement;
    const headerTool = previous?.closest?.("[data-sk-header-tool]");
    const headerPane = headerTool?.closest('[data-super-kanban="page"]');
    state.stack.push(token);
    updateDialogCount(state);
    const initial = node?.querySelector("[data-sk-initial-focus]") || focusableIn(node)[0];
    if (initial) {
      initial.focus({ preventScroll: true });
    } else if (node) {
      node.setAttribute("tabindex", "-1");
      node.focus({ preventScroll: true });
    }
    const onKeyDown = (event) => {
      if (!ownsEvent(event.target) || isComposingKey(event)) return;
      if (event.target?.closest?.(".sk-quick-menu")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (escapeRef.current) escapeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusableIn(node);
      if (!items.length) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = doc.activeElement;
      if (!node.contains(active) || active === node) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    // 焦点若被脚本/鼠标拖出对话框，拉回第一个可聚焦元素。
    const onFocusIn = (event) => {
      if (!ownsEvent(event.target)) return;
      if (node && !node.contains(event.target)) {
        const items = focusableIn(node);
        if (items[0]) items[0].focus({ preventScroll: true });
      }
    };
    doc.addEventListener("keydown", onKeyDown, true);
    doc.addEventListener("focusin", onFocusIn, true);
    const release = (restore = true) => {
      if (!ownedModalCleanups.delete(release)) return;
      doc.removeEventListener("keydown", onKeyDown, true);
      doc.removeEventListener("focusin", onFocusIn, true);
      const wasTop = state.stack.at(-1) === token;
      const index = state.stack.indexOf(token);
      if (index >= 0) state.stack.splice(index, 1);
      updateDialogCount(state);
      if (!restore || !wasTop || !lifetime.active || (pane && doc.activeElement !== doc.body && !pane.contains(doc.activeElement))) return;
      const fallback = returnFocus?.current;
      // ResizeObserver/React may not have committed the folded toolbar yet. Use the
      // current width of this exact pane, not whether the old button is still attached.
      const folded = headerPane?.isConnected && (!headerTool.isConnected ||
        Number(headerTool.dataset.skHeaderTool) >= visibleHeaderTools(headerPane.clientWidth));
      const overflow = folded ? headerPane.querySelector(".sk-header-actions .sk-quick-trigger") : null;
      const target = overflow || (previous?.isConnected ? previous : fallback?.isConnected ? fallback : null);
      const next = state.stack.findLast(layer => !layer.pane || layer.pane === pane)?.node;
      const safeTarget = next && !next.contains(target) ? focusableIn(next)[0] || next : target;
      safeTarget?.focus?.({ preventScroll: true });
    };
    ownedModalCleanups.set(release, lifetime);
    return release;
  }, [rootRef, returnFocus, lifetime]);
}

// Release only this surface's scroll lock, even across host reload and reversed unmount order.
function useBodyScrollLock(dialogRef) {
  const lifetime = React.useRef(boardLifetime).current;
  React.useEffect(() => {
    const body = document.body;
    if (!lifetime.active || !body || dialogRef.current?.closest?.('.sk-page.is-side')) return;
    const state = modalState(document), token = {};
    if (!state.locks.size) {
      state.previousOverflow = body.style.overflow;
      body.style.overflow = "hidden";
    }
    state.locks.add(token);
    const release = () => {
      if (!ownedModalCleanups.delete(release) || !state.locks.delete(token)) return;
      if (!state.locks.size && body.style.overflow === "hidden") body.style.overflow = state.previousOverflow;
    };
    ownedModalCleanups.set(release, lifetime);
    return release;
  }, [lifetime]);
}

// Only a button that actually displayed confirmation for this revision may
// delete. A rerender, stale callback, or rapid second activation cannot borrow
// a newer revision. This state belongs to each open menu, not to the board.
function useTaskDeleteReview(task, pushToast) {
  const id = task?.id, revision = task?.updatedAt, createdAt = task?.createdAt ?? null;
  const [review, setReview] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const gate = React.useRef({ id, createdAt, revision, armed: null, sending: false });
  const confirmed = Boolean(review && review.id === id && review.expectedCreatedAt === createdAt && review.expectedUpdatedAt === revision);
  const clear = () => { gate.current.armed = null; setReview(null); };
  React.useLayoutEffect(() => {
    gate.current.id = id;
    gate.current.createdAt = createdAt;
    gate.current.revision = revision;
    if (review && !confirmed) {
      clear();
      if (review.id === id) pushToast(t("任务已更新，请查看最新状态后再确认。"), "info");
    }
  }, [id, createdAt, revision, review, confirmed, pushToast]);

  const begin = () => {
    const live = gate.current;
    if (live.sending || !id || id !== live.id || createdAt !== live.createdAt || revision !== live.revision) return null;
    if (typeof revision !== "string" || !revision) {
      pushToast(t("部分任务缺少可核对的版本。请刷新列表；若仍无法删除，请先打开并保存这些任务。"), "error");
      return null;
    }
    if (!confirmed) {
      const next = { id, expectedCreatedAt: createdAt, expectedUpdatedAt: revision };
      live.armed = next;
      setReview(next);
      return null;
    }
    if (live.armed !== review) return null;
    live.sending = true;
    setBusy(true);
    clear();
    return review;
  };
  const finish = () => { gate.current.sending = false; setBusy(false); };
  const item = run => ({
    id: "delete-task", icon: "trash", danger: true, keepOpen: true, disabled: busy, run,
    label: busy ? t("处理中…") : confirmed ? t("确认删除任务") : t("删除任务"),
    review: confirmed ? { title: t("将「{0}」移入回收站？", [task.title]), cancel: clear } : null,
  });
  return { confirmed, busy, clear, begin, finish, item };
}

// Undo is tied to the exact trash row. An older host without a receipt
// still exposes recovery through Maintenance, never an ID-only undo.
function notifyTaskDeleted(result, pushToast, refresh, title) {
  const message = t("任务已移到回收站");
  const entry = result?.data;
  if (!entry?.receipt) return pushToast(message, "info");
  let pending = false;
  const undo = async event => {
    if (pending) return;
    pending = true;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const { data } = await command("task.restoreReviewed", { id: entry.id, receipt: entry.receipt });
      pushToast(data?.skippedRelations ? t("已恢复任务，{0} 条关系因冲突或目标不存在而跳过。", [data.skippedRelations]) : t("任务已恢复"), "info");
    } catch (cause) {
      pushToast(cause.message, "error");
    } finally { await refresh(); }
  };
  pushToast(h(React.Fragment, null, h("span", null, h("span", null, message), " · ", clip(title, 48)),
    h("button", { type: "button", className: "sk-toast-undo", onClick: undo }, t("撤销"))), "info", 9000);
}

// Actionable notices must not disappear under the pointer or keyboard focus.
// The lifetime follows the rendered notice, including early removal/replacement.
function ToastNotice({ toast }) {
  const [hover, setHover] = React.useState(false);
  const [focus, setFocus] = React.useState(false);
  const interactive = typeof toast.text !== "string";
  React.useEffect(() => {
    if (interactive && (hover || focus)) return;
    const timeout = setTimeout(toast.dismiss, toast.duration);
    return () => clearTimeout(timeout);
  }, [toast, interactive, hover, focus]);
  return h("div", { className: cx("sk-toast", toast.tone === "error" && "error"),
    ...(interactive ? {
      onMouseEnter: () => setHover(true), onMouseLeave: () => setHover(false),
      onFocus: () => setFocus(true), onBlur: () => setFocus(false),
      onClick: event => { if (event.target.closest("button")) toast.dismiss(); },
    } : {}),
  }, toast.text);
}

function useToasts() {
  const [toasts, setToasts] = React.useState([]);
  const clearGroup = React.useCallback(group => {
    setToasts(list => list.some(item => item.group === group) ? list.filter(item => item.group !== group) : list);
  }, []);
  const push = React.useCallback((text, tone, duration, group, stillCurrent) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const level = tone || "info";
    const dismiss = () => setToasts(list => list.filter(item => item.id !== id));
    const notice = { id, text, tone: level, dismiss, group, stillCurrent, duration: duration || (level === "error" ? 5200 : 3200) };
    setToasts(list => {
      const keep = typeof text === "string"
        ? list.filter(item => item.tone !== level || item.text !== text) : list;
      return [...keep.slice(-3), notice];
    });
  }, []);
  return [toasts, push, clearGroup];
}
