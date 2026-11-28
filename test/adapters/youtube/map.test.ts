import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapYouTubeChat } from '../../../src/adapters/youtube/map.ts';

const CHANNEL = 'UCaaaaaaaaaaaaaaaaaaaaaa';
const RECEIVED = Date.parse('2026-11-28T23:00:00Z');
const noBots = () => false;

/** A text message as StreamList delivers it (proto field names, enums as strings). */
function message(
  overrides: {
    snippet?: Record<string, unknown>;
    author?: Record<string, unknown>;
  } = {},
) {
  return {
    id: 'msg-1',
    snippet: {
      type: 'TEXT_MESSAGE_EVENT',
      published_at: '2026-11-28T22:59:30Z',
      display_message: 'hello o7',
      ...overrides.snippet,
    },
    author_details: {
      channel_id: 'UCviewerviewerviewerview',
      display_name: '@SomeViewer',
      profile_image_url: 'https://yt3.ggpht.com/avatar',
      is_chat_owner: false,
      is_chat_moderator: false,
      is_chat_sponsor: false,
      ...overrides.author,
    },
  };
}

test('a text message becomes a chat message', () => {
  assert.deepEqual(mapYouTubeChat(message(), CHANNEL, noBots, RECEIVED), {
    type: 'chat',
    platform: 'youtube',
    channel: CHANNEL,
    id: 'msg-1',
    userId: 'UCviewerviewerviewerview',
    login: 'UCviewerviewerviewerview',
    name: 'SomeViewer',
    color: null,
    avatarUrl: 'https://yt3.ggpht.com/avatar',
    roles: [],
    isBot: false,
    text: 'hello o7',
    parts: [{ kind: 'text', text: 'hello o7' }],
    timestamp: Date.parse('2026-11-28T22:59:30Z'),
  });
});

test('owner, moderator and member map to roles, highest first', () => {
  const chat = mapYouTubeChat(
    message({
      author: {
        is_chat_sponsor: true,
        is_chat_moderator: true,
        is_chat_owner: true,
      },
    }),
    CHANNEL,
    noBots,
    RECEIVED,
  );
  assert.deepEqual(chat?.roles, ['broadcaster', 'mod', 'sub']);
});

test('known bots are flagged by display name', () => {
  const chat = mapYouTubeChat(
    message({ author: { display_name: '@Nightbot' } }),
    CHANNEL,
    (name) => name.toLowerCase() === 'nightbot',
    RECEIVED,
  );
  assert.equal(chat?.isBot, true);
});

test('non-text events are ignored', () => {
  for (const type of ['SUPER_CHAT_EVENT', 'TOMBSTONE', 'CHAT_ENDED_EVENT']) {
    assert.equal(
      mapYouTubeChat(message({ snippet: { type } }), CHANNEL, noBots, RECEIVED),
      null,
      type,
    );
  }
});

test('messages missing required fields are ignored', () => {
  const broken = [
    message({ snippet: { display_message: '' } }),
    message({ author: { channel_id: '' } }),
    message({ author: { display_name: '@' } }),
    { ...message(), id: '' },
    { id: 'x' },
    null,
  ];
  for (const item of broken) {
    assert.equal(mapYouTubeChat(item, CHANNEL, noBots, RECEIVED), null);
  }
});

test('a non-https avatar is dropped and a bad time falls back to arrival', () => {
  const chat = mapYouTubeChat(
    message({
      author: { profile_image_url: 'http://insecure/avatar' },
      snippet: { published_at: 'not a date' },
    }),
    CHANNEL,
    noBots,
    RECEIVED,
  );
  assert.equal(chat?.avatarUrl, null);
  assert.equal(chat?.timestamp, RECEIVED);
});
