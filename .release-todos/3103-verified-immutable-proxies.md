## before

- Run `npm run migrate:up` on the staging database
- Run `npm run migrate:up` on the production database. It adds the table `verified_immutable_proxies` and changes `sourcify_matches`: the two constraint validations and the concurrent index build each scan `sourcify_matches` once. Apply it before the deploy, because the new server reads the new table in every contract lookup. The old server works with the new schema.
