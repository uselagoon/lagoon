const crypto = require('crypto');

const PREFIX = 'enc:v1:';

const deriveKey = (secret) => crypto.createHash('sha256').update(secret).digest();

const getKey = () => {
  const secret = process.env.ENVVAR_ENCRYPTION_KEY;
  if (!secret) {
    throw new Error('ENVVAR_ENCRYPTION_KEY must be set to run the envvar encryption migration.');
  }
  return deriveKey(secret);
};

// previous keys (comma separated), rows may still use these if a rotation is incomplete
const getPreviousKeys = () =>
  (process.env.ENVVAR_ENCRYPTION_KEY_PREVIOUS || '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .map(deriveKey);

const decrypt = (value, keys) => {
  const [iv, tag, data] = value.slice(PREFIX.length).split(':');
  for (const key of keys) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
    } catch (e) {
      // try the next key
    }
  }
  throw new Error('Unable to decrypt variable, check ENVVAR_ENCRYPTION_KEY and ENVVAR_ENCRYPTION_KEY_PREVIOUS.');
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = async function(knex) {
  if (!(await knex.schema.hasColumn('env_vars', 'hidden'))) {
    await knex.schema.alterTable('env_vars', (table) => {
      table.boolean('hidden').notNullable().defaultTo(0);
    });
  }
  // encrypted values are longer than the plaintext and can exceed TEXT, so widen
  // the column even if encryption is only enabled later. down() leaves it widened
  // to avoid truncating large values.
  await knex.schema.alterTable('env_vars', (table) => {
    table.text('value', 'mediumtext').notNullable().alter();
  });
  if (!process.env.ENVVAR_ENCRYPTION_KEY) {
    return;
  }
  const key = getKey();
  const rows = await knex('env_vars').select('id', 'value');
  for (const row of rows) {
    if (row.value.startsWith(PREFIX)) {
      continue;
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([cipher.update(row.value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const encrypted = `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${data.toString('base64')}`;
    await knex('env_vars').where('id', row.id).update({ value: encrypted });
  }
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = async function(knex) {
  const rows = await knex('env_vars').select('id', 'value');
  const encryptedRows = rows.filter((row) => row.value.startsWith(PREFIX));
  const keys = encryptedRows.length > 0 ? [getKey(), ...getPreviousKeys()] : [];
  for (const row of encryptedRows) {
    await knex('env_vars').where('id', row.id).update({ value: decrypt(row.value, keys) });
  }
  await knex.schema.alterTable('env_vars', (table) => {
    table.dropColumn('hidden');
  });
};
