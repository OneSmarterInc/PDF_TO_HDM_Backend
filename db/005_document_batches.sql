ALTER TABLE documents ADD COLUMN batch_id uuid;

CREATE INDEX documents_owner_batch
    ON documents (owner_id, batch_id, created_at, id)
    WHERE batch_id IS NOT NULL;
