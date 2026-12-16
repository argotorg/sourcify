## before

- Choose **Major** for `@ethereum-sourcify/compilers-types`: an entry of `VyperStorageLayout` can now be a nested module, and `layout.storage_layout` is optional (#2881).
- Choose **Major** for `@ethereum-sourcify/lib-sourcify`: it re-exports those types, and the exported function `supportsCreationBytecodeSourceMap` is removed in favor of `vyperVersionToSemverPrerelease` (#2881). Name both changes in the changelog.

## after

- Refresh and run the backfill of `transientStorageLayout` for old Vyper rows, on the Sourcify and the VerA production databases (#2881).
