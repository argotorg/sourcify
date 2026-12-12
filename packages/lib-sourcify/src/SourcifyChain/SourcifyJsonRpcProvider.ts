import http from 'http';
import https from 'https';
import { gunzipSync } from 'zlib';
import { JsonRpcProvider, assert, makeError } from 'ethers';
import type {
  FetchCancelSignal,
  FetchGetUrlFunc,
  FetchRequest,
  GetUrlResponse,
  JsonRpcPayload,
  JsonRpcResult,
} from 'ethers';

/**
 * Sends the HTTP request of an ethers FetchRequest and reads the response body.
 *
 * It replaces the function of ethers (`createGetUrl` in `ethers/utils/geturl`), which
 * copies the whole body again for each chunk that arrives. The work grows with the
 * square of the body size: a 32 MB answer needed 12 s of CPU time in a test. This
 * function keeps the chunks and joins them one time. The rest is the same as in
 * ethers 6.17.0.
 *
 * Can be removed when https://github.com/ethers-io/ethers.js/issues/5241 is fixed.
 */
export const getUrl: FetchGetUrlFunc = async (
  req: FetchRequest,
  signal?: FetchCancelSignal,
): Promise<GetUrlResponse> => {
  assert(
    signal == null || !signal.cancelled,
    'request cancelled before sending',
    'CANCELLED',
  );

  const protocol = req.url.split(':')[0].toLowerCase();
  assert(
    protocol === 'http' || protocol === 'https',
    `unsupported protocol ${protocol}`,
    'UNSUPPORTED_OPERATION',
    { info: { protocol }, operation: 'request' },
  );
  assert(
    protocol === 'https' || !req.credentials || req.allowInsecureAuthentication,
    'insecure authorized connections unsupported',
    'UNSUPPORTED_OPERATION',
    { operation: 'request' },
  );

  const request = (protocol === 'http' ? http : https).request(req.url, {
    method: req.method,
    headers: { ...req.headers },
  });
  request.setTimeout(req.timeout);
  if (req.body) {
    request.write(Buffer.from(req.body));
  }
  request.end();

  return new Promise((resolve, reject) => {
    if (signal) {
      signal.addListener(() => {
        request.destroy();
        reject(makeError('request cancelled', 'CANCELLED'));
      });
    }

    request.on('timeout', () => {
      reject(makeError('request timeout', 'TIMEOUT'));
    });

    request.once('response', (resp) => {
      const statusCode = resp.statusCode || 0;
      const statusMessage = resp.statusMessage || '';
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(resp.headers)) {
        headers[name] = Array.isArray(value) ? value.join(', ') : value || '';
      }

      const chunks: Buffer[] = [];
      const joinChunks = () =>
        chunks.length > 0 ? Buffer.concat(chunks) : null;

      resp.on('data', (chunk: Buffer) => {
        if (signal) {
          try {
            signal.checkSignal();
          } catch (error) {
            reject(error);
            return;
          }
        }
        chunks.push(chunk);
      });

      resp.on('end', () => {
        try {
          let body = joinChunks();
          if (headers['content-encoding'] === 'gzip' && body) {
            body = gunzipSync(body);
          }
          resolve({ statusCode, statusMessage, headers, body });
        } catch (error) {
          reject(
            makeError('bad response data', 'SERVER_ERROR', {
              request: req,
              info: { response: resp, error },
            }),
          );
        }
      });

      resp.on('error', (error) => {
        (error as any).response = {
          statusCode,
          statusMessage,
          headers,
          body: joinChunks(),
        };
        reject(error);
      });
    });

    request.on('error', (error) => {
      reject(error);
    });
  });
};

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * A JsonRpcProvider that can read a large response.
 *
 * ethers decodes each response body with its own UTF-8 decoder (`toUtf8String`), which
 * makes one array entry and one string for each byte. That needs about 20 bytes of heap
 * for each byte of the body: the 32 MB traces of one block need more than 500 MB, and
 * the process stops with "JavaScript heap out of memory". This provider decodes the body
 * with the TextDecoder of the runtime, and reads it with `getUrl` above.
 *
 * Can be removed when https://github.com/ethers-io/ethers.js/issues/5168 and
 * https://github.com/ethers-io/ethers.js/issues/5241 are fixed.
 */
export class SourcifyJsonRpcProvider extends JsonRpcProvider {
  _getConnection(): FetchRequest {
    const request = super._getConnection();
    request.getUrlFunc = getUrl;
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
