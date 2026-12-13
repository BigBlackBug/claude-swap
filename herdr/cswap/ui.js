// The pieces the panel is drawn from. Colours are the theme's; motion is native, never a timer.
import { div, svg } from "gpui-kit";
import { h_flex, Input } from "gpui-base";
import { layoutOptions, theme } from "herdr";

/** A row with its children centred; `h_flex` alone stretches them. */
export const row = () => h_flex().items_center();

export const TYPE = { title: 15, body: 12.8, control: 12.5, value: 12, small: 11.5, label: 11 };

// Settings → Look, a layout's `motion` option: off, everything lands at once.
export const moving = () => { try { return layoutOptions().motion !== false; } catch { return true; } };
const SLIDE = { response: 330, damping: 0.82 };
export const ease = (el, property, duration = 200) => moving() ? el.transition(property, { duration, easing: "ease-out" }) : el;
export const spring = (el, property, policy = SLIDE) => moving() ? el.spring(property, policy) : el;
export const pulse = (el, on) => on && moving() ? el.loop("opacity", { from: 1, to: 0.55, period: 2800 }) : el;

export const warn = (t) => t.ansi3;
export const bad = (t) => t.ansi1;
export const hold = (_e, cx) => cx.stop_propagation(); // An unstopped press drags the window.

export const icon = (name, size = 14) => svg(`mods/cswap/${name}.svg`).size(size).flex_none();
export const spinner = (size = 14) => moving() ? icon("ring", size).spin(900) : icon("ring", size);

export function iconButton(t, id, label, name, onClick, { busy = false } = {}) {
  return row().id(id).size(24).flex_none().justify_center().rounded(6).cursor_pointer().text_color(t.muted)
    .hover((s) => s.bg(t.hover).text_color(t.foreground)).active((s) => s.opacity(0.72))
    .role("button").accessibility_label(label).tooltip(label)
    .on_mouse_down("left", hold).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(busy ? spinner(14) : icon(name));
}

/** `size`: "small" on the divider, "big" in a form, else a row's. */
export function button(t, id, label, onClick, { primary = false, disabled = false, busy = false, size = "", glyph = "" } = {}) {
  const small = size === "small", big = size === "big", off = disabled || busy;
  return row().id(id).h(small ? 22 : big ? 32 : 26).px(small ? 7 : big ? 14 : 10).gap(small ? 5 : 6).flex_none().justify_center()
    .rounded(big ? 8 : 6).text_size(small ? TYPE.small : TYPE.control).font_medium().whitespace_nowrap()
    .text_color(primary ? t.solid_foreground : t.foreground)
    .when(primary, (el) => el.bg(t.solid))
    .when(!small, (el) => el.border(1).border_color(primary ? t.solid : t.input).when(!primary, (b) => b.bg(t.raised)))
    .when(off, (el) => el.opacity(0.5))
    .when(!off, (el) => el.cursor_pointer().hover((s) => primary ? s.opacity(0.9) : s.bg(t.hover)).active((s) => s.opacity(0.72))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }))
    .role("button").accessibility_label(label).on_mouse_down("left", hold)
    .when(busy, (el) => el.child(spinner(small ? 11 : 13)))
    .when(Boolean(glyph) && !busy, (el) => el.child(icon(glyph, 11)))
    .child(label);
}

export const field = (t, state, { big = false, wrong = false } = {}) => Input.new(state)
  .h(big ? 36 : 26).w_full().px(big ? 10 : 8).rounded(big ? 8 : 6).border(1).border_color(wrong ? warn(t) : t.accent)
  .bg(t.background).text_size(TYPE.body).text_color(t.foreground);

/** How much is used, with a line at the threshold. `full`: drawn at its value, else at 0 to grow from. */
export function bar(t, id, pct, width, { tone = null, line = null, full = true, knob = false } = {}) {
  return div().id(id).relative().flex_none().w(width).h(4).rounded(2).bg(t.input)
    .when(pct !== null, (el) => el.child(ease(div().id(`${id}-fill`).absolute().left(0).top(0).h(4).rounded(2).bg(tone ?? t.muted)
      .w(full ? Math.round(width * Math.min(100, pct)) / 100 : 0), "width", 320)))
    .when(line !== null, (el) => el.child(div().id(`${id}-line`).absolute().bg(t.foreground)
      .top(knob ? -4 : -3).h(knob ? 12 : 10).w(knob ? 4 : 2).rounded(knob ? 2 : 0).left(width * line / 100 - (knob ? 2 : 1))));
}

/**
 * Text that rolls when it changes. Two slots, one above the other: the new text takes the hidden one,
 * and both slide. `memory` is the view's own Map; the slots keep their ids, so the motion is native.
 */
export function roll(memory, key, text, { h = 16, right = false, max = 0 } = {}) {
  const r = memory.get(key) ?? { on: 0, said: [text, ""] };
  if (r.said[r.on] !== text) {
    r.on = 1 - r.on;
    r.said[r.on] = text;
  }
  memory.set(key, r);
  const slot = (i) => {
    const on = r.on === i;
    const el = row().id(`${key}-${i}`).h(h).whitespace_nowrap().top(on ? 0 : i ? h : -h).opacity(on ? 1 : 0)
      .when(on, (s) => s.relative()).when(!on, (s) => right ? s.absolute().right(0) : s.absolute().left(0))
      .child(max ? div().max_w(max).truncate().child(r.said[i]) : r.said[i]);
    return spring(ease(el, "opacity", 180), "top");
  };
  return row().id(key).relative().h(h).flex_none().overflow_hidden().when(right, (el) => el.justify_end()).child(slot(0)).child(slot(1));
}

export const palette = () => theme();
