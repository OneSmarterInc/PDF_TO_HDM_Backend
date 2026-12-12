import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {providerConfig, providerReader, verifyProviderKey} from './api-providers.mjs';

export function createReaderPreferences(pool, env, readerOptions = {}) {
  const secret = env.OCR_USER_API_KEY_SECRET?.trim();
  if (secret && !/^[0-9a-f]{64}$/i.test(secret)) {
    throw Error('User OCR API keys require a 32-byte hex OCR_USER_API_KEY_SECRET.');
  }
  const encryptionKey = secret ? Buffer.from(secret, 'hex') : null;
  const available = Boolean(encryptionKey);
  const pending = new Set();
  function associatedData(userId, provider) {
    return Buffer.from(JSON.stringify([userId, provider.id, provider.endpoint.href, provider.model]));
  }
  function encrypt(userId, apiKey, provider) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
    cipher.setAAD(associatedData(userId, provider));
    const ciphertext = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  }
  function decrypt(userId, row) {
    const provider = providerConfig(row?.provider, env);
    if (!available || !provider || !row?.encrypted_key) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey, row.encrypted_key.subarray(0,12));
      decipher.setAAD(associatedData(userId,provider));
      decipher.setAuthTag(row.encrypted_key.subarray(12,28));
      return Buffer.concat([decipher.update(row.encrypted_key.subarray(28)),decipher.final()]).toString('utf8');
    } catch {return null;}
  }
  async function lookup(userId) {
    if (!available) return undefined;
    const {rows} = await pool.query('SELECT enabled, encrypted_key, provider FROM user_ocr_preferences WHERE user_id=$1',[userId]);
    return rows[0];
  }
  function publicSettings(userId,row) {
    const usable = Boolean(decrypt(userId,row));
    return {available,provider:row?.provider||null,hasKey:Boolean(row),needsReplacement:Boolean(row&&!usable),enabled:Boolean(row?.enabled),
      canProcess:!row?.enabled || usable,
      defaultReader:'Tesseract + RapidOCR', required:false, mode:row?.enabled?'three-reader':'two-reader'};
  }
  return {
    async get(userId) {return publicSettings(userId,await lookup(userId));},
    async update(userId, {enabled,apiKey,provider:providerId}) {
      if (!available || pending.has(userId)) return null;
      pending.add(userId);
      try {
        if (!enabled && apiKey === undefined) {
          const {rows} = await pool.query('UPDATE user_ocr_preferences SET enabled=false WHERE user_id=$1 RETURNING encrypted_key, provider',[userId]);
          return publicSettings(userId,rows[0]);
        }
        const row = await lookup(userId);
        const provider = providerConfig(providerId || row?.provider,env);
        const key = apiKey || (provider?.id === row?.provider ? decrypt(userId,row) : null);
        if (!available || !provider || !key) return null;
        let failure;
        if (!await verifyProviderKey(provider,key,readerOptions.fetchImpl,error=>{failure=error;})) throw failure;
        const encryptedKey = encrypt(userId,key,provider);
        await pool.query(`INSERT INTO user_ocr_preferences (user_id,enabled,encrypted_key,provider) VALUES ($1,$2,$3,$4)
          ON CONFLICT (user_id) DO UPDATE SET enabled=EXCLUDED.enabled,encrypted_key=EXCLUDED.encrypted_key,provider=EXCLUDED.provider`,
        [userId,enabled,encryptedKey,provider.id]);
        return publicSettings(userId,{enabled,encrypted_key:encryptedKey,provider:provider.id});
      } finally {pending.delete(userId);}
    },
    async remove(userId) {
      if (pending.has(userId)) throw Error('Connection check in progress');
      if (available) await pool.query('DELETE FROM user_ocr_preferences WHERE user_id=$1',[userId]);
      return publicSettings(userId);
    },
    async manualReaderFor(userId) {
      const row=await lookup(userId),key=decrypt(userId,row);
      return key ? providerReader(providerConfig(row.provider,env),key,readerOptions) : null;
    },
    async readerFor(userId,limits) {
      const row = await lookup(userId);
      const apiKey = row?.enabled ? decrypt(userId,row) : null;
      if(row?.enabled&&!apiKey)throw Object.assign(new Error('Reconnect your API key or switch off API processing.'),{code:'ocr_provider_required'});
      return apiKey ? providerReader(providerConfig(row.provider,env),apiKey,
        {...readerOptions,...(limits?{limit:limits[row.provider]}:{})})
        : null;
    },
  };
}
