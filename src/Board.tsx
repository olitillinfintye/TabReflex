import { useEffect, useState, type CSSProperties } from 'react';
import { iconInfo } from '../shared/icons.ts';
import { START_LIVES } from '../shared/rules.ts';
import type { PublicPlayer, RoomSnapshot, RoundResult } from '../shared/types.ts';
import { BrushX, Burst, Dynamite, Explosion, Eyes, FuseRing } from './art.tsx';
import { actions, useGame, type HitFlash, type LiveTarget } from './game.ts';
import { HeroIcon } from './HeroIcon.tsx';

const color = (c: string) => ({ '--c': c }) as CSSProperties;

export function Countdown({ room }: { room: RoomSnapshot }) {
  const n = room.countdown ?? 1;
  return (
    <div className="stage countdown">
      <div key={n} className="splat">
        <Burst spikes={16} depth={0.3} seed={4}><span className="ink">{n}!</span></Burst>
      </div>
      <p className="heading tilt">{n === 1 ? 'Here it comes…' : 'Get ready… tick… tick…'}</p>
      <p className="ribbon big">Place all phones flat on the table!</p>
      <Dynamite />
      <b className="ink sizzle">Sizzle!</b>
    </div>
  );
}

const Hearts = ({ lives }: { lives: number }) => (
  <span className="hearts" aria-label={`${lives} lives left`}>
    {Array.from({ length: START_LIVES }, (_, i) => <span key={i} className={i < lives ? '' : 'lost'}><HeroIcon id="heart" /></span>)}
  </span>
);

function Clock({ endsAt }: { endsAt: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, []);
  return <>{Math.max(0, Math.ceil((endsAt - performance.now()) / 1000))}s left</>;
}

/** Everything a phone shows while the round runs. The whole screen is one tap target. */
export function Board({ room, self }: { room: RoomSnapshot; self: PublicPlayer }) {
  const { me, targets, hit, penalty } = useGame();
  const mine = targets.find((t) => t.deviceId === me);
  return (
    <div className="stage touch" onPointerDown={(e) => { e.preventDefault(); actions.tap(); }}>
      {mine ? <Active key={mine.sequenceId} t={mine} />
        : penalty ? <Penalty room={room} />
        : hit ? <Hit key={hit.seq} hit={hit} />
        : <Idle room={room} self={self} />}
    </div>
  );
}

function Active({ t }: { t: LiveTarget }) {
  return (
    <div
      className="active"
      style={{ ...color(t.golden ? '#f5b800' : iconInfo(t.iconId).color), '--urgent': `${t.visualMs * 0.7 - t.elapsedMs}ms` } as CSSProperties}
    >
      <div className="rays" />
      <p className="ribbon corner">{t.golden ? <>Golden icon!<br />Double points!</> : <>Turn {t.turn + 1}!<br />Fuse is burning!</>}</p>
      <div className="bomb">
        <FuseRing startedAt={t.startedAt} durationMs={t.visualMs} />
        <HeroIcon id={t.iconId} sticker className="bomb-icon" />
      </div>
      <div className="shout"><Burst spikes={20} depth={0.22} seed={6}><span className="ink">Tap your icon! Quick!</span></Burst></div>
    </div>
  );
}

const WORDS = ['Pow!', 'Zap!', 'Bam!', 'Wham!', 'Smack!', 'Thwack!'];

const Hit = ({ hit }: { hit: HitFlash }) => (
  <div className="hit" style={color(iconInfo(hit.iconId).color)}>
    <div className="shock" />
    <Burst fill="#ffc928" spikes={18} depth={0.28} seed={9}><span className="ink">{WORDS[hit.seq % WORDS.length]}</span><small>{hit.ms}ms</small></Burst>
  </div>
);

function Penalty({ room }: { room: RoomSnapshot }) {
  const penalty = useGame().penalty!;
  const who = room.players.find((p) => p.id === penalty.playerId);
  if (!who?.iconId) return null;
  return (
    <div className="penalty">
      <HeroIcon id={who.iconId} sticker className="penalty-icon" />
      <p className="ribbon big">
        {who.name} {penalty.reason === 'MISTAP' ? 'loses out: wrong phone!' : 'missed!'}
      </p>
      {penalty.mode === 'lives'
        ? penalty.livesLeft ? <Hearts lives={penalty.livesLeft} /> : <b className="ink out">Out!</b>
        : <b className="ink out">{penalty.points || 'No'} points</b>}
    </div>
  );
}

function Idle({ room, self }: { room: RoomSnapshot; self: PublicPlayer }) {
  const { scoreEndsAt } = useGame();
  const { mode } = room.config;
  const out = mode === 'lives' && self.lives === 0;
  return (
    <div className="idle">
      <div className="idle-corner">
        {self.iconId && <HeroIcon id={self.iconId} />}
        {mode === 'lives' && <Hearts lives={self.lives} />}
        {mode === 'score' && <b>{self.score}</b>}
      </div>
      <Eyes />
      <p className="idle-box">{out ? <>You’re out!<br />Your phone still plays.</> : <>Wait for your icon…<br />Don’t blink!</>}</p>
      <p className="idle-note">Turn {room.turn + 1} • {scoreEndsAt !== null ? <Clock endsAt={scoreEndsAt} /> : 'Watch the table!'}</p>
    </div>
  );
}

const verdict = (turns: number) => (turns >= 18 ? 'Epic!' : turns >= 10 ? 'Great!' : turns >= 5 ? 'Nice!' : 'Ouch!');

export function Over({ room, result }: { room: RoomSnapshot; result: RoundResult }) {
  const { me } = useGame();
  // Hands are still flying when the bomb goes off, so the buttons arrive a moment later.
  const [armed, setArmed] = useState(false);
  useEffect(() => { const t = setTimeout(() => setArmed(true), 1400); return () => clearTimeout(t); }, []);

  const find = (id: string | null | undefined) => result.leaderboard.find((r) => r.id === id);
  const loser = find(result.loserId);
  const winner = find(result.winnerId);
  const quick = find(result.fastest?.playerId);
  const star = winner ?? loser;
  const ranked = result.mode === 'score' || result.mode === 'lives';
  const host = room.hostId === me;
  const ready = room.players.filter((p) => p.ready && p.connection === 'CONNECTED').length;

  return (
    <div className="stage over">
      <div className="rays" style={color('#d92b1c')} />
      <div className="flash" />
      <main className="column">
        <h1 className="ink kaboom">{result.mode === 'score' ? 'Time’s up!' : 'Kaboom!'}<small>Round over!</small></h1>
        {star && (
          <div className="blast">
            <Explosion />
            <div className="blast-tile" style={color(iconInfo(star.iconId).color)}>
              <HeroIcon id={star.iconId} sticker />
              {!winner && <BrushX />}
            </div>
            <Burst spikes={18} depth={0.18} seed={8} className="blast-say" fill={winner ? '#ffc928' : undefined}>
              {winner ? `${winner.name} wins!`
                : result.reason === 'MISTAP' ? `Wrong phone! ${star.name} pays!`
                : `${star.name} missed their icon!`}
            </Burst>
          </div>
        )}
        <section className="paper stats">
          <p>Survived: <b>{result.turns} {result.turns === 1 ? 'turn' : 'turns'}</b>! ({verdict(result.turns)})</p>
          <p>Fastest: {result.fastest && quick ? <><b>{result.fastest.ms}ms</b> ({quick.name} • {iconInfo(quick.iconId).label})</> : 'nobody!'}</p>
          {loser && !ranked && <p>Loser: <b>{loser.name}</b></p>}
          {ranked && (
            <ol>
              {result.leaderboard.map((r) => (
                <li key={r.id}>
                  <span className="row-icon" style={{ background: iconInfo(r.iconId).color }}><HeroIcon id={r.iconId} /></span>
                  <span className="row-name">{r.name}</span>
                  <b>{result.mode === 'score' ? `${r.score} pts` : `${r.hits} hits`}</b>
                </li>
              ))}
            </ol>
          )}
        </section>
        <div className={`over-actions ${armed ? 'armed' : ''}`} inert={!armed}>
          {host ? (
            <>
              <button className="btn" disabled={ready < 2} onClick={actions.start}>{ready < 2 ? 'Waiting for players…' : 'Rematch!'}</button>
              <button className="btn" onClick={actions.reset}>Back to lobby</button>
            </>
          ) : (
            <>
              <p className="ribbon">Waiting for the host…</p>
              <button className="link" onClick={actions.leave}>Leave table</button>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
