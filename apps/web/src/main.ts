import { mount } from './routes';
import { game } from './game';
import { serial } from './serial';

/* a debug handle: `wmai.audio.currentTime`, `wmai.judge`, `wmai.serial.feed(bytes)`, … */
Object.assign(game, { serial });
(globalThis as unknown as { wmai: typeof game }).wmai = game;

const root = document.getElementById('root');
if (root) mount(root);
