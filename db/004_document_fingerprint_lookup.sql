CREATE INDEX documents_owner_fingerprint
    ON documents (owner_id, sha256, created_at DESC, id DESC);
