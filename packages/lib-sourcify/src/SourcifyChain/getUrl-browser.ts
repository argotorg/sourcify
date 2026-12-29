import type { FetchGetUrlFunc } from 'ethers';

/**
 * The browser variant of `getUrl.ts`. The `browser` field of package.json maps
 * `getUrl.js` to this file, so a browser bundle does not get the Node.js built-ins
 * (`http`, `https`, `zlib`).
 *
 * In a browser there is no function of our own: ethers reads the response with
 * `fetch`, and the browser gives the whole body at one time.
 */
export const getUrl: FetchGetUrlFunc | undefined = undefined;
