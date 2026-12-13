import assert from "node:assert/strict";
import { test } from "node:test";
import * as core from "./core.js";

const NOW = Date.parse("2026-01-10T12:00:00Z");
const week = (pct, extra = {}) => ({ pct, resetsAt: "2026-01-13T13:00:00Z", ...extra });
const account = (number, extra = {}) => ({
  number, email: `user${number}@example.com`, organizationUuid: `org-${number}`, active: number === 1,
  usageStatus: "ok", usage: { fiveHour: { pct: 37.4, resetsAt: "2026-01-10T14:14:00Z" }, sevenDay: week(30) },
  alias: `acc${number}`, plan: { label: "Team" }, usageAgeSeconds: 5, ...extra,
});
const rows = (...list) => core.accounts({ accounts: list }, NOW);
const LIM = { h: 90, w: 97, model: "" };

test("an account becomes a row", () => {
  const [a] = rows(account(1, { usage: { fiveHour: { pct: 37.4, resetsAt: "2026-01-10T14:14:00Z" }, sevenDay: week(72, { aheadOfPace: true, willLastToReset: false }), scoped: [{ name: "Fable", ...week(6) }] } }));
  assert.deepEqual([a.name, a.plan, a.active, a.h.pct, a.h.left], ["acc1", "Team", true, 37, "2h 14m"]);
  assert.deepEqual(a.w, { pct: 72, left: "3d 1h", fast: true, over: false });
  assert.equal(a.model[0].name, "Fable");
});

test("no 5-hour window, no alias, no usage", () => {
  const [a, b, c] = rows(
    account(1, { usage: { sevenDay: week(27) }, alias: undefined }),
    account(2, { usage: null, usageStatus: "unavailable" }),
    account(3, { usage: null, usageStatus: "token_expired", lastGoodUsage: { sevenDay: week(40) }, lastGoodAgeSeconds: 900, usageAgeSeconds: undefined }),
  );
  assert.deepEqual([a.h, a.name, a.note], [null, "user1@example.com", ""]);
  assert.equal(b.note, "No usage data");
  assert.deepEqual([c.w.pct, c.age, c.note, c.out], [40, 900, "", false]);
});

test("a figure from before the reset is marked", () => {
  const [a] = rows(account(1, { usage: { fiveHour: { pct: 80, resetsAt: "2026-01-10T11:00:00Z" }, sevenDay: week(5) } }));
  assert.deepEqual([a.h.over, a.h.left, a.w.over], [true, "", false]);
});

test("only a login that cannot refresh asks for a sign-in", () => {
  const of = (usageStatus) => rows(account(1, { usage: null, usageStatus }))[0].out;
  assert.deepEqual(["relogin_required", "no_credentials", "token_expired", "unavailable"].map(of), [true, true, false, false]);
});

test("a login about to end says so a week ahead", () => {
  const ends = (loginExpiresAt) => rows(account(1, { loginExpiresAt }))[0].loginEnds;
  assert.equal(ends("2026-01-13T13:00:00Z"), "3d 1h");
  assert.equal(ends("2026-03-13T13:00:00Z"), "");
});

test("old numbers are called old, with the time since the list was read counted in", () => {
  const list = rows(account(1, { usageAgeSeconds: 300 }));
  assert.equal(core.stale(list, 0), "");
  assert.equal(core.stale(list, 540e3), "14m");
  assert.equal(core.stale([]), "");
});

test("the button shows the window nearest its line", () => {
  const [a, b] = rows(account(1), account(2, { usage: { fiveHour: { pct: 10 }, sevenDay: week(80) } }));
  assert.equal(core.nearest(a, LIM).win, "5h");
  assert.equal(core.nearest(b, LIM).win, "7d");
  assert.equal(core.nearest({ h: null, w: null }, LIM), null);
});

test("shared limits: an unset weekly line follows the 5-hour one", () => {
  const config = (w) => ({ settings: [{ key: "autoswitch.threshold", value: 85 }, { key: "autoswitch.weeklyThreshold", value: w }] });
  assert.deepEqual(core.limits(config(null)), { h: 85, w: 85, model: "" });
  assert.equal(core.limits(config(97)).w, 97);
  assert.deepEqual(core.limits(null), { h: 90, w: 90, model: "" });
  assert.deepEqual(core.lines({ threshold: 60 }, LIM), { h: 60, w: 97 });
});

test("a route becomes --seq elements, a repeated account included", () => {
  const list = rows(account(1), account(2, { usage: { sevenDay: week(27) } }));
  const saved = [{ key: list[0].key, h: 50 }, { key: list[1].key, h: 40, w: 90 }, { key: "gone|", h: 1 }, { key: list[0].key, h: 70, w: 80 }];
  const steps = core.route(saved, list);
  assert.deepEqual(core.sequence(steps), ["1/5h50", "2/7d90", "1"]);
  assert.deepEqual(core.route(undefined, list), []);
});

test("a route that cannot run says why", () => {
  const [a, b, c] = rows(account(1), account(2, { usage: null, usageStatus: "relogin_required" }), account(3, { usage: null, usageStatus: "api_key" }));
  assert.equal(core.blocked([{ a }]), "");
  assert.equal(core.blocked([]), "Add a step first");
  assert.equal(core.blocked([{ a }, { a: b }]), "Sign in to acc2 first");
  assert.match(core.blocked([{ a: c }]), /API key/);
});

const status = (extra = {}) => ({
  running: true, status: "running", resumable: false, mode: "wave", step: 2, startedAt: "t0", host: "cli",
  route: [1, 2, 1].map((n) => ({ number: n, email: `user${n}@example.com`, organizationUuid: `org-${n}`, alias: `acc${n}`, bars: n === 1 ? { "5h": 50 } : {} })),
  ...extra,
});

test("a running wave keeps its own route, removed accounts included", () => {
  const r = core.run(status(), rows(account(1)));
  assert.deepEqual([r.on, r.wave, r.step, r.steps.map((s) => s.a.name)], [true, true, 1, ["acc1", "acc2", "acc1"]]);
  assert.deepEqual([r.steps[0].h, r.steps[1].a.gone], [50, true]);
});

test("a wave that can go on is shown until it is put aside", () => {
  const cut = status({ running: false, status: "interrupted", resumable: true });
  assert.equal(core.run(cut, []).cut, true);
  assert.equal(core.run(cut, [], "t0"), null);
  assert.equal(core.run(status({ running: false, status: "finished" }), []), null);
  assert.equal(core.run({ running: false, status: "idle", resumable: false }, []), null);
});

test("toasts: one per event, none for what was there before", () => {
  const list = rows(account(1), account(2));
  const on = status({ lastSwitch: { ts: "a", to: { number: 1 } } });
  assert.equal(core.news(null, on, list), null);
  assert.equal(core.news(on, on, list), null);
  const next = status({ lastSwitch: { ts: "b", to: { number: 2 } } });
  assert.deepEqual(core.news(on, next, list), { level: "info", title: "Switched to acc2", body: "Wave step 2 of 3" });
  assert.equal(core.news(on, { ...on, running: false, status: "finished" }, list).title, "Wave finished");
  assert.equal(core.news(on, { ...on, running: false, status: "stopped" }, list), null);
});

test("failures come in cswap's words", () => {
  assert.equal(core.failure({ stdout: '{"error":{"message":"No such account"}}' }), "No such account");
  assert.equal(core.failure({ stdout: '{"event":"link"}\n{"error":{"message":"Wrong account"}}\n' }), "Wrong account");
  assert.equal(core.failure({ stderr: "\x1b[31mError: Keychain is locked\x1b[0m\n" }), "Keychain is locked");
  assert.equal(core.failure({ stderr: "usage: cswap\ncswap auto: error: unrecognized arguments: --status\n" }), "unrecognized arguments: --status");
  assert.equal(core.failure({}), "cswap did not answer");
});

test("a half-written line waits", () => {
  assert.deepEqual(core.jsonLines('{"event":"link"}\n{"eve'), [{ event: "link" }]);
});

test("names follow cswap's rules", () => {
  const list = rows(account(1), account(2));
  assert.equal(core.nameProblem("", 1, list), "");
  assert.equal(core.nameProblem("acc1", 1, list), "");
  assert.match(core.nameProblem("acc2", 1, list), /Another/);
  assert.match(core.nameProblem("12", 1, list), /letter/);
  assert.match(core.nameProblem("two words", 1, list), /Use letters/);
});

test("typed percents", () => {
  assert.deepEqual(["50", " 7% ", "", "0", "101", "x"].map(core.percent), [50, 7, null, null, null, null]);
});

test("a link opens in a private window, and nothing but a link does", () => {
  const url = "https://example.com/a?b=c&d=e";
  assert.deepEqual(core.privateWindow({ name: "Chrome" }, url), ["open", "-na", "Google Chrome", "--args", "--incognito", url]);
  assert.deepEqual(core.privateWindow({ name: "Firefox", bin: "/usr/bin/firefox" }, url), ["/usr/bin/firefox", "-private-window", url]);
  assert.equal(core.privateWindow({ name: "Chrome" }, "file:///etc/passwd"), null);
  assert.equal(core.privateWindow(null, url), null);
});

test("install with uv, else pipx, else nothing", () => {
  assert.equal(core.installer({ uv: "/bin/uv", pipx: "/bin/pipx" })[0], "/bin/uv");
  assert.equal(core.installer({ pipx: "/bin/pipx" })[1], "install");
  assert.equal(core.installer({}), null);
});

test("moving a step", () => {
  assert.deepEqual(core.move([1, 2, 3], 0, 2), [2, 3, 1]);
});

test("the account dialog is only settled when nobody has", () => {
  const config = (isSet) => ({ settings: [{ key: "claude.disableAccountDialog", isSet }] });
  assert.deepEqual([core.asksSessions(config(false)), core.asksSessions(config(true)), core.asksSessions(null)], [true, false, false]);
});
