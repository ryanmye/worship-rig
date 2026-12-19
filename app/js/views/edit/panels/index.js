// Panel modules the Edit core registers (views/edit/CONTRACT.md §2). D64 (2.0.2): only the ones the v6 Edit still
// mounts (views/v6/edit/edit.js: the library column, the song header and the Song panel); the classic sound, drone,
// effects, master and bottom panels went with the classic Edit (the v6 Edit has its own).
import song from './song.js';
import songHeader from './song-header.js';
import setlist from './setlist.js';

export default [song, songHeader, setlist];
