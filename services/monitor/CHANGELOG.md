# Changelog for `sourcify-monitor`

All notable changes to this project will be documented in this file.

## sourcify-monitor@1.6.10 - 2026-12-17

- chore(monitor): remove dead RPCs, Scroll and Arbitrum Nova from the chain list (#3114)
- fix(monitor): skip traces of empty blocks, retry a failed chain start, log RPC URLs (#3115)
- Update dependencies

## sourcify-monitor@1.6.9 - 2026-12-03

- Update dependencies

## sourcify-monitor@1.6.8 - 2026-11-30

- Update dependencies

## sourcify-monitor@1.6.7 - 2026-11-17

- Update dependencies

## sourcify-monitor@1.6.6 - 2026-11-03

- chore: bump Node to 22.23.4 for Brotli RCE CVE-2026-111497 (Node2Shell) (#3040)
- chore(monitor): remove Scroll Sepolia (534351) (#3047)
- Update dependencies

## sourcify-monitor@1.6.5 - 2026-10-21

- fix(monitor): send each new contract to the server only once (#3027)

## sourcify-monitor@1.6.4 - 2026-10-05

- fix: replace retired ipfs.io gateway defaults (#2985)
- Update dependencies

## sourcify-monitor@1.6.3 - 2026-09-22

- test: remove the live ipfs.io dependency from monitor and server tests (#2967)

## sourcify-monitor@1.6.2 - 2026-09-01

- Update dependencies

## sourcify-monitor@1.6.1 - 2026-08-20

- update dependencies
- security: pin CI images and actions by digest (#2915)

## sourcify-monitor@1.6.0 - 2026-07-06

- feat(monitor): submit contracts via Sourcify API v2 (#2840)
- chore(monitor): add drpc RPC before quicknode for high-traffic chains (#2846)

## sourcify-monitor@1.5.8 - 2026-06-16

- Update dependencies

## sourcify-monitor@1.5.7 - 2026-05-27

- Update dependencies

## sourcify-monitor@1.5.6 - 2026-05-21

- fix(server): throw on chains with no usable RPCs, add DRPC_API_KEY
  #2782
- Use @ethereum-sourcify/test-helpers
- Update dependencies

## sourcify-monitor@1.5.5 - 2026-05-06

- update dependencies

## sourcify-monitor@1.5.4 - 2026-04-14

- update dependencies and docker base image

## sourcify-monitor@1.5.3 - 2026-03-30

- Format changelog

## sourcify-monitor@1.5.2 - 2026-03-17

- update dependencies

## sourcify-monitor@1.5.1 - 2026-03-02

- update dependencies

## sourcify-monitor@1.5.0 - 2026-01-20

- Support factory contracts in Monitor (#2585)
- Reduce Monitor RPC costs (#2609)
- Update dependencies

## sourcify-monitor@1.4.0 - 2026-01-07

- Implement similarity verification in Monitor (#2539)

## sourcify-monitor@1.3.26 - 2025-12-15

- Update dependencies

## sourcify-monitor@1.3.25 - 2025-11-19

- update dependencies
- Turn @typescript-eslint/consistent-type-imports rule on (#2496)

## sourcify-monitor@1.3.24 - 2025-11-04

- update dependencies

## sourcify-monitor@1.3.23 - 2025-10-30

- Fix blocked rpcs after querying unpublished blocks (#2473)
- Disable Holesky Testnet because of deprecation (#2477)

## sourcify-monitor@1.3.22 - 2025-10-28

- update dependencies

## sourcify-monitor@1.3.21 - 2025-10-16

- Use updated SourcifyChain() interface
- Remove Celo testnets from monitored chains
- Update dependencies

## sourcify-monitor@1.3.20 - 2025-09-18

- Replace Blast API with Alchemy, add Celo Sepolia (#2372)
- Update Docker image references to argotorg in README and docker-compose files (#2332)

## sourcify-monitor@1.3.19 - 2025-08-25

- Update dependencies

## sourcify-monitor@1.3.18 - 2025-08-12

- Update Dockerfiles from Bullseye to Bookworm for Vyper compiler compatibility (#2289)

## sourcify-monitor@1.3.17 - 2025-08-11

- update dependencies

## sourcify-monitor@1.3.16 - 2025-08-04

- update dependencies

## sourcify-monitor@1.3.15 - 2025-07-09

- update dependencies

## sourcify-monitor@1.3.14 - 2025-06-18

- Update packages

## sourcify-monitor@1.3.13 - 2025-05-20

- update dependencies

## sourcify-monitor@1.3.12 - 2025-05-12

- Update dependencies

## sourcify-monitor@1.3.11 - 2025-05-06

- update dependencies

## sourcify-monitor@1.3.10 - 2025-04-30

- Add Ethereum Testnet Hoodi (560048) to monitored chains
- Update dependencies

## sourcify-monitor@1.3.9 - 2025-04-09

- Update dependencies
- Use the new `FetchRequestRPC`

## sourcify-monitor@1.3.8 - 2025-03-19

- Update dependencies

## sourcify-monitor@1.3.7 - 2025-02-18

- Add Zircuit mainnet (48900) to monitored chains

## sourcify-monitor@1.3.6 - 2025-02-06

- update dependencies

## sourcify-monitor@1.3.5 - 2025-01-08

- Update dependencies

## sourcify-monitor@1.3.4 - 2024-12-11

- Update dependencies

## sourcify-monitor@1.3.3 - 2024-10-29

- Update monitor RPCs to public ones
- Update packages

## sourcify-monitor@1.3.2 - 2024-10-14

- Update monitor RPCs
- Update packages
- Don't throw when unable to submit contracts to Sourcify servers

## sourcify-monitor@1.3.1 - 2024-09-17

- Allow generic ApiKeys for chains in chains.json
- Log blockIntervals every min regularly
- Update logging
- Add tests for parsing authenticated RPCs
- Update dependencies

## sourcify-monitor@1.3.0 - 2024-08-29

- Added retry mechanism when sending contracts to the Sourcify server.
- Added custom headers for the IPFS gateway
- Change chains that are being monitored by default
- Update packages

## sourcify-monitor@1.2.0 - 2024-07-25

- Update dependencies
- Refactor tests and use TS

## sourcify-monitor@1.1.14 - 2024-05-14

- bump version

## sourcify-monitor@1.1.13 - 2024-04-23

- Make package private

## sourcify-monitor@1.1.12 - 2024-04-04

- Update dependencies

## sourcify-monitor@1.1.11 - 2024-03-28

- Improved logging:
  - Log nicely formatted line logs in development and JSON logs in production
  - Added `NODE_LOG_LEVEL` env variable
  - Enable dynamic log level chaning through a simple web server. Just send:
  ```bash
  curl -X POST -H "Content-Type: application/json" -d '{"level": "debug"}' http://localhost:3333
  ```

## sourcify-monitor@1.1.10 - 2024-03-14

- Rename chains.json to monitorChains.json

## sourcify-monitor@1.1.9 - 2024-02-26

- Make monitor Dockerfiles similar to server

## sourcify-monitor@1.1.8 - 2024-02-22

- Remove ethpandaops RPCs for Sepolia and Goerli temporarily.

## sourcify-monitor@1.1.7 - 2024-01-03

- Point dotenv to the correct file

## sourcify-monitor@1.1.6 - 2023-12-19

- Remove `version.ts` as this was causing a versioning loop.

## sourcify-monitor@1.1.5 - 2023-12-19

- Update monitor docker to use multi-stage builds and use bullseye-slim
- Fix notifying subscribers without trying next gateways in DecentralizedStorageFetcher
- Update README
- Remove localhosts from default chains
- Remove Typescript from dependencies and move to the project root

## sourcify-monitor@1.1.4 - 2023-11-23

- Update lib-sourcify

## sourcify-monitor@1.1.3 - 2023-11-03

- Monitor tests in js
- Fix `authenticateRpcs``

## sourcify-monitor@1.1.2 - 2023-10-23

- Handles Alchemy API keys for Optimism and Arbitrum

## sourcify-monitor@1.1.1 - 2023-10-19

- Bump to sync the tags on master

## sourcify-monitor@1.1.0 - 2023-10-18

- Add tests to sourcify-monitor
- Enable passing parameters other than `lastBlock` to each `ChainMonitor`

## sourcify-monitor@1.0.0 - 2023-10-09

No changes this release. This marks the start of the changelog for this module.

This was a total rewrite of the sourcify-monitor as a completely isolated module from the sourcify-server. Previously it was sharing the verification logic as well as the filesystem. The new sourcify-monitor will detect contract creations and send them to an existing sourcify server in HTTP requests. See the [README](./README.md) for more information.

## Older releases

Previously, the releases were not done one separate modules of Sourcify but for the repository as a whole.
You can find the changelog for those releases in [older releases](https://github.com/argotorg/sourcify/releases) for this repository.
