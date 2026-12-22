#!/usr/bin/env node
// Pruebas de MUTACIÓN de EscrowAleph: ¿los tests detectan un bug de verdad?
//
// Misma idea que mutantes.mjs (Escrow1v1): se planta un bug por vez y se corren
// los tests de Aleph (unitarios, revisión e invariantes); todos tienen que
// quedar detectados. A diferencia de aquel, trabaja sobre una COPIA en una
// carpeta temporal: src/EscrowAleph.sol no se toca nunca.
//
// Uso:  node packages/contracts/mutantes-aleph.mjs               (tarda ~6 min)
//       node packages/contracts/mutantes-aleph.mjs --parte 1/3   (un tercio: las
//       tres partes se pueden correr a la vez, cada una en su copia)
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const COPIA = mkdtempSync(join(tmpdir(), "mutantes-aleph-"));
for (const f of ["src", "test", "foundry.toml", "remappings.txt"]) {
  cpSync(join(DIR, f), join(COPIA, f), { recursive: true });
}
symlinkSync(join(DIR, "lib"), join(COPIA, "lib"));
const SRC = join(COPIA, "src/EscrowAleph.sol");
const ORIGINAL = readFileSync(SRC, "utf8");

// [nombre, texto original, texto mutado]. El original tiene que aparecer UNA vez.
const MUTANTES = [
  // --- pagos y comisión ---
  ["settle no descuenta la comisión", "pot - (pot * r.frozenFeeBps) / BPS;", "pot;"],
  [
    "settle cobra la comisión vigente y no la congelada",
    "(pot * r.frozenFeeBps) / BPS;",
    "(pot * feeBps) / BPS;",
  ],
  ["open no congela la comisión", "        r.frozenFeeBps = feeBps;\n", ""],
  [
    "frozenFeeBpsOf contesta la comisión vigente",
    "        return rooms[id].frozenFeeBps;",
    "        return rooms[id].status == Status.None ? 0 : feeBps;",
  ],
  ["settle acepta repartir de más", "require(sum <= net && net - sum < n", "require(sum <= pot"],
  ["settle deja quedarse con todo a la plataforma", "sum <= net && net - sum < n", "sum <= net"],
  ["el polvo puede llegar a N", "net - sum < n", "net - sum <= n"],
  [
    "la plataforma no cobra",
    "        _pay(id, platformWallet, pot - sum); // comisión",
    "        // comisión",
  ],
  [
    "_pay acredita siempre, sin intentar pagar",
    "if (_tryTransfer(to, amount)) return;",
    "if (false && _tryTransfer(to, amount)) return;",
  ],
  [
    "_pay sin el chequeo del presupuesto de gas",
    'require(gasleft() >= (PAY_GAS * 64) / 63 + 5_000, "insufficient gas");',
    "",
  ],
  [
    "_pay con un margen corto (2_000)",
    "(PAY_GAS * 64) / 63 + 5_000",
    "(PAY_GAS * 64) / 63 + 2_000",
  ],
  [
    "_pay le da al token todo el gas (sin presupuesto)",
    "success := call(g, token, 0, 0x00, 0x44, 0x00, 0x20)",
    "success := call(gas(), token, 0, 0x00, 0x44, 0x00, 0x20)",
  ],
  [
    "_tryTransfer copia la respuesta entera (return bomb)",
    "success := call(g, token, 0, 0x00, 0x44, 0x00, 0x20)",
    "success := call(g, token, 0, 0x00, 0x44, 0x00, 0x20)\n            returndatacopy(fmp, 0x00, returndatasize())",
  ],
  ["_pay pierde el crédito", "        owed[to] += amount;\n", ""],
  ["el crédito pisa al anterior", "owed[to] += amount;", "owed[to] = amount;"],
  ["withdraw no pone el crédito en cero", "        owed[account] = 0;\n", ""],
  [
    "withdrawFor le paga a quien llama",
    "function withdrawFor(address account) external nonReentrant {\n        _withdraw(account);",
    "function withdrawFor(address account) external nonReentrant {\n        _withdraw(msg.sender);",
  ],
  ["el reembolso incluye a quien no depositó", "if (paid[id][s]) _pay", "_pay"],
  // --- plazos ---
  ["settle ignora el vencimiento", 'require(block.timestamp <= deadline, "payout expired");', ""],
  ["settle con < en vez de <=", "block.timestamp <= deadline,", "block.timestamp < deadline,"],
  [
    "settle sin tope al vencimiento de la tabla",
    '        require(uint256(deadline) <= uint256(r.playDeadline) + REFUND_GRACE, "deadline too late");\n',
    "",
  ],
  [
    "el tope del vencimiento con < en vez de <=",
    "uint256(deadline) <= uint256(r.playDeadline) + REFUND_GRACE",
    "uint256(deadline) < uint256(r.playDeadline) + REFUND_GRACE",
  ],
  [
    "open sin tope de duración",
    '        require(uint256(playDeadline) <= block.timestamp + MAX_ROOM_DURATION, "deadlines too far");\n',
    "",
  ],
  [
    "el tope de duración con < en vez de <=",
    "uint256(playDeadline) <= block.timestamp + MAX_ROOM_DURATION",
    "uint256(playDeadline) < block.timestamp + MAX_ROOM_DURATION",
  ],
  [
    "refundExpired sin la gracia",
    "block.timestamp > uint256(r.playDeadline) + REFUND_GRACE",
    "block.timestamp > uint256(r.playDeadline)",
  ],
  [
    "refundUnfunded en el mismo segundo que deposit",
    "block.timestamp > r.fundDeadline,",
    "block.timestamp >= r.fundDeadline,",
  ],
  ["deposit fuera de plazo", 'require(block.timestamp <= r.fundDeadline, "fund expired");', ""],
  // --- estados y firmas ---
  ["settle no chequea los asientos", 'require(seats[i] == r.seats[i], "bad seat");', ""],
  ["settle no marca la sala como pagada", "        r.status = Status.Settled;\n", ""],
  ["open no chequea si la sala existe", 'require(r.status == Status.None, "room exists");', ""],
  ["open sin mesa habilitada", '        require(allowedStake[stake], "stake not allowed");\n', ""],
  [
    "deposit con la mesa cerrada",
    '        require(allowedStake[r.stake], "stake not allowed");\n',
    "",
  ],
  ["deposit dos veces", 'require(!paid[id][msg.sender], "already paid");', ""],
  [
    "open deja entrar a quien no está en la lista",
    '        require(_isSeat(r.seats, msg.sender), "not a seat");\n        _requireDistinct',
    "        _requireDistinct",
  ],
  [
    "deposit deja entrar a quien no está en la lista",
    'require(_isSeat(r.seats, msg.sender), "not a seat");\n\n        paid',
    "paid",
  ],
  ["asientos repetidos", "        _requireDistinct(r.seats);\n", ""],
  [
    "el pase no ata la lista",
    "SEAT_TYPEHASH, id, seatsHash, stake",
    "SEAT_TYPEHASH, id, bytes32(0), stake",
  ],
  [
    "la tabla no ata el vencimiento",
    "PAYOUT_TYPEHASH, id, tableHash, deadline",
    "PAYOUT_TYPEHASH, id, tableHash, uint64(0)",
  ],
  [
    "la sala queda lista con uno menos",
    "r.paidCount == r.seats.length",
    "r.paidCount + 1 == r.seats.length",
  ],
  // --- administración ---
  [
    "cualquiera cancela",
    'require(msg.sender == arbiter || msg.sender == owner(), "not allowed");',
    "",
  ],
  ["setArbiter no cambia el árbitro", "        arbiter = a;\n", ""],
  ["setFeeBps sin tope", '        require(f <= MAX_FEE_BPS, "fee too high");\n', ""],
  [
    "setPlatformWallet sin dueño",
    "setPlatformWallet(address w) external onlyOwner",
    "setPlatformWallet(address w) external",
  ],
  [
    "setPlatformWallet acepta el escrow o el token",
    '        require(w != address(this) && w != address(usdc), "bad wallet");\n',
    "",
  ],
  [
    "el constructor acepta el escrow o el token como wallet",
    '        require(_platformWallet != address(this) && _platformWallet != _usdc, "bad wallet");\n',
    "",
  ],
  ["setAllowedStake acepta una mesa de 0", '        require(amount > 0, "zero stake");\n', ""],
  ["el constructor no deja la comisión en los eventos", "        emit FeeUpdated(_feeBps);\n", ""],
  [
    "el asiento no va indexado en Deposited",
    "event Deposited(bytes32 indexed id, address indexed player);",
    "event Deposited(bytes32 indexed id, address player);",
  ],
];

// `--parte i/n`: solo los mutantes i, i+n, i+2n…
const arg = process.argv.indexOf("--parte");
const [parte, partes] = arg === -1 ? [1, 1] : (process.argv[arg + 1] ?? "").split("/").map(Number);
if (!(partes >= 1 && parte >= 1 && parte <= partes)) {
  rmSync(COPIA, { recursive: true, force: true });
  throw new Error("--parte espera i/n, con i entre 1 y n");
}
const TANDA = MUTANTES.filter((_, i) => i % partes === parte - 1);

const env = {
  ...process.env,
  PATH: `${join(homedir(), ".foundry/bin")}:${process.env.PATH}`,
  // Acá importa SI falla, no el ejemplo mínimo: sin esto, achicar cada
  // secuencia que falla tarda minutos por mutante.
  FOUNDRY_INVARIANT_SHRINK_RUN_LIMIT: "0",
};

function correr() {
  try {
    const args = [
      "test",
      "--fail-fast",
      "--match-contract",
      "EscrowAleph|PresupuestoAleph",
      "--no-match-path",
      "test/fork/*",
    ];
    execFileSync("forge", args, { cwd: COPIA, env, stdio: "pipe", maxBuffer: 1 << 28 });
    return "SOBREVIVE";
  } catch (e) {
    const out = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    return out.includes("Compiler run failed") ? "NO COMPILA" : "detectado";
  }
}

let detectados = 0;
try {
  // Sin mutar tiene que estar en verde: si no, "detectado" no querría decir nada.
  if (correr() !== "SOBREVIVE") throw new Error("los tests fallan con el contrato sin mutar");
  for (const [nombre, viejo, nuevo] of TANDA) {
    const veces = ORIGINAL.split(viejo).length - 1;
    if (veces !== 1) {
      console.log(`??          ${nombre}: el texto a mutar aparece ${veces} veces`);
      continue;
    }
    writeFileSync(
      SRC,
      ORIGINAL.replace(viejo, () => nuevo),
    );
    const r = correr();
    if (r === "detectado") detectados++;
    console.log(`${r.padEnd(11)} ${nombre}`);
  }
} finally {
  rmSync(COPIA, { recursive: true, force: true });
}
console.log(`\n${detectados}/${TANDA.length} detectados`);
process.exit(detectados === TANDA.length ? 0 : 1);
