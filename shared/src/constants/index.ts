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
export const SOCIAL_EVENT_RATE_LIMIT_MS = 1_000;
export const PRESET_MESSAGE_IDS = [
  'good_luck',
  'what_is_that',
  'im_winning',
  'wait_till_you_see',
] as const;
export type PresetMessageId = (typeof PRESET_MESSAGE_IDS)[number];
export const PRESET_MESSAGES: Record<PresetMessageId, string> = {
  good_luck: 'Good luck!',
  what_is_that: 'What is that? 😂',
  im_winning: "I'm winning!",
  wait_till_you_see: 'Wait till you see mine!',
};
export const IN_ROUND_ALLOWED_STATUSES = [
  'ROUND_ACTIVE',
  'SUDDEN_DEATH',
] as const;
export const DRAWING_READ_ALLOWED_ROOM_STATUSES = [
  'ROUND_ACTIVE',
  'SUDDEN_DEATH',
  'EVALUATING',
  'ROUND_RESULT',
  'MATCH_COMPLETED',
] as const;
export const DRAWING_READ_ALLOWED_MATCH_STATUSES = [
  'ROUND_ACTIVE',
  'SUDDEN_DEATH',
  'EVALUATING',
  'ROUND_RESULT',
  'MATCH_COMPLETED',
] as const;
export const REACTION_ALLOWED_STATUSES = [
  'EVALUATING',
  'ROUND_RESULT',
  'MATCH_COMPLETED',
] as const;
export const TEXT_CHAT_ALLOWED_STATUSES = [
  'LOBBY',
  'EVALUATING',
  'ROUND_RESULT',
  'MATCH_COMPLETED',
] as const;
export const PRESET_REACTIONS = ['👏', '🔥', '😂', '😮', '❤️', '🎨'] as const;
export const MAX_ROUND_SCORE = 100;
export const REMATCH_STATUSES = [
  'pending',
  'accepted',
  'declined',
  'expired',
] as const;
export const RESULTS_RETURN_STATUSES = [
  'pending',
  'completed',
  'expired',
] as const;
export const RESULTS_RETURN_TIMEOUT_MS = 5 * 60 * 1000;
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
export const MAX_DRAWING_SNAPSHOT_BASE_OPERATIONS =
  MAX_DRAWING_OPERATIONS_REPLAY - DEFAULT_HISTORY_LIMIT;
export const MAX_DRAWING_BATCH_SIZE = 25;
export const MAX_DRAWING_BATCH_BYTES = 131_072;
export const SOCKET_MAX_HTTP_BUFFER_SIZE = 262_144;
export const MAX_DRAWING_SNAPSHOT_BYTES = 524_288;
export const MAX_DRAWING_COMMANDS_PER_ROUND = 8_000;
export const DRAWING_SNAPSHOT_OP_INTERVAL = 50;
export const DRAWING_SYNC_INTERVAL_MS = 10_000;
export const DRAWING_FLUSH_TIMEOUT_MS = 5_000;
export const DRAWING_RATE_LIMIT_WINDOW_MS = 1_000;
export const DRAWING_MAX_BATCHES_PER_WINDOW = 20;
export const DRAWING_MAX_OPS_PER_WINDOW = 100;
export const DRAWING_SNAPSHOT_VERSION = 1;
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
  GAME_START: 'game:start',
  GAME_COUNTDOWN: 'game:countdown',
  GAME_STARTED: 'game:started',
  ROUND_ENDED: 'round:ended',
  DRAWING_OPERATION: 'drawing:operation',
  DRAWING_BATCH: 'drawing:batch',
  DRAWING_SYNC: 'drawing:sync',
  DRAWING_SNAPSHOT: 'drawing:snapshot',
  ROUND_SUBMIT: 'round:submit',
  ROUND_SUBMITTED: 'round:submitted',
  ROUND_REVEAL: 'round:reveal',
  EVALUATION_STATUS: 'evaluation:status',
  ROUND_RESULT: 'round:result',
  MATCH_RESULT: 'match:result',
  CHAT_SEND: 'chat:send',
  CHAT_MESSAGE: 'chat:message',
  PRESET_SEND: 'preset:send',
  PRESET_MESSAGE: 'preset:message',
  REACTION_SEND: 'reaction:send',
  REACTION_RECEIVED: 'reaction:received',
  REMATCH_REQUEST: 'rematch:request',
  REMATCH_UPDATED: 'rematch:updated',
  RESULTS_RETURN_LOBBY: 'results:return_lobby',
  RESULTS_RETURN_UPDATED: 'results:return_updated',
  SESSION_REPLACED: 'session:replaced',
  ERROR: 'error',
} as const;

export const SOCKET_EVENT_GROUPS = {
  room: {
    clientToServer: [
      SOCKET_EVENTS.ROOM_CREATE,
      SOCKET_EVENTS.ROOM_JOIN,
      SOCKET_EVENTS.ROOM_LEAVE,
    ],
    serverToClient: [
      SOCKET_EVENTS.ROOM_CREATED,
      SOCKET_EVENTS.ROOM_JOINED,
      SOCKET_EVENTS.ROOM_UPDATED,
    ],
  },
  lobby: {
    clientToServer: [SOCKET_EVENTS.PLAYER_READY],
    serverToClient: [SOCKET_EVENTS.PLAYER_UPDATED],
  },
  game: {
    clientToServer: [SOCKET_EVENTS.GAME_START],
    serverToClient: [
      SOCKET_EVENTS.GAME_COUNTDOWN,
      SOCKET_EVENTS.GAME_STARTED,
      SOCKET_EVENTS.ROUND_ENDED,
    ],
  },
  drawing: {
    clientToServer: [
      SOCKET_EVENTS.DRAWING_OPERATION,
      SOCKET_EVENTS.DRAWING_BATCH,
      SOCKET_EVENTS.DRAWING_SYNC,
    ],
    serverToClient: [
      SOCKET_EVENTS.DRAWING_OPERATION,
      SOCKET_EVENTS.DRAWING_SNAPSHOT,
    ],
  },
  submission: {
    clientToServer: [SOCKET_EVENTS.ROUND_SUBMIT],
    serverToClient: [SOCKET_EVENTS.ROUND_SUBMITTED, SOCKET_EVENTS.ROUND_REVEAL],
  },
  results: {
    clientToServer: [SOCKET_EVENTS.RESULTS_RETURN_LOBBY],
    serverToClient: [
      SOCKET_EVENTS.EVALUATION_STATUS,
      SOCKET_EVENTS.ROUND_RESULT,
      SOCKET_EVENTS.MATCH_RESULT,
      SOCKET_EVENTS.RESULTS_RETURN_UPDATED,
    ],
  },
  social: {
    clientToServer: [
      SOCKET_EVENTS.CHAT_SEND,
      SOCKET_EVENTS.PRESET_SEND,
      SOCKET_EVENTS.REACTION_SEND,
    ],
    serverToClient: [
      SOCKET_EVENTS.CHAT_MESSAGE,
      SOCKET_EVENTS.PRESET_MESSAGE,
      SOCKET_EVENTS.REACTION_RECEIVED,
    ],
  },
  rematch: {
    clientToServer: [SOCKET_EVENTS.REMATCH_REQUEST],
    serverToClient: [SOCKET_EVENTS.REMATCH_UPDATED],
  },
} as const;
