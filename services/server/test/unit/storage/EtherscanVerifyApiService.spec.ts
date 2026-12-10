import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import {
  EtherscanVerifyApiService,
  type EtherscanVerifyApiIdentifiers,
  type EtherscanVerifyApiServiceOptions,
} from "../../../src/server/services/storageServices/EtherscanVerifyApiService";
import { WStorageIdentifiers } from "../../../src/server/services/storageServices/identifiers";
import { MockVerificationExport } from "../../helpers/mocks";
import type { SourcifyDatabaseService } from "../../../src/server/services/storageServices/SourcifyDatabaseService";
import type { Database } from "../../../src/server/services/utils/Database";
import type { VyperSettings } from "@ethereum-sourcify/compilers-types";
import logger from "../../../src/common/logger";

use(chaiAsPromised);

const formDataToObject = (formData: FormData): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    result[key] = value.toString();
  }
  return result;
};

const buildExpectedStandardJsonInput = (
  verification: typeof MockVerificationExport,
): string => {
  const sources: Record<string, { content: string }> = {};
  for (const [path, content] of Object.entries(
    verification.compilation.sources,
  )) {
    sources[path] = { content };
  }

  return JSON.stringify({
    language: verification.compilation.language,
    sources,
    settings: verification.compilation.jsonInput.settings,
  });
};

describe("EtherscanVerifyApiService", function () {
  const sandbox = sinon.createSandbox();

  const explorers: Array<{
    label: string;
    identifier: EtherscanVerifyApiIdentifiers;
    baseUrl: string;
  }> = [
    {
      label: "Etherscan",
      identifier: WStorageIdentifiers.EtherscanVerify,
      baseUrl: "https://etherscan.example/api",
    },
    {
      label: "Blockscout",
      identifier: WStorageIdentifiers.BlockscoutVerify,
      baseUrl: "https://blockscout.example/api",
    },
    {
      label: "Routescan",
      identifier: WStorageIdentifiers.RoutescanVerify,
      baseUrl: "https://routescan.example/api",
    },
  ];

  let fetchStub: sinon.SinonStub;

  const createService = (
    identifier: EtherscanVerifyApiIdentifiers,
    baseUrl: string,
    upsertStub: sinon.SinonStub,
    options: Partial<EtherscanVerifyApiServiceOptions> = {},
  ): EtherscanVerifyApiService => {
    const databaseStub = {
      upsertExternalVerification: upsertStub,
    } as unknown as Database;

    const sourcifyDatabaseServiceStub = {
      database: databaseStub,
    } as unknown as SourcifyDatabaseService;

    return new EtherscanVerifyApiService(
      identifier,
      sourcifyDatabaseServiceStub,
      {
        chainInformation: {
          apiUrls: {
            [MockVerificationExport.chainId]: baseUrl,
          },
        },
        ...options,
      },
    );
  };

  const mockFetchResponse = (payload: {
    status: "0" | "1";
    message: string;
    result: string;
  }): Response => {
    return {
      ok: true,
      status: 200,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    } as unknown as Response;
  };

  beforeEach(() => {
    fetchStub = sandbox.stub(globalThis, "fetch");
  });

  afterEach(() => {
    sandbox.restore();
  });

  explorers.forEach(({ label, identifier, baseUrl }) => {
    describe(`${label} explorer`, () => {
      it("stores verification when explorer returns OK", async () => {
        const upsertStub = sandbox.stub().resolves();
        const service = createService(identifier, baseUrl, upsertStub);
        const jobData = {
          verificationId: "verification-job-id",
          finishTime: new Date(),
        };
        const fetchPayload = {
          status: "1" as const,
          message: "OK",
          result: "receipt-123",
        };
        fetchStub.resolves(mockFetchResponse(fetchPayload));

        const verification = structuredClone(MockVerificationExport);
        await expect(service.storeVerification(verification, jobData)).to
          .eventually.be.fulfilled;

        sinon.assert.calledOnce(fetchStub);
        const [requestUrl, requestInit] = fetchStub.firstCall.args;
        expect(requestUrl).to.equal(
          `${baseUrl}?module=contract&action=verifysourcecode&chainid=${verification.chainId}`,
        );

        expect(requestInit).to.be.an("object");
        const init = requestInit as RequestInit;
        expect(init.method).to.equal("POST");
        expect(init.body).to.be.instanceOf(FormData);

        const body = init.body as FormData;
        const formData = formDataToObject(body);
        const expectedSourceCode = buildExpectedStandardJsonInput(verification);
        expect(formData).to.deep.equal({
          codeformat: "solidity-standard-json-input",
          sourceCode: expectedSourceCode,
          contractaddress: verification.address,
          contractname: `${verification.compilation.compilationTarget?.path}:${verification.compilation.compilationTarget?.name}`,
          compilerversion: `v${verification.compilation.compilerVersion}`,
          constructorArguements: "",
        });

        sinon.assert.calledOnceWithExactly(
          upsertStub,
          jobData.verificationId,
          identifier,
          {
            verificationId: fetchPayload.result,
          },
        );
      });

      it("throws when explorer does not confirm submission", async () => {
        const upsertStub = sandbox.stub().resolves();
        const service = createService(identifier, baseUrl, upsertStub);
        const jobData = {
          verificationId: "verification-job-id",
          finishTime: new Date(),
        };
        const fetchPayload = {
          status: "0" as const,
          message: "NOTOK",
          result: "Explorer rejected submission",
        };
        fetchStub.resolves(mockFetchResponse(fetchPayload));

        await expect(
          service.storeVerification(
            structuredClone(MockVerificationExport),
            jobData,
          ),
        ).to.eventually.be.fulfilled;
        sinon.assert.calledOnceWithExactly(
          upsertStub,
          jobData.verificationId,
          identifier,
          {
            error: fetchPayload.result,
          },
        );
      });
    });
  });

  it("uses vyper codeformat when verification is for a Vyper contract", async () => {
    const baseUrl = "https://etherscan.example/api";
    const upsertStub = sandbox.stub().resolves();
    const service = createService(
      WStorageIdentifiers.EtherscanVerify,
      baseUrl,
      upsertStub,
    );
    const jobData = {
      verificationId: "verification-job-id",
      finishTime: new Date(),
    };

    const vyperVerification = structuredClone(MockVerificationExport);
    vyperVerification.compilation.language = "Vyper";
    vyperVerification.compilation.compilerVersion = "0.3.10";
    vyperVerification.compilation.metadata = {
      ...(vyperVerification.compilation.metadata || {}),
      compiler: {
        ...(vyperVerification.compilation.metadata?.compiler || {}),
        version: "0.3.10",
      },
    } as typeof vyperVerification.compilation.metadata;

    const fetchPayload = {
      status: "1" as const,
      message: "OK",
      result: "receipt-456",
    };
    fetchStub.resolves(mockFetchResponse(fetchPayload));

    await expect(service.storeVerification(vyperVerification, jobData)).to
      .eventually.be.fulfilled;

    const [, requestInit] = fetchStub.firstCall.args;
    const body = (requestInit as RequestInit).body as FormData;
    const formData = formDataToObject(body);
    const expectedSourceCode =
      buildExpectedStandardJsonInput(vyperVerification);
    expect(formData).to.deep.equal({
      codeformat: "vyper-standard-json-input",
      sourceCode: expectedSourceCode,
      contractaddress: vyperVerification.address,
      contractname: `${vyperVerification.compilation.compilationTarget?.path}:${vyperVerification.compilation.compilationTarget?.name}`,
      compilerversion: "vyper:0.3.10",
      constructorArguements: "",
      optimizationUsed: "0",
    });
  });

  it("uses the Blockscout specific endpoint and payload for Vyper verification", async () => {
    const baseUrl = "https://blockscout.example/api";
    const upsertStub = sandbox.stub().resolves();
    const service = createService(
      WStorageIdentifiers.BlockscoutVerify,
      baseUrl,
      upsertStub,
    );
    const jobData = {
      verificationId: "verification-job-id",
      finishTime: new Date(),
    };

    const vyperVerification = structuredClone(MockVerificationExport);
    vyperVerification.compilation.language = "Vyper";
    vyperVerification.compilation.compilerVersion = "0.3.10";
    vyperVerification.compilation.metadata = {
      ...(vyperVerification.compilation.metadata || {}),
      compiler: {
        ...(vyperVerification.compilation.metadata?.compiler || {}),
        version: "0.3.10",
      },
    } as typeof vyperVerification.compilation.metadata;

    const fetchPayload = {
      message: "Smart-contract verification started",
    };
    fetchStub.resolves({
      ok: true,
      status: 200,
      json: async () => fetchPayload,
      text: async () => JSON.stringify(fetchPayload),
    } as unknown as Response);

    await expect(service.storeVerification(vyperVerification, jobData)).to
      .eventually.be.fulfilled;

    sinon.assert.calledOnce(fetchStub);
    const [requestUrl, requestInit] = fetchStub.firstCall.args;
    expect(requestUrl).to.equal(
      `${baseUrl}/v2/smart-contracts/${vyperVerification.address.toLowerCase()}/verification/via/vyper-standard-input`,
    );
    expect(requestInit).to.be.an("object");

    const init = requestInit as RequestInit;
    expect(init.method).to.equal("POST");
    expect(init.body).to.be.instanceOf(FormData);

    const body = init.body as FormData;
    expect(body.get("compiler_version")).to.equal("v0.3.10");
    expect(body.get("license_type")).to.equal("");
    expect(body.get("evm_version")).to.equal(
      (vyperVerification.compilation.jsonInput.settings as VyperSettings)
        .evmVersion,
    );

    const file = body.get("files[0]") as Blob | null;
    expect(file).to.be.instanceOf(Blob);
    if (!file) {
      throw new Error("Expected files[0] FormData entry to be defined");
    }
    const fileContents = await file.text();
    const expectedSourceCode =
      buildExpectedStandardJsonInput(vyperVerification);
    expect(fileContents).to.equal(expectedSourceCode);

    expect(file.type).to.equal("application/json");

    sinon.assert.calledOnceWithExactly(
      upsertStub,
      jobData.verificationId,
      WStorageIdentifiers.BlockscoutVerify,
      {
        verificationId: "BLOCKSCOUT_VYPER_SUBMITTED",
      },
    );
  });

  describe("Blockscout PRO API", () => {
    const instanceBaseUrl = "https://blockscout.example/api";
    const proApiKey = "proapi_secret";
    const chainId = MockVerificationExport.chainId;

    const createProService = (
      identifier: EtherscanVerifyApiIdentifiers,
      upsertStub: sinon.SinonStub,
      chainIds: string[] = [String(chainId)],
    ) =>
      createService(identifier, instanceBaseUrl, upsertStub, {
        defaultApiKey: "instance_key",
        blockscoutProApi: { apiKey: proApiKey, chainIds },
      });

    const okPayload = {
      status: "1" as const,
      message: "OK",
      result: "receipt-123",
    };

    it("submits to the PRO API gateway with the PRO key for a PRO chain", async () => {
      const upsertStub = sandbox.stub().resolves();
      const service = createProService(
        WStorageIdentifiers.BlockscoutVerify,
        upsertStub,
      );
      fetchStub.resolves(mockFetchResponse(okPayload));

      await expect(
        service.storeVerification(structuredClone(MockVerificationExport), {
          verificationId: "verification-job-id",
          finishTime: new Date(),
        }),
      ).to.eventually.be.fulfilled;

      sinon.assert.calledOnce(fetchStub);
      const [requestUrl] = fetchStub.firstCall.args;
      expect(requestUrl).to.equal(
        `https://api.blockscout.com/v2/api?module=contract&action=verifysourcecode&chain_id=${chainId}&apikey=${proApiKey}`,
      );
    });

    it("submits to the instance url for a chain without PRO API", async () => {
      const upsertStub = sandbox.stub().resolves();
      const service = createProService(
        WStorageIdentifiers.BlockscoutVerify,
        upsertStub,
        ["999"],
      );
      fetchStub.resolves(mockFetchResponse(okPayload));

      await expect(
        service.storeVerification(structuredClone(MockVerificationExport), {
          verificationId: "verification-job-id",
          finishTime: new Date(),
        }),
      ).to.eventually.be.fulfilled;

      const [requestUrl] = fetchStub.firstCall.args;
      expect(requestUrl).to.equal(
        `${instanceBaseUrl}?module=contract&action=verifysourcecode&chainid=${chainId}&apikey=instance_key`,
      );
    });

    it("ignores the PRO API settings for a non-Blockscout verifier", async () => {
      const upsertStub = sandbox.stub().resolves();
      const service = createProService(
        WStorageIdentifiers.EtherscanVerify,
        upsertStub,
      );
      fetchStub.resolves(mockFetchResponse(okPayload));

      await expect(
        service.storeVerification(structuredClone(MockVerificationExport), {
          verificationId: "verification-job-id",
          finishTime: new Date(),
        }),
      ).to.eventually.be.fulfilled;

      const [requestUrl] = fetchStub.firstCall.args;
      expect(requestUrl).to.equal(
        `${instanceBaseUrl}?module=contract&action=verifysourcecode&chainid=${chainId}&apikey=instance_key`,
      );
    });

    it("keeps the public status and contract urls on the instance url", () => {
      const service = createProService(
        WStorageIdentifiers.BlockscoutVerify,
        sandbox.stub().resolves(),
      );

      const statusUrl = service.getApiUrl("checkverifystatus", chainId);
      expect(statusUrl).to.equal(
        `${instanceBaseUrl}?module=contract&action=checkverifystatus&chainid=${chainId}`,
      );
      expect(statusUrl).to.not.include(proApiKey);
    });

    it("keeps the instance url for Vyper verification on a PRO chain", async () => {
      const upsertStub = sandbox.stub().resolves();
      const service = createProService(
        WStorageIdentifiers.BlockscoutVerify,
        upsertStub,
      );
      fetchStub.resolves(
        mockFetchResponse({
          status: "1",
          message: "Smart-contract verification started",
          result: "",
        }),
      );

      const vyperVerification = structuredClone(MockVerificationExport);
      vyperVerification.compilation.language = "Vyper";
      vyperVerification.compilation.compilerVersion = "0.3.10";

      await expect(
        service.storeVerification(vyperVerification, {
          verificationId: "verification-job-id",
          finishTime: new Date(),
        }),
      ).to.eventually.be.fulfilled;

      const [requestUrl] = fetchStub.firstCall.args;
      expect(requestUrl).to.equal(
        `https://blockscout.example/api/v2/smart-contracts/${vyperVerification.address.toLowerCase()}/verification/via/vyper-standard-input`,
      );
      expect(requestUrl).to.not.include(proApiKey);
    });
  });

  describe("plain HTTP explorer URLs", () => {
    it("rewrites plain-HTTP Blockscout instance URLs to HTTPS", async () => {
      const service = new EtherscanVerifyApiService(
        WStorageIdentifiers.BlockscoutVerify,
        {
          database: { upsertExternalVerification: sandbox.stub() },
        } as unknown as SourcifyDatabaseService,
      );
      fetchStub.resolves({
        ok: true,
        status: 200,
        json: async () => ({
          "1": {
            explorers: [{ url: "https://eth.blockscout.com", hostedBy: "x" }],
          },
          "5042002": {
            explorers: [
              { url: "http://explorer.testnet.arc.io", hostedBy: "x" },
            ],
          },
        }),
        text: async () => "",
      } as unknown as Response);

      await service.init();

      expect(service.getApiUrl("checkverifystatus", 1)).to.equal(
        "https://eth.blockscout.com/api?module=contract&action=checkverifystatus&chainid=1",
      );
      expect(service.getApiUrl("checkverifystatus", 5042002)).to.equal(
        "https://explorer.testnet.arc.io/api?module=contract&action=checkverifystatus&chainid=5042002",
      );
    });

    it("does not attach the API key to a non-HTTPS instance URL", async () => {
      const apiKey = "instance-key";
      const chainId = MockVerificationExport.chainId;
      const service = createService(
        WStorageIdentifiers.BlockscoutVerify,
        "http://blockscout.example/api",
        sandbox.stub().resolves(),
        { apiKeys: { [String(chainId)]: apiKey } },
      );
      fetchStub.resolves(
        mockFetchResponse({ status: "1", message: "OK", result: "receipt" }),
      );

      await service.storeVerification(structuredClone(MockVerificationExport), {
        verificationId: "verification-job-id",
        finishTime: new Date(),
      });

      sinon.assert.calledOnce(fetchStub);
      const [requestUrl] = fetchStub.firstCall.args;
      expect(requestUrl).to.equal(
        `http://blockscout.example/api?module=contract&action=verifysourcecode&chainid=${chainId}`,
      );
      expect(requestUrl).to.not.include(apiKey);
    });
  });

  it("truncates a long response body when the request fails", async () => {
    const upsertStub = sandbox.stub().resolves();
    const service = createService(
      WStorageIdentifiers.BlockscoutVerify,
      "https://blockscout.example/api",
      upsertStub,
    );
    const jobData = {
      verificationId: "verification-job-id",
      finishTime: new Date(),
    };
    const responseText = "<!DOCTYPE html>".padEnd(10000, "x");
    fetchStub.resolves({
      ok: false,
      status: 403,
      text: async () => responseText,
    } as unknown as Response);

    await expect(
      service.storeVerification(
        structuredClone(MockVerificationExport),
        jobData,
      ),
    ).to.eventually.be.rejected;

    sinon.assert.calledOnceWithExactly(
      upsertStub,
      jobData.verificationId,
      WStorageIdentifiers.BlockscoutVerify,
      {
        error: `Explorer verification request failed (403): ${responseText.slice(0, 500)}... [truncated, 10000 characters in total]`,
      },
    );
  });

  it("retries submission when contract is not yet indexed", async () => {
    const clock = sandbox.useFakeTimers();
    const baseUrl = "https://etherscan.example/api";
    const upsertStub = sandbox.stub().resolves();
    const service = createService(
      WStorageIdentifiers.EtherscanVerify,
      baseUrl,
      upsertStub,
    );
    const jobData = {
      verificationId: "verification-job-id",
      finishTime: new Date(),
    };

    const unindexedResponse = mockFetchResponse({
      status: "0",
      message: "Unable to locate ContractCode at 0xabc",
      result: "N/A",
    });
    const successResponse = mockFetchResponse({
      status: "1",
      message: "OK",
      result: "receipt-789",
    });

    fetchStub.onCall(0).resolves(unindexedResponse);
    fetchStub.onCall(1).resolves(unindexedResponse);
    fetchStub.onCall(2).resolves(successResponse);

    const verification = structuredClone(MockVerificationExport);
    const storePromise = service.storeVerification(verification, jobData);

    await clock.tickAsync(10000);
    await storePromise;

    expect(fetchStub.callCount).to.equal(3);
    expect(clock.now).to.equal(10000);
    sinon.assert.calledOnceWithExactly(
      upsertStub,
      jobData.verificationId,
      WStorageIdentifiers.EtherscanVerify,
      {
        verificationId: "receipt-789",
      },
    );
  });

  it("cancels retry delay when close() is called", async () => {
    const clock = sandbox.useFakeTimers();
    const baseUrl = "https://etherscan.example/api";
    const upsertStub = sandbox.stub().resolves();
    const service = createService(
      WStorageIdentifiers.EtherscanVerify,
      baseUrl,
      upsertStub,
    );
    const jobData = {
      verificationId: "verification-job-id",
      finishTime: new Date(),
    };

    const unindexedResponse = mockFetchResponse({
      status: "0",
      message: "Unable to locate ContractCode at 0xabc",
      result: "N/A",
    });

    fetchStub.resolves(unindexedResponse);

    const verification = structuredClone(MockVerificationExport);
    const storePromise = service.storeVerification(verification, jobData);

    // Advance past first attempt and into the retry delay
    await clock.tickAsync(0);
    // Close the service while waiting for retry
    await service.close();

    await expect(storePromise).to.eventually.be.rejectedWith("Delay cancelled");
    expect(fetchStub.callCount).to.equal(1);
  });

  describe("chain list loading", () => {
    const ETHERSCAN_LIST = "https://api.etherscan.io/v2/chainlist";
    const BLOCKSCOUT_LIST = "https://chains.blockscout.com/api/chains";
    const ROUTESCAN_MAINNET_LIST =
      "https://api.routescan.io/v2/network/mainnet/evm/all/blockchains";
    const ROUTESCAN_TESTNET_LIST =
      "https://api.routescan.io/v2/network/testnet/evm/all/blockchains";
    const chainId = MockVerificationExport.chainId;

    // Closed after each test, so that no retry timer outlives its test
    let createdServices: EtherscanVerifyApiService[] = [];
    afterEach(async () => {
      await Promise.all(createdServices.map((service) => service.close()));
      createdServices = [];
    });

    // A service without chain information in its options, as on the
    // deployed servers: init() must load the chain list of the explorer.
    const createServiceWithoutChainList = (
      identifier: EtherscanVerifyApiIdentifiers,
      upsertStub: sinon.SinonStub = sandbox.stub().resolves(),
    ): EtherscanVerifyApiService => {
      const service = new EtherscanVerifyApiService(identifier, {
        database: { upsertExternalVerification: upsertStub },
      } as unknown as SourcifyDatabaseService);
      createdServices.push(service);
      return service;
    };

    const RETRY_INTERVAL_MS = 5 * 60 * 1000;
    const useFakeTimers = () =>
      sandbox.useFakeTimers({
        now: Date.now(),
        toFake: ["Date", "setInterval", "clearInterval"],
      });
    const serveChainLists = () =>
      fetchStub.callsFake(async (url) =>
        chainLists[url]
          ? jsonResponse(chainLists[url])
          : mockFetchResponse({ status: "1", message: "OK", result: "guid" }),
      );
    const fetchedUrls = () => fetchStub.getCalls().map((call) => call.args[0]);

    const jsonResponse = (body: unknown): Response =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    // The answers of the explorers, reduced to the fields that the server reads
    const chainLists: Record<string, unknown> = {
      [ETHERSCAN_LIST]: {
        result: [
          {
            chainname: "Test chain",
            chainid: String(chainId),
            blockexplorer: "https://etherscan.example",
            apiurl: `https://api.etherscan.example/v2/api?chainid=${chainId}`,
            status: 1,
          },
        ],
      },
      [BLOCKSCOUT_LIST]: {
        [chainId]: {
          name: "Test chain",
          explorers: [
            { url: "https://blockscout.example", hostedBy: "blockscout" },
          ],
        },
      },
      [ROUTESCAN_MAINNET_LIST]: {
        items: [
          {
            name: "Test chain",
            chainId: String(chainId),
            evmChainId: String(chainId),
          },
        ],
      },
      [ROUTESCAN_TESTNET_LIST]: {
        items: [{ name: "Other chain", chainId: "2", evmChainId: "2" }],
      },
    };

    const loadedFrom: Record<
      EtherscanVerifyApiIdentifiers,
      { lists: string[]; apiUrl: string }
    > = {
      [WStorageIdentifiers.EtherscanVerify]: {
        lists: [ETHERSCAN_LIST],
        apiUrl: `https://api.etherscan.example/v2/api?chainid=${chainId}&module=contract&action=checkverifystatus`,
      },
      [WStorageIdentifiers.BlockscoutVerify]: {
        lists: [BLOCKSCOUT_LIST],
        apiUrl: `https://blockscout.example/api?module=contract&action=checkverifystatus&chainid=${chainId}`,
      },
      [WStorageIdentifiers.RoutescanVerify]: {
        lists: [ROUTESCAN_MAINNET_LIST, ROUTESCAN_TESTNET_LIST],
        apiUrl: `https://api.routescan.io/v2/network/mainnet/evm/${chainId}/etherscan/api?module=contract&action=checkverifystatus&chainid=${chainId}`,
      },
    };

    explorers.forEach(({ label, identifier }) => {
      it(`loads the ${label} chain list`, async () => {
        const service = createServiceWithoutChainList(identifier);
        fetchStub.callsFake(async (url) => jsonResponse(chainLists[url]));

        await expect(service.init()).to.eventually.equal(true);

        expect(fetchStub.getCalls().map((call) => call.args[0])).to.deep.equal(
          loadedFrom[identifier].lists,
        );
        expect(service.getApiUrl("checkverifystatus", chainId)).to.equal(
          loadedFrom[identifier].apiUrl,
        );
        expect(service.getExplorerUrl(chainId)).to.be.a("string");
      });

      // The answer of the Routescan chain list endpoints from 2026-11-20:
      // HTTP 200 with an empty body. It stopped the server at startup (#3081).
      it(`starts when the ${label} chain list has an empty body`, async () => {
        const service = createServiceWithoutChainList(identifier);
        fetchStub.callsFake(
          async () =>
            new Response("", {
              status: 200,
              headers: { "content-type": "application/json; charset=utf-8" },
            }),
        );

        await expect(service.init()).to.eventually.equal(true);

        sinon.assert.calledOnce(fetchStub);
        expect(service.getApiUrl("checkverifystatus", chainId)).to.equal(
          undefined,
        );
        expect(service.getExplorerUrl(chainId)).to.equal(undefined);
      });

      it(`starts when the ${label} chain list request fails`, async () => {
        const service = createServiceWithoutChainList(identifier);
        fetchStub.rejects(new Error("network error"));

        await expect(service.init()).to.eventually.equal(true);
      });

      // For example the 429 answer of Routescan on 2026-11-10
      it(`starts when the ${label} chain list answer is not OK`, async () => {
        const service = createServiceWithoutChainList(identifier);
        fetchStub.callsFake(
          async () => new Response("rate limited", { status: 429 }),
        );

        await expect(service.init()).to.eventually.equal(true);
      });
    });

    it("does not start with an unsupported verifier", async () => {
      const service = createServiceWithoutChainList(
        "UnknownVerify" as EtherscanVerifyApiIdentifiers,
      );

      await expect(service.init()).to.be.rejectedWith(
        "Unsupported verifier: UnknownVerify",
      );
      sinon.assert.notCalled(fetchStub);
    });

    it("sends the chain list requests with a time limit", async () => {
      const service = createServiceWithoutChainList(
        WStorageIdentifiers.RoutescanVerify,
      );
      fetchStub.callsFake(async (url) => jsonResponse(chainLists[url]));

      await service.init();

      sinon.assert.calledTwice(fetchStub);
      fetchStub.getCalls().forEach((call) => {
        expect(call.args[1]?.signal).to.be.instanceOf(AbortSignal);
      });
    });

    it("submits nothing when the chain list was not loaded", async () => {
      const upsertStub = sandbox.stub().resolves();
      const service = createServiceWithoutChainList(
        WStorageIdentifiers.RoutescanVerify,
        upsertStub,
      );
      fetchStub.callsFake(async () => new Response("", { status: 200 }));
      await service.init();
      fetchStub.resetHistory();

      await expect(
        service.storeVerification(structuredClone(MockVerificationExport), {
          verificationId: "verification-job-id",
          finishTime: new Date(),
        }),
      ).to.eventually.be.fulfilled;

      sinon.assert.notCalled(fetchStub);
      sinon.assert.notCalled(upsertStub);
    });

    // On 2026-12-04 two production instances started while the Routescan
    // mainnet list did not answer in 5 s. They submitted nothing to Routescan
    // until they stopped, days later.
    it("loads the chain list again in the background 5 minutes after a failed load", async () => {
      const clock = useFakeTimers();
      const upsertStub = sandbox.stub().resolves();
      const service = createServiceWithoutChainList(
        WStorageIdentifiers.RoutescanVerify,
        upsertStub,
      );
      fetchStub.rejects(new Error("The operation was aborted due to timeout"));
      await service.init();
      expect(service.getApiUrl("checkverifystatus", chainId)).to.equal(
        undefined,
      );
      fetchStub.reset();
      serveChainLists();

      // Too early: no new attempt
      await clock.tickAsync(RETRY_INTERVAL_MS - 1000);
      sinon.assert.notCalled(fetchStub);

      // Due: the list loads without a submission
      await clock.tickAsync(1000);
      expect(fetchedUrls()).to.deep.equal([
        ROUTESCAN_MAINNET_LIST,
        ROUTESCAN_TESTNET_LIST,
      ]);
      expect(service.getApiUrl("checkverifystatus", chainId)).to.be.a("string");

      // The next submission goes out at once
      fetchStub.resetHistory();
      await service.storeVerification(structuredClone(MockVerificationExport), {
        verificationId: "verification-job-id",
        finishTime: new Date(),
      });
      expect(fetchedUrls()).to.deep.equal([
        `https://api.routescan.io/v2/network/mainnet/evm/${chainId}/etherscan/api?module=contract&action=verifysourcecode&chainid=${chainId}`,
      ]);
      sinon.assert.calledOnce(upsertStub);

      // The timer stops after the successful load
      fetchStub.resetHistory();
      await clock.tickAsync(3 * RETRY_INTERVAL_MS);
      sinon.assert.notCalled(fetchStub);
    });

    it("tries again after a failed retry, with a warning and not an error", async () => {
      const clock = useFakeTimers();
      // Cast: the logger methods have overloads that sinon cannot type
      const errorStub = sandbox.stub(
        logger,
        "error",
      ) as unknown as sinon.SinonStub;
      const warnStub = sandbox.stub(
        logger,
        "warn",
      ) as unknown as sinon.SinonStub;
      const service = createServiceWithoutChainList(
        WStorageIdentifiers.RoutescanVerify,
      );
      fetchStub.rejects(new Error("The operation was aborted due to timeout"));
      await service.init();

      // The startup error keeps the cause, and it is the only error log
      sinon.assert.calledOnce(errorStub);
      expect(errorStub.firstCall.args[0]).to.match(
        /^Failed to load the explorer chain list/,
      );
      expect(errorStub.firstCall.args[1].error.message).to.include(
        "The operation was aborted due to timeout",
      );

      // The first retry fails again
      await clock.tickAsync(RETRY_INTERVAL_MS);
      sinon.assert.calledOnce(errorStub);
      sinon.assert.calledWithMatch(
        warnStub,
        "Failed again to load the explorer chain list",
      );
      expect(service.getApiUrl("checkverifystatus", chainId)).to.equal(
        undefined,
      );

      // The second retry succeeds
      fetchStub.reset();
      serveChainLists();
      await clock.tickAsync(RETRY_INTERVAL_MS);
      expect(fetchedUrls()).to.deep.equal([
        ROUTESCAN_MAINNET_LIST,
        ROUTESCAN_TESTNET_LIST,
      ]);
      expect(service.getApiUrl("checkverifystatus", chainId)).to.be.a("string");
    });

    it("does not load the chain list again after a successful load", async () => {
      const clock = useFakeTimers();
      const service = createServiceWithoutChainList(
        WStorageIdentifiers.RoutescanVerify,
      );
      serveChainLists();
      await service.init();
      fetchStub.resetHistory();

      await clock.tickAsync(3 * RETRY_INTERVAL_MS);

      sinon.assert.notCalled(fetchStub);
    });

    it("stops the retry when the service closes", async () => {
      const clock = useFakeTimers();
      const service = createServiceWithoutChainList(
        WStorageIdentifiers.RoutescanVerify,
      );
      fetchStub.rejects(new Error("network error"));
      await service.init();
      fetchStub.resetHistory();

      await service.close();
      await clock.tickAsync(3 * RETRY_INTERVAL_MS);

      sinon.assert.notCalled(fetchStub);
    });

    it("takes the mainnet entry of a chain that is in both Routescan lists", async () => {
      const service = createServiceWithoutChainList(
        WStorageIdentifiers.RoutescanVerify,
      );
      fetchStub.callsFake(async () =>
        jsonResponse({
          items: [{ chainId: String(chainId), evmChainId: String(chainId) }],
        }),
      );

      await service.init();

      expect(service.getApiUrl("checkverifystatus", chainId)).to.include(
        "/network/mainnet/",
      );
    });

    it("skips Routescan chains that the Routescan API does not serve", async () => {
      const service = createServiceWithoutChainList(
        WStorageIdentifiers.RoutescanVerify,
      );
      // Base is in the mainnet list with publicApi: false. The API answers
      // "chain not supported" to each submission for it.
      fetchStub.callsFake(async (url) =>
        jsonResponse(
          url === ROUTESCAN_MAINNET_LIST
            ? {
                items: [
                  { chainId: "1", evmChainId: "1", publicApi: true },
                  { chainId: "8453", evmChainId: "8453", publicApi: false },
                  // Without the field: kept (see fetchRoutescanInformation)
                  { chainId: "10", evmChainId: "10" },
                ],
              }
            : { items: [] },
        ),
      );

      await service.init();

      expect(service.getApiUrl("checkverifystatus", 1)).to.be.a("string");
      expect(service.getApiUrl("checkverifystatus", 8453)).to.equal(undefined);
      expect(service.getExplorerUrl(8453)).to.equal(undefined);
      expect(service.getApiUrl("checkverifystatus", 10)).to.be.a("string");
    });
  });
});
