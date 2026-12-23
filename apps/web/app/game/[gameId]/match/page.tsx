"use client";

import { use, useEffect, useId, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { LocaleLink as Link, useLocalePath } from "@/app/components/LocaleLink";
import { getGame, hasPaidTables } from "@/app/lib/games";
import { getPayout, PLATFORM_FEE, IS_MAINNET } from "@/app/lib/config";
import { GameIcon } from "@/app/components/GameIcon";
import { PixelIcon } from "@/app/components/PixelIcon";
import { useT } from "@/app/lib/i18n";
import { useWallet, useEnsureChain } from "@/app/lib/wallet";
import { useHydrated } from "@/app/lib/hydrated";
import { useEscrow } from "@/app/lib/useEscrow";
import { onchainEnabled } from "@/app/lib/escrow";
import { txUrl } from "@/app/lib/explorer";
import { moneyTableBlocked } from "@/app/lib/config-guard";
import { rememberMatch, rememberWin } from "@/app/lib/openMatches";
import {
  failureText,
  isInsufficientUsdc,
  isPaidTableClosed,
  isPaidTablesFull,
} from "@/app/lib/errors";
import { depositedBy, noShowSide } from "@/app/lib/result";
import { useDisconnect, useSignMessage } from "wagmi";
import {
  scoreAuthMessage,
  matchmakeAuthMessage,
  liveStartAuthMessage,
  MATCHMAKE_AUTH_TTL_MS,
} from "@arcade1v1/game-sdk/auth";
import { RULES_V } from "@arcade1v1/game-sdk/rules";
import {
  matchmake,
  submitScore,
  getMatch,
  playBot,
  playerId,
  warmUpArbiter,
  liveStart,
  liveCommit,
  type MatchView,
} from "@/app/lib/arbiter";
import {
  forfeitReplay,
  rememberLiveMatch,
  readLiveMatch,
  forgetLiveMatch,
  liveSecretHolds,
  type LiveController,
} from "@/app/lib/live";
import { ReplayPlayer } from "@/app/components/replay/ReplayPlayer";
import { TetrisGame, type TetrisResult } from "@/app/games/tetris/TetrisGame";
import { FlappyGame, type FlappyResult } from "@/app/games/flappy/FlappyGame";
import { RacingGame, type RacingResult } from "@/app/games/racing/RacingGame";
import { Game2048Component, type Result2048 } from "@/app/games/g2048/Game2048";
import { SnakeGame, type SnakeResult } from "@/app/games/snake/SnakeGame";
import { InvadersGame, type InvadersResult } from "@/app/games/invaders/InvadersGame";
import { gamePath } from "@/app/lib/gamePath";

type Outcome = "win" | "lose" | "draw" | null;
const rnd = () => Math.floor(Math.random() * 1e9);

/** Por qué no se pudo abrir un intento en vivo: la etapa decide el texto. */
class LiveOpenError extends Error {
  constructor(
    readonly stage: "sign" | "server" | "done",
    readonly original?: unknown,
  ) {
    super(stage);
  }
}

/** Cuánto esperar la firma del emparejamiento antes de ofrecer volver a
 *  conectar la wallet. Una firma que llega llega en segundos; 30 s deja tiempo
 *  de agarrar el celular y abrir la app. */
const WALLET_STUCK_MS = 30_000;

/** localStorage, si el navegador deja usarlo (en modo privado estricto, no). */
function liveStore(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export default function MatchPage({ params }: { params: Promise<{ gameId: string }> }) {
  const { gameId } = use(params);
  const game = getGame(gameId);
  const router = useRouter();
  const lp = useLocalePath();
  const search = useSearchParams();
  const { t } = useT();
  const { address, connect } = useWallet();
  const { signMessageAsync } = useSignMessage();
  const { disconnectAsync } = useDisconnect();
  const ensureChain = useEnsureChain();
  const free = search.get("free") === "1";
  const challengeId = search.get("challenge");
  const bet = Number(search.get("bet") ?? 0);
  // LADDER GRATIS (bet=0, sin ?free=1): partida rankeada de verdad — pasa por
  // el árbitro (rival real + ELO) pero sin depósito. ?free=1 queda como el modo
  // práctica offline de siempre (sin árbitro ni ranking).
  const rankedFree = !free && bet === 0;
  const payout = getPayout(bet);
  const escrow = useEscrow();
  // Si hay contrato configurado y es partida de plata, hay que depositar antes.
  const needsDeposit = onchainEnabled && !free && bet > 0;
  // GUARDA DE CONFIGURACIÓN: si la mesa es de plata pero el pago on-chain NO
  // está activo (falta o está mal la dirección del escrow), la partida NO se
  // juega. Antes se degradaba sola a gratis con la pantalla diciendo "5 USDC":
  // los dos jugadores creían estar apostando y no había depósito de por medio.
  const moneyBlocked = !free && moneyTableBlocked(bet, onchainEnabled);
  // Plata en un juego con semilla (2048, Line Stacker, Snake), entrando por la URL:
  // esas mesas no existen (solo los juegos en vivo, `hasPaidTables`) y el
  // árbitro las rechaza. Pantalla honesta antes de pedir firma alguna.
  const seededPaid = !free && bet > 0 && !!game && !hasPaidTables(game.id);

  const [seed, setSeed] = useState<number | null>(free ? rnd() : null);
  const [round, setRound] = useState(0);
  const [matchId, setMatchId] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  // Distinguimos el motivo del error para no mentirle al usuario: "sign" es
  // que canceló la firma en su wallet; "server" es que el árbitro no respondió;
  // "rules" es que las reglas del juego cambiaron mientras jugabas (el replay
  // quedó viejo: hace falta recargar, no reintentar a ciegas con el mismo run).
  // En todos los casos hay una acción de recuperación (antes quedaba trancado sin salida).
  const [error, setError] = useState<
    null | "sign" | "server" | "rules" | "tablesClosed" | "noUsdc" | "paidFull"
  >(null);
  const [retry, setRetry] = useState(0);
  const [slowHint, setSlowHint] = useState(false);
  // Esperando que la wallet firme el emparejamiento. Con el QR (WalletConnect),
  // si la conexión con el celular se cortó el pedido nunca llega, y antes la
  // pantalla decía "despertando el servidor" para siempre, sin salida.
  const [awaitingWallet, setAwaitingWallet] = useState(false);
  const [walletStuck, setWalletStuck] = useState(false);
  // En produccion NUNCA simulamos un rival: si el arbitro no responde, error.
  const devMode = process.env.NODE_ENV !== "production";
  // Wallet requerida para emparejar: partidas de plata siempre; la ladder
  // gratis también en producción (el árbitro exige la firma anti-suplantación;
  // en dev se puede probar como invitado).
  const needsWallet = !address && (needsDeposit || (rankedFree && !devMode));
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [rivalSeated, setRivalSeated] = useState(false);
  // La práctica dibuja un tablero al azar: se arma recién en el navegador.
  const mounted = useHydrated();
  const [youScore, setYouScore] = useState<number | null>(null);
  const [rivalScore, setRivalScore] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [rating, setRating] = useState<number | null>(null);
  const [ratingDelta, setRatingDelta] = useState<number>(0);
  const [freeDone, setFreeDone] = useState(false);
  const [forfeit, setForfeit] = useState(false);
  // Alguien no presentó su intento a tiempo: ganó el que sí (W2).
  const [noShow, setNoShow] = useState<"rival" | "you" | null>(null);
  // Mesa de plata que se reembolsa: "pending" hasta que la cadena lo confirme
  // (el árbitro reintenta, W4), "done" cuando la plata volvió. Y si terminó
  // sin que nadie se sentara.
  const [refund, setRefund] = useState<"pending" | "done" | "none" | null>(null);
  const [noRival, setNoRival] = useState(false);
  // Estado on-chain. El depósito es UNA sola acción: aprueba el USDC (solo la
  // primera vez) y enseguida abre/se une a la partida.
  const [role, setRole] = useState<"p1" | "p2" | null>(null);
  // Asiento firmado por el árbitro (autoriza a esta wallet a depositar en esta
  // partida). Llega en la respuesta de matchmake y el contrato lo exige en
  // open/join para atar al rival on-chain (anti-secuestro del slot).
  const [seatSig, setSeatSig] = useState<string | null>(null);
  // Los plazos on-chain que ese asiento ata (segundos). Desde la v2 los fija el
  // árbitro al crear la partida: `open` va con estos, o el contrato rechaza.
  const [seatTerms, setSeatTerms] = useState<{
    fundDeadline: number;
    playDeadline: number;
  } | null>(null);
  const [deposited, setDeposited] = useState(false);
  // "batch": aprobar y depositar en un solo pedido (lote atómico, EIP-5792).
  const [funding, setFunding] = useState<"" | "preparing" | "approving" | "depositing" | "batch">(
    "",
  );
  // El motivo REAL del fallo, no un booleano: cancelaste la firma, estás en la
  // red equivocada, no tenés gas o no tenés USDC eran las cuatro la misma frase
  // ("la partida puede estar creándose"), que encima apunta al lado equivocado.
  const [depositErr, setDepositErr] = useState<null | {
    key: string;
    vars?: Record<string, string | number>;
  }>(null);
  const [submitting, setSubmitting] = useState(false); // enviando puntaje (firma + envío)
  const [winnerSig, setWinnerSig] = useState<string | null>(null);
  const [winnerAddr, setWinnerAddr] = useState<string | null>(null);
  // Hasta cuándo vale la firma del ganador (segundos): va con ella en `settle`.
  const [winnerDeadline, setWinnerDeadline] = useState<number | null>(null);
  // El pago que mandó el árbitro (v2: liquida él solo apenas decide).
  const [settleTx, setSettleTx] = useState<string | null>(null);
  // El premio quedó ACREDITADO en el contrato en vez de llegar a la wallet (el
  // USDC lo rechazó: wallet en la blacklist, token en pausa): se retira desde
  // /recover.
  const [prizeCredited, setPrizeCredited] = useState(false);
  // Replay del rival (llega con el resultado): se puede MIRAR su corrida para
  // aprender — es el mismo feedback rico que reciben los agentes.
  const [rivalReplay, setRivalReplay] = useState<unknown>(null);
  const [showRival, setShowRival] = useState(false);
  // "refunded": la firma no se pudo presentar a tiempo y la partida se
  // reembolsó (el ganador recupera su apuesta, no el premio). Rarísimo.
  const [claimState, setClaimState] = useState<"idle" | "claiming" | "done" | "error" | "refunded">(
    "idle",
  );
  // PARTIDA EN VIVO (Pipe Pilot desde las reglas v2, Carrera desde las v3): no trae
  // semilla. El intento se abre al empezar, con firma, y el puntaje lo confirma
  // el árbitro.
  const [live, setLive] = useState(false);
  const [secretHash, setSecretHash] = useState<string | null>(null);
  const [rivalSecret, setRivalSecret] = useState<string | null>(null);
  const [secretMismatch, setSecretMismatch] = useState(false);
  const liveTokenRef = useRef("");
  const liveRevealsRef = useRef<number[] | null>(null);
  const pidRef = useRef<string>("");
  const lastRunRef = useRef<{ score: number; replay?: unknown } | null>(null);
  // Evita disparar DOS pedidos de firma/emparejamiento a la vez (pasaba en
  // desarrollo por el doble montaje de React, y al cambiar de cuenta con un
  // pedido en vuelo): el usuario veía dos popups y parecía un loop.
  const mmStarted = useRef(false);
  // La firma del emparejamiento: vale 10 minutos y sirve para volver a
  // preguntar antes de depositar (ver `doFund`) sin otro popup de la wallet.
  const mmAuthRef = useRef<{ signature: string; ts: number } | undefined>(undefined);

  // Al entrar a la partida, despertamos al árbitro por si vino directo por URL
  // (si pasó por la mesa, ya está despierto).
  useEffect(() => {
    if (!free) warmUpArbiter();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Emparejamiento con el arbitro (solo partidas de plata). Si el servidor no
  // responde o el usuario cancela la firma, mostramos el motivo con REINTENTAR.
  useEffect(() => {
    if (free || matchId || error) return;
    // Mesa de plata sin escrow configurado: NO emparejar. Encolar acá dejaría a
    // dos personas jugando por una apuesta que no existe.
    if (moneyBlocked || seededPaid) return;
    // Modo plata on-chain: con la wallet conectada alcanza para emparejar (orden
    // de llegada). El depósito (approve + open/join) viene después, en un paso.
    if (needsWallet) return;
    if (mmStarted.current) return;
    mmStarted.current = true;
    pidRef.current = playerId(address ?? null);
    (async () => {
      // RETOMAR un intento EN VIVO abierto (una recarga a mitad de partida):
      // emparejar de nuevo crearía otra partida y dejaría huérfana esta.
      const store = liveStore();
      const resume =
        !challengeId && store ? readLiveMatch(store, game!.id, bet, pidRef.current) : null;
      if (resume && store) {
        try {
          const v = await getMatch(resume.matchId, pidRef.current);
          if (v.live && v.role && v.status !== "settled" && v.status !== "draw") {
            setMatchId(v.matchId);
            setLive(true);
            // El compromiso que se guardó al emparejar, no el que muestre ahora
            // la vista: el secreto final se comprueba contra ese.
            setSecretHash(resume.secretHash);
            setRole(v.role);
            // Solo se recuerda un intento ya abierto, y abrirlo exigió el
            // depósito (el árbitro lo vuelve a mirar al retomar).
            setDeposited(true);
            return;
          }
        } catch {
          /* sin árbitro: se sigue con el emparejamiento normal */
        }
        forgetLiveMatch(store, game!.id, bet, pidRef.current);
      }
      // MODO DESAFÍO: la partida ya existe (la creó el botón "Desafiar"); no se
      // empareja, se carga y se juega como una ladder gratis rankeada.
      if (challengeId) {
        try {
          const v = await getMatch(challengeId, pidRef.current);
          if (!v) throw new Error("challenge not found");
          setMatchId(v.matchId);
          setSeed(v.seed ?? null);
          setLive(v.live === true);
          setSecretHash(v.secretHash ?? null);
          setRole(v.role ?? null);
        } catch {
          mmStarted.current = false;
          setError("server");
        }
        return;
      }
      // Con wallet conectada, el emparejamiento va FIRMADO (en producción el
      // árbitro lo exige: evita que alguien encole direcciones ajenas).
      let auth: { signature: string; ts: number } | undefined;
      if (address) {
        const ts = Date.now();
        setAwaitingWallet(true);
        try {
          // La wallet tiene que estar en la red de la app antes de firmar
          // (conectada en otra red, la firma moría con un error críptico).
          await ensureChain();
          const signature = await signMessageAsync({
            message: matchmakeAuthMessage(game!.id, bet, pidRef.current, ts),
          });
          auth = { signature, ts };
        } catch {
          // Canceló (o no vio) la firma en su wallet. En producción sin firma
          // no hay emparejamiento: avisamos claro y dejamos reintentar.
          if (!devMode) {
            mmStarted.current = false;
            setError("sign");
            return;
          }
          /* en dev se puede emparejar sin firma */
        } finally {
          setAwaitingWallet(false);
        }
      }
      mmAuthRef.current = auth;
      try {
        const v = await matchmake(game!.id, bet, pidRef.current, auth);
        setMatchId(v.matchId);
        setSeed(v.seed ?? null);
        setLive(v.live === true);
        setSecretHash(v.secretHash ?? null);
        setRole(v.role ?? null);
        setSeatSig(v.seatSig ?? null); // asiento para depositar (mesas de plata)
        setSeatTerms(
          v.fundDeadline !== undefined && v.playDeadline !== undefined
            ? { fundDeadline: v.fundDeadline, playDeadline: v.playDeadline }
            : null,
        );
      } catch (e) {
        mmStarted.current = false;
        if (isPaidTableClosed(e)) {
          setError("tablesClosed");
        } else if (isPaidTablesFull(e)) {
          // Tope de plata en juego lleno: no se abre otra mesa por ahora.
          setError("paidFull");
        } else if (isInsufficientUsdc(e)) {
          // El árbitro no sienta a una wallet sin el USDC de la mesa.
          setError("noUsdc");
        } else if (devMode) {
          setOffline(true);
          setSeed(rnd());
        } else {
          setError("server");
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, retry]);

  // Si "Conectando…" se estira (el hosting gratuito del árbitro despierta de a
  // poco), lo decimos: sin este aviso parecía colgado.
  const searching = !free && seed === null && !live && !error && !needsWallet;
  useEffect(() => {
    if (!searching) {
      setSlowHint(false);
      return;
    }
    const tm = setTimeout(() => setSlowHint(true), 5000);
    return () => clearTimeout(tm);
  }, [searching]);

  // Si la wallet no contesta en WALLET_STUCK_MS (la firma para emparejar, o
  // aprobar y depositar), ofrecemos volver a conectar: con el QR la conexión
  // con el celular se corta sola y la página no se entera. Al volver, lo ya
  // hecho no se repite: la aprobación queda, y un depósito que llegó a la
  // cadena se reconoce solo.
  const waitingOnWallet = awaitingWallet || funding !== "";
  useEffect(() => {
    if (!waitingOnWallet) {
      setWalletStuck(false);
      return;
    }
    const tm = setTimeout(() => setWalletStuck(true), WALLET_STUCK_MS);
    return () => clearTimeout(tm);
  }, [waitingOnWallet, funding]);

  // Volver a conectar: se corta la sesión (la del QR quedó muerta) y se recarga
  // limpio, que muestra "Conectá tu wallet". El emparejamiento no es
  // re-entrante (mismo patrón que la revancha), por eso la recarga.
  async function reconnectWallet() {
    try {
      await disconnectAsync();
    } catch {
      /* la sesión ya estaba cortada */
    }
    window.location.reload();
  }

  // Aviso del navegador si cierra/recarga durante el intento (de plata).
  useEffect(() => {
    if (free) return;
    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (playing && outcome === null) {
        e.preventDefault();
        e.returnValue = "";
      }
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [playing, outcome, free]);

  // Mientras esperamos que el rival juegue, consultamos el resultado.
  //
  // Era un setInterval de 2,5 s que NO esperaba al pedido anterior, y el cliente
  // del árbitro tiene 75 s de timeout (el hosting gratuito duerme): con el
  // servidor lento se acumulaban decenas de pedidos en vuelo por el mismo dato.
  // Ahora cada consulta agenda la siguiente recién cuando termina, y se frena
  // mientras la pestaña está oculta — nadie necesita poletear en segundo plano.
  useEffect(() => {
    if (!waiting || !matchId) return;
    let vivo = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const consultar = async () => {
      if (!vivo) return;
      if (document.visibilityState === "hidden") {
        timer = setTimeout(consultar, 2500);
        return;
      }
      try {
        const v = await getMatch(matchId, pidRef.current);
        if (!vivo) return;
        setRivalSeated(!!v.opponent);
        if (v.status === "settled" || v.status === "draw") {
          applyResult(v);
          setWaiting(false);
          return;
        }
      } catch {
        /* reintenta en la próxima vuelta */
      }
      if (vivo) timer = setTimeout(consultar, 2500);
    };

    timer = setTimeout(consultar, 2500);
    return () => {
      vivo = false;
      clearTimeout(timer);
    };
  }, [waiting, matchId]);

  // PAGO AUTOMÁTICO (v2): el árbitro liquida solo apenas decide, así que el
  // ganador no tiene que hacer nada. Mientras la vista no diga que pagó, se
  // consulta cada 3 s (en pausa con la pestaña oculta), igual que la espera.
  // No espera a tener la firma: el árbitro la muestra recién cuando quedó
  // guardada, y la trae una de estas consultas.
  const awaitingPayment =
    outcome === "win" &&
    !rankedFree &&
    onchainEnabled &&
    claimState !== "done" &&
    claimState !== "refunded";
  useEffect(() => {
    if (!awaitingPayment || !matchId) return;
    let vivo = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const consultar = async () => {
      if (!vivo) return;
      if (document.visibilityState !== "hidden") {
        try {
          const v = await getMatch(matchId, pidRef.current);
          if (!vivo) return;
          applyPayment(v);
        } catch {
          /* reintenta en la próxima vuelta */
        }
      }
      if (vivo) timer = setTimeout(consultar, 3000);
    };
    timer = setTimeout(consultar, 3000);
    return () => {
      vivo = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingPayment, matchId, address, role]);

  // REEMBOLSO EN CAMINO (W4): la vista dice "done" recién cuando la cadena lo
  // confirma; mientras, se consulta cada 5 s (en pausa con la pestaña oculta).
  useEffect(() => {
    if (refund !== "pending" || !matchId) return;
    let vivo = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const consultar = async () => {
      if (!vivo) return;
      if (document.visibilityState !== "hidden") {
        try {
          const v = await getMatch(matchId, pidRef.current);
          if (!vivo) return;
          setRefund(v.refund ?? null);
        } catch {
          /* reintenta en la próxima vuelta */
        }
      }
      if (vivo) timer = setTimeout(consultar, 5000);
    };
    timer = setTimeout(consultar, 5000);
    return () => {
      vivo = false;
      clearTimeout(timer);
    };
  }, [refund, matchId]);

  // Pagado: ¿llegó a la wallet o quedó ACREDITADO en el contrato? Pasa si el
  // USDC rechazó el envío (la wallet en la blacklist de Circle, el token en
  // pausa); entonces el premio se retira desde /recover.
  useEffect(() => {
    if (claimState !== "done" || !address || !onchainEnabled || rankedFree) return;
    let vivo = true;
    escrow
      .creditedIn(settleTx as `0x${string}` | null, address as `0x${string}`)
      .then((credited) => vivo && setPrizeCredited(credited))
      .catch(() => {});
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claimState, address, settleTx]);

  // Al empezar, el tablero sube hasta la cabecera: en un celular los botones
  // para jugar quedaban debajo del borde de la pantalla.
  const boardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = playing ? boardRef.current?.getBoundingClientRect() : null;
    if (box && box.top > 0) boardRef.current?.scrollIntoView({ block: "start" });
  }, [playing]);

  if (!game) return null;

  // Mesa de plata con el pago on-chain apagado, o en un juego que no tiene mesas
  // de plata: pantalla honesta en vez de una partida "de 5 USDC" que en
  // realidad no cobra ni paga nada.
  if (moneyBlocked || seededPaid) {
    return (
      <div className="mx-auto max-w-2xl">
        <div className="win">
          <div className="win-title">
            <h1>{t("match.tableUnavailable")}</h1>
          </div>
          <div className="p-6 text-center">
            <p className="text-base text-(--color-text)">
              {seededPaid
                ? t("match.seededPaidBody", { game: t(`game.${game.id}.name`) })
                : t("match.tableUnavailableBody")}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <Link href={`${gamePath(game.id)}/match?bet=0`} className="btn3d btn3d--magenta">
                {t("match.playFreeInstead")}
              </Link>
              <Link href="/" className="btn3d btn3d--cyan">
                {t("home")}
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  function applyResult(v: MatchView) {
    const opp = v.opponent;
    const missed = noShowSide(v);
    setNoShow(missed);
    setRefund(v.refund ?? null);
    setNoRival(v.outcome === "draw" && !opp);
    setRivalScore(missed === "rival" ? null : opp ? (v.scores[opp] ?? 0) : 0);
    if (v.outcome === "draw") setOutcome("draw");
    else if (v.outcome && v.role === v.outcome) {
      setOutcome("win");
      applyPayment(v);
    } else setOutcome("lose");
    if (typeof v.rating === "number") {
      setRating(v.rating);
      setRatingDelta(v.ratingDelta ?? 0);
    }
    if (v.rivalReplay) setRivalReplay(v.rivalReplay);
    if (v.secret) setRivalSecret(v.secret);
    // El compromiso del árbitro: decidida, la partida en vivo tiene que
    // publicar el secreto que prometió al emparejar, y ese secreto tiene que
    // explicar todo lo que nos reveló. Sin secreto (o sin hash), también alarma.
    if (live && !liveSecretHolds(v.secret, secretHash, liveRevealsRef.current)) {
      setSecretMismatch(true);
    }
  }

  /** Lo que la vista del GANADOR dice del cobro. La firma del árbitro sale
   *  recién cuando la decisión quedó guardada (puede llegar en una consulta
   *  posterior); el ganador la conserva para el botón de respaldo. Y desde la
   *  v2 liquida el árbitro: `settleTx` es su pago; "external", que la pagó otro
   *  con la misma firma (el botón de respaldo, por ejemplo); "refunded" o
   *  "expired", que terminó en reembolso. */
  function applyPayment(v: MatchView) {
    if (v.signature && v.winner && v.signatureDeadline !== undefined) {
      setWinnerSig(v.signature);
      setWinnerAddr(v.winner);
      setWinnerDeadline(v.signatureDeadline);
      // Y la PERSISTIMOS: si el ganador se va antes de ver el pago, puede
      // reclamar el premio desde /recover (antes solo vivía en memoria).
      if (address && onchainEnabled && bet > 0 && role) {
        rememberWin(
          address,
          { matchId: v.matchId as `0x${string}`, game: game!.id, bet, role },
          v.signature as `0x${string}`,
          v.winner as `0x${string}`,
          v.signatureDeadline,
        );
      }
    }
    if (v.settleTx) {
      setSettleTx(v.settleTx);
      setClaimState("done");
    } else if (v.settleOutcome === "external") {
      setClaimState("done");
    } else if (v.settleOutcome === "refunded" || v.settleOutcome === "expired") {
      setClaimState("refunded");
    }
    setRefund(v.refund ?? null);
  }

  // UNA sola acción para entrar a la partida: aprueba el USDC (solo la 1ra vez;
  // si ya hay allowance suficiente, no pide nada) y enseguida abre (p1) o se une
  // (p2) depositando. Así el jugador no pasa por dos pantallas separadas.
  async function doFund() {
    if (!matchId || !address) return;
    setDepositErr(null);
    // Sin el asiento del árbitro no se puede depositar (el contrato lo exige).
    // No debería faltar en una mesa de plata; si falta, avisamos y no seguimos.
    if (!seatSig || !seatTerms) {
      setDepositErr({ key: "match.depositNoSeat" });
      return;
    }
    let mid = matchId as `0x${string}`;
    let myRole = role;
    let seat = seatSig as `0x${string}`;
    let terms = seatTerms;
    // ¿Ya deposité? Pasa en un reintento tras un fallo de red DESPUÉS de minar
    // el depósito: sin este chequeo, open()/join() revertirían ("match exists"
    // / "not open") y el botón quedaría fallando para siempre. Si ya pagué, no
    // re-cobro: sigo directo a jugar. Mira mi dirección, no mi rol (F4).
    async function alreadyDeposited(id: `0x${string}`): Promise<boolean> {
      try {
        return depositedBy(await escrow.readMatch(id), address!);
      } catch {
        return false; // si no se puede leer el estado, seguimos con el depósito normal
      }
    }
    try {
      // El botón queda ocupado mientras pregunta. Todavía no se sabe si va a
      // ser un paso o dos: "Paso 1 de 2" sería mentira con una wallet que
      // aprueba y deposita junto.
      setFunding("preparing");
      if (await alreadyDeposited(mid)) {
        setDeposited(true);
        return;
      }
      // ANTES DE DEPOSITAR, una última pregunta al árbitro:
      //  - Solo se empareja con quien ya depositó (W3): si otro llegó casi a la
      //    vez y ya abrió, nos sienta con él en vez de dejar dos partidas
      //    abiertas esperando a un tercero.
      //  - El asiento llega firmado de nuevo: si se rotó la llave del árbitro
      //    (W8), el que teníamos ya no lo acepta el contrato.
      // Si falla, se sigue con la partida y el asiento que ya teníamos.
      const auth = mmAuthRef.current;
      if (auth && Date.now() - auth.ts < MATCHMAKE_AUTH_TTL_MS - 60_000) {
        try {
          const v = await matchmake(game!.id, bet, pidRef.current, auth);
          if (v.role && v.seatSig && v.fundDeadline !== undefined && v.playDeadline !== undefined) {
            seat = v.seatSig as `0x${string}`;
            terms = { fundDeadline: v.fundDeadline, playDeadline: v.playDeadline };
            setSeatSig(v.seatSig);
            setSeatTerms(terms);
            if (v.matchId !== mid) {
              mid = v.matchId as `0x${string}`;
              myRole = v.role;
              setMatchId(v.matchId);
              setSeed(v.seed ?? null);
              setLive(v.live === true);
              setSecretHash(v.secretHash ?? null);
              setRole(myRole);
            }
          }
        } catch {
          /* se sigue con la partida que ya teníamos */
        }
      }

      // Recordamos la partida ANTES de pagar. El depósito puede MINARSE y aun así
      // fallar la espera del recibo (RPC lento en testnet): si recordáramos
      // después, la partida quedaría pagada on-chain pero invisible para /recover
      // y el USDC atrapado. Es idempotente y solo local; la verdad vive on-chain
      // (si el usuario cancela la firma, /recover la muestra como "unknown", inocua).
      rememberMatch(address, {
        matchId: mid,
        game: game!.id,
        bet,
        role: myRole === "p2" ? "p2" : "p1",
        ts: Date.now(),
      });

      // ¿Ya deposité en ESTA partida (la nueva, si cambió)?
      if (await alreadyDeposited(mid)) {
        setDeposited(true);
        return;
      }

      // UN SOLO PEDIDO cuando la wallet sabe hacer un lote atómico (EIP-5792:
      // MetaMask con cuenta inteligente y otras): aprobar y depositar juntos.
      // Con dos pedidos seguidos, conectado por el QR, el segundo quedaba
      // trabado en el celular. Las demás wallets siguen con los dos pasos.
      const owner = address as `0x${string}`;
      if ((await escrow.needsApproval(owner, bet)) && (await escrow.canFundAtOnce(owner))) {
        setFunding("batch");
        await escrow.fundAtOnce({
          owner,
          betUsdc: bet,
          role: myRole === "p2" ? "p2" : "p1",
          matchId: mid,
          seatSig: seat,
          terms,
        });
        setDeposited(true);
        return;
      }

      // 1) Allowance (gratis salvo la primera vez de la wallet).
      setFunding("approving");
      await escrow.approveStake(address as `0x${string}`, bet);
      // 2) Depósito: el 1ro ABRE la partida, el 2do se UNE a la que abrió el rival.
      //    Cada uno presenta su asiento (firma del árbitro) para que el contrato
      //    lo acepte: sin él, open/join revierten "bad seat".
      setFunding("depositing");
      if (myRole === "p2") {
        await escrow.join(mid, bet, seat);
      } else {
        await escrow.open(mid, bet, seat, terms);
      }
      setDeposited(true);
    } catch (e) {
      setDepositErr(failureText("sign", e));
    } finally {
      setFunding("");
    }
  }

  // Cobrar a mano: el RESPALDO por si el pago del árbitro tarda. Si el árbitro
  // ya pagó, `claim` lo ve en la cadena y no manda nada.
  async function doClaim() {
    if (!matchId || !winnerSig || !winnerAddr || winnerDeadline === null) return;
    setClaimState("claiming");
    try {
      await escrow.claim(
        matchId as `0x${string}`,
        winnerAddr as `0x${string}`,
        winnerDeadline,
        winnerSig as `0x${string}`,
      );
      setClaimState("done");
    } catch {
      setClaimState("error");
    }
  }

  function simulate(score: number) {
    const rival = Math.max(0, Math.round(score * (0.6 + Math.random() * 0.9)));
    setRivalScore(rival);
    setOutcome(score > rival ? "win" : score < rival ? "lose" : "draw");
  }

  async function finishMatch(score: number, replay?: unknown) {
    setPlaying(false);
    setYouScore(score);
    if (free) {
      setFreeDone(true);
      return;
    }
    // Guardamos el intento: si el envío falla (red/server), REINTENTAR lo
    // reenvía tal cual en vez de perder la corrida (clave con plata en juego).
    lastRunRef.current = { score, replay };
    if (offline || !matchId) {
      if (devMode) simulate(score);
      else setError("server");
      return;
    }
    setSubmitting(true);
    try {
      // Si hay wallet conectada, firmamos el envio (autenticacion). En móvil por
      // QR, esto abre la firma en el celular: el modal avisa que hay que ir ahí.
      let signature: string | undefined;
      if (address) {
        try {
          await ensureChain();
          signature = await signMessageAsync({
            message: scoreAuthMessage(matchId, pidRef.current, score),
          });
        } catch {
          // Canceló (o no vio) la firma en su wallet. En producción el árbitro
          // la exige: avisamos la verdad ("cancelaste la firma") con REINTENTAR,
          // en vez de enviar sin firma, rebotar y culpar falsamente al servidor.
          if (!devMode) {
            setError("sign");
            return;
          }
          /* en dev se envia sin firma */
        }
      }
      const v = await submitScore(matchId, pidRef.current, score, replay, signature);
      if (v.status === "settled" || v.status === "draw") applyResult(v);
      else setWaiting(true);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (/rules version mismatch/i.test(msg)) setError("rules");
      else if (devMode) simulate(score);
      else setError("server");
    } finally {
      setSubmitting(false);
    }
  }

  // Fin de un intento EN VIVO: el árbitro ya tiene el puntaje (no hay envío ni
  // firma). Decidida, se muestra el resultado; si no, a esperar al rival.
  async function finishLive(score: number, reveals: number[] | null) {
    setPlaying(false);
    setYouScore(score);
    if (reveals) liveRevealsRef.current = reveals;
    const store = liveStore();
    if (store) forgetLiveMatch(store, game!.id, bet, pidRef.current);
    if (!matchId) return;
    try {
      const v = await getMatch(matchId, pidRef.current);
      if (v.status === "settled" || v.status === "draw") applyResult(v);
      else setWaiting(true);
    } catch {
      setWaiting(true); // el sondeo de la espera reintenta
    }
  }

  async function tryBot() {
    if (!matchId) return;
    try {
      const v = await playBot(matchId);
      if (v.status === "settled" || v.status === "draw") {
        applyResult(v);
        setWaiting(false);
      }
    } catch {
      /* noop */
    }
  }

  // RENDICIÓN REAL: al abandonar, se envía un puntaje 0 verificable (replay
  // vacío con la semilla de la partida). Así el árbitro decide YA y el rival
  // gana y cobra en minutos — que es lo que el texto de abandono promete. Sin
  // esto, el árbitro nunca se enteraba y el rival quedaba esperando ~2 horas
  // hasta el reembolso por expiración. Best-effort: si falla (red caída, firma
  // cancelada), la partida expira y se reembolsa como antes.
  async function submitForfeit() {
    if (!matchId || (seed === null && !live)) return;
    // v2+: hay que declarar `v` o el guard de versión del árbitro rechaza
    // hasta la propia rendición (espejo exacto de emptyReplay en el server:
    // apps/server/src/agent-runner.ts). En vivo va sin semilla.
    const emptyReplay = forfeitReplay(game!.id, seed, RULES_V[gameId] ?? 1);
    if (live) {
      const store = liveStore();
      if (store) forgetLiveMatch(store, game!.id, bet, pidRef.current);
    }
    try {
      let signature: string | undefined;
      if (address) {
        await ensureChain();
        signature = await signMessageAsync({
          message: scoreAuthMessage(matchId, pidRef.current, 0),
        });
      }
      await submitScore(matchId, pidRef.current, 0, emptyReplay, signature);
    } catch {
      /* best-effort: sin aviso al árbitro, queda el reembolso por expiración */
    }
  }

  function handleExit() {
    // ANTES DE IRSE, EL CASO QUE COSTABA PLATA: `playing` recién se enciende
    // cuando el jugador toca EMPEZAR dentro del juego, así que entre el depósito
    // exitoso y el primer click el flag es false y esta función se iba al home
    // en silencio — con el USDC ya comprometido en el contrato y sin que nadie
    // le dijera que /recover existe. Era el único punto del producto donde se
    // compromete dinero sin confirmación.
    if (deposited && outcome === null && !playing) {
      if (!window.confirm(t("match.confirmExitDeposited"))) return;
      router.push(lp("/recover"));
      return;
    }
    if (free || !playing || outcome !== null) {
      router.push(lp("/"));
      return;
    }
    if (!window.confirm(t("match.confirmExit"))) return;
    setPlaying(false);
    setForfeit(true);
    setRivalScore(youScore ?? 0);
    setOutcome("lose");
    void submitForfeit();
  }

  // REINTENTAR tras un error: si ya jugamos, reenvía el puntaje guardado; si
  // el error fue antes (firma o emparejamiento), vuelve a buscar rival.
  function retryAfterError() {
    setError(null);
    if (matchId && lastRunRef.current) {
      finishMatch(lastRunRef.current.score, lastRunRef.current.replay);
    } else {
      setRetry((r) => r + 1);
    }
  }

  function replayFree() {
    setSeed(rnd());
    setRound((r) => r + 1);
    setYouScore(null);
    setFreeDone(false);
    setPlaying(false);
  }

  // `strict` = mesa de plata. Ahí no hay pausa y la simulación se pone al día
  // después de un alt-tab, así que irse de la pestaña deja de ser gratis.
  // Solo en mesas de plata porque son las únicas que exigen depósito on-chain.
  // Esto rige para quien juega desde este navegador: un agente headless también
  // puede sentarse a una mesa de plata (el SDK deposita solo), pero juega por
  // su lado, en vivo y sin pestañas.
  const gameProps = { onStarted: () => setPlaying(true), strict: needsDeposit };

  // EN VIVO: el juego (FlappyGame, RacingGame, InvadersGame) abre el intento con su firma (la
  // del puntaje final ya no hace falta: siguen siendo dos firmas por partida) y
  // compromete jugadas con el token del intento.
  const liveController: LiveController | undefined =
    live && matchId
      ? {
          async open() {
            let auth: { signature: string; ts: number } | undefined;
            if (address) {
              try {
                await ensureChain();
                const ts = Date.now();
                const signature = await signMessageAsync({
                  message: liveStartAuthMessage(matchId, pidRef.current, ts),
                });
                auth = { signature, ts };
              } catch (e) {
                if (!devMode) throw new LiveOpenError("sign", e);
                /* en dev se juega sin firma */
              }
            }
            let s;
            try {
              s = await liveStart(matchId, pidRef.current, auth);
            } catch (e) {
              throw new LiveOpenError("server", e);
            }
            if (s.over) {
              // Este intento ya se cerró (otra pestaña, o volvió después): no
              // hay nada que jugar, se va directo al resultado.
              void finishLive(s.score, null);
              throw new LiveOpenError("done");
            }
            liveTokenRef.current = s.token;
            const store = liveStore();
            // Sin el hash del compromiso no se podría comprobar el secreto al
            // retomar: esa partida no se recuerda (y al decidirse, alarma).
            if (store && secretHash) {
              rememberLiveMatch(store, game.id, bet, pidRef.current, { matchId, secretHash });
            }
            return s;
          },
          commit: (c) => liveCommit(matchId, pidRef.current, { ...c, token: liveTokenRef.current }),
          describeError(e) {
            if (e instanceof LiveOpenError) {
              if (e.stage === "done") return { key: "match.liveAlreadyPlayed" };
              return failureText(e.stage, e.original);
            }
            return failureText("server", e);
          },
        }
      : undefined;

  // ¿Hay un premio ganado que TODAVÍA no se pagó? Mientras lo haya, "Cobrar" es
  // la única acción destacada del modal: "Revancha"/"Inicio" bajan a enlaces
  // secundarios. Sin esto competían dos botones magenta y un toque en "Revancha"
  // cerraba el modal. Desde la v2 el árbitro paga solo (y la firma queda
  // guardada para /recover), así que esto dura lo que tarda su pago.
  const prizePending = awaitingPayment;

  return (
    <div className="mx-auto max-w-2xl">
      <button onClick={handleExit} className="volver">
        {t("match.exit")}
      </button>

      {/* Marcador */}
      <div className="win mt-3">
        <div className="win-title">
          <h1>
            {t(`game.${game.id}.name`).toUpperCase()} ·{" "}
            {free ? t("match.modeFree") : rankedFree ? t("match.freeLadder") : `${bet} USDC`}
          </h1>
          {free ? (
            <span className="chip chip--live">{t("match.gratis")}</span>
          ) : rankedFree ? (
            <span className="chip chip--live">{t("match.rankedChip")}</span>
          ) : (
            <span className="chip chip--money">{t("match.pot", { n: payout.pot })}</span>
          )}
        </div>
        {!free && (
          <div className="flex items-center justify-between p-4">
            <ScoreSide label={t("match.you")} score={youScore} />
            <span className="font-pixel text-base text-(--color-gold) blink">VS</span>
            <ScoreSide label={t("match.rival")} score={rivalScore} right />
          </div>
        )}
        {free && (
          <p className="px-4 py-3 text-center text-base text-(--color-muted)">
            {t("match.freeIntro")}
          </p>
        )}
      </div>

      {/* Area de juego */}
      <div ref={boardRef} className="win mt-4 scroll-mt-16">
        <div className="win-title win-title--cyan">
          <h2>{t("match.board")}</h2>
        </div>
        <div className="p-5">
          {error ? (
            <div className="py-8 text-center">
              <p role="alert" className="text-base font-medium text-(--color-lose)">
                {error === "sign"
                  ? t("match.signCancelled")
                  : error === "rules"
                    ? t("err.rulesVersion")
                    : error === "tablesClosed"
                      ? t("err.tablesClosed")
                      : error === "noUsdc"
                        ? t("err.noUsdc", { stake: bet })
                        : error === "paidFull"
                          ? t("err.paidFull")
                          : t("match.error")}
              </p>
              {error === "noUsdc" && !IS_MAINNET && (
                <p className="mt-2 text-sm">
                  <Link href="/faucet" className="text-(--color-accent-2) hover:underline">
                    {t("match.faucetLink")}
                  </Link>
                </p>
              )}
              <button
                onClick={error === "rules" ? () => window.location.reload() : retryAfterError}
                className="btn3d btn3d--magenta mt-5"
              >
                {t("match.retry")}
              </button>
            </div>
          ) : needsWallet ? (
            <div className="py-8 text-center">
              {/* En la ladder gratis no hay depósito: el texto lo dice (la wallet
                  es solo para firmar y rankear). En mesas de plata, el de siempre. */}
              <p className="text-base font-medium text-(--color-accent-2)">
                {rankedFree ? t("match.connectFirstFree") : t("match.connectFirst")}
              </p>
              <button onClick={connect} className="btn3d btn3d--magenta mt-5">
                {t("connect")}
              </button>
              {/* PUERTA PARA CURIOSOS: probar el juego SIN wallet, en modo práctica
                  (offline, sin ranking). Recarga limpia con ?free=1: el estado del
                  emparejamiento no es re-entrante (mismo patrón que la revancha). */}
              {rankedFree && (
                <p className="mt-4">
                  <button
                    onClick={() => window.location.assign(lp(`${gamePath(gameId)}/match?free=1`))}
                    className="volver"
                  >
                    <PixelIcon name="gamepad" className="mr-2" />
                    {t("match.guestBtn")}
                  </button>
                </p>
              )}
            </div>
          ) : !mounted ? (
            <p role="status" className="py-10 text-center text-base text-(--color-muted-2)">
              {t("loading")}
            </p>
          ) : seed === null && !live ? (
            <div className="py-10 text-center">
              {awaitingWallet ? (
                <>
                  <p className="text-base font-medium text-(--color-accent-2)">
                    {t("match.confirmInWallet")}
                  </p>
                  <p className="mx-auto mt-3 max-w-sm text-sm text-(--color-muted-2)">
                    {t("match.confirmInWalletHint")}
                  </p>
                  {walletStuck && (
                    <>
                      <p className="mx-auto mt-5 max-w-sm text-sm text-(--color-muted-2)">
                        {t("match.walletStuck")}
                      </p>
                      <button onClick={reconnectWallet} className="btn3d btn3d--magenta mt-4">
                        {t("match.reconnect")}
                      </button>
                    </>
                  )}
                </>
              ) : (
                <>
                  <p className="text-base font-medium text-(--color-accent-2)">
                    {t("match.connecting")}
                  </p>
                  {slowHint && (
                    <p className="mx-auto mt-3 max-w-sm text-sm text-(--color-muted-2)">
                      {t("match.waking")}
                    </p>
                  )}
                </>
              )}
            </div>
          ) : needsDeposit && !deposited ? (
            <div className="py-6 text-center">
              <p className="font-pixel text-px16 uppercase text-(--color-gold)">
                {t("match.playTitle")}
              </p>
              <p className="mx-auto mt-3 max-w-sm text-base leading-relaxed text-(--color-muted)">
                {role === "p2" ? t("match.joinHint", { bet }) : t("match.openHint", { bet })}
              </p>
              <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-(--color-muted-2)">
                {t("match.agentNotice")}
              </p>
              <button
                onClick={doFund}
                disabled={funding !== ""}
                className="btn3d btn3d--magenta mt-5 w-full disabled:opacity-60"
              >
                {funding === "approving"
                  ? t("match.approving")
                  : funding !== ""
                    ? t("match.depositing")
                    : role === "p2"
                      ? t("match.joinBtn", { bet })
                      : t("match.openBtn", { bet })}
              </button>
              {funding !== "" ? (
                <>
                  {/* En qué paso está y dónde confirmar: antes decía "Listo para
                      jugar" con un texto genérico, y no se sabía si faltaba algo. */}
                  <p className="mt-3 text-sm font-medium text-(--color-accent-2)">
                    {funding === "preparing"
                      ? t("match.fundPreparing", { bet })
                      : funding === "batch"
                        ? t("match.fundBatch", { bet })
                        : funding === "approving"
                          ? t("match.fundStep1", { bet })
                          : t("match.fundStep2", { bet })}
                  </p>
                  <p className="mx-auto mt-1 max-w-sm text-sm text-(--color-muted-2)">
                    {t("match.confirmInWalletHint")}
                  </p>
                  {walletStuck && (
                    <>
                      <p className="mx-auto mt-4 max-w-sm text-sm text-(--color-muted-2)">
                        {t("match.walletStuck")}
                      </p>
                      <button onClick={reconnectWallet} className="btn3d btn3d--cyan mt-3">
                        {t("match.reconnect")}
                      </button>
                    </>
                  )}
                </>
              ) : depositErr ? (
                <>
                  <p className="mt-3 text-sm text-(--color-lose)">
                    {t(depositErr.key, depositErr.vars)}
                  </p>
                  {/* Causa típica del fallo en testnet: sin fichas de prueba. Atajo al faucet. */}
                  {!IS_MAINNET && (
                    <p className="mt-2 text-sm">
                      <Link href="/faucet" className="text-(--color-accent-2) hover:underline">
                        {t("match.faucetLink")}
                      </Link>
                    </p>
                  )}
                </>
              ) : null}
            </div>
          ) : game.id === "tetris" ? (
            <TetrisGame
              key={round}
              seed={seed!}
              {...gameProps}
              onFinish={(r: TetrisResult) => finishMatch(r.score, r.replay)}
            />
          ) : game.id === "flappy" ? (
            <FlappyGame
              key={round}
              {...(live ? { live: liveController } : { seed: seed! })}
              {...gameProps}
              // El árbitro cerró el intento: el puntaje ya está anotado, así que
              // "Salir" deja de ser una rendición.
              onAttemptClosed={() => setPlaying(false)}
              onFinish={(r: FlappyResult) =>
                r.live ? void finishLive(r.score, r.live.reveals) : finishMatch(r.score, r.replay)
              }
            />
          ) : game.id === "racing" ? (
            <RacingGame
              key={round}
              {...(live ? { live: liveController } : { seed: seed! })}
              {...gameProps}
              // El árbitro cerró el intento: el puntaje ya está anotado, así que
              // "Salir" deja de ser una rendición.
              onAttemptClosed={() => setPlaying(false)}
              onFinish={(r: RacingResult) =>
                r.live ? void finishLive(r.score, r.live.reveals) : finishMatch(r.score, r.replay)
              }
            />
          ) : game.id === "snake" ? (
            <SnakeGame
              key={round}
              seed={seed!}
              {...gameProps}
              onFinish={(r: SnakeResult) => finishMatch(r.score, r.replay)}
            />
          ) : game.id === "invaders" ? (
            <InvadersGame
              key={round}
              {...(live ? { live: liveController } : { seed: seed! })}
              {...gameProps}
              // El árbitro cerró el intento: el puntaje ya está anotado, así que
              // "Salir" deja de ser una rendición.
              onAttemptClosed={() => setPlaying(false)}
              onFinish={(r: InvadersResult) =>
                r.live ? void finishLive(r.score, r.live.reveals) : finishMatch(r.score, r.replay)
              }
            />
          ) : (
            <Game2048Component
              key={round}
              seed={seed!}
              {...gameProps}
              onFinish={(r: Result2048) => finishMatch(r.score, r.replay)}
            />
          )}
        </div>
      </div>

      {!free && (
        <p className="mt-3 text-center text-sm leading-relaxed text-(--color-muted-3)">
          {t(rankedFree ? "match.pairNoteFree" : "match.pairNote")}
        </p>
      )}

      {/* Enviando el puntaje: hay que confirmar la firma (clave en móvil por QR) */}
      {submitting && !waiting && outcome === null && (
        <Modal title={t("match.signing")}>
          <PixelIcon name="phone" px={4} className="text-(--color-accent-2)" />
          <p className="mt-4 text-base leading-relaxed text-(--color-muted-bright)">
            {t("match.signingBody")}
          </p>
        </Modal>
      )}

      {/* Esperando que el rival juegue (asincronico) */}
      {waiting && outcome === null && (
        <Modal title={t(rivalSeated ? "watch.playing" : "watch.waiting")}>
          <div className="relative mx-auto h-14 w-14">
            <span className="absolute inset-0 animate-spin rounded-full border-4 border-(--color-border) border-t-(--color-accent) motion-reduce:animate-none" />
          </div>
          <p className="mt-4 text-base text-(--color-muted-bright)">{t("match.waitingRival")}</p>
          <p className="mt-2 text-base text-(--color-muted-2)">
            {t("match.yourScore")}: <b className="text-(--color-gold)">{youScore}</b>
          </p>
          {/* En la ladder gratis no hace falta quedarse: la corrida espera rival
              hasta 3 días y el resultado aparece en la página de la partida. */}
          {rankedFree && matchId && (
            <>
              <p className="mt-3 text-sm leading-relaxed text-(--color-muted)">
                {t(
                  rivalSeated
                    ? "match.rivalSeated"
                    : youScore === 0
                      ? "match.waitingZero"
                      : "match.waitingFree",
                )}
              </p>
              <Link href={`/watch/${matchId}`} className="volver">
                {t("match.publicLink")}
              </Link>
            </>
          )}
          <div className="mt-5 flex flex-col gap-3">
            {/* El bot de práctica solo existe en desarrollo (en producción el
                árbitro lo rechaza; no mostramos un botón muerto). */}
            {devMode && (
              <button onClick={tryBot} className="btn3d btn3d--cyan w-full">
                {t("match.vsBot")}
              </button>
            )}
            <button onClick={() => router.push(lp("/"))} className="btn3d btn3d--magenta w-full">
              {t("home")}
            </button>
          </div>
        </Modal>
      )}

      {/* Resultado MODO LIBRE */}
      {freeDone && (
        <Modal title={t("result.exe")}>
          <div className="flex justify-center">
            <span className="pantalla h-16 w-16 rounded-sm">
              <GameIcon id={game.id} size={48} />
            </span>
          </div>
          <h3 className="font-pixel mt-4 text-px16 uppercase text-(--color-accent-2)">
            {t("match.freeHead")}
          </h3>
          <p className="mt-3 text-base text-(--color-muted-bright)">{t("match.yourScore")}</p>
          <p className="font-pixel mt-1 text-px32 text-(--color-gold)">{youScore}</p>
          {/* Sin mesas de plata (2048, Line Stacker, Snake), el paso siguiente es la
              rankeada gratis, no "jugar por USDC". */}
          <p className="mt-3 text-base leading-relaxed text-(--color-muted)">
            {hasPaidTables(game.id) ? t("match.freeUpsell") : t("match.freeUpsellRanked")}
          </p>
          <div className="mt-5 flex flex-col gap-3">
            {hasPaidTables(game.id) ? (
              <button
                onClick={() => router.push(lp(gamePath(gameId)))}
                className="btn3d btn3d--magenta w-full"
              >
                <PixelIcon name="bill" className="mr-2" />
                {t("match.playUsdc")}
              </button>
            ) : (
              <button
                onClick={() => window.location.assign(lp(`${gamePath(gameId)}/match?bet=0`))}
                className="btn3d btn3d--magenta w-full"
              >
                <PixelIcon name="play" className="mr-2" />
                {t("match.playFreeInstead")}
              </button>
            )}
            <div className="flex gap-3">
              <button onClick={replayFree} className="btn3d btn3d--cyan flex-1">
                {t("match.playAgain")}
              </button>
              <button onClick={() => router.push(lp("/"))} className="btn3d btn3d--cyan flex-1">
                {t("home")}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Resultado partida de plata */}
      {outcome !== null && (
        <Modal title={t("result.exe")}>
          <PixelIcon
            name={
              forfeit ? "flag" : outcome === "win" ? "trophy" : outcome === "lose" ? "skull" : "tie"
            }
            px={5}
            className={
              forfeit
                ? "text-(--color-muted-bright)"
                : outcome === "win"
                  ? "text-(--color-gold)"
                  : outcome === "lose"
                    ? "text-(--color-lose)"
                    : "text-(--color-text)"
            }
          />
          <h3
            className={`font-pixel mt-4 text-px16 uppercase ${
              outcome === "win"
                ? "text-(--color-win)"
                : outcome === "draw"
                  ? "text-(--color-text)"
                  : "text-(--color-lose)"
            }`}
          >
            {forfeit
              ? t("match.forfeit")
              : outcome === "win"
                ? t("match.win")
                : outcome === "lose"
                  ? t("match.lose")
                  : t("match.draw")}
          </h3>
          {secretMismatch && (
            <p className="mt-2 text-sm text-(--color-lose)">{t("match.liveSecretMismatch")}</p>
          )}

          {forfeit ? (
            <p className="mt-4 text-base leading-relaxed text-(--color-muted)">
              {t("match.forfeitText", { pot: payout.pot })}
            </p>
          ) : (
            <>
              <div className="mt-4 flex items-center justify-center gap-6 text-base">
                <div>
                  <div className="text-sm text-(--color-muted-2)">{t("match.you")}</div>
                  <div className="font-pixel text-base text-(--color-accent-2)">
                    {noShow === "you" ? "—" : youScore}
                  </div>
                </div>
                <div className="text-(--color-muted-3)">vs</div>
                <div>
                  <div className="text-sm text-(--color-muted-2)">{t("match.rival")}</div>
                  <div className="font-pixel text-base text-(--color-muted-bright)">
                    {rivalScore ?? "—"}
                  </div>
                </div>
              </div>
              {noShow && (
                <p className="mt-3 text-sm leading-relaxed text-(--color-muted)">
                  {t(noShow === "rival" ? "match.rivalNoShow" : "match.youNoShow")}
                </p>
              )}
              {rating !== null && (
                <p className="mt-3 text-sm text-(--color-muted)">
                  {t("lb.rating")}: <b className="text-(--color-gold)">{rating}</b>{" "}
                  <span className={ratingDelta >= 0 ? "text-(--color-win)" : "text-(--color-lose)"}>
                    ({ratingDelta >= 0 ? "+" : ""}
                    {ratingDelta})
                  </span>
                </p>
              )}
              {rivalReplay != null && !forfeit && (
                <button
                  onClick={() => setShowRival(true)}
                  className="btn3d btn3d--cyan mt-4 w-full"
                >
                  <PixelIcon name="play" className="mr-2" />
                  {t("match.watchRival")}
                </button>
              )}
              {rankedFree && (
                <p className="mt-4 text-sm leading-relaxed text-(--color-muted)">
                  {t(
                    hasPaidTables(game.id) ? "match.freeRankedNote" : "match.freeRankedNoteSeeded",
                  )}
                </p>
              )}
              {matchId && !offline && (
                <Link href={`/watch/${matchId}`} className="volver">
                  {t("match.publicLink")}
                </Link>
              )}
              {!rankedFree && (
                <div className="win mt-5">
                  <div className="win-title">
                    <span>{t("match.cashlog")}</span>
                  </div>
                  <div className="p-4 text-base">
                    {outcome === "win" && (
                      <>
                        <Money label={t("table.totalPot")} value={`${payout.pot} USDC`} />
                        <Money
                          label={t("table.fee", { pct: PLATFORM_FEE * 100 })}
                          value={`- ${payout.fee} USDC`}
                        />
                        <div className="my-2 border-t border-(--color-border)" />
                        <div className="flex justify-between">
                          <span className="text-(--color-muted)">{t("match.cobras")}</span>
                          <span className="font-pixel text-px16 text-(--color-win)">
                            {payout.prize} USDC
                          </span>
                        </div>
                      </>
                    )}
                    {outcome === "lose" && (
                      <p className="text-(--color-muted)">{t("match.loseText", { bet })}</p>
                    )}
                    {outcome === "draw" && (
                      <p className="text-(--color-muted)">
                        {t(noRival ? "match.noRivalText" : "match.drawText", { bet })}
                      </p>
                    )}
                    {outcome === "draw" && <RefundStatus refund={refund} t={t} />}
                  </div>
                </div>
              )}
              {outcome === "win" && !rankedFree && onchainEnabled && (
                <div className="mt-4">
                  {claimState === "done" ? (
                    <>
                      <p className="text-base font-medium text-(--color-win)">
                        {prizeCredited ? t("match.claimCredited") : t("match.claimDone")}
                      </p>
                      {prizeCredited && (
                        <Link
                          href="/recover"
                          className="mt-1 inline-block text-sm text-(--color-accent-2) underline"
                        >
                          {t("match.claimCreditedLink")}
                        </Link>
                      )}
                      {settleTx && (
                        <a
                          href={txUrl(settleTx)}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-1 block text-sm text-(--color-accent-2) underline"
                        >
                          {t("match.claimTx")}
                        </a>
                      )}
                    </>
                  ) : claimState === "refunded" ? (
                    refund === "pending" ? (
                      <RefundStatus refund={refund} t={t} />
                    ) : (
                      <p className="text-base text-(--color-muted)">{t("match.claimRefunded")}</p>
                    )
                  ) : (
                    <>
                      <p className="mb-3 text-sm text-(--color-muted)">{t("match.claimAuto")}</p>
                      {/* El respaldo necesita la firma, que llega recién guardada. */}
                      {winnerSig && (
                        <button
                          onClick={doClaim}
                          disabled={claimState === "claiming"}
                          className="btn3d btn3d--magenta w-full disabled:opacity-60"
                        >
                          {claimState === "claiming"
                            ? t("match.depositWait")
                            : t("match.claimBtn", { prize: payout.prize })}
                        </button>
                      )}
                      {claimState === "error" && (
                        <p className="mt-2 text-sm text-(--color-lose)">{t("match.claimErr")}</p>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          )}

          {prizePending ? (
            // Premio sin cobrar: no ofrecemos botones que compitan con "Cobrar".
            // Revancha/Inicio quedan como enlaces discretos (siguen disponibles,
            // pero no invitan a irse y perder la ganancia).
            <div className="mt-4 flex justify-center gap-5">
              {!forfeit && (
                <button
                  onClick={() => {
                    if (rankedFree) window.location.assign(lp(`${gamePath(gameId)}/match?bet=0`));
                    else router.push(lp(gamePath(gameId)));
                  }}
                  className="min-h-11 px-2 text-sm font-medium text-(--color-muted-2) hover:text-(--color-muted-bright) hover:underline"
                >
                  {t("match.rematch")}
                </button>
              )}
              <button
                onClick={() => router.push(lp("/"))}
                className="min-h-11 px-2 text-sm font-medium text-(--color-muted-2) hover:text-(--color-muted-bright) hover:underline"
              >
                {t("home")}
              </button>
            </div>
          ) : (
            <div className="mt-5 flex gap-3">
              {!forfeit && (
                <button
                  onClick={() => {
                    // Revancha gratis: recarga limpia de la misma URL (el estado
                    // del emparejamiento no es re-entrante). De plata: a la mesa.
                    if (rankedFree) window.location.assign(lp(`${gamePath(gameId)}/match?bet=0`));
                    else router.push(lp(gamePath(gameId)));
                  }}
                  className="btn3d btn3d--magenta flex-1"
                >
                  {t("match.rematch")}
                </button>
              )}
              <button onClick={() => router.push(lp("/"))} className="btn3d btn3d--cyan flex-1">
                {t("home")}
              </button>
            </div>
          )}
        </Modal>
      )}

      {/* Replay del rival (feedback rico: mirá cómo jugó para aprender) */}
      {showRival && rivalReplay != null && (
        <Modal title={t("match.rivalRun")}>
          <ReplayPlayer game={game.id} replay={rivalReplay} secret={rivalSecret ?? undefined} />
          <button onClick={() => setShowRival(false)} className="btn3d btn3d--magenta mt-4 w-full">
            {t("close")}
          </button>
        </Modal>
      )}
    </div>
  );
}

function Modal({ title, children }: { title: string; children: React.ReactNode }) {
  // El contenedor era `flex items-center` SIN scroll: cuando el contenido pasaba
  // el alto de la pantalla se desbordaba para arriba Y para abajo, y nada de eso
  // era alcanzable. El modal de victoria (emoji + marcador + rating + tarjeta de
  // pozo + COBRAR + revancha) pasa los 600px: en un celular chico no había forma
  // de llegar al botón de cobrar el premio.
  //
  // `items-start` + `my-auto` centra cuando entra y deja scrollear cuando no.
  // No se cierra por Escape ni por backdrop a propósito: acá se muestra el
  // resultado de una partida con plata y la salida tiene que ser explícita.
  //
  // El foco entra al abrir, no se escapa con Tab y vuelve a donde estaba al
  // cerrar. No es un <dialog> del navegador (Dialog.tsx) porque taparía la
  // ventana de la wallet, que se abre desde acá.
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => before?.focus?.();
  }, []);
  function keepFocus(e: React.KeyboardEvent) {
    if (e.key !== "Tab" || !ref.current) return;
    const items = ref.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled])");
    const first = items[0];
    const last = items[items.length - 1];
    const now = document.activeElement;
    if (!first) e.preventDefault();
    else if (e.shiftKey && (now === first || now === ref.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && now === last) {
      e.preventDefault();
      first.focus();
    }
  }
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto overscroll-contain bg-(--color-scrim) p-4">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        onKeyDown={keepFocus}
        className="win my-auto w-full max-w-sm outline-none"
      >
        <div className="win-title">
          <h2 id={id}>{title}</h2>
        </div>
        <div className="p-6 text-center">{children}</div>
      </div>
    </div>
  );
}

function ScoreSide({
  label,
  score,
  right,
}: {
  label: string;
  score: number | null;
  right?: boolean;
}) {
  return (
    <div className={`flex items-center gap-3 ${right ? "flex-row-reverse" : ""}`}>
      <div
        className={`font-pixel flex h-12 w-12 items-center justify-center rounded-md border border-(--color-border) bg-(--color-surface-2) text-px16 ${
          right ? "text-(--color-muted-2)" : "text-(--color-accent)"
        }`}
      >
        {right ? "P2" : "P1"}
      </div>
      <div className={right ? "text-right" : ""}>
        <div className="rotulo text-(--color-muted-2)">{label}</div>
        <div className="font-pixel text-base text-(--color-gold)">{score ?? "--"}</div>
      </div>
    </div>
  );
}

function Money({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between py-1">
      <span className="text-(--color-muted-2)">{label}</span>
      <span className="text-(--color-text)">{value}</span>
    </div>
  );
}

/** Dónde está el reembolso de una mesa de plata (W4): en camino, con el
 *  atajo a /recover por si tarda, o ya de vuelta en la wallet. */
function RefundStatus({
  refund,
  t,
}: {
  refund: "pending" | "done" | "none" | null;
  t: (key: string, vars?: Record<string, string | number>) => string;
}) {
  if (refund === "pending") {
    return (
      <p className="mt-2 text-sm text-(--color-muted)">
        {t("match.refundPending")}{" "}
        <Link href="/recover" className="text-(--color-accent-2) underline">
          {t("nav.recover")}
        </Link>
      </p>
    );
  }
  if (refund === "done") {
    return <p className="mt-2 text-sm text-(--color-win)">{t("match.refundDone")}</p>;
  }
  return null;
}
