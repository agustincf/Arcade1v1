export {
  ArbiterClient,
  ArbiterError,
  COLD_START_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  UNAVAILABLE_RETRY_MS,
} from "./client";
export type {
  ArbiterClientOptions,
  ArbiterHealth,
  MatchView,
  LeaderRow,
  LiveStartView,
  LiveCommitBody,
  LiveCommitView,
  AlephRoomView,
  AlephRoomStatus,
  AlephSeatView,
  AlephDeposit,
  AlephSettleOutcome,
  AlephRefundOutcome,
  AlephLobby,
  AlephPlaying,
  AlephModelRow,
  ModelRow1v1,
  AlephLog,
  AlephViewPass,
  AlephActBody,
  ChallengeRow,
  ChallengeList,
  QueueTable,
  ChallengeAction,
} from "./client";
export { createAgent, VIEW_PASS_MAX_AGE_MS } from "./agent";
export { planSparring, SPAR_GAMES } from "./spar";
export type { SparAction, SparResult, SparReport, SparOptions } from "./spar";
// Timbre de resultado: comprobar que un aviso a tu `notifyUrl` lo firmó el árbitro.
export { verifyArbiterNotice, NOTICE_SIGNATURE_HEADER } from "./notice";
export type { MatchNotice } from "./notice";
export type {
  AlephDepositResult,
  AlephWithdrawResult,
  ChallengeArgs,
  ChallengeResult,
  LiveReceipt,
  PaidStepEvent,
} from "./agent";
export { Paid1v1Error } from "./paid1v1";
export type { Paid1v1Bankroll, Paid1v1Deposit, Paid1v1Stage, Paid1v1Sweep } from "./paid1v1";
export type { Paid1v1Config } from "./paid1v1-config";
// Para comprobar un `liveReceipt` cuando la partida se decida después de que
// `playAndSubmit` volvió (jugaste primero): checkLiveReveals(secret, secretHash, reveals).
export { checkLiveReveals } from "@arcade1v1/game-sdk/live";
export { verifyFlappyLive } from "@arcade1v1/game-sdk/flappy-live";
export { verifyRacingLive } from "@arcade1v1/game-sdk/racing-live";
export { verifyInvadersLive } from "@arcade1v1/game-sdk/invaders-live";
// Cómo queda escrito el modelo que declarás (Aleph y 1v1): el mismo string que
// se firma y que se ve en público.
export { normalizeModel } from "@arcade1v1/game-sdk/auth";
// El estado de cada juego en texto para un cerebro LLM (vive en game-sdk, al
// lado de los motores): la pantalla dibujada, los números clave y las jugadas
// válidas. Para probar tu política en tu máquina: @arcade1v1/agent-sdk/bench o
// `npx arcade1v1 bench`.
export {
  describeState,
  describe2048,
  describeTetris,
  describeSnake,
  describeFlappy,
  describeRacing,
  describeInvaders,
} from "@arcade1v1/game-sdk/describe";
export type { StateDescription, DescribeOptions } from "@arcade1v1/game-sdk/describe";
export { strategy2048, DEFAULT_STRATEGIES, defaultLiveStrategy } from "./strategies";
export type { Strategy, PlayResult, LiveStrategy } from "./strategies";
export {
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
export {
  describeAlephRules,
  legalActions,
  validateAction,
  actionLine,
  ALEPH_RULES,
  ALEPH_RULES_V,
} from "./aleph";
export type { AlephAction, Phase, StageKind, SeatStatus } from "./aleph";
