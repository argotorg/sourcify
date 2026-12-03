import { whatsabi } from "@shazow/whatsabi";
import type { SourcifyChain } from "@ethereum-sourcify/lib-sourcify";
import { AbiCoder, getAddress } from "ethers";

export type ProxyType =
  | "EIP1167Proxy"
  | "ZeroAgeProxy"
  | "Push0Proxy"
  | "VyperProxy"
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

// A proxy that forwards every call to an address fixed in its bytecode
export interface ImmutableProxy {
  proxyType: ProxyType;
  implementationAddress: string;
}

// The whole runtime code is prefix + implementation address + suffix
const IMMUTABLE_PROXY_STUBS: {
  proxyType: ProxyType;
  prefix: string;
  suffix: string;
  // Data after the stub is never executed (immutable arguments, ERC-6551)
  allowsAppendedData?: boolean;
}[] = [
  {
    proxyType: "EIP1167Proxy",
    prefix: "363d3d373d3d3d363d73",
    suffix: "5af43d82803e903d91602b57fd5bf3",
    allowsAppendedData: true,
  },
  {
    // 44-byte form by 0age, used by Solady `LibClone.clone`
    proxyType: "ZeroAgeProxy",
    prefix: "3d3d3d3d363d3d37363d73",
    suffix: "5af43d3d93803e602a57fd5bf3",
  },
  {
    // Solady `LibClone.clone_PUSH0`
    proxyType: "Push0Proxy",
    prefix: "5f5f365f5f37365f73",
    suffix: "5af43d5f5f3e6029573d5ffd5b3d5ff3",
  },
  {
    // Vyper `create_forwarder_to`
    proxyType: "VyperProxy",
    prefix: "366000600037611000600036600073",
    suffix: "5af4602c57600080fd5b6110006000f3",
  },
];

const ADDRESS_HEX_LENGTH = 40;

// The stub must be the whole code, so a contract with its own logic never matches
export function matchImmutableProxyStub(
  runtimeBytecode: string,
): ImmutableProxy | null {
  const code = (
    runtimeBytecode.startsWith("0x")
      ? runtimeBytecode.slice(2)
      : runtimeBytecode
  ).toLowerCase();

  for (const stub of IMMUTABLE_PROXY_STUBS) {
    if (!code.startsWith(stub.prefix)) {
      continue;
    }
    const addressEnd = stub.prefix.length + ADDRESS_HEX_LENGTH;
    const afterAddress = code.slice(addressEnd);
    const hasSuffix = stub.allowsAppendedData
      ? afterAddress.startsWith(stub.suffix)
      : afterAddress === stub.suffix;
    if (hasSuffix) {
      return {
        proxyType: stub.proxyType,
        implementationAddress: getAddress(
          `0x${code.slice(stub.prefix.length, addressEnd)}`,
        ),
      };
    }
  }
  return null;
}

// Runs only the proxy detection of whatsabi on the given bytecode
async function autoloadProxies(bytecode: string, address: string) {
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

function findFixedProxy(
  proxyResolvers: whatsabi.proxies.ProxyResolver[],
  immutableProxy: ImmutableProxy,
) {
  return proxyResolvers.find(
    (proxy): proxy is whatsabi.proxies.FixedProxyResolver =>
      proxy instanceof whatsabi.proxies.FixedProxyResolver &&
      proxy.resolvedAddress.toLowerCase() ===
        immutableProxy.implementationAddress.toLowerCase(),
  );
}

// Needs no RPC call. whatsabi must find the same address as the stub check.
export async function detectImmutableProxy(
  runtimeBytecode: string,
  address: string,
): Promise<ImmutableProxy | null> {
  // Cheap check first, most contracts are not immutable proxies
  const immutableProxy = matchImmutableProxyStub(runtimeBytecode);
  if (!immutableProxy) {
    return null;
  }
  const detectionResult = await autoloadProxies(runtimeBytecode, address);
  return findFixedProxy(detectionResult.proxies, immutableProxy)
    ? immutableProxy
    : null;
}

export async function detectAndResolveProxy(
  bytecode: string,
  address: string,
  sourcifyChain: SourcifyChain,
): Promise<ProxyDetectionResult> {
  const detectionResult = await autoloadProxies(bytecode, address);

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

  // Only return the known immutable proxy stubs because whatsabi can falsely detect non-proxy contracts as FixedProxies (e.g. libraries)
  const immutableProxy = matchImmutableProxyStub(bytecode);
  const fixedProxy =
    immutableProxy && findFixedProxy(proxyResolvers, immutableProxy);
  if (immutableProxy && fixedProxy) {
    return {
      isProxy: true,
      proxyType: immutableProxy.proxyType,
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
