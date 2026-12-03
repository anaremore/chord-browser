/**
 * For the build (electron.vite.config.ts). A module that two of main's entries load goes in out/main/chunks, and one that finds
 * the app's files from where it is then looks in the wrong place: once, every `chord://` page was missing, and nothing said so.
 * So no chunk may ask where it is. Two things the bundler writes itself may: its own assets, which are beside the chunk
 * (`import.meta.dirname, "./…"`), and its `require` for Node's built-in modules.
 */
export function asksWhereItIs(name: string, code: string): boolean {
  if (!name.startsWith('chunks/')) return false;
  const own = code.replaceAll(/import\.meta\.dirname, "\.\/[^"/]+"/g, '');
  const required = /^chunks\/rolldown-runtime-/.test(name) ? own.replaceAll('createRequire(import.meta.url)', '') : own;
  return /import\.meta\.(dirname|filename|url)\b|\b__(dirname|filename)\b/.test(required);
}
