import assert from "node:assert/strict";
import { test } from "node:test";
import { createStore, TERMINAL } from "./store.js";

const ok = (value = "") => ({ code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
const bad = (message) => ({ code: 1, stdout: "", stderr: `Error: ${message}` });
const account = (number, extra = {}) => ({
  number, email: `user${number}@example.com`, organizationUuid: "", alias: `acc${number}`, active: number === 1,
  usageStatus: "ok", usage: { fiveHour: { pct: 10 }, sevenDay: { pct: 20 } }, usageAgeSeconds: 0, ...extra,
});
const IDLE = { running: false, status: "idle", resumable: false };

/** A Herdr with a cswap behind it: `says` overrides the answer to a cswap command by its first words. */
function fake(says = {}, { bin = "/bin/cswap", accounts = [account(1), account(2)] } = {}) {
  const f = { calls: [], shared: {}, toasts: [], files: {}, hc: [], time: 0, says, bin, accounts, isSet: true, shell: {} };
  const answer = (args) => {
    const line = args.join(" "), key = Object.keys(f.says).find((k) => line.startsWith(k));
    if (key) return typeof f.says[key] === "function" ? f.says[key](line) : f.says[key];
    if (line.startsWith("auto --status")) return ok(IDLE);
    if (line.startsWith("list")) return ok({ accounts: f.accounts });
    if (line.startsWith("config --json")) return ok({ settings: [{ key: "autoswitch.threshold", value: 90 }, { key: "claude.disableAccountDialog", isSet: f.isSet }] });
    return ok("{}");
  };
  const host = {
    now: () => f.time, shared: (k) => f.shared[k], setShared: (k, v) => { f.shared[k] = v; }, notify: (n) => f.toasts.push(n),
    readTextFile: async (p) => f.files[p] ?? null,
    hc: async (args) => { f.hc.push(args.join(" ")); return f.onHc?.(args) ?? ok(); },
    exec: async (cmd, args) => {
      if (cmd === f.bin) { f.calls.push(args.join(" ")); return answer(args); }
      if (cmd !== "/bin/sh") { f.calls.push([cmd, ...args].join(" ")); return f.run?.(cmd, args) ?? ok(); }
      const script = args[1];
      if (script.startsWith("command -v cswap")) return ok(f.bin ?? "");
      if (script.startsWith("for t in uv")) return ok(f.tools ?? "uv /opt/my tools/uv\n");
      if (script.includes("mktemp")) return ok("/tmp/x\n");
      if (script.includes("Google Chrome")) return ok(f.browsers ?? "Chrome\n");
      if (script.startsWith("umask 077; d=")) { f.calls.push(args.slice(4).join(" ")); return f.login(); }
      if (script.startsWith("printf")) { f.calls.push(`remove ${args[4]}`); return answer(["remove", args[4]]); }
      f.calls.push(script.split(" ")[0]);
      return ok();
    },
  };
  f.store = createStore(host);
  f.sleep = async () => { f.time += 400; await new Promise(setImmediate); };
  return f;
}
const started = async (...args) => { const f = fake(...args); await f.store.start(); f.calls.length = 0; return f; };

test("starts with the accounts, and leaves the session setting alone once it is set", async () => {
  const f = fake();
  await f.store.start();
  assert.equal(f.store.phase, "ready");
  assert.deepEqual(f.store.rows.map((a) => a.name), ["acc1", "acc2"]);
  assert.ok(!f.calls.some((c) => c.startsWith("config set")));
});

test("settles the session setting once when nobody has", async () => {
  const f = fake();
  f.isSet = false;
  await f.store.start();
  await f.store.refresh();
  assert.deepEqual(f.calls.filter((c) => c.startsWith("config set")), ["config set claude.disableAccountDialog true"]);
});

test("no cswap, or one from before --status, offers the install", async () => {
  const none = fake({}, { bin: null });
  await none.store.start();
  assert.deepEqual([none.store.phase, none.store.tools], ["missing", { uv: "/opt/my tools/uv" }]);
  const old = fake({ "auto --status": { code: 2, stdout: "", stderr: "error: unrecognized arguments" } });
  await old.store.start();
  assert.equal(old.store.phase, "old");
});

test("installing looks for cswap again", async () => {
  const f = fake({}, { bin: null });
  await f.store.start();
  f.run = () => { f.bin = "/bin/cswap"; };
  assert.equal(await f.store.install(), true);
  assert.equal(f.store.phase, "ready");
  assert.match(f.calls[0], /^\/opt\/my tools\/uv tool install .*BigBlackBug\/claude-swap$/);
});

test("polls the list once a minute, the status while it matters, and nothing unseen", async () => {
  const f = await started();
  f.time = 59e3; await f.store.tick(true);
  assert.deepEqual(f.calls, []);
  f.store.open = true; await f.store.tick(true);
  assert.deepEqual(f.calls, ["auto --status --json"]);
  f.time = 61e3; await f.store.tick(false);
  assert.equal(f.calls.length, 1);
  await f.store.tick(true);
  assert.ok(f.calls.includes("list --json"));
});

test("a failed refresh keeps the accounts on screen", async () => {
  const f = await started();
  f.says.list = bad("Keychain is locked");
  await f.store.refresh();
  assert.deepEqual([f.store.phase, f.store.rows.length, f.store.failed], ["ready", 2, "Keychain is locked"]);
  const first = fake({ list: bad("Keychain is locked") });
  await first.store.start();
  assert.equal(first.store.phase, "error");
});

test("switching stops a running wave first, and not a loop by limits", async () => {
  for (const [mode, stops] of [["wave", true], ["limits", false]]) {
    const f = await started({ "auto --status": ok({ running: true, status: "running", mode, route: [] }) });
    await f.store.switchTo(2);
    assert.equal(f.calls[0].startsWith("auto --stop"), stops);
    assert.ok(f.calls.includes("switch 2 --json"));
  }
});

test("a wave that will not stop is not switched under", async () => {
  const f = await started({ "auto --status": ok({ running: true, mode: "wave", route: [] }), "auto --stop": bad("Auto-switch runs in the menu bar app") });
  await f.store.switchTo(2);
  assert.ok(!f.calls.some((c) => c.startsWith("switch")));
  assert.equal(f.store.error, "Auto-switch runs in the menu bar app");
});

test("a wave starts in a terminal of its own, with its lines", async () => {
  const f = await started();
  f.store.set({ route: [{ key: "user1@example.com|", h: 50 }, { key: "user2@example.com|" }] });
  f.onHc = (args) => { if (args[0] === "run") f.says["auto --status"] = ok({ running: true, status: "running", mode: "wave", startedAt: "t1", step: 1, route: [] }); };
  assert.equal(await f.store.launch("wave", f.sleep), true);
  assert.deepEqual(f.hc, [`rm ${TERMINAL}`, `run --bg --no-parent --no-notify --name ${TERMINAL} -- /bin/cswap auto --seq 1/5h50 2`]);
  assert.equal(f.store.run().on, true);
});

test("a wave that does not start says what cswap said", async () => {
  const f = await started();
  f.store.set({ route: [{ key: "user1@example.com|" }] });
  f.onHc = (args) => args[0] === "read" ? ok("Error: No such account\n") : ok();
  assert.equal(await f.store.launch("wave", f.sleep), false);
  assert.equal(f.store.error, "No such account");
  f.store.set({ route: [] });
  f.hc.length = 0;
  await f.store.launch("wave", f.sleep);
  assert.deepEqual([f.store.error, f.hc], ["Add a step first", []]);
});

test("a switch made by the loop is told once, and reads the list", async () => {
  const at = (ts, to) => ok({ running: true, status: "running", mode: "limits", lastSwitch: { ts, to: { number: to } } });
  const f = await started({ "auto --status": at("a", 1) });
  f.store.open = true;
  f.says["auto --status"] = at("b", 2);
  f.time = 6e3; await f.store.tick(true);
  f.time = 12e3; await f.store.tick(true);
  assert.deepEqual(f.toasts.map((t) => t.title), ["Switched to acc2"]);
  assert.equal(f.calls.filter((c) => c === "list --json").length, 1);
});

function signing(f, last) {
  let finish;
  f.login = () => {
    f.files["/tmp/x/out"] = '{"event":"link","url":"https://example.com/in"}\n';
    return new Promise((resolve) => { finish = (line = last, code = 0) => { f.files["/tmp/x/out"] += `${line}\n`; resolve({ code, stdout: "", stderr: "" }); }; });
  };
  return (...a) => finish(...a);
}
const until = async (check) => { for (let i = 0; i < 200 && !check(); i++) await new Promise(setImmediate); assert.ok(check()); };

test("a sign-in opens a private window, then names the new account", async () => {
  const f = await started(), finish = signing(f, '{"event":"result","outcome":"added","number":3,"email":"new@example.com"}');
  const done = f.store.signIn({ email: "new@example.com" }, f.sleep);
  await until(() => f.store.login?.browser);
  assert.equal(f.store.view, "wait");
  assert.ok(f.calls.includes("/bin/cswap login --json --email new@example.com"));
  assert.ok(f.calls.includes("open -na Google Chrome --args --incognito https://example.com/in"));
  finish();
  await done;
  assert.deepEqual([f.store.view, f.store.added, f.store.login], ["named", { n: 3, email: "new@example.com" }, null]);
  assert.ok(f.calls.includes("rm"));
});

test("signing in as somebody else is an error in cswap's words", async () => {
  const f = await started(), finish = signing(f, '{"error":{"message":"You signed in as another account"}}');
  const done = f.store.signIn({ account: f.store.rows[1] }, f.sleep);
  await until(() => f.store.login?.url);
  assert.ok(f.calls.includes("/bin/cswap login --json 2"));
  finish(undefined, 1);
  await done;
  assert.deepEqual([f.store.view, f.store.error], ["main", "You signed in as another account"]);
});

test("without a browser it knows, the link is left to the person", async () => {
  const f = await started(), finish = signing(f, '{"event":"result","outcome":"cancelled"}');
  f.browsers = "";
  const done = f.store.signIn({}, f.sleep);
  await until(() => f.store.login?.browser === "");
  finish();
  await done;
  assert.ok(!f.calls.some((c) => c.startsWith("open")));
});

test("cancelling ends the process and forgets its answer", async () => {
  const f = await started(), finish = signing(f, '{"event":"result","outcome":"added","number":3,"email":"new@example.com"}');
  const done = f.store.signIn({}, f.sleep);
  await until(() => f.store.login?.url);
  await f.store.cancelSignIn();
  assert.ok(f.calls.includes("kill"));
  finish();
  await done;
  assert.deepEqual([f.store.view, f.store.added], ["main", null]);
});

test("names, holds, limits and removal", async () => {
  const f = await started();
  await f.store.rename(2, "home"); await f.store.rename(2, "");
  await f.store.hold(2, true); await f.store.hold(2, false);
  await f.store.limit("w", 97); await f.store.limit("model", "");
  await f.store.remove(2);
  assert.deepEqual(f.calls.filter((c) => !/--json/.test(c)), [
    "alias 2 home", "alias 2 --unset", "disable 2", "enable 2",
    "config set autoswitch.weeklyThreshold 97", "config unset autoswitch.model", "remove 2",
  ]);
});

test("one action at a time", async () => {
  const f = await started();
  const [first, second] = await Promise.all([f.store.switchTo(2), f.store.switchTo(1)]);
  assert.deepEqual([first, second], [true, false]);
});
