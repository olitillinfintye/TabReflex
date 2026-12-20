import { Check, Crown, X } from 'lucide-react';
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { iconInfo } from '../shared/icons.ts';
import type { MemoryView, PublicPlayer, RoomSnapshot, RoundResult } from '../shared/types.ts';
import { HostButtons } from './Board.tsx';
import { actions, useGame } from './game.ts';
import { HeroIcon } from './HeroIcon.tsx';

const tint = (color: string) => ({ '--color': color }) as CSSProperties;

/** Every phone during a Memory Match. The whole table wears the active player's colour. */
export function MemoryBoard({ room, self }: { room: RoomSnapshot; self: PublicPlayer }) {
  const { flash, wait } = useGame();
  const game = room.memory!;
  const active = room.players.find((p) => p.id === game.activeId);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.repeat || (e.code !== 'Space' && e.code !== 'Enter')) return;
      e.preventDefault();
      actions.tapMemory();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  return (
    <div
      className="arena memory" role="button" style={tint(active?.iconId ? iconInfo(active.iconId).color : '#536686')}
      aria-label={room.state === 'PLAYER_RECALL' ? 'Tap if this phone is next' : 'Watch the pattern'}
      onPointerDown={(e) => { e.preventDefault(); actions.tapMemory(e.timeStamp); }}
    >
      <Screen room={room} game={game} active={active} self={self} />
      {flash && active?.iconId && (
        <div className="target lit" key={flash.id}>
          <i className="wave" />
          <HeroIcon id={active.iconId} large />
          {flash.word && <div className="tap">{flash.word}</div>}
        </div>
      )}
      {wait !== null && !flash && <div className="wait" key={wait}><b>Wait!</b></div>}
    </div>
  );
}

function Screen({ room, game, active, self }: { room: RoomSnapshot; game: MemoryView; active?: PublicPlayer; self: PublicPlayer }) {
  const id = active?.iconId;
  if (room.state === 'TURN_PAUSED' || !id) {
    return (
      <Frame id={id}>
        <div className="strap">{active?.connection === 'RECONNECTING' ? `Waiting for ${active.name}…` : 'Waiting for phones…'}</div>
      </Frame>
    );
  }
  if (room.state === 'TURN_ANNOUNCE') {
    return (
      <div className="target announce" key={game.turnId}>
        <div className="turn">Round {game.round}{game.rounds && `/${game.rounds}`} · {game.length} steps</div>
        <div className="splat"><HeroIcon id={id} large dark={false} /></div>
        <div className="strap">{active.name}’s turn!</div>
        <div className="tap">Watch closely!</div>
      </div>
    );
  }
  if (room.state === 'TURN_SUCCESS') {
    return (
      <div className="target verdict">
        <Check className="mark" aria-label="Correct" />
        <div className="strap">Nailed it! {game.length} steps!</div>
      </div>
    );
  }
  if (room.state === 'TURN_MISS') {
    const { reason, expectedId } = game.result ?? {};
    const here = expectedId === self.id;
    return (
      <div className={`target verdict hazard ${here ? 'here' : ''}`}>
        <X className="mark" aria-label="Missed" />
        <div className="strap">
          {reason === 'DISCONNECTED' ? `${active.name} dropped out!` : reason === 'TIMEOUT' ? `Too slow, ${active.name}!` : `Zap! ${active.name} missed!`}
        </div>
        {here && <div className="tap">This one was next!</div>}
      </div>
    );
  }
  const recall = room.state === 'PLAYER_RECALL';
  return (
    <Frame id={id} timed={recall}>
      <div className="pips" aria-label={`${game.step} of ${game.length} steps`}>
        {recall && Array.from({ length: game.length }, (_, i) => <i key={i} className={i < game.step ? 'done' : ''} />)}
      </div>
      {recall ? <div className="go">{active.name}, your turn!</div> : <div className="dim">Watch the pattern</div>}
      {!self.lives ? <div className="note">You’re out! Keep your phone on the table: it’s a game tile.</div>
        : game.rounds !== null && <div className="note">{self.score} pts</div>}
    </Frame>
  );
}

/** Dark centre with a coloured border. During recall the border shrinks as time runs out. */
function Frame({ id, timed = false, children }: { id?: PublicPlayer['iconId']; timed?: boolean; children: ReactNode }) {
  const { room, recallEndsAt } = useGame();
  const ref = useRef<HTMLDivElement>(null);
  const total = room?.memory?.recallMs;
  useEffect(() => {
    const el = ref.current!;
    if (!timed || !total || recallEndsAt === null) { el.style.setProperty('--left', '1'); return; }
    let raf = 0;
    const frame = () => {
      const left = Math.min(1, Math.max(0, (recallEndsAt - performance.now()) / total));
      el.style.setProperty('--left', String(left));
      if (left) raf = requestAnimationFrame(frame);
    };
    frame();
    return () => cancelAnimationFrame(raf);
  }, [timed, total, recallEndsAt]);
  return (
    <div className="frame" ref={ref}>
      <div>{id && <HeroIcon id={id} large dark={false} />}{children}</div>
    </div>
  );
}

export function MemoryOver({ room, result }: { room: RoomSnapshot; result: RoundResult }) {
  const { variant, rounds, longest } = result.memory!;
  const winner = result.leaderboard.find((r) => r.id === result.winnerId);
  return (
    <section className="over" style={tint(winner ? iconInfo(winner.iconId).color : '#9438ec')}>
      <h2>Winner!</h2>
      {winner && (
        <div className="champion">
          <Crown aria-hidden fill="currentColor" />
          <div className="splat"><HeroIcon id={winner.iconId} dark={false} /></div>
        </div>
      )}
      <div className="summary">
        <h3>{winner?.name ?? 'Nobody'} wins!</h3>
        <div className="stats">
          <div><span>Longest pattern</span><strong>{longest || '—'}</strong></div>
          <div><span>Rounds</span><strong>{rounds}</strong></div>
        </div>
        <ol className="board">
          {result.leaderboard.map((r) => (
            <li key={r.id} className="player">
              <b style={{ background: iconInfo(r.iconId).color }}><HeroIcon id={r.iconId} /></b>
              <strong>{r.name}<small>{r.accuracy === undefined ? 'No turn yet' : `${r.accuracy}% right`}</small></strong>
              <em>{variant === 'marathon' ? `${r.score} pts` : r.longest ? `${r.longest} steps` : '—'}</em>
            </li>
          ))}
        </ol>
        <HostButtons room={room} />
      </div>
    </section>
  );
}
