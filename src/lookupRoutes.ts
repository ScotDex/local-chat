import { Router, type Request, type Response } from 'express';
import { KICK_SLUG } from './adapters/kick/channelLookup.ts';
import {
  normaliseHandle,
  type HandleLookupResult,
} from './adapters/youtube/handleLookup.ts';

export interface LookupRoutesOptions {
  /** Kick username → broadcaster ID, or null if there's no such channel. */
  kick: (slug: string) => Promise<number | null>;
  youtube: (handle: string) => Promise<HandleLookupResult>;
  /** Setup pages allowed to call these routes from the browser, e.g. https://socketkill.com */
  allowedOrigins: readonly string[];
  /** Returns false when this client has made too many lookups. */
  allow: (clientKey: string) => boolean;
}

/**
 * The visitor's address. Behind Cloudflare, the TCP peer is Cloudflare itself,
 * so CF-Connecting-IP is used when present. Only trustworthy while the origin
 * port accepts traffic from Cloudflare alone.
 */
export function clientKey(req: Request): string {
  const forwarded = req.get('cf-connecting-ip')?.trim();
  if (forwarded && /^[0-9a-fA-F.:]{2,45}$/.test(forwarded)) return forwarded;
  return req.socket.remoteAddress ?? 'unknown';
}

function sendError(res: Response, status: number, error: string): void {
  res.status(status).json({ error });
}

/** Name lookups for the setup pages: Kick username → ID, YouTube @handle → channel ID. */
export function createLookupRouter(options: LookupRoutesOptions): Router {
  const allowedOrigins = new Set(options.allowedOrigins);
  const router = Router();

  router.use((req, res, next) => {
    const origin = req.get('origin');
    res.vary('Origin');
    if (origin && allowedOrigins.has(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
    }
    if (!options.allow(clientKey(req))) {
      return sendError(res, 429, 'Too many lookups, try again in a minute');
    }
    next();
  });

  router.get('/kick', async (req, res) => {
    const slug = String(req.query.slug ?? '')
      .trim()
      .toLowerCase();
    if (!KICK_SLUG.test(slug)) {
      return sendError(res, 400, 'Invalid Kick username');
    }
    try {
      const id = await options.kick(slug);
      if (id === null) return sendError(res, 404, 'Kick channel not found');
      res.json({ id });
    } catch (err) {
      console.warn(`[lookup] kick ${slug} failed:`, (err as Error).message);
      sendError(res, 502, 'Lookup failed');
    }
  });

  router.get('/youtube', async (req, res) => {
    const handle = normaliseHandle(String(req.query.handle ?? ''));
    if (!handle) return sendError(res, 400, 'Invalid YouTube handle');
    try {
      const result = await options.youtube(handle);
      switch (result.status) {
        case 'found':
          return res.json({ id: result.channelId });
        case 'not-found':
          return sendError(res, 404, 'YouTube channel not found');
        case 'over-budget':
          return sendError(
            res,
            503,
            'YouTube lookups are paused until tomorrow',
          );
      }
    } catch (err) {
      console.warn(
        `[lookup] youtube ${handle} failed:`,
        (err as Error).message,
      );
      sendError(res, 502, 'Lookup failed');
    }
  });

  return router;
}
