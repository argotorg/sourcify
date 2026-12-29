import type { JsonFragment } from "ethers";
import { id as keccak256str, Fragment } from "ethers";

export enum SignatureType {
  Function = "function",
  Event = "event",
  Error = "error",
}

export interface SignatureData {
  signature: string;
  signatureHash32: string;
  signatureType: SignatureType;
}

export function extractSignaturesFromAbi(abi: JsonFragment[]): SignatureData[] {
  const signatures: SignatureData[] = [];

  for (const item of abi) {
    let fragment: Fragment;
    try {
      fragment = Fragment.from(item);
    } catch (error) {
      // Ignore invalid fragments
      // e.g. with custom type as they can appear in library ABIs
      continue;
    }
    switch (fragment.type) {
      case SignatureType.Function:
      case SignatureType.Event:
      case SignatureType.Error:
        signatures.push(getSignatureData(fragment));
    }
  }

  return signatures;
}

/**
 * Extracts the signatures of a compiled contract.
 *
 * Functions come from `evm.methodIdentifiers` when the compiler output has it.
 * It is the selector list that the compiler builds the dispatcher with. The
 * `abi` differs from it for Solidity libraries: library selectors use Solidity
 * type names (`add(L.S)`, `set(L.S storage,uint256)`), and the `abi` leaves out
 * library functions that change state or take storage parameters.
 * See https://docs.soliditylang.org/en/latest/contracts/libraries.html#function-signatures-and-selectors-in-libraries
 *
 * Events and errors always come from the `abi`, because they always use ABI types.
 * Without `methodIdentifiers`, functions also come from the `abi`.
 */
export function extractSignatures(
  abi: JsonFragment[],
  methodIdentifiers?: Record<string, string>,
): SignatureData[] {
  if (!methodIdentifiers) {
    return extractSignaturesFromAbi(abi);
  }

  const signatures: SignatureData[] = [];
  for (const [signature, selector] of Object.entries(methodIdentifiers)) {
    const signatureHash32 = keccak256str(signature);
    // The selector must be the first 4 bytes of the hash of the signature text
    if (
      signatureHash32.slice(2, 10) !== selector.toLowerCase().replace(/^0x/, "")
    ) {
      continue;
    }
    signatures.push({
      signature,
      signatureHash32,
      signatureType: SignatureType.Function,
    });
  }

  for (const signatureData of extractSignaturesFromAbi(abi)) {
    if (signatureData.signatureType !== SignatureType.Function) {
      signatures.push(signatureData);
    }
  }

  return signatures;
}

function getSignatureData(fragment: Fragment): SignatureData {
  const signature = fragment.format("sighash");
  return {
    signature,
    signatureHash32: keccak256str(signature),
    signatureType: fragment.type as SignatureType,
  };
}
