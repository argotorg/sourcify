import { id as keccak256str } from 'ethers';
import semver from 'semver';
import { getFetchableSourceUrl, performFetch } from './fetchUtils';
import { SolidityCompilation } from '../Compilation/SolidityCompilation';
import { SolarCompilation } from '../Compilation/SolarCompilation';
import { isSolarVersion } from '@ethereum-sourcify/compilers-types';
import type {
  SolidityJsonInput,
  Metadata,
  MetadataCompilerSettings,
} from '@ethereum-sourcify/compilers-types';
import type {
  ISolidityCompiler,
  StringMap,
} from '../Compilation/CompilationTypes';
import type {
  InvalidSources,
  IpfsGateway,
  MissingSources,
  PathContent,
} from './ValidationTypes';
import { ValidationError } from './ValidationTypes';
import {
  AuxdataStyle,
  decode as decodeBytecode,
} from '@ethereum-sourcify/bytecode-utils';
import { ipfsHash } from './hashFunctions/ipfsHash';
import { swarmBzzr1Hash, swarmBzzr0Hash } from './hashFunctions/swarmHash';
import {
  generateVariations,
  groupBy,
  reorderAlphabetically,
} from './variationsUtils';
import {
  escapeJsonAsCompiler,
  replaceSourceValuesInMetadataText,
  toCompilerJsonString,
} from './metadataText';
import { logDebug, logWarn } from '../logger';
import { convertLibrariesToStdJsonFormat } from '../utils/utils';

export const DEFAULT_IPFS_GATEWAY = 'https://ipfs.filebase.io/ipfs/';
// A CID has no path separator, query or fragment.
const IPFS_CID_REGEX = /^[A-Za-z0-9]{1,128}$/;
// Max time to start the fetch of a missing source, counted from the start of fetchMissing.
export const FETCH_MISSING_DEADLINE_MS = 10 * 60 * 1000;

export class SolidityMetadataContract {
  metadata: Metadata;
  /**
   * The compiler's own text of `metadata`, if known. The variation search in
   * tryToFindPerfectMetadata changes this text, because only the compiler's
   * exact bytes give the metadata hash in the bytecode.
   */
  metadataText?: string;
  name: string;
  path: string;
  providedSources: PathContent[];
  providedSourcesByHash: Map<string, PathContent>;
  foundSources: StringMap;
  missingSources: MissingSources;
  invalidSources: InvalidSources;
  unusedSourceFiles: string[];
  metadataPathToProvidedFilePath: StringMap; // maps the file path as in metadata.sources to the path of the provided by the user. E.g. metadata can have "contracts/1_Storage.sol" but the user provided "/Users/user/project/contracts/1_Storage.sol"
  compilation: SolidityCompilation | null;
  solcJsonInput: SolidityJsonInput | null;

  // Static IPFS gateway configuration
  private static ipfsGateway: IpfsGateway = {
    url: DEFAULT_IPFS_GATEWAY,
  };

  // Static method to set the IPFS gateway
  public static setGlobalIpfsGateway(gateway: IpfsGateway): void {
    SolidityMetadataContract.ipfsGateway = gateway;
  }

  public static getGlobalIpfsGateway(): IpfsGateway {
    return SolidityMetadataContract.ipfsGateway;
  }

  constructor(
    metadata: Metadata,
    providedSources: PathContent[],
    metadataText?: string,
  ) {
    this.metadata = structuredClone(metadata);
    this.metadataText = metadataText;
    // These are assigned in `assembleContract`
    this.foundSources = {};
    this.missingSources = {};
    this.invalidSources = {};
    this.unusedSourceFiles = [];
    this.metadataPathToProvidedFilePath = {};
    this.compilation = null;
    this.solcJsonInput = null;

    const compilationTargetPath = Object.keys(
      metadata.settings.compilationTarget,
    )[0];
    this.path = compilationTargetPath;
    this.name = metadata.settings.compilationTarget[compilationTargetPath];
    this.providedSources = providedSources;
    this.providedSourcesByHash = this.storeByHash(providedSources);
    this.assembleContract();
    if (this.isCompilable()) {
      this.createJsonInputFromMetadata();
    }
  }

  async createCompilation(compiler: ISolidityCompiler) {
    if (Object.keys(this.missingSources).length > 0) {
      await this.fetchMissing();
    }

    this.createJsonInputFromMetadata();

    const compilationTarget = {
      path: this.path,
      name: this.name,
    };
    // Solar metadata names the Solar build in the version, the caller passes the Solar compiler
    this.compilation = isSolarVersion(this.metadata.compiler.version)
      ? new SolarCompilation(
          compiler,
          this.metadata.compiler.version,
          this.solcJsonInput!,
          compilationTarget,
        )
      : new SolidityCompilation(
          compiler,
          this.metadata.compiler.version,
          this.solcJsonInput!,
          compilationTarget,
        );

    return this.compilation;
  }

  /**
   * Generates a map of files indexed by the keccak hash of their content.
   *
   */
  storeByHash(files: PathContent[]): Map<string, PathContent> {
    const byHash: Map<string, PathContent> = new Map();

    for (const pathContent of files) {
      const calculatedHash = keccak256str(pathContent.content);
      byHash.set(calculatedHash, pathContent);
    }

    return byHash;
  }

  generateSourceVariations() {
    for (const pathContent of this.providedSources) {
      const variations = generateVariations(pathContent);
      for (const variation of variations) {
        const calculatedHash = keccak256str(variation.content);
        this.providedSourcesByHash.set(calculatedHash, variation);
      }
    }
  }

  /**
   * Assembles the contract by checking the sources in the metadata and finding them with the hash in the sourcesByHash map.
   * First optimistically tries to find the source in the provided sources. If not all found, it will generate variations of source files and try again.
   * Marks missing sources and invalid sources.
   */
  private assembleContract() {
    for (const sourcePath in this.metadata.sources) {
      const sourceInfoFromMetadata = this.metadata.sources[sourcePath];
      let file: PathContent | undefined = undefined;
      const expectedHash: string = sourceInfoFromMetadata.keccak256;
      if (sourceInfoFromMetadata.content) {
        // Source content already in metadata
        file = {
          content: sourceInfoFromMetadata.content,
          path: sourcePath,
        };
        const contentHash = keccak256str(file.content);
        if (contentHash != expectedHash) {
          this.invalidSources[sourcePath] = {
            expectedHash: expectedHash,
            calculatedHash: contentHash,
            msg: `The keccak256 given in the metadata and the calculated keccak256 of the source content in metadata don't match`,
          };
          continue;
        }
      } else {
        // Get source from input files by hash
        const pathContent = this.providedSourcesByHash.get(expectedHash);
        if (pathContent) {
          file = pathContent;
          this.metadataPathToProvidedFilePath[sourcePath] = pathContent.path;
        } // else: no file has the hash that was searched for
      }

      if (file && file.content) {
        this.foundSources[sourcePath] = file.content;
      } else {
        this.missingSources[sourcePath] = {
          keccak256: expectedHash,
          urls: sourceInfoFromMetadata.urls!,
        };
      }
    }

    // If there are still missing sources, generate variations of the provided sources and try again. We optimistically tried to find the source in the provided sources first.
    if (Object.keys(this.missingSources).length > 0) {
      this.generateSourceVariations();
      for (const missingSource in this.missingSources) {
        const missingKeccak = this.missingSources[missingSource].keccak256;
        const pathContent = this.providedSourcesByHash.get(missingKeccak);
        if (pathContent) {
          this.foundSources[missingSource] = pathContent.content;
          this.metadataPathToProvidedFilePath[missingSource] = pathContent.path;
          delete this.missingSources[missingSource];
        }
      }
    }

    // Finally, extract unused source files
    const usedFilePaths = Object.values(this.metadataPathToProvidedFilePath);
    const usedFilesSet = new Set(usedFilePaths);
    this.unusedSourceFiles = this.providedSources
      .map((pc) => pc.path)
      .filter((file) => !usedFilesSet.has(file));
  }

  /**
   * Asynchronously attempts to fetch the missing sources of this contract. An error is thrown in case of a failure.
   */
  async fetchMissing(): Promise<void> {
    const IPFS_PREFIX = 'dweb:/ipfs/';
    const deadline = Date.now() + FETCH_MISSING_DEADLINE_MS;
    const isPastDeadline = () => Date.now() > deadline;

    for (const fileName in this.missingSources) {
      if (isPastDeadline()) {
        logWarn('Deadline passed, not fetching more missing sources', {
          fileName,
        });
        break;
      }
      const file = this.missingSources[fileName];
      const hash = file.keccak256;

      let retrievedContent = null;

      // Only fetch content that can be checked against a hash
      if (!hash) {
        logWarn('Not fetching a missing source without keccak256', {
          fileName,
        });
        continue;
      }

      // Sometimes file paths are github urls, try to fetch from there
      const sourceUrl = getFetchableSourceUrl(fileName);
      if (sourceUrl) {
        retrievedContent = await performFetch(sourceUrl, hash, fileName);
      } else {
        for (const url of file.urls) {
          if (url.startsWith(IPFS_PREFIX)) {
            if (isPastDeadline()) {
              break;
            }
            const ipfsCID = url.slice(IPFS_PREFIX.length);
            if (!IPFS_CID_REGEX.test(ipfsCID)) {
              logWarn('Not fetching an IPFS URL with an invalid CID', {
                fileName,
                url,
              });
              continue;
            }
            const ipfsUrl = SolidityMetadataContract.ipfsGateway.url + ipfsCID;
            retrievedContent = await performFetch(
              ipfsUrl,
              hash,
              fileName,
              SolidityMetadataContract.ipfsGateway.headers,
              { trusted: true },
            );
            if (retrievedContent) {
              break;
            }
          }
        }
      }

      if (retrievedContent) {
        this.foundSources[fileName] = retrievedContent;
        delete this.missingSources[fileName];
      }
    }

    if (Object.keys(this.missingSources).length) {
      logDebug('Resource missing; unsuccessful fetching.', {
        missing: this.missingSources,
      });
      throw new ValidationError({
        code: 'missing_source',
        missingSources: Object.keys(this.missingSources),
      });
    }

    this.createJsonInputFromMetadata();
  }

  createJsonInputFromMetadata() {
    if (
      Object.keys(this.missingSources).length > 0 ||
      Object.keys(this.invalidSources).length > 0
    ) {
      logDebug(
        "Can't create JsonInput from metadata: Missing or invalid sources in metadata.",
        {
          missing: this.missingSources,
          invalid: this.invalidSources,
        },
      );
      throw new ValidationError({
        code: 'missing_or_invalid_source',
        missingSources: Object.keys(this.missingSources),
        invalidSources: Object.keys(this.invalidSources),
      });
    }

    this.solcJsonInput = {} as SolidityJsonInput;
    // Clone the settings object to avoid mutating the original metadata
    const settings = JSON.parse(
      JSON.stringify(this.metadata.settings),
    ) as MetadataCompilerSettings;

    // Remove libraries and compilationTarget before assigning
    const {
      libraries: metadataLibraries,
      compilationTarget,
      ...settingsWithoutLibraries
    } = settings;
    this.solcJsonInput.settings = {
      ...settingsWithoutLibraries,
      outputSelection: {}, // Output selection can be set to empty object because it's overwritten by SolidityCompilation
    };

    if (!compilationTarget || Object.keys(compilationTarget).length != 1) {
      logDebug(
        `Can't create JsonInput from metadata: Invalid compilationTarget in metadata`,
        {
          compilationTargets: Object.keys(
            this.metadata.settings.compilationTarget,
          ),
        },
      );
      throw new ValidationError({
        code: 'invalid_compilation_target',
        compilationTargets: Object.keys(
          this.metadata.settings.compilationTarget,
        ),
      });
    }

    this.handleInlinerBug();

    this.solcJsonInput.sources = {};
    for (const source in this.metadata.sources) {
      this.solcJsonInput.sources[source] = {
        content: this.foundSources[source],
      };
    }

    this.solcJsonInput.language = this.metadata.language;

    const libraries = convertLibrariesToStdJsonFormat(metadataLibraries);
    if (libraries) {
      this.solcJsonInput.settings.libraries = libraries;
    }
  }

  handleInlinerBug() {
    // Check inliner bug for below versions https://github.com/argotorg/sourcify/issues/640
    const affectedVersions = ['0.8.2', '0.8.3', '0.8.4'];
    // Normalize the version e.g. 0.8.2+commit.6615895f -> 0.8.2
    const coercedVersion = semver.coerce(
      this.metadata.compiler.version,
    )?.version;

    const isAffected = affectedVersions.some((version) =>
      semver.eq(version, coercedVersion || ''),
    );
    if (isAffected) {
      if (this.solcJsonInput?.settings?.optimizer?.details?.inliner) {
        delete this.solcJsonInput.settings.optimizer.details.inliner;
      }
    }
  }

  isCompilable() {
    return (
      Object.keys(this.missingSources).length === 0 &&
      Object.keys(this.invalidSources).length === 0
    );
  }

  /**
   * Function to try to generate variations of the metadata of the contract such that it will match to the hash in the onchain bytecode.
   * Generates variations of the given source files and replaces the hashes in the metadata text with the hashes of the variations.
   * It changes only these values in the compiler's own text (this.metadataText), so the escapes and the key order stay as the compiler wrote them.
   * If found, replaces this.metadata, this.metadataText and this.foundSources with the found variation.
   * Useful for finding perfect matches for known types of variations such as different line endings.
   *
   * @param runtimeBytecode
   * @returns true if perfect metadata is found, false otherwise
   */
  async tryToFindPerfectMetadata(runtimeBytecode: string): Promise<boolean> {
    let decodedAuxdata;
    try {
      decodedAuxdata = decodeBytecode(runtimeBytecode, AuxdataStyle.SOLIDITY);
    } catch (err) {
      // There is no auxdata at all in this contract
      return false;
    }

    const pathContent: PathContent[] = Object.keys(this.foundSources).map(
      (path) => {
        return {
          path,
          content: this.foundSources[path] || '',
        };
      },
    );

    /*
     * Group the variations of all files by variation, e.g.:
     * {
     *   "1.1": [{ path: "A.sol", content, variation: "1.1" }, { path: "B.sol", ... }],
     *   "1.2": [...],
     * }
     * Each group has every file, also when two files have the same content.
     */
    const byVariation = groupBy(
      pathContent.flatMap((file) => generateVariations(file)),
      'variation',
    );

    // Start from the compiler's own text, because only its exact bytes give
    // the hash in the bytecode. Without that text, rebuild it as well as we
    // can: sort the keys as solc does (the user could have mixed the order,
    // see https://github.com/argotorg/sourcify/issues/978) and escape the
    // characters as solc does.
    const compilerVersion = this.metadata.compiler.version;
    const baseText =
      this.metadataText ??
      escapeJsonAsCompiler(
        JSON.stringify(reorderAlphabetically(this.metadata)),
        compilerVersion,
      );
    const toJsonString = (value: string) =>
      toCompilerJsonString(value, compilerVersion);

    // For each variation
    // 1. replace the keccak256, the URLs and the content of each source in the
    //    metadata text with the values of the variation
    // 2. take the hash of the new text
    // 3. check if it matches the hash in the bytecode
    for (const sources of Object.values(byVariation)) {
      const variationText = replaceSourceValuesInMetadataText(
        baseText,
        this.metadata.sources,
        sources,
        toJsonString,
      );
      if (variationText === undefined) {
        continue;
      }
      const matches =
        (decodedAuxdata.ipfs !== undefined &&
          decodedAuxdata.ipfs === ipfsHash(variationText)) ||
        (decodedAuxdata.bzzr1 !== undefined &&
          decodedAuxdata.bzzr1 === `0x${swarmBzzr1Hash(variationText)}`) ||
        (decodedAuxdata.bzzr0 !== undefined &&
          decodedAuxdata.bzzr0 === swarmBzzr0Hash(variationText));
      if (matches) {
        this.metadata = JSON.parse(variationText);
        if (this.metadataText !== undefined) {
          this.metadataText = variationText;
        }
        for (const source of sources) {
          this.foundSources[source.path] = source.content;
        }
        return true;
      }
    }
    return false;
  }
}
