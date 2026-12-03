/** What only to-cloud.ts can make (S23), for tests that drive a cloud app's session by itself. */
import type { SessionEvents, SessionImage, ToolOutput } from '../../src/main/assistant/adapter';
import { resultForCloud, toCloud, type CloudMessage, type CloudResult } from '../../src/main/assistant/to-cloud';

export async function cloudMessage(text: string, images: readonly SessionImage[] = []): Promise<CloudMessage> {
  const thread = { id: 't', chordId: 'c', title: '', provider: 'claude' as const, model: null, providerSessionId: null, scope: 'ask' as const, createdAt: 0, updatedAt: 0, lastUsedAt: 0 };
  const request = { id: 'm', threadId: 't', createdAt: 0, body: { role: 'user' as const, text, attachments: [] } };
  return (await toCloud({ app: 'claude', thread, request, images, earlier: [], ticked: new Set(), pages: 'every', kept: [], now: 1, save: async () => undefined }))!;
}

/** A tool's answers as a cloud app gets them, with nothing kept from it. */
export const cloudEvents = (events: SessionEvents<ToolOutput>): SessionEvents<CloudResult> => ({ ...events, onTool: async (...call) => resultForCloud(await events.onTool(...call), [], []) });
