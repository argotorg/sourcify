import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import chai from 'chai';
import sinon from 'sinon';
import http from 'http';
import type { AddressInfo } from 'net';
import { gzipSync } from 'zlib';
import fs from 'fs';
import path from 'path';
import { FetchRequest, FetchResponse, JsonRpcProvider, Network } from 'ethers';
import { SourcifyChain } from '../src';
import { SourcifyJsonRpcProvider } from '../src/SourcifyChain/SourcifyJsonRpcProvider';
import * as getUrlModule from '../src/SourcifyChain/getUrl';
import * as getUrlBrowserModule from '../src/SourcifyChain/getUrl-browser';
import { isAuthFailure } from '../src/SourcifyChain/rpcErrors';

chai.use(chaiAsPromised);

type RpcRequest = { id: number; method: string; params: unknown[] };
type Handler = (
  rpcRequest: RpcRequest,
  res: http.ServerResponse,
  req: http.IncomingMessage,
) => void;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends the body in pieces of `size` bytes, each in its own TCP packet. */
async function writeInPieces(
  res: http.ServerResponse,
  body: Buffer,
  size: number,
) {
  res.socket?.setNoDelay(true);
  for (let i = 0; i < body.length; i += size) {
    res.write(body.subarray(i, i + size));
    await wait(1);
  }
  res.end();
}

describe('SourcifyJsonRpcProvider', () => {
  let sandbox: sinon.SinonSandbox;
  let server: http.Server;
  let url: string;
  let handler: Handler;
  const network = new Network('TestChain', 1);
  const providers: JsonRpcProvider[] = [];

  const createProvider = () => {
    const provider = new SourcifyJsonRpcProvider(url, network, {
      staticNetwork: network,
    });
    providers.push(provider);
    return provider;
  };

  const rpcResult = (id: number, result: unknown) =>
    Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result }), 'utf8');

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        handler(JSON.parse(Buffer.concat(chunks).toString('utf8')), res, req);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    sandbox.restore();
    providers.splice(0).forEach((provider) => provider.destroy());
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('should return the result of a response that arrives in many chunks', async () => {
    // Characters of 2, 3 and 4 bytes: the pieces of 5 bytes cut some of them in two
    const result = { text: 'aä✓😀'.repeat(20), list: [1, 2, 3] };
    let pieces = 0;
    handler = ({ id }, res) => {
      const body = rpcResult(id, result);
      pieces = Math.ceil(body.length / 5);
      res.writeHead(200, { 'content-type': 'application/json' });
      writeInPieces(res, body, 5);
    };

    expect(await createProvider().send('test_method', [])).to.deep.equal(
      result,
    );
    expect(pieces).to.be.greaterThan(40);
  });

  it('should send the method, the params and the content type', async () => {
    let received: RpcRequest | undefined;
    let contentType: string | undefined;
    handler = (rpcRequest, res, req) => {
      received = rpcRequest;
      contentType = req.headers['content-type'];
      res.end(rpcResult(rpcRequest.id, '0x1'));
    };

    expect(await createProvider().send('trace_block', ['0x3039'])).to.equal(
      '0x1',
    );
    expect(received?.method).to.equal('trace_block');
    expect(received?.params).to.deep.equal(['0x3039']);
    expect(contentType).to.equal('application/json');
  });

  it('should not use the UTF-8 decoder of ethers', async () => {
    handler = ({ id }, res) => res.end(rpcResult(id, '0x1'));
    // `bodyJson` of ethers reads `bodyText`, which makes one array entry for each byte
    sandbox.stub(FetchResponse.prototype, 'bodyText').get(() => {
      throw new Error('the UTF-8 decoder of ethers was used');
    });

    const ethersProvider = new JsonRpcProvider(url, network, {
      staticNetwork: network,
    });
    providers.push(ethersProvider);
    await expect(ethersProvider.send('test_method', [])).to.be.rejected;

    expect(await createProvider().send('test_method', [])).to.equal('0x1');
  });

  it('should read the body with its own getUrl function under Node.js', () => {
    expect(getUrlModule.getUrl).to.be.a('function');
    expect(createProvider()._getConnection().getUrlFunc).to.equal(
      getUrlModule.getUrl,
    );
  });

  describe('in a browser', () => {
    it('should keep the getUrl function of ethers', async () => {
      // A browser bundle gets `getUrl-browser.ts` in the place of `getUrl.ts`
      expect(getUrlBrowserModule.getUrl).to.equal(undefined);
      sandbox.stub(getUrlModule, 'getUrl').value(getUrlBrowserModule.getUrl);
      handler = ({ id }, res) => res.end(rpcResult(id, { text: 'ä✓😀' }));
      const provider = createProvider();

      expect(provider._getConnection().getUrlFunc).to.equal(
        new FetchRequest(url).getUrlFunc,
      );
      expect(await provider.send('test_method', [])).to.deep.equal({
        text: 'ä✓😀',
      });
    });

    it('should map getUrl to its browser variant in package.json', () => {
      const root = path.join(__dirname, '..');
      const { browser } = JSON.parse(
        fs.readFileSync(path.join(root, 'package.json'), 'utf8'),
      );
      const toSource = (file: string, build: string) =>
        path
          .join(root, file.replace(`./build/${build}/`, 'src/'))
          .replace(/\.js$/, '.ts');

      // One entry for each build, because the paths are those of the built files
      expect(browser).to.have.all.keys(
        './build/main/SourcifyChain/getUrl.js',
        './build/module/SourcifyChain/getUrl.js',
      );
      for (const build of ['main', 'module']) {
        const from = `./build/${build}/SourcifyChain/getUrl.js`;
        expect(browser[from]).to.equal(
          `./build/${build}/SourcifyChain/getUrl-browser.js`,
        );
        expect(toSource(from, build)).to.equal(
          require.resolve('../src/SourcifyChain/getUrl'),
        );
        expect(toSource(browser[from], build)).to.equal(
          require.resolve('../src/SourcifyChain/getUrl-browser'),
        );
      }
    });

    it('should not import a Node.js built-in outside of getUrl.ts', () => {
      // A named import from a Node.js built-in stops a browser build (Vite, Rollup)
      const dir = path.join(__dirname, '..', 'src', 'SourcifyChain');
      const builtins = /from '(node:)?(http|https|zlib|net|tls|fs|stream)'/;
      const files = fs
        .readdirSync(dir)
        .filter((file) => file.endsWith('.ts') && file !== 'getUrl.ts');

      expect(files).to.include('getUrl-browser.ts');
      for (const file of files) {
        expect(fs.readFileSync(path.join(dir, file), 'utf8')).to.not.match(
          builtins,
          file,
        );
      }
    });
  });

  it('should read a gzip response', async () => {
    handler = ({ id }, res) => {
      res.writeHead(200, { 'content-encoding': 'gzip' });
      res.end(gzipSync(rpcResult(id, { text: 'ä✓😀' })));
    };

    expect(await createProvider().send('test_method', [])).to.deep.equal({
      text: 'ä✓😀',
    });
  });

  it('should not put the request headers into the error of a bad gzip response', async () => {
    handler = (_rpcRequest, res) => {
      res.writeHead(200, { 'content-encoding': 'gzip' });
      res.end('this is not gzip');
    };
    const request = new FetchRequest(url);
    request.setHeader('x-api-key', 'secret-header-value');
    const provider = new SourcifyJsonRpcProvider(request, network, {
      staticNetwork: network,
    });
    providers.push(provider);

    const error = await provider.send('test_method', []).catch((e) => e);
    expect(error.code).to.equal('SERVER_ERROR');
    expect(error.shortMessage).to.equal('bad response data');
    expect(error.info.error.code).to.equal('Z_DATA_ERROR');
    expect(error.message).to.not.include('secret-header-value');
    expect(error.info).to.not.have.property('response');
  });

  it('should throw the JSON-RPC error of the response', async () => {
    handler = ({ id }, res) => {
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: 'the method does not exist' },
        }),
      );
    };

    const error = await createProvider()
      .send('test_method', [])
      .catch((e) => e);
    expect(error.error?.message).to.equal('the method does not exist');
  });

  it('should throw the same error as ethers if the body is not valid JSON', async () => {
    handler = (_rpcRequest, res) => res.end('<html>not JSON</html>');

    const error = await createProvider()
      .send('test_method', [])
      .catch((e) => e);
    expect(error.code).to.equal('UNSUPPORTED_OPERATION');
    expect(error.message).to.include('response body is not valid JSON');
  });

  it('should throw the same error as ethers if the body is not valid UTF-8', async () => {
    handler = ({ id }, res) => {
      const body = rpcResult(id, 'aaaa');
      // 0xff is never valid in UTF-8
      body[body.indexOf('aaaa') + 1] = 0xff;
      res.end(body);
    };

    const error = await createProvider()
      .send('test_method', [])
      .catch((e) => e);
    expect(error.code).to.equal('UNSUPPORTED_OPERATION');
    expect(error.message).to.include('response body is not valid JSON');
  });

  it('should throw a SERVER_ERROR with the HTTP status for a 401 response', async () => {
    handler = (_rpcRequest, res) => {
      res.writeHead(401);
      res.end('{"error":"invalid API key"}');
    };

    const error = await createProvider()
      .send('test_method', [])
      .catch((e) => e);
    expect(error.code).to.equal('SERVER_ERROR');
    expect(error.response?.statusCode).to.equal(401);
    expect(isAuthFailure(error)).to.equal(true);
  });

  it('should throw the error of Node.js if the connection fails', async () => {
    const provider = createProvider();
    await new Promise((resolve) => server.close(resolve));

    const error = await provider.send('test_method', []).catch((e) => e);
    expect(error.code).to.equal('ECONNREFUSED');
  });

  describe('in a SourcifyChain', () => {
    it('should be the provider of a URL RPC and of a FetchRequest RPC', () => {
      const sourcifyChain = new SourcifyChain({
        name: 'TestChain',
        chainId: 1,
        supported: true,
        rpcs: [{ rpc: url }, { rpc: { type: 'FetchRequest', url } }],
      });

      expect(sourcifyChain.rpcs).to.have.lengthOf(2);
      for (const rpc of sourcifyChain.rpcs) {
        expect(rpc.provider).to.be.instanceOf(SourcifyJsonRpcProvider);
        providers.push(rpc.provider!);
      }
    });

    it('should fetch the traces of a block and send the headers of a FetchRequest RPC', async () => {
      let apiKey: string | string[] | undefined;
      handler = ({ id, method, params }, res, req) => {
        apiKey = req.headers['x-api-key'];
        expect(method).to.equal('trace_block');
        expect(params).to.deep.equal(['0x3039']);
        const body = rpcResult(id, [
          {
            type: 'create',
            traceAddress: [0],
            transactionHash: '0xhash',
            action: { init: '0xcreationBytecode' },
            result: { address: '0xaddress', code: '0xruntimeBytecode' },
          },
        ]);
        writeInPieces(res, body, 16);
      };
      const sourcifyChain = new SourcifyChain({
        name: 'TestChain',
        chainId: 1,
        supported: true,
        rpcs: [
          {
            rpc: {
              type: 'FetchRequest',
              url,
              headers: [{ headerName: 'x-api-key', headerValue: 'secret' }],
            },
            traceSupport: 'trace_transaction',
          },
        ],
      });
      providers.push(sourcifyChain.rpcs[0].provider!);

      expect(
        await sourcifyChain.getCreatedAddressesFromBlockTraces(12345),
      ).to.deep.equal({ '0xhash': ['0xaddress'] });
      expect(apiKey).to.equal('secret');
    });
  });
});
