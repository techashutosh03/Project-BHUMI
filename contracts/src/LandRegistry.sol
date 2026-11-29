// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title LandRegistry
 * @notice B.H.U.M.I. — immutable trust and audit layer for land mutation.
 *
 * SCOPE (Architecture.pdf §11, §44.13):
 *   This contract is intentionally MINIMAL. Only the operations the Phase 1 MVP
 *   requires are implemented:
 *
 *     registerProperty(...)
 *     transferOwnership(...)
 *     getProperty(...)
 *     getCurrentOwner(...)
 *
 *   Events:
 *     PropertyRegistered(...)
 *     OwnershipTransferred(...)
 *
 *   Dispute resolution, freeze/unfreeze and governance are explicitly OUT OF
 *   SCOPE and must not be added without an approved architecture change.
 *
 * STORAGE BOUNDARY (Architecture.pdf §6.2):
 *   Only cryptographic proofs and the ownership projection live on-chain.
 *   No Aadhaar, PAN, name, phone, email, document contents, or IPFS CID is ever
 *   written here — see Rules.md §7.1.
 *
 * ACCESS CONTROL (Architecture.pdf §12):
 *   Citizens have NO direct write access. Only addresses holding REGISTRAR_ROLE
 *   may register or transfer. In practice this is the Government relayer wallet
 *   operated by the backend (Rules.md §8.1), which pays gas on the citizen's
 *   behalf — citizens never need MetaMask or crypto.
 *
 * D-003:
 *   `paymentHash` is deliberately NOT part of the on-chain struct. It is stored
 *   off-chain in Payment.paymentHash and BlockchainRecord.paymentHash.
 */
contract LandRegistry {
    // ---------------------------------------------------------------------
    // Errors (custom errors are cheaper than revert strings)
    // ---------------------------------------------------------------------
    error NotRegistrar(address caller);
    error InvalidPropertyId();
    error InvalidHash();
    error PropertyAlreadyExists(bytes32 propertyId);
    error PropertyDoesNotExist(bytes32 propertyId);
    error CannotTransferToCurrentOwner(bytes32 propertyId);
    error CannotTransferToZeroAddress();
    error ArrayLengthMismatch();

    // ---------------------------------------------------------------------
    // Types
    // ---------------------------------------------------------------------
    bytes32 public constant REGISTRAR_ROLE = keccak256("REGISTRAR_ROLE");
    bytes32 public constant DEFAULT_ADMIN_ROLE = 0x00;

    /**
     * @dev The only data B.H.U.M.I. puts on-chain.
     * `metadataHash` is the SHA-256 of the canonicalised property metadata
     * (Architecture.pdf §22) — never the metadata itself.
     */
    struct Property {
        bytes32 propertyId;
        address currentOwner;
        bytes32 documentHash;
        bytes32 metadataHash;
        uint256 registeredAt;
        uint256 lastTransferAt;
        bool exists;
    }

    // ---------------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------------
    mapping(bytes32 => Property) private _properties;
    mapping(address => bool) private _registrars;
    address private _admin;

    uint256 public totalProperties;

    // ---------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------
    event PropertyRegistered(
        bytes32 indexed propertyId,
        address indexed owner,
        bytes32 documentHash,
        uint256 timestamp
    );

    event OwnershipTransferred(
        bytes32 indexed propertyId,
        address indexed from,
        address indexed to,
        bytes32 documentHash,
        uint256 timestamp
    );

    event RegistrarGranted(address indexed account);
    event RegistrarRevoked(address indexed account);

    // ---------------------------------------------------------------------
    // Modifiers
    // ---------------------------------------------------------------------
    modifier onlyRegistrar() {
        if (!_registrars[msg.sender] && msg.sender != _admin) {
            revert NotRegistrar(msg.sender);
        }
        _;
    }

    constructor() {
        _admin = msg.sender;
        _registrars[msg.sender] = true;
        emit RegistrarGranted(msg.sender);
    }

    // ---------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------
    function admin() external view returns (address) {
        return _admin;
    }

    function grantRegistrar(address account) external {
        require(msg.sender == _admin, "only admin");
        require(account != address(0), "zero address");
        _registrars[account] = true;
        emit RegistrarGranted(account);
    }

    function revokeRegistrar(address account) external {
        require(msg.sender == _admin, "only admin");
        _registrars[account] = false;
        emit RegistrarRevoked(account);
    }

    function isRegistrar(address account) external view returns (bool) {
        return _registrars[account] || account == _admin;
    }

    // ---------------------------------------------------------------------
    // Core operations
    // ---------------------------------------------------------------------

    /**
     * @notice Register a property for the first time.
     * @param propertyId    keccak256 of the Khasra number (see blockchain.service.toPropertyId)
     * @param owner         The citizen's blockchain ownership identity
     * @param documentHash  SHA-256 of the exact uploaded document bytes
     * @param metadataHash  SHA-256 of the canonicalised property metadata
     */
    function registerProperty(
        bytes32 propertyId,
        address owner,
        bytes32 documentHash,
        bytes32 metadataHash
    ) external onlyRegistrar returns (bool) {
        if (propertyId == bytes32(0)) revert InvalidPropertyId();
        if (owner == address(0)) revert CannotTransferToZeroAddress();
        if (documentHash == bytes32(0)) revert InvalidHash();
        if (_properties[propertyId].exists) revert PropertyAlreadyExists(propertyId);

        _properties[propertyId] = Property({
            propertyId: propertyId,
            currentOwner: owner,
            documentHash: documentHash,
            metadataHash: metadataHash,
            registeredAt: block.timestamp,
            lastTransferAt: block.timestamp,
            exists: true
        });

        totalProperties += 1;

        emit PropertyRegistered(propertyId, owner, documentHash, block.timestamp);
        return true;
    }

    /**
     * @notice Transfer ownership of an existing property.
     * @dev A new document hash accompanies every transfer so the previous
     *      hash remains discoverable via the event log — history is never erased.
     */
    function transferOwnership(
        bytes32 propertyId,
        address newOwner,
        bytes32 documentHash
    ) external onlyRegistrar returns (bool) {
        Property storage p = _properties[propertyId];

        if (!p.exists) revert PropertyDoesNotExist(propertyId);
        if (newOwner == address(0)) revert CannotTransferToZeroAddress();
        if (newOwner == p.currentOwner) revert CannotTransferToCurrentOwner(propertyId);
        if (documentHash == bytes32(0)) revert InvalidHash();

        address previousOwner = p.currentOwner;

        p.currentOwner = newOwner;
        p.documentHash = documentHash;
        p.lastTransferAt = block.timestamp;

        emit OwnershipTransferred(
            propertyId,
            previousOwner,
            newOwner,
            documentHash,
            block.timestamp
        );

        return true;
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    function getProperty(bytes32 propertyId)
        external
        view
        returns (
            bytes32 id,
            address currentOwner,
            bytes32 documentHash,
            bytes32 metadataHash,
            uint256 registeredAt,
            uint256 lastTransferAt,
            bool exists
        )
    {
        Property memory p = _properties[propertyId];
        if (!p.exists) revert PropertyDoesNotExist(propertyId);

        return (
            p.propertyId,
            p.currentOwner,
            p.documentHash,
            p.metadataHash,
            p.registeredAt,
            p.lastTransferAt,
            p.exists
        );
    }

    function getCurrentOwner(bytes32 propertyId) external view returns (address) {
        Property memory p = _properties[propertyId];
        if (!p.exists) revert PropertyDoesNotExist(propertyId);
        return p.currentOwner;
    }

    /** @notice Cheap existence check for the public verification endpoint. */
    function propertyExists(bytes32 propertyId) external view returns (bool) {
        return _properties[propertyId].exists;
    }

    /**
     * @notice Retrieve the document hash currently committed for a property.
     * @dev Used by `/api/verify/:khasraNumber` to compare against PostgreSQL.
     */
    function getDocumentHash(bytes32 propertyId) external view returns (bytes32) {
        Property memory p = _properties[propertyId];
        if (!p.exists) revert PropertyDoesNotExist(propertyId);
        return p.documentHash;
    }
}
