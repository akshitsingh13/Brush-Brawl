import { z } from 'zod';
import {
  PRESET_AVATARS,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  USERNAME_REGEX,
} from '../constants/index.js';

export const usernameSchema = z
  .string()
  .regex(
    USERNAME_REGEX,
    `Username must be ${USERNAME_MIN_LENGTH}-${USERNAME_MAX_LENGTH} characters using letters, numbers, and underscores only`,
  );

export type Username = z.infer<typeof usernameSchema>;

export const avatarSchema = z.enum(PRESET_AVATARS);

export type Avatar = z.infer<typeof avatarSchema>;

export const guestIdentitySchema = z.object({
  guestId: z.string().min(1),
  username: usernameSchema,
  avatar: avatarSchema,
});

export type GuestIdentity = z.infer<typeof guestIdentitySchema>;
