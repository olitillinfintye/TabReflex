import { Bomb, Brain, CircleHelp, Copy, Hand, House, LogOut, Maximize, Minimize, Smartphone, Users, Volume2, VolumeX, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { muted, playClick, setMuted, unlockAudio } from './audio.ts';
import { actions, toast, useGame } from './game.ts';

export type Popup = 'help' | 'invite' | 'leave' | null;

export function copy(text: string, code: string) {
  // The clipboard only exists on HTTPS, so home Wi-Fi play falls back to reading the code aloud.
  if (!navigator.clipboard) return toast(`Use room code ${code}`);
  navigator.clipboard.writeText(text).then(() => toast('Copied!'), () => toast(`Use room code ${code}`));
}

/** Top bar shown everywhere except during play. */
export function TopBar({ open }: { open: (p: Popup) => void }) {
  const { room } = useGame();
  const [quiet, setQuiet] = useState(muted);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const update = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);

  return (
    <header>
      {!room ? (
        <button className="tool" onClick={() => { playClick(); open('help'); }}><CircleHelp />How to play</button>
      ) : room.roomId ? (
        <button className="tool" onClick={() => { playClick(); open('leave'); }}><LogOut />Leave</button>
      ) : (
        <button className="tool" onClick={() => { playClick(); actions.leave(); }}><House />Home</button>
      )}
      <div className="tools">
        <button
          className="tool square" aria-label={quiet ? 'Turn sound on' : 'Mute sound'}
          onClick={() => { unlockAudio(); setMuted(!quiet); setQuiet(!quiet); playClick(); }}
        >
          {quiet ? <VolumeX /> : <Volume2 />}
        </button>
        {document.fullscreenEnabled && (
          <button
            className="tool square" aria-label={full ? 'Exit fullscreen' : 'Fullscreen'}
            onClick={() => {
              playClick();
              (full ? document.exitFullscreen() : document.documentElement.requestFullscreen())
                .catch(() => toast('Fullscreen is unavailable in this browser.'));
            }}
          >
            {full ? <Minimize /> : <Maximize />}
          </button>
        )}
      </div>
    </header>
  );
}

const RULES = [
  { Icon: Users, title: 'Gather your crew', body: 'Host a table and share the code or QR. Each of the 2–10 players joins on their own phone.' },
  { Icon: Smartphone, title: 'Pick your icon', body: 'Every icon has one owner. Choose yours, tap Ready and lay all phones face up within reach.' },
  { Icon: Hand, title: 'Watch every phone', body: 'Your icon can appear on any screen. Tap that phone before the ring runs out. Let others tap theirs.' },
  { Icon: Bomb, title: 'Beat the fuse', body: 'Each hit speeds up the game. In Bomb mode, one missed icon ends the round for everyone. The host can mix up to three modes.' },
  { Icon: Brain, title: 'Or play Memory Match', body: 'Phones flash in order. When your name comes up, tap them back in the same order. Patterns grow every round.' },
];

export function Dialogs({ popup, close }: { popup: Popup; close: () => void }) {
  const { room, joinOrigin } = useGame();
  if (popup === 'help') {
    return (
      <Modal title="How to play" close={close}>
        {RULES.map(({ Icon, title, body }) => (
          <div className="rule" key={title}><b><Icon /></b><div><h3>{title}</h3><p>{body}</p></div></div>
        ))}
        <button className="btn yellow wide" onClick={() => { playClick(); close(); }}>Got it!</button>
      </Modal>
    );
  }
  if (popup === 'invite' && room) {
    const url = `${joinOrigin}/${room.roomId}`;
    return (
      <Modal title="Join the table" close={close}>
        <QRCodeSVG className="qr" value={url} size={220} marginSize={3} />
        <h3 className="bigcode">{room.roomId}</h3>
        <p>Scan the QR code or enter the room code on another phone.</p>
        <button className="btn yellow wide" onClick={() => { playClick(); copy(url, room.roomId); }}><Copy />Copy invite link</button>
      </Modal>
    );
  }
  if (popup === 'leave' && room) {
    return (
      <Modal title="Leave table?" close={close}>
        <p>Your icon will become available to other players.</p>
        <button className="btn red wide" onClick={() => { close(); actions.leave(); }}>Leave table</button>
        <button className="plain" onClick={close}>Stay</button>
      </Modal>
    );
  }
  return null;
}

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { toast: note } = useGame();
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={close} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="paper dialog">
        <button className="tool square close" aria-label="Close" onClick={() => { playClick(); close(); }}><X /></button>
        <h2>{title}</h2>
        {children}
      </div>
      {note && <div role="status" className="notice">{note.text}</div>}
    </dialog>
  );
}
