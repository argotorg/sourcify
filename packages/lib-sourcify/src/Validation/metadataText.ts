import { id as keccak256str } from 'ethers';
import semver from 'semver';
import { isSolarVersion } from '@ethereum-sourcify/compilers-types';
import type { MetadataSourceMap } from '@ethereum-sourcify/compilers-types';
import type { PathContent } from './ValidationTypes';
import { ipfsHash } from './hashFunctions/ipfsHash';
import { swarmBzzr0Hash, swarmBzzr1Hash } from './hashFunctions/swarmHash';

/**
 * Escapes characters in a JSON text as solc does in the metadata.
 *
 * - solc 0.4.24 and later write non-ASCII characters as \uXXXX escapes with
 *   lowercase hex, one escape per UTF-16 code unit (an emoji becomes a
 *   surrogate pair).
 * - solc 0.8.26 and later (nlohmann::json) also escape DEL (U+007F).
 * - Earlier solc versions and Solar write the raw characters, as
 *   JSON.stringify does.
 *
 * Only for text from JSON.stringify: the compiler's own text needs no change.
 */
export function escapeJsonAsCompiler(
  jsonText: string,
  compilerVersion: string,
): string {
  const version = semver.coerce(compilerVersion);
  if (
    isSolarVersion(compilerVersion) ||
    !version ||
    semver.lt(version, '0.4.24')
  ) {
    return jsonText;
  }
  const pattern = semver.gte(version, '0.8.26')
    ? /[\u007f-\uffff]/g
    : /[\u0080-\uffff]/g;
  return jsonText.replace(
    pattern,
    (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/** Writes a string as a JSON string value, as solc writes it in the metadata. */
export function toCompilerJsonString(
  value: string,
  compilerVersion: string,
): string {
  return escapeJsonAsCompiler(JSON.stringify(value), compilerVersion);
}

// The values that replaceSourceValuesInMetadataText can replace: a keccak256,
// a source URL, or a "content" JSON string (written as an unrolled loop, so
// that long strings need no backtracking). A match that is not one of the
// values to replace, e.g. a URL inside a NatSpec text, stays unchanged.
const SOURCE_VALUE_PATTERN =
  /"keccak256":"0x[0-9a-fA-F]*"|"(?:dweb:\/ipfs\/|bzz-raw:\/\/|bzzr:\/\/)[^"]*"|"content":"[^"\\]*(?:\\.[^"\\]*)*"/g;

/**
 * Makes the metadata text for a variation of the sources. It replaces only the
 * values that depend on a source's content (keccak256, the dweb:/ipfs/,
 * bzz-raw:// and bzzr:// URLs, and the literal content) and keeps every other byte of the
 * given text. So the escapes and the key order stay as the compiler wrote them.
 *
 * @param metadataText the metadata text, ideally the compiler's own text
 * @param metadataSources `sources` of the metadata that `metadataText` holds
 * @param variedSources the new content of each source
 * @param toJsonString writes a string as it is written in `metadataText`
 * @returns the new text, or undefined if a value to replace is not in the
 * text or a URL has an unknown form
 */
export function replaceSourceValuesInMetadataText(
  metadataText: string,
  metadataSources: MetadataSourceMap,
  variedSources: PathContent[],
  toJsonString: (value: string) => string,
): string | undefined {
  const replacements = new Map<string, string>();
  const add = (from: string, to: string): boolean => {
    const existing = replacements.get(from);
    if (existing !== undefined && existing !== to) {
      return false;
    }
    replacements.set(from, to);
    return true;
  };

  for (const { path, content } of variedSources) {
    const source = metadataSources[path];
    if (!source) {
      continue;
    }
    if (
      !add(
        `"keccak256":"${source.keccak256}"`,
        `"keccak256":"${keccak256str(content)}"`,
      )
    ) {
      return undefined;
    }
    for (const url of source.urls ?? []) {
      let newUrl: string;
      if (url.startsWith('dweb:/ipfs/')) {
        newUrl = `dweb:/ipfs/${ipfsHash(content)}`;
      } else if (url.startsWith('bzz-raw://')) {
        // solc always uses the bzzr1 hash for the bzz-raw URL
        // https://github.com/argotorg/solidity/blob/eb2f874eac0aa871236bf5ff04b7937c49809c33/libsolidity/interface/CompilerStack.cpp#L1549
        newUrl = `bzz-raw://${swarmBzzr1Hash(content)}`;
      } else if (url.startsWith('bzzr://')) {
        // solc <= 0.5.10 writes the bzzr0 hash, without 0x
        newUrl = `bzzr://${swarmBzzr0Hash(content).slice(2)}`;
      } else {
        return undefined;
      }
      if (!add(`"${url}"`, `"${newUrl}"`)) {
        return undefined;
      }
    }
    if (source.content !== undefined) {
      if (
        !add(
          `"content":${toJsonString(source.content)}`,
          `"content":${toJsonString(content)}`,
        )
      ) {
        return undefined;
      }
    }
  }

  // One pass over the text: a replaced value is never searched again, so a
  // new value that equals another file's old value stays as it is. And the
  // text is read once, also when it holds the content of many sources.
  const seen = new Set<string>();
  const text = metadataText.replace(SOURCE_VALUE_PATTERN, (match) => {
    const to = replacements.get(match);
    if (to === undefined) {
      return match;
    }
    seen.add(match);
    return to;
  });
  return seen.size === replacements.size ? text : undefined;
}
