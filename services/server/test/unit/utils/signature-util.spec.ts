import chai from "chai";
import {
  extractSignatures,
  extractSignaturesFromAbi,
} from "../../../src/server/services/utils/signature-util";
import type { JsonFragment } from "ethers";
import { id as keccak256str } from "ethers";

describe("signature-util", function () {
  describe("extractSignaturesFromAbi", function () {
    it("should extract function signatures", function () {
      const abi: JsonFragment[] = [
        {
          inputs: [],
          name: "retrieve",
          outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
          stateMutability: "view",
          type: "function",
        },
        {
          inputs: [{ internalType: "uint256", name: "num", type: "uint256" }],
          name: "store",
          outputs: [],
          stateMutability: "nonpayable",
          type: "function",
        },
      ];

      const result = extractSignaturesFromAbi(abi);

      chai.expect(result).to.have.lengthOf(2);

      const retrieveSig = result.find((r) => r.signature === "retrieve()");
      const storeSig = result.find((r) => r.signature === "store(uint256)");

      chai.expect(retrieveSig).to.exist;
      chai.expect(retrieveSig!.signatureType).to.equal("function");
      chai
        .expect(retrieveSig!.signatureHash32)
        .to.equal(keccak256str(retrieveSig!.signature));

      chai.expect(storeSig).to.exist;
      chai.expect(storeSig!.signatureType).to.equal("function");
      chai
        .expect(storeSig!.signatureHash32)
        .to.equal(keccak256str(storeSig!.signature));
    });

    it("should ignore constructor signatures", function () {
      const abi: JsonFragment[] = [
        {
          inputs: [
            {
              internalType: "uint256",
              name: "a",
              type: "uint256",
            },
          ],
          stateMutability: "nonpayable",
          type: "constructor",
        },
        {
          inputs: [],
          name: "getValue",
          outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
          stateMutability: "view",
          type: "function",
        },
      ];

      const result = extractSignaturesFromAbi(abi);

      chai.expect(result).to.have.lengthOf(1);
      chai.expect(result[0].signatureType).to.equal("function");
      chai.expect(result[0].signature).to.equal("getValue()");
    });

    it("should extract event signatures", function () {
      const abi: JsonFragment[] = [
        {
          anonymous: false,
          inputs: [
            {
              indexed: true,
              internalType: "address",
              name: "owner",
              type: "address",
            },
            {
              indexed: true,
              internalType: "address",
              name: "spender",
              type: "address",
            },
            {
              indexed: false,
              internalType: "uint256",
              name: "value",
              type: "uint256",
            },
          ],
          name: "Approval",
          type: "event",
        },
        {
          anonymous: false,
          inputs: [
            {
              indexed: true,
              internalType: "address",
              name: "from",
              type: "address",
            },
            {
              indexed: true,
              internalType: "address",
              name: "to",
              type: "address",
            },
            {
              indexed: false,
              internalType: "uint256",
              name: "value",
              type: "uint256",
            },
          ],
          name: "Transfer",
          type: "event",
        },
      ];

      const result = extractSignaturesFromAbi(abi);

      chai.expect(result).to.have.lengthOf(2);

      const approvalSig = result.find(
        (r) => r.signature === "Approval(address,address,uint256)",
      );
      const transferSig = result.find(
        (r) => r.signature === "Transfer(address,address,uint256)",
      );

      chai.expect(approvalSig).to.exist;
      chai.expect(approvalSig!.signatureType).to.equal("event");
      chai
        .expect(approvalSig!.signatureHash32)
        .to.equal(keccak256str(approvalSig!.signature));

      chai.expect(transferSig).to.exist;
      chai.expect(transferSig!.signatureType).to.equal("event");
      chai
        .expect(transferSig!.signatureHash32)
        .to.equal(keccak256str(transferSig!.signature));
    });

    it("should extract error signatures", function () {
      const abi: JsonFragment[] = [
        {
          inputs: [
            { internalType: "address", name: "spender", type: "address" },
            { internalType: "uint256", name: "allowance", type: "uint256" },
            { internalType: "uint256", name: "needed", type: "uint256" },
          ],
          name: "ERC20InsufficientAllowance",
          type: "error",
        },
        {
          inputs: [
            { internalType: "address", name: "sender", type: "address" },
            { internalType: "uint256", name: "balance", type: "uint256" },
            { internalType: "uint256", name: "needed", type: "uint256" },
          ],
          name: "ERC20InsufficientBalance",
          type: "error",
        },
      ];

      const result = extractSignaturesFromAbi(abi);

      chai.expect(result).to.have.lengthOf(2);
      chai.expect(result[0].signatureType).to.equal("error");
      chai
        .expect(result[0].signature)
        .to.equal("ERC20InsufficientAllowance(address,uint256,uint256)");
      chai
        .expect(result[0].signatureHash32)
        .to.equal(keccak256str(result[0].signature));
      chai.expect(result[1].signatureType).to.equal("error");
      chai
        .expect(result[1].signature)
        .to.equal("ERC20InsufficientBalance(address,uint256,uint256)");
      chai
        .expect(result[1].signatureHash32)
        .to.equal(keccak256str(result[1].signature));
    });

    it("should handle mixed ABI with functions and events (ignoring constructors)", function () {
      const abi: JsonFragment[] = [
        {
          inputs: [
            { internalType: "uint256", name: "initialValue", type: "uint256" },
          ],
          stateMutability: "nonpayable",
          type: "constructor",
        },
        {
          inputs: [],
          name: "getValue",
          outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
          stateMutability: "view",
          type: "function",
        },
        {
          anonymous: false,
          inputs: [
            {
              indexed: false,
              internalType: "uint256",
              name: "newValue",
              type: "uint256",
            },
          ],
          name: "ValueChanged",
          type: "event",
        },
      ];

      const result = extractSignaturesFromAbi(abi);

      chai.expect(result).to.have.lengthOf(2);

      const functionSig = result.find((r) => r.signatureType === "function");
      const eventSig = result.find((r) => r.signatureType === "event");

      chai.expect(functionSig).to.exist;
      chai.expect(eventSig).to.exist;

      chai.expect(functionSig!.signature).to.equal("getValue()");
      chai.expect(eventSig!.signature).to.equal("ValueChanged(uint256)");
    });

    it("should handle empty ABI", function () {
      const result = extractSignaturesFromAbi([]);
      chai.expect(result).to.be.an("array").that.is.empty;
    });

    it("should ignore fallback and receive functions", function () {
      const abi: JsonFragment[] = [
        {
          stateMutability: "payable",
          type: "fallback",
        },
        {
          stateMutability: "payable",
          type: "receive",
        },
        {
          inputs: [],
          name: "getValue",
          outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
          stateMutability: "view",
          type: "function",
        },
      ];

      const result = extractSignaturesFromAbi(abi);

      chai.expect(result).to.have.lengthOf(1);
      chai.expect(result[0].signatureType).to.equal("function");
      chai.expect(result[0].signature).to.equal("getValue()");
    });

    it("should generate correct signature hashes", function () {
      const abi: JsonFragment[] = [
        {
          inputs: [
            { internalType: "address", name: "to", type: "address" },
            { internalType: "uint256", name: "amount", type: "uint256" },
          ],
          name: "transfer",
          outputs: [{ internalType: "bool", name: "", type: "bool" }],
          stateMutability: "nonpayable",
          type: "function",
        },
      ];

      const result = extractSignaturesFromAbi(abi);

      chai.expect(result).to.have.lengthOf(1);
      chai.expect(result[0].signature).to.equal("transfer(address,uint256)");
      chai.expect(result[0].signatureHash32).to.be.a("string");
      chai.expect(result[0].signatureHash32).to.have.lengthOf(66);
      chai.expect(result[0].signatureHash32).to.match(/^0x[a-fA-F0-9]{64}$/);
    });

    it("should handle complex function signatures with arrays and tuples", function () {
      const abi: JsonFragment[] = [
        {
          inputs: [
            { internalType: "uint256[]", name: "amounts", type: "uint256[]" },
            {
              internalType: "address[]",
              name: "recipients",
              type: "address[]",
            },
            {
              components: [
                { internalType: "uint256", name: "deadline", type: "uint256" },
                { internalType: "uint8", name: "v", type: "uint8" },
                { internalType: "bytes32", name: "r", type: "bytes32" },
                { internalType: "bytes32", name: "s", type: "bytes32" },
              ],
              internalType: "struct Permit",
              name: "permit",
              type: "tuple",
            },
          ],
          name: "batchTransferWithPermit",
          outputs: [],
          stateMutability: "nonpayable",
          type: "function",
        },
      ];

      const result = extractSignaturesFromAbi(abi);

      chai.expect(result).to.have.lengthOf(1);
      chai
        .expect(result[0].signature)
        .to.equal(
          "batchTransferWithPermit(uint256[],address[],(uint256,uint8,bytes32,bytes32))",
        );
      chai.expect(result[0].signatureType).to.equal("function");
      chai
        .expect(result[0].signatureHash32)
        .to.equal(keccak256str(result[0].signature));
    });

    it("should ignore fragments with custom type", function () {
      const abi: JsonFragment[] = [
        {
          inputs: [{ internalType: "uint256", name: "num", type: "uint256" }],
          name: "store",
          outputs: [],
          stateMutability: "nonpayable",
          type: "function",
        },
        {
          name: "get",
          type: "function",
          inputs: [
            {
              name: "dataStore",
              type: "DataStore",
              internalType: "contract DataStore",
            },
            {
              name: "key",
              type: "bytes32",
              internalType: "bytes32",
            },
          ],
        },
      ];

      const result = extractSignaturesFromAbi(abi);

      chai.expect(result).to.have.lengthOf(1);
      chai.expect(result[0].signatureType).to.equal("function");
      chai.expect(result[0].signature).to.equal("store(uint256)");
    });
  });

  // The ABIs and methodIdentifiers below are real solc 0.8.37 outputs.
  // See https://github.com/argotorg/sourcify/issues/3123
  describe("extractSignatures", function () {
    const functions = (abi: JsonFragment[], ids?: Record<string, string>) =>
      extractSignatures(abi, ids)
        .filter((s) => s.signatureType === "function")
        .map((s) => `${s.signatureHash32.slice(2, 10)} ${s.signature}`)
        .sort();

    it("uses the Solidity type name of a struct in a library selector, not the ABI tuple", function () {
      // library StructLib { struct Point { uint256 x; uint256 y; }
      //   function add(Point calldata p) external pure returns (uint256) }
      const abi: JsonFragment[] = [
        {
          inputs: [
            {
              components: [
                { internalType: "uint256", name: "x", type: "uint256" },
                { internalType: "uint256", name: "y", type: "uint256" },
              ],
              internalType: "struct StructLib.Point",
              name: "p",
              type: "tuple",
            },
          ],
          name: "add",
          outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
          stateMutability: "pure",
          type: "function",
        },
      ];
      const methodIdentifiers = { "add(StructLib.Point)": "254a0c97" };

      // Before the fix: the ABI gives a selector that the library never dispatches on
      chai
        .expect(functions(abi))
        .to.deep.equal(["8985855d add((uint256,uint256))"]);
      chai
        .expect(functions(abi, methodIdentifiers))
        .to.deep.equal(["254a0c97 add(StructLib.Point)"]);
    });

    it("includes library functions with storage parameters, which the ABI leaves out", function () {
      // library StorageLib { struct Data { uint256 value; }
      //   function set(Data storage d, uint256 v) external
      //   function get(Data storage d) external view returns (uint256) }
      const abi: JsonFragment[] = [];
      const methodIdentifiers = {
        "get(StorageLib.Data storage)": "9c83cd28",
        "set(StorageLib.Data storage,uint256)": "dd168311",
      };

      chai.expect(functions(abi)).to.deep.equal([]);
      chai
        .expect(functions(abi, methodIdentifiers))
        .to.deep.equal([
          "9c83cd28 get(StorageLib.Data storage)",
          "dd168311 set(StorageLib.Data storage,uint256)",
        ]);
    });

    it("includes library functions with enum and contract parameters, which ethers cannot parse", function () {
      // library TypeLib { enum Color { Red }
      //   function f(Color c, IToken t) external pure returns (uint8) }
      const abi: JsonFragment[] = [
        {
          inputs: [
            {
              internalType: "enum TypeLib.Color",
              name: "c",
              type: "TypeLib.Color",
            },
            { internalType: "contract IToken", name: "t", type: "IToken" },
          ],
          name: "f",
          outputs: [{ internalType: "uint8", name: "", type: "uint8" }],
          stateMutability: "pure",
          type: "function",
        },
      ];
      const methodIdentifiers = { "f(TypeLib.Color,IToken)": "ab306ee7" };

      chai.expect(functions(abi)).to.deep.equal([]);
      chai
        .expect(functions(abi, methodIdentifiers))
        .to.deep.equal(["ab306ee7 f(TypeLib.Color,IToken)"]);
    });

    it("includes contract functions with external function-type parameters", function () {
      // contract FunctionTypeParam { function f(function() external g) external {} }
      const abi: JsonFragment[] = [
        {
          inputs: [
            {
              internalType: "function () external",
              name: "g",
              type: "function",
            },
          ],
          name: "f",
          outputs: [],
          stateMutability: "nonpayable",
          type: "function",
        },
      ];
      const methodIdentifiers = { "f(function)": "d6cd4974" };

      chai.expect(functions(abi)).to.deep.equal([]);
      chai
        .expect(functions(abi, methodIdentifiers))
        .to.deep.equal(["d6cd4974 f(function)"]);
    });

    it("takes events and errors from the ABI and functions only from methodIdentifiers", function () {
      // StructLib with `event Added(uint256 sum)` and `error TooLarge(uint256 value)`
      const abi: JsonFragment[] = [
        {
          inputs: [{ internalType: "uint256", name: "value", type: "uint256" }],
          name: "TooLarge",
          type: "error",
        },
        {
          anonymous: false,
          inputs: [
            {
              indexed: false,
              internalType: "uint256",
              name: "sum",
              type: "uint256",
            },
          ],
          name: "Added",
          type: "event",
        },
        {
          inputs: [
            {
              components: [
                { internalType: "uint256", name: "x", type: "uint256" },
                { internalType: "uint256", name: "y", type: "uint256" },
              ],
              internalType: "struct StructLib.Point",
              name: "p",
              type: "tuple",
            },
          ],
          name: "add",
          outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
          stateMutability: "pure",
          type: "function",
        },
      ];
      const methodIdentifiers = { "add(StructLib.Point)": "254a0c97" };

      const result = extractSignatures(abi, methodIdentifiers);

      chai
        .expect(result.map((s) => `${s.signatureType} ${s.signature}`).sort())
        .to.deep.equal([
          "error TooLarge(uint256)",
          "event Added(uint256)",
          "function add(StructLib.Point)",
        ]);
      for (const s of result) {
        chai.expect(s.signatureHash32).to.equal(keccak256str(s.signature));
      }
    });

    it("gives the same functions as the ABI for a normal contract", function () {
      const abi: JsonFragment[] = [
        {
          inputs: [{ internalType: "uint256", name: "num", type: "uint256" }],
          name: "store",
          outputs: [],
          stateMutability: "nonpayable",
          type: "function",
        },
        {
          inputs: [],
          name: "retrieve",
          outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
          stateMutability: "view",
          type: "function",
        },
      ];
      const methodIdentifiers = {
        "retrieve()": "2e64cec1",
        "store(uint256)": "6057361d",
      };

      chai
        .expect(functions(abi, methodIdentifiers))
        .to.deep.equal(functions(abi))
        .and.to.deep.equal(["2e64cec1 retrieve()", "6057361d store(uint256)"]);
    });

    it("takes functions from the ABI when methodIdentifiers is absent", function () {
      const abi: JsonFragment[] = [
        {
          inputs: [],
          name: "retrieve",
          outputs: [{ internalType: "uint256", name: "", type: "uint256" }],
          stateMutability: "view",
          type: "function",
        },
      ];

      chai
        .expect(functions(abi, undefined))
        .to.deep.equal(["2e64cec1 retrieve()"]);
    });

    it("gives no functions when methodIdentifiers is empty", function () {
      chai.expect(functions([], {})).to.deep.equal([]);
    });

    it("accepts selectors with a 0x prefix and skips selectors that do not match the signature", function () {
      chai
        .expect(
          functions([], {
            "retrieve()": "0x2e64cec1",
            "store(uint256)": "deadbeef",
          }),
        )
        .to.deep.equal(["2e64cec1 retrieve()"]);
    });
  });
});
