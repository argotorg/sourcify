import http from 'http';
import https from 'https';
import zlib from 'zlib';
import { assert, makeError } from 'ethers';
import type {
  FetchCancelSignal,
  FetchGetUrlFunc,
  FetchRequest,
  GetUrlResponse,
} from 'ethers';

// This file is for Node.js only. The `browser` field of package.json maps it to
// `getUrl-browser.ts`, so a browser bundle does not get the Node.js built-ins above.
// ethers does the same for its own `utils/geturl.js`.

/**
 * Sends the HTTP request of an ethers FetchRequest and reads the response body.
 *
 * It replaces the function of ethers (`createGetUrl` in `ethers/utils/geturl`), which
 * copies the whole body again for each chunk that arrives. The work grows with the
 * square of the body size: a 32 MB answer needed 12 s of CPU time in a test. This
 * function keeps the chunks and joins them one time. The rest is the same as in
 * ethers 6.17.0, except that the 'bad response data' error does not hold the
 * response object.
 *
 * Can be removed when https://github.com/ethers-io/ethers.js/issues/5241 is fixed.
 */
const nodeGetUrl: FetchGetUrlFunc = async (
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
            body = zlib.gunzipSync(body);
          }
          resolve({ statusCode, statusMessage, headers, body });
        } catch (error) {
          reject(
            makeError('bad response data', 'SERVER_ERROR', {
              request: req,
              // ethers also puts the response object here. `makeError` writes each
              // `info` value into the error message, and the response object holds
              // the request headers (the API key of a FetchRequest RPC).
              info: { error },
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

const isNodeJs =
  typeof process !== 'undefined' && process.versions?.node != null;

/**
 * The function that reads the response of an RPC request under Node.js.
 * Outside of Node.js it is undefined, and ethers uses its own function (`fetch`).
 */
export const getUrl: FetchGetUrlFunc | undefined = isNodeJs
  ? nodeGetUrl
  : undefined;
