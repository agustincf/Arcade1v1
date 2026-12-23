// El selftest corre 100% OFFLINE (sin cadena), a propósito: prueba la lógica del
// árbitro (emparejamiento, firma, anti-trampa, ELO) sin depender de un nodo.
//
// Si el .env local tiene ESCROW_ADDRESS configurado, `onchain.ts` lo captura al
// importarse y `onchainEnabled()` daría true -> el empate intentaría cancelar
// on-chain, fallaría (no hay nodo) y ensuciaría la salida con un error de viem.
// Para que el selftest sea DETERMINISTA y limpio, limpiamos esas variables ANTES
// de que se cargue el módulo onchain.
//
// IMPORTANTE: importar JUSTO después de "dotenv/config" y ANTES de cualquier
// módulo que lea estas variables (matchmaking -> onchain; aleph -> aleph-chain
// / sign).
delete process.env.ESCROW_ADDRESS;
delete process.env.CHAIN_ID;

// Mismo riesgo, mismo remedio, para Aleph: ALEPH_ESCROW_ADDRESS lo captura
// aleph-chain.ts en una constante de módulo al importarse (y sign.ts lo lee
// para firmar el dominio EIP-712 de sus pases y su tabla de pagos), y
// ALEPH_STAKES lo lee aleph.ts, también al importarse. Con las dos seteadas en
// el .env local, el selftest intentaría hablar con la cadena para una mesa de
// plata igual que le pasaría con ESCROW_ADDRESS arriba.
delete process.env.ALEPH_ESCROW_ADDRESS;
delete process.env.ALEPH_STAKES;

// Mesas del selftest: incluye 3 y 7 para tener colas dedicadas por caso (el
// default real del árbitro es 1,2,5,10, igual que el contrato).
process.env.STAKES_ALLOWED = "1,2,3,5,7,10";

// Mesas de plata también en 2048, Line Stacker y Snake: el árbitro real las tiene
// solo en los juegos en vivo (matchmaking.ts, `paidTablesFor`), pero la lógica
// de pagos no depende del juego y las pruebas la ejercitan con replays de 2048,
// que se arman en una línea. La regla en sí la prueba mesas-solo-en-vivo.test.ts.
process.env.PAID_SEEDED_GAMES = "1";

// Clave de PRUEBA para firmar en el selftest cuando no hay .env (p. ej. en CI):
// es la cuenta #1 de anvil/hardhat, pública y sin valor. El selftest solo
// verifica que la firma sea consistente consigo misma; no necesita la real.
process.env.ARBITER_PRIVATE_KEY ??=
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
