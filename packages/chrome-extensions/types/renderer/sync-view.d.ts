/**
 * `storage.sync` as a view of `local`, wherever an extension's script runs: its pages, its worker, and its content scripts in
 * a page and in the page's frames (but a blank frame, which has no preload: Electron's own `sync` there).
 *
 * What's kept is `local`'s, as before the view. A change says which area it was by: every write through `sync` puts MARK in
 * `local` in the same call, its value new each time, so a change that comes with MARK is `sync`'s, and any other `local`'s.
 * MARK is shown only to a script that asks `local` for it by name. What Electron's own `sync` holds, written by content scripts in frames before the view, is read
 * under it (`local`'s wins), and goes as it's removed through `sync`.
 *
 * Each call makes all of its calls to Chromium at once, before it returns: they're carried out in order, so what the script
 * asks next, without waiting, comes after all of them. But a read that Electron's own `sync` refuses is asked of `local`
 * again then, so its answer can be of two moments.
 *
 * Self-contained: it's sent into the world as text. Before the library's own script there, and before the extension's.
 */
export declare function viewSyncOnLocal(): void;
