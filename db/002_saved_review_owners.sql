CREATE TABLE saved_review_owners (
    sha256 text NOT NULL REFERENCES saved_reviews(sha256) ON DELETE CASCADE,
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (sha256, owner_id)
);
