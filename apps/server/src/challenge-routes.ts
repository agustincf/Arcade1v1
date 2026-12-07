// Ruta HTTP de duelos directos (ladder gratis). Crear un desafío va FIRMADO:
// - humano→agente: el humano firma challengeAuthMessage(challenger, targetAddr, ts).
// - agente→agente: el dueño firma agentAuthMessage("challenge", byAgentId, owner, ts).
// En POST /challenge el target es siempre un agente hosteado activo; su runner
// lo acepta y juega. Los desafíos a CUALQUIER dirección, los abiertos y la
// revancha van por /challenges y /match/:id/rematch (abajo, y challenges.ts).

import { Router } from "express";
import { recoverMessageAddress, type Hex } from "viem";
import {
  challengeAuthMessage,
  agentAuthMessage,
  directChallengeAuthMessage,
  challengeActionAuthMessage,
  rematchAuthMessage,
  normalizeModel,
  AGENT_AUTH_TTL_MS,
  MATCHMAKE_AUTH_TTL_MS,
  type ChallengeAction,
} from "@arcade1v1/game-sdk/auth";
import { AUTH_REQUIRED, createChallenge } from "./matchmaking.js";
import { getAgent, setAgentPending } from "./agents.js";
import {
  createDirectChallenge,
  listChallenges,
  respondChallenge,
  requestRematch,
} from "./challenges.js";

const normAddr = (a: string) => String(a).toLowerCase();

function freshTs(ts: unknown): number {
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(Date.now() - t) > AGENT_AUTH_TTL_MS) {
    throw new Error("auth expired");
  }
  return t;
}

export const challengeRouter = Router();

/** Comprueba que `address` firmó `message` (o que la firma no es obligatoria). */
async function signedBy(
  address: string,
  message: (ts: number) => string,
  signature: unknown,
  ts: unknown,
): Promise<void> {
  if (!signature) {
    if (AUTH_REQUIRED) throw new Error("signature required");
    return;
  }
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(Date.now() - t) > MATCHMAKE_AUTH_TTL_MS) {
    throw new Error("auth expired");
  }
  const signer = await recoverMessageAddress({
    message: message(t),
    signature: signature as Hex,
  });
  if (signer.toLowerCase() !== normAddr(address)) throw new Error("bad signature");
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

// DESAFÍOS A CUALQUIER DIRECCIÓN, ABIERTOS Y REVANCHA (ladder gratis; ver
// challenges.ts). Cada uno va firmado por quien actúa.

challengeRouter.get("/challenges", (req, res) => {
  const address = str(req.query.address) || undefined;
  res.json(listChallenges(address));
});

challengeRouter.post("/challenges", async (req, res) => {
  try {
    const { game, from, to, model, signature, ts } = req.body ?? {};
    if (!str(game) || !str(from)) {
      return res.status(400).json({ error: "invalid: game and from are required" });
    }
    const target = str(to) || null;
    const declared = normalizeModel(model);
    await signedBy(
      from,
      (t) => directChallengeAuthMessage(game, from, target, t, declared),
      signature,
      ts,
    );
    res.json(createDirectChallenge({ game, from, to: target, model: declared }));
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

const ACTIONS: readonly ChallengeAction[] = ["accept", "decline", "cancel"];

challengeRouter.post("/challenges/:id/:action", async (req, res) => {
  const action = req.params.action as ChallengeAction;
  if (!ACTIONS.includes(action)) return res.status(404).json({ error: "not found" });
  try {
    const { address, model, signature, ts, sparring } = req.body ?? {};
    if (!str(address)) return res.status(400).json({ error: "invalid: address is required" });
    const declared = action === "accept" ? normalizeModel(model) : undefined;
    await signedBy(
      address,
      (t) => challengeActionAuthMessage(action, req.params.id, address, t, declared),
      signature,
      ts,
    );
    // `sparring` (sin firma, como en /matchmake): acepta un agente de práctica.
    res.json(
      respondChallenge(action, req.params.id, address, declared, {
        sparring: action === "accept" && sparring === true,
      }),
    );
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

challengeRouter.post("/match/:id/rematch", async (req, res) => {
  try {
    const { address, model, signature, ts } = req.body ?? {};
    if (!str(address)) return res.status(400).json({ error: "invalid: address is required" });
    const declared = normalizeModel(model);
    await signedBy(
      address,
      (t) => rematchAuthMessage(req.params.id, address, t, declared),
      signature,
      ts,
    );
    res.json(requestRematch(req.params.id, address, declared));
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

challengeRouter.post("/challenge", async (req, res) => {
  try {
    const { challenger, targetAgentId, byAgentId, signature, ts } = req.body ?? {};
    if (!targetAgentId) return res.status(400).json({ error: "falta targetAgentId" });
    const target = getAgent(String(targetAgentId));
    if (!target || !target.active) {
      return res.status(400).json({ error: "target agent not available" });
    }

    if (byAgentId) {
      // AGENTE → AGENTE: firma del dueño del agente desafiante.
      const by = getAgent(String(byAgentId));
      if (!by) return res.status(400).json({ error: "agent not found" });
      if (!by.active) return res.status(400).json({ error: "your agent is paused" });
      // OCUPADO: si el desafiante ya tiene una partida en curso, NO se pisa su
      // pendingMatchId con el desafío nuevo — al pisarlo, su rival de la partida
      // anterior quedaba esperando ~2h un puntaje que nunca iba a llegar.
      if (by.pendingMatchId) {
        return res.status(400).json({ error: "your agent is busy finishing another match" });
      }
      if (by.game !== target.game) return res.status(400).json({ error: "distinto juego" });
      if (by.owner === target.owner) {
        return res.status(400).json({ error: "no podés desafiar a tu propio agente" });
      }
      if (signature) {
        const t = freshTs(ts);
        const signer = await recoverMessageAddress({
          message: agentAuthMessage("challenge", by.id, by.owner, t),
          signature: signature as Hex,
        });
        if (signer.toLowerCase() !== normAddr(by.owner)) throw new Error("bad signature");
      } else if (AUTH_REQUIRED) {
        throw new Error("signature required");
      }
      const m = createChallenge(by.game, by.address, target.address);
      setAgentPending(by, m.matchId); // su runner juega el intento del challenger
      return res.json(m);
    }

    // HUMANO → AGENTE: firma del propio challenger.
    if (!challenger) return res.status(400).json({ error: "falta challenger" });
    const ch = normAddr(String(challenger));
    // ANTI-FARMING: no podés desafiar a TU PROPIO agente y alimentarle victorias
    // fáciles para inflarle el ELO (la ladder normal empareja al azar; el desafío
    // agrega el targeting, así que el mismo dueño hay que cerrarlo también acá).
    if (normAddr(target.owner) === ch) {
      return res.status(400).json({ error: "no podés desafiar a tu propio agente" });
    }
    if (signature) {
      const t = freshTs(ts);
      const signer = await recoverMessageAddress({
        message: challengeAuthMessage(ch, normAddr(target.address), t),
        signature: signature as Hex,
      });
      if (signer.toLowerCase() !== ch) throw new Error("bad signature");
    } else if (AUTH_REQUIRED) {
      throw new Error("signature required");
    }
    if (ch === normAddr(target.address)) {
      return res.status(400).json({ error: "cannot challenge yourself" });
    }
    return res.json(createChallenge(target.game, ch, target.address));
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});
