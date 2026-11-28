import { sortRoles } from '../../roles.ts';
import type { ChatMessage, Role } from '../../types.ts';

const TEXT_MESSAGE = 'TEXT_MESSAGE_EVENT';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const asText = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

function rolesFrom(author: Record<string, unknown>): readonly Role[] {
  const roles: Role[] = [];
  if (author.is_chat_owner === true) roles.push('broadcaster');
  if (author.is_chat_moderator === true) roles.push('mod');
  // YouTube calls channel members "sponsors"
  if (author.is_chat_sponsor === true) roles.push('sub');
  return sortRoles(roles);
}

/**
 * A StreamList text message as a ChatMessage, or null if it isn't one.
 * `channel` is the streamer's UC… ID: the message itself only carries the chat ID.
 */
export function mapYouTubeChat(
  item: unknown,
  channel: string,
  isKnownBot: (name: string) => boolean,
  receivedAt: number,
): ChatMessage | null {
  if (!isRecord(item) || !isRecord(item.snippet)) return null;
  if (!isRecord(item.author_details)) return null;
  const snippet = item.snippet;
  const author = item.author_details;
  if (snippet.type !== TEXT_MESSAGE) return null;

  const id = asText(item.id);
  const userId = asText(author.channel_id);
  // YouTube display names are handles: "@someone"
  const name = asText(author.display_name)?.replace(/^@/, '') || null;
  const text = asText(snippet.display_message);
  if (!id || !userId || !name || !text) return null;

  const avatar = asText(author.profile_image_url);
  const sentAt = Date.parse(asText(snippet.published_at) ?? '');

  return {
    type: 'chat',
    platform: 'youtube',
    channel,
    id,
    userId,
    // YouTube has no account name, so the channel ID stands in for it
    login: userId,
    name,
    color: null,
    avatarUrl: avatar?.startsWith('https://') ? avatar : null,
    roles: rolesFrom(author),
    isBot: isKnownBot(name),
    text,
    parts: [{ kind: 'text', text }],
    timestamp: Number.isNaN(sentAt) ? receivedAt : sentAt,
  };
}
