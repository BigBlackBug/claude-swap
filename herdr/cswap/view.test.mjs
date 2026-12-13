import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { context, find, text, world } from "./fake-herdr.mjs";

const ok = (value = "") => ({ code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
const account = (number, extra = {}) => ({
  number, email: `user${number}@example.com`, organizationUuid: "", alias: `acc${number}`, active: number === 1, usageStatus: "ok",
  usage: { fiveHour: { pct: 37 }, sevenDay: { pct: 30 }, scoped: [{ name: "Fable", pct: 2 }] }, usageAgeSeconds: 0, plan: { label: "Team" }, ...extra,
});
const step = (number) => ({ number, email: `user${number}@example.com`, organizationUuid: "", bars: {} });
const key = (n) => `user${n}@example.com|`;
let calls, status, accounts, Cswap, build = 0;

beforeEach(async () => {
  Object.assign(world, { props: {}, shared: {}, opened: [], closed: [], toasts: [], motion: true });
  calls = [];
  status = { running: false, status: "idle", resumable: false };
  accounts = [account(1), account(2, { usage: { sevenDay: { pct: 27 } } }), account(3)];
  world.hc = async (args) => { calls.push(`hc ${args[0]}`); return ok(); };
  world.exec = async (cmd, args) => {
    if (cmd === "/bin/sh") return ok(args[1].startsWith("command -v cswap") ? "/bin/cswap" : "");
    const line = args.join(" ");
    calls.push(line);
    return line.startsWith("auto --status") ? ok(status) : line.startsWith("list") ? ok({ accounts }) : ok({ settings: [] });
  };
});

const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate); };
async function bar() {
  ({ default: Cswap } = await import(`./main.js?${build += 1}`)); // A store of its own.
  const cx = context(), view = new Cswap();
  world.props = {};
  view.init({}, cx);
  await flush();
  return { cx, view, draw: () => view.render(cx) };
}
/** The panel in the window opened last. */
async function panel() {
  const cx = context(), view = new Cswap();
  world.props = { ...world.opened.at(-1).props, overlay: `overlay-${world.opened.length}` };
  view.init({}, cx);
  await cx.run();
  return { cx, view, draw: () => view.render(cx), press: async (id, e = {}) => { const el = find(view.render(cx), id); assert.ok(el?.on.on_click, `${id} can be pressed`); el.on.on_click(e, cx); await flush(); await cx.run(); } };
}
async function opened(prefs = {}) {
  world.shared.cswap = prefs;
  const b = await bar();
  find(b.draw(), "cswap").on.on_mouse_down({ position: { x: 910, y: 20 }, local_position: { x: 10, y: 12 }, bounds: { width: 100, height: 26 } }, b.cx);
  find(b.draw(), "cswap").on.on_click({}, b.cx);
  return { b, p: await panel() };
}

test("the button names the account and its nearest limit, and toggles the panel", async () => {
  const { b, p } = await opened();
  assert.match(text(b.draw()), /acc1.*5h 37%/);
  assert.deepEqual(world.opened[0].at, { x: 1000 - 324, y: 46 });
  find(b.draw(), "cswap").on.on_click({}, b.cx);
  await flush();
  await p.cx.run();
  assert.deepEqual(world.closed, ["overlay-1"]);
  await p.view.close();
  find(b.draw(), "cswap").on.on_click({}, b.cx);
  assert.equal(world.opened.length, 2);
});

test("the button sets the width of its block in the layout, once per width", async () => {
  const { b } = await opened();
  world.ran = [];
  b.view.p = { block: "cswap" };
  const size = (width) => find(b.draw(), "cswap").on.on_size_change({ width, height: 26 }, b.cx);
  size(101); size(102); size(130);
  assert.deepEqual(world.ran, [["layout.resize", { id: "cswap", px: 116 }], ["layout.resize", { id: "cswap", px: 144 }]]);
});

test("compact: a press on the figure turns every row to the week, one without 5 hours stays", async () => {
  const { p } = await opened();
  assert.match(text(p.draw()), /acc1 5h 37%.*acc2 7d 27%/);
  await p.press(`mini-value-${key(2)}`);
  assert.match(text(find(p.draw(), `mini-value-${key(1)}`)), /7d 30%/);
  assert.match(text(find(p.draw(), `mini-value-${key(2)}`)), /7d 27%/);
  assert.ok(!calls.some((c) => c.startsWith("switch")));
});

test("compact: a press on a row switches; under a wave it asks first", async () => {
  const { p } = await opened();
  await p.press(`mini-${key(3)}`);
  assert.ok(calls.includes("switch 3 --json"));
  calls.length = 0;
  status = { running: true, status: "running", mode: "wave", step: 1, route: [step(1), step(2)], startedAt: "t" };
  const wave = await opened();
  await wave.p.press(`mini-${key(3)}`);
  assert.match(text(wave.p.draw()), /Wave is running/);
  assert.ok(!calls.includes("switch 3 --json"));
  await wave.p.press("ask-yes");
  assert.ok(calls.indexOf("auto --stop --json") < calls.indexOf("switch 3 --json"));
});

test("the wider view opens a wider window in the same corner, and closes the narrow one", async () => {
  const { p } = await opened();
  await p.press("mini-grow");
  assert.deepEqual([world.opened[1].props.width, world.opened[1].props.from, world.opened[1].at.x], [788, 324, 1000 - 788]);
  const full = await panel();
  assert.deepEqual(world.closed, ["overlay-1"]);
  await p.view.close(); // The old copy going does not count as the panel closing.
  assert.match(text(full.draw()), /Claude accounts.*Leave at|Claude accounts.*Auto-switch/);
  await full.press("full-shrink");
  assert.equal(world.opened.at(-1).props.width, 324);
});

test("a panel left by a reload of the mod is closed by the new button", async () => {
  const { p } = await opened();
  assert.equal(world.shared["cswap.panel"], "overlay-1");
  const fresh = await bar(); // A new copy of the module, as after a reload.
  assert.deepEqual([world.closed, world.shared["cswap.panel"]], [["overlay-1"], null]);
  find(fresh.draw(), "cswap").on.on_click({}, fresh.cx);
  assert.equal(world.opened.length, 2);
  await p.view.close();
  assert.equal(world.shared["cswap.panel"], "overlay-2");
});

test("a panel with a store of its own reads the accounts itself, at the width it has", async () => {
  await opened();
  ({ default: Cswap } = await import(`./main.js?${build += 1}`));
  const orphan = await panel();
  await flush();
  assert.match(text(orphan.draw()), /acc1 5h 37%/);
  assert.equal(world.opened.length, 1);
});

test("a first read that was dropped is begun again", async () => {
  const exec = world.exec;
  world.exec = () => new Promise(() => {}); // The copy that asked is gone, and so is the answer.
  const { b } = await opened();
  assert.doesNotMatch(text(b.draw()), /acc1/);
  world.exec = exec;
  await b.cx.run();
  await flush();
  assert.match(text(b.draw()), /acc1.*5h 37%/);
});

test("a panel that does not answer is closed by the button all the same", async () => {
  const { b } = await opened();
  find(b.draw(), "cswap").on.on_click({}, b.cx);
  await b.cx.run();
  assert.deepEqual(world.closed, ["overlay-1"]);
  find(b.draw(), "cswap").on.on_click({}, b.cx);
  assert.equal(world.opened.length, 2);
});

test("a name is typed in the row", async () => {
  const { p } = await opened({ mini: false });
  await p.press("name-2");
  p.view.ed.input.type("acc1", p.cx);
  p.view.ed.input.fire("submit", p.cx);
  assert.match(text(p.draw()), /Another account has this name/);
  p.view.ed.input.type("Home", p.cx);
  p.view.ed.input.fire("submit", p.cx);
  await flush();
  assert.ok(calls.includes("alias 2 home"));
  assert.equal(p.view.ed, null);
});

test("removing asks, and the account in use cannot be removed", async () => {
  const { p } = await opened({ mini: false });
  await p.press("more-1");
  assert.equal(find(p.draw(), "menu-remove"), null);
  await p.press("more-2");
  await p.press("menu-remove");
  assert.match(text(find(p.draw(), "popup")), /Remove acc2 from cswap/);
  await p.press("popup-no");
  assert.equal(find(p.draw(), "popup"), null);
});

test("a wave is put together: add, set a line, drag, remove", async () => {
  const { p } = await opened({ mini: false });
  for (const n of [1, 2, 1]) await p.press(`add-${n}`);
  const route = () => world.shared.cswap.route.map((s) => [s.key, s.h]);
  find(p.draw(), "step-1-h-track").on.on_mouse_down({ position: { x: 264, y: 0 }, local_position: { x: 64, y: 0 } }, p.cx);
  p.view.drop(p.cx);
  assert.deepEqual(route()[0], [key(1), 50]);
  assert.equal(find(p.draw(), "step-2-h-track"), null, "no 5-hour line for an account without that limit");
  find(p.draw(), "grip-step-1").on.on_mouse_down({ position: { x: 0, y: 10 } }, p.cx);
  p.view.pointer({ position: { x: 0, y: 52 } }, p.cx);
  p.draw();
  p.view.drop(p.cx);
  assert.deepEqual(route().map((r) => r[0]), [key(2), key(1), key(1)]);
  await p.press("remove-step-2");
  assert.equal(route().length, 2);
});

test("an interrupted wave can go on, or become a new one", async () => {
  status = { running: false, status: "interrupted", resumable: true, mode: "wave", step: 2, startedAt: "t", route: [step(1), { ...step(2), bars: { "7d": 90 } }, step(1)] };
  const { p } = await opened({ mini: false });
  assert.match(text(p.draw()), /Interrupted.*Edit wave.*Resume wave/);
  await p.press("auto-edit");
  assert.deepEqual(world.shared.cswap.route.map((s) => [s.key, s.w]), [[key(1), null], [key(2), 90], [key(1), null]]);
  assert.match(text(p.draw()), /Start wave/);
});

test("every state draws", async () => {
  for (const motion of [true, false]) {
    for (const mini of [true, false]) {
      for (const auto of ["wave", "limits"]) {
        world.motion = motion;
        accounts = [account(1, { usageStatus: "relogin_required", usage: null }), account(2, { usage: null, usageStatus: "unavailable", disabled: true }), account(3, { alias: undefined, usage: { sevenDay: { pct: 100, resetsAt: "2099-01-01T00:00:00Z" } }, loginExpiresAt: new Date(Date.now() + 2 * 86400e3).toISOString() })];
        const { b, p } = await opened({ mini, auto, route: [{ id: 1, key: key(1) }, { id: 2, key: key(2), w: 90 }, { id: 3, key: key(3) }] });
        assert.match(text(b.draw()), /Sign in/);
        assert.ok(text(p.draw()).length > 40);
      }
    }
  }
});

test("nothing installed: says so once, and one button installs it", async () => {
  let installed = false;
  const exec = world.exec;
  world.exec = async (cmd, args) => {
    if (cmd === "/opt/uv") { installed = true; return ok(); }
    if (cmd !== "/bin/sh" || installed) return exec(cmd, args);
    return ok(args[1].startsWith("for t in uv") ? "uv /opt/uv\n" : "");
  };
  const { b, p } = await opened();
  assert.match(text(b.draw()), /Set up accounts/);
  assert.deepEqual(world.toasts.map((x) => x.title), ["cswap is not installed"]);
  assert.match(text(p.draw()), /Install cswap.*uv tool install .*BigBlackBug/);
  await p.press("install-go");
  assert.match(text(b.draw()), /acc1/);
});

test("an address that is not one is not sent to the sign-in", async () => {
  const { p } = await opened();
  await p.press("mini-grow");
  const full = await panel();
  await full.press("full-add");
  const form = await panel();
  form.view.ed.input.type("nonsense", form.cx);
  await form.press("who-go");
  assert.match(text(form.draw()), /Enter a full email address/);
});
