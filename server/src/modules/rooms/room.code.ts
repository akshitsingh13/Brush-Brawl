import { randomInt } from 'node:crypto';
import {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  ROOM_CODE_REGEX,
} from '@draw-battle/shared';

/**
 * Generates an unbiased, cryptographically random 6-character room code
 * using ROOM_CODE_ALPHABET (excluding O, 0, I, and 1).
 */
export function generateRoomCode(): string {
  let code = '';

  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    const index = randomInt(0, ROOM_CODE_ALPHABET.length);
    code += ROOM_CODE_ALPHABET[index];
  }

  if (!ROOM_CODE_REGEX.test(code)) {
    throw new Error('Generated room code failed format invariant');
  }

  return code;
}
