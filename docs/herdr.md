# Claude accounts in Herdr

`herdr/cswap` is a mod for the [Herdr](https://herdr.dev) desktop app: a button in the top bar that shows the active account with its nearest limit, and a panel over the terminal that opens and closes with it.

## Install

```bash
herdr/install.sh            # copies the layout "conductor" if there is one, else "main"
herdr/install.sh main       # or name the layout
```

It links `mods/cswap` to this folder and writes `layouts/<layout>-cswap.json`, a copy of the layout, with the theme and sizes you chose for it, and with the button to the right of its tabs. It changes no existing file and can be run again. Then choose the new layout in Settings → Look. The copy does not follow later changes of the original: delete it and run the script again to renew it.

The link points at this checkout, so keep the checkout. After an update of the mod restart Herdr; terminals survive that.

Without `cswap` on the machine, or with a version that has no `cswap auto --status`, the panel offers to install it with uv or pipx from the source in `SOURCE` (`herdr/cswap/core.js`).

## What it does

| In the panel | Runs |
|---|---|
| Press an account, or Switch | `cswap switch N`, after `cswap auto --stop` when a wave is running (it asks first) |
| Press a figure in the compact view | nothing; every row changes between the 5-hour and the weekly limit |
| Add account, Sign in | `cswap login [N] --json`; the link opens in a private browser window |
| Press a name | `cswap alias N NAME`; an empty name removes it |
| … | `cswap disable` / `enable` / `remove` |
| By limits | `cswap config set autoswitch.threshold` / `weeklyThreshold` / `model`, then `cswap auto` |
| Wave | `cswap auto --seq …`, `--stop`, `--resume` ([rules](auto-switch.md#scripted-wave---seq)) |

- **The loop has a terminal of its own**, `cswap-auto`, kept by Herdr's background service. It goes on when the window closes; `hc read cswap-auto` shows its output.
- **Open sessions continue after a switch.** If `claude.disableAccountDialog` was never set, the mod sets it to `true`. A value you chose stays.
- **The list is read once a minute** and after every action, and not while the window is hidden.
- **The route is saved by email and organization**, so it survives a change of slot numbers.

## Files

- `core.js`: parses what `cswap` prints and builds its arguments. No Herdr imports.
- `store.js`: the state all copies of the mod share, polling, and every action.
- `main.js`, `ui.js`: the button, the panel, and the pieces they are drawn from.
- `fake-herdr.mjs`: a stand-in for Herdr's modules, for the tests.

```bash
node --test herdr/cswap/*.test.mjs
herdr-app check herdr/cswap
```
