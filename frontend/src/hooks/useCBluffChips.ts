import { useCallback, useEffect, useState } from 'react';
import { useAccount, usePublicClient, useWriteContract } from 'wagmi';
import { useZamaSDK } from '@zama-fhe/react-sdk';
import { CBLUFF_ADDRESS, CBLUFF_ABI } from '../lib/contracts';

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const ZERO_BYTES32 = '0x0000000000000000000000000000000000000000000000000000000000000000';

export function useCBluffChips(operatorTarget?: `0x${string}`) {
  const { address, isConnected } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const sdk = useZamaSDK();

  const isDeployed = CBLUFF_ADDRESS.toLowerCase() !== ZERO_ADDR;

  const [balance, setBalance] = useState<string | null>(null);
  const [canClaim, setCanClaim] = useState(false);
  const [isOperator, setIsOperator] = useState(false);
  const [busy, setBusy] = useState('');

  const refresh = useCallback(async () => {
    if (!isDeployed || !publicClient || !address || !isConnected) return;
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
  }, [isDeployed, publicClient, address, isConnected, operatorTarget]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const decryptBalance = useCallback(async () => {
    if (!isDeployed || !publicClient || !address || !isConnected) return;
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
      const res = await sdk.decryption.decryptValues([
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
  }, [isDeployed, publicClient, address, isConnected, sdk]);

  const claimChips = useCallback(async () => {
    if (!isDeployed || !publicClient) return;
    setBusy('Claiming...');
    try {
      const hash = await writeContractAsync({
        address: CBLUFF_ADDRESS,
        abi: CBLUFF_ABI,
        functionName: 'claim',
      });
      await publicClient.waitForTransactionReceipt({ hash });
      await refresh();
      await decryptBalance();
    } finally {
      setBusy('');
    }
  }, [isDeployed, publicClient, writeContractAsync, refresh, decryptBalance]);

  const authorizeOperator = useCallback(async (target: `0x${string}`) => {
    if (!isDeployed || !publicClient) return;
    setBusy('Authorizing...');
    try {
      const expiry = Math.floor(Date.now() / 1000) + 7 * 24 * 3600;
      const hash = await writeContractAsync({
        address: CBLUFF_ADDRESS,
        abi: CBLUFF_ABI,
        functionName: 'setOperator',
        args: [target, expiry],
      });
      await publicClient.waitForTransactionReceipt({ hash });
      await refresh();
    } finally {
      setBusy('');
    }
  }, [isDeployed, publicClient, writeContractAsync, refresh]);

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
