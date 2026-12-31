import { logger } from '@lagoon/commons/dist/logs/local-logger';
import { sqlClientPool } from '../clients/sqlClient';
import { query } from '../util/db';
import { knex } from '../util/db';
import { encryptValue, decryptValue, usesCurrentKey } from '../resources/env-variables/crypto';

// Rotates the env var encryption key.
// 1. Set ENVVAR_ENCRYPTION_KEY to the new key, and ENVVAR_ENCRYPTION_KEY_PREVIOUS to the old key(s).
// 2. Run this script to re-encrypt every stored variable with the new key.
// 3. Once complete, ENVVAR_ENCRYPTION_KEY_PREVIOUS can be removed.
const MAX_ATTEMPTS = 5;

(async () => {
  try {
    // fail early if no key is configured, rather than once for every row
    encryptValue('');
    const rows = await query(sqlClientPool, knex('env_vars').select('id', 'name', 'value', 'encrypted').toString());
    let rotated = 0;
    let skipped = 0;
    let failed = 0;
    for (const row of rows) {
      try {
        let current = row;
        for (let attempt = 1; current; attempt++) {
          if (usesCurrentKey(current)) {
            skipped++;
            break;
          }
          const encrypted = encryptValue(decryptValue(current));
          // only update if the value is unchanged since it was read, so that a
          // concurrent change is not overwritten. BINARY for an exact comparison.
          const { affectedRows } = await query(
            sqlClientPool,
            knex('env_vars')
              .where('id', current.id)
              .whereRaw('BINARY value = ?', [current.value])
              .update(encrypted)
              .toString()
          );
          if (affectedRows > 0) {
            rotated++;
            break;
          }
          if (attempt >= MAX_ATTEMPTS) {
            throw new Error(`Value still changing after ${MAX_ATTEMPTS} attempts`);
          }
          // the row was changed or deleted, read it again
          [current] = await query(
            sqlClientPool,
            knex('env_vars').select('id', 'name', 'value', 'encrypted').where('id', current.id).toString()
          );
        }
      } catch (e) {
        // carry on, so that one bad row does not prevent the others being rotated
        failed++;
        logger.error(`Unable to rotate variable ${row.id} (${row.name}): ${e.message}`);
      }
    }
    logger.info(`Rotated ${rotated} variables, ${skipped} already used the current key, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
  } catch (e) {
    logger.error(`Key rotation failed: ${e.message}`);
    process.exit(1);
  }
})();
