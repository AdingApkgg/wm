import { Game } from './game';

const game = new Game();
void game.init(document.body);

/* a debug handle: `wmai.audio.currentTime`, `wmai.judge`, … */
(globalThis as unknown as { wmai: Game }).wmai = game;
