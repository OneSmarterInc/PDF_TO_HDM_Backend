ALTER TABLE documents ALTER COLUMN expires_at DROP NOT NULL;
UPDATE documents SET expires_at = NULL WHERE expires_at IS NOT NULL;
DROP INDEX documents_expiry;
