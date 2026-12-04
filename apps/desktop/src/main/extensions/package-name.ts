/**
 * An extension's name before it's loaded, as Chromium will have it: a `__MSG_key__` in it is from the package's own messages, in Chord's
 * language, then that language without its region, then the package's default.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Messages = Record<string, { message?: unknown; placeholders?: Record<string, { content?: unknown }> }>;

/** A folder's name in `_locales`, and nothing else: `default_locale` is whatever the extension wrote. */
const isLocale = (name: unknown): name is string => typeof name === 'string' && /^[a-z]{2,3}(_[a-z\d]{2,8})*$/i.test(name);

const lowered = <T>(record: Record<string, T> | undefined) => new Map(Object.entries(record ?? {}).map(([key, value]) => [key.toLowerCase(), value]));

function messagesIn(dir: string, locale: string): ReturnType<typeof lowered<Messages[string]>> | null {
  try {
    return lowered(JSON.parse(readFileSync(join(dir, '_locales', locale, 'messages.json'), 'utf8').replace(/^\s+/, '')) as Messages);
  } catch {
    return null;
  }
}

export function packageName(dir: string, manifest: Readonly<Record<string, unknown>>, language: string): string {
  const name = typeof manifest['name'] === 'string' ? manifest['name'] : '';
  if (!name.includes('__MSG_')) return name;
  const own = language.replaceAll('-', '_').split('_');
  const locales = [...own.keys()].map((i) => own.slice(0, own.length - i).join('_'));
  const catalogs = [...locales, manifest['default_locale']].filter(isLocale).map((locale) => messagesIn(dir, locale));
  return name.replace(/__MSG_([\w@]+)__/g, (whole, key: string) => {
    for (const catalog of catalogs) {
      const entry = catalog?.get(key.toLowerCase());
      if (typeof entry?.message !== 'string') continue;
      const places = lowered(entry.placeholders);
      return entry.message.replace(/\$([\w@]+)\$/g, (_, place: string) => String(places.get(place.toLowerCase())?.content ?? ''));
    }
    return whole;
  });
}
