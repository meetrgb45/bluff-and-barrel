import type { PublicClient } from 'viem';

export const PYTH_BTC_USD_FEED_ID = '0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43';
export const PYTH_ETH_USD_FEED_ID = '0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace';
export const CHAINLINK_LINK_USD_FEED_ID = '0x8ac0c70fff57e9aefdf5edf44b51d62c2d433653cbb2cf5cc06bb115af04d221';

export interface MarketFeed {
  key: 'BTC' | 'ETH' | 'LINK';
  label: string;
  symbol: string;
  feedId: `0x${string}`;
  binanceSymbol: string;
}

export const MARKET_FEEDS: MarketFeed[] = [
  { key: 'BTC', label: 'BTC', symbol: 'BTC/USD', feedId: PYTH_BTC_USD_FEED_ID, binanceSymbol: 'BTCUSDT' },
  { key: 'ETH', label: 'ETH', symbol: 'ETH/USD', feedId: PYTH_ETH_USD_FEED_ID, binanceSymbol: 'ETHUSDT' },
  { key: 'LINK', label: 'LINK', symbol: 'LINK/USD', feedId: CHAINLINK_LINK_USD_FEED_ID, binanceSymbol: 'LINKUSDT' },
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

/**
 * MarketBarrelGame uses ChainlinkPriceOracle on Sepolia (on-chain AggregatorV3),
 * which requires no off-chain VAA updateData or update fee.
 */
export async function getPythPriceUpdate(
  _publicClient: PublicClient,
  _feedId: `0x${string}` = PYTH_BTC_USD_FEED_ID
): Promise<{
  updateData: `0x${string}`[];
  fee: bigint;
}> {
  return { updateData: [], fee: 0n };
}
