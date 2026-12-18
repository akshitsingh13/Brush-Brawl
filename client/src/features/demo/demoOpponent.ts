import {
  drawingOperationsArraySchema,
  type Difficulty,
  type DrawingOperation,
} from '@draw-battle/shared';

interface OpBuilder {
  stroke: (
    color: string,
    size: number,
    points: ReadonlyArray<readonly [number, number]>,
  ) => void;
  circle: (
    color: string,
    start: readonly [number, number],
    end: readonly [number, number],
    shapeMode?: 'outline' | 'fill' | 'both',
    shapeThickness?: number,
  ) => void;
  rectangle: (
    color: string,
    start: readonly [number, number],
    end: readonly [number, number],
    shapeMode?: 'outline' | 'fill' | 'both',
    shapeThickness?: number,
  ) => void;
  line: (
    color: string,
    start: readonly [number, number],
    end: readonly [number, number],
    shapeThickness?: number,
  ) => void;
  build: () => DrawingOperation[];
}

function createOpBuilder(): OpBuilder {
  const ops: DrawingOperation[] = [];
  let seq = 1;

  return {
    stroke(color, size, points) {
      ops.push({
        sequence: seq++,
        type: 'stroke',
        tool: 'brush',
        color,
        size,
        opacity: 100,
        points: points.map(([x, y]) => ({ x, y })),
      });
    },
    circle(color, start, end, shapeMode = 'outline', shapeThickness = 4) {
      ops.push({
        sequence: seq++,
        type: 'shape',
        tool: 'circle',
        color,
        size: shapeThickness,
        opacity: 100,
        shapeMode,
        shapeThickness,
        start: { x: start[0], y: start[1] },
        end: { x: end[0], y: end[1] },
      });
    },
    rectangle(color, start, end, shapeMode = 'outline', shapeThickness = 4) {
      ops.push({
        sequence: seq++,
        type: 'shape',
        tool: 'rectangle',
        color,
        size: shapeThickness,
        opacity: 100,
        shapeMode,
        shapeThickness,
        start: { x: start[0], y: start[1] },
        end: { x: end[0], y: end[1] },
      });
    },
    line(color, start, end, shapeThickness = 4) {
      ops.push({
        sequence: seq++,
        type: 'shape',
        tool: 'line',
        color,
        size: shapeThickness,
        opacity: 100,
        shapeMode: 'outline',
        shapeThickness,
        start: { x: start[0], y: start[1] },
        end: { x: end[0], y: end[1] },
      });
    },
    build() {
      return drawingOperationsArraySchema.parse(ops);
    },
  };
}

function hashWord(word: string): number {
  let hash = 0;
  for (let i = 0; i < word.length; i++) {
    hash = (hash * 31 + word.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function buildNamedWordTemplate(
  b: OpBuilder,
  word: string,
  difficulty: Difficulty,
): boolean {
  const normalized = word.toLowerCase();

  switch (normalized) {
    case 'sun': {
      b.circle('#EAB308', [0.35, 0.3], [0.65, 0.7], 'fill', 4);
      b.circle('#EA580C', [0.35, 0.3], [0.65, 0.7], 'outline', 4);
      const rays: ReadonlyArray<
        readonly [readonly [number, number], readonly [number, number]]
      > = [
        [
          [0.5, 0.14],
          [0.5, 0.25],
        ],
        [
          [0.5, 0.75],
          [0.5, 0.86],
        ],
        [
          [0.2, 0.5],
          [0.3, 0.5],
        ],
        [
          [0.7, 0.5],
          [0.8, 0.5],
        ],
        [
          [0.28, 0.24],
          [0.36, 0.33],
        ],
        [
          [0.64, 0.67],
          [0.72, 0.76],
        ],
      ];
      const count = difficulty === 'easy' ? 4 : rays.length;
      for (let i = 0; i < count; i++) {
        b.line('#EA580C', rays[i]![0], rays[i]![1], 5);
      }
      return true;
    }

    case 'house': {
      b.rectangle('#D97706', [0.3, 0.45], [0.7, 0.82], 'both', 4);
      b.line('#DC2626', [0.25, 0.45], [0.5, 0.2], 6);
      b.line('#DC2626', [0.5, 0.2], [0.75, 0.45], 6);
      b.rectangle('#1F2937', [0.45, 0.6], [0.55, 0.82], 'fill', 3);
      if (difficulty !== 'easy') {
        b.rectangle('#2563EB', [0.34, 0.52], [0.42, 0.62], 'outline', 3);
        b.rectangle('#2563EB', [0.58, 0.52], [0.66, 0.62], 'outline', 3);
      }
      if (difficulty === 'hard') {
        b.rectangle('#9333EA', [0.6, 0.22], [0.66, 0.36], 'fill', 3);
      }
      return true;
    }

    case 'tree': {
      b.rectangle('#D97706', [0.45, 0.55], [0.55, 0.84], 'fill', 4);
      b.circle('#16A34A', [0.33, 0.25], [0.67, 0.62], 'fill', 4);
      if (difficulty !== 'easy') {
        b.circle('#16A34A', [0.28, 0.35], [0.52, 0.62], 'fill', 3);
        b.circle('#16A34A', [0.48, 0.35], [0.72, 0.62], 'fill', 3);
      }
      if (difficulty === 'hard') {
        b.circle('#DC2626', [0.41, 0.38], [0.45, 0.43], 'fill', 2);
        b.circle('#DC2626', [0.56, 0.44], [0.6, 0.49], 'fill', 2);
      }
      return true;
    }

    case 'apple': {
      b.circle('#DC2626', [0.34, 0.32], [0.66, 0.78], 'fill', 4);
      b.line('#1F2937', [0.5, 0.22], [0.5, 0.34], 5);
      b.stroke('#16A34A', 7, [
        [0.5, 0.28],
        [0.57, 0.23],
        [0.62, 0.26],
      ]);
      if (difficulty !== 'easy') {
        b.stroke('#FFFFFF', 5, [
          [0.41, 0.42],
          [0.4, 0.5],
        ]);
      }
      return true;
    }

    case 'rocket': {
      b.rectangle('#2563EB', [0.42, 0.3], [0.58, 0.7], 'both', 4);
      b.line('#DC2626', [0.42, 0.3], [0.5, 0.16], 5);
      b.line('#DC2626', [0.58, 0.3], [0.5, 0.16], 5);
      b.line('#DC2626', [0.42, 0.58], [0.33, 0.74], 5);
      b.line('#DC2626', [0.58, 0.58], [0.67, 0.74], 5);
      b.circle('#FFFFFF', [0.46, 0.4], [0.54, 0.5], 'both', 3);
      if (difficulty !== 'easy') {
        b.stroke('#EA580C', 8, [
          [0.46, 0.72],
          [0.5, 0.86],
          [0.54, 0.72],
        ]);
      }
      return true;
    }

    case 'boat':
    case 'sailboat': {
      b.line('#D97706', [0.25, 0.65], [0.75, 0.65], 6);
      b.line('#D97706', [0.25, 0.65], [0.34, 0.78], 5);
      b.line('#D97706', [0.75, 0.65], [0.66, 0.78], 5);
      b.line('#D97706', [0.34, 0.78], [0.66, 0.78], 5);
      b.line('#1F2937', [0.5, 0.22], [0.5, 0.65], 4);
      b.line('#DC2626', [0.5, 0.24], [0.7, 0.55], 4);
      b.line('#DC2626', [0.5, 0.55], [0.7, 0.55], 4);
      if (difficulty !== 'easy') {
        b.stroke('#2563EB', 5, [
          [0.2, 0.83],
          [0.35, 0.8],
          [0.5, 0.84],
          [0.65, 0.8],
          [0.8, 0.83],
        ]);
      }
      return true;
    }

    case 'snowman': {
      b.circle('#1F2937', [0.36, 0.55], [0.64, 0.85], 'outline', 4);
      b.circle('#1F2937', [0.4, 0.34], [0.6, 0.56], 'outline', 4);
      b.circle('#1F2937', [0.43, 0.18], [0.57, 0.35], 'outline', 4);
      b.circle('#1F2937', [0.47, 0.24], [0.49, 0.27], 'fill', 2);
      b.circle('#1F2937', [0.52, 0.24], [0.54, 0.27], 'fill', 2);
      b.line('#EA580C', [0.5, 0.28], [0.58, 0.29], 4);
      if (difficulty !== 'easy') {
        b.line('#D97706', [0.4, 0.44], [0.28, 0.36], 3);
        b.line('#D97706', [0.6, 0.44], [0.72, 0.36], 3);
      }
      return true;
    }

    case 'flower': {
      b.line('#16A34A', [0.5, 0.46], [0.5, 0.84], 5);
      b.circle('#EAB308', [0.44, 0.3], [0.56, 0.45], 'fill', 3);
      b.circle('#DB2777', [0.44, 0.18], [0.56, 0.31], 'outline', 4);
      b.circle('#DB2777', [0.44, 0.44], [0.56, 0.57], 'outline', 4);
      b.circle('#DB2777', [0.33, 0.31], [0.45, 0.44], 'outline', 4);
      b.circle('#DB2777', [0.55, 0.31], [0.67, 0.44], 'outline', 4);
      return true;
    }

    default:
      return false;
  }
}

/**
 * Generates deterministic, valid DrawingOperation[] for the simulated demo opponent.
 * Visual richness scales gently with difficulty while remaining bounded and fast.
 */
export function generateSimulatedOpponentDrawing(
  word: string,
  difficulty: Difficulty,
): DrawingOperation[] {
  const builder = createOpBuilder();
  const matched = buildNamedWordTemplate(builder, word, difficulty);

  if (!matched) {
    const hash = hashWord(word);
    const palette = ['#2563EB', '#DC2626', '#16A34A', '#9333EA', '#EA580C'];
    const primary = palette[hash % palette.length]!;
    const secondary = palette[(hash + 2) % palette.length]!;

    // Recognizable multi-shape geometric sketch seeded deterministically by the word
    builder.rectangle(primary, [0.32, 0.32], [0.68, 0.68], 'outline', 5);
    builder.circle(secondary, [0.38, 0.36], [0.62, 0.64], 'both', 4);
    builder.line('#1F2937', [0.25, 0.74], [0.75, 0.74], 4);

    if (difficulty !== 'easy') {
      builder.stroke(primary, 6, [
        [0.35, 0.28],
        [0.5, 0.2],
        [0.65, 0.28],
      ]);
    }
    if (difficulty === 'hard') {
      builder.circle('#EAB308', [0.68, 0.2], [0.78, 0.32], 'fill', 3);
      builder.stroke(secondary, 4, [
        [0.28, 0.5],
        [0.22, 0.42],
      ]);
    }
  }

  return builder.build();
}
