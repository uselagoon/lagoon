export * from '@lagoon/commons/dist/util/func';

// Check if the GraphQL request contains any fields that are not in the provided args
export function requestsExtraFields(info, minimalFields: string[]): boolean {
  const allowedFields = Array.isArray(minimalFields) ? minimalFields : [minimalFields];

  const fields = info.fieldNodes[0]?.selectionSet?.selections;

  if (!fields) {
    return false;
  }

  const hasNonMinimalField = fields.some(field => {
    if (field.kind !== 'Field' || field.name.value.startsWith('__')) {
      return false;
    }

    return !allowedFields.includes(field.name.value);
  });

  return hasNonMinimalField;
}

const MIN_WEBHOOK_TOKEN_LENGTH = 16;
const MAX_WEBHOOK_TOKEN_LENGTH = 64;
const MIN_WEBHOOK_TOKEN_UNIQUE_CHARS = 10;

export const validateWebhookToken = (token?: string | null) => {
  if (!token) {
    return;
  }

  if (token.length < MIN_WEBHOOK_TOKEN_LENGTH) {
    throw new Error(
      `webhookToken must be at least ${MIN_WEBHOOK_TOKEN_LENGTH} characters long`
    );
  }

  if (token.length > MAX_WEBHOOK_TOKEN_LENGTH) {
    throw new Error(
      `webhookToken must be at most ${MAX_WEBHOOK_TOKEN_LENGTH} characters long`
    );
  }

  if (!/^[A-Za-z0-9-]+$/.test(token)) {
    throw new Error(
      'webhookToken may only contain letters, numbers and hyphens'
    );
  }

  if (new Set(token).size < MIN_WEBHOOK_TOKEN_UNIQUE_CHARS) {
    throw new Error(
      `webhookToken must contain at least ${MIN_WEBHOOK_TOKEN_UNIQUE_CHARS} different characters`
    );
  }
};
