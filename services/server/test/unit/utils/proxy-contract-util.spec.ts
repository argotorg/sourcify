import chai from "chai";
import {
  detectAndResolveProxy,
  detectImmutableProxy,
  matchImmutableProxyStub,
} from "../../../src/server/services/utils/proxy-contract-util";
import sinon from "sinon";
import proxyBytecodes from "./proxy-bytecodes.json";
import { LOCAL_CHAINS } from "../../../src/sourcify-chains";

describe("proxy contract util", function () {
  const mockSourcifyChain = LOCAL_CHAINS[0];
  const sandbox = sinon.createSandbox();
  const LIVEPEER_MANAGER_PROXY_ADDRESS =
    "0x35Bcf3c30594191d53231E4FF333E8A770453e40";
  const ARAGON_APP_PROXY_ADDRESS = "0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84";

  afterEach(() => {
    sandbox.restore();
  });

  it("should detect EIP1167Proxy", async function () {
    const result = await detectAndResolveProxy(
      proxyBytecodes.EIP1167Proxy,
      "0x1234567890123456789012345678901234567890",
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: true,
      proxyType: "EIP1167Proxy",
      implementations: [
        { address: "0x9ec1c3dcf667f2035fb4cd2eb42a1566fd54d2b7" },
      ],
    });
  });

  it("should detect EIP1167Proxy with appended immutable args (clone-with-immutable-args)", async function () {
    // "Clones with immutable args" (e.g. OpenZeppelin `Clones.cloneWithImmutableArgs`)
    // append per-clone argument bytes *after* the 45-byte EIP-1167 stub, so the
    // runtime does not *end* with the stub. Based on BSC (chain 56) contract
    // 0xa301f4151baa004979dfb2a8e25a236ff2cf4fa5.
    const result = await detectAndResolveProxy(
      proxyBytecodes.EIP1167ProxyWithImmutableArgs,
      "0x1234567890123456789012345678901234567890",
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: true,
      proxyType: "EIP1167Proxy",
      implementations: [
        { address: "0x19570da7f9f41d7b406eb5942db28c0e7221eec6" },
      ],
    });
  });

  it("should detect DiamondProxy", async function () {
    mockSourcifyChain.call = sandbox
      .stub()
      .resolves(
        "0x00000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000005000000000000000000000000798c3dfb0f66b7f6be23b1aef54f95a2c07ca82e000000000000000000000000f77c3c52b615a477dd434c876ab87a93736ed2540000000000000000000000003ba37715ee934cf160a5ed88d1b8c0cea6ea839f00000000000000000000000044a3f16cb323d54d393f06526d6e661fe9282cfa000000000000000000000000c965aef3625ad80873001d238eae5e5dfb93b529",
      );

    const result = await detectAndResolveProxy(
      proxyBytecodes.DiamondProxy,
      "0x00000AD847dc7b2F6c352dE22cAf2965bE5e29f6",
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: true,
      proxyType: "DiamondProxy",
      implementations: [
        { address: "0x798c3DFb0F66B7f6be23B1aef54F95A2C07ca82E" },
        { address: "0xf77C3c52B615a477Dd434C876ab87A93736ed254" },
        { address: "0x3BA37715Ee934cf160A5ed88D1B8C0cea6Ea839F" },
        { address: "0x44A3F16cB323d54d393f06526D6E661FE9282CFA" },
        { address: "0xc965AeF3625ad80873001D238EaE5e5dfb93B529" },
      ],
    });
  });

  it("should detect EIP1967Proxy", async function () {
    mockSourcifyChain.getStorageAt = sandbox
      .stub()
      .resolves(
        "000000000000000000000000ac805a864be8b5c6727a7ecd502c287a20c91379",
      );

    const result = await detectAndResolveProxy(
      proxyBytecodes.EIP1967Proxy,
      "0x65C234D041F9ef96e2F126263727dfa582206d82",
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: true,
      proxyType: "EIP1967Proxy",
      implementations: [
        { address: "0xac805a864be8b5c6727a7ecd502c287a20c91379" },
      ],
    });
  });

  it("should detect EIP1967Proxy when the storage slot is only referenced in the creation code", async function () {
    mockSourcifyChain.getStorageAt = sandbox
      .stub()
      .resolves(
        "000000000000000000000000ac805a864be8b5c6727a7ecd502c287a20c91379",
      );

    const result = await detectAndResolveProxy(
      proxyBytecodes.EIP1967ProxyWithSlotOnlyInCreationCode,
      "0x6f943318b05AD7c6EE596A220510A6D64B518dd8",
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: true,
      proxyType: "EIP1967Proxy",
      implementations: [
        { address: "0xac805a864be8b5c6727a7ecd502c287a20c91379" },
      ],
    });
  });

  it("should detect MaticProxy (Polygon UpgradableProxy)", async function () {
    // Polygon's own proxy pattern stores the implementation at
    // keccak256("matic.network.proxy.implementation") instead of the EIP-1967 slot.
    // solc 0.6.6 does not fold the constant, so the hash never appears in the
    // bytecode; whatsabi finds it via the "matic.network.proxy.implementation"
    // string in the aux-data segment. Based on Polygon DAI (chain 137)
    // 0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063.
    mockSourcifyChain.getStorageAt = sandbox
      .stub()
      .resolves(
        "000000000000000000000000490e379c9cff64944be82b849f8fd5972c7999a7",
      );

    const result = await detectAndResolveProxy(
      proxyBytecodes.MaticProxy,
      "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063",
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: true,
      proxyType: "MaticProxy",
      implementations: [
        { address: "0x490e379c9cff64944be82b849f8fd5972c7999a7" },
      ],
    });
  });

  it("should detect MaticProxy from creation bytecode (the path Sourcify uses)", async function () {
    // Sourcify passes creation bytecode preferentially. Its tail is constructor
    // args, not CBOR metadata, so this only works with the CBOR plausibility
    // guard added in whatsabi 0.28.0.
    mockSourcifyChain.getStorageAt = sandbox
      .stub()
      .resolves(
        "000000000000000000000000490e379c9cff64944be82b849f8fd5972c7999a7",
      );

    const result = await detectAndResolveProxy(
      proxyBytecodes.MaticProxyWithSlotOnlyInCreationCode,
      "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063",
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: true,
      proxyType: "MaticProxy",
      implementations: [
        { address: "0x490e379c9cff64944be82b849f8fd5972c7999a7" },
      ],
    });
  });

  it("should detect LivepeerManagerProxy", async function () {
    // Livepeer's protocol contracts sit behind ManagerProxy, which keeps no
    // implementation pointer in a namespaced slot. Slot 0 is the Controller,
    // slot 1 is the target's registry key, and the fallback delegates to
    // controller.getContract(targetContractId). The fixture is creation
    // bytecode, the form lookup.handlers.ts passes. Based on Livepeer
    // BondingManager (chain 42161) 0x35Bcf3c30594191d53231E4FF333E8A770453e40.
    const getStorageAt = sandbox.stub();
    // Key on the slot, not call order, so a reordered read fails rather than
    // silently getting the other slot's word.
    getStorageAt
      .withArgs(LIVEPEER_MANAGER_PROXY_ADDRESS, 0)
      .resolves(
        "0x000000000000000000000000d8e8328501e9645d16cf49539efc04f734606ee4",
      );
    getStorageAt
      .withArgs(LIVEPEER_MANAGER_PROXY_ADDRESS, 1)
      .resolves(
        "0xfc6f6f33d2bb065ac61cbdd4dbe4b7adf6f3e7e6c6a3d1fe297cbf9a187092e4",
      );
    mockSourcifyChain.getStorageAt = getStorageAt;
    mockSourcifyChain.call = sandbox
      .stub()
      .resolves(
        "0x000000000000000000000000be197fcbfe74de8f10460ea61644b006cc0f0bd2",
      );

    const result = await detectAndResolveProxy(
      proxyBytecodes.LivepeerManagerProxy,
      LIVEPEER_MANAGER_PROXY_ADDRESS,
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: true,
      proxyType: "LivepeerManagerProxy",
      implementations: [
        { address: "0xbe197fcbfe74de8f10460ea61644b006cc0f0bd2" },
      ],
    });
  });

  it("should detect AragonAppProxy", async function () {
    // aragonOS AppProxyUpgradeable, resolved via the ERC-897 implementation()
    // call. Based on Lido stETH (chain 1) 0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84.
    // A call with any other arguments resolves to undefined and fails the test.
    const callStub = sandbox.stub();
    callStub
      .withArgs({ to: ARAGON_APP_PROXY_ADDRESS, data: "0x5c60da1b" })
      .resolves(
        "0x000000000000000000000000028271e30a695c0527a0c50ca30603fed004cdb0",
      );
    mockSourcifyChain.call = callStub;

    const result = await detectAndResolveProxy(
      proxyBytecodes.AragonAppProxy,
      ARAGON_APP_PROXY_ADDRESS,
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: true,
      proxyType: "AragonAppProxy",
      implementations: [
        { address: "0x028271e30a695c0527a0c50ca30603fed004cdb0" },
      ],
    });
    chai.expect(callStub.calledOnce).to.be.true;
  });

  it("should detect AragonAppProxy from creation bytecode (the path Sourcify uses)", async function () {
    const callStub = sandbox.stub();
    callStub
      .withArgs({ to: ARAGON_APP_PROXY_ADDRESS, data: "0x5c60da1b" })
      .resolves(
        "0x000000000000000000000000028271e30a695c0527a0c50ca30603fed004cdb0",
      );
    mockSourcifyChain.call = callStub;

    const result = await detectAndResolveProxy(
      proxyBytecodes.AragonAppProxyCreationCode,
      ARAGON_APP_PROXY_ADDRESS,
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: true,
      proxyType: "AragonAppProxy",
      implementations: [
        { address: "0x028271e30a695c0527a0c50ca30603fed004cdb0" },
      ],
    });
    chai.expect(callStub.calledOnce).to.be.true;
  });

  it("should not detect an Aragon app implementation as AragonAppProxy", async function () {
    // The app reads the same kernel slot as the proxy but has no
    // implementation() function. Based on the Lido stETH implementation
    // (chain 1) 0x028271E30a695c0527A0C50cA30603feD004cDb0.
    const callStub = sandbox.stub().rejects(new Error("execution reverted"));
    mockSourcifyChain.call = callStub;

    const result = await detectAndResolveProxy(
      proxyBytecodes.AragonAppImplementation,
      "0x028271E30a695c0527A0C50cA30603feD004cDb0",
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: false,
      proxyType: null,
      implementations: [],
    });
    chai.expect(callStub.called).to.be.false;
  });

  it("should return false for factories that deploy proxies", async function () {
    // Based on 0x7dB8637A5fd20BbDab1176BdF49C943A96F2E9c6 deployed on ETH Mainnet
    const result = await detectAndResolveProxy(
      proxyBytecodes.FactoryDeployingProxies,
      "0x7dB8637A5fd20BbDab1176BdF49C943A96F2E9c6",
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: false,
      proxyType: null,
      implementations: [],
    });
  });

  it("should return false for non-proxy contracts", async function () {
    const result = await detectAndResolveProxy(
      proxyBytecodes.NoProxy,
      "0xd9145CCE52D386f254917e481eB44e9943F39138",
      mockSourcifyChain,
    );

    chai.expect(result).to.deep.equal({
      isProxy: false,
      proxyType: null,
      implementations: [],
    });
  });

  describe("immutable proxies", function () {
    const PROXY_ADDRESS = "0x1234567890123456789012345678901234567890";
    const SEPOLIA_IMPLEMENTATION = "0xf68Aef41d9761eDE932dCAC5639dC29094AC414D";
    const EIP1167_STUB =
      "0x363d3d373d3d3d363d73f68aef41d9761ede932dcac5639dc29094ac414d5af43d82803e903d91602b57fd5bf3";

    // Onchain runtime bytecodes: Sepolia (chain 11155111) and, for Vyper, a Curve pool on mainnet
    const immutableProxies = [
      {
        name: "EIP-1167 (0x2C721E87089E411aA2a642DF7d85f5B2470327B0)",
        bytecode: EIP1167_STUB,
        proxyType: "EIP1167Proxy",
        implementationAddress: SEPOLIA_IMPLEMENTATION,
      },
      {
        name: "EIP-1167 with appended data (0x914EC815c165366540eb5dBf09B7a0802eDc5464)",
        bytecode: `${EIP1167_STUB}00000000000000000000000000000000000000000000000000000000000006b0`,
        proxyType: "EIP1167Proxy",
        implementationAddress: SEPOLIA_IMPLEMENTATION,
      },
      {
        name: "44-byte form of Solady (0x8e606b1aed24744f2EA924d1b225d29a5Acd3c15)",
        bytecode:
          "0x3d3d3d3d363d3d37363d73f68aef41d9761ede932dcac5639dc29094ac414d5af43d3d93803e602a57fd5bf3",
        proxyType: "ZeroAgeProxy",
        implementationAddress: SEPOLIA_IMPLEMENTATION,
      },
      {
        name: "PUSH0 form of Solady (0x6C02013711b03ABa93Bf6354f13F77FF9574fF99)",
        bytecode:
          "0x5f5f365f5f37365f73f68aef41d9761ede932dcac5639dc29094ac414d5af43d5f5f3e6029573d5ffd5b3d5ff3",
        proxyType: "Push0Proxy",
        implementationAddress: SEPOLIA_IMPLEMENTATION,
      },
      {
        name: "Vyper (0x5a6A4D54456819380173272A5E8E9B9904BdF41B)",
        bytecode:
          "0x3660006000376110006000366000735f890841f657d90e081babdb532a05996af79fe65af4602c57600080fd5b6110006000f3",
        proxyType: "VyperProxy",
        implementationAddress: "0x5F890841f657d90E081bAbdB532A05996Af79Fe6",
      },
    ];

    for (const {
      name,
      bytecode,
      proxyType,
      implementationAddress,
    } of immutableProxies) {
      it(`should detect ${name}`, async function () {
        const immutableProxy = await detectImmutableProxy(
          bytecode,
          PROXY_ADDRESS,
        );
        chai.expect(immutableProxy?.proxyType).to.equal(proxyType);
        chai
          .expect(immutableProxy?.implementationAddress.toLowerCase())
          .to.equal(implementationAddress.toLowerCase());

        const result = await detectAndResolveProxy(
          bytecode,
          PROXY_ADDRESS,
          mockSourcifyChain,
        );
        chai.expect(result).to.deep.equal({
          isProxy: true,
          proxyType,
          implementations: [{ address: implementationAddress.toLowerCase() }],
        });
      });
    }

    it("should return a checksummed implementation address", function () {
      chai.expect(matchImmutableProxyStub(EIP1167_STUB)).to.deep.equal({
        proxyType: "EIP1167Proxy",
        implementationAddress: SEPOLIA_IMPLEMENTATION,
      });
    });

    it("should not match a stub with appended data when the stub does not allow it", function () {
      chai
        .expect(
          matchImmutableProxyStub(
            "0x5f5f365f5f37365f73f68aef41d9761ede932dcac5639dc29094ac414d5af43d5f5f3e6029573d5ffd5b3d5ff300",
          ),
        )
        .to.equal(null);
    });

    it("should not match a contract that has a stub after other code", function () {
      chai
        .expect(matchImmutableProxyStub(`0x6080604052${EIP1167_STUB.slice(2)}`))
        .to.equal(null);
    });

    it("should not match a cut stub", function () {
      chai
        .expect(matchImmutableProxyStub(EIP1167_STUB.slice(0, -2)))
        .to.equal(null);
    });

    it("should not match other proxies and non-proxy contracts", async function () {
      for (const bytecode of [
        proxyBytecodes.EIP1967Proxy,
        proxyBytecodes.LivepeerManagerProxy,
        "0x",
      ]) {
        chai.expect(matchImmutableProxyStub(bytecode)).to.equal(null);
        chai
          .expect(await detectImmutableProxy(bytecode, PROXY_ADDRESS))
          .to.equal(null);
      }
    });
  });
});
