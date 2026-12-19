import '@fontsource/bangers/latin-400.css';
import '@fontsource/barlow-condensed/latin-600-italic.css';
import '@fontsource/barlow-condensed/latin-800-italic.css';
import { createRoot } from 'react-dom/client';
import { Panels } from './art.tsx';
import { Board, Countdown, Over } from './Board.tsx';
import { useGame } from './game.ts';
import { Home, Lobby } from './Lobby.tsx';
import './styles.css';

function Screen() {
  const { room, me, resuming } = useGame();
  if (resuming) return <div className="page"><Panels /><p className="ribbon centre">Getting your seat back…</p></div>;
  const self = room?.players.find((p) => p.id === me);
  if (!room || !self) return <Home />;
  if (room.state === 'LOBBY' || !self.inRound) return <Lobby room={room} />;
  if (room.state === 'COUNTDOWN') return <Countdown room={room} />;
  if (room.state === 'ROUND_OVER' && room.result) return <Over room={room} result={room.result} />;
  return <Board room={room} self={self} />;
}

function App() {
  const { toast, online, room } = useGame();
  return (
    <>
      <Screen />
      <div className="toasts" role="status">
        {!online && room && <p className="toast">Connection lost. Reconnecting…</p>}
        {toast && <p key={toast.id} className="toast">{toast.text}</p>}
      </div>
    </>
  );
}

// Long-press menus and pinch zoom would interrupt play.
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('gesturestart', (e) => e.preventDefault());

createRoot(document.getElementById('root')!).render(<App />);
