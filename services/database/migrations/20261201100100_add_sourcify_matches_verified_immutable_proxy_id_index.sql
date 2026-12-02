-- migrate:up transaction:false

-- One match per immutable proxy (#1712). Partial, because only proxy rows have a value.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS sourcify_matches_verified_immutable_proxy_id_idx
    ON sourcify_matches USING btree (verified_immutable_proxy_id)
    WHERE verified_immutable_proxy_id IS NOT NULL;

-- migrate:down transaction:false

DROP INDEX CONCURRENTLY IF EXISTS sourcify_matches_verified_immutable_proxy_id_idx;
