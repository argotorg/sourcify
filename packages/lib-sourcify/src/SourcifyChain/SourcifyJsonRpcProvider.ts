import { JsonRpcProvider, makeError } from 'ethers';
import type { FetchRequest, JsonRpcPayload, JsonRpcResult } from 'ethers';
import { getUrl } from './getUrl';

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * A JsonRpcProvider that can read a large response.
 *
 * ethers decodes each response body with its own UTF-8 decoder (`toUtf8String`), which
 * makes one array entry and one string for each byte. That needs about 20 bytes of heap
 * for each byte of the body: the 32 MB traces of one block need more than 500 MB, and
 * the process stops with "JavaScript heap out of memory". This provider decodes the body
 * with the TextDecoder of the runtime. Under Node.js it also reads the body with
 * `getUrl` (see `getUrl.ts`).
 *
 * Can be removed when https://github.com/ethers-io/ethers.js/issues/5168 and
 * https://github.com/ethers-io/ethers.js/issues/5241 are fixed.
 */
export class SourcifyJsonRpcProvider extends JsonRpcProvider {
  _getConnection(): FetchRequest {
    const request = super._getConnection();
    // Undefined in a browser: there the request keeps the `fetch` function of ethers
    if (getUrl) {
      request.getUrlFunc = getUrl;
    }
    return request;
  }

  // Same as JsonRpcProvider._send of ethers 6.17.0, except for the decode of the body
  async _send(
    payload: JsonRpcPayload | Array<JsonRpcPayload>,
  ): Promise<Array<JsonRpcResult>> {
    const request = this._getConnection();
    request.body = JSON.stringify(payload);
    request.setHeader('content-type', 'application/json');
    const response = await request.send();
    response.assertOk();

    let result: JsonRpcResult | Array<JsonRpcResult>;
    try {
      result = JSON.parse(utf8Decoder.decode(response.body ?? undefined));
    } catch {
      // The same error as `FetchResponse.bodyJson` of ethers
      throw makeError(
        'response body is not valid JSON',
        'UNSUPPORTED_OPERATION',
        { operation: 'bodyJson', info: { response } },
      );
    }
    return Array.isArray(result) ? result : [result];
  }
}
