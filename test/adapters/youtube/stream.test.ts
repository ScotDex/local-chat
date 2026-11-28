import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import grpc from '@grpc/grpc-js';
import {
  classifyEnd,
  openStream,
  type StreamClient,
  type StreamEnd,
  type StreamRequest,
} from '../../../src/adapters/youtube/stream.ts';

const NOW = 1_000_000;

class FakeCall extends EventEmitter {
  cancelled = false;
  cancel() {
    this.cancelled = true;
    this.emit('status', { code: grpc.status.CANCELLED, details: 'cancelled' });
  }
}

function setup(pageToken: string | null = null) {
  const call = new FakeCall();
  const sent: {
    request?: StreamRequest;
    key?: unknown;
    deadline?: number;
  } = {};
  const client: StreamClient = {
    StreamList(request, metadata, options) {
      sent.request = request;
      sent.key = metadata.get('x-goog-api-key')[0];
      sent.deadline = options.deadline;
      return call;
    },
  };
  const items: unknown[] = [];
  const ends: StreamEnd[] = [];
  const stream = openStream(
    {
      client,
      apiKey: 'key-1',
      liveChatId: 'chat-1',
      pageToken,
      deadlineMs: 60_000,
      now: () => NOW,
    },
    { onItem: (item) => items.push(item), onEnd: (end) => ends.push(end) },
  );
  return { call, sent, items, ends, stream };
}

const text = (id: string) => ({
  id,
  snippet: { type: 'TEXT_MESSAGE_EVENT' },
});

test('the request carries the chat ID, the key and a deadline', () => {
  const { sent } = setup();
  assert.equal(sent.request?.live_chat_id, 'chat-1');
  assert.deepEqual(sent.request?.part, ['snippet', 'authorDetails']);
  assert.equal(sent.request?.page_token, undefined);
  assert.equal(sent.key, 'key-1');
  assert.equal(sent.deadline, NOW + 60_000);
});

test('a fresh stream skips the history batch, then passes items on', () => {
  const { call, items } = setup();
  call.emit('data', { items: [text('old')], next_page_token: 't1' });
  call.emit('data', { items: [text('a'), text('b')], next_page_token: 't2' });
  assert.deepEqual(
    items.map((item) => (item as { id: string }).id),
    ['a', 'b'],
  );
});

test('a resumed stream sends its token and keeps the first batch', () => {
  const { call, sent, items } = setup('t9');
  assert.equal(sent.request?.page_token, 't9');
  call.emit('data', { items: [text('a')] });
  assert.equal(items.length, 1);
});

test('the end reports the latest token and how many items went out', () => {
  const { call, ends } = setup();
  call.emit('data', { items: [], next_page_token: 't1' });
  call.emit('data', { items: [text('a')], next_page_token: 't2' });
  call.emit('status', { code: grpc.status.DEADLINE_EXCEEDED, details: '' });
  assert.equal(ends.length, 1);
  assert.equal(ends[0]?.kind, 'reconnect');
  assert.equal(ends[0]?.pageToken, 't2');
  assert.equal(ends[0]?.delivered, 1);
});

test('offline_at or a chat-ended item marks the stream offline', () => {
  const viaOfflineAt = setup();
  viaOfflineAt.call.emit('data', { offline_at: '2026-11-28T23:00:00Z' });
  viaOfflineAt.call.emit('status', { code: grpc.status.OK, details: '' });
  assert.equal(viaOfflineAt.ends[0]?.kind, 'offline');

  const viaItem = setup('t1');
  viaItem.call.emit('data', {
    items: [{ id: 'end', snippet: { type: 'CHAT_ENDED_EVENT' } }],
  });
  viaItem.call.emit('status', { code: grpc.status.OK, details: '' });
  assert.equal(viaItem.ends[0]?.kind, 'offline');
  assert.equal(viaItem.items.length, 0);
});

test('an error event does not throw: the status that follows reports it', () => {
  const { call, ends } = setup();
  call.emit('error', new Error('boom'));
  call.emit('status', { code: grpc.status.UNAVAILABLE, details: 'boom' });
  assert.equal(ends[0]?.kind, 'retry');
});

test('cancel stops the call and ends as cancelled', () => {
  const { call, ends, stream } = setup();
  stream.cancel();
  assert.equal(call.cancelled, true);
  assert.equal(ends[0]?.kind, 'cancelled');
});

test('status codes map to what the adapter should do next', () => {
  const cases: [number, string][] = [
    [grpc.status.OK, 'reconnect'],
    [grpc.status.DEADLINE_EXCEEDED, 'reconnect'],
    [grpc.status.FAILED_PRECONDITION, 'offline'],
    [grpc.status.NOT_FOUND, 'offline'],
    [grpc.status.RESOURCE_EXHAUSTED, 'back-off'],
    [grpc.status.PERMISSION_DENIED, 'back-off'],
    [grpc.status.UNAUTHENTICATED, 'back-off'],
    [grpc.status.CANCELLED, 'cancelled'],
    [grpc.status.UNAVAILABLE, 'retry'],
  ];
  for (const [code, kind] of cases) {
    assert.equal(classifyEnd(code, false), kind, `code ${code}`);
  }
  assert.equal(classifyEnd(grpc.status.OK, true), 'offline');
});
