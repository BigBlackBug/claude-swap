// Claude Code accounts: a button for the top bar, and the panel it opens over the terminal.
// One mod, two views: the layout places the button, the button opens this same mod with `view: "panel"`.
import { View, div, image } from "gpui-kit";
import { v_flex, InputState, ScrollHandle } from "gpui-base";
import { checking, closeOverlay, exec, hc, nextCommand, notify, openOverlay, props, readTextFile, run as command, setShared, settings, shared, window } from "herdr";
import * as core from "./core.js";
import { createStore } from "./store.js";
import { TYPE, bad, bar, button, ease, field, hold, icon, iconButton, moving, palette, pulse, roll, row, spinner, spring, warn } from "./ui.js";

const store = createStore({ exec, hc, readTextFile, notify, shared, setShared, now: () => Date.now() });

const WIDTH = { mini: 324, full: 788 }, FORM = 380, HEIGHT = 720;
const COL = 128, GAP = 18, ACTIONS = 112, ROW = 56, STEP = 40;
const UV = "curl -LsSf https://astral.sh/uv/install.sh | sh";
const zoom = () => Number(settings()?.zoom) || 1;

/** The pressed element's top left, in the window's pixels like every event position. */
const corner = ({ position, local_position: at }) => ({ x: position.x - (at?.x ?? 0), y: position.y - (at?.y ?? 0) });

const widthOf = (name) => WIDTH[name === "loading" ? store.prefs().mini ? "mini" : "full" : name] ?? FORM;

// Reloading the mod while a panel is open leaves it with a `store` of its own, which the button can't reach.
// The window's id outlives the reload, so the new button closes that window.
const OPEN = "cswap.panel";
const opened = (id) => { store.panel = id; if ((shared(OPEN) ?? null) !== id) setShared(OPEN, id); };

/** What the panel shows now. */
function face() {
  if (store.phase === "missing" || store.phase === "old") return store.busy === "install" ? "installing" : "install";
  if (store.phase !== "ready") return store.phase;
  if (store.view !== "main") return store.view;
  return !store.rows.length ? "empty" : store.prefs().mini ? "mini" : "full";
}

// A window keeps its top left, and the panel hangs from the button's right edge, so every width is a
// window of its own: the wider one opens over the narrower and grows out of it.
function open(width, { from = null, replaces = null } = {}) {
  const a = store.anchor, z = zoom();
  const at = a ? { x: Math.max(8 * z, a.x + a.width - width * z), y: a.y + a.height + 12 * z } : undefined;
  store.open = true;
  store.closing = false;
  opened(openOverlay({ mod: "cswap", kind: "window", frame: "none", ...(at ? { at } : {}), props: { view: "panel", width, from, replaces } }));
}

function forget() {
  if (shared(OPEN) === store.panel) opened(null); // Else a newer panel is already up.
  store.panel = null;
  store.open = store.closing = false;
  store.changed();
}

function toggle(cx) {
  if (store.panel) {
    const id = store.panel;
    store.closing = true;
    store.changed();
    // The panel slides out and closes itself; one that can't hear this store is closed here.
    return void cx.timer.after(500, () => {
      if (store.panel !== id) return;
      closeOverlay(id);
      forget();
    });
  }
  open(widthOf(face()));
  store.changed();
  cx.spawn(() => store.tick(true), { owner: null });
}

export default class Cswap extends View {
  init(_props, cx) {
    this.p = props() ?? {};
    this.panel = this.p.view === "panel";
    this.rolls = new Map();
    this.menu = null; // { kind: "menu" | "remove" | "ask", n }
    this.ask = null; // The account a running wave has to give way to, in the compact view.
    this.ed = null; // The field being typed in.
    this.slide = null; // The threshold under the pointer.
    this.drag = null; // The step under the pointer.
    this.hover = null;
    this.copied = "";
    this.height = null;
    this.w = this.p.from ?? this.p.width;
    this.shown = !this.panel || Boolean(this.p.replaces) || !moving();
    this.grown = this.shown;
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    if (checking()) return;
    cx.spawn(async (cx) => { for (;;) { await store.next(); this.settle(cx); cx.notify(); } });
    this.begin(cx);
    if (this.panel) {
      cx.timer.after(16, (cx) => { this.shown = this.grown = this.ready = true; this.w = widthOf(face()); cx.notify(); });
      if (this.p.replaces) cx.timer.after(60, () => closeOverlay(this.p.replaces));
      return this.settle(cx);
    }
    cx.spawn(async (cx) => {
      for (;;) if (await nextCommand() === "toggle") toggle(cx);
    });
    if (!store.panel && shared(OPEN)) {
      closeOverlay(shared(OPEN));
      opened(null);
    }
  }

  /** Every copy keeps its store read; the store itself does nothing twice. */
  begin(cx) {
    cx.timer.every(5000, (cx) => cx.spawn(() => store.tick(window()?.visible !== false), { owner: null }));
    const start = (cx) => cx.spawn(async () => {
      await store.start();
      if (store.phase !== "missing" || store.told) return;
      store.told = true;
      notify({ level: "info", title: "cswap is not installed", body: "Install it to switch Claude accounts here", action: { name: "cswap.toggle" } });
    }, { owner: null });
    if (!store.started) start(cx);
    store.started = true;
    // A reload can drop the copy that began the first read, and the read with it.
    cx.timer.after(1500, (cx) => { if (store.phase === "loading") start(cx); });
  }

  async close() {
    if (this.panel && store.panel === this.p.overlay) forget();
  }

  /** After the store changed: the right width, the right field, or the way out. */
  settle(cx) {
    if (!this.panel || this.moved) return;
    if (store.closing) {
      this.moved = true;
      this.shown = false;
      return void cx.timer.after(moving() ? 150 : 0, () => closeOverlay(this.p.overlay));
    }
    const now = face(), width = widthOf(now);
    if (now !== this.face) {
      this.face = now;
      this.menu = this.ask = this.drag = this.slide = null;
      this.endEdit();
      this.popped = false;
      if (now === "named") cx.timer.after(30, (cx) => { this.popped = true; cx.notify(); });
      if (now === "who") this.edit("email", "", (v) => {
        if (v && !core.validEmail(v)) return "Enter a full email address";
        this.act(cx, (sleep) => store.signIn({ email: v }, sleep));
      }, cx, { placeholder: "name@company.com", blur: false });
      if (now === "named") this.edit("added", "", (v) => this.saveName(store.added.n, v, () => { store.view = "main"; store.changed(); }), cx, { blur: false });
    }
    if (width > this.p.width) {
      this.moved = true;
      open(width, { from: this.p.width, replaces: this.p.overlay });
    } else if (width === this.p.width) {
      if (this.ready) this.w = width; // The first frame is drawn at the width it grows from.
    } else if (width !== this.w) {
      this.w = width;
      cx.timer.after(moving() ? 300 : 0, () => {
        if (this.moved || this.w !== width) return;
        this.moved = true;
        open(width, { replaces: this.p.overlay });
      });
    }
  }

  // Work outlives the copy that asked for it: the panel may be closed while a browser is open.
  act(cx, body) {
    cx.spawn((cx) => body((ms) => cx.sleep(ms)), { owner: null });
  }

  // ---- fields ----------------------------------------------------------------

  /** Opens a field. `commit(text)` returns what is wrong, or nothing. */
  edit(id, value, commit, cx, { placeholder = "", blur = true } = {}) {
    this.endEdit();
    const input = InputState.new({ value, placeholder });
    const ed = this.ed = { id, input, commit, wrong: "", at: Date.now() };
    input.on("submit", (_e, cx) => this.commit(ed, cx));
    input.on("change", (_e, cx) => { if (ed.wrong) { ed.wrong = ""; cx.notify(); } });
    // A field not drawn yet loses the keyboard once; that is not the person leaving it.
    if (blur) input.on("blur", (_e, cx) => { if (Date.now() - ed.at > 300) this.commit(ed, cx, true); });
    input.focus();
    cx.timer.after(60, () => { if (this.ed === ed) input.focus(); });
    cx.notify();
  }

  commit(ed, cx, leaving = false) {
    if (this.ed !== ed) return;
    ed.wrong = ed.commit(ed.input.value().trim()) || "";
    if ((!ed.wrong || leaving) && this.ed === ed) this.endEdit();
    cx.notify();
  }

  endEdit() {
    const input = this.ed?.input;
    this.ed = null;
    input?.release?.();
  }

  saveName(n, text, then) {
    const name = text.toLowerCase(), wrong = core.nameProblem(name, n, store.rows);
    if (wrong) return wrong;
    const known = store.rows.find((a) => a.n === n);
    if (!known || known.alias !== name) store.rename(n, name);
    then?.();
  }

  key(e, cx) {
    if (e.key !== "escape") return;
    cx.stop_propagation();
    if (this.menu || this.ask) this.menu = this.ask = null;
    else if (this.ed && this.ed.id !== "email" && this.ed.id !== "added") this.endEdit();
    else if (store.view === "who") { store.view = "main"; store.changed(); }
    else { store.closing = true; store.changed(); }
    cx.notify();
  }

  // ---- the button ------------------------------------------------------------

  render(cx) {
    const t = palette();
    return this.panel ? this.drawPanel(t, cx) : this.drawButton(t);
  }

  drawButton(t) {
    const a = store.rows.find((x) => x.active), run = store.run(), wave = run?.on && run.wave, near = core.nearest(a, store.lim);
    const none = store.phase === "missing" || (store.phase === "ready" && !store.rows.length);
    const says = store.phase === "loading" ? "" : none ? "Set up accounts" : store.phase === "old" ? "Update cswap" : store.phase === "error" ? "Accounts unavailable"
      : !a ? "Not signed in" : a.out ? "Sign in" : wave ? `${run.step + 1}/${run.steps.length}` : near ? `${near.win} ${near.over ? "?" : `${near.pct}%`}` : "";
    const on = Boolean(store.panel) && !store.closing;
    const claude = image("mods/cswap/claude.svg").w(16).h(10);
    return row().id("cswap-root").size_full().pr(12).justify_end().bg(t.chrome).border_b(1).border_color(t.border).child(
      row().id("cswap").h(26).px(8).gap(6).flex_none().rounded(6).cursor_pointer().text_size(TYPE.control).font_medium().whitespace_nowrap()
        .text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .active((s) => s.opacity(0.72)).on_size_change((size) => this.fit(size.width / zoom()))
        .role("button").accessibility_label(["Claude accounts", a?.name, says].filter(Boolean).join(", "))
        .tooltip(a ? `${a.email}${wave ? "\nWave is running" : run?.on ? "\nAuto-switch by limits is running" : ""}` : "Claude accounts")
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); if (e.bounds) store.anchor = { ...corner(e), width: e.bounds.width, height: e.bounds.height }; })
        .on_click((_e, cx) => toggle(cx))
        .child(div().w(16).h(14).relative().flex_none().child(div().id("claude").absolute().left(0).top(2).w(16).h(10)
          .when(Boolean(wave) && moving(), (el) => el.loop("top", { from: 3, to: -1, period: 840, easing: "ease-out" })).child(claude)))
        .when(Boolean(a) && !none, (el) => el.child(div().text_color(t.foreground).child(roll(this.rolls, "bar-name", a.name, { max: 90 }))))
        .when(Boolean(says), (el) => el.child(div().when(Boolean(a?.out) && !none, (s) => s.text_color(warn(t))).child(roll(this.rolls, "bar-value", says)))));
  }

  /** A layout block has a set width, so the button's own sets it: the bar beside it keeps the rest. */
  fit(width) {
    const px = Math.ceil((width + 12) / 4) * 4;
    if (!this.p.block || px === this.px) return;
    this.px = px;
    command("layout.resize", { id: this.p.block, px });
  }

  // ---- the panel -------------------------------------------------------------

  drawPanel(t, cx) {
    const now = this.face ?? face(), width = widthOf(now);
    const body = now === "mini" ? this.mini(t) : now === "full" ? this.full(t) : this.form(t, now);
    const tall = this.height === null ? null : Math.min(HEIGHT, this.height + 2);
    let card = v_flex().id("cswap-card").relative().left(this.p.width - this.w).w(this.w).top(this.shown ? 0 : -6).opacity(this.shown ? 1 : 0)
      .when(tall !== null, (el) => el.h(tall)).max_h(HEIGHT).overflow_hidden().rounded(10).border(1).border_color(t.border).bg(t.popover).shadow_lg()
      .text_size(TYPE.body).text_color(t.foreground).role("dialog").accessibility_label("Claude accounts");
    for (const property of ["width", "left", "height"]) card = spring(card, property, { response: 300, damping: 0.9 });
    card = ease(ease(card, "opacity", 150), "top", 150);
    // The content keeps its own width and the card's right edge while the card grows or shrinks around it.
    const content = v_flex().id(`cswap-${now}`).relative().w(width - 2).flex_none()
      .on_size_change((size, cx) => {
        const h = size.height / zoom();
        if (Math.abs((this.height ?? -1) - h) < 0.5) return;
        this.height = h;
        cx.notify();
      }).child(body);
    return div().id("cswap-panel").w(this.p.width).track_focus(this.handle)
      .on_mouse_down("left", hold).on_key_down((e, cx) => this.key(e, cx))
      .on_window_mouse_move((e, cx) => this.pointer(e, cx)).on_window_mouse_up("left", (_e, cx) => this.drop(cx))
      .child(card.child(div().id("cswap-scroll").w_full().h_full().overflow_y_scroll().track_scroll(this.scroll)
        .child(row().items_start().justify_end().child(content))));
  }

  /** An error or an old list, said where the panel is already being read. */
  trouble(t) {
    return row().id("cswap-error").items_start().gap(6).px(8).py(6).role("alert").text_size(TYPE.small).text_color(bad(t))
      .child(div().pt(2).child(icon("warn", 12))).child(div().flex_1().min_w(0).whitespace_normal().child(store.error))
      .child(iconButton(t, "cswap-error-close", "Dismiss", "x", () => { store.error = ""; store.changed(); }));
  }

  age(t) {
    const old = store.stale(), said = store.failed ? "Not updated" : old ? `${old} old` : "";
    return !said ? null : row().id("cswap-age").gap(6).flex_none().text_size(TYPE.small).text_color(warn(t))
      .when(Boolean(store.failed), (el) => el.tooltip(store.failed)).child(icon("warn", 12)).child(said);
  }

  /** What the Start button does now: [label, icon, action]. */
  control() {
    const run = store.run(), go = (what) => (cx) => this.act(cx, (sleep) => store.launch(what, sleep)), stop = (cx) => this.act(cx, () => store.stop());
    if (run?.on) return [run.wave ? "Stop wave" : "Stop", "stop", stop];
    if (run) return [run.wave ? "Resume wave" : "Resume", "play", go("resume")];
    if (store.prefs().auto === "limits") return ["Start", "play", go("limits")];
    if (store.steps().length) return ["Start wave", "play", go("wave")];
    return ["Set up wave", "plus", () => store.set({ mini: false, auto: "wave" })];
  }

  pick(a, cx) {
    const run = store.run();
    if (a.out) return this.act(cx, (sleep) => store.signIn({ account: a }, sleep));
    if (a.active) return;
    if (run?.on && run.wave) {
      if (store.prefs().mini) this.ask = a.n;
      else this.menu = { kind: "ask", n: a.n };
      return cx.notify();
    }
    this.act(cx, () => store.switchTo(a.n));
  }

  // ---- compact ---------------------------------------------------------------

  mini(t) {
    const run = store.run(), rows = store.rows, at = rows.findIndex((a) => a.active), limits = run ? !run.wave : store.prefs().auto === "limits";
    const steps = run ? run.steps : limits ? [] : store.steps();
    return v_flex().p(5)
      .child(v_flex().relative()
        .when(at >= 0, (el) => el.child(spring(div().id("mini-plate").absolute().left(0).top(at * 36).w(WIDTH.mini - 12).h(36).rounded(7).bg(t.selected).border(1).border_color(t.input), "top")))
        .children(rows.map((a) => this.miniRow(t, a))))
      .child(this.divider(t, run, limits))
      .when(Boolean(store.error), (el) => el.child(this.trouble(t)))
      .when(steps.length > 0, (el) => el.child(this.miniSteps(t, run, steps)));
  }

  miniRow(t, a) {
    const tip = [a.email, a.out ? "Login expired" : a.note, a.h && `5h ${a.h.pct}%${a.h.left ? `, resets in ${a.h.left}` : ""}`, a.w && `Week ${a.w.pct}%${a.w.left ? `, resets in ${a.w.left}` : ""}`,
      ...a.model.map((m) => `${m.name} ${m.pct}%`), a.held && "Manual only", !a.out && a.loginEnds && `Login ends in ${a.loginEnds}`].filter(Boolean).join("\n");
    return row().id(`mini-${a.key}`).relative().h(36).px(8).gap(8).rounded(7).cursor_pointer().text_color(a.active ? t.foreground : t.muted)
      .when(!a.active, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground))).when(a.active, (el) => el.font_medium())
      .role("button").aria_selected(a.active).accessibility_label(a.out ? `Sign in as ${a.name}` : a.active ? `${a.name}, active` : `Switch to ${a.name}`).tooltip(tip)
      .on_mouse_down("left", hold).on_click((_e, cx) => this.pick(a, cx))
      .child(div().flex_1().min_w(0).truncate().child(a.name))
      .when(store.busy === `switch ${a.n}`, (el) => el.child(spinner(13)))
      .when(a.out, (el) => el.child(div().flex_none().text_size(TYPE.small).text_color(warn(t)).child("Sign in")))
      .when(!a.out && !a.h && !a.w, (el) => el.child(div().flex_none().text_size(TYPE.small).text_color(t.muted).child(a.note)))
      .when(!a.out && Boolean(a.h || a.w), (el) => this.miniLimit(el, t, a));
  }

  // One limit per row; a press on the figure shows the other one on every row. Without a 5-hour limit it is the week either way.
  miniLimit(el, t, a) {
    const win = store.prefs().win, five = Boolean(a.h) && (win === "5h" || !a.w), m = five ? a.h : a.w, line = core.lines(a, store.lim)[five ? "h" : "w"];
    const said = `${five ? "5h" : "7d"} ${m.over ? "?" : m.pct >= 100 && m.left ? `in ${m.left}` : `${m.pct}%`}`, other = win === "5h" ? "7d" : "5h";
    return el.child(bar(t, `mini-bar-${a.key}`, m.over ? 0 : m.pct, 72, { tone: this.tone(t, m, line), full: this.grown }))
      .child(row().w(84).flex_none().justify_end().child(row().id(`mini-value-${a.key}`).h(24).px(6).mr(-6).flex_none().rounded(5).cursor_pointer().text_size(TYPE.small).font_normal()
        .hover((s) => s.bg(t.input).text_color(t.foreground)).active((s) => s.opacity(0.72)).role("button").accessibility_label(`${said}, show ${other}`)
        .on_mouse_down("left", hold).on_click((_e, cx) => { cx.stop_propagation(); store.set({ win: other }); })
        .child(roll(this.rolls, `mini-said-${a.key}`, said, { right: true }))));
  }

  tone(t, m, line) {
    return m.over ? null : m.pct >= 100 ? bad(t) : m.pct >= line || m.fast ? warn(t) : null;
  }

  divider(t, run, limits) {
    const [label, glyph, action] = this.control(), busy = store.busy === "run", ask = this.ask;
    const note = ask ? div().child("Wave is running") : run?.cut ? div().text_color(warn(t)).child("Interrupted") : this.age(t) ?? (limits ? div().child("By limits") : null);
    return row().id("mini-divider").h(28).mt(2).pl(8).pr(4).gap(2).text_size(TYPE.small).text_color(t.muted)
      .when(Boolean(note), (el) => el.child(note.flex_none()))
      .child(div().flex_1().h(1).bg(t.border).mr(6).ml(note ? 8 : 0))
      .when(Boolean(ask), (el) => el
        .child(button(t, "ask-no", "Cancel", (cx) => { this.ask = null; cx.notify(); }, { size: "small" }))
        .child(button(t, "ask-yes", "Stop and switch", (cx) => { this.ask = null; this.act(cx, () => store.switchTo(ask)); }, { size: "small", primary: true })))
      .when(!ask, (el) => el.child(button(t, "mini-run", label, action, { size: "small", glyph, busy }))
        .child(iconButton(t, "mini-grow", "Show everything", "grow", () => store.set({ mini: false }))));
  }

  miniSteps(t, run, steps) {
    return v_flex().relative()
      .when(Boolean(run), (el) => el.child(spring(div().id("mini-step").absolute().left(0).top(run.step * 32).w(WIDTH.mini - 12).h(32).rounded(7).bg(t.selected), "top")))
      .children(steps.map((s, i) => {
        const now = run && i === run.step, past = run && i < run.step, last = i === steps.length - 1;
        const five = Boolean(s.a.h) && (s.h || !s.w || !s.a.w), m = five ? s.a.h : s.a.w, line = five ? s.h ?? core.lines(s.a, store.lim).h : s.w ?? core.lines(s.a, store.lim).w;
        const said = s.a.out ? "Sign in" : last ? "ends here" : "";
        return row().id(`mini-step-${i}`).relative().h(32).px(8).gap(8).text_size(TYPE.value).text_color(now ? t.foreground : t.muted)
          .child(this.mark(t, run, i, now, past)).child(div().flex_1().min_w(0).truncate().child(s.a.name))
          .when(!past && Boolean(said), (el) => el.child(div().flex_none().text_size(TYPE.small).when(s.a.out === true, (d) => d.text_color(warn(t))).child(said)))
          .when(!past && !said && Boolean(m), (el) => el.child(bar(t, `mini-step-bar-${i}`, m.over ? 0 : m.pct, 72, { tone: m.pct >= 100 ? bad(t) : null, line, full: this.grown }))
            .child(row().w(84).flex_none().justify_end().text_size(TYPE.small).child(roll(this.rolls, `mini-step-said-${i}`, `${five ? "5h" : "7d"} ${m.over ? "?" : m.pct}/${line}%`, { right: true }))));
      }));
  }

  mark(t, run, i, now, past) {
    const el = row().id(`mark-${i}`).w(14).h(16).flex_none().justify_center().text_color(now ? t.foreground : t.muted);
    return now ? pulse(el.child(icon(run.on ? "play" : "pause", 11)), run.on) : el.child(past ? icon("check", 12) : String(i + 1));
  }

  // ---- everything ------------------------------------------------------------

  full(t) {
    const rows = store.rows, at = rows.findIndex((a) => a.active), model = core.modelNames(rows)[0];
    const head = (text) => div().w(COL).flex_none().truncate().child(text);
    return v_flex().relative().pb(8)
      .child(row().h(50).pl(16).pr(12).gap(8)
        .child(div().flex_1().text_size(TYPE.title).font_semibold().role("heading").child("Claude accounts"))
        .child(this.age(t) ?? div())
        .child(iconButton(t, "full-refresh", "Refresh", "refresh", (cx) => this.act(cx, () => store.refresh()), { busy: store.loading }))
        .child(button(t, "full-add", "Add account", () => { store.view = "who"; store.error = ""; store.changed(); }))
        .child(iconButton(t, "full-shrink", "Show less", "shrink", () => store.set({ mini: true }))))
      .when(Boolean(store.error), (el) => el.child(div().px(8).child(this.trouble(t))))
      .child(row().h(22).px(16).gap(GAP).text_size(TYPE.label).font_medium().text_color(t.muted)
        .child(div().flex_1()).child(head("5 hours")).child(head("Week")).child(head(model ? `${model}, week` : "")).child(div().w(ACTIONS).flex_none()))
      .child(v_flex().relative().mx(8)
        .when(at >= 0, (el) => el.child(spring(div().id("full-plate").absolute().left(0).top(at * ROW).w(WIDTH.full - 18).h(ROW).rounded(8).bg(t.selected).border(1).border_color(t.input), "top")))
        .children(rows.map((a) => this.fullRow(t, a, model)))
        .when(Boolean(this.menu), (el) => this.popup(el, t)))
      .child(this.auto(t));
  }

  fullRow(t, a, model) {
    const lines = core.lines(a, store.lim), naming = this.ed?.id === `name-${a.n}`, over = this.hover === a.key;
    const scoped = model && a.model.find((m) => m.name === model);
    const who = naming
      ? div().id(`name-field-${a.n}`).child(field(t, this.ed.input, { wrong: Boolean(this.ed.wrong) }))
      : row().gap(6).child(div().id(`name-${a.n}`).min_w(0).truncate().cursor_pointer().when(a.active, (el) => el.font_medium()).hover((s) => s.underline())
        .role("button").accessibility_label(`Rename ${a.name}`).tooltip(a.email).on_mouse_down("left", hold)
        .on_click((_e, cx) => this.edit(`name-${a.n}`, a.alias, (v) => this.saveName(a.n, v), cx, { placeholder: "Short name" })).child(a.name))
        .when(a.held, (el) => el.child(div().flex_none().px(5).rounded(4).border(1).border_color(t.input).text_size(TYPE.label).text_color(t.muted).child("manual only")))
        .child(ease(div().id(`pen-${a.n}`).flex_none().text_color(t.muted).opacity(over ? 1 : 0).child(icon("pen", 12)), "opacity", 120));
    const wide = (el) => el.w(COL * 3 + GAP * 2).flex_none().gap(6).text_size(TYPE.small);
    return row().id(`full-${a.key}`).relative().h(ROW).px(8).gap(GAP).rounded(8).when(!a.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_hover((inside, cx) => { const next = inside ? a.key : this.hover === a.key ? null : this.hover; if (next !== this.hover) { this.hover = next; cx.notify(); } })
      .child(v_flex().flex_1().min_w(0).child(who)
        .when(naming && Boolean(this.ed?.wrong), (el) => el.child(div().role("alert").text_size(TYPE.small).text_color(warn(t)).truncate().child(this.ed.wrong)))
        .when(!naming, (el) => el.child(row().gap(6).text_size(TYPE.small).text_color(t.muted).child(a.plan || " ")
          .when(Boolean(a.loginEnds) && !a.out, (s) => s.child(div().text_color(warn(t)).child(`Login ends in ${a.loginEnds}`))))))
      .when(a.out, (el) => el.child(wide(row()).text_color(warn(t)).child(icon("warn", 13)).child("Login expired")))
      .when(!a.out && Boolean(a.note), (el) => el.child(wide(row()).text_color(t.muted).child(a.note)))
      .when(!a.out && !a.note, (el) => el.child(this.meter(t, `${a.key}h`, a.h, lines.h, "No 5h limit")).child(this.meter(t, `${a.key}w`, a.w, lines.w))
        .child(this.meter(t, `${a.key}m`, scoped, store.lim.model ? lines.w : null)))
      .child(row().w(ACTIONS).flex_none().justify_end().gap(4)
        .child(a.out ? button(t, `in-${a.n}`, "Sign in", (cx) => this.pick(a, cx))
          : a.active ? div().pr(4).text_size(TYPE.control).font_medium().child("Active")
            : button(t, `to-${a.n}`, "Switch", (cx) => this.pick(a, cx), { busy: store.busy === `switch ${a.n}`, disabled: Boolean(store.busy) }))
        .child(iconButton(t, `more-${a.n}`, `More for ${a.name}`, "dots", (cx) => { this.menu = this.menu?.n === a.n ? null : { kind: "menu", n: a.n }; cx.notify(); })));
  }

  meter(t, id, m, line, none = "") {
    if (!m) return div().w(COL).flex_none().text_size(TYPE.small).text_color(t.muted).child(none);
    const tone = this.tone(t, m, line ?? 101);
    return v_flex().id(`meter-${id}`).w(COL).flex_none().gap(5)
      .tooltip([m.left && `Resets in ${m.left}`, m.fast && "Runs out before the reset at this rate", m.over && "The window has reset since the last reading"].filter(Boolean).join("\n") || `${m.pct}% used`)
      .child(row().h(16).justify_between().text_size(TYPE.value)
        .child(row().gap(3).child(roll(this.rolls, `said-${id}`, m.over ? "?" : `${m.pct}%`)).when(Boolean(tone), (el) => el.child(div().text_color(tone).child(icon(m.pct < 100 && m.fast ? "fast" : "warn", 12)))))
        .child(div().text_size(TYPE.label).text_color(t.muted).child(m.left)))
      .child(bar(t, `bar-${id}`, m.over ? 0 : m.pct, COL, { tone, line, full: this.grown }));
  }

  /** A row's menu, or its question. Drawn last, over the rows, with a sheet under it that a press beside it lands on. */
  popup(el, t) {
    const { kind, n } = this.menu, a = store.rows.find((x) => x.n === n), i = store.rows.indexOf(a);
    if (!a) return el;
    const shut = (cx) => { this.menu = null; cx.notify(); };
    const item = (id, label, onClick, red = false) => row().id(id).h(28).px(8).rounded(6).cursor_pointer().text_size(TYPE.control).when(red, (s) => s.text_color(bad(t)))
      .hover((s) => s.bg(t.hover)).role("menu_item").on_mouse_down("left", hold).on_click((_e, cx) => { cx.stop_propagation(); this.menu = null; onClick(cx); cx.notify(); }).child(label);
    const question = (text, label, go) => v_flex().gap(10).p(6).child(div().whitespace_normal().child(text))
      .child(row().justify_end().gap(6).child(button(t, "popup-no", "Cancel", shut)).child(button(t, "popup-yes", label, (cx) => { this.menu = null; this.act(cx, go); cx.notify(); }, { primary: true })));
    const body = kind === "ask" ? question(`Stop the wave and switch to ${a.name}?`, "Stop and switch", () => store.switchTo(n))
      : kind === "remove" ? question(`Remove ${a.name} from cswap? Its saved login is deleted from this machine.`, "Remove", () => store.remove(n))
        : v_flex().child(item("menu-in", "Sign in again", (cx) => this.act(cx, (sleep) => store.signIn({ account: a }, sleep))))
          .child(item("menu-hold", a.held ? "Include in auto-switch" : "Exclude from auto-switch", () => store.hold(n, !a.held)))
          .when(!a.active, (m) => m.child(item("menu-remove", "Remove…", () => { this.menu = { kind: "remove", n }; }, true)));
    return el.child(div().id("popup-sheet").absolute().left(0).top(0).w_full().h(store.rows.length * ROW).on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); shut(cx); }))
      .child(v_flex().id("popup").absolute().right(8).top(i * ROW + 44).w(kind === "menu" ? 196 : 300).p(4).rounded(8).border(1).border_color(t.input).bg(t.raised).shadow_lg()
        .role(kind === "menu" ? "menu" : "dialog").on_mouse_down("left", hold).child(body));
  }

  // ---- auto-switch -----------------------------------------------------------

  auto(t) {
    const run = store.run(), limits = run ? !run.wave : store.prefs().auto === "limits", steps = run ? run.steps : store.steps(), busy = store.busy === "run";
    const [label, glyph, action] = this.control(), empty = !limits && !steps.length, why = run || limits || empty ? "" : core.blocked(steps);
    const tab = (id, text, width) => row().id(`auto-${id}`).relative().w(width).h(24).justify_center().rounded(5).text_color(limits === (id === "limits") ? t.foreground : t.muted)
      .role("tab").aria_selected(limits === (id === "limits")).on_mouse_down("left", hold).when(Boolean(run) && limits !== (id === "limits"), (el) => el.opacity(0.5))
      .when(!run, (el) => el.cursor_pointer().on_click(() => store.set({ auto: id }))).child(text);
    const column = (text) => div().w(COL).flex_none().child(text);
    return v_flex().mt(8).mx(8).pt(8).border_t(1).border_color(t.border).child(row().h(40).px(8).gap(12)
      .child(div().text_size(TYPE.body).font_semibold().role("heading").child("Auto-switch"))
      .child(row().relative().p(2).rounded(7).bg(t.background).border(1).border_color(t.border).text_size(TYPE.control).font_medium()
        .child(spring(spring(div().id("auto-thumb").absolute().top(2).left(limits ? 2 : 80).w(limits ? 78 : 56).h(24).rounded(5).bg(t.selected), "left"), "width"))
        .child(tab("limits", "By limits", 78)).child(tab("wave", "Wave", 56)))
      .child(div().flex_1())
      .when(Boolean(run?.cut), (el) => el.child(div().text_size(TYPE.small).text_color(warn(t)).child("Interrupted")))
      .when(Boolean(why), (el) => el.child(div().min_w(0).truncate().text_size(TYPE.small).text_color(warn(t)).child(why)))
      .when(Boolean(run) && !run?.on && Boolean(run?.wave), (el) => el.child(button(t, "auto-edit", "Edit wave", () => this.takeRoute(run))))
      .child(button(t, "auto-run", empty ? "Start wave" : label, action, { primary: !run?.on, disabled: empty || Boolean(why), busy, glyph: run?.on ? "stop" : glyph === "plus" ? "play" : glyph })))
      .when(limits || steps.length > 1, (el) => el.child(row().h(22).px(8).gap(GAP).text_size(TYPE.label).font_medium().text_color(t.muted)
        .child(div().flex_1()).child(column("Leave at, 5 hours")).child(column("Leave at, week")).child(div().w(COL + GAP + ACTIONS).flex_none().child(limits ? "Model limit" : ""))))
      .child(limits ? this.limits(t, Boolean(run?.on)) : this.steps(t, run, steps))
      .when(!limits && !run, (el) => el.child(row().flex_wrap().gap(6).px(8).pt(8).child(div().text_size(TYPE.small).text_color(t.muted).child("Add step"))
        .children(store.rows.filter((a) => !a.api).map((a) => row().id(`add-${a.n}`).h(24).px(9).rounded(6).border(1).border_color(t.input).cursor_pointer().text_size(TYPE.value)
          .hover((s) => s.bg(t.hover)).active((s) => s.opacity(0.72)).role("button").accessibility_label(`Add ${a.name} to the wave`).on_mouse_down("left", hold)
          .on_click(() => this.route((r) => [...r, { id: Math.max(0, ...r.map((s) => s.id ?? 0)) + 1, key: a.key }])).child(a.name)))));
  }

  /** The steps that are still there, changed and saved. */
  route(change) {
    store.set({ route: change(store.steps().map(({ a: _a, ...step }) => step)) });
  }

  takeRoute(run) {
    store.set({ dismissed: run.id, auto: "wave", mini: false, route: run.steps.filter((s) => !s.a.gone).map((s, i) => ({ id: i + 1, key: s.a.key, h: s.h, w: s.w })) });
  }

  limits(t, locked) {
    const { lim } = store, names = core.modelNames(store.rows), known = ["", ...names, "all"];
    const model = known.find((m) => m.toLowerCase() === lim.model.toLowerCase()), save = (key, value) => void store.limit(key, value);
    return row().h(STEP).px(8).gap(GAP).child(div().flex_1().child("Every account"))
      .child(this.threshold(t, "lim-h", null, lim.h, true, locked, (v) => v && save("h", Math.min(99, Math.max(40, v)))))
      .child(this.threshold(t, "lim-w", null, lim.w, true, locked, (v) => save("w", v ? Math.min(99, Math.max(50, v)) : "")))
      .child(row().w(COL + GAP + ACTIONS).flex_none().gap(2).children([...known, ...(model === undefined ? [lim.model] : [])].map((m) => {
        const on = m === (model ?? lim.model);
        return row().id(`model-${m || "none"}`).h(24).px(8).rounded(6).text_size(TYPE.value).text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected))
          .role("radio_button").aria_selected(on).on_mouse_down("left", hold).when(locked && !on, (el) => el.opacity(0.5))
          .when(!locked && !on, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => save("model", m))).child(m === "all" ? "All" : m || "None");
      })));
  }

  steps(t, run, steps) {
    const order = this.drag ? core.move(steps, this.drag.from, this.drag.to) : steps, live = Boolean(run);
    return spring(v_flex().id("steps").relative().h(steps.length * STEP), "height")
      .when(live && steps.length > 0, (el) => el.child(spring(div().id("step-plate").absolute().left(0).top(run.step * STEP).w(WIDTH.full - 18).h(STEP).rounded(8).bg(t.selected), "top")))
      .children(steps.map((s, from) => {
        const i = order.indexOf(s), held = this.drag?.from === from, last = i === steps.length - 1, now = live && i === run.step, past = live && i < run.step;
        const id = live ? `run-${from}` : `step-${s.id ?? from}`, lines = core.lines(s.a, store.lim), span = COL * 2 + GAP;
        const set = (key) => (v) => this.route((r) => r.map((x, k) => k === from ? { ...x, [key]: v ?? undefined } : x));
        const says = s.a.out ? "Login expired" : last ? "Ends here" : past ? " " : "";
        const line = row().id(id).absolute().left(0).top(held ? this.drag.top : i * STEP).w(WIDTH.full - 18).h(STEP).px(8).gap(GAP).rounded(8).text_color(past ? t.muted : t.foreground)
          .when(held, (el) => el.bg(t.raised).shadow_md())
          .on_hover((inside, cx) => { const next = inside ? id : this.hover === id ? null : this.hover; if (next !== this.hover) { this.hover = next; cx.notify(); } })
          .child(row().flex_1().min_w(0).gap(6)
            .child(live ? this.mark(t, run, i, now, past) : row().id(`grip-${id}`).w(16).h(24).flex_none().justify_center().rounded(4).cursor_grab().text_color(t.muted).hover((el) => el.text_color(t.foreground))
              .accessibility_label(`Move ${s.a.name}, step ${i + 1}`)
              .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.drag = { from, to: from, y: e.position.y, top: from * STEP, count: steps.length }; cx.notify(); }).child(icon("grip", 14)))
            .when(!live, (el) => el.child(div().w(14).flex_none().text_color(t.muted).child(String(i + 1))))
            .child(div().min_w(0).truncate().child(s.a.name)))
          .when(Boolean(says), (el) => el.child(div().w(span).flex_none().text_size(TYPE.small).text_color(s.a.out ? warn(t) : t.muted).child(says)))
          .when(!says, (el) => el
            .child(s.a.h ? this.threshold(t, `${id}-h`, s.a.h, s.h ?? lines.h, Boolean(s.h), live, set("h")) : div().w(COL).flex_none().text_size(TYPE.small).text_color(t.muted).child("No 5h limit"))
            .child(this.threshold(t, `${id}-w`, s.a.w, s.w ?? lines.w, Boolean(s.w), live, set("w"))))
          .child(row().w(COL + GAP + ACTIONS).flex_none().justify_end()
            .when(!live, (el) => el.child(ease(div().id(`drop-${id}`).opacity(this.hover === id ? 1 : 0)
              .child(iconButton(t, `remove-${id}`, `Remove step ${i + 1}`, "x", () => this.route((r) => r.filter((_x, k) => k !== from)))), "opacity", 120))));
        return held ? line : spring(line, "top", { response: 230, damping: 0.85 });
      }));
  }

  /** What is used now, and where to leave: a knob on the same scale, and the figure as a field. Muted while it is the shared one. */
  threshold(t, id, m, value, own, locked, commit) {
    const v = this.slide?.id === id ? this.slide.v : Math.round(value), typing = this.ed?.id === id, ink = own || this.slide?.id === id ? t.foreground : t.muted;
    const track = bar(t, `${id}-bar`, m && !m.over ? m.pct : null, COL, { tone: m && m.pct >= v ? warn(t) : null, line: v, full: this.grown, knob: !locked });
    return v_flex().id(id).w(COL).flex_none()
      .child(row().h(16).justify_between().text_size(TYPE.value).child(div().text_color(t.muted).child(m ? m.over ? "?" : `${m.pct}%` : ""))
        .child(typing ? div().w(52).child(field(t, this.ed.input, { wrong: Boolean(this.ed.wrong) }).h(18).px(4).rounded(4).text_size(TYPE.value))
          : div().id(`${id}-value`).px(2).rounded(3).text_color(ink).when(!locked, (el) => el.cursor_text().hover((s) => s.bg(t.hover)).role("button").accessibility_label(`Leave at ${v}%, change`)
            .on_mouse_down("left", hold).on_click((_e, cx) => this.edit(id, String(v), (text) => {
              const typed = core.percent(text);
              if (text && typed === null) return "1 to 100";
              if (typed !== v) commit(typed);
            }, cx))).child(`${v}%`)))
      .child(row().id(`${id}-track`).w(COL).h(16).when(!locked, (el) => el.cursor_ew_resize().role("slider").accessibility_label(`Leave at ${v}%`)
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          if (!e.local_position) return;
          this.slide = { id, v, x: corner(e).x, w: COL * zoom(), commit };
          this.pointer(e, cx);
        })).child(track));
  }

  pointer(e, cx) {
    if (this.slide) {
      const v = Math.min(100, Math.max(5, Math.round((e.position.x - this.slide.x) / this.slide.w * 20) * 5));
      if (v !== this.slide.v || !this.slide.moved) { this.slide.v = v; this.slide.moved = true; cx.notify(); }
    } else if (this.drag) {
      const d = this.drag, end = (d.count - 1) * STEP;
      d.top = Math.min(end, Math.max(0, d.from * STEP + (e.position.y - d.y) / zoom()));
      d.to = Math.round(d.top / STEP);
      cx.notify();
    }
  }

  drop(cx) {
    const { slide, drag } = this;
    if (!slide && !drag) return;
    this.slide = this.drag = null;
    if (slide) slide.commit(slide.v);
    else if (drag.to !== drag.from) this.route((r) => core.move(r, drag.from, drag.to));
    cx.notify();
  }

  // ---- forms -----------------------------------------------------------------

  form(t, now) {
    const box = (title, ...parts) => v_flex().w_full().p(24).gap(8).items_start()
      .child(row().gap(6).text_size(TYPE.title).font_semibold().role("heading").child(title)).children(parts.filter(Boolean));
    const line = (text) => div().w_full().whitespace_normal().text_color(t.muted).child(text);
    const wrong = (text) => text ? div().w_full().role("alert").whitespace_normal().text_size(TYPE.small).text_color(bad(t)).child(text) : null;
    const buttons = (...list) => row().gap(6).pt(6).children(list.filter(Boolean));
    const copy = (id, text, label = "Copy link") => button(t, id, this.copied === id ? "Copied" : label, (cx) => {
      cx.write_to_clipboard(text);
      this.copied = id;
      cx.timer.after(1500, (cx) => { this.copied = ""; cx.notify(); });
      cx.notify();
    }, { size: "big" });
    const back = button(t, "form-cancel", "Cancel", () => { store.view = "main"; store.changed(); }, { size: "big" });
    const label = (text) => div().pt(6).text_size(TYPE.small).text_color(t.muted).child(text);
    const typed = (go, primary, ...more) => [
      this.ed && field(t, this.ed.input, { big: true, wrong: Boolean(this.ed.wrong) }),
      this.ed?.wrong && div().role("alert").text_size(TYPE.small).text_color(warn(t)).child(this.ed.wrong),
      buttons(button(t, go, primary, (cx) => this.commit(this.ed, cx), { primary: true, size: "big" }), ...more),
    ];

    if (now === "who") return box("Add account", label("Email (optional)"), ...typed("who-go", "Open sign-in", back));
    if (now === "named") {
      const size = this.popped || !moving() ? 16 : 0;
      const tick = spring(spring(row().id("added-tick").justify_center().overflow_hidden().w(size).h(size).child(icon("check", 16)), "width", { response: 300, damping: 0.5 }), "height", { response: 300, damping: 0.5 });
      return box(tick, div().w_full().child(`Added ${store.added?.email}`), label("Name (optional)"), ...typed("named-go", "Done"));
    }
    if (now === "wait") {
      const job = store.login ?? {}, again = job.account;
      const says = job.browser ? `Waiting for sign-in in a private ${job.browser} window` : job.browser === "" ? "Open the link in a private window and sign in" : "Opening the sign-in page";
      return box(again ? `Sign in as ${again.name}` : "Add account", row().w_full().gap(6).child(spinner(14)).child(div().flex_1().min_w(0).whitespace_normal().child(says)),
        job.email && job.email !== again?.name ? line(job.email) : null,
        buttons(job.browser && button(t, "wait-again", "Open again", (cx) => this.act(cx, () => store.openLink()), { size: "big" }), job.url && copy("wait-copy", job.url),
          button(t, "wait-cancel", "Cancel", (cx) => this.act(cx, () => store.cancelSignIn()), { size: "big" })));
    }
    if (now === "install") {
      const old = store.phase === "old", command = core.installer(store.tools ?? {});
      const code = (text) => div().w_full().whitespace_normal().text_size(TYPE.small).text_color(t.muted).font_family(settings()?.font_family ?? "monospace").child(text);
      if (!command) return box("Install uv first", line("cswap is installed with uv or pipx, and neither is on this machine."), code(UV),
        buttons(copy("uv-copy", UV, "Copy command"), button(t, "uv-again", "Try again", (cx) => this.act(cx, () => store.start()), { size: "big" })));
      return box(old ? "cswap needs an update" : "cswap is not installed",
        buttons(button(t, "install-go", old ? "Update cswap" : "Install cswap", (cx) => this.act(cx, () => store.install()), { primary: true, size: "big" })),
        code([command[0].split("/").pop(), ...command.slice(1)].join(" ")), wrong(store.error));
    }
    if (now === "installing") return box("Installing cswap", div().relative().w_full().h(4).mt(4).rounded(2).overflow_hidden().bg(t.input)
      .child(div().id("install-run").absolute().left(0).top(0).w(112).h(4).rounded(2).bg(t.foreground).when(moving(), (el) => el.loop("left", { from: 0, to: 218, period: 2200 }))));
    if (now === "empty") return box("No accounts yet", store.live?.email ? line(`Claude Code is signed in as ${store.live.email}.`) : null, wrong(store.error), buttons(
      store.live && button(t, "empty-add", "Add this login", (cx) => this.act(cx, () => store.addLive()), { primary: true, size: "big", busy: store.busy === "add" }),
      button(t, "empty-in", store.live ? "Sign in to another" : "Sign in", () => { store.view = "who"; store.error = ""; store.changed(); }, { size: "big", primary: !store.live })));
    if (now === "error") return box("Could not read the accounts", wrong(store.failed), buttons(button(t, "error-again", "Try again", (cx) => this.act(cx, () => store.start()), { size: "big", busy: store.loading })));
    return row().w_full().h(96).justify_center().text_color(t.muted).child(spinner(16));
  }
}
