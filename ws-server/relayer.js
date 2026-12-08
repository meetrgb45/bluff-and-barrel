import { ethers } from 'ethers';

const RPC_URL = process.env.ETH_SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
const FORWARDER_ADDRESS = process.env.FORWARDER_ADDRESS || '0x8B67356514b9E7BCF5af3EEb67950C37E3DA411a';

const FORWARDER_ABI = [
  'function execute((address from, address to, uint256 value, uint256 gas, uint256 deadline, bytes data, bytes signature) request) external payable',
  'function verify((address from, address to, uint256 value, uint256 gas, uint256 deadline, bytes data, bytes signature) request) external view returns (bool)',
];

const provider = new ethers.JsonRpcProvider(RPC_URL);
const relayerKey =
  process.env.RELAYER_PRIVATE_KEY ||
  (process.env.BOT_PRIVATE_KEYS || '').split(',').map((k) => k.trim()).find(Boolean) ||
  '';

const relayer = relayerKey ? new ethers.Wallet(relayerKey, provider) : null;
let relayQueue = Promise.resolve();

export function getRelayerStatus() {
  return {
    enabled: Boolean(relayer && FORWARDER_ADDRESS !== ethers.ZeroAddress),
    address: relayer ? relayer.address : null,
    forwarder: FORWARDER_ADDRESS,
  };
}

export function relayForwardRequest(request, forwarderOverride) {
  const run = async () => {
    if (!relayer) throw new Error('Relayer not configured (set RELAYER_PRIVATE_KEY on ws-server)');
    const fwdAddr = forwarderOverride || FORWARDER_ADDRESS;
    if (!fwdAddr || fwdAddr === ethers.ZeroAddress) {
      throw new Error('FORWARDER_ADDRESS not configured');
    }

    const forwarder = new ethers.Contract(fwdAddr, FORWARDER_ABI, relayer);
    const reqTuple = {
      from: request.from,
      to: request.to,
      value: BigInt(request.value || 0),
      gas: BigInt(request.gas || 1_500_000),
      deadline: Number(request.deadline),
      data: request.data,
      signature: request.signature,
    };

    const valid = await forwarder.verify(reqTuple);
    if (!valid) throw new Error('Invalid or expired forwarder signature');

    // Ensure enough gasLimit so EIP-150 (63/64) leaves >= reqTuple.gas for the inner call
    const gasLimit = reqTuple.gas + reqTuple.gas / 32n + 150_000n;
    const tx = await forwarder.execute(reqTuple, { value: reqTuple.value, gasLimit });
    await tx.wait();
    return tx.hash;
  };

  // Serialize relayer txs to avoid nonce collisions under concurrent guest actions
  const next = relayQueue.then(run, run);
  relayQueue = next.catch(() => {});
  return next;
}
