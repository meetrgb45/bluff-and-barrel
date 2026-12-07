import { createWalletClient, encodeFunctionData, http, type PublicClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { sepolia } from 'wagmi/chains';
import { ZamaSDK } from '@zama-fhe/sdk';
import { createConfig as createViemZamaConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import { sepolia as sepoliaFhe, type FheChain } from '@zama-fhe/sdk/chains';
import { FORWARDER_ADDRESS, FORWARDER_ABI } from './contracts';

const GUEST_KEY_STORAGE = 'bluff_barrel_guest_pk';
let cachedGuestSdk: ZamaSDK | null = null;

export function getGuestZamaSDK(publicClient: PublicClient): ZamaSDK {
  if (cachedGuestSdk) return cachedGuestSdk;
  const account = getOrCreateGuestAccount();
  const walletClient = createWalletClient({
    account,
    chain: sepolia,
    transport: http('https://ethereum-sepolia-rpc.publicnode.com'),
  });
  const mySepolia = {
    ...sepoliaFhe,
    relayerUrl: 'https://relayer.testnet.zama.org',
  } as const satisfies FheChain;

  const config = createViemZamaConfig({
    chains: [mySepolia],
    publicClient,
    walletClient,
    relayers: { [mySepolia.id]: web() },
  });
  cachedGuestSdk = new ZamaSDK(config);
  return cachedGuestSdk;
}

export function getOrCreateGuestAccount(): PrivateKeyAccount {
  let pk = localStorage.getItem(GUEST_KEY_STORAGE) as `0x${string}` | null;
  if (!pk || !pk.startsWith('0x') || pk.length !== 66) {
    pk = generatePrivateKey();
    localStorage.setItem(GUEST_KEY_STORAGE, pk);
  }
  return privateKeyToAccount(pk);
}

export function getWsHttpUrl(): string {
  const wsUrl = import.meta.env.VITE_WS_URL || 'ws://localhost:8080';
  return wsUrl.replace(/^ws(s?):\/\//, 'http$1://');
}

export async function signAndRelayTx(params: {
  publicClient: PublicClient;
  to: `0x${string}`;
  abi: any;
  functionName: string;
  args?: any[];
  value?: bigint;
  gas?: bigint;
  gameId?: number | bigint;
}): Promise<`0x${string}`> {
  const { publicClient, to, abi, functionName, args = [], value = 0n, gameId } = params;
  const account = getOrCreateGuestAccount();

  let gas = params.gas;
  if (!gas) {
    try {
      const est = await publicClient.estimateContractGas({
        account: account.address,
        address: to,
        abi,
        functionName,
        args,
        value,
      });
      gas = (est * 150n) / 100n + 100_000n;
      if (gas > 3_000_000n) gas = 3_000_000n;
    } catch {
      gas = 1_500_000n;
    }
  }

  const data = encodeFunctionData({ abi, functionName, args });
  const nonce = (await publicClient.readContract({
    address: FORWARDER_ADDRESS,
    abi: FORWARDER_ABI,
    functionName: 'nonces',
    args: [account.address],
  })) as bigint;

  const deadline = Math.floor(Date.now() / 1000) + 3600;

  const signature = await account.signTypedData({
    domain: {
      name: 'BluffAndBarrel',
      version: '1',
      chainId: sepolia.id,
      verifyingContract: FORWARDER_ADDRESS,
    },
    types: {
      ForwardRequest: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'gas', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint48' },
        { name: 'data', type: 'bytes' },
      ],
    },
    primaryType: 'ForwardRequest',
    message: {
      from: account.address,
      to,
      value,
      gas,
      nonce,
      deadline,
      data,
    },
  });

  const res = await fetch(`${getWsHttpUrl()}/relay/forward`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      forwarder: FORWARDER_ADDRESS,
      gameId: gameId !== undefined ? Number(gameId) : undefined,
      request: {
        from: account.address,
        to,
        value: value.toString(),
        gas: gas.toString(),
        deadline,
        data,
        signature,
      },
    }),
  });

  const json = await res.json();
  if (!json.ok || !json.hash) {
    throw new Error(json.error || 'Gasless relay failed');
  }
  await publicClient.waitForTransactionReceipt({ hash: json.hash as `0x${string}` });
  return json.hash as `0x${string}`;
}
