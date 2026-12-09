import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { loadConfig } from './config.ts';
import { createHttpApp } from './http.ts';
import { createSocketServer } from './socket.ts';
import { ChannelRegistry } from './registry.ts';
import { Presence } from './presence.ts';
import { createTwitchAdapter } from './adapters/twitch/adapter.ts';
import { isKnownBot } from './bots.ts';
import { EmoteCache } from './emotes/cache.ts';
import { createKickAdapter } from './adapters/kick/adapter.ts';
import { createKickTokenProvider } from './adapters/kick/token.ts';
import { KickChannelLookup } from './adapters/kick/channelLookup.ts';
import {
  createYouTubeAdapter,
  createYouTubeBudget,
} from './adapters/youtube/adapter.ts';
import { HandleLookup } from './adapters/youtube/handleLookup.ts';
import { QuotaBudget } from './adapters/youtube/quota.ts';
import { createLookupRouter } from './lookupRoutes.ts';
import { RateLimiter } from './rateLimit.ts';

const SHUTDOWN_TIMEOUT_MS = 10_000;
/** Setup pages allowed to call /lookup from the browser. */
const LOOKUP_ORIGINS = ['https://socketkill.com', 'https://chatlayers.stream'];
/** Per visitor, as on socketkill: 20 lookups a minute. */
const LOOKUP_LIMIT = { limit: 20, windowMs: 60_000 };
/** Handle lookups may use at most this much of the daily YouTube budget, whoever asks. */
const YOUTUBE_LOOKUP_UNITS_PER_DAY = 500;

const config = loadConfig(process.env);
const startedAt = Date.now();
const getKickToken = createKickTokenProvider(config.kick);
const kick = createKickAdapter(getKickToken, isKnownBot);
const youtubeBudget = createYouTubeBudget();
const adapters = [
  createTwitchAdapter({ isKnownBot, emotes: new EmoteCache() }),
  kick,
  createYouTubeAdapter(config.youtube.apiKey, isKnownBot, youtubeBudget),
];
const presence = new Presence();
const registry = new ChannelRegistry(adapters, {
  onLeave: (platform, channel) => presence.forget(platform, channel),
});

const kickLookup = new KickChannelLookup({ getToken: getKickToken });
const lookupCap = new QuotaBudget({ dailyUnits: YOUTUBE_LOOKUP_UNITS_PER_DAY });
const handleLookup = new HandleLookup({
  apiKey: config.youtube.apiKey,
  // Spends from the lookup cap first, so lookups can never use up chat's share
  budget: {
    trySpend: (n) => lookupCap.trySpend(n) && youtubeBudget.trySpend(n),
  },
});
const lookupLimiter = new RateLimiter(LOOKUP_LIMIT);

const app = createHttpApp({
  startedAt,
  kickWebhook: (headers, rawBody) => kick.handleWebhook(headers, rawBody),
  lookups: createLookupRouter({
    kick: (slug) => kickLookup.lookup(slug),
    youtube: (handle) => handleLookup.lookup(handle),
    allowedOrigins: LOOKUP_ORIGINS,
    allow: (key) => lookupLimiter.tryTake(key),
  }),
});
const httpServer = config.tls
  ? createHttpsServer(
      {
        cert: readFileSync(config.tls.certFile),
        key: readFileSync(config.tls.keyFile),
      },
      app,
    )
  : createHttpServer(app);
const protocol = config.tls ? 'https' : 'http';

const io = createSocketServer({ httpServer, registry, adapters, presence });

for (const adapter of adapters) await adapter.start();
httpServer.listen(config.port, () => {
  console.log(`[connector] listening on port ${config.port} (${protocol})`);
});

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[connector] ${signal} received, shutting down`);

  // If anything hangs, exit anyway rather than wait to be killed
  setTimeout(() => {
    console.error('[connector] shutdown timed out, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  try {
    await io.close(); // disconnects overlays and closes the HTTP server
    registry.dispose();
    for (const adapter of adapters) await adapter.stop();
    console.log('[connector] stopped cleanly');
    process.exit(0);
  } catch (err) {
    console.error('[connector] error during shutdown', err);
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
