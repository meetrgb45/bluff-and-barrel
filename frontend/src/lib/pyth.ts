import type { PublicClient } from 'viem';
import { MARKET_BARREL_ADDRESS, MARKET_BARREL_ABI } from './contracts';

export const PYTH_BTC_USD_FEED_ID = '0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43';

const PYTH_ORACLE_FEE_ABI = [
  {
    type: 'function',
    name: 'getUpdateFee',
    inputs: [{ name: 'updateData', type: 'bytes[]' }],
    outputs: [{ type: 'uint256' }],
    stateMutability: 'view',
  },
] as const;

/**
 * Fetches latest signed BTC/USD price update VAA from Pyth Hermes API (free, no API key)
 * and queries the active on-chain oracle for its exact update fee.
 */
export async function getPythPriceUpdate(publicClient: PublicClient): Promise<{
  updateData: `0x${string}`[];
  fee: bigint;
}> {
  try {
    const res = await fetch(
      `https://hermes.pyth.network/v2/updates/price/latest?ids[]=${PYTH_BTC_USD_FEED_ID}&encoding=hex`
    );
    if (!res.ok) return { updateData: [], fee: 0n };
    const json = await res.json();
    const hexItems: string[] = json?.binary?.data || [];
    const updateData = hexItems.map((h) => (h.startsWith('0x') ? h : `0x${h}`) as `0x${string}`);
    if (updateData.length === 0) return { updateData: [], fee: 0n };

    const oracleAddr = await publicClient.readContract({
      address: MARKET_BARREL_ADDRESS,
      abi: MARKET_BARREL_ABI,
      functionName: 'oracle',
    }) as `0x${string}`;

    let fee = 0n;
    try {
      fee = await publicClient.readContract({
        address: oracleAddr,
        abi: PYTH_ORACLE_FEE_ABI,
        functionName: 'getUpdateFee',
        args: [updateData],
      }) as bigint;
    } catch {
      fee = 0n; // MockPriceOracle doesn't implement getUpdateFee
    }
    return { updateData, fee };
  } catch {
    return { updateData: [], fee: 0n };
  }
}
