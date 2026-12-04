import { describe, expect, it } from 'vitest';
import { readingName } from '../../src/renderer/shared/site';

describe('what the assistant’s box calls the page it reads', () => {
  it.each([
    ['a site', 'https://www.example.com/a/b', 'A title', 'www.example.com'],
    ['a site with a port', 'http://127.0.0.1:8080/', 'A title', '127.0.0.1:8080'],
    ['a page from disk: its title', 'file:///C:/Users/sam/notes/review.html', '  Design review notes: A café  ', 'Design review notes: A café'],
    ['one without a title: its file’s name, which is what Chromium calls it', 'file:///C:/Users/sam/notes/review.html', 'review.html', 'review.html'],
    ['one from a network folder: never the other computer’s name', 'file://server/share/review.html', 'Notes', 'Notes'],
    ['a title is only its words', 'file:///C:/a/b.html', '<b>Bold</b> 1/2 and 3\\4', '<b>Bold</b> 1/2 and 3\\4'],
  ])('%s', (_what, url, title, name) => expect(readingName({ url, title })).toBe(name));

  it.each([
    ['no title yet', 'file:///C:/Users/sam/notes/review.html', ''],
    ['the address for a title', 'file:///C:/Users/sam/notes/', 'file:///C:/Users/sam/notes/'],
    ['a folder’s listing', 'file:///C:/Users/sam/notes/', 'Index of C:\\Users\\sam\\notes\\'],
    ['a folder’s listing, on macOS and Linux', 'file:///home/sam/notes/', 'Index of /home/sam/notes/'],
    ['with a space in it', 'file:///home/sam/my%20notes/', 'Index of /home/sam/my notes/'],
    ['another folder on the disk', 'file:///C:/a/b.html', 'Saved from D:/Users/sam'],
    ['a path that can’t be decoded', 'file:///home/%E0%A4%A/a.html', ''],
    ['not an address', 'nonsense', 'A title'],
  ])('%s: only “this page”', (_what, url, title) => expect(readingName({ url, title })).toBe('this page'));
});
