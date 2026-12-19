import { QRCodeSVG } from 'qrcode.react';
import { useState } from 'react';
import { ICONS, iconInfo } from '../shared/icons.ts';
import { CODE_LENGTH, HIGH_PING_MS, MIN_PLAYERS, normaliseCode } from '../shared/rules.ts';
import type { Mode, RoomSnapshot } from '../shared/types.ts';
import { Burst, Panels } from './art.tsx';
import { actions, linkedCode, useGame } from './game.ts';
import { HeroIcon } from './HeroIcon.tsx';
import { goFullscreen, wakeLockSupported } from './wake.ts';

export const MODES: Record<Mode, { name: string; blurb: string }> = {
  bomb: { name: 'Bomb', blurb: 'One miss and the whole table explodes!' },
  lives: { name: '3 Lives', blurb: 'Three hearts each. Last hero standing wins!' },
  score: { name: 'Score', blurb: '60 seconds. Faster taps, more points. Golden icons pay double!' },
  chaos: { name: 'Chaos', blurb: 'Bomb rules, but after turn 10 two icons burn at once!' },
};

const loadName = () => { try { return localStorage.getItem('tr.name') ?? ''; } catch { return ''; } };
const saveName = (n: string) => { try { localStorage.setItem('tr.name', n); } catch { /* private mode */ } };

export function Home() {
  const { online } = useGame();
  const [name, setName] = useState(loadName);
  const [code, setCode] = useState(linkedCode);
  const [busy, setBusy] = useState(false);
  const blocked = busy || !online;
  const go = (run: (done: () => void) => void) => {
    saveName(name);
    setBusy(true);
    run(() => setBusy(false));
  };

  return (
    <div className="page">
      <Panels />
      <main className="column home">
        <header className="logo">
          <Burst fill="#ffc928" spikes={22} depth={0.26} seed={2} className="logo-burst"><h1 className="ink">TapReflex</h1></Burst>
          <Burst fill="#fff8e7" spikes={12} depth={0.28} seed={5} className="logo-tag">Tap fast!</Burst>
          <Burst fill="#ff5a1f" spikes={13} depth={0.3} seed={7} className="logo-boom"><span className="ink">Boom!</span></Burst>
          <p className="caption">Put your phones flat on the table. Spot your icon. Tap it before it blows!</p>
        </header>

        <form className="paper" onSubmit={(e) => { e.preventDefault(); if (code.length === CODE_LENGTH) go((d) => actions.join(code, name, d)); }}>
          <label>
            Your hero name
            <input value={name} maxLength={12} onChange={(e) => setName(e.target.value)} placeholder="Player" autoComplete="off" enterKeyHint="done" />
          </label>
          <label>
            Table code
            <input
              className="code" value={code} onChange={(e) => setCode(normaliseCode(e.target.value))} placeholder="K7MP"
              autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="go"
            />
          </label>
          <button className="btn blue" disabled={blocked || code.length !== CODE_LENGTH}>Join table</button>
          <div className="or"><span>or</span></div>
          <button type="button" className={`btn ${linkedCode ? '' : 'yellow'}`} disabled={blocked} onClick={() => go((d) => actions.create(name, d))}>
            Host new table
          </button>
          {!online && <p className="hint">Connecting…</p>}
        </form>
      </main>
    </div>
  );
}

export function Lobby({ room }: { room: RoomSnapshot }) {
  const { me, joinOrigin } = useGame();
  const [bigQr, setBigQr] = useState(false);
  const self = room.players.find((p) => p.id === me);
  if (!self) return null;

  const host = room.hostId === me;
  const url = `${joinOrigin}/${room.roomId}`;
  const roundOn = room.state !== 'LOBBY' && room.state !== 'ROUND_OVER';
  const readyCount = room.players.filter((p) => p.ready && p.connection === 'CONNECTED').length;
  const missing = MIN_PLAYERS - readyCount;
  const hostName = room.players.find((p) => p.id === room.hostId)?.name;

  return (
    <div className="page">
      <Panels />
      <main className="column lobby">
        <section className="room-bar">
          <div className="bubble"><small>Room</small>{room.roomId}</div>
          <button className="qr" onClick={() => setBigQr(true)} aria-label="Show a larger QR code">
            <QRCodeSVG value={url} size={84} marginSize={1} />
            <span>Scan to join!</span>
          </button>
        </section>

        {roundOn && <p className="ribbon">A round is on! Get ready for the next one.</p>}

        <h2 className="heading">Select your hero icon!</h2>
        <section className="icons">
          {ICONS.map((icon) => {
            const owner = room.players.find((p) => p.iconId === icon.id);
            const mine = owner === self;
            const taken = !!owner && !mine;
            return (
              <button
                key={icon.id} className={`tile ${mine ? 'mine' : ''} ${taken ? 'taken' : ''}`}
                style={{ '--c': icon.color } as React.CSSProperties} disabled={taken || (self.ready && !mine)} aria-pressed={mine}
                aria-label={`${icon.label}${taken ? `, taken by ${owner.name}` : mine ? ', yours' : ''}`}
                onClick={() => { if (!mine) actions.selectIcon(icon.id); }}
              >
                <HeroIcon id={icon.id} />
                <span className="tile-name">{taken ? owner.name : mine ? 'You!' : icon.label}</span>
                {taken && <b className="stamp">Taken!</b>}
              </button>
            );
          })}
        </section>

        <section className="paper roster">
          {room.players.map((p) => (
            <div key={p.id} className="row">
              <span className="row-icon" style={{ background: p.iconId ? iconInfo(p.iconId).color : '#cfc4a8' }}>
                {p.iconId && <HeroIcon id={p.iconId} />}
              </span>
              <span className="row-name">{p.name}{p.id === me && ' (you)'}{p.id === room.hostId && <em className="tag">Host</em>}</span>
              {p.pingMs !== null && p.pingMs > HIGH_PING_MS && <em className="tag ping">High ping</em>}
              {p.connection === 'RECONNECTING' ? <span className="wait">Reconnecting…</span>
                : p.ready ? <span className="ink ready">Ready!</span>
                : <span className="wait">{p.iconId ? 'Not ready' : 'Picking…'}</span>}
            </div>
          ))}
        </section>

        <section className="paper rules">
          {host && !roundOn && room.state === 'LOBBY' ? (
            <>
              <div className="chips" role="group" aria-label="Game mode">
                {(Object.keys(MODES) as Mode[]).map((m) => (
                  <button key={m} className="chip" aria-pressed={room.config.mode === m} onClick={() => actions.setConfig({ mode: m })}>{MODES[m].name}</button>
                ))}
              </div>
              <p>{MODES[room.config.mode].blurb}</p>
              <div className="chips" role="group" aria-label="Wrong taps">
                <button className="chip" aria-pressed={room.config.misTapPolicy === 'forgiving'} onClick={() => actions.setConfig({ misTapPolicy: 'forgiving' })}>Forgiving</button>
                <button className="chip" aria-pressed={room.config.misTapPolicy === 'strict'} onClick={() => actions.setConfig({ misTapPolicy: 'strict' })}>Strict</button>
              </div>
            </>
          ) : (
            <p><b>{MODES[room.config.mode].name} mode.</b> {MODES[room.config.mode].blurb}</p>
          )}
          <p>{room.config.misTapPolicy === 'strict'
            ? 'Strict: tapping a dark phone counts as a miss for whoever’s icon is burning.'
            : 'Forgiving: tapping a dark phone does nothing.'}</p>
          {!wakeLockSupported && <p className="hint">Tip: set your phone’s screen auto-lock to 2 minutes or more so it stays on.</p>}
        </section>

        <button className="link" onClick={actions.leave}>Leave table</button>
      </main>

      <footer className="dock">
        <div className="column">
          {!self.ready ? (
            <button className="btn yellow" disabled={!self.iconId} onClick={() => { goFullscreen(); actions.setReady(true); }}>
              {self.iconId ? 'I’m ready!' : 'Pick an icon first'}
            </button>
          ) : (
            <>
              {host && !roundOn ? (
                <button className="burst-btn" disabled={missing > 0} onClick={actions.start}>
                  <Burst spikes={26} depth={0.2} seed={3} fill={missing > 0 ? '#d9cfb6' : '#fff8e7'}>
                    {missing > 0
                      ? <>Waiting for players<small>{missing} more must be ready</small></>
                      : <>Start the rumble!<small>({readyCount} players)</small></>}
                  </Burst>
                </button>
              ) : (
                <p className="ribbon">{roundOn ? 'You’re in next round!' : `Waiting for ${hostName} to start…`}</p>
              )}
              <button className="link" onClick={() => actions.setReady(false)}>Not ready (change icon)</button>
            </>
          )}
        </div>
      </footer>

      {bigQr && (
        <div className="modal" role="dialog" aria-label="Join this table" onClick={() => setBigQr(false)}>
          <div className="paper">
            <QRCodeSVG value={url} size={280} marginSize={2} />
            <strong className="big-code">{room.roomId}</strong>
            <span className="url">{url}</span>
            <button className="btn">Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
