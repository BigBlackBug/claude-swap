// A stand-in for Herdr and its UI kit, so `node --test` can draw the panel and press what it drew.
// Importing this file makes "gpui-kit", "gpui-base" and "herdr" resolve to it.
import { register } from "node:module";

const self = import.meta.url;
register(`data:text/javascript,${encodeURIComponent(`export const resolve = (name, at, next) =>
  ["gpui-kit", "gpui-base", "herdr"].includes(name) ? { url: ${JSON.stringify(self)}, shortCircuit: true } : next(name, at);`)}`);

/** An element records what was called on it: `calls` in order, `kids`, and `on` for its handlers. */
export function el(tag, arg) {
  const node = { tag, arg, calls: [], kids: [], on: {}, style: {} };
  const proxy = new Proxy(node, {
    get(target, name) {
      if (name in target || typeof name === "symbol" || name === "then" || name === "toJSON") return target[name];
      return (...args) => {
        if (name === "when") return args[0] ? args[1](proxy) : proxy;
        if (name === "child") target.kids.push(args[0]);
        else if (name === "children") target.kids.push(...args[0]);
        else if (name.startsWith("on_")) target.on[name] = args.at(-1);
        else target.calls.push([name, ...args]), target.style[name] = args[0] ?? true;
        return proxy;
      };
    },
  });
  return proxy;
}

export class View {}
export const div = () => el("div"), h_flex = () => el("h"), v_flex = () => el("v");
export const svg = (path) => el("svg", path), image = (path) => el("image", path);
export const Input = { new: (state) => el("input", state) };
export const ScrollHandle = { new: () => ({}) };
export const InputState = {
  new: ({ value = "", placeholder = "" }) => {
    const on = {};
    return { placeholder, value: () => value, focus() {}, release() {}, on: (name, f) => { on[name] = f; },
      type: (text, cx) => { value = text; on.change?.(null, cx); }, fire: (name, cx) => on[name]?.(null, cx) };
  },
};

export const world = { props: {}, shared: {}, opened: [], closed: [], toasts: [], exec: null, hc: null, files: {}, checking: false, motion: true, commands: [], ran: [] };
export const THEME = { background: "#232923", chrome: "#1a1f1a", popover: "#262c26", raised: "#333a33", hover: "#2e352e", selected: "#363d36", border: "#3b433b", input: "#4a524a",
  foreground: "#f1eee2", muted: "#a5aa9f", dim: "#747b72", accent: "#69a5d6", solid: "#f1eee2", solid_foreground: "#1a1f1a", ansi1: "#ee7484", ansi2: "#a9c47f", ansi3: "#d9c66c" };
export const run = (name, args) => { world.ran.push([name, args]); };
export const theme = () => THEME, settings = () => ({ zoom: 1 }), window = () => ({ visible: true }), checking = () => world.checking;
export const layoutOptions = () => ({ motion: world.motion }), props = () => world.props, shared = (k) => world.shared[k];
export const setShared = (k, v) => { world.shared[k] = v; }, notify = (n) => { world.toasts.push(n); };
export const openOverlay = (spec) => { world.opened.push(spec); return `overlay-${world.opened.length}`; }, closeOverlay = (id) => { world.closed.push(id); };
export const exec = (...a) => world.exec(...a), hc = (...a) => world.hc(...a), readTextFile = async (p) => world.files[p] ?? null;
export const nextCommand = () => new Promise((resolve) => world.commands.push(resolve));

/** A context whose timers wait for `run()`. */
export function context() {
  const timers = [];
  const cx = {
    clipboard: "", notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {} }), write_to_clipboard: (text) => { cx.clipboard = text; },
    sleep: () => new Promise(setImmediate), spawn: (body) => { Promise.resolve(body(cx)); },
    timer: { after: (_ms, f) => timers.push(f), every() {} },
    run: async () => { for (let i = 0; i < 4; i++) { for (const f of timers.splice(0)) f(cx); await new Promise(setImmediate); } },
  };
  return cx;
}

export const find = (node, id) => {
  if (node?.style?.id === id) return node;
  for (const kid of node?.kids ?? []) { const hit = find(kid, id); if (hit) return hit; }
  return null;
};
export const text = (node) => typeof node === "string" ? node : (node?.kids ?? []).map(text).filter(Boolean).join(" ");
