// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {EscrowAleph} from "../../src/EscrowAleph.sol";
import {ChaosUSDC} from "./ChaosUSDC.sol";

/// @notice El actor que maneja el fuzzer en las invariantes de `EscrowAleph`.
///         Mismo diseño que `Escrow1v1Handler`: cada función es algo que puede
///         pasar en la vida real, en cualquier orden, y el handler lleva su
///         propia contabilidad de cada sala. Lo que no cuadra al centavo queda
///         anotado en `violations`.
contract EscrowAlephHandler is Test {
    EscrowAleph public immutable escrow;
    ChaosUSDC public immutable usdc;
    address public immutable owner;
    address public immutable platformA;
    address public immutable platformB;
    address public immutable attacker;

    uint256 public arbiterPk;
    uint256[] internal oldArbiterPks;
    address[] internal players;

    uint64 internal constant GRACE = 30 minutes;
    uint256 internal constant MAX_ROOMS = 80;
    uint256 internal constant SECP256K1_N =
        0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    struct Ghost {
        address[] seats;
        uint256 stake;
        uint64 fundDl;
        uint64 playDl;
        uint256 paidMask; // bit i: seats[i] depositó
        EscrowAleph.Status status;
        uint16 feeBps; // la comisión vigente al abrir: la que se cobra al liquidar
    }

    bytes32[] public ids;
    mapping(bytes32 => Ghost) internal ghost;
    uint256 public ghostLocked;
    uint256 public ghostDonations;

    uint256 public violations;
    string public firstViolation;
    uint256 internal nonce;

    uint256 public opens;
    uint256 public funded;
    uint256 public settles;
    uint256 public refunds;
    uint256 public cancels;
    uint256 public withdrawals;
    uint256 public creditsSeen;
    uint256 public tightGasOk;

    constructor(
        EscrowAleph _escrow,
        ChaosUSDC _usdc,
        uint256 _arbiterPk,
        address _owner,
        address _platformA,
        address _platformB,
        address[] memory _players,
        address _attacker
    ) {
        escrow = _escrow;
        usdc = _usdc;
        arbiterPk = _arbiterPk;
        owner = _owner;
        platformA = _platformA;
        platformB = _platformB;
        attacker = _attacker;
        players = _players;
        for (uint256 i = 0; i < _players.length; i++) {
            vm.prank(_players[i]);
            _usdc.approve(address(_escrow), type(uint256).max);
        }
        vm.prank(_attacker);
        _usdc.approve(address(_escrow), type(uint256).max);
    }

    // --------------------------------------------------------------------- //
    //                         JUGADORES Y ÁRBITRO                           //
    // --------------------------------------------------------------------- //

    function open(uint256 seed, uint256 fundDelta, uint256 playDelta) public {
        if (ids.length >= MAX_ROOMS) return;
        address[] memory s = _seatList(seed, 4 + (seed >> 8) % 5);
        uint256 st = _stake(seed >> 16);
        uint64 f = uint64(block.timestamp + bound(fundDelta, 1, 1 hours));
        uint64 pl = uint64(f + bound(playDelta, 1, 4 hours));
        bytes32 id = keccak256(abi.encode("sala", nonce++));
        address p = s[(seed >> 24) % s.length]; // abre cualquiera, no solo el primero
        _ensureBalance(p, st);
        bytes memory pase = _pass(arbiterPk, id, s, st, f, pl, p);
        bool expectOk = escrow.allowedStake(st) && _canMove(p);
        uint256 before = usdc.balanceOf(address(escrow));
        uint16 feeAtOpen = escrow.feeBps();

        vm.prank(p);
        try escrow.open(id, s, st, f, pl, pase) {
            if (!expectOk) _violation("open: entro plata con la mesa cerrada o el token bloqueado");
            if (usdc.balanceOf(address(escrow)) != before + st) _violation("open: no entro exactamente el stake");
            ids.push(id);
            Ghost storage g = ghost[id];
            g.seats = s;
            g.stake = st;
            g.fundDl = f;
            g.playDl = pl;
            g.paidMask = 1 << _indexOf(s, p);
            g.status = EscrowAleph.Status.Funding;
            g.feeBps = feeAtOpen;
            ghostLocked += st;
            opens++;
        } catch {
            if (expectOk) _violation("open: revirtio con todo en regla");
        }
    }

    function deposit(uint256 roomSeed, uint256 seatSeed) external {
        bytes32 id = _pick(roomSeed, EscrowAleph.Status.Funding);
        if (id == bytes32(0)) return;
        _deposit(id, seatSeed % ghost[id].seats.length);
    }

    /// @notice El caso más común: uno abre y los demás depositan enseguida.
    function openAndFund(uint256 seed, uint256 fundDelta, uint256 playDelta) external {
        uint256 n = ids.length;
        open(seed, fundDelta, playDelta);
        if (ids.length == n) return;
        for (uint256 i = 0; i < ghost[ids[n]].seats.length; i++) {
            if (ghost[ids[n]].paidMask & (1 << i) == 0) _deposit(ids[n], i);
        }
    }

    function _deposit(bytes32 id, uint256 i) internal {
        Ghost storage g = ghost[id];
        address p = g.seats[i];
        _ensureBalance(p, g.stake);
        bytes memory pase = _pass(arbiterPk, id, g.seats, g.stake, g.fundDl, g.playDl, p);
        bool expectOk = g.paidMask & (1 << i) == 0 && block.timestamp <= g.fundDl && escrow.allowedStake(g.stake)
            && _canMove(p);
        uint256 before = usdc.balanceOf(address(escrow));
        vm.prank(p);
        try escrow.deposit(id, pase) {
            if (!expectOk) _violation("deposit: entro plata cuando no correspondia");
            if (usdc.balanceOf(address(escrow)) != before + g.stake) {
                _violation("deposit: no entro exactamente el stake");
            }
            g.paidMask |= 1 << i;
            ghostLocked += g.stake;
            if (g.paidMask == (1 << g.seats.length) - 1) {
                g.status = EscrowAleph.Status.Funded;
                funded++;
            }
        } catch {
            if (expectOk) _violation("deposit: revirtio con todo en regla");
        }
    }

    /// @notice El árbitro firma una tabla al azar que suma el neto y cualquiera
    ///         la presenta. `gasSeed` par: con todo el gas; impar: gas acotado.
    ///         Una de cada tres veces Circle bloquea a un asiento que YA depositó
    ///         justo antes del pago, y lo libera después: es el caso que deja
    ///         créditos (quien está bloqueado de antes no llega ni a depositar).
    function settle(uint256 roomSeed, uint256 tableSeed, uint256 callerSeed, uint256 gasSeed) external {
        bytes32 id = _pick(roomSeed, EscrowAleph.Status.Funded);
        if (id == bytes32(0)) return;
        uint256[] memory t = _table(id, tableSeed);
        address bloqueado =
            (tableSeed >> 64) % 3 == 0 ? ghost[id].seats[(tableSeed >> 72) % t.length] : address(0);
        if (bloqueado != address(0)) usdc.setBlacklisted(bloqueado, true);
        _settle(id, t, _anyone(callerSeed), gasSeed % 2 == 0 ? 0 : bound(gasSeed, 50_000, 5_000_000));
        if (bloqueado != address(0)) usdc.setBlacklisted(bloqueado, false);
    }

    function _settle(bytes32 id, uint256[] memory t, address caller, uint256 gasLimit) internal {
        Ghost storage g = ghost[id];
        bytes memory data = _settleData(id, t);
        address plat = escrow.platformWallet();
        uint256[] memory antes = _snapshot(g.seats, plat);
        uint256 pot = g.stake * g.seats.length;
        bool aTiempo = _aTiempo(id);

        vm.prank(caller);
        if (!_call(data, gasLimit)) {
            if (aTiempo && gasLimit == 0) _violation("settle: revirtio con una firma valida y a tiempo");
            return;
        }
        if (!aTiempo) _violation("settle: pago con el reembolso ya abierto");
        _checkPayments(g.seats, plat, antes, t, pot - _sum(t), "settle");
        ghostLocked -= pot;
        g.status = EscrowAleph.Status.Settled;
        settles++;
        if (gasLimit != 0) tightGasOk++;
    }

    function refundUnfunded(uint256 roomSeed, uint256 callerSeed, uint256 gasSeed) external {
        bytes32 id = _pick(roomSeed, EscrowAleph.Status.Funding);
        if (id == bytes32(0)) return;
        _refund(
            id,
            abi.encodeCall(escrow.refundUnfunded, (id)),
            _anyone(callerSeed),
            block.timestamp > ghost[id].fundDl,
            gasSeed % 2 == 0 ? 0 : bound(gasSeed, 50_000, 5_000_000)
        );
    }

    function refundExpired(uint256 roomSeed, uint256 callerSeed, uint256 gasSeed) external {
        bytes32 id = _pick(roomSeed, EscrowAleph.Status.Funded);
        if (id == bytes32(0)) return;
        _refund(
            id,
            abi.encodeCall(escrow.refundExpired, (id)),
            _anyone(callerSeed),
            block.timestamp > uint256(ghost[id].playDl) + GRACE,
            gasSeed % 2 == 0 ? 0 : bound(gasSeed, 50_000, 5_000_000)
        );
    }

    function cancel(uint256 roomSeed, bool wantFunded, bool byOwner) external {
        bytes32 id = _pick(roomSeed, wantFunded ? EscrowAleph.Status.Funded : EscrowAleph.Status.Funding);
        if (id == bytes32(0)) return;
        uint256 before = refunds;
        _refund(id, abi.encodeCall(escrow.cancelRoom, (id)), byOwner ? owner : vm.addr(arbiterPk), true, 0);
        if (refunds > before) cancels++;
    }

    function _refund(bytes32 id, bytes memory data, address caller, bool expectOk, uint256 gasLimit) internal {
        Ghost storage g = ghost[id];
        address plat = escrow.platformWallet();
        uint256[] memory antes = _snapshot(g.seats, plat);
        uint256[] memory t = new uint256[](g.seats.length);
        uint256 total;
        for (uint256 i = 0; i < t.length; i++) {
            if (g.paidMask & (1 << i) != 0) {
                t[i] = g.stake;
                total += g.stake;
            }
        }
        vm.prank(caller);
        if (!_call(data, gasLimit)) {
            if (expectOk && gasLimit == 0) _violation("reembolso: revirtio cuando correspondia");
            return;
        }
        if (!expectOk) _violation("reembolso: fuera de tiempo");
        _checkPayments(g.seats, plat, antes, t, 0, "reembolso");
        ghostLocked -= total;
        g.status = EscrowAleph.Status.Refunded;
        refunds++;
        if (gasLimit != 0) tightGasOk++;
    }

    function withdraw(uint256 accountSeed, bool forOther, uint256 callerSeed) external {
        address a = _withCredit(accountSeed);
        uint256 amt = escrow.owed(a);
        bool expectOk = amt > 0 && _canMove(a);
        address caller = forOther ? _anyone(callerSeed) : a;
        uint256 bal = usdc.balanceOf(a);
        uint256 callerBal = usdc.balanceOf(caller);
        vm.prank(caller);
        (bool ok,) = address(escrow).call(
            forOther ? abi.encodeCall(escrow.withdrawFor, (a)) : abi.encodeCall(escrow.withdraw, ())
        );
        if (!ok) {
            if (expectOk) _violation("withdraw: revirtio con credito y el USDC dispuesto");
            return;
        }
        if (!expectOk) _violation("withdraw: pago sin credito o a una direccion bloqueada");
        if (usdc.balanceOf(a) != bal + amt) _violation("withdraw: no llego exactamente lo acreditado");
        if (escrow.owed(a) != 0) _violation("withdraw: el credito no quedo en cero");
        if (caller != a && usdc.balanceOf(caller) != callerBal) _violation("withdraw: cobro quien no debia");
        withdrawals++;
    }

    // --------------------------------------------------------------------- //
    //                     EL MUNDO: RELOJ, USDC Y DUEÑO                     //
    // --------------------------------------------------------------------- //

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 2 hours));
    }

    /// @notice El reloj cae justo en un plazo de alguna sala (-1, justo, +1).
    function warpToDeadline(uint256 roomSeed, uint256 which) external {
        if (ids.length == 0) return;
        Ghost storage g = ghost[ids[roomSeed % ids.length]];
        uint256 t = (which % 2 == 0 ? g.fundDl : uint256(g.playDl) + GRACE) + (which / 2) % 3 - 1;
        if (t > block.timestamp) vm.warp(t);
    }

    function chaos(uint256 which, uint256 seed) external {
        uint256 k = which % 4;
        if (k == 0) {
            usdc.setBlacklisted(_eligible(seed), (seed / 7) % 8 == 0);
        } else if (k == 1) {
            usdc.setBlacklisted(address(escrow), seed % 8 == 0);
        } else if (k == 2) {
            usdc.setPaused(seed % 5 == 0);
        } else {
            uint256 amount = bound(seed, 1, 100_000_000);
            usdc.mint(address(escrow), amount);
            ghostDonations += amount;
        }
    }

    function ownerAction(uint256 which, uint256 seed, bool on) external {
        uint256 k = which % 7;
        if (k == 0) {
            vm.prank(owner);
            escrow.setAllowedStake(_stake(seed), on || seed % 4 != 0);
        } else if (k == 1) {
            vm.prank(owner);
            escrow.setFeeBps(uint16(bound(seed, 0, 2000)));
        } else if (k == 2) {
            uint256 pk = bound(seed, 1, SECP256K1_N - 1);
            address a = vm.addr(pk);
            if (pk == arbiterPk || a == attacker || a == owner) return;
            oldArbiterPks.push(arbiterPk);
            arbiterPk = pk;
            vm.prank(owner);
            escrow.setArbiter(a);
        } else if (k == 3) {
            address next = escrow.platformWallet() == platformA ? platformB : platformA;
            vm.prank(owner);
            escrow.setPlatformWallet(next);
        } else if (k == 4) {
            address mala = seed % 2 == 0 ? address(escrow) : address(usdc);
            vm.prank(owner);
            try escrow.setPlatformWallet(mala) {
                _violation("dueno: la comision quedaria varada en el escrow o en el token");
            } catch {}
        } else if (k == 5) {
            vm.prank(owner);
            try escrow.setAllowedStake(0, on) {
                _violation("dueno: habilito una mesa de 0");
            } catch {}
        } else {
            uint16 fee = uint16(bound(seed, 2001, type(uint16).max));
            vm.prank(owner);
            try escrow.setFeeBps(fee) {
                _violation("dueno: subio la comision por encima del tope");
            } catch {}
        }
    }

    // --------------------------------------------------------------------- //
    //                  EL ATACANTE: NADA DE ESTO PUEDE ANDAR                //
    // --------------------------------------------------------------------- //

    function attack(uint256 which, uint256 a, uint256 b) external {
        uint256 k = which % 13;
        if (k < 7) _attackTable(k, a, b);
        else if (k < 10) _attackSeat(k, a, b);
        else if (k == 10) _attackClosedOrWrongState(a, b);
        else if (k == 11) _attackSalaEterna(a, b);
        else _attackAdmin(a);
    }

    /// @notice Tablas que no se pueden cobrar: firmadas por otra llave, vencidas,
    ///         o firmadas por el árbitro VIGENTE pero con contenido inválido.
    function _attackTable(uint256 k, uint256 roomSeed, uint256 seed) internal {
        bytes32 id = _pick(roomSeed, EscrowAleph.Status.Funded);
        // Pasado el tope nada se liquida: el rechazo no diría nada del ataque.
        if (id == bytes32(0) || !_aTiempo(id)) return;
        address[] memory s = ghost[id].seats;
        uint256[] memory t = _table(id, seed);
        uint64 dl = _vencimiento(id);
        uint256 pk = arbiterPk;
        string memory why;
        if (k == 0) {
            pk = bound(seed, 1, SECP256K1_N - 1);
            if (pk == arbiterPk) return;
            why = "ataque: tabla con una firma que no es del arbitro";
        } else if (k == 1) {
            if (oldArbiterPks.length == 0) return;
            pk = oldArbiterPks[seed % oldArbiterPks.length];
            if (pk == arbiterPk) return;
            why = "ataque: tabla con la llave vieja del arbitro";
        } else if (k == 2) {
            s[seed % s.length] = attacker;
            why = "ataque: la tabla le paga a alguien de afuera";
        } else if (k == 3) {
            (s[0], s[1]) = (s[1], s[0]);
            why = "ataque: tabla con los asientos en otro orden";
        } else if (k == 4) {
            // Paga de más, o deja sin repartir N o más micro-USDC.
            uint256 i = seed % s.length;
            if (seed % 2 == 0) t[i] += s.length + bound(seed, 1, 1e12);
            else if (t[i] >= s.length) t[i] -= s.length;
            else return;
            why = "ataque: tabla que no suma el neto";
        } else if (k == 5) {
            dl = uint64(block.timestamp - 1);
            why = "ataque: tabla vencida";
        } else {
            dl = uint64(bound(seed, uint256(ghost[id].playDl) + GRACE + 1, type(uint64).max));
            why = "ataque: tabla que vence despues de abrirse el reembolso";
        }
        bytes memory sig = _payout(pk, id, s, t, dl);
        vm.prank(attacker);
        try escrow.settle(id, s, t, dl, sig) {
            _violation(why);
        } catch {}
    }

    /// @notice Entrar a una sala sin tener ese asiento, o con otras condiciones.
    function _attackSeat(uint256 k, uint256 roomSeed, uint256 seed) internal {
        bytes32 id = _pick(roomSeed, EscrowAleph.Status.Funding);
        if (id == bytes32(0)) return;
        Ghost storage g = ghost[id];
        bytes memory pase;
        address quien = attacker;
        string memory why;
        if (k == 7) {
            pase = _pass(arbiterPk, id, g.seats, g.stake, g.fundDl, g.playDl, g.seats[seed % g.seats.length]);
            why = "ataque: entro con el pase de otro";
        } else if (k == 8) {
            pase = _pass(arbiterPk, id, g.seats, g.stake, g.fundDl, g.playDl, attacker);
            why = "ataque: entro alguien que no esta en la lista";
        } else {
            uint256 i = seed % g.seats.length;
            if (g.paidMask & (1 << i) != 0) return;
            quien = g.seats[i];
            uint256 c = (seed >> 8) % 3;
            pase = _pass(
                arbiterPk,
                id,
                g.seats,
                c == 0 ? g.stake + 1 : g.stake,
                c == 1 ? g.fundDl + 1 : g.fundDl,
                c == 2 ? g.playDl + 1 : g.playDl,
                quien
            );
            why = "ataque: deposito con otras condiciones";
        }
        _ensureBalance(quien, g.stake);
        vm.prank(quien);
        try escrow.deposit(id, pase) {
            _violation(why);
        } catch {}
    }

    /// @notice Una sala cerrada no vuelve a mover plata, y cada función exige su
    ///         estado aunque la firma sea válida.
    function _attackClosedOrWrongState(uint256 roomSeed, uint256 seed) internal {
        if (ids.length == 0) return;
        bytes32 id = ids[roomSeed % ids.length];
        Ghost storage g = ghost[id];
        uint256 k = seed % 6;
        bytes memory data;
        address quien = attacker;
        if (k == 0) {
            if (g.status == EscrowAleph.Status.Funded) return;
            if (!_aTiempo(id)) return; // ahí la frena el plazo, no el estado
            uint256[] memory t = _table(id, seed);
            uint64 dl = _vencimiento(id);
            data = abi.encodeCall(escrow.settle, (id, g.seats, t, dl, _payout(arbiterPk, id, g.seats, t, dl)));
        } else if (k == 1) {
            if (g.status == EscrowAleph.Status.Funding) return;
            data = abi.encodeCall(escrow.refundUnfunded, (id));
        } else if (k == 2) {
            if (g.status == EscrowAleph.Status.Funded) return;
            data = abi.encodeCall(escrow.refundExpired, (id));
        } else if (k == 3) {
            // Cancelar: un extraño nunca, el árbitro solo si está viva.
            bool viva = g.status == EscrowAleph.Status.Funding || g.status == EscrowAleph.Status.Funded;
            if (!viva) quien = vm.addr(arbiterPk);
            data = abi.encodeCall(escrow.cancelRoom, (id));
        } else if (k == 4) {
            // Volver a abrir una sala que ya existe, con un pase válido.
            quien = g.seats[0];
            _ensureBalance(quien, g.stake);
            uint64 f = uint64(block.timestamp + 1 hours);
            data = abi.encodeCall(
                escrow.open,
                (id, g.seats, g.stake, f, f + 1, _pass(arbiterPk, id, g.seats, g.stake, f, f + 1, quien))
            );
        } else {
            // Depositar dos veces, o en una sala que ya no fondea.
            uint256 i = (seed >> 8) % g.seats.length;
            if (g.status == EscrowAleph.Status.Funding && g.paidMask & (1 << i) == 0) return;
            quien = g.seats[i];
            _ensureBalance(quien, g.stake);
            data = abi.encodeCall(
                escrow.deposit, (id, _pass(arbiterPk, id, g.seats, g.stake, g.fundDl, g.playDl, quien))
            );
        }
        vm.prank(quien);
        if (_call(data, 0)) _violation("ataque: una sala en el estado equivocado movio plata");
    }

    /// @notice Un pase firmado por el árbitro VIGENTE con plazos que trabarían la
    ///         plata más de lo que el contrato permite.
    function _attackSalaEterna(uint256 seed, uint256 lejos) internal {
        address[] memory s = _seatList(seed, 4 + (seed >> 8) % 5);
        uint256 st = _stake(seed >> 16);
        if (!escrow.allowedStake(st) || !_canMove(s[0])) return; // si no, revierte por otra cosa
        uint64 f = uint64(block.timestamp + 1 hours);
        uint64 pl = uint64(bound(lejos, block.timestamp + escrow.MAX_ROOM_DURATION() + 1, type(uint64).max));
        bytes32 id = keccak256(abi.encode("eterna", nonce++));
        _ensureBalance(s[0], st);
        bytes memory pase = _pass(arbiterPk, id, s, st, f, pl, s[0]);
        vm.prank(s[0]);
        if (_call(abi.encodeCall(escrow.open, (id, s, st, f, pl, pase)), 0)) {
            _violation("ataque: se abrio una sala mas larga que el tope");
        }
    }

    function _attackAdmin(uint256 which) internal {
        bytes[6] memory datas = [
            abi.encodeCall(escrow.setArbiter, (attacker)),
            abi.encodeCall(escrow.setFeeBps, (0)),
            abi.encodeCall(escrow.setAllowedStake, (2_000_000, false)),
            abi.encodeCall(escrow.setPlatformWallet, (attacker)),
            abi.encodeCall(escrow.transferOwnership, (attacker)),
            abi.encodeCall(escrow.acceptOwnership, ())
        ];
        vm.prank(attacker);
        if (_call(datas[which % 6], 0)) _violation("ataque: alguien que no es el dueno toco la administracion");
    }

    // --------------------------------------------------------------------- //
    //                   AL FINAL: TODO TIENE QUE PODER SALIR                //
    // --------------------------------------------------------------------- //

    /// @notice Con el USDC de vuelta a la normalidad y pasados los plazos, un
    ///         TERCERO sin permisos cierra cada sala y entrega cada crédito.
    function drainAll() external {
        usdc.setPaused(false);
        usdc.setBlacklisted(address(escrow), false);
        for (uint256 i = 0; i < players.length + 2; i++) usdc.setBlacklisted(_eligible(i), false);

        uint256 latest = block.timestamp;
        for (uint256 i = 0; i < ids.length; i++) {
            uint256 end = uint256(ghost[ids[i]].playDl) + GRACE + 1;
            if (end > latest) latest = end;
        }
        vm.warp(latest);
        for (uint256 i = 0; i < ids.length; i++) {
            EscrowAleph.Status s = ghost[ids[i]].status;
            if (s == EscrowAleph.Status.Funding) {
                _refund(ids[i], abi.encodeCall(escrow.refundUnfunded, (ids[i])), attacker, true, 0);
            } else if (s == EscrowAleph.Status.Funded) {
                _refund(ids[i], abi.encodeCall(escrow.refundExpired, (ids[i])), attacker, true, 0);
            }
        }
        for (uint256 i = 0; i < players.length + 2; i++) {
            address a = _eligible(i);
            if (escrow.owed(a) == 0) continue;
            vm.prank(attacker);
            try escrow.withdrawFor(a) {}
            catch {
                _violation("drain: withdrawFor revirtio con el USDC normal");
            }
        }
    }

    // --------------------------------------------------------------------- //
    //                         LECTURAS E INTERNOS                           //
    // --------------------------------------------------------------------- //

    function idsLength() external view returns (uint256) {
        return ids.length;
    }

    function ghostOf(bytes32 id) external view returns (Ghost memory) {
        return ghost[id];
    }

    function currentArbiter() external view returns (address) {
        return vm.addr(arbiterPk);
    }

    /// @dev Lo que tenía cada asiento (wallet + crédito), la plataforma, y el
    ///      crédito de cada uno: [riqueza x n, riqueza plat, crédito x n, crédito plat].
    function _snapshot(address[] memory s, address plat) internal view returns (uint256[] memory out) {
        uint256 n = s.length;
        out = new uint256[](2 * n + 2);
        for (uint256 i = 0; i < n; i++) {
            out[i] = _wealth(s[i]);
            out[n + 1 + i] = escrow.owed(s[i]);
        }
        out[n] = _wealth(plat);
        out[2 * n + 1] = escrow.owed(plat);
    }

    /// @dev Cada asiento recibió exactamente `t[i]` y la plataforma `house`; y si
    ///      el USDC le dejaba cobrar, le llegó a la wallet y no como crédito.
    function _checkPayments(
        address[] memory s,
        address plat,
        uint256[] memory antes,
        uint256[] memory t,
        uint256 house,
        string memory what
    ) internal {
        uint256 n = s.length;
        bool credited;
        for (uint256 i = 0; i < n; i++) {
            if (_wealth(s[i]) != antes[i] + t[i]) {
                _violation(string.concat(what, ": un asiento no recibio exactamente lo suyo"));
            }
            bool creditUp = escrow.owed(s[i]) != antes[n + 1 + i];
            if (creditUp && _cobra(s[i])) _violation(string.concat(what, ": podia cobrar y quedo acreditado"));
            // Un pago que no entra en el presupuesto se acredita con cualquier
            // gas: no lo decide quien llama.
            if (!creditUp && t[i] > 0 && _caro(s[i])) {
                _violation(string.concat(what, ": un pago fuera del presupuesto de gas se empujo igual"));
            }
            credited = credited || creditUp;
        }
        if (_wealth(plat) != antes[n] + house) {
            _violation(string.concat(what, ": la plataforma no recibio exactamente lo suyo"));
        }
        if (escrow.owed(plat) != antes[2 * n + 1]) {
            if (_canMove(plat)) _violation(string.concat(what, ": la plataforma podia cobrar y quedo acreditada"));
            credited = true;
        }
        if (credited) creditsSeen++;
    }

    /// @dev Una tabla al azar como la del árbitro: pesos (alguno en cero) sobre
    ///      el neto con la comisión CONGELADA de la sala, y el polvo sin repartir.
    function _table(bytes32 id, uint256 seed) internal view returns (uint256[] memory t) {
        Ghost storage g = ghost[id];
        uint256 n = g.seats.length;
        uint256 pot = g.stake * n;
        uint256 net = pot - (pot * g.feeBps) / 10_000;
        t = new uint256[](n);
        uint256 total;
        for (uint256 i = 0; i < n; i++) {
            t[i] = uint256(keccak256(abi.encode(seed, i))) % 5;
            total += t[i];
        }
        if (total == 0) (t[0], total) = (1, 1);
        for (uint256 i = 0; i < n; i++) t[i] = (net * t[i]) / total;
    }

    /// @dev La tabla `t` firmada por el árbitro. Pasado el tope no hay vencimiento
    ///      que valga: el que sigue vivo ya es posterior al reembolso, y el
    ///      contrato lo tiene que rechazar.
    function _settleData(bytes32 id, uint256[] memory t) internal view returns (bytes memory) {
        address[] memory s = ghost[id].seats;
        uint64 dl = _aTiempo(id) ? _vencimiento(id) : uint64(block.timestamp + 30 minutes);
        return abi.encodeCall(escrow.settle, (id, s, t, dl, _payout(arbiterPk, id, s, t, dl)));
    }

    /// @dev ¿Todavía se puede liquidar (el reembolso no está abierto)?
    function _aTiempo(bytes32 id) internal view returns (bool) {
        return block.timestamp <= uint256(ghost[id].playDl) + GRACE;
    }

    /// @dev El vencimiento que firma el árbitro: 30 minutos, sin pasar del tope.
    function _vencimiento(bytes32 id) internal view returns (uint64) {
        uint256 tope = uint256(ghost[id].playDl) + GRACE;
        uint256 dl = block.timestamp + 30 minutes;
        return uint64(dl < tope ? dl : tope);
    }

    /// @dev ¿Pagarle a `a` cuesta más que el presupuesto de cada pago?
    function _caro(address a) internal view returns (bool) {
        return usdc.burnOf(a) >= escrow.PAY_GAS();
    }

    /// @dev ¿Un pago a `a` tiene que llegarle a la wallet?
    function _cobra(address a) internal view returns (bool) {
        return _canMove(a) && !_caro(a);
    }

    function _sum(uint256[] memory t) internal pure returns (uint256 s) {
        for (uint256 i = 0; i < t.length; i++) s += t[i];
    }

    /// @dev `n` jugadores distintos, desde uno al azar.
    function _seatList(uint256 seed, uint256 n) internal view returns (address[] memory s) {
        s = new address[](n);
        for (uint256 i = 0; i < n; i++) s[i] = players[(seed + i) % players.length];
    }

    function _indexOf(address[] memory s, address a) internal pure returns (uint256) {
        for (uint256 i = 0; i < s.length; i++) if (s[i] == a) return i;
        revert("no esta");
    }

    function _call(bytes memory data, uint256 gasLimit) internal returns (bool ok) {
        if (gasLimit == 0) (ok,) = address(escrow).call(data);
        else (ok,) = address(escrow).call{gas: gasLimit}(data);
    }

    function _eligible(uint256 seed) internal view returns (address) {
        uint256 k = seed % (players.length + 2);
        if (k < players.length) return players[k];
        return k == players.length ? platformA : platformB;
    }

    function _withCredit(uint256 seed) internal view returns (address) {
        for (uint256 i = 0; i < players.length + 2; i++) {
            address a = _eligible(seed % 1000 + i);
            if (escrow.owed(a) > 0) return a;
        }
        return _eligible(seed);
    }

    function _anyone(uint256 seed) internal view returns (address) {
        uint256 k = seed % (players.length + 3);
        if (k < players.length) return players[k];
        if (k == players.length) return platformA;
        if (k == players.length + 1) return attacker;
        return vm.addr(arbiterPk);
    }

    function _stake(uint256 seed) internal pure returns (uint256) {
        return seed % 3 == 0 ? 1_000_000 : seed % 3 == 1 ? 2_000_000 : 3_333_333;
    }

    function _wealth(address a) internal view returns (uint256) {
        return usdc.balanceOf(a) + escrow.owed(a);
    }

    function _canMove(address a) internal view returns (bool) {
        return !usdc.paused() && !usdc.blacklisted(a) && !usdc.blacklisted(address(escrow));
    }

    function _ensureBalance(address p, uint256 amount) internal {
        uint256 b = usdc.balanceOf(p);
        if (b < amount) usdc.mint(p, amount - b);
    }

    function _pick(uint256 seed, EscrowAleph.Status want) internal view returns (bytes32) {
        uint256 n = ids.length;
        if (n == 0) return bytes32(0);
        uint256 start = seed % n;
        for (uint256 i = 0; i < n; i++) {
            bytes32 id = ids[(start + i) % n];
            if (ghost[id].status == want) return id;
        }
        return bytes32(0);
    }

    function _pass(
        uint256 pk,
        bytes32 id,
        address[] memory s,
        uint256 st,
        uint64 f,
        uint64 pl,
        address p
    ) internal view returns (bytes memory) {
        return _sign(pk, escrow.seatDigest(id, keccak256(abi.encode(s)), st, f, pl, p));
    }

    function _payout(uint256 pk, bytes32 id, address[] memory s, uint256[] memory t, uint64 dl)
        internal
        view
        returns (bytes memory)
    {
        return _sign(pk, escrow.payoutDigest(id, keccak256(abi.encode(s, t)), dl));
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _violation(string memory why) internal {
        if (violations == 0) firstViolation = why;
        violations++;
    }
}
