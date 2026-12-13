// What every copy of the mod shares: the last answers of cswap, and the actions on it.
// The button and the popover are two copies of one mod, and the popover comes and goes,
// so a sign-in or a start belongs here and not to the copy that asked for it.
// Herdr comes in as `host`, which is what the tests replace.
import * as core from "./core.js";

/** The terminal the auto-switch loop runs in; herdr-core keeps it when the window closes. */
export const TERMINAL = "cswap-auto";
const LIST_MS = 60e3, WATCH_MS = 5e3, AWAY_MS = 15e3;
const PREFS = { mini: true, win: "5h", auto: "wave", route: [], dismissed: null };

const FIND = `command -v cswap || { [ -x "$HOME/.local/bin/cswap" ] && echo "$HOME/.local/bin/cswap"; }`;
const TOOLS = `for t in uv pipx; do p=$(command -v $t) || { [ -x "$HOME/.local/bin/$t" ] && p="$HOME/.local/bin/$t"; } || continue; echo "$t $p"; done`;
// One "name<tab>command" per browser; on a Mac, where `open` starts it by its name, no command.
const BROWSERS = core.BROWSERS.map((b) =>
  `if [ -d "/Applications/${b.app}.app" ] || [ -d "$HOME/Applications/${b.app}.app" ]; then printf '%s\\n' "${b.name}"; `
  + `else for c in ${b.bin.join(" ")}; do p=$(command -v "$c") && printf '%s\\t%s\\n' "${b.name}" "$p" && break; done; fi`).join("; ");
// The sign-in prints its link long before it ends, and `exec` answers only at the end: the output goes to a file.
const LOGIN = `umask 077; d=$1; shift; echo $$ > "$d/pid"; exec "$@" > "$d/out" 2> "$d/err" < /dev/null`;

export function createStore(host) {
  const s = {
    phase: "loading", // loading, missing, old, error, ready
    view: "main", // main, who, wait, named
    rows: [], listAt: 0, lim: core.limits(null), status: null, live: null,
    busy: "", loading: false, error: "", failed: "", tools: null, login: null, added: null, open: false,
  };
  let bin = null, statusAt = 0, startAt = 0, readAt = 0, waiting = [], settled = false;

  const changed = () => { const all = waiting; waiting = []; for (const wake of all) wake(); };
  s.changed = changed;
  s.next = () => new Promise((resolve) => waiting.push(resolve));
  s.prefs = () => ({ ...PREFS, ...(host.shared("cswap") ?? {}) });
  s.set = (patch) => { host.setShared("cswap", { ...s.prefs(), ...patch }); changed(); };
  s.run = () => core.run(s.status, s.rows, s.prefs().dismissed);
  s.steps = () => core.route(s.prefs().route, s.rows);
  s.stale = () => core.stale(s.rows, host.now() - s.listAt);

  const sh = (script, ...args) => host.exec("/bin/sh", ["-c", script, "sh", ...args]);
  async function cswap(args, timeout = 90e3) {
    const r = await host.exec(bin, args, { timeout });
    if (r.code) throw new Error(core.failure(r));
    return r;
  }

  async function readStatus() {
    const r = await host.exec(bin, ["auto", "--status", "--json"]);
    const next = r.code ? null : core.json(r.stdout);
    if (!next) return r;
    const told = core.news(s.status, next, s.rows);
    s.status = next;
    statusAt = host.now();
    if (told) host.notify(told);
    return r;
  }

  async function readList() {
    s.loading = true;
    readAt = host.now();
    changed();
    try {
      const [list, config] = await Promise.all([cswap(["list", "--json"]), cswap(["config", "--json"])]);
      const settings = core.json(config.stdout), said = core.json(list.stdout);
      if (!said) throw new Error("cswap did not answer");
      s.rows = core.accounts(said, host.now());
      s.lim = core.limits(settings);
      s.listAt = host.now();
      s.phase = "ready";
      s.failed = "";
      // Open sessions go on after a switch. A choice already made, either way, stays.
      if (!settled && core.asksSessions(settings)) await cswap(["config", "set", "claude.disableAccountDialog", "true"]);
      settled = true;
      s.live = s.rows.length ? null : core.json((await cswap(["status", "--json"])).stdout)?.active ?? null;
    } catch (e) {
      s.failed = e.message;
      s.listAt = host.now();
      if (!s.rows.length) s.phase = "error";
    } finally {
      s.loading = false;
      changed();
    }
  }

  s.refresh = async () => {
    if (s.loading && host.now() - readAt < 120e3) return;
    await readStatus().catch(() => null);
    await readList();
  };

  s.start = async () => {
    startAt = host.now();
    try {
      bin = (await sh(FIND)).stdout.trim().split("\n")[0] || null;
      const status = bin ? await readStatus() : null;
      // argparse: 2 is "no such option", a cswap from before --status.
      if (!bin || status.code === 2) {
        s.tools = Object.fromEntries((await sh(TOOLS)).stdout.trim().split("\n").filter(Boolean).map((l) => l.split(/ (.*)/)));
        s.phase = bin ? "old" : "missing";
        s.listAt = host.now();
        return changed();
      }
      await readList();
    } catch (e) {
      s.phase = "error";
      s.failed = e.message;
      changed();
    }
  };

  /** From a timer: reads what is due. A hidden window reads nothing. */
  s.tick = async (visible) => {
    const now = host.now();
    if (!visible || s.busy || (s.loading && now - readAt < 120e3)) return;
    if (s.phase === "loading") return now - startAt < 5e3 ? undefined : s.start();
    if (now - s.listAt >= LIST_MS) return s.phase === "missing" || s.phase === "old" ? s.start() : s.refresh();
    if (s.phase !== "ready") return;
    const running = s.status?.running === true;
    if ((s.open || running) && now - statusAt >= (s.open ? WATCH_MS : AWAY_MS)) {
      const before = JSON.stringify([s.status?.step, s.status?.running, s.status?.status, s.status?.lastSwitch]);
      await readStatus().catch(() => null);
      if (JSON.stringify([s.status?.step, s.status?.running, s.status?.status, s.status?.lastSwitch]) !== before) await readList();
    }
  };

  // One action at a time; what went wrong stays on screen until the next one.
  async function act(name, body) {
    if (s.busy) return false;
    s.busy = name;
    s.error = "";
    changed();
    try {
      await body();
      return true;
    } catch (e) {
      s.error = e.message;
      return false;
    } finally {
      s.busy = "";
      changed();
    }
  }

  // A name or a limit waits for the action before it instead of being dropped.
  const queue = async (name, body) => {
    while (s.busy) await s.next();
    return act(name, body);
  };

  const stop = () => cswap(["auto", "--stop", "--json"], 45e3);

  s.switchTo = (n) => act(`switch ${n}`, async () => {
    if (s.status?.running && s.status.mode === "wave") await stop();
    await cswap(["switch", String(n), "--json"]);
    await s.refresh();
  });

  s.stop = () => act("run", async () => { await stop(); await s.refresh(); });

  /** Starts the loop: "wave", "limits" or "resume". */
  s.launch = (what, sleep) => act("run", async () => {
    const steps = s.steps(), no = what === "wave" ? core.blocked(steps) : "";
    if (no) throw new Error(no);
    const args = what === "wave" ? ["--seq", ...core.sequence(steps)] : what === "resume" ? ["--resume"] : [];
    await host.hc(["rm", TERMINAL]).catch(() => null); // A finished one keeps the name.
    const r = await host.hc(["run", "--bg", "--no-parent", "--no-notify", "--name", TERMINAL, "--", bin, "auto", ...args]);
    if (r.code) throw new Error(core.failure(r, "The terminal did not start"));
    const started = s.status?.startedAt;
    for (let i = 0; i < 20; i++) {
      await sleep(400);
      await readStatus();
      if (s.status?.running || (s.status?.startedAt !== started && s.status?.status !== "idle")) break;
    }
    if (!s.status?.running && s.status?.startedAt === started) {
      const said = await host.hc(["read", TERMINAL, "--lines", "40"]).catch(() => null);
      throw new Error(core.failure({ stdout: said?.stdout }, "Auto-switch did not start"));
    }
    s.set({ dismissed: null });
    await readList();
  });

  s.rename = (n, name) => queue("name", async () => {
    await cswap(name ? ["alias", String(n), name] : ["alias", String(n), "--unset"]);
    await readList();
  });
  s.hold = (n, held) => queue("hold", async () => { await cswap([held ? "disable" : "enable", String(n)]); await readList(); });
  // `remove` asks on a terminal; the panel has already asked.
  s.remove = (n) => act("remove", async () => {
    const r = await sh(`printf 'y\\n' | "$1" remove "$2"`, bin, String(n));
    if (r.code) throw new Error(core.failure(r));
    await readList();
  });
  s.addLive = () => act("add", async () => { await cswap(["add"]); await readList(); });
  s.limit = (key, value) => queue("limit", async () => {
    const name = { h: "autoswitch.threshold", w: "autoswitch.weeklyThreshold", model: "autoswitch.model" }[key];
    s.lim = { ...s.lim, [key]: value }; // On screen at once; cswap has the last word.
    changed();
    try {
      await cswap(["config", ...(value === "" ? ["unset", name] : ["set", name, String(value)])]);
    } finally {
      s.lim = core.limits(core.json((await cswap(["config", "--json"])).stdout));
    }
  });

  s.install = () => act("install", async () => {
    const command = core.installer(s.tools ?? {});
    if (!command) return;
    const r = await host.exec(command[0], command.slice(1), { timeout: 600e3 });
    if (r.code) throw new Error(core.failure(r, "The install did not finish"));
    await s.start();
    if (s.phase === "missing" || s.phase === "old") throw new Error("The installed cswap is too old for this panel");
  });

  // ---- sign-in ---------------------------------------------------------------

  s.openLink = async () => {
    const job = s.login;
    if (!job?.url) return;
    try {
      const found = (await sh(BROWSERS)).stdout.split("\n").filter(Boolean).map((l) => l.split("\t"));
      const browser = found.length ? { name: found[0][0], bin: found[0][1] } : null;
      const command = core.privateWindow(browser, job.url);
      const r = command && await host.exec(command[0], command.slice(1));
      job.browser = r && !r.code ? browser.name : "";
    } catch {
      job.browser = "";
    }
    changed();
  };

  /** Signs in to `account` (a row) again, or to a new one with `email` filled in. */
  s.signIn = async ({ account = null, email = "" }, sleep) => {
    if (s.login) return;
    const job = s.login = { account, email: account?.email ?? email, url: null, browser: null, dir: null };
    Object.assign(s, { view: "wait", error: "" });
    changed();
    let out = "", err = "", ended = false;
    try {
      job.dir = (await sh("umask 077; mktemp -d")).stdout.trim();
      if (!job.dir) throw new Error("Could not make a temporary folder");
      if (s.login !== job) return;
      const args = ["login", "--json", ...(account ? [String(account.n)] : email ? ["--email", email] : [])];
      const exit = host.exec("/bin/sh", ["-c", LOGIN, "sh", job.dir, bin, ...args], { timeout: 600e3 })
        .catch(() => { err = "Error: The sign-in took too long"; return kill(job); }).finally(() => { ended = true; });
      const read = async (name) => (await host.readTextFile(`${job.dir}/${name}`).catch(() => null)) ?? "";
      while (!ended) {
        await sleep(400);
        if (job.url) continue;
        const link = core.jsonLines(await read("out")).find((e) => e.event === "link");
        if (link && s.login === job) { job.url = link.url; await s.openLink(); }
      }
      await exit;
      out = await read("out");
      err ||= await read("err");
    } catch (e) {
      err = `Error: ${e.message}`;
    } finally {
      if (job.dir) await sh('rm -f "$1/pid" "$1/out" "$1/err"; rmdir "$1"', job.dir).catch(() => null);
    }
    if (s.login !== job) return; // Cancelled.
    s.login = null;
    const result = core.jsonLines(out).find((e) => e.event === "result");
    s.view = "main";
    if (!result) s.error = core.failure({ stdout: out, stderr: err }, "The sign-in did not finish");
    else if (result.outcome === "added") Object.assign(s, { view: "named", added: { n: result.number, email: result.email } });
    else if (result.outcome === "kept") s.error = `You signed in as ${result.email}, the account in use. Its login was kept.`;
    else if (result.outcome === "unmanaged") return s.addLive();
    changed();
    await readList();
  };

  const kill = (job) => job.dir ? sh('kill "$(cat "$1/pid")" 2>/dev/null', job.dir).catch(() => null) : null;
  s.cancelSignIn = () => {
    const job = s.login;
    Object.assign(s, { login: null, view: "main" });
    changed();
    return job ? kill(job) : null;
  };

  return s;
}
