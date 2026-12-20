import { Bomb, Brain, Heart, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { iconInfo } from '../shared/icons.ts';
import { START_LIVES } from '../shared/rules.ts';
import type { PublicPlayer, RoomSnapshot, RoundResult } from '../shared/types.ts';
import { playClick } from './audio.ts';
import { actions, useGame, type LiveTarget } from './game.ts';
import { HeroIcon } from './HeroIcon.tsx';

const tint = (color: string) => ({ '--color': color }) as CSSProperties;

const Hearts = ({ lives }: { lives: number }) => (
  <div className="hearts" role="img" aria-label={`${lives} lives left`}>
    {Array.from({ length: START_LIVES }, (_, i) => <Heart key={i} className={i < lives ? '' : 'lost'} />)}
  </div>
);

export function Countdown({ room, self }: { room: RoomSnapshot; self: PublicPlayer }) {
  const n = room.countdown ?? 1;
  return (
    <div className="arena">
      <div className="countdown">
        <div className="strap">{room.roomId ? 'Phones flat on the table!' : 'Solo practice'}</div>
        <div className="splat" key={n}><b>{n}!</b></div>
        {room.memory ? <div className="watch"><Brain /> Memory Match!</div> : self.iconId && <div className="watch"><HeroIcon id={self.iconId} dark={false} /> Watch for {iconInfo(self.iconId).label}!</div>}
      </div>
    </div>
  );
}

/** Everything a phone shows while the round runs. The whole screen is one tap target. */
export function Board({ room, self }: { room: RoomSnapshot; self: PublicPlayer }) {
  const { me, targets, hit, penalty } = useGame();
  const mine = targets.find((t) => t.deviceId === me);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.repeat || (e.code !== 'Space' && e.code !== 'Enter')) return;
      e.preventDefault();
      actions.tap();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  return (
    <div
      className="arena" role="button" aria-label={mine ? `Tap ${iconInfo(mine.iconId).label}` : 'Wait for your icon'}
      onPointerDown={(e) => { e.preventDefault(); actions.tap(e.timeStamp); }}
    >
      {mine ? <Target key={mine.sequenceId} t={mine} /> : penalty ? <Penalty room={room} /> : <Idle room={room} self={self} />}
      {hit !== null && !mine && <div className="flash" key={hit}><b>Pow!</b></div>}
    </div>
  );
}

function Target({ t }: { t: LiveTarget }) {
  const ring = useRef<SVGCircleElement>(null);
  // Driven by elapsed time, not frame count, so a phone in low-power mode still finishes with the server.
  useEffect(() => {
    let raf = 0;
    const frame = () => {
      const burnt = Math.min(1, Math.max(0, (performance.now() - t.startedAt) / t.visualMs));
      ring.current!.style.strokeDashoffset = String(burnt);
      if (burnt < 1) raf = requestAnimationFrame(frame);
    };
    frame();
    return () => cancelAnimationFrame(raf);
  }, [t]);

  return (
    <div
      className={`target ${t.golden ? 'gold' : ''}`}
      style={{ ...tint(t.golden ? '#ffc400' : iconInfo(t.iconId).color), '--urgent': `${t.visualMs * 0.7 - t.elapsedMs}ms` } as CSSProperties}
    >
      <div className="turn">{t.golden ? 'Golden! Double points' : `Turn ${t.turn + 1}`}</div>
      <div className="fuse">
        <svg viewBox="0 0 100 100" className="timer">
          <circle cx="50" cy="50" r="47" stroke="#090d16" opacity="0.38" />
          <circle ref={ring} cx="50" cy="50" r="47" pathLength="1" strokeDasharray="1" stroke="white" />
        </svg>
        <HeroIcon id={t.iconId} large dark={t.golden || undefined} />
      </div>
      <div className="tap">{t.expired ? 'Time’s up!' : 'Tap!'}</div>
    </div>
  );
}

function Penalty({ room }: { room: RoomSnapshot }) {
  const penalty = useGame().penalty!;
  const who = room.players.find((p) => p.id === penalty.playerId);
  if (!who?.iconId) return null;
  return (
    <div className="target penalty" style={tint('#ff8a00')}>
      <HeroIcon id={who.iconId} large dark={false} />
      <div className="strap">{who.name} {penalty.reason === 'MISTAP' ? 'pays: wrong phone!' : 'missed!'}</div>
      {penalty.livesLeft !== null && (penalty.livesLeft ? <Hearts lives={penalty.livesLeft} /> : <div className="tap">Out!</div>)}
      {penalty.points !== null && <div className="tap">{penalty.points || 'No'} points</div>}
    </div>
  );
}

function Clock({ endsAt }: { endsAt: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, []);
  return <div className="clock">{Math.max(0, Math.ceil((endsAt - performance.now()) / 1000))}s</div>;
}

function Idle({ room, self }: { room: RoomSnapshot; self: PublicPlayer }) {
  const { scoreEndsAt } = useGame();
  const { modes } = room.config;
  return (
    <div className="idle">
      {self.iconId && <HeroIcon id={self.iconId} dark={false} />}
      {modes.includes('lives') && <Hearts lives={self.lives} />}
      {modes.includes('lives') && !self.lives && <div className="out">You’re out!<br />Your phone still plays.</div>}
      {modes.includes('score') && <div className="score">{self.score}</div>}
      {scoreEndsAt !== null && <Clock endsAt={scoreEndsAt} />}
    </div>
  );
}

export function Over({ room, result }: { room: RoomSnapshot; result: RoundResult }) {
  const find = (id?: string | null) => result.leaderboard.find((r) => r.id === id);
  const solo = !room.roomId;
  const winner = find(result.winnerId);
  const loser = find(result.loserId);
  const star = winner ?? loser;
  const quick = find(result.fastest?.playerId);

  return (
    <section className="over" style={tint(star ? iconInfo(star.iconId).color : '#f22b15')}>
      <div className="boom" />
      <h2>{result.reason === 'TIME_UP' ? 'Time’s up!' : 'Kaboom!'}</h2>
      <div className="strap">{winner && loser && result.modes.includes('bomb') ? `${loser.name} blew up!` : 'Round over!'}</div>
      {star && <div className={winner ? 'won' : 'lost'}><HeroIcon id={star.iconId} />{!winner && <X />}</div>}
      <div className="summary">
        <h3>
          {solo ? 'Your fuse ran out!'
            : winner ? `${winner.name} wins!`
            : star && (result.reason === 'MISTAP' ? `Wrong phone! ${star.name} pays!` : `${star.name} missed!`)}
        </h3>
        <div className="stats">
          <div><span>Hits</span><strong>{result.turns}</strong></div>
          <div>
            <span>Fastest tap</span>
            <strong>{result.fastest ? `${result.fastest.ms} ms` : '—'}</strong>
            {quick && !solo && <small>{quick.name}</small>}
          </div>
        </div>
        {winner && (
          <ol className="board">
            {result.leaderboard.map((r) => (
              <li key={r.id} className="player">
                <b style={{ background: iconInfo(r.iconId).color }}><HeroIcon id={r.iconId} /></b>
                <strong>{r.name}</strong>
                <em>{result.modes.includes('score') ? `${r.score} pts` : `${r.hits} hits`}</em>
              </li>
            ))}
          </ol>
        )}
        <HostButtons room={room} />
      </div>
    </section>
  );
}

/** Rematch, switch game, back to lobby. Shared by both games. */
export function HostButtons({ room }: { room: RoomSnapshot }) {
  const { me } = useGame();
  // Hands are still flying when a round ends, so the buttons arrive a moment later.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setArmed(true), 1200);
    return () => clearTimeout(t);
  }, []);
  const solo = !room.roomId;
  const memory = !!room.result?.memory;
  const canStart = solo || room.players.filter((p) => p.ready && p.connection === 'CONNECTED').length > 1;

  return (
    <div className={`buttons ${armed ? 'armed' : ''}`} inert={!armed}>
      {room.hostId !== me ? <p>Waiting for the host…</p> : (
        <>
          <button className="btn yellow wide" disabled={!canStart} onClick={() => { playClick(); actions.start(); }}>
            {canStart ? <><RotateCcw />{solo ? 'Try again' : 'Rematch'}</> : 'Waiting for players'}
          </button>
          {!solo && canStart && (
            <button className="btn swap wide" onClick={() => { playClick(); actions.switchGame(memory ? 'reflex' : 'memory'); }}>
              {memory ? <><Bomb />Play Reflex</> : <><Brain />Play Memory</>}
            </button>
          )}
          <button className="plain" onClick={() => { playClick(); actions.reset(); }}>{solo ? 'Change icon' : 'Back to lobby'}</button>
        </>
      )}
    </div>
  );
}
