import { Bomb, Brain, Check, Copy, Crown, Gamepad2, Play, QrCode, RotateCcw, Star, Users } from 'lucide-react';
import { useState } from 'react';
import { ICONS, iconInfo } from '../shared/icons.ts';
import { CODE_LENGTH, HIGH_PING_MS, MAX_MODES, MAX_PLAYERS, MIN_PLAYERS, normaliseCode } from '../shared/rules.ts';
import type { Mode, PublicPlayer, RoomSnapshot } from '../shared/types.ts';
import logo from './assets/tap.webp';
import { playClick } from './audio.ts';
import { copy, type Popup } from './Chrome.tsx';
import { actions, linkedCode, savedName, saveName, toast, useGame } from './game.ts';
import { HeroIcon } from './HeroIcon.tsx';
import { goFullscreen, wakeLockSupported } from './wake.ts';

const MODES: Record<Mode, { name: string; blurb: string }> = {
  bomb: { name: 'Bomb', blurb: 'One miss and the whole table explodes!' },
  lives: { name: '3 Lives', blurb: 'Three hearts each. The last hero standing wins!' },
  score: { name: 'Score', blurb: '60 seconds. Faster taps earn more. Golden icons pay double!' },
  chaos: { name: 'Chaos', blurb: 'Bomb rules, but after turn 10 two icons burn at once!' },
};

/** Explains any mix of modes in plain words. */
function explain(modes: Mode[]) {
  if (modes.length === 1) return MODES[modes[0]].blurb;
  const [bomb, lives, score, chaos] = (['bomb', 'lives', 'score', 'chaos'] as const).map((m) => modes.includes(m));
  return [
    lives ? (bomb ? 'Three hearts each. The first to lose them all ends the round!' : 'Three hearts each. Lose them all and you’re out.')
      : (bomb || !score) && 'One miss ends the round!',
    score && `Most points within 60 seconds wins${lives || bomb ? ', but only if you’re still in' : ''}.`,
    chaos && 'After turn 10, two icons burn at once!',
  ].filter(Boolean).join(' ');
}

export function Home() {
  const { online } = useGame();
  const [code, setCode] = useState(linkedCode);
  const [busy, setBusy] = useState(false);
  const blocked = busy || !online;
  const go = (run: (done: () => void) => void) => {
    playClick();
    setBusy(true);
    run(() => setBusy(false));
  };

  return (
    <section className="home">
      <h1><img className="logo" src={logo} alt="TapReflex" width="1400" height="596" draggable={false} /></h1>
      <div className="tag"><Star />Tabletop Reflex Battle<Star /></div>
      <div className="menu">
        <button className="btn yellow host" disabled={blocked} onClick={() => go(actions.create)}>
          <Users fill="currentColor" />Host new table
        </button>
        <div className="or"><span>Or join a table</span></div>
        <form
          className="join"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.length < CODE_LENGTH) return toast('Enter the four-character room code.');
            go((done) => actions.join(code, done));
          }}
        >
          <input
            aria-label="Room code" className="code" autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false}
            enterKeyHint="go" placeholder="ROOM CODE" value={code} onChange={(e) => setCode(normaliseCode(e.target.value))}
          />
          <button className="btn red" disabled={blocked}>Join</button>
        </form>
        <button className="practice" disabled={busy} onClick={() => { playClick(); actions.solo(); }}><Gamepad2 />Solo Practice</button>
      </div>
    </section>
  );
}

export function Lobby({ room, self, open }: { room: RoomSnapshot; self: PublicPlayer; open: (p: Popup) => void }) {
  const solo = !room.roomId;
  return (
    <section className="lobby">
      {!solo && room.state !== 'LOBBY' && room.state !== 'ROUND_OVER' && <div className="strap">Round on! You’re in the next one.</div>}
      <div className="paper">
        <div className="band">
          {solo ? <><Gamepad2 /> Solo Practice</> : (
            <>
              <button aria-label={`Room ${room.roomId}. Copy code`} className="room" onClick={() => { playClick(); copy(room.roomId, room.roomId); }}>
                <small>Room</small>{room.roomId}<Copy />
              </button>
              <button className="tool" onClick={() => { playClick(); open('invite'); }}><QrCode />Invite</button>
            </>
          )}
        </div>
        {!solo && (
          <div className="games" role="group" aria-label="Game">
            {([['reflex', 'Reflex', Bomb], ['memory', 'Memory', Brain]] as const).map(([id, text, Icon]) => (
              <button
                key={id} className={`game ${id}`} aria-pressed={room.config.game === id}
                disabled={room.hostId !== self.id || room.state !== 'LOBBY'}
                onClick={() => { playClick(); actions.setConfig({ game: id }); }}
              >
                <Icon />{text}
              </button>
            ))}
          </div>
        )}
        <h2>Pick your icon!</h2>
        {solo ? (
          <>
            <Picker room={room} self={self} />
            <p className="tip">Tap when your icon lights up. Each hit shortens the fuse!</p>
            <button className="btn yellow wide" onClick={() => { playClick(); actions.start(); }}><Play fill="currentColor" />Start practice</button>
          </>
        ) : <Table room={room} self={self} />}
      </div>
    </section>
  );
}

function Picker({ room, self }: { room: RoomSnapshot; self: PublicPlayer }) {
  return (
    <div className="picker">
      {ICONS.map((icon) => {
        const owner = room.players.find((p) => p.iconId === icon.id && p.id !== self.id);
        const mine = self.iconId === icon.id;
        return (
          <button
            key={icon.id} className={`hero ${owner ? 'taken' : ''}`} style={{ backgroundColor: icon.color }}
            aria-label={owner ? `${icon.label}, taken by ${owner.name}` : icon.label} aria-pressed={mine}
            disabled={!!owner || self.ready} onClick={() => { playClick(); if (!mine) actions.selectIcon(icon.id); }}
          >
            <HeroIcon id={icon.id} />
            <span>{owner ? owner.name : icon.label}</span>
            {mine && <b><Check /></b>}
            {owner && <b className="stamp">Taken!</b>}
          </button>
        );
      })}
    </div>
  );
}

function Table({ room, self }: { room: RoomSnapshot; self: PublicPlayer }) {
  const [name, setName] = useState(savedName || (/^Player \d+$/.test(self.name) ? '' : self.name));
  const host = room.hostId === self.id;
  const between = room.state === 'LOBBY' || room.state === 'ROUND_OVER';
  const ready = room.players.filter((p) => p.ready && p.connection === 'CONNECTED').length;
  const everyone = room.players.every((p) => p.ready);

  return (
    <>
      <input
        className="name" aria-label="Your nickname" disabled={self.ready} value={name} maxLength={12} placeholder="Nickname (optional)"
        autoComplete="off" enterKeyHint="done" onChange={(e) => setName(e.target.value)}
      />
      <Picker room={room} self={self} />

      <div className="heading"><span>Players</span><span>{room.players.length}/{MAX_PLAYERS}</span></div>
      <div className="players">
        {room.players.map((p) => (
          <div key={p.id} className="player">
            <b style={{ background: p.iconId ? iconInfo(p.iconId).color : '#d8ccb0' }}>{p.iconId && <HeroIcon id={p.iconId} />}</b>
            <strong>{p.name}{p === self && ' (you)'}</strong>
            {p.id === room.hostId && <Crown className="crown" aria-label="Host" />}
            {p.pingMs !== null && p.pingMs > HIGH_PING_MS && <span className="ping">High ping</span>}
            <em className={p.ready && p.connection === 'CONNECTED' ? 'ready' : ''}>
              {p.connection === 'RECONNECTING' ? 'Reconnecting' : p.ready ? 'Ready' : 'Picking'}
            </em>
          </div>
        ))}
      </div>

      <div className="actions">
        <button
          className={`btn ${self.ready ? 'white' : 'yellow'}`} disabled={!self.iconId}
          onClick={() => {
            playClick();
            if (!self.ready) { saveName(name.trim()); goFullscreen(); }
            actions.setReady(!self.ready, name);
          }}
        >
          {self.ready ? <><RotateCcw />Change</> : <><Check />Ready!</>}
        </button>
        {host && <button className="btn red" disabled={!between || ready < MIN_PLAYERS} onClick={() => { playClick(); actions.start(); }}>Start game</button>}
      </div>
      <p className="status">
        {!self.iconId ? 'Pick an icon to get ready.'
          : room.players.length < MIN_PLAYERS ? 'Invite at least one more player.'
          : ready < MIN_PLAYERS ? 'At least 2 players must be ready.'
          : !host ? 'Waiting for the host to start…'
          : everyone ? 'Everyone is ready!' : 'Players who aren’t ready will sit this round out.'}
        {!wakeLockSupported && <><br />Tip: set your phone’s auto-lock to 2 minutes or more.</>}
      </p>

      {room.config.game === 'memory' ? <MemoryRules room={room} host={host} /> : <ReflexRules room={room} host={host} />}
    </>
  );
}

function ReflexRules({ room, host }: { room: RoomSnapshot; host: boolean }) {
  const { modes, misTapPolicy } = room.config;
  const edit = host && room.state === 'LOBBY';
  const toggle = (m: Mode) => {
    playClick();
    const next = modes.includes(m) ? modes.filter((x) => x !== m) : [...modes, m];
    if (!next.length) return toast('Keep at least one mode.');
    if (next.length > MAX_MODES) return toast(`Pick up to ${MAX_MODES} modes. Turn one off first.`);
    actions.setConfig({ modes: next });
  };
  return (
      <div className="mode">
        <div className="heading"><span>Game mode</span><span>{edit ? `Mix up to ${MAX_MODES}` : modes.map((m) => MODES[m].name).join(' + ')}</span></div>
        {host && room.state === 'LOBBY' && (
          <div className="chips" role="group" aria-label="Game mode">
            {(Object.keys(MODES) as Mode[]).map((m) => (
              <button key={m} className="chip" aria-pressed={modes.includes(m)} onClick={() => toggle(m)}>{MODES[m].name}</button>
            ))}
          </div>
        )}
        <p>{explain(modes)}</p>
        {host && room.state === 'LOBBY' && (
          <div className="chips" role="group" aria-label="Wrong taps">
            {(['forgiving', 'strict'] as const).map((v) => (
              <button key={v} className="chip blue" aria-pressed={misTapPolicy === v} onClick={() => { playClick(); actions.setConfig({ misTapPolicy: v }); }}>{v}</button>
            ))}
          </div>
        )}
        <p>{misTapPolicy === 'strict' ? 'Strict: touching a dark phone counts as a miss for the burning icon.' : 'Forgiving: touching a dark phone does nothing.'}</p>
      </div>
  );
}

function Choice<T extends string | number | boolean>({ label, value, options, blue, pick }: {
  label: string; value: T; options: [T, string][]; blue?: boolean; pick: (v: T) => void;
}) {
  return (
    <div className="chips" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={text} className={`chip ${blue ? 'blue' : ''}`} aria-pressed={value === v} onClick={() => { playClick(); pick(v); }}>{text}</button>
      ))}
    </div>
  );
}

function MemoryRules({ room, host }: { room: RoomSnapshot; host: boolean }) {
  const { memoryMode, memoryRounds, memoryStart, memoryTimed } = room.config;
  const edit = host && room.state === 'LOBBY';
  const last = memoryMode === 'elimination';
  return (
    <div className="mode">
      <div className="heading"><span>Memory rules</span><span>{!edit && (last ? 'Last hero' : `${memoryRounds} rounds`)}</span></div>
      {edit && <Choice label="How to win" value={memoryMode} options={[['elimination', 'Last hero'], ['marathon', 'Marathon']]} pick={(v) => actions.setConfig({ memoryMode: v })} />}
      <p>{last ? 'One mistake and you’re out. The last hero standing wins!' : `Everyone plays ${memoryRounds} rounds. Most points wins!`}</p>
      {edit && !last && (
        <Choice label="Rounds" value={memoryRounds} options={[[3, '3 rounds'], [5, '5'], [7, '7'], [10, '10']]} pick={(v) => actions.setConfig({ memoryRounds: v })} />
      )}
      {edit && <Choice blue label="Time per tap" value={memoryTimed} options={[[true, 'Timed'], [false, 'Relaxed']]} pick={(v) => actions.setConfig({ memoryTimed: v })} />}
      {edit && <Choice blue label="First pattern" value={memoryStart} options={[[3, 'Start at 3'], [4, 'Start at 4']]} pick={(v) => actions.setConfig({ memoryStart: v })} />}
      <p>Patterns start at {memoryStart} steps and grow every round. {memoryTimed ? 'About 4 seconds per tap.' : 'No time limit.'}</p>
    </div>
  );
}
