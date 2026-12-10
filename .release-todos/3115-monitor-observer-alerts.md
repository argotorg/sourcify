## before

- Check that sourcifyeth/sourcify-infra-observer#20 (chain monitor alerts) is deployed. It was deployed on 2026-12-09. With this release, the RPC log lines of the monitor carry a masked URL. Without #20, the "RPC down" alert of the observer counts them and opens incidents for about six chains at once.
- Merge and deploy the observer change for the `Error starting ChainMonitor` alert (follow-up PR in sourcifyeth/sourcify-infra-observer). The start retry now backs off (60 s, doubling up to 30 min), so the current rule (failures in 10 of 30 minutes) no longer fires. Until the change is deployed, a chain that fails to start raises no alert.
