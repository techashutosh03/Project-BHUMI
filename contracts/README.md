# `contracts/`

Solidity smart contracts for B.H.U.M.I.

## Files

| Path | Purpose |
|---|---|
| `src/LandRegistry.sol` | The only MVP contract |

## Scope

`LandRegistry.sol` implements **exactly** the surface required by
`project_docs/Architecture.md` §11:

**Functions**
```
registerProperty(bytes32 propertyId, address owner, bytes32 documentHash, bytes32 metadataHash)
transferOwnership(bytes32 propertyId, address newOwner, bytes32 documentHash)
getProperty(bytes32 propertyId)
getCurrentOwner(bytes32 propertyId)
getDocumentHash(bytes32 propertyId)   // used by /api/verify
propertyExists(bytes32 propertyId)     // used by /api/verify
```

**Admin**
```
grantRegistrar(address)  /  revokeRegistrar(address)  /  isRegistrar(address)
```

**Events**
```
PropertyRegistered(bytes32 indexed propertyId, address indexed owner, bytes32 documentHash, uint256 timestamp)
OwnershipTransferred(bytes32 indexed propertyId, address indexed from, address indexed to, bytes32 documentHash, uint256 timestamp)
```

## Deliberately absent

- `freezeProperty` / `unfreezeProperty`
- `markDisputed` / `resolveDispute`
- Any `paymentHash` field (`DECISIONS.md` D-003)
- Any personal data, document content, or IPFS CID (`Rules.md` §7.1)
- Upgradeability / proxies

Adding any of these requires an approved architecture change.

## Access control

Citizens have **no** write access. Writes require `REGISTRAR_ROLE`, which in
practice is the Government relayer wallet operated by the backend. The relayer
pays gas, so citizens never touch crypto.

## Build

No Hardhat project is committed yet. To compile and deploy:

```bash
npm init -y
npm install --save-dev hardhat
npx hardhat init          # choose a minimal Solidity project
# copy src/LandRegistry.sol into contracts/
npx hardhat compile
npx hardhat test
```

Deployment (local node or a testnet):

```bash
npx hardhat run scripts/deploy.js --network localhost
```

Then set in `Backend/.env`:

```env
BLOCKCHAIN_RPC_URL=<rpc endpoint>
SMART_CONTRACT_ADDRESS=<deployed address>
GOV_WALLET_PRIVATE_KEY=<relayer key — backend only, never committed>
```

## Required contract tests

Per `Architecture.md` §41, before the contract is trusted:

- [ ] Authorized registration succeeds
- [ ] Unauthorized registration reverts (`NotRegistrar`)
- [ ] Authorized ownership transfer succeeds
- [ ] Unauthorized transfer reverts
- [ ] Invalid property id reverts
- [ ] Duplicate registration reverts
- [ ] Transfer to current owner reverts
- [ ] Transfer to zero address reverts
- [ ] Correct event emitted (`PropertyRegistered` / `OwnershipTransferred`)
- [ ] Current owner updated
- [ ] Document hash stored
- [ ] Metadata hash stored
