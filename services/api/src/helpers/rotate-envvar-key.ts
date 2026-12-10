import { logger } from '@lagoon/commons/dist/logs/local-logger';
import { sqlClientPool } from '../clients/sqlClient';
import { query } from '../util/db';
import { knex } from '../util/db';
import { encryptValue, decryptValue, usesCurrentKey } from '../resources/env-variables/crypto';

// Rotates the env var encryption key.
// 1. Set ENVVAR_ENCRYPTION_KEY to the new key, and ENVVAR_ENCRYPTION_KEY_PREVIOUS to the old key(s).
// 2. Run this script to re-encrypt every stored variable with the new key.
// 3. Once complete, ENVVAR_ENCRYPTION_KEY_PREVIOUS can be removed.
(async () => {
  try {
    const rows = await query(sqlClientPool, knex('env_vars').select('id', 'value').toString());
    let rotated = 0;
    let skipped = 0;
    for (const row of rows) {
      if (usesCurrentKey(row.value)) {
        skipped++;
        continue;
      }
      const encrypted = encryptValue(decryptValue(row.value), true);
      await query(
        sqlClientPool,
        knex('env_vars').where('id', row.id).update({ value: encrypted }).toString()
      );
      rotated++;
    }
    logger.info(`Rotated ${rotated} variables, ${skipped} already used the current key`);
    process.exit(0);
  } catch (e) {
    logger.error(`Key rotation failed: ${e.message}`);
    process.exit(1);
  }
})();
