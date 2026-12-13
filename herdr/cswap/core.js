// What cswap says, as the panel shows it, and what the panel asks of cswap.
// Nothing here imports Herdr, so `node --test` runs it as it is.

export const SOURCE = "git+https://github.com/BigBlackBug/claude-swap";
const STALE_S = 10 * 60;
const LOGIN_SOON_MS = 7 * 86400e3;

/** One JSON object, or null. */
export function json(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/** One JSON object per line; a line still being written is left out. */
export const jsonLines = (text) => (text ?? "").split("\n").map(json).filter(Boolean);

/** Why a command failed, in cswap's own words. */
export function failure(result, fallback = "cswap did not answer") {
  const said = json(result?.stdout)?.error?.message ?? jsonLines(result?.stdout).at(-1)?.error?.message;
  if (said) return said;
  const lines = `${result?.stderr ?? ""}\n${result?.stdout ?? ""}`
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => /^(error|.*: error):/i.test(l)) ?? lines.at(-1);
  return line ? line.replace(/^.*?error:\s*/i, "") : fallback;
}

/** "3d 1h", "2h 14m", "9m"; "" for a moment that has passed or is unknown. */
export function left(iso, now) {
  const minutes = Math.ceil((Date.parse(iso ?? "") - now) / 60e3);
  if (!(minutes > 0)) return "";
  const d = Math.floor(minutes / 1440), h = Math.floor(minutes / 60) % 24, m = minutes % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

const limit = (w, now) => w && Number.isFinite(w.pct)
  ? { pct: Math.round(w.pct), left: left(w.resetsAt, now), fast: w.aheadOfPace === true && w.willLastToReset !== true,
      // The reset has passed, so the figure is about the window that ended.
      over: Date.parse(w.resetsAt ?? "") <= now }
  : null;

const NOTES = {
  api_key: "API key",
  token_expired: "Waiting for a new token",
  keychain_unavailable: "Keychain is locked",
  foreign_credential: "Holds another account's login",
};

export const keyOf = (a) => `${a.email}|${a.organizationUuid ?? ""}`;

/** `cswap list --json` as rows. */
export function accounts(list, now = Date.now()) {
  return (list?.accounts ?? []).map((a) => {
    const usage = a.usage ?? a.lastGoodUsage ?? {};
    const h = limit(usage.fiveHour, now), w = limit(usage.sevenDay, now);
    const ends = Date.parse(a.loginExpiresAt ?? "") - now;
    return {
      n: a.number, key: keyOf(a), email: a.email, name: a.alias || a.email, alias: a.alias ?? "",
      plan: a.plan?.label ?? "", active: a.active === true, held: a.disabled === true,
      out: a.usageStatus === "relogin_required" || a.usageStatus === "no_credentials",
      api: a.usageStatus === "api_key",
      h, w, model: (usage.scoped ?? []).map((s) => ({ name: s.name, ...limit(s, now) })).filter((s) => s.pct !== undefined),
      threshold: a.threshold ?? null,
      note: h || w ? "" : NOTES[a.usageStatus] ?? "No usage data",
      age: a.usageAgeSeconds ?? a.lastGoodAgeSeconds ?? null,
      loginEnds: ends > 0 && ends < LOGIN_SOON_MS ? left(a.loginExpiresAt, now) : "",
    };
  });
}

/** "14m" once the numbers on screen are old, else "". `since`: ms since the list was read. */
export function stale(rows, since = 0) {
  const row = rows.find((a) => a.active) ?? rows[0];
  if (row?.age == null) return "";
  const age = row.age + since / 1000;
  return age < STALE_S ? "" : age < 5400 ? `${Math.round(age / 60)}m` : `${Math.round(age / 3600)}h`;
}

/** The per-model windows any account reports, in the order they come. */
export const modelNames = (rows) => [...new Set(rows.flatMap((a) => a.model.map((m) => m.name)))];

/** `cswap config --json` as the shared limits. */
export function limits(config) {
  const at = (key) => config?.settings?.find((s) => s.key === key);
  const h = at("autoswitch.threshold")?.value ?? 90;
  return { h, w: at("autoswitch.weeklyThreshold")?.value ?? h, model: at("autoswitch.model")?.value ?? "" };
}

/** Whether open sessions still stop after a switch and nobody has decided that. */
export const asksSessions = (config) =>
  config?.settings?.find((s) => s.key === "claude.disableAccountDialog")?.isSet === false;

/** The line each window of an account is left at: its own threshold, else the shared one. */
export const lines = (a, lim) => ({ h: a?.threshold ?? lim.h, w: lim.w === lim.h ? a?.threshold ?? lim.w : lim.w });

/** The window closest to its line: what the button shows. */
export function nearest(a, lim) {
  if (!a || (!a.h && !a.w)) return null;
  const at = lines(a, lim);
  return a.h && (!a.w || a.h.pct / at.h > a.w.pct / at.w) ? { win: "5h", ...a.h } : { win: "7d", ...a.w };
}

// ---- the wave --------------------------------------------------------------

/** A threshold as typed: 1 to 100, or null for "use the shared one". */
export function percent(text) {
  const v = Math.round(Number(String(text ?? "").replace("%", "").trim()));
  return String(text ?? "").trim() && v >= 1 && v <= 100 ? v : null;
}

/** The saved route with every account that is still there; `route` keeps identities, not slots. */
export const route = (saved, rows) => (Array.isArray(saved) ? saved : [])
  .map((s) => ({ ...s, a: rows.find((a) => a.key === s.key) })).filter((s) => s.a);

/** `cswap auto --seq` elements. The last one is where the wave ends, so it has no lines to leave at. */
export const sequence = (steps) => steps.map(({ a, h, w }, i) => {
  const last = i === steps.length - 1;
  return `${a.n}${h && a.h && !last ? `/5h${h}` : ""}${w && !last ? `/7d${w}` : ""}`;
});

/** Why this route can't start, or "". */
export function blocked(steps) {
  if (!steps.length) return "Add a step first";
  const bad = steps.find(({ a }) => a.out || a.api)?.a;
  return !bad ? "" : bad.out ? `Sign in to ${bad.name} first` : `${bad.name} is an API key and has no limits`;
}

/** Moves one item of a list; returns a new list. */
export function move(list, from, to) {
  const next = [...list];
  next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
}

/**
 * `cswap auto --status --json` as the panel shows it, or null when there is nothing to show:
 * no run, a finished one, or one the person put aside (`dismissed`: its startedAt).
 */
export function run(status, rows, dismissed = null) {
  if (!status || (!status.running && (!status.resumable || status.startedAt === dismissed))) return null;
  const wave = status.mode === "wave";
  return {
    wave, on: status.running === true, cut: status.status === "interrupted", id: status.startedAt ?? null,
    host: status.host ?? "cli",
    step: (status.step ?? 0) - 1,
    steps: !wave ? [] : (status.route ?? []).map((r) => ({
      a: rows.find((a) => a.key === keyOf(r)) ?? { n: r.number, name: r.alias || r.email, key: keyOf(r), h: null, w: null, model: [], gone: true },
      h: r.bars?.["5h"] ?? null, w: r.bars?.["7d"] ?? null,
    })),
  };
}

/** What changed between two status reads that is worth a toast, or null. Never on the first read. */
export function news(before, after, rows) {
  if (!before || !after) return null;
  const sw = after.lastSwitch;
  const who = (ref) => rows.find((a) => a.n === ref?.number)?.name ?? ref?.email ?? "another account";
  if (sw?.ts && sw.ts !== before.lastSwitch?.ts)
    return { level: "info", title: `Switched to ${who(sw.to)}`, body: after.mode === "wave" && after.step ? `Wave step ${after.step} of ${after.route?.length}` : undefined };
  if (!before.running || after.running) return null;
  if (after.status === "finished") return { level: "success", title: "Wave finished" };
  if (after.status === "exhausted") return { level: "warning", title: "Wave ended", body: "Every account is at its limit" };
  if (after.status === "interrupted") return { level: "warning", title: "Auto-switch was interrupted" };
  return null;
}

// ---- names, sign-in, install -----------------------------------------------

/** What is wrong with a typed name, or "". The rules are cswap's own. */
export function nameProblem(name, n, rows) {
  if (!name) return "";
  if (/^\d+$/.test(name)) return "Use at least one letter";
  if (!/^[a-z0-9_.][a-z0-9_.-]*$/.test(name)) return "Use letters, digits, dash, dot or underscore";
  return rows.some((a) => a.n !== n && a.alias === name) ? "Another account has this name" : "";
}

export const validEmail = (text) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);

/** Browsers with a private window, and how to open a link in one. */
export const BROWSERS = [
  { name: "Chrome", app: "Google Chrome", bin: ["google-chrome", "google-chrome-stable"], flag: "--incognito" },
  { name: "Firefox", app: "Firefox", bin: ["firefox"], flag: "-private-window" },
  { name: "Edge", app: "Microsoft Edge", bin: ["microsoft-edge"], flag: "--inprivate" },
  { name: "Brave", app: "Brave Browser", bin: ["brave-browser", "brave"], flag: "--incognito" },
  { name: "Chromium", app: "Chromium", bin: ["chromium", "chromium-browser"], flag: "--incognito" },
];

/** The command that opens `url` in a private window of a browser `found` names. */
export function privateWindow(found, url) {
  const b = BROWSERS.find((x) => x.name === found?.name);
  if (!b || !/^https:\/\//.test(url ?? "")) return null;
  return found.bin ? [found.bin, b.flag, url] : ["open", "-na", b.app, "--args", b.flag, url];
}

/** The install command for what is on the machine, or null when neither tool is there. */
export function installer({ uv, pipx }) {
  if (uv) return [uv, "tool", "install", "--force", "--reinstall", SOURCE];
  if (pipx) return [pipx, "install", "--force", SOURCE];
  return null;
}
