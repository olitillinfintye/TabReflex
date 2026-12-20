import '@fontsource/bangers/latin-400.css';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Board, Countdown, Over } from './Board.tsx';
import { Dialogs, TopBar, type Popup } from './Chrome.tsx';
import { useGame } from './game.ts';
import { Home, Lobby } from './Lobby.tsx';
import { MemoryBoard, MemoryOver } from './Memory.tsx';
import './styles.css';

function App() {
  const { room, me, resuming, toast, online } = useGame();
  const [popup, setPopup] = useState<Popup>(null);
  const self = room?.players.find((p) => p.id === me);
  const playing = !!self?.inRound && room!.state !== 'LOBBY' && room!.state !== 'ROUND_OVER';

  return (
    <main>
      {resuming ? <div className="resume"><div className="strap">Getting your seat back…</div></div>
        : !room || !self ? <Home />
        : room.state === 'LOBBY' || !self.inRound ? <Lobby room={room} self={self} open={setPopup} />
        : room.state === 'COUNTDOWN' ? <Countdown room={room} self={self} />
        : room.state === 'ROUND_OVER' && room.result ? (room.result.memory ? <MemoryOver room={room} result={room.result} /> : <Over room={room} result={room.result} />)
        : room.memory ? <MemoryBoard room={room} self={self} />
        : <Board room={room} self={self} />}
      {!playing && !resuming && <TopBar open={setPopup} />}
      {!playing && <Dialogs popup={popup} close={() => setPopup(null)} />}
      {!online && room?.roomId ? <div role="status" className="notice">Connection lost. Reconnecting…</div>
        : toast && <div role="status" key={toast.id} className="notice">{toast.text}</div>}
    </main>
  );
}

// Long-press menus and pinch zoom would interrupt play.
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('gesturestart', (e) => e.preventDefault());

createRoot(document.getElementById('root')!).render(<App />);
