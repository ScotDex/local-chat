import { fileURLToPath } from 'node:url';
import grpc from '@grpc/grpc-js';
import protoLoader from '@grpc/proto-loader';

const PROTO_FILE = fileURLToPath(
  new URL('./stream_list.proto', import.meta.url),
);
const ENDPOINT = 'youtube.googleapis.com:443';
const PROFILE_IMAGE_SIZE = 48;
/** Quota units charged each time a stream is opened. */
export const STREAM_COST = 5;

export interface StreamRequest {
  live_chat_id: string;
  part: string[];
  profile_image_size: number;
  page_token?: string;
}

export interface StreamStatus {
  code: number;
  details: string;
}

/** The parts of a gRPC server-streaming call this module uses. */
export interface StreamCall {
  on(event: 'data', listener: (response: unknown) => void): unknown;
  on(event: 'status', listener: (status: StreamStatus) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  cancel(): void;
}

/** The generated YouTube client, reduced to the one method we call. */
export interface StreamClient {
  StreamList(
    request: StreamRequest,
    metadata: grpc.Metadata,
    options: { deadline: number },
  ): StreamCall;
}

/** Loads the proto and connects. Throws at startup if the proto is missing or broken. */
export function createStreamClient(): StreamClient {
  const definition = protoLoader.loadSync(PROTO_FILE, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true,
  });
  const loaded = grpc.loadPackageDefinition(definition) as unknown as {
    youtube: {
      api: {
        v3: {
          V3DataLiveChatMessageService: new (
            address: string,
            credentials: grpc.ChannelCredentials,
          ) => StreamClient;
        };
      };
    };
  };
  const Service = loaded.youtube.api.v3.V3DataLiveChatMessageService;
  return new Service(ENDPOINT, grpc.credentials.createSsl());
}

/** Why a stream stopped, and so what the adapter should do next. */
export type StreamEndKind =
  /** Closed normally or hit our deadline: open the next one. */
  | 'reconnect'
  /** The broadcast or its chat ended: go back to waiting for live. */
  | 'offline'
  /** Quota or key trouble: wait a long time before trying again. */
  | 'back-off'
  /** We cancelled it ourselves. */
  | 'cancelled'
  /** Anything else: try again shortly. */
  | 'retry';

export interface StreamEnd {
  readonly kind: StreamEndKind;
  readonly status: StreamStatus;
  /** Where to resume next time; null if YouTube never sent one. */
  readonly pageToken: string | null;
  /** Items passed on during this stream (the history batch not counted). */
  readonly delivered: number;
}

export function classifyEnd(code: number, chatEnded: boolean): StreamEndKind {
  if (chatEnded) return 'offline';
  switch (code) {
    case grpc.status.OK:
    case grpc.status.DEADLINE_EXCEEDED:
      return 'reconnect';
    case grpc.status.FAILED_PRECONDITION:
    case grpc.status.NOT_FOUND:
      return 'offline';
    case grpc.status.RESOURCE_EXHAUSTED:
    case grpc.status.PERMISSION_DENIED:
    case grpc.status.UNAUTHENTICATED:
      return 'back-off';
    case grpc.status.CANCELLED:
      return 'cancelled';
    default:
      return 'retry';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value !== '';

export interface OpenStreamOptions {
  client: StreamClient;
  apiKey: string;
  liveChatId: string;
  /** Null for a fresh start: the first batch is then chat history and is skipped. */
  pageToken: string | null;
  deadlineMs: number;
  now?: () => number;
}

export interface StreamHandlers {
  /** Called once per chat item, oldest first. */
  onItem(item: unknown): void;
  /** Called exactly once, when the stream stops for any reason. */
  onEnd(end: StreamEnd): void;
}

/** Opens one StreamList call. The caller spends the quota before calling this. */
export function openStream(
  options: OpenStreamOptions,
  handlers: StreamHandlers,
): { cancel(): void } {
  const now = options.now ?? Date.now;
  const metadata = new grpc.Metadata();
  metadata.add('x-goog-api-key', options.apiKey);

  const call = options.client.StreamList(
    {
      live_chat_id: options.liveChatId,
      part: ['snippet', 'authorDetails'],
      profile_image_size: PROFILE_IMAGE_SIZE,
      ...(options.pageToken ? { page_token: options.pageToken } : {}),
    },
    metadata,
    { deadline: now() + options.deadlineMs },
  );

  let pageToken = options.pageToken;
  let skipHistory = options.pageToken === null;
  let chatEnded = false;
  let delivered = 0;

  call.on('data', (response) => {
    if (!isRecord(response)) return;
    if (nonEmpty(response.next_page_token)) {
      pageToken = response.next_page_token;
    }
    if (nonEmpty(response.offline_at)) chatEnded = true;

    if (skipHistory) {
      skipHistory = false;
      return;
    }
    const items: unknown[] = Array.isArray(response.items)
      ? response.items
      : [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      if (isRecord(item.snippet) && item.snippet.type === 'CHAT_ENDED_EVENT') {
        chatEnded = true;
        continue;
      }
      handlers.onItem(item);
      delivered++;
    }
  });

  // Every failure also arrives as a 'status' event, which is handled below;
  // without this listener an 'error' event would crash the process.
  call.on('error', () => {});

  call.on('status', (status) => {
    handlers.onEnd({
      kind: classifyEnd(status.code, chatEnded),
      status,
      pageToken,
      delivered,
    });
  });

  return { cancel: () => call.cancel() };
}
