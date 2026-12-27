# Changelog

Version numbers follow MAJOR.MINOR.PATCH.
Bump with `npm run bump:patch` (fixes), `npm run bump:minor` (new features) or `npm run bump:major` (big changes),
then add an entry here and build. The version shows in the app header and in the AppImage file name.

## 1.10.0
- Unsupported videos can now be watched in the viewer. For formats the built-in player can't decode (HEVC/H.265, ProRes, MPEG-4, Windows Media and others), the viewer offers "Convert and play": ffmpeg makes an H.264 copy (capped at 1080p, 8-bit, with AAC audio) in the background, with progress, an estimated time left and a Cancel button. The original file is never changed.
- Converted copies are kept so each video is only converted once, and playing resumes from where you stopped as usual. One conversion runs at a time and others wait their turn; closing the viewer doesn't stop it.
- Settings: size limit for converted copies (oldest removed first) and a button to delete them.
- Needs ffmpeg and ffprobe installed.

## 1.9.1
- Fixed thumbnails loading slowly or leaving blank tiles until you scrolled: when the window was busy building a big folder it could unload tiles right after loading them. Every visible tile now loads. On a test library of 650 photos, GIFs and videos the first screen filled in 1 to 3 seconds the first time and about 50 ms afterwards, scrolling stayed at 60 fps.
- Videos are checked before the full-screen player opens them. Formats the built-in player can't play (for example HEVC, ProRes, MPEG-4, Windows Media) now show a clear message naming the format with an "Open in default player" button, instead of failing inside the window's decoder. Needs ffprobe, which comes with ffmpeg.
- `npm start` now goes through a small launcher that hides Chromium's harmless "Unsupported pixel format" and refresh-rate lines. `npm run debug` (or MV_DEBUG=1) shows everything.
- yt-dlp's unfinished pieces (names like title.f137.mp4 or title.temp.mp4) no longer show up in the library while a download is running.

## 1.9.0
- Select mode: press Select (or Ctrl+click any item) to tick items, Shift+click for a range, Select all. A bar offers Favorite, Unfavorite, Mark read/watched, Mark unread, Move to, Copy to and Trash. Esc leaves select mode.
- Favorites: a heart on every photo, video, folder and book, in the full-screen viewer and in the reader, plus a Favorites view that gathers them from the whole library.
- Progress for videos: the full-screen player remembers where you stopped and resumes there, marks a video Watched near the end, and tiles show a progress bar or a Watched badge. New status filters for videos (unwatched, in progress, watched) and books (unread, in progress, finished). "Continue watching" and "Continue reading" rows appear at the top of the library.
- Arrange yourself: drag items to reorder them (the sort switches to Custom order), or drag them onto a folder card, a folder in the left list or the path bar to move them. Dragging a selection moves all of it.
- Move, copy and trash: moves keep favorites, video positions, reading progress and custom order. Nothing is overwritten (clashing names get "(2)"). Trash asks for confirmation and sends items to your system trash.

## 1.8.1
- "Blocked by the site?" options in the Download dialog: "Try browser impersonation" (yt-dlp, for Cloudflare-style checks) and "Use cookies from my browser" (Firefox, Chrome, Chromium, Brave, Edge, Vivaldi).
- Failed and cancelled downloads have a Retry button, and a Cloudflare failure offers "Retry with impersonation".
- Clearer error messages for Cloudflare blocks, a yt-dlp without impersonation support, and unreadable browser cookies.
- Settings > Download tools: "Install own copy" when yt-dlp or gallery-dl was found on your system, so MediaViewer's copy (which includes impersonation support) is used instead.

## 1.8.0
- New Download button: paste a link, choose Video (yt-dlp) or Images/comic (gallery-dl), tick a destination folder (or create one), and it goes into a queue with progress, cancel and a "Show folder" shortcut. Two downloads run at a time.
- Settings > Download tools: install or update yt-dlp and gallery-dl from their official releases with one click (never automatically), or point to your own copies. Shows ffmpeg status too.
- Cancelled or failed video downloads clean up their half-finished files. Files are dated when downloaded, so "Newest" sorting works.
- Library refreshes while downloads run are throttled so large libraries stay responsive.
- Clear messages for unsupported links, missing tools and failed downloads.

## 1.7.1
- Fixed lag from animated GIFs. Grids (Media and Books) now draw each image once as a small still picture (first frame) instead of keeping every GIF animating and fully decoded.
- GIFs play when you hover over them (can be turned off in Settings). The reader and full-screen viewer still animate them.
- Pictures are prepared a few at a time, and recently shown ones are kept in memory, so scrolling back is instant.
- Lower memory use with very large photos as a side effect.

## 1.7.0
- New Books mode, switched with the Media / Books buttons in the header. Media mode is unchanged.
- Books mode shows each folder with two or more images as a book: cover, title, page count, and reading progress. Search, sort (name, newest, most pages, recently read), and pick a folder on the left to narrow the list.
- Reader: one page at a time, click the left or right side or use the keys to turn pages, left-to-right or right-to-left (manga) reading, fit to screen, width or height, a page slider, and next-book at the end.
- Remembers your page in every book, and which direction you read each in.
- Settings: default reading direction and page fit.

## 1.6.0
- New Settings panel (header button), saved automatically.
- Default action for "Add to library" (Move or Copy), video player command for "Open in default player", preview cache size limit and ffmpeg path, thumbnail fit (fill or whole image).
- Remembers sort, thumbnail size and filter, and can reopen the last folder you were in.
- Preview cache controls moved into Settings. "Reset to defaults" button.
- Errors opening a video in an external player now show a message.

## 1.5.0
- Videos the app can't decode (HEVC, 10-bit and similar) now get a real thumbnail made with your system's ffmpeg, instead of a blank tile. Needs ffmpeg installed.
- Thumbnails are cached in the app's data folder (not your library), reused on later visits, and capped at 200 MB (oldest removed first).
- New "Preview cache" button shows the cache size and clears it.
- Terminal is quiet by default (no decoder warnings). Start with MV_DEBUG=1 to see them again.

## 1.4.0
- New "Add to library" button: choose photos/videos or a whole folder, tick the destination folder in a folder list, and optionally create a new folder there.
- Moves by default (originals are removed from where they were); Copy is one click away. Works across drives.
- Never overwrites: a file with the same name is added as "name (2).ext". A moved folder is tidied away only if it ends up empty.
- Also lets you reorganise inside the library by choosing one of its own folders and moving it somewhere else.

## 1.3.0
- Folder list on the left with expandable subfolders and file counts. Click a folder to open it; the arrow expands or collapses it.
- The main view now shows folders as cards (with a preview photo) and only the files of the open folder, instead of every file at once.
- Path bar above the grid for jumping back up. "Include subfolders" shows everything under the open folder.
- Photos/Videos filter also hides folders with nothing to show. The old "By subfolder" option was removed.

## 1.2.0
- Tiles that can't be decoded show "Can't preview" instead of staying blank.
- Added "Open in default player" in the full-screen viewer, plus a message when a video can't play.

## 1.1.0
- Fixed slowness with thousands of files: thumbnails now load only near the viewport and are released when scrolled away.

## 1.0.0
- First release: pick a folder, scan subfolders, grid of photos and videos, filters, sorting, grouping, full-screen viewer, remembers the folder, auto-refreshes.
