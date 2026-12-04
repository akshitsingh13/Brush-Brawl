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
export const CHAT_MESSAGE_MAX_LENGTH = 200;
export const CHAT_RATE_LIMIT_MS = 3_000;
export const REPORT_REASONS = [
  'harassment',
  'inappropriate_content',
  'spam',
  'other',
] as const;
export const REPORT_CONTEXT_WINDOW = 3;
export const REPORT_RETENTION_DAYS = 30;

export const LOGICAL_CANVAS_WIDTH = 1200;
export const LOGICAL_CANVAS_HEIGHT = 900;
export const LOGICAL_CANVAS_ASPECT_RATIO = 4 / 3;
export const MAX_CANVAS_DPR = 2;
export const MIN_CANVAS_ZOOM = 1;
export const MAX_CANVAS_ZOOM = 4;
export const DEFAULT_CANVAS_ZOOM = 1;
export const ZOOM_STEP = 0.25;
export const DEFAULT_GRID_SPACING = 60;
export const DEFAULT_GRID_COLOR = 'rgba(36, 34, 56, 0.08)';
export const DEFAULT_EXPORT_FILENAME = 'draw-battle-artwork.png';
export const DEFAULT_CANVAS_BACKGROUND = '#ffffff';
export const DEFAULT_BRUSH_COLOR = '#242238';
export const DEFAULT_BRUSH_SIZE = 6;
export const MIN_BRUSH_SIZE = 1;
export const MAX_BRUSH_SIZE = 64;
export const MIN_BRUSH_OPACITY = 0;
export const MAX_BRUSH_OPACITY = 100;
export const DEFAULT_BRUSH_OPACITY = 100;
export const MIN_SHAPE_THICKNESS = 1;
export const MAX_SHAPE_THICKNESS = 64;
export const DEFAULT_SHAPE_THICKNESS = 4;
export const SHAPE_MODES = ['outline', 'fill', 'both'] as const;
export const DEFAULT_SHAPE_MODE = 'outline';
export const DEFAULT_HISTORY_LIMIT = 50;
export const MAX_DRAWING_OPERATION_POINTS = 5000;
export const MAX_DRAWING_OPERATIONS_REPLAY = 2000;
export const PRESET_BRUSH_COLORS = [
  '#242238',
  '#ef4444',
  '#f59e0b',
  '#10b981',
  '#3b82f6',
  '#8b5cf6',
] as const;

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
  CHAT_SEND: 'chat:send',
  CHAT_MESSAGE: 'chat:message',
  ERROR: 'error',
} as const;
