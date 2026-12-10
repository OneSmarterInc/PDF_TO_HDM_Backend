ALTER TABLE user_ocr_preferences ADD COLUMN provider text;
ALTER TABLE user_ocr_preferences ADD CONSTRAINT user_ocr_provider CHECK (provider IN ('openai', 'claude', 'gemini'));
-- Existing keys were tied to a server-selected provider. Require reconnection.
UPDATE user_ocr_preferences SET enabled=false;
