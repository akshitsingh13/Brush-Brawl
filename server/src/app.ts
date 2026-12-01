import express, { type Express, type Request, type Response } from 'express';

/**
 * Creates and configures the Express application.
 */
export function createApp(): Express {
  const app = express();

  app.use(express.json());

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'draw-battle-server',
      timestamp: new Date().toISOString(),
    });
  });

  return app;
}
