-- migrate:up

-- Own transaction: the scan holds only a SHARE UPDATE EXCLUSIVE lock, so reads and writes continue (#1712).
ALTER TABLE sourcify_matches
    VALIDATE CONSTRAINT sourcify_matches_one_target;

-- migrate:down

-- Nothing to undo: the down of 20261201100000 drops the constraint.
