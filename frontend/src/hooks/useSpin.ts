import { useCallback, useState } from 'react';
import { useAccount, usePublicClient, useWriteContract } from 'wagmi';
import { useDecryptPublicValues } from '@zama-fhe/react-sdk';
import { GAME_ADDRESS, GAME_ABI, DEVIL_GAME_ADDRESS, DEVIL_GAME_ABI, CHAOS_GAME_ADDRESS, CHAOS_GAME_ABI } from '../lib/contracts';
import { useGameStore } from '../stores/gameStore';
import { gasFor } from '../lib/gas';
import { wsNotify } from './useWebSocket';

export type SpinOutcome = 'click' | 'bang' | null;

function getContracts(mode: string) {
  if (mode === 'devil') return { address: DEVIL_GAME_ADDRESS, abi: DEVIL_GAME_ABI };
  if (mode === 'chaos') return { address: CHAOS_GAME_ADDRESS, abi: CHAOS_GAME_ABI };
  return { address: GAME_ADDRESS, abi: GAME_ABI };
}

export function useSpin() {
  const { address, isConnected } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const gameId = useGameStore((s) => s.gameId);
  const gameMode = useGameStore((s) => s.gameMode);
  const state = useGameStore((s) => s.state);
  const pendingSpinner = useGameStore((s) => s.pendingSpinner);
  const [spinning, setSpinning] = useState(false);
  const [outcome, setOutcome] = useState<SpinOutcome>(null);

  const decryptPublicValues = useDecryptPublicValues();

  // I need to pull the trigger if I am the pendingSpinner
  const isMySpinTurn = !!(address && pendingSpinner &&
    pendingSpinner.toLowerCase() === address.toLowerCase());

  const resolveSpin = useCallback(async () => {
    if (!publicClient || gameId === null || !isConnected || spinning) return;

    setSpinning(true);
    setOutcome(null);
    const { address: gameAddr, abi } = getContracts(gameMode);

    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        if (attempt > 0) await new Promise(r => setTimeout(r, 3000 * attempt));

        // Step 1: Get spin result handle (MultiSpinning in Devil mode uses per-player handle)
        const isDevilMulti = gameMode === 'devil' && state === 'MultiSpinning' && address;
        const spinHandle = await publicClient.readContract({
          address: gameAddr,
          abi,
          functionName: isDevilMulti ? 'getMultiSpinHandle' : 'getPendingSpinHandle',
          args: isDevilMulti ? [BigInt(gameId), address] : [BigInt(gameId)],
        }) as `0x${string}`;

        const ZERO = '0x0000000000000000000000000000000000000000000000000000000000000000';
        if (!spinHandle || spinHandle === ZERO) { setSpinning(false); return; }

        // Step 2: Public decrypt via @zama-fhe/react-sdk
        const results = await decryptPublicValues.mutateAsync([spinHandle]);
        const fired = Boolean(results.clearValues[spinHandle]);

        // Step 3: Submit proof on-chain and wait for CONFIRMATION before revealing outcome
        const hash = await writeContractAsync({
          address: gameAddr, abi,
          functionName: 'publishSpinResult',
          args: [BigInt(gameId), fired, results.abiEncodedClearValues, results.decryptionProof],
          ...(await gasFor('publishSpinResult', publicClient)),
        });

        // Wait for the tx to be mined — outcome only shown after on-chain confirm
        await publicClient.waitForTransactionReceipt({ hash });
        wsNotify();
        // Set outcome BEFORE clearing spinning so animation state is never (false, null)
        setOutcome(fired ? 'bang' : 'click');
        setSpinning(false);
        return;
      } catch (e: any) {
        if (/User rejected|denied/i.test(e?.message || '')) { setSpinning(false); return; }
        console.warn(`[spin] attempt ${attempt + 1} failed:`, e?.message);
      }
    }
    setSpinning(false);
  }, [publicClient, gameId, gameMode, state, address, isConnected, spinning, decryptPublicValues, writeContractAsync]);

  const clearOutcome = useCallback(() => setOutcome(null), []);
  return { resolveSpin, spinning, outcome, clearOutcome, isMySpinTurn };
}
