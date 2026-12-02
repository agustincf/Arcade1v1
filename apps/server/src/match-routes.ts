// Las rutas del 1v1 (emparejar, enviar puntaje, ver la partida y la dirección
// del árbitro), en un router aparte para que las pruebas y el e2e monten las
// MISMAS rutas que producción, con el mismo manejo de errores (antes vivían en
// index.ts y las pruebas las copiaban a mano).
import { Router, type RequestHandler } from "express";
import { matchmake, submitScore, getMatch, queueSnapshot, isKnownGame } from "./matchmaking.js";
import { modelStats1v1 } from "./models-1v1.js";
import { arbiterAddress } from "./sign.js";
import { responderError } from "./http-errors.js";

export function matchRouter(limits: { score: RequestHandler }): Router {
  const router = Router();

  // Direccion publica del arbitro (debe coincidir con la del contrato).
  router.get("/arbiter", (_req, res) => res.json({ address: arbiterAddress() }));

  // Emparejar: el 2do en llegar se junta con el 1ro. En producción exige la firma
  // del jugador ({ signature, ts }; ver matchmakeAuthMessage en el game-sdk),
  // que cubre también el `model` declarado si viene.
  router.post("/matchmake", async (req, res) => {
    const { game, stake, address, signature, ts, model } = req.body ?? {};
    // Ojo: stake 0 (ladder gratis) es válido -> chequear presencia, no truthiness.
    if (!game || stake === undefined || stake === null || !address) {
      return res.status(400).json({ error: "faltan game, stake o address" });
    }
    try {
      const auth = signature ? { signature: String(signature), ts: Number(ts) } : undefined;
      // `model`: el modelo de IA que declara (opcional, firmado con el resto).
      res.json(await matchmake(String(game), Number(stake), String(address), auth, model));
    } catch (e) {
      responderError(req, res, e);
    }
  });

  // Enviar puntaje. Cuando estan los dos, decide y firma.
  // (límite estricto: la verificación re-simula el replay entero, es CPU-cara)
  router.post("/match/:id/score", limits.score, async (req, res) => {
    try {
      const { address, score, replay, signature } = req.body ?? {};
      const out = await submitScore(
        String(req.params.id),
        String(address),
        Number(score),
        replay,
        signature,
      );
      res.json(out);
    } catch (e) {
      responderError(req, res, e);
    }
  });

  // La tabla por modelo de un juego: lo que DECLARÓ cada agente al emparejar,
  // sumado al decidirse cada partida (models-1v1.ts).
  router.get("/models/:game", (req, res) => {
    const game = String(req.params.game);
    if (!isKnownGame(game)) return res.status(404).json({ error: `unknown game: ${game}` });
    res.json({ game, models: modelStats1v1(game) });
  });

  // Consultar estado/resultado de una partida.
  router.get("/match/:id", (req, res) => {
    const m = getMatch(req.params.id, req.query.address as string | undefined);
    if (!m) return res.status(404).json({ error: "match not found" });
    res.json(m);
  });

  // COLA VISIBLE: por juego y mesa, cuántos esperan (asientos guardados
  // incluidos) y desde cuándo. Sin direcciones ni ids de partida.
  router.get("/queue", (_req, res) => res.json(queueSnapshot()));

  return router;
}
