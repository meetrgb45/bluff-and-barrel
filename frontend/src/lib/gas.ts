// Zama fhEVM on Ethereum Sepolia uses standard EVM gas estimation.
// Do NOT pass manual gas overrides — the Zama RPC rejects transactions
// where the estimated gas limit exceeds its HCU (Homomorphic Computation Unit) cap.
// Let wagmi/MetaMask estimate gas naturally for all FHE operations.

export async function gasFor(_fnOrClient?: unknown, _publicClient?: unknown): Promise<Record<string, never>> {
  return {};
}

export const getGasOverrides = gasFor;
export const getHeavyGasOverrides = gasFor;

/**
 * Converts raw RPC / Infura / MetaMask errors into clean, actionable UX messages.
 */
export function formatTxError(err: any): string {
  const raw = String(err?.shortMessage || err?.message || 'Transaction failed');
  const match = raw.match(/have\s+(\d+)\s+want\s+(\d+)/i);
  if (/insufficient funds/i.test(raw) && match) {
    const haveEth = (Number(BigInt(match[1])) / 1e18).toFixed(4);
    const wantEth = (Number(BigInt(match[2])) / 1e18).toFixed(4);
    return `Not enough Sepolia ETH for gas (have ${haveEth} ETH, need ~${wantEth} ETH). Use Guest Mode for 0-ETH play or top up via a Sepolia faucet.`;
  }
  if (/insufficient funds/i.test(raw)) {
    return 'Not enough Sepolia ETH for gas. Use Guest Mode for 0-ETH play or top up from a Sepolia faucet.';
  }
  if (/user rejected|denied/i.test(raw)) {
    return 'Transaction cancelled.';
  }
  return raw;
}
