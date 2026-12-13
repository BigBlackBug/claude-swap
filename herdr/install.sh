#!/bin/sh
# Adds the Claude accounts button to Herdr: links the mod, and writes a copy of a layout with the button in its top bar.
# Safe to run again. It changes no file that is already there, and does not switch the layout.
#
#   herdr/install.sh [layout]    the layout to copy (default: conductor, else main)
set -eu

here=$(cd "$(dirname "$0")" && pwd -P)
home=${HERDR_APP_HOME:-"$HOME/.config/herdr-app"}
mod=$home/mods/cswap

[ -d "$home" ] || { echo "Herdr is not set up here: no $home" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 is needed to write the layout" >&2; exit 1; }

if [ -n "${1:-}" ]; then from=$1
elif [ -e "$home/layouts/conductor.json" ]; then from=conductor
else from=main; fi
[ -e "$home/layouts/$from.json" ] || { echo "No such layout: $from" >&2; exit 1; }

if [ -L "$mod" ]; then
  if [ "$(readlink "$mod")" = "$here/cswap" ]; then echo "ok      mods/cswap"
  else ln -sfn "$here/cswap" "$mod"; echo "moved   mods/cswap -> $here/cswap"; fi
elif [ -e "$mod" ]; then
  echo "mods/cswap is already there and is not a link. Move it away first." >&2; exit 1
else
  mkdir -p "$home/mods"
  ln -s "$here/cswap" "$mod"; echo "linked  mods/cswap -> $here/cswap"
fi

python3 - "$home/layouts" "$from" <<'PY'
import json, sys
from pathlib import Path

folder, name = Path(sys.argv[1]), sys.argv[2]
layout = json.loads((folder / f"{name}.json").read_text(encoding="utf-8"))
target = folder / f"{name}-cswap.json"
picks = folder / ".state" / f"{name}.json"  # What the person chose in the app: theme, fonts, sizes.
BUTTON = {"id": "cswap", "type": "block", "size": {"px": 160}, "content": {"mod": "cswap", "props": {"block": "cswap"}}}


def wrap(node):
    """Puts the button to the right of the bar of tabs; True once it is in."""
    for i, child in enumerate(node.get("children", [])):
        mod = (child.get("content") or {}).get("mod") or ""
        if child.get("type") == "block" and (child.get("id") == "tabs" or mod.endswith("tabs")):
            bar = {k: v for k, v in child.items() if k not in ("size", "min", "max")}
            row = {"id": "tabs-row", "type": "row", "resizable": False, "children": [bar, BUTTON]}
            row.update({k: child[k] for k in ("size", "min", "max") if k in child})
            node["children"][i] = row
            return True
        if wrap(child):
            return True
    return False


def merge(into, picked):
    for key, value in picked.items():
        if isinstance(value, dict) and isinstance(into.get(key), dict):
            # A size is either px or a weight, never both.
            into[key] = dict(value) if key == "size" else merge(into[key], value)
        else:
            into[key] = value
    return into


def carry(node, nodes):
    """Applies the picks of each node by its id."""
    merge(node, nodes.get(node.get("id"), {}))
    for child in node.get("children", []):
        carry(child, nodes)


if picks.exists():
    chosen = json.loads(picks.read_text(encoding="utf-8"))
    carry(layout, chosen.get("nodes", {}))
    merge(layout, {k: v for k, v in chosen.items() if k not in ("nodes", "file")})
if '"mod": "cswap"' in json.dumps(layout):
    sys.exit(f"layouts/{name}.json already has the button")
if not wrap(layout):
    sys.exit(f"No bar of tabs in layouts/{name}.json. Add this block where you want the button:\n{json.dumps(BUTTON)}")
layout["title"] = f"{layout.get('title') or name.capitalize()} + Claude accounts"
text = json.dumps(layout, ensure_ascii=False, indent=2) + "\n"
if not target.exists():
    target.write_text(text, encoding="utf-8")
    print(f"wrote   layouts/{target.name}")
elif target.read_text(encoding="utf-8") == text:
    print(f"ok      layouts/{target.name}")
else:
    print(f"kept    layouts/{target.name}: it differs from a fresh copy of {name}. Delete it and run this again for a new one.")
PY

echo "Choose the layout in Settings > Look."
