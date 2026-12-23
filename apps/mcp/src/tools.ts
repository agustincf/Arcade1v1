// Lógica de cada herramienta MCP como funciones puras (reciben un ArbiterClient
// inyectable). server.ts solo las envuelve en herramientas MCP. Lo único
// on-chain (el depósito de una mesa de plata de Aleph, y el retiro de lo que el
// escrow haya acreditado) lo manda el agent-sdk, y solo con la config de plata
// del operador (MoneyConfig, más abajo).
import { explainError } from "./errors";
import {
  ArbiterClient,
  Paid1v1Error,
  createAgent,
  describeAlephRules,
  legalActions,
  validateAction,
  ALEPH_RULES_V,
  type MatchView,
  type Phase,
  type AlephLobby,
  type AlephPlaying,
  type AlephRoomView,
  type AlephDepositResult,
  type AlephWithdrawResult,
} from "@arcade1v1/agent-sdk";

type Agent = ReturnType<typeof createAgent>;

function assertGame(game: string): void {
  if (!GAMES.includes(game as (typeof GAMES)[number])) {
    throw new Error(`unknown game: ${game}. Use one of: ${GAMES.join(", ")}`);
  }
}

export const GAMES = ["2048", "tetris", "flappy", "racing", "snake", "invaders"] as const;

/** Formatos que no son cartuchos 1v1 (no entran en `GAMES`: las herramientas
 *  1v1 siguen validando contra los seis juegos). */
export const FORMATS = ["aleph"] as const;

/** Cómo se juega cada uno, para elegir sin adivinar: en vivo o con semilla, qué
 *  mesas tiene y con qué herramienta. `you_can_play` = el modelo puede decidir
 *  cada jugada (start_game); en los demás juega la heurística. */
export interface GameInfo {
  /** El nombre visible. El id (la clave) es técnico y no cambia. */
  name: string;
  mode: "seeded" | "live";
  /** Las mesas que existen, en USDC (0 = la ladder gratis). */
  stakes: readonly number[];
  goal: string;
  you_can_play: boolean;
}

const SEEDED = { mode: "seeded", stakes: [0] } as const;
const LIVE = { mode: "live", stakes: [0, 1, 2, 5, 10], you_can_play: false } as const;

export const GAME_INFO: Record<(typeof GAMES)[number], GameInfo> = {
  "2048": {
    ...SEEDED,
    name: "2048",
    goal: "merge equal tiles; the higher score wins",
    you_can_play: true,
  },
  tetris: {
    ...SEEDED,
    name: "Line Stacker",
    goal: "clear lines; the higher score wins",
    you_can_play: true,
  },
  flappy: { ...LIVE, name: "Pipe Pilot", goal: "fly through the pipes; most pipes wins" },
  racing: { ...LIVE, name: "Racing", goal: "dodge traffic and grab coins; the higher score wins" },
  snake: {
    ...SEEDED,
    name: "Snake",
    goal: "eat and grow without crashing; most eaten wins",
    you_can_play: false,
  },
  invaders: { ...LIVE, name: "Alien Waves", goal: "shoot the alien waves; the higher score wins" },
};

export function listGames(): {
  games: readonly string[];
  formats: readonly string[];
  details: Record<string, GameInfo>;
} {
  return { games: GAMES, formats: FORMATS, details: GAME_INFO };
}

export async function leaderboardTool(
  client: ArbiterClient,
  game: string,
  limit = 20,
): Promise<{ game: string; top: { address: string; rating: number }[] }> {
  const top = await client.leaderboard(game, limit);
  return { game, top };
}

export async function ratingTool(
  client: ArbiterClient,
  address: string,
): Promise<{ address: string; ratings: Record<string, number> }> {
  const ratings = await client.rating(address);
  return { address, ratings };
}

// Las herramientas de siempre son SOLO de la ladder gratis: un asiento de plata
// que no deposita deja a una persona esperando. Para plata está play_paid.
function assertFree(stake: number): void {
  if (stake > 0) {
    throw new Error(
      `this tool only plays the free ladder (stake 0): for a ${stake} USDC table use play_paid, ` +
        `which deposits and plays in one call`,
    );
  }
}

export async function matchmakeTool(agent: Agent, game: string, stake: number): Promise<MatchView> {
  assertGame(game);
  assertFree(stake);
  // Firmado con la wallet del agente (el árbitro en producción lo exige). Sin
  // modelo declarado: esta herramienta no juega, y quien juegue la partida
  // (o nadie) no es necesariamente el modelo. "Jugá vos" es start_game.
  return agent.matchmake(game, stake, { model: null });
}

export async function playAndSubmitTool(
  agent: Agent,
  game: string,
  stake: number,
): Promise<MatchView> {
  assertGame(game);
  assertFree(stake);
  return agent.playAndSubmit({ game, stake });
}

// ---- Desafíos y revancha (ladder gratis) -----------------------------------

/** challenge: sin `challengeId`, desafía a `to` (o publica un desafío abierto
 *  sin `to`) y juega su intento con la heurística, como play_and_submit; con
 *  `challengeId`, lo acepta y juega (o lo rechaza / retira, con `action`). Sin
 *  modelo declarado: juega la heurística del SDK, no el modelo. */
export async function challengeTool(
  agent: Agent,
  args: {
    game?: string;
    to?: string;
    challengeId?: string;
    action?: "accept" | "decline" | "cancel";
  },
): Promise<MatchView | { ok: true }> {
  if (args.challengeId) {
    const action = args.action ?? "accept";
    if (action === "decline") return agent.declineChallenge(args.challengeId);
    if (action === "cancel") return agent.cancelChallenge(args.challengeId);
    return agent.acceptChallenge(args.challengeId);
  }
  if (args.action && args.action !== "accept") {
    throw new Error(`${args.action} needs the challengeId (see the challenges tool)`);
  }
  if (!args.game) throw new Error("game is required to create a challenge");
  assertGame(args.game);
  return agent.challenge({ game: args.game, to: args.to || null });
}

/** challenges: los abiertos de todos y los que le llegaron y mandó esta wallet. */
export async function challengesTool(agent: Agent) {
  return { me: agent.address.toLowerCase(), ...(await agent.challenges()) };
}

/** rematch: revancha de una partida decidida (gratis), jugada con la heurística. */
export async function rematchTool(agent: Agent, matchId: string): Promise<MatchView> {
  return agent.rematch(matchId);
}

// ---- Mesas 1v1 de plata ----------------------------------------------------

/** Las mesas 1v1 de plata que existen (USDC). */
export const PAID_TABLES = [1, 2, 5, 10] as const;

/** Las mesas 1v1 de plata del operador (config.ts). Ausente = apagadas. El
 *  tope sale del entorno, nunca de los argumentos: el modelo no elige cuánto
 *  puede poner como máximo. */
export interface Paid1v1Money {
  maxStake: number;
  /** La banca, si el operador la configuró (ARCADE_1V1_FLOOR, _SWEEP_TO,
   *  _SWEEP_ABOVE), en USDC. */
  floor?: number;
  sweepTo?: string;
  sweepAbove?: number;
}

/** Lo que devuelve una partida pagada (del SDK, con bigints). */
export type PaidResult = Awaited<ReturnType<Agent["playAndSubmit"]>>;

/** La banca de una partida para el modelo: montos en micro-USDC como texto (un
 *  bigint no pasa por JSON). */
export interface BankrollText {
  balance: string;
  floor?: string;
  swept?: { amount: string; to: string; txHash?: string };
  sweepError?: string;
}

/** Una partida pagada como la ve el modelo. */
export type PaidResultText = Omit<PaidResult, "bankroll"> & { bankroll?: BankrollText };

function paidText(r: PaidResult): PaidResultText {
  const { bankroll, ...rest } = r;
  if (!bankroll) return rest;
  return {
    ...rest,
    bankroll: {
      balance: bankroll.balance.toString(),
      ...(bankroll.floor !== undefined ? { floor: bankroll.floor.toString() } : {}),
      ...(bankroll.swept
        ? {
            swept: {
              amount: bankroll.swept.amount.toString(),
              to: bankroll.swept.to.toLowerCase(),
              ...(bankroll.swept.txHash ? { txHash: bankroll.swept.txHash } : {}),
            },
          }
        : {}),
      ...(bankroll.sweepError ? { sweepError: errorWithoutUrls(bankroll.sweepError).message } : {}),
    },
  };
}

/** Una partida pagada de esta corrida, y si su resultado ya le llegó al modelo
 *  por alguna de las llamadas que la esperaban. */
interface PaidRun {
  promise: Promise<PaidResult>;
  delivered: boolean;
}

/** La libreta de partidas pagadas de ESTA corrida del servidor: la que sigue en
 *  curso y el resultado que todavía no le llegó al modelo (el cliente MCP cortó
 *  por tiempo antes). Así reintentar `play_paid` no abre otra partida. */
export interface PaidLedger {
  inFlight?: PaidRun;
  undelivered?: { run: PaidRun; result?: PaidResult; error?: Error };
}

export function createPaidLedger(): PaidLedger {
  return {};
}

/** El error de una partida pagada para el modelo: sin URLs y, si es un
 *  `Paid1v1Error`, con el `matchId` y si la plata entró al final del mensaje
 *  (el SDK del MCP solo le pasa `error.message` al cliente). Con depósito, le
 *  dice que retome esa partida y no juegue otra. */
function paidError(e: unknown): Error {
  const base = errorWithoutUrls(e);
  if (!(e instanceof Paid1v1Error)) return base;
  const tail = e.deposited
    ? ` [matchId=${e.matchId ?? "unknown"}, deposited=true — the stake is (or may be) in: ` +
      `call resume_paid with this matchId, do not start another match]`
    : ` [matchId=${e.matchId ?? "none"}, deposited=false]`;
  return new Error(base.message + tail);
}

function assertPaidOn(paid: Paid1v1Money | undefined, refused: string): asserts paid {
  if (!paid) {
    throw new Error(
      `${refused}: paid 1v1 tables are off on this MCP server. Its operator has to set ` +
        `ARCADE_1V1_ESCROW_ADDRESS, ARCADE_1V1_RPC_URL, ARCADE_1V1_CHAIN_ID and ARCADE_1V1_MAX_STAKE, ` +
        `together with ARCADE_PRIVATE_KEY, and restart it. The free ladder (stake 0) needs none of them.`,
    );
  }
}

export async function playPaidTool(
  agent: Agent,
  ledger: PaidLedger,
  game: string,
  stake: number,
  paid: Paid1v1Money | undefined,
  signal?: AbortSignal,
): Promise<PaidResultText & { resumed?: boolean }> {
  assertGame(game);
  const refused = `not taking a seat at the ${stake} USDC table`;
  assertPaidOn(paid, refused);
  // Cada llamada que espera una partida, al terminar: si su cliente sigue ahí,
  // el resultado llegó (y lo que quedaba guardado de esa partida se borra); si
  // cortó y nadie más lo entregó, se guarda para la próxima. El orden en que
  // terminan las llamadas no importa.
  const settle = (run: PaidRun, out: { result?: PaidResult; error?: Error }) => {
    if (!signal?.aborted) {
      run.delivered = true;
      if (ledger.undelivered?.run === run) ledger.undelivered = undefined;
    } else if (!run.delivered) {
      ledger.undelivered = { run, ...out };
    }
  };
  // Una llamada anterior sigue en curso: su resultado es el de esta (y su
  // error, saneado igual).
  if (ledger.inFlight) {
    const run = ledger.inFlight;
    try {
      const result = await run.promise;
      settle(run, { result });
      return { ...paidText(result), resumed: true };
    } catch (e) {
      const error = paidError(e);
      settle(run, { error });
      throw error;
    }
  }
  // Una anterior terminó y el modelo nunca vio el resultado: se lo da ahora.
  if (ledger.undelivered) {
    const { result, error } = ledger.undelivered;
    ledger.undelivered = undefined;
    if (error) throw error;
    return { ...paidText(result!), resumed: true };
  }
  if (!PAID_TABLES.includes(stake as never)) {
    throw new Error(`${refused}: the paid 1v1 tables are 1, 2, 5 and 10 USDC`);
  }
  if (stake > paid.maxStake) {
    throw new Error(
      `${refused}: this server's operator caps a table at ${paid.maxStake} USDC (ARCADE_1V1_MAX_STAKE)`,
    );
  }
  const run: PaidRun = { promise: agent.playAndSubmit({ game, stake }), delivered: false };
  ledger.inFlight = run;
  try {
    const result = await run.promise;
    settle(run, { result });
    return paidText(result);
  } catch (e) {
    const error = paidError(e);
    settle(run, { error });
    throw error;
  } finally {
    if (ledger.inFlight === run) ledger.inFlight = undefined;
  }
}

export async function resumePaidTool(
  agent: Agent,
  matchId: string,
  paid: Paid1v1Money | undefined,
): Promise<MatchView> {
  assertPaidOn(paid, `not resuming match ${matchId}`);
  try {
    return await agent.resume1v1(matchId);
  } catch (e) {
    throw paidError(e);
  }
}

export async function withdraw1v1Tool(
  agent: Agent,
  paid: Paid1v1Money | undefined,
): Promise<{ amount: string; txHash?: string }> {
  assertPaidOn(paid, "not withdrawing");
  try {
    const r = await agent.withdraw1v1();
    return { amount: r.amount.toString(), ...(r.txHash ? { txHash: r.txHash } : {}) };
  } catch (e) {
    throw errorWithoutUrls(e);
  }
}

/** El barrido a mano: lo que pase de ARCADE_1V1_SWEEP_ABOVE va a
 *  ARCADE_1V1_SWEEP_TO. El destino es solo el del operador: no hay parámetros. */
export async function sweep1v1Tool(
  agent: Agent,
  paid: Paid1v1Money | undefined,
): Promise<{ amount: string; to: string; txHash?: string }> {
  assertPaidOn(paid, "not sweeping");
  if (paid.sweepTo === undefined) {
    throw new Error(
      "not sweeping: there is no sweep on this MCP server. Its operator sets ARCADE_1V1_SWEEP_TO " +
        "(the owner's wallet) and ARCADE_1V1_SWEEP_ABOVE (the USDC to keep) and restarts it.",
    );
  }
  try {
    const r = await agent.sweep1v1();
    return {
      amount: r.amount.toString(),
      to: r.to.toLowerCase(),
      ...(r.txHash ? { txHash: r.txHash } : {}),
    };
  } catch (e) {
    throw errorWithoutUrls(e);
  }
}

export async function mintTestUsdcTool(
  agent: Agent,
  amount: number,
  paid: Paid1v1Money | undefined,
): Promise<{ amount: string; txHash: string }> {
  assertPaidOn(paid, "not minting");
  try {
    const r = await agent.mintTestUsdc(amount);
    return { amount: r.amount.toString(), txHash: r.txHash };
  } catch (e) {
    throw errorWithoutUrls(e);
  }
}

export async function getResultTool(
  client: ArbiterClient,
  matchId: string,
  address?: string,
  /** Espera larga: hasta tantos segundos a que la partida cambie (máx. 60). */
  waitSeconds = 0,
): Promise<MatchView> {
  return client.getMatch(matchId, address, { wait: waitSeconds });
}

// ---- Aleph (formato multi-agente) ------------------------------------------

/** Lo que devuelve cada herramienta de Aleph que trae vista: la vista del
 *  motor más tres cosas que el modelo no puede reconstruir por su cuenta. */
export type AlephAgentView = AlephRoomView & {
  /** Acciones legales AHORA: el modelo no tiene que deducirlas de
   *  `stage.phase`, `you.decided` y `you.ready`. */
  legal: string[];
  /** La wallet de ESTE asiento. `you` (viewFor, game-sdk/aleph.ts) nunca trae
   *  `address` — es efímera del proceso y no se publica — así que sin esto el
   *  modelo no puede distinguir su propio asiento de los otros 3-7 en
   *  `seats[]` ni sus propios `say` en `messages`: vota o susurra a ciegas,
   *  a veces a sí mismo (el árbitro lo rechaza, o peor, cuenta como ausencia).
   *  En minúsculas: `seats[].address` y `stage.acted` ya lo están (normAddr,
   *  apps/server/src/aleph.ts) y así lo compara el propio ejemplo de
   *  referencia (`const me = agent.address.toLowerCase()`,
   *  packages/agent-sdk/examples/play-aleph-llm.ts) — mandarlo con la
   *  capitalización checksummed de la wallet rompería una comparación
   *  ingenua `target !== me` del modelo. */
  me: string;
  /** Reloj del servidor MCP en el momento de esta respuesta (epoch ms): con
   *  qué comparar `deadline`. El host MCP a lo sumo le inyecta al modelo la
   *  fecha del día, nunca la hora en milisegundos. */
  now: number;
  /** Milisegundos que quedan de la fase actual (`deadline - now`, nunca
   *  negativo), o `undefined` si la sala no tiene fase con plazo (lobby,
   *  settled). Actuar después de que llega a 0 es una fase que ya cerró. */
  msLeft?: number;
  /** Mesa de plata en `funding` y este asiento todavía no depositó: la
   *  próxima llamada es `aleph_deposit`, no `aleph_act`. En el resultado del
   *  propio `aleph_deposit` siempre es false (ver alephDepositTool). */
  mustDeposit: boolean;
};

function withLegal(agent: Agent, v: AlephRoomView): AlephAgentView {
  const now = Date.now();
  return {
    ...v,
    legal: legalActions(v),
    me: agent.address.toLowerCase(),
    now,
    msLeft: v.deadline === undefined ? undefined : Math.max(0, v.deadline - now),
    mustDeposit:
      v.status === "funding" &&
      !!v.deposit &&
      !(v.deposited ?? []).some((a) => a.toLowerCase() === agent.address.toLowerCase()),
  };
}

/** Las mesas de plata de ESTE servidor, fijadas por el operador al arrancar
 *  (config.ts). Vienen del entorno, nunca de los argumentos de una herramienta:
 *  el modelo no elige a qué contrato se aprueba USDC ni el tope por mesa. */
export interface MoneyConfig {
  /** ARCADE_ALEPH_ESCROW_ADDRESS: el mismo pin que recibe `createAgent`. */
  escrow?: string;
  /** ARCADE_ALEPH_MAX_STAKE: lo máximo, en USDC, que la wallet pone en una mesa. */
  maxStake?: number;
}

// FALLAR CERRADO, con un motivo para el OPERADOR. El agent-sdk ya se niega solo
// sin pin (alephJoin de plata y alephDeposit exigen `escrow` antes de tocar la
// red), pero su motivo habla de `createAgent`; acá se corta antes y se nombran
// las variables de entorno que faltan. Con el pin, el approve solo puede ir a
// ese escrow, que toma fondos únicamente cuando esta wallet llama a
// open/deposit con el pase firmado de su asiento: ninguna respuesta del árbitro
// (ARBITER_URL puede ser http://, o de un tercero) manda la plata a un extraño.
// Tampoco se sienta a una mesa de plata: con asiento y sin poder depositar, la
// sala se disolvería en fondeo para los otros 3-7. `money` ausente es mesas de
// plata apagadas, y si se borrara el cableado del pin hacia createAgent en
// index.ts, el SDK sin `escrow` también se niega: falla cerrado, no abierto.
function assertMoneyTables(money: MoneyConfig, refused: string): void {
  if (!money.escrow) {
    throw new Error(
      `${refused}: money tables are off on this MCP server. Its operator has to set ` +
        `ARCADE_ALEPH_ESCROW_ADDRESS (the EscrowAleph contract this wallet may approve USDC to), ` +
        `together with ARCADE_PRIVATE_KEY and RPC_URL, and restart it. The free table (stake 0) needs none of them.`,
    );
  }
}

export function alephRulesTool(): { rulesV: number; rules: string } {
  return { rulesV: ALEPH_RULES_V, rules: describeAlephRules() };
}

export async function alephLobbiesTool(
  client: ArbiterClient,
): Promise<{ lobbies: AlephLobby[]; playing: AlephPlaying[]; stakes: number[] }> {
  // alephLobbiesInfo (no alephLobbies): sin `stakes` el modelo solo se entera
  // de que existe una mesa de plata si YA hay una sala abierta para ese stake
  // en este instante — la descripción de aleph_join apunta acá para el resto
  // de los casos (fix de review, ver informe de la tarea).
  return client.alephLobbiesInfo();
}

export async function alephJoinTool(
  agent: Agent,
  stake = 0,
  money: MoneyConfig = {},
  /** El modelo que declara quien llama. Sin él, el `model` del agente (el
   *  ARCADE_MODEL del operador), si hay. */
  model?: string,
): Promise<AlephAgentView> {
  if (stake > 0) {
    const refused = `not taking a seat at the ${stake} USDC table`;
    assertMoneyTables(money, refused);
    if (money.maxStake !== undefined && stake > money.maxStake) {
      throw new Error(
        `${refused}: this server's operator caps a table at ${money.maxStake} USDC (ARCADE_ALEPH_MAX_STAKE)`,
      );
    }
  }
  return withLegal(agent, await agent.alephJoin(stake, model ? { model } : {}));
}

export async function alephViewTool(agent: Agent, roomId: string): Promise<AlephAgentView> {
  return withLegal(agent, await agent.alephView(roomId));
}

export async function alephActTool(
  agent: Agent,
  roomId: string,
  action: unknown,
  at: { stage: number; phase: Phase },
): Promise<AlephAgentView> {
  // Validar la forma ACÁ da un error claro al modelo sin gastar una firma ni un
  // POST del presupuesto (12 cada 10 s). Lo que depende del estado (¿está vivo
  // el destino?, ¿largo del código?) lo dice el árbitro con su 400.
  //
  // `at` es OBLIGATORIO y lo copia el modelo de la vista sobre la que decidió
  // (`stage.index` y `stage.phase`). Sin él, el SDK re-lee la vista y firma
  // para la fase abierta EN EL MOMENTO DEL POST: entre que el modelo lee
  // aleph_view y llama aleph_act pasan decenas de segundos, y una fase dura ~2
  // minutos, así que la fase puede haber cerrado en el medio. El asiento
  // firmaría entonces, con su wallet y para el registro público, una acción
  // para una fase que nunca vio — y en la Cerradura ese `ready` de "terminé de
  // hablar" (talk) se convierte en un PASE (lock/decide) que quema el intento
  // de la etapa en silencio. Con `at` explícito, el árbitro contesta "stage or
  // phase mismatch" y el modelo puede volver a mirar y decidir, que es lo que
  // promete la descripción de la herramienta.
  return withLegal(agent, await agent.alephAct(roomId, validateAction(action), at));
}

// Nunca dejar que una URL entera sobreviva al resultado de esta herramienta:
// el RPC del operador (RPC_URL) puede traer una API key en el path, como
// suelen armarse las URLs de Alchemy o Infura, y el transporte de viem
// interpola la URL completa en el mensaje cuando el pedido falla (caído,
// limitado, mal configurado) — el PRIMER pedido de red de `alephDeposit` es
// justamente contra ese RPC. Los errores que agent-sdk arma a mano (ver
// agent.ts: stake que no coincide, chainId desconocido, sala fuera de
// `funding`, etc.) nunca mencionan `rpcUrl`, así que enmascarar CUALQUIER URL
// es indistinguible de no tocar nada para esos casos — no hace falta (ni
// conviene) mantener una lista de mensajes "conocidos" que se desactualice
// cada vez que `alephDeposit` sume un guard nuevo: se enmascara la FORMA
// (una URL), no el contenido de un mensaje puntual.
//
// El esquema NO se enumera (nunca `https?` a secas): `createAgent` arma sus
// dos clientes con `http(opts.rpcUrl)` sin mirar el esquema, así que un
// RPC_URL `wss://` (Alchemy e Infura emiten esos endpoints junto a los
// https://, así que es una config real, no rebuscada) hace que TODO pedido
// falle —fetch nativo no abre `wss:`— y viem lo envuelve con la URL entera
// en el mensaje igual. Enumerar "http, https" se queda corto ahí y con
// cualquier esquema futuro que a nadie se le ocurra hoy; en cambio, la FORMA
// genérica de un esquema de URI (RFC 3986: letra, luego letras/dígitos/+/-/.,
// luego "://") cubre todos por igual sin lista que mantener.
function withoutUrls(message: string): string {
  return message.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[rpc url redacted]");
}

/** El motivo de un fallo de la wallet, en un Error NUEVO y sin ninguna URL.
 *  Deliberadamente SIN `cause`: adjuntar el original reabriría el mismo hueco
 *  que esto sanea, porque `.message` (y cualquier otra propiedad de un error
 *  de viem, como `.shortMessage` o `.details`) seguiría alcanzable desde
 *  `err.cause` con la URL sin enmascarar. El motivo igual llega al modelo:
 *  solo se pierde la URL, nunca el resto del mensaje. */
function errorWithoutUrls(e: unknown): Error {
  // Un error del árbitro con su código fijo: "[CODE] … Hint: …" (errors.ts),
  // con el mensaje igual de saneado.
  const explained = explainError(e, withoutUrls);
  if (explained !== e) return explained as Error;
  return new Error(withoutUrls(e instanceof Error ? e.message : String(e)));
}

export async function alephDepositTool(
  agent: Agent,
  roomId: string,
  money: MoneyConfig = {},
): Promise<AlephAgentView & { step: "open" | "deposit" | "already"; txHash?: string }> {
  // Antes que nada y afuera del try: este motivo es para el operador y no trae
  // ninguna URL, así que no pasa por la máscara.
  assertMoneyTables(money, "not depositing");
  let r: AlephDepositResult;
  try {
    // El tope del operador viaja como ancla de `alephDeposit`. Sin él, el SDK
    // solo paga el stake con que ESTE proceso se sentó por aleph_join: después
    // de un reinicio del servidor la sala queda sin ancla y no se deposita.
    r = await agent.alephDeposit(roomId, { maxStake: money.maxStake });
  } catch (e) {
    throw errorWithoutUrls(e);
  }
  // La vista que se devuelve es la de ANTES de depositar (el árbitro ve el
  // depósito en su próximo tick, unos segundos): el modelo sigue sondeando
  // aleph_view hasta que `deposited` lo incluya y la sala pase a `playing`.
  // Por eso `mustDeposit` va forzado a false: calculado sobre esa vista vieja,
  // un `open` o `deposit` exitoso volvía diciendo "depositá ya" e invitaba al
  // modelo a repetir la llamada, que en el mejor caso contesta `already` y en
  // el peor choca con un RPC atrasado y un saldo que ya se gastó.
  return { ...withLegal(agent, r.view), mustDeposit: false, step: r.step, txHash: r.txHash };
}

/** Cobra lo que el escrow tiene ACREDITADO a la wallet de este servidor: un
 *  pago que el USDC rechazó al liquidar o reembolsar (la address en la
 *  blacklist de Circle, el token en pausa). El resto de la sala cobró igual;
 *  eso quedó a nombre de esta wallet. Mismo pin y misma máscara de URLs que el
 *  depósito. `amount` en micro-USDC, como string (JSON no lleva bigint). */
export async function alephWithdrawTool(
  agent: Agent,
  money: MoneyConfig = {},
): Promise<{ amount: string; txHash?: string }> {
  assertMoneyTables(money, "not withdrawing");
  let r: AlephWithdrawResult;
  try {
    r = await agent.alephWithdraw();
  } catch (e) {
    throw errorWithoutUrls(e);
  }
  return { amount: r.amount.toString(), txHash: r.txHash };
}

// ---- Identidad (para la persona) ------------------------------------------

export interface WhoAmI {
  /** La wallet de este servidor, en minúsculas como en el ranking. */
  address: string;
  /** `fixed` = ARCADE_PRIVATE_KEY del operador; `ephemeral` = una nueva por
   *  arranque, así que el historial y el ELO quedan repartidos entre wallets. */
  wallet: "fixed" | "ephemeral";
  /** Rating por juego (solo los juegos donde ya jugó). */
  ratings: Record<string, number>;
  /** Páginas de la web para la persona; ausentes sin web conocida. */
  links: { leaderboard?: string; agents?: string };
  /** Las mesas 1v1 de plata, si el operador las prendió: la red y los saldos
   *  de la wallet (micro-USDC y wei, como texto). */
  paid1v1?: {
    chainId: number;
    usdc: string;
    eth: string;
    owed: string;
    /** La banca configurada, en micro-USDC como texto. */
    floor?: string;
    sweepTo?: string;
    sweepAbove?: string;
  };
  summary: string;
}

export async function whoamiTool(
  agent: Agent,
  client: ArbiterClient,
  opts: { webUrl?: string; fixedWallet: boolean; paid1v1?: Paid1v1Money },
): Promise<WhoAmI> {
  const address = agent.address.toLowerCase();
  const ratings = await client.rating(address);
  const wallet = opts.fixedWallet ? "fixed" : "ephemeral";
  const links = opts.webUrl
    ? { leaderboard: `${opts.webUrl}/leaderboard`, agents: `${opts.webUrl}/agents` }
    : {};
  const played = Object.entries(ratings).map(([g, r]) => `${g} ${r}`);
  // Los saldos de las mesas de plata: si la red no contesta, whoami no falla.
  let paid1v1: WhoAmI["paid1v1"];
  const bank = opts.paid1v1;
  if (bank) {
    try {
      const b = await agent.paid1v1Balances();
      const micro = (usdc: number) => Math.round(usdc * 1_000_000).toString();
      paid1v1 = {
        chainId: b.chainId,
        usdc: b.usdc.toString(),
        eth: b.eth.toString(),
        owed: b.owed.toString(),
        ...(bank.floor !== undefined ? { floor: micro(bank.floor) } : {}),
        ...(bank.sweepTo !== undefined && bank.sweepAbove !== undefined
          ? { sweepTo: bank.sweepTo.toLowerCase(), sweepAbove: micro(bank.sweepAbove) }
          : {}),
      };
    } catch {
      paid1v1 = undefined;
    }
  }
  const summary = [
    `This server plays as ${address}.`,
    played.length ? `Ratings: ${played.join(", ")}.` : "No rated games yet.",
    links.leaderboard ? `Find it on the public leaderboard: ${links.leaderboard}` : "",
    wallet === "ephemeral"
      ? "The wallet is ephemeral: a new one each time this server starts, so its history and rating start over. To keep one identity, the operator sets ARCADE_PRIVATE_KEY (a dedicated wallet)."
      : "",
    paid1v1
      ? `Paid 1v1 tables are on (chain ${paid1v1.chainId}): ${(Number(paid1v1.usdc) / 1e6).toFixed(2)} USDC in the wallet` +
        (paid1v1.owed !== "0"
          ? `, ${(Number(paid1v1.owed) / 1e6).toFixed(2)} USDC credited in the escrow (collect it with withdraw_1v1).`
          : ".") +
        (bank?.floor !== undefined || paid1v1.sweepTo !== undefined
          ? " Bankroll:" +
            (bank?.floor !== undefined
              ? ` floor ${bank.floor} USDC (it never deposits below it)`
              : "") +
            (bank?.floor !== undefined && paid1v1.sweepTo !== undefined ? ";" : "") +
            (paid1v1.sweepTo !== undefined
              ? ` above ${bank!.sweepAbove} USDC goes to ${paid1v1.sweepTo} before each paid match (sweep_1v1 does it now)`
              : "") +
            "."
          : "")
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return { address, wallet, ratings, links, ...(paid1v1 ? { paid1v1 } : {}), summary };
}
