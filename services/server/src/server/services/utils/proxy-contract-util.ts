import { whatsabi } from "@shazow/whatsabi";
import type { SourcifyChain } from "@ethereum-sourcify/lib-sourcify";
import { AbiCoder } from "ethers";

export type ProxyType =
  | "EIP1167Proxy"
  | "FixedProxy"
  | "EIP1967Proxy"
  | "GnosisSafeProxy"
  | "DiamondProxy"
  | "PROXIABLEProxy"
  | "ZeppelinOSProxy"
  | "MaticProxy"
  | "SequenceWalletProxy"
  | "LivepeerManagerProxy"
  | "AragonAppProxy";

export type Implementation = { address: string; name?: string };

export interface ProxyDetectionResult {
  isProxy: boolean;
  proxyType: ProxyType | null;
  implementations: Implementation[];
}

// Runs the whatsabi detection on the given bytecode without any rpc call.
async function runDetection(bytecode: string, address: string) {
  // Pass our bytecode to whatsabi so it does not need to fetch it from an rpc
  const codeCache = {
    [address]: bytecode,
  };
  const cachedCodeProvider = whatsabi.providers.WithCachedCode(
    // This object mocks a provider as it is not needed for detection only
    {
      request: () => {},
    },
    codeCache,
  );

  // Detect proxies but skip other functionalities of whatsabi
  return whatsabi.autoload(address, {
    provider: cachedCodeProvider,
    abiLoader: false,
    signatureLookup: false,
    followProxies: false,
  });
}

/**
 * Detects if a contract is a proxy and resolves its implementation addresses.
 *
 * @param bytecode The bytecode to detect proxies in. This can be the creation bytecode,
 * because some proxies have the storage slot only in their constructor.
 * @param runtimeBytecode The runtime bytecode. Pass it when `bytecode` is the creation bytecode.
 * The detection then falls back to it when the creation bytecode contains CREATE opcodes.
 */
export async function detectAndResolveProxy(
  bytecode: string,
  address: string,
  sourcifyChain: SourcifyChain,
  runtimeBytecode?: string,
): Promise<ProxyDetectionResult> {
  let detectionResult = await runDetection(bytecode, address);

  // A constructor can contain CREATE while the deployed contract is not a factory,
  // e.g. the OpenZeppelin v5 TransparentUpgradeableProxy deploys its ProxyAdmin there.
  // In that case, use only the runtime bytecode for the whole detection:
  // the creation bytecode can embed the code of the created contract,
  // which must not be scanned for proxy patterns.
  if (
    detectionResult.isFactory &&
    runtimeBytecode &&
    runtimeBytecode !== bytecode
  ) {
    bytecode = runtimeBytecode;
    detectionResult = await runDetection(bytecode, address);
  }

  // Ignore contracts that have CREATE opcodes as they could falsely be detected as proxies.
  if (detectionResult.isFactory) {
    return { isProxy: false, proxyType: null, implementations: [] };
  }

  const proxyResolvers = detectionResult.proxies;

  // In the following, we check the returned proxy resolvers
  // and resolve the implementation address for the first valid proxy resolver.
  // We first handle FixedProxies and DiamondProxies, as their implementations are resolved differently.
  // Most of the assumptions here are based on the proxy detection experiments in:
  // https://github.com/sourcifyeth/data-analysis-scripts

  const fixedProxy = proxyResolvers.find(
    (proxy) => proxy instanceof whatsabi.proxies.FixedProxyResolver,
  );
  // Only return EIP1167Proxies because whatsabi can falsely detect non-proxy contracts as FixedProxies (e.g. libraries)
  if (fixedProxy && isEIP1167Proxy(bytecode, fixedProxy.resolvedAddress)) {
    return {
      isProxy: true,
      proxyType: "EIP1167Proxy",
      implementations: [{ address: fixedProxy.resolvedAddress }],
    };
  }

  if (
    proxyResolvers.some(
      (proxy) => proxy instanceof whatsabi.proxies.DiamondProxyResolver,
    )
  ) {
    try {
      // Call facetAddresses()
      const encodedFacets = await sourcifyChain.call({
        to: address,
        data: "0x52ef6b2c",
      });
      const facets = AbiCoder.defaultAbiCoder().decode(
        ["address[]"],
        encodedFacets,
      )[0];
      return {
        isProxy: true,
        proxyType: "DiamondProxy",
        implementations: facets.map((facet: string) => ({ address: facet })),
      };
    } catch (error) {
      // Falsely detected as a diamond proxy,
      // ignore and check if there are other proxy resolvers
    }
  }

  // In the following we check all remaining proxy types.
  // As whatsabi might return multiple instances of the same proxy resolver,
  // we keep track of the already checked proxy types to avoid unnecessary rpc calls.
  const checkedProxyTypes: Set<ProxyType> = new Set([
    "FixedProxy",
    "DiamondProxy",
  ]);
  for (const proxy of proxyResolvers) {
    if (checkedProxyTypes.has(proxy.name as ProxyType)) {
      continue;
    }

    // Tries to resolve the implementation address by querying a specific storage slot from the rpc.
    // The storage slot depends on the proxy type.
    const resolvedAddress = await proxy.resolve(sourcifyChain, address);
    if (resolvedAddress !== "0x0000000000000000000000000000000000000000") {
      return {
        isProxy: true,
        proxyType: proxy.name as ProxyType,
        implementations: [{ address: resolvedAddress }],
      };
    }

    checkedProxyTypes.add(proxy.name as ProxyType);
  }

  return { isProxy: false, proxyType: null, implementations: [] };
}

function isEIP1167Proxy(bytecode: string, resolvedAddress: string): boolean {
  // The EIP-1167 minimal proxy stub sits at the *start* of the runtime bytecode.
  // We must anchor the match at the beginning (not the end): "clones with immutable
  // args" (e.g. OpenZeppelin `Clones.cloneWithImmutableArgs`) append per-clone
  // argument bytes *after* the stub, so those clones do not end with the stub.
  const normalizedBytecode = (
    bytecode.startsWith("0x") ? bytecode.slice(2) : bytecode
  ).toLowerCase();
  return normalizedBytecode.startsWith(
    `363d3d373d3d3d363d73${resolvedAddress.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`,
  );
}
