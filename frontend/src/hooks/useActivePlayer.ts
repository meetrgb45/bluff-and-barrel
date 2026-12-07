import { useCallback } from 'react';
import { useAccount, usePublicClient, useWriteContract } from 'wagmi';
import { useGameStore } from '../stores/gameStore';
import { getOrCreateGuestAccount, signAndRelayTx } from '../lib/guestWallet';

/**
 * Unified player hook:
 * - If a MetaMask/WalletConnect wallet is connected, uses it directly.
 * - Otherwise, if Guest Mode is active, uses the local ephemeral keypair + gasless ERC-2771 relayer.
 */
export function useActivePlayer() {
  const { address: walletAddress, isConnected, connector, status } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const isGuestMode = useGameStore((s) => s.isGuestMode);
  const setGuestMode = useGameStore((s) => s.setGuestMode);

  const isWalletReady = Boolean(
    isConnected &&
    status === 'connected' &&
    walletAddress &&
    connector &&
    typeof connector.getChainId === 'function'
  );
  const isGuest = !isWalletReady && isGuestMode;
  const address = isWalletReady
    ? walletAddress
    : isGuest
      ? getOrCreateGuestAccount().address
      : undefined;

  const isReady = Boolean(address && (isWalletReady || isGuest));

  const sendTx = useCallback(async (params: {
    address: `0x${string}`;
    abi: any;
    functionName: string;
    args?: any[];
    value?: bigint;
    gameId?: number | bigint;
  }): Promise<`0x${string}`> => {
    if (!publicClient) throw new Error('RPC client not ready');

    if (isWalletReady && connector) {
      const hash = await writeContractAsync({
        connector,
        address: params.address,
        abi: params.abi,
        functionName: params.functionName,
        args: params.args,
        value: params.value,
      });
      await publicClient.waitForTransactionReceipt({ hash });
      return hash;
    }

    if (isGuest) {
      return signAndRelayTx({
        publicClient,
        to: params.address,
        abi: params.abi,
        functionName: params.functionName,
        args: params.args,
        value: params.value,
        gameId: params.gameId,
      });
    }

    throw new Error('Wallet connector is not ready — please reconnect your wallet or switch to Guest Mode.');
  }, [publicClient, isWalletReady, connector, isGuest, writeContractAsync]);

  return {
    address,
    isConnected: isWalletReady,
    isGuest,
    isReady,
    setGuestMode,
    sendTx,
  };
}
