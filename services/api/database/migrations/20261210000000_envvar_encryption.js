const crypto = require('crypto');

const PREFIX = 'enc:v1:';

const deriveKey = (secret) => crypto.createHash('sha256').update(secret).digest();

const getKey = () => {
  const secret = process.env.ENVVAR_ENCRYPTION_KEY;
  if (!secret) {
    throw new Error('ENVVAR_ENCRYPTION_KEY must be set to roll back the envvar encryption migration.');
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
  if (!(await knex.schema.hasColumn('env_vars', 'encrypted'))) {
    await knex.schema.alterTable('env_vars', (table) => {
      table.boolean('encrypted').notNullable().defaultTo(0);
    });
  }
  // encrypted values are longer than the plaintext and can exceed TEXT. down()
  // leaves the column widened to avoid truncating large values.
  await knex.schema.alterTable('env_vars', (table) => {
    table.text('value', 'mediumtext').notNullable().alter();
  });
  // Existing rows are not encrypted here, as API pods from the previous release
  // may still be running and can not read them. They are encrypted by
  // rotate-envvar-key.ts once the rollout is complete.
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = async function(knex) {
  const flaggedRows = await knex('env_vars').select('id', 'value').where('encrypted', 1);
  // flagged rows without the prefix were overwritten with plaintext by an older API pod
  const encryptedRows = flaggedRows.filter((row) => row.value.startsWith(PREFIX));
  const keys = encryptedRows.length > 0 ? [getKey(), ...getPreviousKeys()] : [];
  for (const row of encryptedRows) {
    await knex('env_vars').where('id', row.id).update({ value: decrypt(row.value, keys), encrypted: 0 });
  }
  await knex.schema.alterTable('env_vars', (table) => {
    table.dropColumn('hidden');
    table.dropColumn('encrypted');
  });
};
