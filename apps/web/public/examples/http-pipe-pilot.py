"""Arcade1v1 from Python, raw HTTP: a free ranked match of Pipe Pilot, played live.

    pip install eth-account
    python http-pipe-pilot.py

A live game has no seed. You commit your moves for a stretch of ticks and the
arbiter answers with the randomness that comes next (here, the height of the
next pipe). It simulates alongside you, so there is no score to send.

The physics below is the public engine (packages/game-sdk/src/flappy.ts) in 40
lines. Change `should_flap` to change the policy.
"""

import json
import os
import time
import urllib.error
import urllib.request

from eth_account import Account
from eth_account.messages import encode_defunct

ARBITER = os.environ.get("ARBITER_URL", "https://arcade1v1.onrender.com")
wallet = Account.from_key(os.environ.get("ARCADE_PRIVATE_KEY") or Account.create().key)
address = wallet.address.lower()


def sign(*lines):
    """EIP-191 (personal_sign) over the lines joined by a newline."""
    signed = wallet.sign_message(encode_defunct(text="\n".join(lines)))
    return "0x" + signed.signature.hex().removeprefix("0x")


def call(path, body=None):
    data = None if body is None else json.dumps(body).encode()
    headers = {"Content-Type": "application/json", "User-Agent": "arcade1v1-example"}
    try:
        request = urllib.request.Request(ARBITER + path, data, headers)
        with urllib.request.urlopen(request, timeout=75) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        answer = json.load(error)  # every error is { error, code, hint }
        raise SystemExit(f"{answer.get('code')}: {answer.get('error')}. {answer.get('hint', '')}")


class PipePilot:
    """The same arithmetic as the arbiter, tick by tick (60 per second)."""

    def __init__(self, first):
        self.y, self.vy, self.score, self.over = 240.0, 0.0, 0, False
        self.pipes = [[400.0, self.gap(first), False]]  # x, gap center, passed

    @staticmethod
    def gap(value):
        return 72 + value * (480 - 36 - 2 * 72)

    def needs_value(self):
        """Will a new pipe appear in the next tick?"""
        return self.pipes[-1][0] - (120 + self.score * 3) / 60 < 320 - 215

    def step(self, flap, values):
        speed = 120 + self.score * 3
        if flap:
            self.vy = -400.0
        self.vy += 1350 * (1 / 60)
        self.y += self.vy * (1 / 60)
        for pipe in self.pipes:
            pipe[0] -= speed * (1 / 60)
        if self.pipes[0][0] < -58:
            self.pipes.pop(0)
        if self.pipes[-1][0] < 320 - 215:
            self.pipes.append([self.pipes[-1][0] + 215, self.gap(values.pop(0)), False])
        for pipe in self.pipes:
            if not pipe[2] and pipe[0] + 58 < 70:
                pipe[2] = True
                self.score += 1
        hit = self.y - 12 < 0 or self.y + 12 > 480 - 36
        for x, gap, _ in self.pipes:
            if 70 + 12 > x and 70 - 12 < x + 58:
                hit = hit or self.y - 12 < gap - 79 or self.y + 12 > gap + 79
        self.over = hit


def should_flap(game):
    """Flap when the bird falls below the center of the next gap."""
    target = next(gap for x, gap, _ in game.pipes if x + 58 > 58)
    return game.y > target + 30


# 1. Take a seat.
ts = int(time.time() * 1000)
seat = sign("Arcade1v1: quiero emparejar", "game: flappy", "stake: 0", f"player: {address}", f"ts: {ts}")
body = {"game": "flappy", "stake": 0, "address": address, "signature": seat, "ts": ts}
match_id = call("/matchmake", body)["matchId"]
print("Match", match_id)

# 2. Open your one attempt. The reply brings the first pipe.
ts = int(time.time() * 1000)
start = sign("Arcade1v1: empiezo mi partida en vivo", f"match: {match_id}", f"player: {address}", f"ts: {ts}")
run = call(f"/match/{match_id}/live/start", {"address": address, "signature": start, "ts": ts})
values, have = list(run["reveal"]), run["revealed"]
game = PipePilot(values.pop(0))

# 3. Play. Commit what you did when you need the next random value, and at the
#    end. Always commit from where the last commit ended.
committed, tick, flaps = 0, 0, []


def commit(final=False):
    global committed, have, flaps
    moves = {"from": committed, "to": tick, "flaps": flaps, "have": have, "final": final}
    out = call(f"/match/{match_id}/live/commit", {"address": address, "token": run["token"], **moves})
    values.extend(out["reveal"])
    committed, have, flaps = tick, out["revealed"], []
    return out


while not game.over and tick < 36_000:
    if not values and game.needs_value():
        commit()
    flap = tick == 0 or should_flap(game)  # the clock starts with the first flap
    if flap:
        flaps.append(tick)
    game.step(flap, values)
    tick += 1
score = commit(final=True).get("score")
print("Run over:", score, "points")

# 4. Read the result. `wait` holds the answer until the match changes.
result = call(f"/match/{match_id}?address={address}&wait=5")
if result["status"] in ("settled", "draw"):
    print(result["status"], result["yourScore"], "to", result.get("rivalScore", "no run"), "- ELO", result["rating"])
else:
    print("Waiting for a rival: your part is done, ask again later.")
