-- One row per occurrence. Keep repeated ICNs, even on the same page.
CREATE TABLE document_icns (
 document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL REFERENCES users(id),
 page_number integer NOT NULL,
 icn text NOT NULL,
 confirmed boolean NOT NULL
);
CREATE INDEX document_icns_lookup ON document_icns(owner_id,icn,document_id);
CREATE INDEX document_icns_document ON document_icns(document_id);

CREATE FUNCTION extracted_icns(payload jsonb)
RETURNS TABLE(page_number integer, icn text, confirmed boolean)
LANGUAGE sql IMMUTABLE AS $$
 SELECT (p->>'number')::integer, normalized,
        COALESCE(has_value AND (f#>>'{verification,status}'='passed' OR f->>'reviewed'='true'),false)
 FROM jsonb_array_elements(payload->'pages') p
 CROSS JOIN LATERAL jsonb_array_elements(p->'fields') f
 CROSS JOIN LATERAL (SELECT nullif(btrim(f->>'value'),'') IS NOT NULL AS has_value) v
 CROSS JOIN LATERAL (SELECT upper(regexp_replace(regexp_replace(
   CASE WHEN has_value THEN f->>'value'
        WHEN f->>'reviewed' IS DISTINCT FROM 'true' AND f->>'blankConfirmed' IS DISTINCT FROM 'true'
        THEN f->>'rawValue' END,
   '^[[:space:]]*ICN[[:space:]#:]*','','i'),'[[:space:]]','','g')) AS normalized) n
 WHERE f->>'label' IN ('Claim reference number','ICN')
   AND normalized ~ '^[A-Z0-9-]{5,30}$' AND normalized ~ '[0-9]'
   AND p->>'number' ~ '^[0-9]{1,4}$'
$$;

CREATE FUNCTION refresh_document_icns() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.status='complete' THEN
  DELETE FROM document_icns WHERE document_id=NEW.id;
 END IF;
 IF NEW.status='complete' THEN
  INSERT INTO document_icns SELECT NEW.id,NEW.owner_id,i.* FROM extracted_icns(NEW.result) i;
 END IF;
 RETURN NEW;
END
$$;
CREATE TRIGGER document_icn_insert AFTER INSERT ON documents
 FOR EACH ROW WHEN (NEW.status='complete') EXECUTE FUNCTION refresh_document_icns();
CREATE TRIGGER document_icn_update AFTER UPDATE OF result,status,owner_id ON documents
 FOR EACH ROW WHEN (OLD.status='complete' OR NEW.status='complete') EXECUTE FUNCTION refresh_document_icns();

INSERT INTO document_icns
 SELECT d.id,d.owner_id,i.* FROM documents d CROSS JOIN LATERAL extracted_icns(d.result) i
 WHERE d.status='complete';
