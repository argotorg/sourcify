-- migrate:up

-- Immutable proxies have no compilation, see https://github.com/argotorg/sourcify/issues/1712
CREATE TABLE verified_immutable_proxies (
    id BIGSERIAL PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT NOW(),
    deployment_id uuid NOT NULL,
    proxy_type varchar NOT NULL,
    implementation_address bytea NOT NULL,
    CONSTRAINT verified_immutable_proxies_deployment_id_key UNIQUE (deployment_id),
    CONSTRAINT verified_immutable_proxies_deployment_id_fk FOREIGN KEY (deployment_id)
        REFERENCES contract_deployments (id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

-- Metadata-only. Without DROP DEFAULT, the BIGSERIAL default fills the column of a proxy row.
ALTER TABLE sourcify_matches ALTER COLUMN verified_contract_id DROP NOT NULL;
ALTER TABLE sourcify_matches ALTER COLUMN verified_contract_id DROP DEFAULT;
ALTER TABLE sourcify_matches ADD COLUMN verified_immutable_proxy_id bigint;

-- NOT VALID and then VALIDATE, as in 20260527085037: the scan does not need the strong lock.
ALTER TABLE sourcify_matches
    ADD CONSTRAINT sourcify_matches_verified_immutable_proxy_id_fk
    FOREIGN KEY (verified_immutable_proxy_id) REFERENCES verified_immutable_proxies (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT NOT VALID;
ALTER TABLE sourcify_matches
    VALIDATE CONSTRAINT sourcify_matches_verified_immutable_proxy_id_fk;

ALTER TABLE sourcify_matches
    ADD CONSTRAINT sourcify_matches_one_target
    CHECK (num_nonnulls(verified_contract_id, verified_immutable_proxy_id) = 1) NOT VALID;
ALTER TABLE sourcify_matches
    VALIDATE CONSTRAINT sourcify_matches_one_target;

-- migrate:down

DELETE FROM sourcify_matches WHERE verified_immutable_proxy_id IS NOT NULL;
ALTER TABLE sourcify_matches DROP CONSTRAINT sourcify_matches_one_target;
ALTER TABLE sourcify_matches DROP COLUMN verified_immutable_proxy_id;
ALTER TABLE sourcify_matches
    ALTER COLUMN verified_contract_id SET DEFAULT nextval('sourcify_matches_verified_contract_id_seq'::regclass);
ALTER TABLE sourcify_matches ALTER COLUMN verified_contract_id SET NOT NULL;
DROP TABLE verified_immutable_proxies;
