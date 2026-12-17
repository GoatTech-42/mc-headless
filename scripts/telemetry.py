# MineScript telemetry loop.
# Contract v2: dashboard scrapes `TELEMETRY {json}` lines from latest.log
# (/data/.minecraft/logs/latest.log). One flat object per ~2s:
# {"v":2,"ts":epoch_s,"session":id,"seq":n,"x","y","z","yaw","pitch","health" (number|null),
#  "inventory": [{"name","count"}...<=12] | null}. Unknown values are null, never invented.
import json
import os
import re
import time

import minescript


def call(name):
    try:
        return getattr(minescript, name)()
    except Exception:
        return None


def item_shape(it):
    # dict, object (.name/.item/.count), or tuple — try several shapes.
    try:
        return {"name": it["name"], "count": it.get("count", 1)}
    except Exception:
        pass
    for attr in ("name", "item"):
        try:
            n = getattr(it, attr)
            if n is not None:
                return {"name": str(n), "count": getattr(it, "count", 1) or 1}
        except Exception:
            pass
    if isinstance(it, (tuple, list)) and it:
        return {"name": str(it[0]), "count": it[1] if len(it) > 1 else 1}
    return {"name": str(it)[:60], "count": 1}


SESSION = "%d-%d" % (int(time.time()), os.getpid())


def num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) != float("inf") else None


def at(seq, i):
    try:
        return num(seq[i])
    except Exception:
        return None


# Read only the visible amount, and only when Minescript identifies the DonutSMP world.
SMALL_CAPS = str.maketrans("ᴀʙᴄᴇʟᴍɴᴏʏ", "abcelmnoy")
AMOUNT = r"\$\s*((?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?)(?:\s*([KMBT]))?"
LABEL = r"[^a-z0-9$]*\b(?:balance|money|bal)\b\s*[:：]?\s*"
HOST = re.compile(r"donutsmp\.net\.?(?::25565)?", re.I)


def field(record, name):
    return record.get(name) if isinstance(record, dict) else getattr(record, name, None)


def clean_sidebar(value):
    if not isinstance(value, str) or len(value) > 180:
        return ""
    return re.sub(r"§[0-9a-fk-orx]", "", value, flags=re.I).translate(SMALL_CAPS).strip()


def scoreboard_balance(board, player_name=None):
    entries = field(board, "entries")
    if not isinstance(entries, (list, tuple)) or len(entries) > 32:
        return None
    rows = [clean_sidebar(field(entry, "display_name")) or clean_sidebar(field(entry, "name")) for entry in entries]
    found = set()
    player = player_name.casefold() if isinstance(player_name, str) and re.fullmatch(r"[A-Za-z0-9_]{3,16}", player_name) else None
    title_matches = player is not None and clean_sidebar(field(board, "display_name")).casefold() == player
    for i, row in enumerate(rows):
        m = re.fullmatch(LABEL + AMOUNT, row, re.I | re.ASCII)
        if not m and re.fullmatch(LABEL, row, re.I | re.ASCII) and i + 1 < len(rows):
            m = re.fullmatch(AMOUNT, rows[i + 1], re.I | re.ASCII)
        if not m and (title_matches or (player is not None and i > 0 and rows[i - 1].casefold() == player)):
            m = re.fullmatch(AMOUNT, row, re.I | re.ASCII)
        if m:
            value = "$" + m[1] + (m[2] or "").upper()
            if len(value) <= 28:
                found.add(value)
    return next(iter(found)) if len(found) == 1 else None


def donut_balance():
    address = field(call("world_info"), "address")
    if not isinstance(address, str) or not HOST.fullmatch(address):
        return None
    return scoreboard_balance(call("get_scoreboard"), call("player_name"))


seq = 0
while True:
    try:
        pos = call("player_position")
        orient = call("player_orientation")
        inv = call("player_inventory")
        items = None
        if isinstance(inv, (list, tuple)):
            items = []
            for it in inv[:12]:
                try:
                    items.append(item_shape(it))
                except Exception:
                    items.append({"name": str(it)[:60], "count": 1})
        seq += 1
        payload = {
            "v": 2,
            "ts": time.time(),
            "session": SESSION,
            "seq": seq,
            "x": at(pos, 0),
            "y": at(pos, 1),
            "z": at(pos, 2),
            "yaw": at(orient, 0),
            "pitch": at(orient, 1),
            "health": num(call("player_health")),
            "inventory": items,
            "donut_balance": donut_balance(),
        }
        minescript.echo("TELEMETRY " + json.dumps(payload, default=str))
    except Exception:
        pass
    time.sleep(2)
