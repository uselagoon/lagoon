export class KeycloakUnauthorizedError extends Error {
  constructor(message?: string) {
    super(message);
    this.name = 'KeycloakUnauthorizedError';
  }
}
