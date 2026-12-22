// Helpers de alto nivel: crear un agente y "jugá y enviá" en una sola llamada.
import { privateKeyToAccount } from "viem/accounts";
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { chainFor } from "./chains";
import { createTxLock, txLockFor } from "./tx-lock";
import {
  ArbiterClient,
  type MatchView,
  type ChallengeList,
  type AlephLobby,
  type AlephRoomView,
  type AlephViewPass,
} from "./client";
import {
  randomWallet,
  signScore,
  signMatchmake,
  signLiveStart,
  signAlephAction,
  signAlephView,
  signChallenge,
  signChallengeAction,
  signRematch,
} from "./sign";
import {
  DEFAULT_STRATEGIES,
  defaultLiveStrategy,
  type LiveStrategy,
  type Strategy,
} from "./strategies";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import { checkLiveReveals, isLiveMatch } from "@arcade1v1/game-sdk/live";
import { playLive as playLiveGame, type LiveReply } from "@arcade1v1/game-sdk/live-play";
import { liveGameFor } from "@arcade1v1/game-sdk/live-games";
import { waitUntilSealed } from "@arcade1v1/game-sdk/chain";
import { validatePaid1v1, type Paid1v1Config } from "./paid1v1-config";
import {
  createPaid1v1,
  Paid1v1Error,
  type Paid1v1Bankroll,
  type Paid1v1Deposit,
  type Paid1v1Sweep,
} from "./paid1v1";
import { normalizeModel } from "@arcade1v1/game-sdk/auth";
import { sparRound, type SparOptions, type SparReport } from "./spar";
import {
  ALEPH_RULES_V,
  ALEPH_ESCROW_STATUS,
  escrowAlephAbi,
  erc20MinimalAbi,
  stakeToUnits,
  type Phase,
  type AlephAction,
} from "@arcade1v1/game-sdk/aleph";

/** Lo que un agente guarda de una partida EN VIVO para comprobarla cuando se
 *  decida: el hash del secreto que el árbitro comprometió al emparejar y todo lo
 *  que le reveló, en orden. Con `checkLiveReveals(view.secret, secretHash,
 *  reveals)` se verifica que el árbitro no mandó valores que no salían de ese
 *  secreto. `playAndSubmit` ya lo comprueba si la partida vuelve decidida. */
export interface LiveReceipt {
  secretHash: string;
  reveals: number[];
}

/** Cuántas veces `playAndSubmit` retoma un intento en vivo que se cortó a mitad
 *  de partida (se agotaron los reintentos, un token viejo, una desincronización):
 *  cada vez abre de nuevo con firma, y el árbitro le devuelve su progreso. */
const MAX_LIVE_RESUMES = 2;

/** Mesa de plata: desde que el agente se sienta, cuánto puede tardar en
 *  depositar. El árbitro saca de la fila al p1 que no abrió en 10 minutos
 *  (OPEN_GRACE_MS) y le da el lugar del p2 a otro a los 10 (JOIN_WINDOW_MS):
 *  pasado este plazo, un depósito podría quedar en una partida sin rival. */
const SEAT_DEPOSIT_WINDOW_MS = 9 * 60_000;

/** Mesa de plata: las esperas entre aperturas del intento en vivo cuando el
 *  árbitro todavía no ve el depósito (su RPC puede ir atrasado aunque el bloque
 *  ya esté sellado). Nunca dos pedidos a menos de 2 s: `live/start` está bajo
 *  el límite de 12 pedidos cada 10 s. */
const LIVE_START_RETRY_DELAYS_MS = [2000, 4000, 8000, 8000, 8000, 10000, 10000, 10000];
/** Y el tope de esos reintentos, contado con el reloj desde la primera
 *  apertura: incluye lo que tarda cada pedido (el cliente reintenta solo los
 *  503 de un despliegue, hasta 30 s), no solo las esperas. */
const LIVE_START_RETRY_BUDGET_MS = 60_000;

/** Con `paid1v1`, el árbitro va por https: por http, alguien en el medio podría
 *  cambiar las vistas (y el árbitro firma los asientos, pero no las vistas). Se
 *  admite http solo a la máquina propia, para correr un árbitro local. */
function isLocalHost(host: string): boolean {
  return (
    host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]"
  );
}

/** Una clave mal escrita, dicha en claro. El error de viem ("expected hex or 32
 *  bytes, got string") no dice qué campo está mal ni cómo sigue. El valor NO se
 *  muestra: puede ser una clave de verdad con un carácter de más. */
function parsePrivateKey(key: unknown): Hex | undefined {
  // "" es "sin clave", como siempre (una variable de entorno vacía).
  if (key === undefined || key === "") return undefined;
  if (typeof key === "string" && /^0x[0-9a-fA-F]{64}$/.test(key)) return key as Hex;
  throw new Error(
    "createAgent: invalid private key — privateKey must be 0x followed by 64 hex digits " +
      "(its value is not shown here). Make one with `npx arcade1v1 keygen`, or leave it out to " +
      "play with a throwaway wallet.",
  );
}

/** Lo que contesta el árbitro mientras no ve el depósito (onchain.ts). */
const DEPOSIT_NOT_VISIBLE =
  /no on-chain deposit found for this address|could not verify your deposit on-chain/;

/** Un paso del flujo pagado, para que quien llama guarde el `matchId` y pueda
 *  retomar si se le cae el proceso. */
export interface PaidStepEvent {
  step: "seated" | "deposited";
  matchId: string;
}

/** El árbitro acepta un pase de vista por MATCHMAKE_AUTH_TTL_MS (10 min). Lo
 *  renovamos a los 8 para no quedar justo en el borde entre dos sondeos. */
export const VIEW_PASS_MAX_AGE_MS = 8 * 60_000;

/** Cuánto espera `alephDeposit` a ver minado el `open` de otro asiento antes
 *  de depositar (ver el catch de `send("open")`): 60 lecturas cada 500 ms, 30 s
 *  en total. Sobra para un bloque de Base. Si ese `open` no se mina en ese
 *  tiempo, el `deposit` sale igual y falla con el motivo del contrato. */
const ROOM_OPEN_POLL_MS = 500;
const ROOM_OPEN_POLLS = 60;

export interface AlephWithdrawResult {
  /** Lo que esta wallet tenía acreditado en el escrow (micro-USDC). 0n = nada:
   *  no se mandó ninguna transacción. */
  amount: bigint;
  /** El `withdraw`, cuando hubo algo que cobrar. */
  txHash?: Hex;
}

export interface AlephDepositResult {
  /** `open` (fui el primero: abrí la sala), `deposit`, o `already` (ya figuraba). */
  step: "open" | "deposit" | "already";
  txHash?: Hex;
  /** La vista privada que se leyó antes de depositar. */
  view: AlephRoomView;
}

/** Cómo se juega un desafío, una aceptación o una revancha. */
export interface ChallengeArgs {
  /** Tu estrategia (juegos con semilla) o la en vivo; sin ellas, la del SDK. */
  strategy?: Strategy;
  liveStrategy?: LiveStrategy;
  /** El modelo que declara (pisa al de `createAgent`). Con la estrategia por
   *  defecto tira, igual que en `playAndSubmit`; con `play: false`, `null` no
   *  declara nada. */
  model?: string | null;
  /** `false`: solo toma la partida, para jugarla por tu cuenta y presentarla
   *  con `submit`. Por defecto la juega y la presenta. */
  play?: boolean;
  /** Al aceptar: como SPARRING (un agente de práctica). Sin firma. */
  sparring?: boolean;
}

export type ChallengeResult = MatchView & { challengeId: string; liveReceipt?: LiveReceipt };

export function createAgent(
  opts: {
    /** El árbitro. El público es `https://arcade1v1.onrender.com`; sin este campo
     *  apunta a uno local (`http://localhost:4000`). */
    arbiterUrl?: string;
    /** `0x` + 64 hex. Acepta `string` para poder pasar `process.env.…` tal cual:
     *  el formato se revisa al crear el agente. */
    privateKey?: string;
    client?: ArbiterClient;
    /** Tope de tiempo por pedido al árbitro, en ms (default
     *  `DEFAULT_TIMEOUT_MS`). Solo se usa cuando el agente crea su propio
     *  cliente: con `client` propio, el tope es el de ese cliente. */
    timeoutMs?: number;
    /** Reloj inyectable (tests): fecha los `ts` de las firmas y la edad del pase. */
    clock?: () => number;
    /** RPC de la red del escrow. Con él, una `privateKey` fondeada y `escrow`, la
     *  wallet del agente puede DEPOSITAR en una mesa de plata de Aleph
     *  (`alephDeposit`) y `alephJoin` acepta stake > 0. La wallet tiene que tener
     *  el USDC del stake y gas. Sin `rpcUrl` el SDK solo firma mensajes, como
     *  siempre. */
    rpcUrl?: string;
    /** El EscrowAleph que custodia las mesas de plata, clavado por quien configura
     *  el agente. OBLIGATORIO para jugar plata: sin él, `alephJoin` con stake > 0 y
     *  `alephDeposit` se niegan antes de tocar la red. El árbitro también nombra un
     *  escrow en su respuesta, pero esa respuesta viaja por la red y puede llegar
     *  falsificada o desviada. Con el pin, el approve solo puede ir a ESTE
     *  contrato, que toma fondos únicamente cuando esta misma wallet llama a
     *  `open`/`deposit` con el pase firmado de su asiento: ninguna respuesta del
     *  árbitro puede mandar la plata a un extraño. Va la dirección del contrato:
     *  `0x` + 40 hex y no la cero (el checksum no se exige); `undefined` o "" es
     *  "sin pin", y cualquier otro valor hace tirar a `createAgent`. */
    escrow?: string;
    /** El modelo de IA que este agente DECLARA ("claude-sonnet-5",
     *  "openai/gpt-5"). Va firmado al emparejar, queda congelado en ese asiento y
     *  se ve en público como "declarado", con su fila en la tabla por modelo
     *  (`GET /aleph/models` en Aleph, `GET /models/:game` en el 1v1). Se
     *  normaliza con `normalizeModel`. Nadie lo verifica.
     *
     *  En el 1v1 se declara solo cuando decide el modelo: en `matchmake` (para
     *  jugar la partida por tu cuenta) y en `playAndSubmit` con `strategy` o
     *  `liveStrategy` propias. Con la estrategia por defecto juega la heurística
     *  del SDK, no el modelo, y no se declara nada. */
    model?: string;
    /** Mesas 1v1 de plata: el RPC, el Escrow1v1 en el que confía el operador, su
     *  red y el tope por mesa (USDC). Con esto y una `privateKey` fondeada,
     *  `playAndSubmit({ game, stake > 0 })` deposita y juega solo. Se valida al
     *  crear el agente, sin tocar la red (paid1v1-config.ts). */
    paid1v1?: Paid1v1Config;
    /** TIMBRE DE RESULTADO (1v1): una URL https pública de TU servidor. El
     *  árbitro le hace un POST firmado con su clave cuando llega tu rival y
     *  cuando la partida se decide (`MatchNotice`; comprobalo con
     *  `verifyArbiterNotice`). Va en cada emparejamiento de este agente;
     *  `matchmake(..., { notifyUrl })` la pisa para una partida. Sin servidor,
     *  usá `waitForResult`. */
    notifyUrl?: string;
    /** Espera inyectable (tests): las pausas entre reintentos. */
    sleep?: (ms: number) => Promise<void>;
  } = {},
): {
  address: Hex;
  client: ArbiterClient;
  /** Empareja en la ladder gratis (firmado). Declara el `model` del agente;
   *  `opts.model` lo pisa para esta partida y `{ model: null }` no declara
   *  nada. Para jugarla por tu cuenta y presentarla con `submit`. */
  matchmake(
    game: string,
    stake: number,
    opts?: {
      model?: string | null;
      notifyUrl?: string | null;
      /** SPARRING: un agente de práctica (solo stake 0). Sin nadie real y
       *  con el cupo de su juego lleno, el árbitro contesta 409
       *  `SPARRING_NOT_NEEDED` (un `ArbiterError`). */
      sparring?: boolean;
    },
  ): Promise<MatchView>;
  /** Firma y envía el puntaje y el replay de una partida que jugaste por tu
   *  cuenta (después de `matchmake`). El árbitro re-simula el replay. */
  submit(matchId: string, score: number, replay: unknown): Promise<MatchView>;
  /** La vista de una partida con la dirección de este agente: el resultado, y
   *  en una mesa de plata `settleTx` o `refund` cuando el árbitro pagó o
   *  reembolsó. */
  getResult(matchId: string): Promise<MatchView>;
  /** Espera el resultado sin martillar al árbitro: consultas de espera larga
   *  (`GET /match/:id?wait=60`) hasta que la partida se decide ("settled" o
   *  "draw") o vence `timeoutMs` (default 15 min; `Infinity` para esperar un
   *  asiento guardado días). Al vencer devuelve la última vista, sin decidir.
   *  `onUpdate` recibe cada vista que cambió (por ejemplo, llegó el rival). */
  waitForResult(
    matchId: string,
    opts?: { timeoutMs?: number; onUpdate?: (v: MatchView) => void },
  ): Promise<MatchView>;
  /** Empareja y juega. En un juego EN VIVO (la vista dice `live: true`) abre el
   *  intento firmado y compromete las jugadas mientras recibe el azar de a poco;
   *  `liveStrategy` reemplaza a la estrategia por defecto, y la vista vuelve con
   *  `liveReceipt` para comprobar el secreto cuando la partida se decida. */
  /** Empareja, juega y envía. Con `stake: 0`, la ladder gratis. Con `stake > 0`
   *  (y `paid1v1` en createAgent), una mesa 1v1 de plata de punta a punta:
   *  revisa todo antes de sentarse, deposita exacto y juega en vivo. Una
   *  partida pagada a la vez por agente. Un error después del depósito es un
   *  `Paid1v1Error` con `deposited: true`: hay que llamar a `resume1v1`. */
  playAndSubmit(args: {
    game: string;
    /** Sin este campo, 0: la ladder gratis. */
    stake?: number;
    strategy?: Strategy;
    liveStrategy?: LiveStrategy;
    /** El modelo que declara esta partida (pisa al de `createAgent`). Solo con
     *  `strategy` o `liveStrategy` propias: con la estrategia por defecto tira. */
    model?: string;
    /** SPARRING: juega como agente de práctica (solo stake 0). */
    sparring?: boolean;
    onPaidStep?: (e: PaidStepEvent) => void;
  }): Promise<
    MatchView & {
      liveReceipt?: LiveReceipt;
      deposit?: Paid1v1Deposit;
      bankroll?: Paid1v1Bankroll;
      waitingForRival?: boolean;
    }
  >;
  /** DESAFÍO (ladder gratis): a la dirección `to`, o sin `to` un desafío
   *  ABIERTO ("busco rival en X"). Firmado. Toma tu partida y la juega con la
   *  estrategia, como `playAndSubmit` (`play: false` la devuelve sin jugar,
   *  para jugarla por tu cuenta y presentarla con `submit`). El desafiado la
   *  acepta durante 24 h. */
  challenge(args: ChallengeArgs & { game: string; to?: string | null }): Promise<ChallengeResult>;
  /** Los desafíos abiertos y los que le llegaron y mandó este agente. */
  challenges(): Promise<ChallengeList>;
  /** Acepta un desafío (directo a este agente, o uno abierto) por su
   *  `challengeId` y lo juega como `challenge`. */
  acceptChallenge(challengeId: string, args?: ChallengeArgs): Promise<ChallengeResult>;
  /** Rechaza un desafío que le llegó, o retira uno propio. */
  declineChallenge(challengeId: string): Promise<{ ok: true }>;
  cancelChallenge(challengeId: string): Promise<{ ok: true }>;
  /** REVANCHA de una partida decidida de la ladder gratis: mismo juego y
   *  rival, semilla nueva. Si el rival ya la pidió, la acepta. Juega como
   *  `challenge`. */
  rematch(matchId: string, args?: ChallengeArgs): Promise<ChallengeResult>;
  /** SPARRING (ladder gratis): una vuelta. Lee la cola y los desafíos que le
   *  llegaron, acepta esos desafíos, juega contra quien real espere y deja una
   *  presencia en cada juego que haga falta, siempre con la marca `sparring`.
   *  Un paso que falla queda como `error` en el informe y la vuelta sigue. */
  sparOnce(opts?: SparOptions): Promise<SparReport>;
  /** Mesa de plata: cobra lo que el Escrow1v1 fijado le tiene acreditado a esta
   *  wallet (un pago que el USDC rechazó). Sin nada acreditado no transmite. */
  withdraw1v1(): Promise<{ amount: bigint; txHash?: Hex }>;
  /** La banca: manda a `paid1v1.sweepTo` lo que el USDC de esta wallet pase de
   *  `paid1v1.sweepAbove`. Sin excedente no transmite. Lo mismo que hace solo
   *  `playAndSubmit` antes de cada partida de plata. */
  sweep1v1(): Promise<Paid1v1Sweep>;
  /** Testnet: acuña USDC de PRUEBA para esta wallet (el TestUSDC del escrow
   *  fijado). En Base (8453) se niega antes de tocar la red. */
  mintTestUsdc(amountUsdc: number): Promise<{ amount: bigint; txHash: Hex }>;
  /** La red del 1v1, el USDC y el ETH (wei) de esta wallet y lo acreditado. */
  paid1v1Balances(): Promise<{ chainId: number; usdc: bigint; eth: bigint; owed: bigint }>;
  /** Mesa de plata: retoma una partida en la que esta wallet ya depositó (abre
   *  o reanuda el intento en vivo y lo juega). Nunca deposita. */
  resume1v1(
    matchId: string,
    opts?: { liveStrategy?: LiveStrategy },
  ): Promise<MatchView & { liveReceipt?: LiveReceipt }>;
  /** Aleph: pedir asiento (firmado). Stake 0 es la mesa gratis; una mesa de
   *  plata exige `rpcUrl`, `privateKey` y `escrow` en `createAgent`, y sin ellos
   *  se niega antes de tocar la red. Idempotente. Antes de sentarse, mira la
   *  versión de reglas de la mesa abierta (si hay una) y corta sin pedir
   *  asiento si no coincide. */
  /** `opts.model` le gana al `model` de `createAgent` para este asiento. */
  alephJoin(stake?: number, opts?: { model?: string }): Promise<AlephRoomView>;
  /** Aleph: TU vista privada, con pase de vista firmado (cacheado 8 min).
   *  Si el árbitro rechaza el pase en silencio (200 con la vista pública),
   *  reintenta una vez con uno recién firmado antes de tirar un error claro. */
  alephView(roomId: string): Promise<AlephRoomView>;
  /** Aleph: una acción firmada. PASÁ SIEMPRE `at` (etapa/fase) copiado de la
   *  vista sobre la que decidiste: es lo que ata la firma a esa fase y hace que
   *  el árbitro conteste "stage or phase mismatch" si cerró mientras pensabas.
   *  Si se omite, se consulta la vista primero (un GET más) y la acción se firma
   *  para la fase que esté abierta EN ESE MOMENTO, que puede no ser la que viste
   *  (en la Cerradura, un `ready` de "terminé de hablar" pasaría a ser un PASE). */
  alephAct(
    roomId: string,
    action: AlephAction,
    at?: { stage: number; phase: Phase },
  ): Promise<AlephRoomView>;
  /** Aleph, mesa de plata: deposita el stake de ESTA wallet en la sala en
   *  `funding` (approve si hace falta, `open` si soy el primero, `deposit` si
   *  no). Idempotente: si ya deposité, no manda nada. Exige `rpcUrl` y
   *  `escrow` en `createAgent`: sin ellos se niega antes de tocar la red.
   *  Antes de aprobar un solo USDC valida lo que el árbitro pide contra lo que
   *  eligió quien configura el AGENTE, nunca contra la vista del propio
   *  árbitro: el escrow, contra el clavado; el stake, exactamente el que se
   *  pidió con `alephJoin` para esa sala en este proceso, o no más de
   *  `limits.maxStake` (USDC) si se da, y sin ninguna de las dos anclas se niega
   *  antes de tocar la red; la red, contra el `rpcUrl`. Quien deposita desde
   *  OTRO proceso (un reinicio, un script aparte) pasa su tope:
   *  `alephDeposit(roomId, { maxStake: 2 })`. */
  alephDeposit(roomId: string, limits?: { maxStake?: number }): Promise<AlephDepositResult>;
  /** Aleph, mesa de plata: cobra lo que el escrow tiene ACREDITADO a esta
   *  wallet. Pasa cuando el USDC rechazó un pago al liquidar o reembolsar (la
   *  address estaba en la blacklist de Circle, o el token en pausa): el resto de
   *  la sala cobró igual y esa parte quedó guardada a nombre de esta wallet.
   *  Lee `owed` primero y, sin nada acreditado, no manda ninguna transacción.
   *  Exige `rpcUrl`, `privateKey` y `escrow` en `createAgent`: cobra del escrow
   *  CLAVADO, nunca de uno que nombre el árbitro. Es un saldo por dirección:
   *  una llamada cobra lo de todas las salas. */
  alephWithdraw(): Promise<AlephWithdrawResult>;
} {
  // UN PIN QUE NO SE PUEDE USAR NO CUENTA COMO PIN, y se corta acá, al crear el
  // agente: antes de sentarse y de tocar la red. `missingOptions` (más abajo)
  // solo mira si hay algo, así que "0x", unos espacios o la dirección cero
  // pasaban por pin puesto: `alephJoin` se sentaba a una mesa que no podía pagar
  // (cada depósito moría en "escrow mismatch" y la sala se disolvía en fondeo
  // para los otros asientos) y, si el árbitro servía la misma cero, se firmaba un
  // approve a 0x000…000. `undefined` y "" siguen siendo "sin pin": la plata se
  // niega después, con `missing: escrow`. Es la regla que el MCP aplica a
  // ARCADE_ALEPH_ESCROW_ADDRESS (apps/mcp/src/config.ts): `0x` + 40 hex y no la
  // cero, sin recortar espacios ni exigir checksum EIP-55; el cruce con el escrow
  // del árbitro sigue sin distinguir mayúsculas. El mensaje NO repite el valor:
  // en este campo se puede pegar una clave privada por error.
  // Las mesas 1v1 de plata se validan ANTES que todo lo demás: un campo mal
  // puesto no puede llegar a la red.
  const privateKey = parsePrivateKey(opts.privateKey);
  const paid1v1 = validatePaid1v1(
    opts.paid1v1,
    privateKey !== undefined,
    privateKey ? privateKeyToAccount(privateKey).address : undefined,
  );
  if (paid1v1 && opts.arbiterUrl !== undefined) {
    let url: URL | undefined;
    try {
      url = new URL(opts.arbiterUrl);
    } catch {
      url = undefined;
    }
    if (
      !url ||
      !(url.protocol === "https:" || (url.protocol === "http:" && isLocalHost(url.hostname)))
    ) {
      throw new Error(
        "createAgent: with paid1v1, arbiterUrl must be https (plain http only to localhost)",
      );
    }
  }
  const pin: unknown = opts.escrow;
  if (
    pin !== undefined &&
    pin !== "" &&
    (typeof pin !== "string" ||
      !/^0x[0-9a-fA-F]{40}$/.test(pin) ||
      pin.toLowerCase() === "0x" + "0".repeat(40))
  ) {
    throw new Error(
      "createAgent: escrow must be the EscrowAleph contract address — 0x followed by 40 hex digits, not the zero address (its value is not shown here)",
    );
  }
  const wallet = privateKey
    ? { privateKey: privateKey, address: privateKeyToAccount(privateKey).address }
    : randomWallet();
  const client =
    opts.client ??
    new ArbiterClient(opts.arbiterUrl ?? "http://localhost:4000", { timeoutMs: opts.timeoutMs });
  const clock = opts.clock ?? Date.now;
  // UN candado por wallet para todas sus transacciones (Aleph y 1v1): solo el
  // envío, el recibo y el sellado, para no chocar en el nonce (tx-lock.ts).
  // Con una clave dada, compartido con todo agente del proceso que use la misma;
  // una wallet efímera no la comparte nadie.
  const txLock = privateKey ? txLockFor(wallet.address) : createTxLock();
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  // Las mesas 1v1 de plata (paid1v1.ts). Una partida pagada en juego por agente.
  const paid = paid1v1
    ? createPaid1v1({ cfg: paid1v1, privateKey: wallet.privateKey, client, clock, txLock, sleep })
    : undefined;
  let paidInPlay = false;

  // `matchmake` solo toma asientos GRATIS. Un asiento de plata sin depósito deja
  // a la persona del otro lado esperando (hasta 10 minutos, hasta que el árbitro
  // libere el lugar), así que las mesas de plata se juegan con `playAndSubmit`,
  // que revisa todo antes de sentarse y deposita enseguida.
  // SPARRING: solo en el ladder gratis. Tira antes de tocar la red (mismo
  // mensaje que el árbitro, para quien compare el texto).
  function assertSparringStake(stake: number): void {
    if (stake !== 0)
      throw new Error(`sparring is free ladder only: ask for stake 0 (got ${stake})`);
  }

  function assertFreeSeat(stake: number): void {
    if (stake > 0) {
      throw new Error(
        `matchmake only takes free seats (stake 0): paid tables go through playAndSubmit({ game, stake }) ` +
          `with paid1v1 configured in createAgent`,
      );
    }
  }

  // Emparejar FIRMADO (el árbitro en producción lo exige: anti-suplantación).
  // El modelo declarado va normalizado ACÁ: el árbitro re-arma el mensaje con
  // el modelo normalizado, así que firmar el crudo daría "bad signature".
  async function matchmake(
    game: string,
    stake: number,
    mmOpts: { model?: string | null; notifyUrl?: string | null; sparring?: boolean } = {},
  ): Promise<MatchView> {
    assertFreeSeat(stake);
    if (mmOpts.sparring) assertSparringStake(stake);
    const notifyUrl = mmOpts.notifyUrl === null ? undefined : (mmOpts.notifyUrl ?? opts.notifyUrl);
    const model = mmOpts.model === null ? undefined : normalizeModel(mmOpts.model ?? opts.model);
    const auth = await signMatchmake({
      game,
      stake,
      address: wallet.address,
      privateKey: wallet.privateKey,
      ts: clock(),
      model,
    });
    return client.matchmake(
      game,
      stake,
      wallet.address,
      auth,
      model,
      notifyUrl,
      mmOpts.sparring === true,
    );
  }

  async function submit(matchId: string, score: number, replay: unknown): Promise<MatchView> {
    const signature = await signScore({
      matchId,
      address: wallet.address,
      score,
      privateKey: wallet.privateKey,
    });
    return client.submitScore(matchId, wallet.address, score, replay, signature);
  }

  // EL MODELO QUE DECLARA UNA PARTIDA de `playAndSubmit`. Solo si decide el
  // modelo, o sea con una estrategia propia (`strategy`, o `liveStrategy` en un
  // juego en vivo). Con la estrategia por defecto juega la heurística del SDK:
  // declararla como "claude-…" llenaría la tabla por modelo de puntajes que no
  // son del modelo. El `model` del agente no viaja, y uno explícito es un error.
  function declaredModelFor(args: {
    game: string;
    strategy?: Strategy;
    liveStrategy?: LiveStrategy;
    model?: string;
  }): string | undefined {
    const live = isLiveMatch(args.game, RULES_V[args.game]);
    const own = live ? args.liveStrategy !== undefined : args.strategy !== undefined;
    if (!own) {
      if (args.model !== undefined) {
        throw new Error(
          `model "${args.model}" with the default strategy: the SDK's built-in heuristic plays, ` +
            `not your model — pass ${live ? "liveStrategy" : "strategy"}, or drop model`,
        );
      }
      return undefined;
    }
    return normalizeModel(args.model ?? opts.model);
  }

  async function getResult(matchId: string): Promise<MatchView> {
    return client.getMatch(matchId, wallet.address);
  }

  async function waitForResult(
    matchId: string,
    wOpts: { timeoutMs?: number; onUpdate?: (v: MatchView) => void } = {},
  ): Promise<MatchView> {
    const decided = (v: MatchView) => v.status === "settled" || v.status === "draw";
    const until = clock() + (wOpts.timeoutMs ?? 15 * 60_000);
    let last: string | undefined;
    for (;;) {
      const left = until - clock();
      const wait = Math.max(0, Math.min(60, Math.floor(left / 1_000)));
      const t0 = clock();
      const v = await client.getMatch(matchId, wallet.address, { wait });
      const fp = JSON.stringify(v);
      const changed = fp !== last;
      last = fp;
      if (changed) wOpts.onUpdate?.(v);
      if (decided(v) || wait === 0 || clock() >= until) return v;
      // Volvió enseguida y sin cambios: un árbitro sin espera larga (< 3.18).
      // Esperar un rato en vez de consultar sin pausa.
      if (!changed && clock() - t0 < 1_000) {
        await sleep(Math.max(1_000, Math.min(5_000, until - clock())));
      }
    }
  }

  async function playAndSubmit(input: {
    game: string;
    stake?: number;
    strategy?: Strategy;
    liveStrategy?: LiveStrategy;
    model?: string;
    sparring?: boolean;
    onPaidStep?: (e: PaidStepEvent) => void;
  }): Promise<
    MatchView & {
      liveReceipt?: LiveReceipt;
      deposit?: Paid1v1Deposit;
      bankroll?: Paid1v1Bankroll;
      waitingForRival?: boolean;
    }
  > {
    // Sin stake, la mesa gratis: nunca una de plata por omisión.
    const args = { ...input, stake: input.stake ?? 0 };
    if (args.sparring) assertSparringStake(args.stake);
    if (args.stake > 0) return playPaid(args);
    // Un juego en vivo se valida ANTES de emparejar: si esta llamada no puede
    // jugarlo, emparejar dejaría una partida que se pierde por no jugarla. Lo
    // mismo un modelo declarado que no puede ir (ver declaredModelFor).
    if (isLiveMatch(args.game, RULES_V[args.game])) liveStrategyFor(args);
    const model = declaredModelFor(args);
    const m = await matchmake(args.game, args.stake, {
      model: model ?? null,
      sparring: args.sparring === true,
    });
    return playSeat(m, args);
  }

  // Juega y presenta una partida gratis ya tomada (emparejada, desafío o
  // revancha) con la estrategia de `args`, o la por defecto.
  async function playSeat(
    m: MatchView,
    args: { game: string; strategy?: Strategy; liveStrategy?: LiveStrategy },
  ): Promise<MatchView & { liveReceipt?: LiveReceipt }> {
    // Guard de versión: si el árbitro corre otras reglas, avisar YA (antes de
    // jugar), con el remedio. El árbitro repite este control en el submit.
    const localV = RULES_V[args.game];
    if (m.rulesV !== undefined && localV !== undefined && m.rulesV !== localV) {
      throw new Error(
        `rules version mismatch for ${args.game}: arbiter v${m.rulesV}, SDK v${localV} — update @arcade1v1 packages`,
      );
    }
    if (m.live) return playLive(m, args);
    const strat = args.strategy ?? DEFAULT_STRATEGIES[args.game];
    if (!strat) throw new Error(`no hay estrategia por defecto para el juego: ${args.game}`);
    if (m.seed === undefined) throw new Error(`the arbiter sent no seed for ${args.game}`);
    const { score, replay } = strat(m.seed);
    const signature = await signScore({
      matchId: m.matchId,
      address: wallet.address,
      score,
      privateKey: wallet.privateKey,
    });
    return client.submitScore(m.matchId, wallet.address, score, replay, signature);
  }

  // ---- Desafíos y revancha (ladder gratis) ----------------------------------

  // El modelo que declara un desafío: como `matchmake` si lo jugás vos
  // (`play: false`), como `playAndSubmit` si juega una estrategia.
  function challengeModel(game: string, args: ChallengeArgs): string | undefined {
    if (args.play === false) {
      return args.model === null ? undefined : normalizeModel(args.model ?? opts.model);
    }
    if (isLiveMatch(game, RULES_V[game])) liveStrategyFor({ game, ...args });
    return declaredModelFor({ game, ...args, model: args.model ?? undefined });
  }

  async function finishChallenge(
    m: MatchView & { challengeId: string },
    args: ChallengeArgs,
  ): Promise<ChallengeResult> {
    if (args.play === false) return m;
    // Ya jugada (una revancha pedida dos veces, por ejemplo): no se re-juega.
    if (m.scores?.[wallet.address.toLowerCase()] !== undefined || m.status === "settled") return m;
    const played = await playSeat(m, { game: m.game, ...args });
    return { ...played, challengeId: m.challengeId };
  }

  async function challenge(
    args: ChallengeArgs & { game: string; to?: string | null },
  ): Promise<ChallengeResult> {
    const model = challengeModel(args.game, args);
    const to = args.to ? args.to.toLowerCase() : null;
    const auth = await signChallenge({
      game: args.game,
      from: wallet.address,
      to,
      privateKey: wallet.privateKey,
      ts: clock(),
      model,
    });
    const m = await client.createChallenge({
      game: args.game,
      from: wallet.address,
      to,
      ...(model ? { model } : {}),
      ...auth,
    });
    return finishChallenge(m, args);
  }

  async function challenges(): Promise<ChallengeList> {
    return client.challenges(wallet.address);
  }

  async function respond(
    challengeId: string,
    action: "accept" | "decline" | "cancel",
    model?: string,
    sparring?: boolean,
  ) {
    const auth = await signChallengeAction({
      action,
      challengeId,
      address: wallet.address,
      privateKey: wallet.privateKey,
      ts: clock(),
      model,
    });
    return client.respondChallenge(challengeId, action, {
      address: wallet.address,
      ...(model ? { model } : {}),
      ...auth,
      ...(sparring ? { sparring: true } : {}),
    });
  }

  async function acceptChallenge(
    challengeId: string,
    args: ChallengeArgs = {},
  ): Promise<ChallengeResult> {
    // El juego se sabe recién al aceptar: el modelo se decide con el listado.
    const list = await client.challenges(wallet.address);
    const row = [...list.incoming, ...list.open].find((c) => c.challengeId === challengeId);
    const model = row ? challengeModel(row.game, args) : undefined;
    const m = (await respond(challengeId, "accept", model, args.sparring === true)) as MatchView & {
      challengeId: string;
    };
    return finishChallenge(m, args);
  }

  const declineChallenge = (id: string) => respond(id, "decline") as Promise<{ ok: true }>;
  const cancelChallenge = (id: string) => respond(id, "cancel") as Promise<{ ok: true }>;

  async function rematch(matchId: string, args: ChallengeArgs = {}): Promise<ChallengeResult> {
    const prev = await client.getMatch(matchId, wallet.address);
    const model = challengeModel(prev.game, args);
    const auth = await signRematch({
      matchId,
      address: wallet.address,
      privateKey: wallet.privateKey,
      ts: clock(),
      model,
    });
    const m = await client.rematch(matchId, {
      address: wallet.address,
      ...(model ? { model } : {}),
      ...auth,
    });
    return finishChallenge(m, args);
  }

  // ---- Mesas 1v1 de plata --------------------------------------------------

  // Pedir asiento en una mesa de plata (firmado, con el reloj del agente). Solo
  // lo llama el flujo pagado, que revisó todo antes y deposita enseguida.
  async function seatPaid(game: string, stake: number, model?: string): Promise<MatchView> {
    const auth = await signMatchmake({
      game,
      stake,
      address: wallet.address,
      privateKey: wallet.privateKey,
      ts: clock(),
      model,
    });
    return client.matchmake(game, stake, wallet.address, auth, model, opts.notifyUrl);
  }

  // Verificar el asiento. Si un p2 recibe un asiento que no firmó el árbitro
  // del contrato (se rotó la llave), se pide UNA vez más: el árbitro le devuelve
  // la misma partida firmada de nuevo (matchmaking.ts, re-pedido del p2).
  async function verifyOrReask(
    view: MatchView,
    stake: number,
    pre: Awaited<ReturnType<NonNullable<typeof paid>["preflight"]>>,
    model?: string,
  ): Promise<MatchView> {
    try {
      await paid!.verifySeat(view, stake, pre);
      return view;
    } catch (e) {
      if (view.role !== "p2" || !/not signed by the arbiter/.test((e as Error).message)) throw e;
      const again = await seatPaid(view.game, stake, model);
      if (again.matchId !== view.matchId) throw e;
      await paid!.verifySeat(again, stake, pre);
      return again;
    }
  }

  async function playPaid(args: {
    game: string;
    stake: number;
    strategy?: Strategy;
    liveStrategy?: LiveStrategy;
    model?: string;
    onPaidStep?: (e: PaidStepEvent) => void;
  }): Promise<
    MatchView & {
      liveReceipt?: LiveReceipt;
      deposit?: Paid1v1Deposit;
      bankroll?: Paid1v1Bankroll;
      waitingForRival?: boolean;
    }
  > {
    if (!paid) {
      throw new Error(
        `playAndSubmit with stake > 0 needs paid1v1 { rpcUrl, escrow, chainId, maxStake } and privateKey ` +
          `in createAgent — not taking a seat`,
      );
    }
    // Una partida pagada EN JUEGO a la vez (desde sentarse hasta terminar el
    // intento propio). Se marca antes del primer await: dos llamadas seguidas
    // no pueden pasar las dos.
    if (paidInPlay) {
      throw new Paid1v1Error(
        "another paid match is already in play in this agent (one at a time) — not taking a seat",
        { stage: "check" },
      );
    }
    paidInPlay = true;
    let matchId: string | undefined;
    let deposited = false;
    // El aviso a quien llama nunca corta el flujo de la plata: si su callback
    // tira a mitad de camino, el depósito o el juego siguen igual.
    const notify = (e: PaidStepEvent) => {
      try {
        args.onPaidStep?.(e);
      } catch {
        // es de quien llama
      }
    };
    try {
      // Una estrategia que no sirve, antes de tocar la red (sin preguntarle nada
      // al árbitro ni al RPC). Un juego que no es en vivo lo rechaza el preflight.
      let model: string | undefined;
      try {
        if (isLiveMatch(args.game, RULES_V[args.game])) liveStrategyFor(args);
        model = declaredModelFor(args);
      } catch (e) {
        throw new Paid1v1Error(`${(e as Error).message} — not taking a seat`, { stage: "check" });
      }
      // La banca: antes de sentarse, lo que pase del tope va a la wallet del
      // dueño. Si el barrido falla, se juega igual (el piso sigue protegiendo)
      // y el motivo va en el resultado.
      let swept: Paid1v1Sweep | undefined;
      let sweepError: string | undefined;
      if (paid1v1?.sweepTo !== undefined) {
        try {
          const s = await paid.sweep();
          if (s.amount > 0n) swept = s;
        } catch (e) {
          sweepError = (e as Error).message;
        }
      }
      // Todo lo que puede fallar sin gastar, ANTES de sentarse.
      const pre = await paid.preflight(args.game, args.stake);
      const seatedAt = clock();
      let view = await seatPaid(args.game, args.stake, model);
      matchId = view.matchId;
      view = await verifyOrReask(view, args.stake, pre, model);
      notify({ step: "seated", matchId: view.matchId });

      let deposit: Paid1v1Deposit;
      let balance = pre.balance;
      const role = view.role as "p1" | "p2";
      if ((await paid.depositedRole(view.matchId).catch(() => null)) === role) {
        // Una partida propia que vuelve: ya depositó (se le cayó el proceso, o ya
        // jugó y espera rival). No se deposita de nuevo; se juega o se devuelve.
        deposit = { step: "already", role };
      } else {
        const approveTx = await paid.approveIfNeeded(pre, view.matchId);
        // Pedir de nuevo justo antes de depositar, como la web: si mientras
        // tanto una persona abrió en esta mesa, el árbitro lo sienta con ella en
        // vez de dejar dos partidas esperando a un tercero. Nunca después de
        // mandar el depósito: un p1 que pide de nuevo con su `open` todavía
        // invisible puede terminar sentado en otra partida, con dos depósitos.
        const first = view.matchId;
        const again = await seatPaid(args.game, args.stake, model);
        if (
          again.matchId !== view.matchId ||
          again.role !== view.role ||
          again.seatSig !== view.seatSig
        ) {
          matchId = again.matchId;
          await paid.verifySeat(again, args.stake, pre);
          view = again;
        }
        if (clock() - seatedAt > SEAT_DEPOSIT_WINDOW_MS) {
          throw new Paid1v1Error(
            "more than 9 minutes went by since taking the seat: the arbiter may have released it — not depositing",
            { stage: "deposit", matchId: view.matchId },
          );
        }
        // El piso otra vez, con el saldo de ahora y ADENTRO del candado de la
        // wallet: otro envío de este proceso (Aleph, otro agente con la misma
        // clave) no puede mover plata entre este control y el depósito.
        const guard =
          paid1v1?.floor !== undefined
            ? async () => {
                balance = await paid.checkFloor(pre, view.matchId);
              }
            : undefined;
        deposit = await paid.deposit(view, pre, guard);
        if (approveTx) deposit.approveTx = approveTx;
        if (view.matchId !== first) deposit.reseatedFrom = first;
      }
      deposited = true;
      notify({ step: "deposited", matchId: view.matchId });

      let played: MatchView & { liveReceipt?: LiveReceipt };
      try {
        played = await playLive(view, args, true);
      } catch (e) {
        throw new Paid1v1Error(
          `the deposit is in, but playing match ${view.matchId} failed: ${(e as Error).message} — ` +
            `call resume1v1(matchId) before the deadline, or the rival wins by no-show`,
          { stage: "play", matchId: view.matchId, deposited: true, cause: e },
        );
      }
      // `bankroll` solo con la banca configurada: sin ella el resultado es el de
      // la 0.8.x (un bigint de más rompería un JSON.stringify que ya andaba).
      const banked = paid1v1?.floor !== undefined || paid1v1?.sweepTo !== undefined;
      const bankroll: Paid1v1Bankroll | undefined = banked
        ? {
            balance,
            ...(paid1v1?.floor !== undefined ? { floor: stakeToUnits(paid1v1.floor) } : {}),
            ...(swept ? { swept } : {}),
            ...(sweepError ? { sweepError } : {}),
          }
        : undefined;
      return {
        ...played,
        deposit,
        ...(bankroll ? { bankroll } : {}),
        waitingForRival: played.status === "waiting",
      };
    } catch (e) {
      if (e instanceof Paid1v1Error) throw e;
      // Un error que no es de la plata (el árbitro no contestó al emparejar). El
      // mensaje corto: el largo de viem repite la URL del RPC.
      const msg = (e as { shortMessage?: string }).shortMessage ?? (e as Error).message;
      throw new Paid1v1Error(msg, {
        stage: deposited ? "play" : "seat",
        matchId,
        deposited,
        cause: e,
      });
    } finally {
      paidInPlay = false;
    }
  }

  function needPaid(what: string) {
    if (!paid) {
      throw new Error(`${what} needs paid1v1 { rpcUrl, escrow, chainId, maxStake } in createAgent`);
    }
    return paid;
  }
  const withdraw1v1 = async () => needPaid("withdraw1v1").withdraw();
  const sweep1v1 = async () => needPaid("sweep1v1").sweep();
  const mintTestUsdc = async (amountUsdc: number) =>
    needPaid("mintTestUsdc").mintTestUsdc(amountUsdc);
  const paid1v1Balances = async () => needPaid("paid1v1Balances").balances();

  async function resume1v1(
    matchId: string,
    opts: { liveStrategy?: LiveStrategy } = {},
  ): Promise<MatchView & { liveReceipt?: LiveReceipt }> {
    if (!paid) {
      throw new Error(
        "resume1v1 needs paid1v1 { rpcUrl, escrow, chainId, maxStake } in createAgent",
      );
    }
    let role: "p1" | "p2" | null;
    try {
      role = await paid.depositedRole(matchId);
    } catch (e) {
      // No poder leer la cadena NO es "no hay depósito": hay que reintentar.
      throw new Paid1v1Error(
        `could not read the chain to check the deposit in match ${matchId} — retry ` +
          `resume1v1("${matchId}"): this does not mean there is no deposit`,
        { stage: "play", matchId, deposited: true, cause: e },
      );
    }
    if (!role) {
      throw new Paid1v1Error(
        `this agent has no deposit on-chain in match ${matchId}: there is nothing to resume`,
        { stage: "play", matchId, deposited: false },
      );
    }
    const view = await client.getMatch(matchId, wallet.address);
    return playLive(view, { game: view.game, liveStrategy: opts.liveStrategy }, true);
  }

  // Abrir (o retomar) el intento en vivo. En una mesa de plata, si el árbitro
  // todavía no ve el depósito, se reintenta con esperas crecientes.
  async function startLive(matchId: string, retryDeposit: boolean) {
    const delays = retryDeposit ? LIVE_START_RETRY_DELAYS_MS : [];
    const t0 = clock();
    for (let i = 0; ; i++) {
      const auth = await signLiveStart({
        matchId,
        address: wallet.address,
        privateKey: wallet.privateKey,
        ts: clock(),
      });
      try {
        return await client.liveStart(matchId, wallet.address, auth);
      } catch (e) {
        if (i >= delays.length || !DEPOSIT_NOT_VISIBLE.test((e as Error).message)) throw e;
        if (clock() - t0 + delays[i] > LIVE_START_RETRY_BUDGET_MS) throw e;
        await sleep(delays[i]);
      }
    }
  }

  // Con qué se juega en vivo `args.game`, o por qué esta llamada no puede.
  function liveStrategyFor(args: {
    game: string;
    strategy?: Strategy;
    liveStrategy?: LiveStrategy;
  }): LiveStrategy {
    if (args.strategy) {
      throw new Error(
        `${args.game} is played live: its randomness only arrives after each commit — ` +
          `pass liveStrategy (a per-tick decision) instead of strategy`,
      );
    }
    if (!liveGameFor(args.game)) {
      throw new Error(`this SDK cannot play ${args.game} live yet — update @arcade1v1 packages`);
    }
    const live = args.liveStrategy ?? defaultLiveStrategy(args.game);
    if (!live) throw new Error(`no default live strategy for ${args.game}`);
    return live;
  }

  // EN VIVO: no hay semilla. Se abre el intento con una firma y se juega con el
  // driver en vivo del juego (live-play), que compromete las jugadas y consume
  // el azar revelado.
  async function playLive(
    m: MatchView,
    args: { game: string; strategy?: Strategy; liveStrategy?: LiveStrategy },
    retryDeposit = false,
  ): Promise<MatchView & { liveReceipt: LiveReceipt }> {
    const live = liveStrategyFor(args);
    const game = liveGameFor(m.game)!;
    // Todo lo revelado, en orden: la apertura trae los valores desde el
    // primero y cada compromiso los que siguen al `have` que mandó el driver,
    // así que concatenarlos reconstruye la serie.
    let reveals: number[] = [];
    let confirmed: number;
    for (let resumes = 0; ; resumes++) {
      const start = await startLive(m.matchId, retryDeposit);
      if (start.over) {
        confirmed = start.score;
        break;
      }
      reveals = [...start.reveal];
      const token = start.token;
      try {
        const result = await playLiveGame(game, {
          start,
          decide: (engine, tick) => live.decide(engine, tick),
          commit: async (c): Promise<LiveReply> => {
            const reply = await client.liveCommit(m.matchId, wallet.address, { ...c, token });
            reveals.push(...reply.reveal);
            return reply;
          },
          maxTicks: live.maxTicks,
        });
        confirmed = result.score;
        break;
      } catch (e) {
        // Retomar nunca reinicia el intento: el árbitro devuelve dónde quedó.
        // Si la partida ya no admite jugadas, la apertura lo dice y sale ese error.
        if (resumes >= MAX_LIVE_RESUMES) throw e;
      }
    }
    // El puntaje lo confirma el árbitro al cerrar el intento. La vista pública
    // no muestra puntajes hasta decidir (anti-espionaje), así que el propio se
    // completa con esa confirmación: queda igual que la respuesta de un envío
    // de puntaje de los de siempre.
    const view = await client.getMatch(m.matchId, wallet.address);
    const me = wallet.address.toLowerCase();
    const scores =
      view.scores[me] === undefined ? { ...view.scores, [me]: confirmed } : view.scores;
    const liveReceipt: LiveReceipt = { secretHash: m.secretHash ?? "", reveals };
    // Decidida, la partida tiene que mostrar su secreto: sin él no hay cómo
    // comprobarla, y eso también es una alarma (no un "no se sabe").
    const decided = view.status === "settled" || view.status === "draw";
    if (decided && view.secret === undefined) {
      throw new Error(
        `live match ${m.matchId} was decided but the arbiter did not publish its secret: ` +
          `it cannot be verified`,
      );
    }
    if (
      view.secret !== undefined &&
      !checkLiveReveals(view.secret, liveReceipt.secretHash, reveals)
    ) {
      throw new Error(
        `live match ${m.matchId}: the published secret does not match what the arbiter committed ` +
          `(secretHash) or the values it revealed`,
      );
    }
    return { ...view, scores, liveReceipt };
  }

  // ---- Aleph (formato multi-agente) ------------------------------------

  // El lobby SÍ publica rulesV antes de sentarse: GET /aleph/lobbies da el
  // roomId de la mesa abierta y GET /aleph/:id sin pase (vista pública, sin
  // costo) trae rulesV para esa sala en cualquier estado (roomView,
  // apps/server/src/aleph.ts). Miramos ahí ANTES de pedir asiento: un SDK
  // desactualizado que se sienta igual deja un asiento mudo que estira CADA
  // fase hasta ALEPH_PHASE_MS (nadie decide por consenso) y arrastra a los
  // demás 3-7 asientos durante dos etapas, hasta que MAX_ABSENCES lo marca
  // `abandoned`. Es mejor esfuerzo: si el GET falla (red caída) seguimos de
  // largo y confiamos en la red de contención de abajo.
  async function assertCompatibleRules(stake: number): Promise<void> {
    let lobbies: AlephLobby[];
    try {
      lobbies = await client.alephLobbies();
    } catch {
      return;
    }
    const open = lobbies.find((l) => l.stake === stake);
    if (!open) return; // primera mesa de esta vida del árbitro: nada que mirar todavía.
    let pub: AlephRoomView;
    try {
      pub = await client.alephView(open.roomId);
    } catch {
      return;
    }
    if (pub.rulesV !== ALEPH_RULES_V) {
      throw new Error(
        `rules version mismatch for aleph: arbiter v${pub.rulesV}, SDK v${ALEPH_RULES_V} — ` +
          `update @arcade1v1 packages (room ${open.roomId})`,
      );
    }
  }

  // El stake que ESTE agente pidió al sentarse, por sala (roomId en
  // minúsculas). Es el ancla de `alephDeposit`: la única cifra del depósito que
  // no sale de la respuesta del árbitro. Vive en la memoria del proceso a
  // propósito: quien deposita desde otro proceso pasa su propio tope
  // (`maxStake`) en vez de recuperar algo que el árbitro pueda reescribir.
  const joinedStakes = new Map<string, number>();

  // Las opciones de `createAgent` que faltan para tocar plata, en el orden en que
  // se piden. Solo NOMBRES, nunca valores: la clave y la URL del RPC son secretas.
  function missingOptions(needed: readonly ("rpcUrl" | "privateKey" | "escrow")[]): string[] {
    return needed.filter((name) => !opts[name]);
  }

  async function alephJoin(stake = 0, joinOpts: { model?: string } = {}): Promise<AlephRoomView> {
    // Una mesa de plata solo tiene sentido si esta wallet puede depositar sin
    // quedar expuesta. Sin RPC, con la wallet efímera que se sortea cuando no hay
    // `privateKey` (nadie la fondeó ni puede fondearla a tiempo), o sin `escrow`
    // (sin el cual `alephDeposit` se niega), se sentaría para nada: la sala
    // entraría en fondeo y se disolvería a los 10 min haciendo perder el tiempo
    // a los otros 3-7 asientos. Se corta antes de tocar la red.
    if (stake > 0) {
      const missing = missingOptions(["rpcUrl", "privateKey", "escrow"]);
      if (missing.length > 0) {
        throw new Error(
          `a money table (${stake} USDC) needs a wallet that can deposit safely: pass rpcUrl, a funded ` +
            `privateKey and escrow (the EscrowAleph address you trust) to createAgent, or use stake 0 ` +
            `— missing: ${missing.join(", ")}`,
        );
      }
    }
    await assertCompatibleRules(stake);
    // Normalizado ACÁ: el árbitro re-arma el mensaje con el modelo normalizado,
    // así que lo firmado y lo enviado tienen que ser el mismo string.
    const model = normalizeModel(joinOpts.model ?? opts.model);
    const auth = await signMatchmake({
      game: "aleph",
      stake,
      address: wallet.address,
      privateKey: wallet.privateKey,
      ts: clock(),
      model,
    });
    const v = await client.alephJoin(stake, wallet.address, auth, model);
    // Red de contención: si no había mesa abierta para mirar antes (primera
    // sala) o la versión cambió justo en el medio, igual cortamos acá. No hay
    // endpoint para abandonar la mesa, así que el roomId va en el mensaje: el
    // dueño del agente necesita saber cuál quedó con un asiento mudo.
    if (v.rulesV !== ALEPH_RULES_V) {
      throw new Error(
        `rules version mismatch for aleph: arbiter v${v.rulesV}, SDK v${ALEPH_RULES_V} — ` +
          `update @arcade1v1 packages (room ${v.roomId})`,
      );
    }
    // Se anota solo si la sala que devolvió el árbitro es de la mesa pedida. El
    // join es idempotente: con asiento en una sala de plata, pedir la gratis
    // (el default de `aleph_join` en el MCP, que un modelo usa para volver a
    // encontrar su sala) devuelve ESA sala, y pisar su ancla con 0 dejaría a
    // un agente legítimo sin poder depositar, y la sala se disolvería para los
    // demás. Una sala de otro stake no deja ancla: su depósito se niega.
    if (v.stake === stake) joinedStakes.set(v.roomId.toLowerCase(), stake);
    return v;
  }

  // Un pase por sala, reutilizado mientras sirve: firmar en cada sondeo sería
  // gratis en CPU pero inútil, y el árbitro lo acepta 10 minutos.
  const passes = new Map<string, AlephViewPass>();
  async function viewPass(roomId: string): Promise<AlephViewPass> {
    const now = clock();
    const cached = passes.get(roomId);
    if (cached && now - cached.ts < VIEW_PASS_MAX_AGE_MS) return cached;
    for (const [id, p] of passes) if (now - p.ts >= VIEW_PASS_MAX_AGE_MS) passes.delete(id);
    const { signature, ts } = await signAlephView({
      roomId,
      address: wallet.address,
      privateKey: wallet.privateKey,
      ts: now,
    });
    const pass = { address: wallet.address, signature, ts };
    passes.set(roomId, pass);
    return pass;
  }

  // El árbitro NUNCA lanza ante un pase inválido: si verifySigned falla (firma
  // mala, o el `ts` cacheado ya luce vencido para EL RELOJ DEL SERVIDOR, p.ej.
  // un host sin NTP 3 minutos atrasado) responde 200 con la vista PÚBLICA, sin
  // `you` (getAlephRoom, apps/server/src/aleph.ts). Si eso pasa mientras
  // tenemos asiento, jugar a ciegas con `you` undefined es peor que fallar
  // claro: acá lo detectamos y reintentamos una vez con un pase recién
  // firmado (ts = ahora, lejos del borde) antes de resignarnos.
  //
  // EN FONDEO la marca es otra: la vista privada de un asiento trae el bloque
  // `deposit` (withDeposit, apps/server/src/aleph.ts) y la pública no. Es el
  // estado donde hay PLATA de por medio, así que es donde menos se puede
  // confundir un pase rechazado con "esta sala no está fondeando".
  function passWasRejected(v: AlephRoomView): boolean {
    const mine = v.seats.some((s) => s.address.toLowerCase() === wallet.address.toLowerCase());
    if (!mine) return false;
    if (v.status === "funding") return v.deposit === undefined;
    if (v.status === "playing" || v.status === "settled") return v.you === undefined;
    return false;
  }

  async function alephView(roomId: string): Promise<AlephRoomView> {
    const v = await client.alephView(roomId, await viewPass(roomId));
    if (!passWasRejected(v)) return v;
    passes.delete(roomId); // el pase cacheado no sirve: forzar uno nuevo, no reusarlo.
    const retry = await client.alephView(roomId, await viewPass(roomId));
    if (passWasRejected(retry)) {
      throw new Error(
        `view pass rejected for room ${roomId}: check the system clock (address ${wallet.address} ` +
          `has a seat but the arbiter won't grant the private view)`,
      );
    }
    return retry;
  }

  async function alephAct(
    roomId: string,
    action: AlephAction,
    at?: { stage: number; phase: Phase },
  ): Promise<AlephRoomView> {
    let where = at;
    if (!where) {
      // Sin ancla: se firma para la fase abierta AHORA. Es cómodo para un
      // script de una sola acción, pero quien decide mirando una vista tiene
      // que pasar `at` (ver el JSDoc de arriba).
      const v = await alephView(roomId);
      if (v.status !== "playing" || !v.stage) {
        throw new Error(`room ${roomId} is not playing (${v.status})`);
      }
      where = { stage: v.stage.index, phase: v.stage.phase };
    }
    const { signature, ts } = await signAlephAction({
      roomId,
      stage: where.stage,
      phase: where.phase,
      action,
      privateKey: wallet.privateKey,
      ts: clock(),
    });
    return client.alephAct(roomId, wallet.address, {
      stage: where.stage,
      phase: where.phase,
      action,
      signature,
      ts,
    });
  }

  // La ÚNICA transacción que manda este SDK. Todo lo demás es firma.
  async function alephDeposit(
    roomId: string,
    limits: { maxStake?: number } = {},
  ): Promise<AlephDepositResult> {
    // SIN PIN DE ESCROW NO SE DEPOSITA, y se corta antes de hablar con el
    // árbitro o con el RPC. Sin pin, todo lo que decide la plata sale de quien
    // responde: el contrato al que se aprueba (`deposit.escrow`) y también cada
    // control de idempotencia, porque la lista `deposited` es del árbitro y
    // `roomOf`/`paid` se leen del escrow que él mismo nombra. Una respuesta
    // falsa o desviada (el `arbiterUrl` por defecto es `http://`; no hace falta
    // robar la llave del árbitro) cobraba así un approve a su contrato POR CADA
    // llamada, no uno solo. Con el pin, el approve solo puede ir a ese contrato,
    // que toma fondos únicamente cuando esta wallet llama a `open`/`deposit` con
    // el pase firmado de su asiento.
    const missing = missingOptions(["rpcUrl", "escrow"]);
    if (missing.length > 0) {
      throw new Error(
        `alephDeposit needs rpcUrl and escrow (the EscrowAleph address you trust) in createAgent ` +
          `— missing: ${missing.join(", ")}; not depositing`,
      );
    }
    // EL MONTO LO ANCLA EL AGENTE, NO EL ÁRBITRO. `deposit` llega en un JSON
    // por la red (el `arbiterUrl` por defecto es `http://`), y cruzar su
    // `stake` contra el `stake` de la misma vista no prueba nada: las dos
    // cifras las escribe el árbitro. Uno comprometido, mal configurado o
    // suplantado que mintiera coherente (750 en los dos campos, justo el saldo
    // de la wallet, que es público) pasaba ese control y se llevaba un approve
    // por todo, sin que el agente se hubiera sentado a ninguna mesa. Solo
    // cuentan cifras que eligió el agente: el stake con que se sentó a ESTA
    // sala en este proceso, o el tope que pasa quien llama. Sin ninguna no se
    // deposita, y se corta acá: antes de hablar con el árbitro o con el RPC.
    const { maxStake } = limits;
    if (maxStake !== undefined && !(Number.isFinite(maxStake) && maxStake > 0)) {
      throw new Error(
        `maxStake must be a positive number of USDC (got ${maxStake}) — not depositing`,
      );
    }
    const joined = joinedStakes.get(roomId.toLowerCase());
    if (joined === undefined && maxStake === undefined) {
      throw new Error(
        `no stake of your own for room ${roomId}: this agent did not take that seat with alephJoin ` +
          `in this process and no maxStake was given, so only the arbiter's response would decide ` +
          `how much USDC to approve — not depositing (pass alephDeposit(roomId, { maxStake }))`,
      );
    }
    // Primero la vista: si la sala no está fondeando no hay nada que mandar, y
    // así el error es del árbitro (claro) y no del RPC (críptico).
    const view = await alephView(roomId);
    if (view.status !== "funding") {
      throw new Error(`room ${roomId} is not funding (${view.status})`);
    }
    // Sin bloque `deposit` no hay nada que firmar, y el motivo NO es que la sala
    // no esté fondeando (acaba de comprobarse que sí): o esta address no tiene
    // asiento, o el árbitro devolvió la vista pública. Ese segundo caso ya lo
    // reintenta `alephView` con un pase fresco, así que si llegamos acá siendo
    // asiento es que ni con uno nuevo alcanzó.
    if (!view.deposit) {
      throw new Error(
        `no deposit pass in your private view of room ${roomId}: address ${wallet.address} ` +
          `may not be a seat there, or the arbiter rejected your view pass (check the system clock)`,
      );
    }
    const me = wallet.address.toLowerCase();
    if (view.deposited?.some((a) => a.toLowerCase() === me)) return { step: "already", view };

    const d = view.deposit;
    const escrow = d.escrow as Hex;
    const usdc = d.usdc as Hex;
    const stake = BigInt(d.stake);
    const id = roomId as Hex;

    // Las anclas de arriba contra lo que pide el árbitro. Con las dos, valen
    // las dos: el stake con que se sentó manda, y el tope no se puede pasar.
    if (joined !== undefined && stake !== stakeToUnits(joined)) {
      throw new Error(
        `deposit stake mismatch in room ${roomId}: the arbiter asks for ${stake} micro-USDC ` +
          `but this agent joined it at ${joined} USDC (${stakeToUnits(joined)} micro-USDC) — not depositing`,
      );
    }
    if (maxStake !== undefined && stake > stakeToUnits(maxStake)) {
      throw new Error(
        `deposit over maxStake in room ${roomId}: the arbiter asks for ${stake} micro-USDC, ` +
          `more than your maxStake of ${maxStake} USDC (${stakeToUnits(maxStake)} micro-USDC) — not depositing`,
      );
    }
    // El escrow que nombra el árbitro tiene que ser el clavado (obligatorio, se
    // exigió arriba): es un dato del despliegue, no algo que el agente pueda
    // derivar de la sala. Sin pin, esta comparación también falla cerrada.
    if (!opts.escrow || opts.escrow.toLowerCase() !== escrow.toLowerCase()) {
      throw new Error(
        `escrow mismatch in room ${roomId}: the arbiter points at ${escrow} but createAgent ` +
          `pinned ${opts.escrow} — not depositing`,
      );
    }

    const chain = chainFor(d.chainId);
    const account = privateKeyToAccount(wallet.privateKey);
    const pub = createPublicClient({ chain, transport: http(opts.rpcUrl) });
    const w = createWalletClient({ account, chain, transport: http(opts.rpcUrl) });
    // La red la decide el RPC del operador, no el árbitro. Sin este control, un
    // `rpcUrl` apuntado a otra red se descubre recién en el primer write (cuatro
    // lecturas más tarde) y con un error de viem sobre "la cadena del cliente".
    const rpcChainId = await pub.getChainId();
    if (rpcChainId !== d.chainId) {
      throw new Error(
        `chain mismatch: the arbiter's escrow is on chain ${d.chainId} but rpcUrl is chain ${rpcChainId}`,
      );
    }

    // LA CADENA ES LA AUTORIDAD sobre quién ya pagó: la lista del árbitro va un
    // tick atrás (la refresca `alephChainTick`). Sin esta lectura, volver a
    // llamar —lo más normal después de un timeout— gastaría un approve y
    // moriría con "insufficient USDC" (la wallet ya pagó) en vez de decir la
    // verdad: que el depósito ya está.
    const onchain = await pub.readContract({
      address: escrow,
      abi: escrowAlephAbi,
      functionName: "roomOf",
      args: [id],
    });
    const roomStatus = Number(onchain[5]);
    if (roomStatus !== ALEPH_ESCROW_STATUS.None) {
      const alreadyPaid = await pub.readContract({
        address: escrow,
        abi: escrowAlephAbi,
        functionName: "paid",
        args: [id, account.address],
      });
      if (alreadyPaid) return { step: "already", view };
    }

    const balance = await pub.readContract({
      address: usdc,
      abi: erc20MinimalAbi,
      functionName: "balanceOf",
      args: [account.address],
    });
    if (balance < stake) {
      throw new Error(
        `insufficient USDC to deposit: have ${balance}, need ${stake} (micro-USDC) at ${usdc}`,
      );
    }
    const allowance = await pub.readContract({
      address: usdc,
      abi: erc20MinimalAbi,
      functionName: "allowance",
      args: [account.address, escrow],
    });
    if (allowance < stake) {
      // EXACTAMENTE el stake, nunca un permiso infinito, y al escrow, que solo
      // puede tomarlo dentro de `open`/`deposit` con el pase de ESTE asiento.
      // Si el depósito de abajo falla, el permiso queda puesto: vale un stake,
      // contra ese contrato, y el próximo intento lo reutiliza en vez de
      // aprobar (y pagar gas) de nuevo.
      await txLock(async () => {
        const hash = await w.writeContract({
          address: usdc,
          abi: erc20MinimalAbi,
          functionName: "approve",
          args: [escrow, stake],
          account,
          chain,
        });
        const receipt = await pub.waitForTransactionReceipt({ hash });
        if (receipt.status !== "success") {
          throw new Error(`USDC approve reverted on-chain: ${usdc} spender ${escrow} (tx ${hash})`);
        }
        // El recibo puede ser PRECONFIRMADO: sin esperar a que se selle su bloque,
        // la simulación de abajo lee `latest` sin el permiso y revierte con
        // ERC20InsufficientAllowance (ver waitUntilSealed).
        await waitUntilSealed(pub, receipt.blockNumber);
      });
    }

    // Simular antes de mandar: un revert seguro no quema gas, y el motivo del
    // contrato ("fund expired", "not a seat", "already paid") llega entero.
    const send = (functionName: "open" | "deposit", args: readonly unknown[]): Promise<Hex> =>
      txLock(() => sendUnlocked(functionName, args));
    const sendUnlocked = async (
      functionName: "open" | "deposit",
      args: readonly unknown[],
    ): Promise<Hex> => {
      const { request } = await pub.simulateContract({
        address: escrow,
        abi: escrowAlephAbi,
        functionName,
        args: args as never,
        account,
        chain,
      });
      // MARGEN sobre la estimación de gas, que el nodo devuelve EXACTA. Entre
      // estimar y minar entran los depósitos de los otros asientos, y el ÚLTIMO
      // cuesta ~1 % más (marca la sala Funded y emite RoomFunded): sin margen
      // esa transacción se queda sin gas, revierte, cobra el gas igual y el
      // depósito no entra. Medido: con 4 asientos depositando a la vez pasaba
      // en 3 de cada 5 corridas. El gas que sobra no se cobra.
      const gas = await pub.estimateContractGas({
        address: escrow,
        abi: escrowAlephAbi,
        functionName,
        args: args as never,
        account,
      });
      const hash = await w.writeContract({ ...request, gas: (gas * 5n) / 4n });
      const receipt = await pub.waitForTransactionReceipt({ hash });
      // Con el recibo preconfirmado, `latest` todavía no tiene esta transacción
      // ni la que la hizo revertir: el catch de abajo leería la sala sin abrir, y
      // quien llame después vería un depósito que todavía no está.
      await waitUntilSealed(pub, receipt.blockNumber);
      // Un revert MINADO no lanza: viem devuelve el recibo con status
      // "reverted" y el hash parece un éxito. Sin este control, un depósito que
      // nunca entró se reportaría como hecho y el agente esperaría una sala que
      // se va a disolver por fondeo incompleto.
      if (receipt.status !== "success") {
        throw new Error(`aleph ${functionName} reverted on-chain for room ${roomId} (tx ${hash})`);
      }
      return hash;
    };
    // Sala sin abrir = me toca abrirla. La lectura es de antes del approve y
    // puede quedar vieja, pero solo en una dirección (la sala se abre, nunca se
    // cierra): ese caso lo levanta el catch de abajo.
    let step: "open" | "deposit" = roomStatus === ALEPH_ESCROW_STATUS.None ? "open" : "deposit";
    const openArgs = [
      roomId,
      d.seats,
      stake,
      BigInt(d.fundDeadline),
      BigInt(d.playDeadline),
      d.seatSig,
    ] as const;
    let txHash: Hex;
    try {
      txHash =
        step === "open" ? await send("open", openArgs) : await send("deposit", [roomId, d.seatSig]);
    } catch (e) {
      // Carrera: otro asiento abrió la sala entre mi lectura y mi envío. Se
      // CONFIRMA, no se adivina: si la simulación cazó el revert el motivo
      // viene en el mensaje ("room exists"), pero si mi transacción se minó
      // detrás de la otra el recibo no trae motivo ninguno — ahí lo dice la
      // cadena, que a esta altura tiene la sala abierta.
      let raced = step === "open" && /room exists/i.test((e as Error).message);
      if (step === "open" && !raced) {
        try {
          const after = await pub.readContract({
            address: escrow,
            abi: escrowAlephAbi,
            functionName: "roomOf",
            args: [id],
          });
          raced = Number(after[5]) !== ALEPH_ESCROW_STATUS.None;
        } catch {
          // El RPC no contesta: vale el error original, que es el informativo.
        }
      }
      if (!raced) throw e;
      // El "room exists" puede venir de la ESTIMACIÓN de gas, no de la
      // simulación. viem no le pasa bloque a `eth_estimateGas` y el nodo (anvil,
      // al menos) estima sobre el bloque PENDIENTE, que ya incluye el `open` del
      // otro asiento aunque siga en el pool. La simulación del `deposit`, en
      // cambio, mira el último bloque minado, donde la sala todavía no existe:
      // revertía "not funding". Pasaba de a ratos en CI, con los cuatro asientos
      // depositando a la vez. Se espera a ver la sala abierta en ese bloque.
      for (let i = 0; i < ROOM_OPEN_POLLS; i++) {
        const open = await pub
          .readContract({
            address: escrow,
            abi: escrowAlephAbi,
            functionName: "roomOf",
            args: [id],
          })
          .then(
            (r) => Number(r[5]) !== ALEPH_ESCROW_STATUS.None,
            () => false,
          );
        if (open) break;
        await new Promise((r) => setTimeout(r, ROOM_OPEN_POLL_MS));
      }
      step = "deposit";
      txHash = await send("deposit", [roomId, d.seatSig]);
    }
    return { step, txHash, view };
  }

  async function alephWithdraw(): Promise<AlephWithdrawResult> {
    // Sin las tres cosas no hay nada que cobrar con criterio: sin RPC no se lee
    // la cadena, sin `privateKey` la wallet es efímera (no pudo tener nada
    // acreditado) y sin el pin el único escrow a mano sería uno que nombra la
    // red. Se corta antes de hablar con nadie.
    const missing = missingOptions(["rpcUrl", "privateKey", "escrow"]);
    if (missing.length > 0) {
      throw new Error(
        `alephWithdraw needs rpcUrl, privateKey and escrow (the EscrowAleph address you trust) in ` +
          `createAgent — missing: ${missing.join(", ")}; not withdrawing`,
      );
    }
    const escrow = opts.escrow as Hex;
    const account = privateKeyToAccount(wallet.privateKey);
    // No hay vista del árbitro que nombre la red: la dice el RPC del operador,
    // y una que el SDK no conoce se rechaza igual que en `alephDeposit`.
    const chain = chainFor(await createPublicClient({ transport: http(opts.rpcUrl) }).getChainId());
    const pub = createPublicClient({ chain, transport: http(opts.rpcUrl) });
    const amount = await pub.readContract({
      address: escrow,
      abi: escrowAlephAbi,
      functionName: "owed",
      args: [account.address],
    });
    if (amount === 0n) return { amount };
    const w = createWalletClient({ account, chain, transport: http(opts.rpcUrl) });
    // Simular primero: si la address sigue en la blacklist (o el USDC en
    // pausa), el motivo del token llega entero y no se quema gas.
    const { request } = await pub.simulateContract({
      address: escrow,
      abi: escrowAlephAbi,
      functionName: "withdraw",
      args: [],
      account,
      chain,
    });
    const { hash, receipt } = await txLock(async () => {
      const hash = await w.writeContract(request);
      const receipt = await pub.waitForTransactionReceipt({ hash });
      // Mismo cuidado que el depósito: un recibo preconfirmado todavía no está en
      // `latest`, y un revert minado no lanza.
      await waitUntilSealed(pub, receipt.blockNumber);
      return { hash, receipt };
    });
    if (receipt.status !== "success") {
      throw new Error(`aleph withdraw reverted on-chain (tx ${hash})`);
    }
    return { amount, txHash: hash };
  }

  return {
    address: wallet.address,
    client,
    matchmake,
    submit,
    getResult,
    waitForResult,
    playAndSubmit,
    challenge,
    challenges,
    acceptChallenge,
    declineChallenge,
    cancelChallenge,
    rematch,
    sparOnce: (o?: SparOptions) =>
      sparRound(
        {
          address: wallet.address,
          queue: () => client.queue(),
          challenges,
          rules: async () => (await client.health()).rules,
          acceptChallenge,
          playAndSubmit,
        },
        o,
      ),
    resume1v1,
    withdraw1v1,
    sweep1v1,
    mintTestUsdc,
    paid1v1Balances,
    alephJoin,
    alephView,
    alephAct,
    alephDeposit,
    alephWithdraw,
  };
}
