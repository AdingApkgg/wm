import { Game } from './game';
import { serial } from './serial';

const game = new Game();
void game.init(document.body);

/* a debug handle: `wmai.audio.currentTime`, `wmai.judge`, `wmai.serial.feed(bytes)`, … */
Object.assign(game, { serial });
(globalThis as unknown as { wmai: Game }).wmai = game;
