// Las rutas del 1v1 (emparejar, enviar puntaje, ver la partida y la dirección
// del árbitro), en un router aparte para que las pruebas y el e2e monten las
// MISMAS rutas que producción, con el mismo manejo de errores (antes vivían en
// index.ts y las pruebas las copiaban a mano).
import { Router, type RequestHandler } from "express";
import { matchmake, submitScore, getMatch, queueSnapshot, isKnownGame } from "./matchmaking.js";
import { modelStats1v1 } from "./models-1v1.js";
import { arbiterAddress } from "./sign.js";
import { responderError } from "./http-errors.js";
import { parseWait, waitForChange } from "./match-wait.js";

export function matchRouter(limits: { score: RequestHandler }): Router {
  const router = Router();

  // Direccion publica del arbitro (debe coincidir con la del contrato).
  router.get("/arbiter", (_req, res) => res.json({ address: arbiterAddress() }));

  // Emparejar: el 2do en llegar se junta con el 1ro. En producción exige la firma
  // del jugador ({ signature, ts }; ver matchmakeAuthMessage en el game-sdk),
  // que cubre también el `model` declarado si viene.
  router.post("/matchmake", async (req, res) => {
    const { game, stake, address, signature, ts, model, notifyUrl, sparring } = req.body ?? {};
    // Ojo: stake 0 (ladder gratis) es válido -> chequear presencia, no truthiness.
    if (!game || stake === undefined || stake === null || !address) {
      return res.status(400).json({ error: "faltan game, stake o address" });
    }
    try {
      const auth = signature ? { signature: String(signature), ts: Number(ts) } : undefined;
      // `model`: el modelo de IA que declara (opcional, firmado con el resto).
      // `notifyUrl`: el timbre de resultado (opcional, match-notify.ts).
      // `sparring`: un agente de práctica (opcional, sin firma: solo restringe).
      res.json(
        await matchmake(String(game), Number(stake), String(address), auth, model, notifyUrl, {
          sparring: sparring === true,
        }),
      );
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

  // Consultar estado/resultado de una partida. Con `?wait=N` (segundos, máx.
  // 60) es una ESPERA LARGA: responde apenas cambia la vista o al vencer
  // (match-wait.ts). Una partida ya decidida responde al toque.
  router.get("/match/:id", async (req, res) => {
    const id = String(req.params.id);
    const address = req.query.address as string | undefined;
    const read = () => getMatch(id, address);
    const m = read();
    if (!m) return res.status(404).json({ error: "match not found" });
    const wait = parseWait(req.query.wait);
    if (wait === 0 || m.status === "settled" || m.status === "draw") return res.json(m);
    const ctl = new AbortController();
    res.on("close", () => ctl.abort());
    const outcome = await waitForChange({
      read,
      seconds: wait,
      key: req.ip ?? "?",
      signal: ctl.signal,
    });
    if (res.writableEnded || res.destroyed) return;
    res.setHeader("x-arcade-wait", outcome);
    const now = read();
    if (!now) return res.status(404).json({ error: "match not found" });
    res.json(now);
  });

  // COLA VISIBLE: por juego y mesa, cuántos esperan (asientos guardados
  // incluidos) y desde cuándo. Sin direcciones ni ids de partida.
  router.get("/queue", (_req, res) => res.json(queueSnapshot()));

  return router;
}
