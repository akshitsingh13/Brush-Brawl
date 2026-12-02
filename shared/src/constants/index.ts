export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 16;
export const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,16}$/;

export const PRESET_AVATARS = [
  'brush',
  'pencil',
  'palette',
  'crayon',
  'marker',
  'easel',
  'eraser',
  'spark',
] as const;

export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_REGEX = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

export const MAX_PLAYERS_PER_ROOM = 2;

export const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export const ROUND_COUNTS = [3, 5] as const;
export const ROUND_DURATION_MIN_SECONDS = 30;
export const ROUND_DURATION_MAX_SECONDS = 300;

export const MATCH_STATUSES = [
  'LOBBY',
  'COUNTDOWN',
  'ROUND_ACTIVE',
  'EVALUATING',
  'ROUND_RESULT',
  'SUDDEN_DEATH',
  'MATCH_COMPLETED',
  'INTERRUPTED',
] as const;

export const SOCKET_EVENTS = {
  ROOM_CREATE: 'room:create',
  ROOM_JOIN: 'room:join',
  ROOM_LEAVE: 'room:leave',
  ROOM_CREATED: 'room:created',
  ROOM_JOINED: 'room:joined',
  ROOM_UPDATED: 'room:updated',
  ROOM_JOIN_REQUESTED: 'room:join_requested',
  ROOM_JOIN_APPROVED: 'room:join_approved',
  ROOM_JOIN_REJECTED: 'room:join_rejected',
  ROOM_JOIN_EXPIRED: 'room:join_expired',
  ROOM_CLOSED: 'room:closed',
  ROOM_KICKED: 'room:kicked',
  ROOM_HOST_TRANSFER_REQUESTED: 'room:host_transfer_requested',
  ROOM_HOST_TRANSFER_ACCEPTED: 'room:host_transfer_accepted',
  ROOM_HOST_TRANSFER_DECLINED: 'room:host_transfer_declined',
  ROOM_HOST_TRANSFER_CANCELLED: 'room:host_transfer_cancelled',
  ROOM_HOST_TRANSFER_EXPIRED: 'room:host_transfer_expired',
  PLAYER_READY: 'player:ready',
  PLAYER_UPDATED: 'player:updated',
  ERROR: 'error',
} as const;
