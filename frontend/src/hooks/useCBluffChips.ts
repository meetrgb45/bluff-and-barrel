import { useCallback, useEffect, useState } from 'react';
import { usePublicClient } from 'wagmi';
import { useZamaSDK } from '@zama-fhe/react-sdk';
import { CBLUFF_ADDRESS, CBLUFF_ABI } from '../lib/contracts';
import { useActivePlayer } from './useActivePlayer';
import { getGuestZamaSDK } from '../lib/guestWallet';

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const ZERO_BYTES32 = '0x0000000000000000000000000000000000000000000000000000000000000000';

export function useCBluffChips(operatorTarget?: `0x${string}`) {
  const { address, isReady, isGuest, sendTx } = useActivePlayer();
  const publicClient = usePublicClient();
  const walletSdk = useZamaSDK();

  const isDeployed = CBLUFF_ADDRESS.toLowerCase() !== ZERO_ADDR;

  const [balance, setBalance] = useState<string | null>(null);
  const [canClaim, setCanClaim] = useState(false);
  const [isOperator, setIsOperator] = useState(false);
  const [busy, setBusy] = useState('');

  const refresh = useCallback(async () => {
    if (!isDeployed || !publicClient || !address || !isReady) return;
    try {
      const [claimable, op] = await Promise.all([
        publicClient.readContract({
          address: CBLUFF_ADDRESS,
          abi: CBLUFF_ABI,
          functionName: 'canClaim',
          args: [address],
        }) as Promise<boolean>,
        operatorTarget
          ? (publicClient.readContract({
              address: CBLUFF_ADDRESS,
              abi: CBLUFF_ABI,
              functionName: 'isOperator',
              args: [address, operatorTarget],
            }) as Promise<boolean>)
          : Promise.resolve(false),
      ]);
      setCanClaim(claimable);
      setIsOperator(op);
    } catch {}
  }, [isDeployed, publicClient, address, isReady, operatorTarget]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const decryptBalance = useCallback(async () => {
    if (!isDeployed || !publicClient || !address || !isReady) return;
    setBusy('Decrypting...');
    try {
      const handle = await publicClient.readContract({
        address: CBLUFF_ADDRESS,
        abi: CBLUFF_ABI,
        functionName: 'confidentialBalanceOf',
        args: [address],
      }) as `0x${string}`;
      if (!handle || handle === ZERO_BYTES32) {
        setBalance('0');
        setBusy('');
        return;
      }
      const activeSdk = isGuest ? getGuestZamaSDK(publicClient) : walletSdk;
      const res = await activeSdk.decryption.decryptValues([
        { encryptedValue: handle, contractAddress: CBLUFF_ADDRESS },
      ]);
      const raw = res[handle];
      if (raw !== undefined) {
        setBalance((Number(raw) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 2 }));
      }
    } catch (e) {
      console.warn('[useCBluffChips] decrypt error:', e);
    }
    setBusy('');
  }, [isDeployed, publicClient, address, isReady, isGuest, walletSdk]);

  const claimChips = useCallback(async () => {
    if (!isDeployed || !publicClient) return;
    setBusy('Claiming...');
    try {
      await sendTx({
        address: CBLUFF_ADDRESS,
        abi: CBLUFF_ABI,
        functionName: 'claim',
      });
      await refresh();
      await decryptBalance();
    } finally {
      setBusy('');
    }
  }, [isDeployed, publicClient, sendTx, refresh, decryptBalance]);

  const authorizeOperator = useCallback(async (target: `0x${string}`) => {
    if (!isDeployed || !publicClient) return;
    setBusy('Authorizing...');
    try {
      const expiry = Math.floor(Date.now() / 1000) + 7 * 24 * 3600;
      await sendTx({
        address: CBLUFF_ADDRESS,
        abi: CBLUFF_ABI,
        functionName: 'setOperator',
        args: [target, expiry],
      });
      await refresh();
    } finally {
      setBusy('');
    }
  }, [isDeployed, publicClient, sendTx, refresh]);

  return {
    isDeployed,
    balance,
    canClaim,
    isOperator,
    busy,
    refresh,
    decryptBalance,
    claimChips,
    authorizeOperator,
  };
}
