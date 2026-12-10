CREATE TABLE user_ocr_preferences (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    enabled boolean NOT NULL DEFAULT false,
    encrypted_key bytea NOT NULL
);
