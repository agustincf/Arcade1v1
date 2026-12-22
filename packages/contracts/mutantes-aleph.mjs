#!/usr/bin/env node
// Pruebas de MUTACIÓN de EscrowAleph: ¿los tests detectan un bug de verdad?
//
// Misma idea que mutantes.mjs (Escrow1v1): se planta un bug por vez y se corren
// los tests de Aleph (unitarios, revisión e invariantes); todos tienen que
// quedar detectados. A diferencia de aquel, trabaja sobre una COPIA en una
// carpeta temporal: src/EscrowAleph.sol no se toca nunca.
//
// Uso:  node packages/contracts/mutantes-aleph.mjs   (tarda ~4 min)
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
  ["settle no descuenta la comisión", "pot - (pot * feeBps) / 10000;", "pot;"],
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
    "if (usdc.trySafeTransfer(to, amount)) return;",
    "",
  ],
  ["_pay sin la guarda de gas", 'require(gasleft() >= gasBefore / 63, "insufficient gas");', ""],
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
    "refundExpired sin la gracia",
    "uint256(r.playDeadline) + REFUND_GRACE",
    "uint256(r.playDeadline)",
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
];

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
      "EscrowAleph",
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
  for (const [nombre, viejo, nuevo] of MUTANTES) {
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
console.log(`\n${detectados}/${MUTANTES.length} detectados`);
process.exit(detectados === MUTANTES.length ? 0 : 1);
