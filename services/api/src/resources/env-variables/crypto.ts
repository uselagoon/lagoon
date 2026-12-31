import crypto from 'crypto';
import { getConfigFromEnv } from '@lagoon/commons/dist/util/config';

const PREFIX = 'enc:v1:';

const deriveKey = (secret: string): Buffer =>
  crypto.createHash('sha256').update(secret).digest();

const getKey = (): Buffer => {
  const secret = getConfigFromEnv('ENVVAR_ENCRYPTION_KEY', '');
  if (!secret) {
    throw new Error('ENVVAR_ENCRYPTION_KEY must be configured.');
  }
  return deriveKey(secret);
};

// previous keys (comma separated) are only used for decryption, to allow key rotation
const getPreviousKeys = (): Buffer[] =>
  getConfigFromEnv('ENVVAR_ENCRYPTION_KEY_PREVIOUS', '')
    .split(',')
    .map(item => item.trim())
    .filter(item => item.length > 0)
    .map(deriveKey);

// The `encrypted` column records whether a stored value is ciphertext. The value
// of an unencrypted row is never inspected, so that any plaintext can be stored.
export const encryptValue = (value: string): { value: string, encrypted: boolean } => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    value: `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${data.toString('base64')}`,
    encrypted: true,
  };
};

const decryptWithKey = (value: string, key: Buffer): string => {
  const [iv, tag, data] = value.slice(PREFIX.length).split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64')),
    decipher.final(),
  ]).toString('utf8');
};

// A row flagged as encrypted but without the prefix was overwritten by an API pod
// from a release without encryption, during an upgrade. Its value is plaintext.
const isCiphertext = (row: { value: string, encrypted?: boolean | number }): boolean =>
  !!row.encrypted && row.value.startsWith(PREFIX);

export const decryptValue = (row: { value: string, encrypted?: boolean | number }): string => {
  const { value } = row;
  if (!isCiphertext(row)) {
    return value;
  }
  const key = getKey();
  try {
    return decryptWithKey(value, key);
  } catch (e) {
    for (const previous of getPreviousKeys()) {
      try {
        return decryptWithKey(value, previous);
      } catch (_) {
        // try next key
      }
    }
    throw new Error('Unable to decrypt variable, check ENVVAR_ENCRYPTION_KEY and ENVVAR_ENCRYPTION_KEY_PREVIOUS.');
  }
};

// true if the value is encrypted with the current key
export const usesCurrentKey = (row: { value: string, encrypted?: boolean | number }): boolean => {
  if (!isCiphertext(row)) {
    return false;
  }
  const key = getKey();
  try {
    decryptWithKey(row.value, key);
    return true;
  } catch (e) {
    return false;
  }
};

// decrypts values in rows. when includeHidden is false, values of hidden variables are nulled.
export const decryptRows = (rows: any[], includeHidden: boolean): any[] =>
  rows.map(row => {
    if (!row || typeof row.value === 'undefined') {
      return row;
    }
    if (row.hidden && !includeHidden) {
      return { ...row, value: null };
    }
    return { ...row, value: decryptValue(row) };
  });
