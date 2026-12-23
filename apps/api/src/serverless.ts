import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadEnv } from './config/env';
import { createApp } from './bootstrap';

/**
 * Serverless entry (Vercel). The Nest app is created once per warm instance and reused; the platform passes Node
 * requests straight to the Express instance. Environment variables come from the platform, never from a .env file.
 */
type Handler = (req: IncomingMessage, res: ServerResponse) => void;

let ready: Promise<Handler> | null = null;

async function init(): Promise<Handler> {
  // Not set as a Vercel variable: NODE_ENV=production there would also make the install skip build tools.
  process.env.NODE_ENV ??= 'production';
  const app = await createApp(loadEnv());
  await app.init();
  return app.getHttpAdapter().getInstance() as Handler;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  ready ??= init().catch((e: unknown) => {
    ready = null;
    throw e;
  });
  const app = await ready;
  app(req, res);
}
