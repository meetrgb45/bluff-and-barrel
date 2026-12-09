import type { PublicClient } from 'viem';
import { MARKET_BARREL_ADDRESS, MARKET_BARREL_ABI } from './contracts';

export const PYTH_BTC_USD_FEED_ID = '0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43';
export const PYTH_ETH_USD_FEED_ID = '0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace';
export const PYTH_SOL_USD_FEED_ID = '0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d';

export interface MarketFeed {
  key: 'BTC' | 'ETH' | 'SOL';
  label: string;
  symbol: string;
  feedId: `0x${string}`;
  binanceSymbol: string;
}

export const MARKET_FEEDS: MarketFeed[] = [
  { key: 'BTC', label: 'BTC', symbol: 'BTC/USD', feedId: PYTH_BTC_USD_FEED_ID, binanceSymbol: 'BTCUSDT' },
  { key: 'ETH', label: 'ETH', symbol: 'ETH/USD', feedId: PYTH_ETH_USD_FEED_ID, binanceSymbol: 'ETHUSDT' },
  { key: 'SOL', label: 'SOL', symbol: 'SOL/USD', feedId: PYTH_SOL_USD_FEED_ID, binanceSymbol: 'SOLUSDT' },
];

export function getMarketByFeedId(feedId?: string): MarketFeed {
  const lower = (feedId || '').toLowerCase();
  return MARKET_FEEDS.find((m) => m.feedId.toLowerCase() === lower) || MARKET_FEEDS[0];
}

export async function fetchMarketPrice(binanceSymbol = 'BTCUSDT'): Promise<number | null> {
  try {
    const res = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${binanceSymbol}`);
    if (!res.ok) return null;
    const data = await res.json();
    const p = parseFloat(data.price);
    return Number.isFinite(p) ? p : null;
  } catch {
    return null;
  }
}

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
 * Fetches latest signed price update VAA from Pyth Hermes API (free, no API key)
 * and queries the active on-chain oracle for its exact update fee.
 */
export async function getPythPriceUpdate(
  publicClient: PublicClient,
  feedId: `0x${string}` = PYTH_BTC_USD_FEED_ID
): Promise<{
  updateData: `0x${string}`[];
  fee: bigint;
}> {
  try {
    const res = await fetch(
      `https://hermes.pyth.network/v2/updates/price/latest?ids[]=${feedId}&encoding=hex`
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
