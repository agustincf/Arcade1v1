// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/**
 * @title EscrowAleph
 * @notice Custodia de las MESAS DE PLATA de Aleph, el formato multi-agente.
 *
 *  - Una sala tiene N asientos (4 a 8) que depositan el MISMO stake en USDC.
 *  - El árbitro (backend de confianza) congela la lista de asientos y emite un
 *    PASE firmado por asiento (EIP-712). El primero que deposita ABRE la sala
 *    con la lista completa; los demás DEPOSITAN con su pase. Ningún tercero
 *    puede sentarse ni alterar la lista, el stake o los plazos.
 *  - Con los N depósitos la sala queda Funded y el juego corre fuera de la
 *    cadena. Al terminar, el árbitro FIRMA una tabla de pagos (quién cobra
 *    cuánto) con un VENCIMIENTO, y cualquiera la presenta antes de que venza:
 *    el contrato la verifica y paga a todos en una sola transacción, más la
 *    comisión a la plataforma.
 *  - Reembolsos: si no se completa el fondeo a tiempo, si pasa el plazo de
 *    juego (más una gracia) sin liquidación, o si el árbitro/dueño cancela, cada
 *    uno recupera exactamente su stake.
 *  - Cada pago (premio, comisión o reembolso) se EMPUJA por separado. Si el
 *    USDC rechaza uno (una dirección en la blacklist de Circle, el token en
 *    pausa), ese monto queda ACREDITADO en `owed` y los demás cobran igual: un
 *    solo asiento bloqueado no traba la sala entera. Lo acreditado se retira con
 *    `withdraw` (o cualquiera se lo entrega a su dueño con `withdrawFor`).
 *
 *  Qué garantiza aunque la llave del árbitro se filtre: la tabla solo puede
 *  pagar a los asientos de ESA sala, en su orden, y la plataforma nunca recibe
 *  más que la comisión más el polvo del redondeo (menos de N micro-USDC). Una
 *  llave robada puede repartir mal entre los que jugaban; no puede sacar la
 *  plata a un extraño ni inventar fondos. Lo acreditado solo sale hacia la
 *  misma dirección a la que se le debe.
 *
 *  Versión 2 (antes de mainnet, decidido el 2026-09-18): el pago con crédito de
 *  respaldo y el vencimiento de la tabla. En la v1 los pagos se empujaban todos
 *  en la misma transacción (un depositante en la blacklist trababa los tres
 *  reembolsos de la sala para siempre) y la firma cubría solo
 *  `(roomId, tableHash)`: si el árbitro llegaba a firmar dos tablas para una
 *  sala, las dos valían para siempre. También desde la v2: dueño en dos pasos
 *  (`Ownable2Step`) y sin `renounceOwnership` (una transferencia con un error,
 *  o una renuncia, perdían para siempre la administración, que es la que rota
 *  la llave del árbitro), y una mesa deshabilitada no acepta más depósitos
 *  (freno de emergencia de las entradas; las salidas nunca se frenan).
 *
 *  Revisión antes de mainnet (2026-12, mismo dominio EIP-712 "2": los mensajes
 *  firmados no cambian). Son los arreglos que Escrow1v1 recibió en octubre;
 *  informe: docs/auditorias/2026-12-21-revision-escrow-aleph.md:
 *   - La comisión queda congelada al abrir la sala (`frozenFeeBpsOf`). Antes, un
 *     cambio con la sala en juego dejaba sin efecto la tabla ya firmada.
 *   - El vencimiento de la tabla tiene tope en el contrato
 *     (`playDeadline + REFUND_GRACE`), no solo en la política del árbitro: el
 *     pago y el reembolso nunca valen a la vez.
 *   - Cada pago le da al USDC un presupuesto FIJO de gas (`PAY_GAS`): quien
 *     llama no puede decidir con su gas si un pago se paga o se acredita, y un
 *     rechazo que quema todo el gas no traba a los demás asientos.
 *   - Una sala no puede durar más de `MAX_ROOM_DURATION` desde que se abre.
 *   - La wallet de la plataforma no puede ser el escrow ni el USDC.
 *
 *  Es un contrato APARTE de Escrow1v1 a propósito (decisión 1 del spec): aquel
 *  tiene la forma p1/p2 metida en el storage y en el typehash, y custodia
 *  plata viva.
 *
 * @custom:security-contact https://github.com/agustincf/Arcade1v1/security
 */
contract EscrowAleph is Ownable2Step, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    /// @notice Token de apuesta (USDC).
    IERC20 public immutable usdc;

    /// @notice Backend que firma pases y tablas de pago.
    address public arbiter;

    /// @notice Wallet que recibe la comisión (y el polvo del redondeo).
    address public platformWallet;

    /// @notice Comisión en basis points (1500 = 15 %), sobre el pozo entero.
    uint16 public feeBps;

    /// @notice Tope duro de comisión (20 %).
    uint16 public constant MAX_FEE_BPS = 2000;

    /// @dev Denominador de los basis points (10000 = 100 %).
    uint256 private constant BPS = 10_000;

    /// @notice Gas que recibe el USDC en CADA pago empujado. Un `transfer` del
    ///         FiatTokenV2_2 real a una dirección nueva cuesta ~41k (medido en
    ///         una copia de Base, test/fork/): 300k deja ~7x de margen para una
    ///         actualización del token o un reprecio del gas. Si algún día un
    ///         pago necesitara más, se ACREDITA (nunca se pierde ni se traba) y
    ///         `withdraw`, que no tiene tope, lo cobra.
    uint256 public constant PAY_GAS = 300_000;

    /// @notice Lo máximo que puede durar una sala desde que se abre:
    ///         `playDeadline <= apertura + MAX_ROOM_DURATION`. El árbitro usa
    ///         ~3 h; el tope acota cuánto puede trabar los depósitos un pase mal
    ///         firmado (un bug o una llave comprometida).
    uint64 public constant MAX_ROOM_DURATION = 2 days;

    /// @notice Margen tras el plazo de juego antes del reembolso permissionless.
    ///         Misma razón que en Escrow1v1: sin gracia, un asiento que va
    ///         perdiendo se adelanta a un settle tardío y convierte su derrota
    ///         en reembolso. La tabla firmada no puede vencer después de
    ///         `playDeadline + REFUND_GRACE`: vale, a lo sumo, hasta que se abre
    ///         el reembolso, sin superponerse con él.
    uint64 public constant REFUND_GRACE = 30 minutes;

    /// @notice Asientos por sala: las reglas del motor (ALEPH_RULES).
    uint8 public constant MIN_SEATS = 4;
    uint8 public constant MAX_SEATS = 8;

    enum Status {
        None, // no existe
        Funding, // abierta, esperando depósitos
        Funded, // los N depositaron: se juega
        Settled, // pagada según la tabla
        Refunded // reembolsada
    }

    struct Room {
        address[] seats; // lista congelada, en el orden del árbitro
        bytes32 seatsHash; // keccak256(abi.encode(seats)), lo que atan los pases
        uint256 stake; // lo que pone CADA asiento
        uint8 paidCount;
        uint64 fundDeadline; // plazo para que depositen los N
        uint64 playDeadline; // plazo para liquidar (antes de la gracia)
        Status status;
        uint16 frozenFeeBps; // comisión vigente al abrir: la que se cobra al liquidar
    }

    /// @dev Una struct con un array dinámico no tiene getter público útil:
    ///      se expone con `roomOf`, `frozenFeeBpsOf` y `depositors`.
    mapping(bytes32 => Room) private rooms;

    /// @notice ¿Ese asiento ya depositó en esa sala?
    mapping(bytes32 => mapping(address => bool)) public paid;

    /// @notice Mesas (montos) permitidas, en unidades de USDC (6 decimales).
    mapping(uint256 => bool) public allowedStake;

    /// @notice Lo que cada dirección tiene ACREDITADO y todavía no cobró: los
    ///         pagos y reembolsos cuyo envío rechazó el USDC. Es un saldo por
    ///         dirección (suma lo de todas sus salas) y solo sale hacia ella.
    mapping(address => uint256) public owed;

    /// @dev PASE: el árbitro autoriza a `player` a depositar en `roomId` con
    ///      EXACTAMENTE esa lista (`seatsHash`), ese `stake` y esos plazos. Como
    ///      la firma cubre todo, el que abre no puede inventar la mesa, y un pase
    ///      no sirve en otra sala ni para otro asiento.
    bytes32 private constant SEAT_TYPEHASH = keccak256(
        "Seat(bytes32 roomId,bytes32 seatsHash,uint256 stake,uint64 fundDeadline,uint64 playDeadline,address player)"
    );

    /// @dev TABLA: el árbitro firma el HASH de la tabla (no los arrays), así la
    ///      estructura EIP-712 no depende del largo. El contrato recompone el
    ///      hash desde el calldata: `keccak256(abi.encode(seats, amounts))`.
    ///      El `deadline` (segundos) la hace VENCER: una firma que se filtró o
    ///      quedó vieja deja de liquidar sola, sin transacción de nadie. (El
    ///      árbitro, además, no publica una firma antes de tenerla guardada, y
    ///      si una vence sin presentarse firma de nuevo la MISMA tabla.)
    bytes32 private constant PAYOUT_TYPEHASH = keccak256("Payout(bytes32 roomId,bytes32 tableHash,uint64 deadline)");

    event ArbiterUpdated(address indexed arbiter);
    event PlatformWalletUpdated(address indexed wallet);
    event FeeUpdated(uint16 feeBps);
    event AllowedStakeUpdated(uint256 amount, bool allowed);
    event RoomOpened(bytes32 indexed id, address[] seats, uint256 stake);
    event Deposited(bytes32 indexed id, address indexed player);
    event RoomFunded(bytes32 indexed id);
    event Settled(bytes32 indexed id, bytes32 tableHash, uint256 paidOut, uint256 house);
    event Refunded(bytes32 indexed id);
    /// @notice Un pago de la sala `id` que el USDC rechazó y quedó en `owed`.
    event Credited(bytes32 indexed id, address indexed account, uint256 amount);
    /// @notice Lo acreditado salió hacia su dueño.
    event Withdrawn(address indexed account, uint256 amount);

    // Versión "2" del dominio: la v1 firmaba `Payout(roomId, tableHash)`. La
    // dirección del contrato ya separa las firmas; la versión lo deja explícito.
    constructor(address _usdc, address _arbiter, address _platformWallet, uint16 _feeBps, address initialOwner)
        Ownable(initialOwner)
        EIP712("Arcade1v1EscrowAleph", "2")
    {
        require(_usdc != address(0) && _arbiter != address(0) && _platformWallet != address(0), "zero address");
        require(_feeBps <= MAX_FEE_BPS, "fee too high");
        // Comisiones pagadas al propio escrow (o al token) quedarían varadas: no
        // son de ninguna sala ni de ningún crédito.
        require(_platformWallet != address(this) && _platformWallet != _usdc, "bad wallet");
        usdc = IERC20(_usdc);
        arbiter = _arbiter;
        platformWallet = _platformWallet;
        feeBps = _feeBps;
        // La configuración inicial queda en los logs, como cada cambio después:
        // un indexador reconstruye todo desde los eventos.
        emit ArbiterUpdated(_arbiter);
        emit PlatformWalletUpdated(_platformWallet);
        emit FeeUpdated(_feeBps);
    }

    // --------------------------------------------------------------------- //
    //                              ADMIN                                    //
    // --------------------------------------------------------------------- //

    /// @notice Rota la llave del árbitro. Desde ya, lo firmado con la anterior
    ///         (pases y tablas) no vale; si se vuelve a una llave usada, sus
    ///         firmas viejas vuelven a valer (nunca volver a una filtrada).
    function setArbiter(address a) external onlyOwner {
        require(a != address(0), "zero address");
        arbiter = a;
        emit ArbiterUpdated(a);
    }

    /// @notice Cambia a dónde va la comisión (de lo que se liquide desde ahora).
    function setPlatformWallet(address w) external onlyOwner {
        require(w != address(0), "zero address");
        require(w != address(this) && w != address(usdc), "bad wallet");
        platformWallet = w;
        emit PlatformWalletUpdated(w);
    }

    /// @notice Comisión de las salas que se ABRAN desde ahora (las abiertas antes
    ///         cobran la suya, congelada en `Room.frozenFeeBps`).
    function setFeeBps(uint16 f) external onlyOwner {
        require(f <= MAX_FEE_BPS, "fee too high");
        feeBps = f;
        emit FeeUpdated(f);
    }

    /// @notice Habilita o deshabilita una mesa. Deshabilitada, no acepta
    ///         depósitos nuevos: ni `open` ni `deposit`. Lo que ya está adentro
    ///         sale igual (liquidación, reembolsos y retiros no la miran).
    function setAllowedStake(uint256 amount, bool ok) external onlyOwner {
        require(amount > 0, "zero stake");
        allowedStake[amount] = ok;
        emit AllowedStakeUpdated(amount, ok);
    }

    /// @notice Deshabilitada: sin dueño no hay quien rote la llave del árbitro
    ///         ni la wallet de la plataforma. La transferencia es en dos pasos
    ///         (`transferOwnership` + `acceptOwnership`, de Ownable2Step).
    function renounceOwnership() public pure override {
        revert("renounce disabled");
    }

    // --------------------------------------------------------------------- //
    //                              FONDEO                                   //
    // --------------------------------------------------------------------- //

    /// @notice El PRIMER asiento en depositar abre la sala con la lista completa
    ///         (congelada por el árbitro) y su pase. El árbitro no paga gas.
    function open(
        bytes32 id,
        address[] calldata seats,
        uint256 stake,
        uint64 fundDeadline,
        uint64 playDeadline,
        bytes calldata seatSig
    ) external nonReentrant {
        Room storage r = rooms[id];
        require(r.status == Status.None, "room exists");
        require(allowedStake[stake], "stake not allowed");
        require(seats.length >= MIN_SEATS && seats.length <= MAX_SEATS, "bad seat count");
        require(fundDeadline > block.timestamp && playDeadline > fundDeadline, "bad deadlines");
        // Tope a lo que puede trabar un depósito (playDeadline > fundDeadline,
        // así que acota los dos plazos).
        require(uint256(playDeadline) <= block.timestamp + MAX_ROOM_DURATION, "deadlines too far");
        bytes32 seatsHash = keccak256(abi.encode(seats));
        _requireSeat(id, seatsHash, stake, fundDeadline, playDeadline, msg.sender, seatSig);

        r.seats = seats;
        r.seatsHash = seatsHash;
        r.stake = stake;
        r.fundDeadline = fundDeadline;
        r.playDeadline = playDeadline;
        r.status = Status.Funding;
        r.frozenFeeBps = feeBps;
        // Membresía y unicidad sobre la lista ya en storage (N <= 8, barato).
        // Sin unicidad, un address repetido nunca completaría el fondeo (paid es
        // por address) y la plata quedaría a la espera del reembolso.
        require(_isSeat(r.seats, msg.sender), "not a seat");
        _requireDistinct(r.seats);

        paid[id][msg.sender] = true;
        r.paidCount = 1;

        usdc.safeTransferFrom(msg.sender, address(this), stake);
        emit RoomOpened(id, seats, stake);
        emit Deposited(id, msg.sender);
    }

    /// @notice Cada uno de los demás asientos deposita con su pase. Con el
    ///         último, la sala queda Funded.
    function deposit(bytes32 id, bytes calldata seatSig) external nonReentrant {
        Room storage r = rooms[id];
        require(r.status == Status.Funding, "not funding");
        require(block.timestamp <= r.fundDeadline, "fund expired");
        require(!paid[id][msg.sender], "already paid");
        // Mesa deshabilitada: tampoco entra plata para completar una sala ya
        // abierta. La de los que depositaron vuelve con refundUnfunded o con
        // la cancelación.
        require(allowedStake[r.stake], "stake not allowed");
        _requireSeat(id, r.seatsHash, r.stake, r.fundDeadline, r.playDeadline, msg.sender, seatSig);
        require(_isSeat(r.seats, msg.sender), "not a seat");

        paid[id][msg.sender] = true;
        r.paidCount += 1;
        bool funded = r.paidCount == r.seats.length;
        if (funded) r.status = Status.Funded;

        usdc.safeTransferFrom(msg.sender, address(this), r.stake);
        emit Deposited(id, msg.sender);
        if (funded) emit RoomFunded(id);
    }

    // --------------------------------------------------------------------- //
    //                            LIQUIDACIÓN                                //
    // --------------------------------------------------------------------- //

    /// @notice Paga la tabla firmada por el árbitro, a todos en una transacción.
    ///         Cualquiera puede presentarla (el árbitro lo hace por defecto; si
    ///         no, un asiento con la firma publicada en el registro), hasta su
    ///         `deadline`. Vencida, el árbitro firma de nuevo la MISMA tabla.
    ///
    ///  La tabla llega en el MISMO orden que `seats` de la sala: así cada
    ///  address se compara con el suyo (sin bucles anidados) y no puede repetirse.
    ///  La suma no puede pasar el neto (pozo menos la comisión congelada al abrir
    ///  la sala: `frozenFeeBpsOf`) ni dejar N o más
    ///  micro-USDC sin repartir: el resto (comisión + polvo) va a la plataforma.
    function settle(
        bytes32 id,
        address[] calldata seats,
        uint256[] calldata amounts,
        uint64 deadline,
        bytes calldata signature
    ) external nonReentrant {
        Room storage r = rooms[id];
        require(r.status == Status.Funded, "not funded");
        require(block.timestamp <= deadline, "payout expired");
        // La tabla no puede sobrevivir a la apertura del reembolso: si valieran
        // los dos a la vez, quien perdió se adelantaría con refundExpired. La
        // política del árbitro ya firma con este tope; el contrato no depende de
        // que no se equivoque. (uint256: sin desborde con cualquier plazo.)
        require(uint256(deadline) <= uint256(r.playDeadline) + REFUND_GRACE, "deadline too late");
        uint256 n = r.seats.length;
        require(seats.length == n && amounts.length == n, "bad table");
        bytes32 tableHash = _requirePayout(id, seats, amounts, deadline, signature);

        uint256 sum = 0;
        for (uint256 i = 0; i < n; i++) {
            require(seats[i] == r.seats[i], "bad seat");
            sum += amounts[i];
        }
        uint256 pot = r.stake * n;
        // net = pot menos comisión, en una sola expresión, y la parte de la
        // plataforma (`pot - sum`) sin variable propia: settle() vive cerca del
        // límite de stack del compilador. La firma se verifica aparte
        // (`_requirePayout`) por la misma razón.
        uint256 net = pot - (pot * r.frozenFeeBps) / BPS;
        require(sum <= net && net - sum < n, "bad sum");

        r.status = Status.Settled;
        emit Settled(id, tableHash, sum, pot - sum);

        _pay(id, platformWallet, pot - sum); // comisión + polvo del redondeo
        for (uint256 i = 0; i < n; i++) {
            _pay(id, seats[i], amounts[i]);
        }
    }

    // --------------------------------------------------------------------- //
    //                             REEMBOLSOS                                //
    // --------------------------------------------------------------------- //
    // Ningún camino puede dejar plata trabada para siempre. Los tres son de
    // bucle acotado (N <= 8) y devuelven EXACTAMENTE el stake a cada uno que
    // depositó; el que no depositó no recibe nada.

    /// @notice Venció el fondeo sin completarse: cada uno recupera lo suyo.
    function refundUnfunded(bytes32 id) external nonReentrant {
        Room storage r = rooms[id];
        require(r.status == Status.Funding, "not funding");
        require(block.timestamp > r.fundDeadline, "not expired");
        r.status = Status.Refunded;
        emit Refunded(id);
        _refundPaid(id, r);
    }

    /// @notice Se fondeó pero el árbitro no liquidó: pasada la gracia,
    ///         cualquiera devuelve el stake a los N.
    function refundExpired(bytes32 id) external nonReentrant {
        Room storage r = rooms[id];
        require(r.status == Status.Funded, "not funded");
        require(block.timestamp > uint256(r.playDeadline) + REFUND_GRACE, "not expired");
        r.status = Status.Refunded;
        emit Refunded(id);
        _refundPaid(id, r);
    }

    /// @notice Disputa o sala rota: el árbitro (o el dueño) cancela y reembolsa.
    ///         El árbitro lo usa también cuando SU plazo de fondeo vence, para
    ///         no dejar a nadie esperando el reembolso permissionless.
    function cancelRoom(bytes32 id) external nonReentrant {
        require(msg.sender == arbiter || msg.sender == owner(), "not allowed");
        Room storage r = rooms[id];
        require(r.status == Status.Funding || r.status == Status.Funded, "cant cancel");
        r.status = Status.Refunded;
        emit Refunded(id);
        _refundPaid(id, r);
    }

    function _refundPaid(bytes32 id, Room storage r) internal {
        for (uint256 i = 0; i < r.seats.length; i++) {
            address s = r.seats[i];
            if (paid[id][s]) _pay(id, s, r.stake);
        }
    }

    // --------------------------------------------------------------------- //
    //                          PAGOS Y RETIROS                              //
    // --------------------------------------------------------------------- //
    // El USDC de Circle revierte una transferencia a (o desde) una dirección de
    // su blacklist, y también cualquier transferencia mientras el token está en
    // pausa. Con los pagos empujados todos juntos, UN asiento en la blacklist
    // hacía revertir la liquidación y los tres reembolsos de su sala: la plata
    // de los otros 3 a 7 quedaba trabada para siempre. Ahora cada pago va por
    // su cuenta, y el que el USDC rechaza queda acreditado a su dueño.

    /// @dev Un pago de la sala `id`: se empuja, y si el USDC lo rechaza queda
    ///      acreditado en `owed[to]`. Lo llaman solo funciones `nonReentrant`,
    ///      con el estado de la sala ya cerrado (Settled/Refunded) ANTES del
    ///      primer envío.
    ///
    ///      El USDC recibe SIEMPRE exactamente `PAY_GAS`. `settle` y dos de los
    ///      reembolsos son permissionless y quien llama elige el gas: si el
    ///      resultado dependiera de ese gas, alguien podría mandar el justo para
    ///      que el pago de otro se quede sin gas y termine acreditado. Con el
    ///      presupuesto fijo, o quien llama alcanza a darlo (y el resultado es el
    ///      mismo con cualquier gas de más), o la transacción entera revierte.
    ///      Reemplaza la guarda anterior (1/63 del gas previo), cuya premisa no
    ///      vale detrás de un proxy como el del USDC: si la falta de gas ocurre
    ///      en la implementación, el proxy devuelve 1/64 de lo que recibió.
    function _pay(bytes32 id, address to, uint256 amount) internal {
        if (amount == 0) return;
        // EIP-150: un CALL recibe a lo sumo 63/64 de lo que queda. El margen
        // cubre el acceso en frío a la cuenta (2600) y lo que va hasta el CALL.
        require(gasleft() >= (PAY_GAS * 64) / 63 + 5_000, "insufficient gas");
        if (_tryTransfer(to, amount)) return;
        owed[to] += amount;
        emit Credited(id, to, amount);
    }

    /// @dev `usdc.transfer(to, amount)` con `PAY_GAS` de gas, sin revertir: true
    ///      solo si el token hizo el pago (devolvió `true`, o nada siendo un
    ///      contrato). Es la misma función que en Escrow1v1:
    ///      `SafeERC20._safeTransfer(token, to, value, false)` de OpenZeppelin
    ///      5.6.1 copiado tal cual, con UN cambio: el CALL recibe `PAY_GAS` en vez
    ///      de `gas()`. Como el original, copia a lo sumo 32 bytes de la
    ///      respuesta: un token que devolviera una respuesta enorme no puede
    ///      cobrarle a quien llama el gas de copiarla.
    function _tryTransfer(address to, uint256 amount) private returns (bool success) {
        address token = address(usdc);
        bytes4 selector = IERC20.transfer.selector;
        uint256 g = PAY_GAS;

        assembly ("memory-safe") {
            let fmp := mload(0x40)
            mstore(0x00, selector)
            mstore(0x04, and(to, shr(96, not(0))))
            mstore(0x24, amount)
            success := call(g, token, 0, 0x00, 0x44, 0x00, 0x20)
            // Si el call salió bien y devolvió true, listo. Si no, solo cuenta
            // como pago si el token es un contrato y no devolvió nada.
            if iszero(and(success, eq(mload(0x00), 1))) {
                success := and(success, and(iszero(returndatasize()), gt(extcodesize(token), 0)))
            }
            mstore(0x40, fmp)
        }
    }

    /// @notice Cobra lo que `msg.sender` tiene acreditado.
    function withdraw() external nonReentrant {
        _withdraw(msg.sender);
    }

    /// @notice Le entrega a `account` lo que tiene acreditado. Cualquiera puede
    ///         llamarla (el árbitro, por ejemplo, cuando el USDC sale de su
    ///         pausa): la plata sale SOLO hacia `account`, nunca hacia quien
    ///         llama. Una dirección que sigue en la blacklist no cobra, y su
    ///         crédito queda intacto (el revert deshace el cero).
    function withdrawFor(address account) external nonReentrant {
        _withdraw(account);
    }

    function _withdraw(address account) internal {
        uint256 amount = owed[account];
        require(amount > 0, "nothing owed");
        owed[account] = 0;
        emit Withdrawn(account, amount);
        usdc.safeTransfer(account, amount);
    }

    // --------------------------------------------------------------------- //
    //                              VISTAS                                   //
    // --------------------------------------------------------------------- //

    /// @notice Estado de una sala (el árbitro la lee cada tick mientras fondea).
    function roomOf(bytes32 id)
        external
        view
        returns (
            address[] memory seats,
            uint256 stake,
            uint8 paidCount,
            uint64 fundDeadline,
            uint64 playDeadline,
            Status status
        )
    {
        Room storage r = rooms[id];
        return (r.seats, r.stake, r.paidCount, r.fundDeadline, r.playDeadline, r.status);
    }

    /// @notice La comisión con la que se abrió la sala: la que se cobra al
    ///         liquidar, aunque `feeBps` cambie después (0 si la sala no existe).
    ///         Va aparte de `roomOf` a propósito: así `roomOf` conserva la forma
    ///         que ya leen los agentes publicados.
    function frozenFeeBpsOf(bytes32 id) external view returns (uint16) {
        return rooms[id].frozenFeeBps;
    }

    /// @notice Asientos que YA depositaron (en el orden de la lista). Una sola
    ///         llamada en vez de N lecturas de `paid`.
    function depositors(bytes32 id) external view returns (address[] memory out) {
        Room storage r = rooms[id];
        out = new address[](r.paidCount);
        uint256 k = 0;
        for (uint256 i = 0; i < r.seats.length; i++) {
            if (paid[id][r.seats[i]]) out[k++] = r.seats[i];
        }
    }

    /// @notice Hash de una lista de asientos, tal como lo atan los pases.
    function seatsHashOf(address[] calldata seats) external pure returns (bytes32) {
        return keccak256(abi.encode(seats));
    }

    /// @notice Hash de una tabla de pagos, tal como lo firma el árbitro.
    function tableHashOf(address[] calldata seats, uint256[] calldata amounts) external pure returns (bytes32) {
        return keccak256(abi.encode(seats, amounts));
    }

    /// @notice Digest EIP-712 del pase (útil para backend/tests).
    function seatDigest(
        bytes32 id,
        bytes32 seatsHash,
        uint256 stake,
        uint64 fundDeadline,
        uint64 playDeadline,
        address player
    ) external view returns (bytes32) {
        return _seatDigest(id, seatsHash, stake, fundDeadline, playDeadline, player);
    }

    /// @notice Digest EIP-712 de la tabla de pagos (útil para backend/tests).
    function payoutDigest(bytes32 id, bytes32 tableHash, uint64 deadline) external view returns (bytes32) {
        return _payoutDigest(id, tableHash, deadline);
    }

    // --------------------------------------------------------------------- //
    //                              INTERNOS                                 //
    // --------------------------------------------------------------------- //

    /// @dev Digest EIP-712 del pase, compartido por la vista pública `seatDigest`
    ///      y por `_requireSeat`. Antes se repetía igual en los dos lugares; un
    ///      drift entre las copias haría que un chequeo offchain contra la vista
    ///      pasara mientras `open`/`deposit` fallan en producción con "bad seat".
    function _seatDigest(
        bytes32 id,
        bytes32 seatsHash,
        uint256 stake,
        uint64 fundDeadline,
        uint64 playDeadline,
        address player
    ) internal view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(SEAT_TYPEHASH, id, seatsHash, stake, fundDeadline, playDeadline, player))
        );
    }

    /// @dev Digest EIP-712 de la tabla, compartido por la vista `payoutDigest`
    ///      y por `settle` (misma razón que `_seatDigest`: una sola copia).
    function _payoutDigest(bytes32 id, bytes32 tableHash, uint64 deadline) internal view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(PAYOUT_TYPEHASH, id, tableHash, deadline)));
    }

    /// @dev La tabla la firmó el árbitro, con ESE vencimiento. Devuelve su hash.
    function _requirePayout(
        bytes32 id,
        address[] calldata seats,
        uint256[] calldata amounts,
        uint64 deadline,
        bytes calldata signature
    ) internal view returns (bytes32 tableHash) {
        tableHash = keccak256(abi.encode(seats, amounts));
        require(ECDSA.recover(_payoutDigest(id, tableHash, deadline), signature) == arbiter, "bad signature");
    }

    function _requireSeat(
        bytes32 id,
        bytes32 seatsHash,
        uint256 stake,
        uint64 fundDeadline,
        uint64 playDeadline,
        address player,
        bytes calldata seatSig
    ) internal view {
        bytes32 digest = _seatDigest(id, seatsHash, stake, fundDeadline, playDeadline, player);
        require(ECDSA.recover(digest, seatSig) == arbiter, "bad seat");
    }

    function _isSeat(address[] storage seats, address a) internal view returns (bool) {
        for (uint256 i = 0; i < seats.length; i++) {
            if (seats[i] == a) return true;
        }
        return false;
    }

    function _requireDistinct(address[] storage seats) internal view {
        for (uint256 i = 0; i < seats.length; i++) {
            require(seats[i] != address(0), "zero address");
            for (uint256 j = i + 1; j < seats.length; j++) {
                require(seats[i] != seats[j], "duplicate seat");
            }
        }
    }
}
