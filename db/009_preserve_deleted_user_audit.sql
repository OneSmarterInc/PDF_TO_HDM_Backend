-- Audit entries retain their original actor UUID, username and role after deletion.
-- Updating them with ON DELETE SET NULL would violate the append-only trigger.
ALTER TABLE audit_logs DROP CONSTRAINT audit_logs_actor_id_fkey;
