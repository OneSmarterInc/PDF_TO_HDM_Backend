import './qa-config.cjs';
import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {createPool} from '../db/index.mjs';
import {findSavedReview} from '../ocr/review-cache.mjs';

const migrationUrl = process.env.MIGRATION_DATABASE_URL;
if (!migrationUrl) throw Error('Set the isolated QA migration credentials.');
const pool = createPool(migrationUrl);
const client = await pool.connect();
try {
  await client.query('BEGIN');
  const [owner, other] = [randomUUID(), randomUUID()];
  const hash = randomBytes(32).toString('hex');
  const review = {synthetic: true};
  for (const id of [owner, other]) {
    await client.query(
      "INSERT INTO users(id,username,full_name,role,password_hash) VALUES($1,$2,'Synthetic QA','user','!')",
      [id, 'qa_review_' + id.slice(0, 8)]
    );
  }
  await client.query('INSERT INTO saved_reviews(sha256,data) VALUES($1,$2)', [hash, review]);
  assert.equal(await findSavedReview(client, hash, owner), undefined);
  await client.query('INSERT INTO saved_review_owners(sha256,owner_id) VALUES($1,$2)', [hash, owner]);
  assert.deepEqual(await findSavedReview(client, hash, owner), review);
  assert.equal(await findSavedReview(client, hash, other), undefined);
  console.log('PASS: an unassigned review is withheld and an assigned review is visible only to its owner.');
} finally {
  await client.query('ROLLBACK');
  client.release();
  await pool.end();
}
