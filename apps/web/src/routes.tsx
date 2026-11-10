/**
 * URL ↔ screen. Every addressable screen is a route here, so the back button, refresh and shared
 * links all work; the game itself stays one long-lived instance behind these routes.
 */
import { useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import {
  RouterProvider,
  createBrowserRouter,
  Navigate,
  Outlet,
  useParams,
} from 'react-router';
import { type Screen, game } from './game';

/** Mount the one host element the game draws into, and boot it once. */
function Stage() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (host.current) void game.init(host.current);
  }, []);
  return (
    <div className="wmai-root" ref={host}>
      <Outlet />
    </div>
  );
}

/** A screen that has nothing to render: the card lives in the DOM the game owns. */
function ScreenRoute({ screen, dep }: { screen: Screen; dep: string }) {
  useEffect(() => { void game.applyRoute(screen); }, [dep]);
  return null;
}

function SelectRoute() {
  return <ScreenRoute screen={{ name: 'select' }} dep="select" />;
}

function OnlineRoute() {
  return <ScreenRoute screen={{ name: 'online' }} dep="online" />;
}

function PlayRoute() {
  const { id = '' } = useParams();
  return <ScreenRoute screen={{ name: 'play', id }} dep={`play/${id}`} />;
}

function ResultRoute() {
  const { id = '' } = useParams();
  return <ScreenRoute screen={{ name: 'result', id }} dep={`result/${id}`} />;
}

function CalibrateRoute() {
  const { id = '' } = useParams();
  return <ScreenRoute screen={{ name: 'calibrate', id }} dep={`calibrate/${id}`} />;
}

const router = createBrowserRouter([
  {
    path: '/',
    element: <Stage />,
    children: [
      { index: true, element: <SelectRoute /> },
      { path: 'online', element: <OnlineRoute /> },
      { path: 'play/:id', element: <PlayRoute /> },
      { path: 'play/:id/calibrate', element: <CalibrateRoute /> },
      { path: 'result/:id', element: <ResultRoute /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

export function mount(root: HTMLElement) {
  game.setNavigator((to, replace) => void router.navigate(to, { replace }));

  /* `?song=demo` / `?adx=<url>` predate the routes; fold them into one on the way in. The router
     snapshotted the address when it was created, so this has to go back through it, not history. */
  const q = new URLSearchParams(location.search);
  const legacy = q.get('adx') ? `url:${q.get('adx')}` : q.get('song') ? `builtin:${q.get('song')}` : '';
  if (legacy) void router.navigate(`/play/${encodeURIComponent(legacy)}${q.has('mute') ? '?mute' : ''}`, { replace: true });
  createRoot(root).render(<RouterProvider router={router} />);
}
