import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDownRight, ArrowUp, ArrowUpRight, Film, FolderOpen, Maximize, Minimize, Minus, Pause, Play, Scissors,
  Globe2, Image, Volume2, VolumeX, X,
} from 'lucide-react';
import { unwrap } from './api';
import { ErrorNotice, IconButton, Modal } from './controls';
import { MessageBody } from './message-body';

export function formatTime(ms) {
  if (!Number.isFinite(ms)) return '—';
  const value = Math.max(0, Math.floor(ms / 1000));
  const seconds = String(value % 60).padStart(2, '0');
  const minutes = String(Math.floor(value / 60) % 60).padStart(2, '0');
  return value >= 3600 ? `${Math.floor(value / 3600)}:${minutes}:${seconds}` : `${minutes}:${seconds}`;
}

export function VideoPlayer({ shown, asset, setAsset, epoch, player, allowOpen }) {
  const screen = useRef(null);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(80);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [full, setFull] = useState(false);
  const [working, setWorking] = useState('');
  const [problem, setProblem] = useState('');
  const [feedback, setFeedback] = useState('');
  const [clip, setClip] = useState(null);

  function call(operation, params) {
    return window.desktop.video(operation, params ?? {}, epoch).then(unwrap);
  }

  useEffect(() => {
    setReady(false);
    setPlaying(false);
    setTime(0);
    setDuration(asset?.duration ?? 0);
    setClip(null);
    setFeedback('');
    const view = player.current;
    if (view) {
      view.volume = volume / 100;
      view.muted = muted;
      view.playbackRate = speed;
    }
  }, [asset?.id]);

  useEffect(() => {
    function update() { setFull(document.fullscreenElement === screen.current); }
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);

  useEffect(() => {
    const view = player.current;
    if (!view) return;
    function refresh(event) {
      if (event.detail !== 'video') return;
      const position = view.currentTime;
      const resume = !view.paused;
      view.addEventListener('loadedmetadata', () => {
        view.currentTime = position;
        view.playbackRate = speed;
        if (resume) view.play().catch(() => setProblem('请手动恢复播放。'));
      }, { once: true });
      view.load();
    }
    window.addEventListener('dayscom-refresh', refresh);
    return () => window.removeEventListener('dayscom-refresh', refresh);
  }, [asset, speed]);

  async function work(label, action) {
    if (working) return;
    setWorking(label); setProblem(''); setFeedback('');
    try { await action(); }
    catch (error) { setProblem(error.message); }
    finally { setWorking(''); }
  }

  const choose = () => work('正在读取视频…', async () => {
    const value = await call('open');
    if (value) setAsset(value);
  });
  const close = () => work('正在关闭…', async () => {
    await call('close', { id: asset.id });
    if (document.fullscreenElement === screen.current) await document.exitFullscreen();
    setAsset(null);
  });

  function updatePosition() {
    if (player.current) setTime(Math.round(player.current.currentTime * 1000));
  }

  async function toggle() {
    const view = player.current;
    if (!view || !ready) return;
    if (!view.paused) view.pause();
    else {
      try { await view.play(); }
      catch { setProblem('播放器无法开始播放，请检查编码或重新打开。'); }
    }
  }

  async function changeFull() {
    try {
      if (document.fullscreenElement === screen.current) await document.exitFullscreen();
      else await screen.current.requestFullscreen();
    } catch {
      setProblem('当前窗口无法进入视频全屏。');
    }
  }

  const clipTime = () => {
    const end = Math.min(asset.duration, time >= 1000 ? time : Math.min(asset.duration, 10000));
    return { start: (Math.max(0, end - 10000) / 1000).toFixed(3), end: (end / 1000).toFixed(3) };
  };

  function saveFrame() {
    const actual = Math.round(player.current.currentTime * 1000);
    return work('正在保存截图…', async () => {
      const value = await call('export', { id: asset.id, kind: 'frame', start: Math.min(actual, asset.duration - 1) });
      if (value) setFeedback(`已保存 ${value.name}（${formatTime(value.start)}）`);
    });
  }

  function saveClip(event) {
    event.preventDefault();
    const start = Math.round(Number(clip.start) * 1000), end = Math.round(Number(clip.end) * 1000);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end || end > asset.duration || end - start > 60000) {
      setProblem('起止时间无效。请选择视频范围内不超过 60 秒的片段。');
      setClip(null);
      return;
    }
    setClip(null);
    work('正在导出视频片段…', async () => {
      const value = await call('export', { id: asset.id, kind: 'clip', start, end });
      if (value) setFeedback(`已保存 ${value.name}（${(value.duration / 1000).toFixed(2)} 秒）`);
    });
  }

  return <section className="video-pane" hidden={!shown} aria-label="本地视频">
    <div className="video-toolbar">
      <div className="header-leading"><Film size={17} />
        <strong className="ellipsis" title={asset?.name}>{asset?.name ?? '本地视频'}</strong></div>
      <div className="button-line">
        <button className="button button--small" type="button" onClick={choose} disabled={!!working || !allowOpen}>
          <FolderOpen size={16} />{asset ? '打开其他视频' : '打开视频'}
        </button>
        {asset && <IconButton icon={X} label="关闭视频" onClick={close} disabled={!!working} />}
      </div>
    </div>
    {problem && <ErrorNotice message={problem} onClose={() => setProblem('')} />}
    {working && <div className="video-status" role="status">{working}
      {working.startsWith('正在导出') || working.startsWith('正在保存') ?
        <button className="quiet-button" type="button" onClick={() => call('cancel').catch(error => setProblem(error.message))}>取消</button> : null}
    </div>}
    {feedback && <p className="video-status text-ok" role="status">{feedback}</p>}
    {!asset ? <div className="video-empty"><Film size={35} /><h1>播放本地视频</h1>
      <p>{allowOpen ? '从设备选择视频即可开始播放。' : '先创建或选择本机用户。'}</p></div> :
      <>
        <div className="video-screen" ref={screen}>
          <video key={asset.id} ref={player} src={asset.url} preload="metadata" playsInline tabIndex={0}
            aria-label="视频画面" onLoadedMetadata={e => {
              setDuration(Math.round(e.currentTarget.duration * 1000));
              setReady(true);
            }} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onTimeUpdate={updatePosition}
            onEnded={() => { setPlaying(false); updatePosition(); }} onClick={toggle}
            onKeyDown={e => { if (e.code === 'Space') { e.preventDefault(); toggle(); } }}
            onError={() => { setReady(false); setProblem('无法播放此编码。可尝试 MP4（H.264）或 WebM。'); }} />
          <div className="media-controls">
            <input type="range" aria-label="播放进度" min="0" max={Math.max(1, duration)} step="1" value={Math.min(time, duration)}
              disabled={!ready} onChange={event => {
                player.current.currentTime = Number(event.target.value) / 1000;
                updatePosition();
              }} />
            <div className="media-buttons">
              <IconButton icon={playing ? Pause : Play} label={playing ? '暂停视频' : '播放视频'} onClick={toggle} disabled={!ready} />
              <span className="time" aria-label="播放时间">{formatTime(time)} / {formatTime(duration)}</span>
              <IconButton icon={muted ? VolumeX : Volume2} label={muted ? '恢复声音' : '静音'} onClick={() => {
                setMuted(!muted); player.current.muted = !muted;
              }} disabled={!ready} />
              <input className="volume-slider" type="range" aria-label="音量" min="0" max="100" value={volume}
                disabled={!ready} onChange={event => { setVolume(Number(event.target.value)); player.current.volume = event.target.value / 100; }} />
              <select className="speed" aria-label="播放倍速" value={speed} disabled={!ready} onChange={event => {
                setSpeed(Number(event.target.value)); player.current.playbackRate = Number(event.target.value);
              }}>
                {[0.5, 0.75, 1, 1.25, 1.5, 2].map(rate => <option value={rate} key={rate}>{rate}×</option>)}
              </select>
              <IconButton icon={full ? Minimize : Maximize} label={full ? '退出全屏' : '视频全屏'}
                onClick={changeFull} disabled={!ready} />
            </div>
          </div>
        </div>
        <div className="button-line video-actions">
          <button className="button" type="button" onClick={saveFrame} disabled={!ready || !!working}><Image size={16} />保存当前画面</button>
          <button className="button" type="button" onClick={() => setClip(clipTime())} disabled={!ready || !!working}>
            <Scissors size={16} />导出片段</button>
        </div>
      </>}
    {clip && <Modal title="导出视频片段" onClose={() => setClip(null)}>
      <form onSubmit={saveClip}>
        <p className="muted">从原视频导出新的 MP4，最长 60 秒。</p>
        <div className="field-grid video-range">
          <label>开始（秒）<input type="number" min="0" max={asset.duration / 1000} step=".001"
            required value={clip.start} onChange={e => setClip({ ...clip, start: e.target.value })} /></label>
          <label>结束（秒）<input type="number" min="0" max={asset.duration / 1000} step=".001"
            required value={clip.end} onChange={e => setClip({ ...clip, end: e.target.value })} /></label>
        </div>
        <div className="button-line justify-end"><button className="button button--primary">选择保存位置</button></div>
      </form>
    </Modal>}
  </section>;
}

function boundPosition(x, y, width, height, area) {
  const maxX = Math.max(0, area.clientWidth - width);
  const maxY = Math.max(0, area.clientHeight - height);
  const snap = (value, max) => value <= 15 ? 0 : max - value <= 15 ? max : Math.max(0, Math.min(max, value));
  return [snap(x, maxX), snap(y, maxY)];
}

export function VideoChat({ scene = '视频', name, rows, draft, update, submit, run, stop, close, main, online, setOnline }) {
  const [small, setSmall] = useState(false);
  const [point, setPoint] = useState(null);
  const panel = useRef(null);
  const drag = useRef(null);
  const final = rows.at(-1)?.role === 'assistant' && rows.at(-1)?.status === 'completed' ? rows.at(-1).body : null;
  const scroll = useRef(null);

  useEffect(() => {
    if (scroll.current && !small) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [rows, small]);

  useEffect(() => {
    const element = panel.current;
    const observer = new ResizeObserver(() => {
      setPoint(previous => previous && boundPosition(...previous, element.offsetWidth, element.offsetHeight, element.offsetParent));
    });
    observer.observe(element.offsetParent);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return <section className={small ? 'video-chat video-chat--small' : 'video-chat'} ref={panel} aria-label={`${scene}对话`}
    style={point ? { left: point[0], top: point[1], right: 'auto', bottom: 'auto' } : undefined}>
    {!small && <header className="video-chat-head"
      onPointerDown={e => {
        if (e.target.closest('button')) return;
        drag.current = [e.clientX - panel.current.offsetLeft, e.clientY - panel.current.offsetTop];
        e.currentTarget.setPointerCapture(e.pointerId);
      }} onPointerMove={e => {
        if (!drag.current) return;
        const [dx, dy] = drag.current;
        setPoint(boundPosition(e.clientX - dx, e.clientY - dy, panel.current.offsetWidth, panel.current.offsetHeight, panel.current.offsetParent));
      }} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      <strong className="ellipsis">{name}</strong>
      <IconButton icon={ArrowUpRight} label="回到主聊天" onClick={main} />
      <IconButton icon={Minus} label={`最小化${scene}对话`} onClick={() => { setSmall(true); setPoint(null); }} />
      <IconButton icon={X} label={`关闭${scene}对话`} onClick={close} />
    </header>}
    {small && final && <button className="reply-preview" type="button" aria-label={`展开${scene}回复`} onClick={() => setSmall(false)}>{final}</button>}
    {!small && <div className="video-chat-rows" ref={scroll}>
      {!rows.length && <p className="muted">{scene === '视频' ? '可以问 DaysCom 当前播放时间。' : '发送问题以开始对话。'}</p>}
      {rows.map(row => <div key={row.id} className="video-chat-row">
        <strong>{row.role === 'user' ? '你' : 'DaysCom'}</strong>
        <MessageBody row={row} />
        {!row.body && <p>{row.status === 'streaming' ? '正在回复…' : row.error?.message || ''}</p>}
      </div>)}
    </div>}
    <form className="video-chat-input" onSubmit={e => { e.preventDefault(); if (draft.trim() && !run) submit(); }}>
      {small && <IconButton icon={ArrowDownRight} label={`展开${scene}对话`} onClick={() => setSmall(false)} />}
      {setOnline && <IconButton icon={Globe2} label="联网搜索" aria-pressed={online} onClick={() => setOnline(!online)} />}
      <input value={draft} onChange={e => update(e.target.value)} aria-label={`${scene}对话消息`} placeholder="给 DaysCom 写消息…" maxLength="20000"
        onKeyDown={e => { if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault(); }} />
      {run ? <button type="button" className="button button--small" onClick={stop}>停止</button> :
        <button className="icon-button" aria-label={`发送${scene}消息`} disabled={!draft.trim()}><ArrowUp size={17} /></button>}
    </form>
  </section>;
}
