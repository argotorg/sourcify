import chai from "chai";
import chaiHttp from "chai-http";
import sinon from "sinon";
import {
  deployAndVerifyContract,
  deployFromAbiAndBytecodeForCreatorTxHash,
  deployFromBytecodeForCreatorTxHash,
  hookIntoVerificationWorkerRun,
} from "../../../helpers/helpers";
import { LocalChainFixture } from "../../../helpers/LocalChainFixture";
import { ServerFixture } from "../../../helpers/ServerFixture";
import type { SourcifyDatabaseService } from "../../../../src/server/services/storageServices/SourcifyDatabaseService";

chai.use(chaiHttp);

// Init code that returns the 45 bytes after it, and the EIP-1167 stub
const RETURN_RUNTIME_CODE = "3d602d80600a3d3981f3";
const EIP1167_PREFIX = "363d3d373d3d3d363d73";
const EIP1167_SUFFIX = "5af43d82803e903d91602b57fd5bf3";

describe("Immutable proxies (https://github.com/argotorg/sourcify/issues/1712)", function () {
  const chainFixture = new LocalChainFixture();
  const serverFixture = new ServerFixture();
  const sandbox = sinon.createSandbox();
  const makeWorkersWait = hookIntoVerificationWorkerRun(sandbox, serverFixture);

  afterEach(async () => {
    sandbox.restore();
  });

  const eip1167RuntimeCode = (implementationAddress: string) =>
    `0x${EIP1167_PREFIX}${implementationAddress.slice(2).toLowerCase()}${EIP1167_SUFFIX}`;

  async function deployImplementation(): Promise<string> {
    const { contractAddress } = await deployFromAbiAndBytecodeForCreatorTxHash(
      chainFixture.localSigner,
      chainFixture.defaultContractArtifact.abi,
      chainFixture.defaultContractArtifact.bytecode,
      [],
    );
    return contractAddress;
  }

  const eip1167CreationCode = (implementationAddress: string) =>
    `0x${RETURN_RUNTIME_CODE}${eip1167RuntimeCode(implementationAddress).slice(2)}`;

  async function deployProxyWithTxHash(implementationAddress: string) {
    return await deployFromBytecodeForCreatorTxHash(
      chainFixture.localSigner,
      eip1167CreationCode(implementationAddress),
    );
  }

  async function deployProxy(implementationAddress: string): Promise<string> {
    const { contractAddress } = await deployProxyWithTxHash(
      implementationAddress,
    );
    return contractAddress;
  }

  // The request that `forge verify-contract <proxy> <Implementation>` sends
  function verifyWithJsonInput(address: string, jsonInput?: object) {
    return chai
      .request(serverFixture.server.app)
      .post(`/v2/verify/${chainFixture.chainId}/${address}`)
      .send({
        stdJsonInput: jsonInput || chainFixture.defaultContractJsonInput,
        compilerVersion:
          chainFixture.defaultContractMetadataObject.compiler.version,
        contractIdentifier: Object.entries(
          chainFixture.defaultContractMetadataObject.settings.compilationTarget,
        )[0].join(":"),
      });
  }

  // Compiles to other bytecode than the implementation
  function jsonInputOfOtherContract() {
    const jsonInput = JSON.parse(
      JSON.stringify(chainFixture.defaultContractJsonInput),
    );
    const [sourcePath] = Object.keys(jsonInput.sources);
    jsonInput.sources[sourcePath].content = jsonInput.sources[
      sourcePath
    ].content.replace(
      "contract Storage {",
      "contract Storage {\n    uint256 public other;",
    );
    return jsonInput;
  }

  async function getFinishedJob(verificationId: string) {
    const jobRes = await chai
      .request(serverFixture.server.app)
      .get(`/v2/verify/${verificationId}`);
    chai.expect(jobRes.status).to.equal(200);
    chai.expect(jobRes.body.isJobCompleted).to.equal(true);
    return jobRes.body;
  }

  const getContract = (address: string, query = "") =>
    chai
      .request(serverFixture.server.app)
      .get(`/v2/contract/${chainFixture.chainId}/${address}${query}`);

  const getContractAllChains = (address: string) =>
    chai
      .request(serverFixture.server.app)
      .get(`/v2/contract/all-chains/${address}`);

  async function countRows(table: string): Promise<number> {
    const result = await serverFixture.sourcifyDatabase.query(
      `SELECT count(*)::int AS count FROM ${table}`,
    );
    return result.rows[0].count;
  }

  it("should verify the implementation and store the proxy for a request to the proxy address", async () => {
    const { resolveWorkers, runTaskStub } = makeWorkersWait();
    const implementationAddress = await deployImplementation();
    const proxyAddress = await deployProxy(implementationAddress);

    const verifyRes = await verifyWithJsonInput(proxyAddress);
    chai.expect(verifyRes.status).to.equal(202);
    await resolveWorkers();

    const job = await getFinishedJob(verifyRes.body.verificationId);
    chai.expect(job.error).to.be.undefined;
    chai.expect(job.contract).to.include({
      match: "exact_match",
      chainId: chainFixture.chainId,
      address: proxyAddress,
    });
    // One run finds the proxy, one run verifies the implementation
    chai.expect(runTaskStub.callCount).to.equal(2);
    chai.expect(await countRows("verified_immutable_proxies")).to.equal(1);
    chai.expect(await countRows("verified_contracts")).to.equal(1);
    chai.expect(await countRows("sourcify_matches")).to.equal(2);

    const implementationRes = await getContract(implementationAddress);
    chai.expect(implementationRes.status).to.equal(200);
    chai.expect(implementationRes.body.match).to.equal("exact_match");
    chai.expect(implementationRes.body).to.not.have.property("proxyResolution");

    // The lookup of the proxy follows it, also when proxyResolution is not requested
    const proxyRes = await getContract(proxyAddress);
    chai.expect(proxyRes.status).to.equal(200);
    chai.expect(proxyRes.body).to.include({
      match: "exact_match",
      runtimeMatch: "exact_match",
      chainId: chainFixture.chainId,
      address: proxyAddress,
    });
    chai.expect(proxyRes.body.proxyResolution).to.deep.equal({
      isProxy: true,
      proxyType: "EIP1167Proxy",
      implementations: [{ address: implementationAddress, name: "Storage" }],
      followed: true,
    });
    // The proxy has a match of its own
    chai
      .expect(proxyRes.body.matchId)
      .to.not.equal(implementationRes.body.matchId);

    const proxyDetailsRes = await getContract(
      proxyAddress,
      "?fields=abi,compilation.name,proxyResolution",
    );
    chai.expect(proxyDetailsRes.status).to.equal(200);
    chai
      .expect(proxyDetailsRes.body.abi)
      .to.have.deep.members(chainFixture.defaultContractArtifact.abi);
    chai.expect(proxyDetailsRes.body.compilation.name).to.equal("Storage");
    chai.expect(proxyDetailsRes.body.proxyResolution).to.deep.equal({
      isProxy: true,
      proxyType: "EIP1167Proxy",
      implementations: [{ address: implementationAddress, name: "Storage" }],
      followed: true,
    });

    const listRes = await chai
      .request(serverFixture.server.app)
      .get(`/v2/contracts/${chainFixture.chainId}?sort=asc`);
    chai.expect(listRes.status).to.equal(200);
    chai
      .expect(
        listRes.body.results.map((result: any) => [
          result.address,
          result.match,
        ]),
      )
      .to.have.deep.members([
        [implementationAddress, "exact_match"],
        [proxyAddress, "exact_match"],
      ]);

    const allChainsRes = await getContractAllChains(proxyAddress);
    chai.expect(allChainsRes.status).to.equal(200);
    chai.expect(allChainsRes.body.results).to.deep.equal([
      {
        match: "exact_match",
        creationMatch: "exact_match",
        runtimeMatch: "exact_match",
        chainId: chainFixture.chainId,
        address: proxyAddress,
        verifiedAt: proxyRes.body.verifiedAt,
        matchId: proxyRes.body.matchId,
      },
    ]);
  });

  it("should not compile when the implementation is already an exact match", async () => {
    const { resolveWorkers, runTaskStub } = makeWorkersWait();
    const implementationAddress = await deployAndVerifyContract(
      chainFixture,
      serverFixture,
      resolveWorkers,
    );
    const proxyAddress = await deployProxy(implementationAddress);
    runTaskStub.resetHistory();

    const verifyRes = await verifyWithJsonInput(proxyAddress);
    chai.expect(verifyRes.status).to.equal(202);
    await resolveWorkers();

    const job = await getFinishedJob(verifyRes.body.verificationId);
    chai.expect(job.error).to.be.undefined;
    chai.expect(job.contract).to.include({
      match: "exact_match",
      creationMatch: "exact_match",
      runtimeMatch: "exact_match",
      address: proxyAddress,
    });
    // Only the run that finds the proxy
    chai.expect(runTaskStub.callCount).to.equal(1);
    chai.expect(await countRows("verified_contracts")).to.equal(1);
    chai.expect(await countRows("verified_immutable_proxies")).to.equal(1);

    const proxyRes = await getContract(proxyAddress);
    chai.expect(proxyRes.status).to.equal(200);
    chai.expect(proxyRes.body.proxyResolution.followed).to.equal(true);

    // The lookup now is an exact match, so a second request gets the 409 of a verified contract
    const secondVerifyRes = await verifyWithJsonInput(proxyAddress);
    chai.expect(secondVerifyRes.status).to.equal(409);
    chai.expect(secondVerifyRes.body.customCode).to.equal("already_verified");
  });

  it("should verify again an implementation that is not an exact match", async () => {
    const { resolveWorkers, runTaskStub } = makeWorkersWait();
    const implementationAddress = await deployImplementation();
    const proxyAddress = await deployProxy(implementationAddress);

    // A comment changes only the metadata hash
    const partialJsonInput = JSON.parse(
      JSON.stringify(chainFixture.defaultContractJsonInput),
    );
    const [sourcePath] = Object.keys(partialJsonInput.sources);
    partialJsonInput.sources[sourcePath].content += "\n// other\n";
    const partialRes = await verifyWithJsonInput(
      implementationAddress,
      partialJsonInput,
    );
    chai.expect(partialRes.status).to.equal(202);
    await resolveWorkers();
    const partialJob = await getFinishedJob(partialRes.body.verificationId);
    chai.expect(partialJob.contract.match).to.equal("match");
    runTaskStub.resetHistory();

    const verifyRes = await verifyWithJsonInput(proxyAddress);
    chai.expect(verifyRes.status).to.equal(202);
    await resolveWorkers();

    const job = await getFinishedJob(verifyRes.body.verificationId);
    chai.expect(job.error).to.be.undefined;
    chai.expect(job.contract.match).to.equal("exact_match");
    // One run finds the proxy, one run verifies the implementation
    chai.expect(runTaskStub.callCount).to.equal(2);

    const implementationRes = await getContract(implementationAddress);
    chai.expect(implementationRes.body.match).to.equal("exact_match");
    const proxyRes = await getContract(proxyAddress);
    chai.expect(proxyRes.body.match).to.equal("exact_match");
  });

  it("should keep the proxy when the implementation does not verify", async () => {
    const { resolveWorkers } = makeWorkersWait();
    const implementationAddress = await deployImplementation();
    const proxyAddress = await deployProxy(implementationAddress);

    const verifyRes = await verifyWithJsonInput(
      proxyAddress,
      jsonInputOfOtherContract(),
    );
    chai.expect(verifyRes.status).to.equal(202);
    await resolveWorkers();

    const job = await getFinishedJob(verifyRes.body.verificationId);
    chai.expect(job.error.customCode).to.equal("bytecode_length_mismatch");
    chai.expect(job.contract.match).to.equal(null);
    chai.expect(await countRows("verified_immutable_proxies")).to.equal(1);
    chai.expect(await countRows("verified_contracts")).to.equal(0);

    const proxyRes = await getContract(proxyAddress);
    chai.expect(proxyRes.status).to.equal(404);
    chai.expect(proxyRes.body).to.deep.equal({
      match: null,
      creationMatch: null,
      runtimeMatch: null,
      chainId: chainFixture.chainId,
      address: proxyAddress,
      proxyResolution: {
        isProxy: true,
        proxyType: "EIP1167Proxy",
        implementations: [{ address: implementationAddress }],
        followed: true,
      },
    });

    // Only the deployment data of the proxy itself
    const proxyDetailsRes = await getContract(proxyAddress, "?fields=all");
    chai.expect(proxyDetailsRes.status).to.equal(404);
    chai.expect(proxyDetailsRes.body.match).to.equal(null);
    chai.expect(proxyDetailsRes.body.runtimeBytecode).to.deep.equal({
      onchainBytecode: eip1167RuntimeCode(implementationAddress),
    });
    chai.expect(proxyDetailsRes.body).to.have.property("deployment");
    chai.expect(proxyDetailsRes.body).to.not.have.property("abi");
    chai.expect(proxyDetailsRes.body).to.not.have.property("sources");
    chai.expect(proxyDetailsRes.body.proxyResolution.followed).to.equal(true);

    const listRes = await chai
      .request(serverFixture.server.app)
      .get(`/v2/contracts/${chainFixture.chainId}`);
    chai.expect(listRes.status).to.equal(200);
    chai.expect(listRes.body.results.length).to.equal(1);
    chai.expect(listRes.body.results[0]).to.include({
      match: null,
      creationMatch: null,
      runtimeMatch: null,
      address: proxyAddress,
    });

    // As the lookup: no result while the implementation is not verified
    const allChainsRes = await getContractAllChains(proxyAddress);
    chai.expect(allChainsRes.status).to.equal(404);
    chai.expect(allChainsRes.body.results).to.deep.equal([]);

    // The right files for the same proxy now verify the implementation
    const secondVerifyRes = await verifyWithJsonInput(proxyAddress);
    chai.expect(secondVerifyRes.status).to.equal(202);
    await resolveWorkers();
    const secondJob = await getFinishedJob(secondVerifyRes.body.verificationId);
    chai.expect(secondJob.error).to.be.undefined;
    chai.expect(await countRows("verified_immutable_proxies")).to.equal(1);

    const followedRes = await getContract(proxyAddress);
    chai.expect(followedRes.status).to.equal(200);
    chai.expect(followedRes.body.proxyResolution.followed).to.equal(true);
  });

  it("should store the creation data of the proxy, also for a proxy that is already stored", async () => {
    const { resolveWorkers } = makeWorkersWait();
    const implementationAddress = await deployImplementation();
    const { contractAddress: proxyAddress, txHash } =
      await deployProxyWithTxHash(implementationAddress);
    const getProxyCreationData = () =>
      getContract(proxyAddress, "?fields=deployment,creationBytecode");

    // The creation transaction is not found for the first request
    const resolveCreationDataStub = sandbox.stub(
      serverFixture.server.services.verification as any,
      "resolveCreationData",
    );
    resolveCreationDataStub.onFirstCall().resolves({});
    resolveCreationDataStub.callThrough();

    const firstRes = await verifyWithJsonInput(
      proxyAddress,
      jsonInputOfOtherContract(),
    );
    chai.expect(firstRes.status).to.equal(202);
    await resolveWorkers();
    const withoutCreationDataRes = await getProxyCreationData();
    chai.expect(withoutCreationDataRes.status).to.equal(404);
    chai.expect(withoutCreationDataRes.body.creationBytecode).to.deep.equal({
      onchainBytecode: null,
    });
    chai
      .expect(withoutCreationDataRes.body.deployment.transactionHash)
      .to.equal(null);

    const secondRes = await verifyWithJsonInput(
      proxyAddress,
      jsonInputOfOtherContract(),
    );
    chai.expect(secondRes.status).to.equal(202);
    await resolveWorkers();
    const withCreationDataRes = await getProxyCreationData();
    chai.expect(withCreationDataRes.status).to.equal(404);
    chai.expect(withCreationDataRes.body.creationBytecode).to.deep.equal({
      onchainBytecode: eip1167CreationCode(implementationAddress),
    });
    chai.expect(withCreationDataRes.body.deployment).to.include({
      transactionHash: txHash,
      deployer: chainFixture.localSigner.address,
    });
    chai.expect(await countRows("verified_immutable_proxies")).to.equal(1);

    // A stored proxy with creation data needs no new search for it
    const thirdRes = await verifyWithJsonInput(
      proxyAddress,
      jsonInputOfOtherContract(),
    );
    chai.expect(thirdRes.status).to.equal(202);
    await resolveWorkers();
    chai.expect(resolveCreationDataStub.callCount).to.equal(2);
  });

  it("should complete the jobs for two proxies of one implementation that run at the same time", async () => {
    const { resolveWorkers } = makeWorkersWait();
    const implementationAddress = await deployImplementation();
    const proxyAddresses = [
      await deployProxy(implementationAddress),
      await deployProxy(implementationAddress),
    ];

    const verifyResponses = [];
    for (const proxyAddress of proxyAddresses) {
      const verifyRes = await verifyWithJsonInput(proxyAddress);
      chai.expect(verifyRes.status).to.equal(202);
      verifyResponses.push(verifyRes);
    }
    await resolveWorkers();

    // The job that stores the implementation second must not fail
    for (const verifyRes of verifyResponses) {
      const job = await getFinishedJob(verifyRes.body.verificationId);
      chai.expect(job.error).to.be.undefined;
      chai.expect(job.contract.match).to.equal("exact_match");
    }
    chai.expect(await countRows("verified_contracts")).to.equal(1);
    chai.expect(await countRows("verified_immutable_proxies")).to.equal(2);
  });

  it("should store a proxy one time for two store calls that run at the same time", async () => {
    const implementationAddress = await deployImplementation();
    const proxyAddress = await deployProxy(implementationAddress);
    const databaseService = serverFixture.server.services.storage.rwServices[
      "SourcifyDatabase"
    ] as SourcifyDatabaseService;

    // Keeps the first transaction open while the second one starts
    const getProxyStub = sandbox.stub(
      databaseService.database,
      "getImmutableProxyByChainAddress",
    );
    getProxyStub.callsFake(async (...args) => {
      const result = await getProxyStub.wrappedMethod.apply(
        databaseService.database,
        args,
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      return result;
    });

    const storeProxy = () =>
      databaseService.storeImmutableProxy(
        chainFixture.chainId,
        proxyAddress,
        {
          proxyType: "EIP1167Proxy",
          implementationAddress,
          onchainRuntimeBytecode: eip1167RuntimeCode(implementationAddress),
        },
        {},
      );
    await Promise.all([storeProxy(), storeProxy()]);

    chai.expect(await countRows("verified_immutable_proxies")).to.equal(1);
    chai.expect(await countRows("sourcify_matches")).to.equal(1);
  });

  it("should follow a proxy for a request to the metadata endpoint", async () => {
    const { resolveWorkers } = makeWorkersWait();
    const implementationAddress = await deployImplementation();
    const proxyAddress = await deployProxy(implementationAddress);

    const metadata = chainFixture.defaultContractMetadataObject;
    const verifyRes = await chai
      .request(serverFixture.server.app)
      .post(`/v2/verify/metadata/${chainFixture.chainId}/${proxyAddress}`)
      .send({
        sources: {
          [Object.keys(metadata.sources)[0]]:
            chainFixture.defaultContractSource.toString(),
        },
        metadata,
      });
    chai.expect(verifyRes.status).to.equal(202);
    await resolveWorkers();

    const job = await getFinishedJob(verifyRes.body.verificationId);
    chai.expect(job.error).to.be.undefined;

    const proxyRes = await getContract(proxyAddress);
    chai.expect(proxyRes.status).to.equal(200);
    chai.expect(proxyRes.body.proxyResolution).to.deep.equal({
      isProxy: true,
      proxyType: "EIP1167Proxy",
      implementations: [{ address: implementationAddress, name: "Storage" }],
      followed: true,
    });
  });

  it("should not change the lookup of a contract that is not a proxy", async () => {
    const { resolveWorkers } = makeWorkersWait();
    const address = await deployAndVerifyContract(
      chainFixture,
      serverFixture,
      resolveWorkers,
    );

    const res = await getContract(address);
    chai.expect(res.status).to.equal(200);
    chai
      .expect(Object.keys(res.body).sort())
      .to.deep.equal(
        [
          "address",
          "chainId",
          "creationMatch",
          "match",
          "matchId",
          "runtimeMatch",
          "verifiedAt",
        ].sort(),
      );
    chai.expect(await countRows("verified_immutable_proxies")).to.equal(0);
  });
});
