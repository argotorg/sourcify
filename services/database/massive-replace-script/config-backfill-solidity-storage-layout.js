// The runner opens one configuration per run. A resume recomputes missing
// compilations, then seeks to the runner's saved match ID.
module.exports = function createConfig() {
  let ids;
  let next = 0;
  return {
    description: "Recover missing historical Solidity storage layouts",
    async query(pool, schema, cursor, limit) {
      // Quote the configured schema as a PostgreSQL identifier.
      const db = `"${schema.replaceAll('"', '""')}"`;
      if (!ids) {
        const result = await pool.query(`
          SELECT representative.id
          FROM ${db}.compiled_contracts cc
          CROSS JOIN LATERAL regexp_match(cc.version,
            '^v?0\\.(4|5)\\.([0-9]+)(-[^+]+)?(\\+.*)?$') AS version(parts)
          CROSS JOIN LATERAL (
            SELECT candidate.id
            FROM ${db}.verified_contracts vc
            CROSS JOIN LATERAL (
              SELECT sm.id
              FROM ${db}.sourcify_matches sm
              JOIN ${db}.contract_deployments cd ON cd.id = vc.deployment_id
              WHERE sm.verified_contract_id = vc.id
                AND NOT EXISTS (
                  SELECT FROM ${db}.contract_deployments other_cd
                  JOIN ${db}.verified_contracts other_vc ON other_vc.deployment_id = other_cd.id
                  JOIN ${db}.sourcify_matches other_sm ON other_sm.verified_contract_id = other_vc.id
                  WHERE (other_cd.chain_id, other_cd.address) = (cd.chain_id, cd.address)
                    AND other_sm.id <> sm.id
                )
              LIMIT 1
            ) candidate
            WHERE vc.compilation_id = cc.id
            -- The unique (compilation_id, deployment_id) index supplies this order.
            ORDER BY vc.deployment_id
            LIMIT 1
          ) representative
          WHERE cc.language = 'solidity'
            AND COALESCE(cc.compilation_artifacts->'storageLayout', 'null'::jsonb) = 'null'::jsonb
            AND ((parts[1] = '4' AND (parts[2]::int > 7 OR (parts[2] = '7' AND parts[3] IS NULL)))
                 OR (parts[1] = '5' AND (parts[2]::int < 13 OR (parts[2] = '13' AND parts[3] IS NOT NULL))))
          ORDER BY id
        `);
        ids = result.rows.map(({ id }) => Number(id));
      }
      while (next < ids.length && ids[next] < cursor) next++;
      const batch = ids.slice(next, next + limit);
      if (batch.length === 0) return { rows: [], rowCount: 0 };
      return pool.query(
        `SELECT sm.id AS verified_contract_id, cd.chain_id, cd.address,
                cc.version AS compiler_version, cc.fully_qualified_name,
                jsonb_build_object(
                  'language', 'Solidity', 'settings', cc.compiler_settings,
                  'sources', (SELECT jsonb_object_agg(ccs.path, jsonb_build_object('content', s.content))
                               FROM ${db}.compiled_contracts_sources ccs
                               JOIN ${db}.sources s ON s.source_hash = ccs.source_hash
                               WHERE ccs.compilation_id = cc.id)
                ) || COALESCE(cc.additional_input, '{}'::jsonb) AS std_json_input
           FROM ${db}.sourcify_matches sm
           JOIN ${db}.verified_contracts vc ON vc.id = sm.verified_contract_id
           JOIN ${db}.contract_deployments cd ON cd.id = vc.deployment_id
           JOIN ${db}.compiled_contracts cc ON cc.id = vc.compilation_id
          WHERE sm.id = ANY($1::bigint[]) ORDER BY sm.id`,
        [batch],
      );
    },
    buildRequestBody(row) {
      return {
        chainId: String(row.chain_id),
        address: `0x${row.address.toString("hex")}`,
        forceCompilation: true,
        forceRPCRequest: false,
        jsonInput: row.std_json_input,
        compilerVersion: row.compiler_version,
        compilationTarget: row.fully_qualified_name,
        customReplaceMethod: "replace-solidity-storage-layout",
      };
    },
    validateResult(result) {
      if (result.replaced !== true) {
        throw new Error(
          result.replacedReason || "Storage layout was not recovered",
        );
      }
    },
  };
};
