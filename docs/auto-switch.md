# Automatic switching: the exact rules

Reference for `cswap auto`, and for the menu bar's auto-switch, which runs the same engine. Everyday use is in the [README](../README.md#automatic-switching).

## Strategies

Set with `--strategy`, or `cswap config set autoswitch.strategy`.

- `best` (default) stays put until the active account nears its limit, then moves to the account with the most quota left.
- `weekly-first` switches at the same lines as `best`, with the same landing rules and hysteresis margin, but among the accounts that qualify it lands on the one whose **weekly window resets soonest** (most quota left breaks ties), so weekly quota that would otherwise expire unused gets spent first. Its at-limit and failover escapes, and the all-over-the-lines case, rank by quota left exactly as `best` does.
- `consume-first` proactively keeps you on the account whose **weekly window resets soonest** — use-it-or-lose-it — switching to a sooner-resetting account (with room to spare) even below the threshold, so perishable weekly quota isn't wasted.
- `priority-consume-first` follows your own ranking first (see *Account priority tiers* below), then the soonest weekly reset within a tier.

## Scripted wave (`--seq`)

`cswap auto --seq 2 3 1` walks a chain you declare instead of letting a strategy pick targets. Elements are slot numbers, aliases or emails, resolved before the first tick (an unknown one is an error). The switch lines still decide *when* to leave an element; the chain decides *where* to go:

- **Start.** The wave goes to the first element even when the account in use still has room — the chain is the whole route. If the head is already spent it starts at the first element with room.
- **Leaving and skipping.** An element is left once any of its windows reaches its line. An element already at or over its lines when its turn comes (or quarantined) is skipped, not waited for, so a wave finishes rather than stalls. A target whose token turns out to be dead falls through to the next element.
- **End.** The last element is the end of the route: the run exits as soon as it is active, and also when every element ahead is spent. Repeat an account to visit it again: `--seq 2 3 2 3 1`, or `--seq 1 2 1` to come back to the first one.
- **The login moving under it.** A Claude Code session that outlived a switch, a manual `/login` or `cswap switch` can move the login. The wave judges its own element, not the account the config now names: moved onto a later element, it takes that as its next step; moved anywhere else, it switches back to its element, or on from it if that element is spent.
- **Not used:** the ranking, the hysteresis margin, the no-return rule, the cooldown and the all-exhausted wait. They exist to make an automatic choice safe; a wave's order was chosen by hand. Usage it cannot read counts as room: the wave holds on its element rather than guess. An element whose login needs a new sign-in counts as spent, so the wave moves on from it.
- **Freshness.** A tick that would move reads the chain's other accounts again before deciding, as `consume-first` does before it commits; holding ticks keep every account on its normal polling plan.

**Per-element bars.** `/5h<pct>` and `/7d<pct>` (1–100, wider than the settings range, since 100 rides a window to its end and a low bar keeps a window in reserve) after an element give it lines of its own: the 5h bar replaces that account's threshold (global or per-account) for the 5-hour window, the 7d bar replaces the weekly line for the 7-day and `--model` windows. A window left unnamed keeps the line it would otherwise have. They belong to the element, not the account, so `--seq 1/5h50 2 1/5h100` leaves account 1 at half its 5h window the first time and rides it out the second, and `2/7d90` as the last element is landed on only while 2's week is under 90%.

**Flags.** `--threshold`, `--weekly-threshold` and per-account thresholds are the defaults the element bars override. `--seq` cannot be combined with `--once` (a wave is a loop, and `--once` is one check) or `--strategy` (nothing is left for it to choose); a configured `autoswitch.strategy` is ignored during a wave. API-key accounts cannot be elements: they have no usage windows to leave them on. `--dry-run` reports the switches it would make without making them.

**Output.** Each tick prints one line: the wave step, the active account's alias (or email), the window nearest its own line as used/line, and the element the wave goes to next (`end` where it stops):

```
13:35:14  [1/2] work 5h 22/90% -> home
```

The step is left out while the active account is not the wave's element. A hold is not printed again under it; `--json` keeps every event (see [JSON output](json-output.md#cswap-auto---json)).

## One loop at a time: `--status`, `--stop`, `--resume`

Only one `cswap auto` loop runs on a machine, whichever way it was started: the command, the menu bar or the TUI's auto screen. Two would undo each other's switches, so the second one is refused. While a loop runs, `--once` checks nothing and exits `2`. A `--dry-run` is free to run alongside.

- `cswap auto --status` says whether a loop is running, in which mode, and where its wave is. It reads local files only.
- `cswap auto --stop` ends the loop started by the command and waits until it has gone. With nothing running it says so and exits `0`. A loop in the menu bar or the TUI is not touched: switch it off there. Not available on Windows.
- `cswap auto --resume` goes on with the last wave from the step it stood on, when it was stopped or cut short (a closed terminal, a reboot). The lines and settings are the ones it was started with. It first returns to that step's account, even if you have signed in to another one meanwhile. It refuses when an account still ahead is no longer managed; a renumbered one is followed.

Closing the terminal ends the loop, unless it was started with `nohup`.

## Cooldown and hysteresis

A cooldown (default 5 min) and a hysteresis margin stop it flip-flopping near the threshold: a proactive switch only lands on an account that's below the threshold *and* better than the current one by the margin — a candidate that clears the margin is always taken, but two accounts hovering at the line never ping-pong. When every account is already over its switch lines, it moves to the one with the most quota left before a limit (the lowest usage on its fullest window, whatever line that window carries) under `best`, `weekly-first` and `consume-first` alike, once that account has twice the current one's remaining quota or 3 points more than it, whichever is less. When every account is exhausted it keeps checking on a bounded slow cadence, waking sooner for an imminent reset. `priority-consume-first` does neither: it holds rather than land on an account over its lines (see [Account priority tiers](#account-priority-tiers)).

Under `consume-first` the margin (10 points by default, `autoswitch.hysteresisPct`) is instead the room a landing needs. A move made below the threshold only lands on an account with at least that many points left under every one of its lines, each window against its own line: the cooldown that move starts would otherwise hold it on an account that crosses its line minutes later. Setting the margin to 0 removes that bar. A move forced by the active account's line prefers targets with that room, under `weekly-first` too, and still takes the soonest reset when none has it. An at-limit or failover escape lands on an account below its lines before one over them under every strategy; under `consume-first` it keeps the soonest-reset order only among accounts with that room, and otherwise takes the one with the most quota left.

## A separate line for the weekly windows

Set with `--weekly-threshold 97`, or `cswap config set autoswitch.weeklyThreshold 97`.

One threshold compared against the busiest window forces the same number on windows that want different ones — the 5-hour window recycles in hours (an overshoot costs one interrupted turn), while the weekly window is the budget (quota unspent before its reset is gone). With a weekly line, the 7-day window and any per-model window (`--model`) are judged against it and the threshold keeps governing the 5-hour window; every window is compared against its own line, so 7d 93% under a 97 line holds while 5h 95% under an 85 line switches, and the log names the window it measured (`7d 93% < 97%`). Points on different windows are not the same amount of work — the lines are comparable, the clocks are not.

## Per-account threshold

`cswap threshold <num|email> <pct>` gives one account its own switch-away line (40–99.9) in place of the global one: auto-switch leaves that account when *its* line is reached and prefers candidates still under *theirs*, with ranking and the hysteresis margin counting room under each account's own line rather than raw headroom. Like the global threshold it is a switch-away line, not a hard cap — with nothing under its line, or the active account at its limit, it still lands somewhere rather than stall (`priority-consume-first` is the exception: it holds, see below). With a weekly line set, the override applies to the 5-hour window only. Accounts without one keep the global threshold. `cswap threshold` alone lists the default and every override, `--unset` clears one, and the [TUI](../README.md#interactive-dashboard-tui) shows a `th 85%` badge.

## Account priority tiers

`cswap priority <num|email> <tier>` ranks an account for the `priority-consume-first` strategy: higher tiers are used first, accounts without one are tier 0 (valid tiers are 0–1000), and within a tier the account whose weekly window resets soonest goes first. It moves back to a higher tier as soon as that account is usable again (after the cooldown), and it never lands on an account at or over its switch lines — when nothing qualifies, even at the limit, it holds and keeps polling instead of relaxing them. Tiers alone change nothing; `best`, `weekly-first`, `consume-first`, and manual switching ignore them. It uses neither the hysteresis margin nor the exhausted slow cadence described above: equal tiers and reset times keep the active account, and a blocked state keeps polling at the normal interval. `cswap priority` lists every account's tier and `--unset` clears one.

## Holding an account out of rotation

To hold an account out of rotation yourself — a work account you don't want touched, one you're resting — run `cswap disable <num|email>`; `cswap enable <num|email>` puts it back. Disabled accounts are skipped by auto-switch, bare `cswap switch`, and the `best` / `next-available` strategies, but stay fully managed and remain a valid explicit `cswap switch <num|email>` target. They show a `(disabled)` marker in `cswap list`, in the [TUI](../README.md#interactive-dashboard-tui), and in the [menu bar](../README.md#menu-bar-macos) — both of which also let you toggle the state in place (TUI: menu → *Disable / enable account…*; menu bar: *Disable / enable account*).

## Per-model limits

By default only the account-wide 5h/7d windows drive switching. If you work on one model and hit its **weekly per-model limit** first (e.g. Fable), add `--model Fable` (or `cswap config set autoswitch.model Fable`) to fold that model's window into the decision, so it switches off an account whose model quota is spent even while its 5h/7d windows still have room.

**Model names** are Anthropic's own per-model `display_name`s, matched case-insensitively. The exact strings for your accounts are the per-model rows in `cswap list` (e.g. a line reading `Fable: 100%`).

A setup-token account (`cswap add-token`) has a Fable row only with `usage.fableProbe` on, next to `usage.headerProbe`. Without it, `--model Fable` leaves that account's reading shown but not used for switching.

## Accounts with no 5-hour window

When the usage API reports no `five_hour` window for an account (verified Ultra accounts have no 5-hour limit), cswap judges it on its 7-day window and any `--model` window alone and shows no 5h row. A setup-token read through the rate-limit headers (`usage.headerProbe`) is judged the same way when its response carries no 5-hour headers at all; a 5-hour header without a usable utilization fails the reading instead.

## Usage polling

Usage polling is adaptive — a couple of accounts per check, busy alternates watched more closely, and exhausted ones checked about every ten minutes (or slower after 429s) — so API traffic stays flat no matter how many accounts you manage.

## When something fails

It fails safe: if a usage check errors it keeps trusting the last-known numbers, for a bounded time, while retries back off, and an expired token on an idle machine makes it hold rather than fail over (Claude Code refreshes the token on your next message).

The active account is the exception while its usage checks are being rate-limited (a 429). It is the one being used, so its last-known numbers only show how far it had got: enough to act on once they reach a switch line, not enough to stay on. Once they are more than five minutes old the check reports `active-usage-stale`, and after `autoswitch.unhealthyTicks` such checks (about eight minutes after the last good reading by default) it moves, once the cooldown allows, to an account it has just read with at least the hysteresis margin of room under every one of its lines. While no account qualifies it stays and reports `no-verified-target`. An ordinary switch straight back to the account it just left waits until that account's usage has been read again. One refused check is enough to start this, so an account that was fine can be left early.

An account whose refresh token has died is quarantined and reported until you either sign it in again with `cswap login N`, or replace its stored credentials from a known-good export — a plain `cswap import backup.cswap` replaces dead-token slots on its own (`--force` is still required to replace other existing accounts; note a stale export can carry an already-superseded token). When the new login is the active one, a later usage check saves it without `cswap add`, once the profile endpoint confirms it belongs to that account; until then the account stays reported and the check is retried with the usual backoff. API-key accounts are never rotated onto unless you pass `--include-api-key-accounts`.

## Running alongside Claude Code

Runs safely alongside Claude Code: switches take the same credential locks Claude Code uses, so a swap never collides with a token refresh.

Recent Claude Code versions tie an open session to the account that started it. When the login changes under a session, Claude Code can stop it with "This session belongs to another account" until you answer, and background agents running in it can be ended rather than left waiting. So by default an open session does not carry on unattended across an automatic switch. Sessions started after the switch are not affected.

To let open sessions carry on, run `cswap config set claude.disableAccountDialog true`. It sets `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` in the `env` block of Claude Code's own `~/.claude/settings.json`, which you can also do by hand or in your shell; a project's `.claude/settings.json` cannot set it. It applies to Claude Code sessions started afterwards. Scripted `claude -p` runs that resume an earlier conversation can be stopped the same way, and the same setting lets them continue.

Claude Code asks because continuing shares the conversation's history with the account you switched to, so leave the check on if your accounts should not see each other's work. `cswap auto` reminds you of the setting when it starts; `cswap config set claude.disableAccountDialog false` keeps the check and hides that reminder. Answering the dialog with "don't ask again" does the same as the setting for one pair of accounts, in one direction.

This behaviour is recent and still changing; Claude Code's [changelog](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md) has the details for your version.

## Cron and systemd timers

For cron/systemd timers, `--once` reports the outcome in its exit code (`0` switched, `1` error, `2` nothing to do, `3` blocked — no viable target), and `--json` emits one JSON event per line:

```bash
*/5 * * * * cswap auto --once --json >> ~/.cswap-auto.log 2>&1
```

## Defaults

Defaults like the threshold and cooldown are configurable with `cswap config set autoswitch.threshold 80` — flags override them (see [Configuration](../README.md#configuration)).
