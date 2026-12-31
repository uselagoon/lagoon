import { newTaskRegistrationFromObject } from './taskRegistration';

describe('newTaskRegistrationFromObject', () => {
  it('returns a TaskRegistration filled from the payload', () => {
    const payload = {
      type: 'STANDARD',
      environment: 5,
      command: 'command here',
    };

    const registration = newTaskRegistrationFromObject(payload);

    expect(registration).toEqual({
      type: 'STANDARD',
      environment: 5,
      command: 'command here',
    });
    expect(registration).not.toBe(payload);
  });
});
