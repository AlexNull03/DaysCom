import type { VideoRecord } from '@dayscom/contracts';
import { useEffect, useRef, useState } from 'react';

const time = (milliseconds: number) => {
  const seconds = Math.floor(milliseconds / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
};

export function VideoPage() {
  const [videos, setVideos] = useState<VideoRecord[]>([]);
  const [current, setCurrent] = useState<VideoRecord | null>(null);
  const [url, setUrl] = useState('');
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [rate, setRate] = useState(1);
  const [error, setError] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const lastSave = useRef(0);

  useEffect(() => { void window.daysCom.listVideos().then(setVideos); }, []);
  const open = async (record: VideoRecord) => {
    setCurrent(record);
    setUrl(await window.daysCom.getMediaUrl(record.sourcePath));
    setPosition(record.positionMs);
    setDuration(record.durationMs);
    setVolume(record.volume);
    setRate(record.playbackRate);
  };
  const importVideo = async () => {
    try {
      const [path] = await window.daysCom.chooseVideos();
      if (path) {
        const record = await window.daysCom.importVideo(path);
        setVideos(await window.daysCom.listVideos());
        await open(record);
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  };
  const sync = (force = false) => {
    const video = videoRef.current;
    if (!video || !current || (!force && Date.now() - lastSave.current < 800)) return;
    lastSave.current = Date.now();
    setPosition(video.currentTime * 1000);
    setDuration(video.duration * 1000 || 0);
    void window.daysCom.setVideoState(current.id, video.currentTime * 1000, video.duration * 1000 || 0, video.paused ? 'paused' : 'playing', video.volume, video.playbackRate);
  };
  const toggle = async () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) await video.play(); else video.pause();
  };

  return <section className="feature-page video-page">
    <header className="feature-header"><div><span className="eyebrow">VIDEO</span><h2>视频</h2><p>{current?.name || '打开本地视频，与 AI 一起观看'}</p></div><div><button className="secondary-button" onClick={() => setCurrent(null)}>视频库</button> <button className="primary-button" onClick={importVideo}>＋ 打开视频</button></div></header>
    {error && <div className="error-banner">{error}</div>}
    {!current ? <div className="video-library">{videos.map((video) => <button className="video-card" key={video.id} onClick={() => open(video)}><div className="video-thumbnail">▶</div><strong>{video.name}</strong><small>{time(video.durationMs)} · 看到 {time(video.positionMs)}</small></button>)}{!videos.length && <div className="empty-state">还没有视频，点击“打开视频”开始。</div>}</div> : <div className="video-workspace">
      <div className="video-frame" ref={frameRef}><video ref={videoRef} src={url} onLoadedMetadata={(event) => {
        const video = event.currentTarget;
        video.currentTime = Math.min(current.positionMs / 1000, video.duration || 0);
        video.volume = volume;
        video.playbackRate = rate;
        setDuration(video.duration * 1000);
      }} onTimeUpdate={() => sync()} onPlay={() => { setPlaying(true); sync(true); }} onPause={() => { setPlaying(false); sync(true); }} onEnded={() => { setPlaying(false); sync(true); }} onClick={toggle} /></div>
      <div className="video-controls"><button onClick={toggle} aria-label={playing ? '暂停' : '播放'}>{playing ? '❚❚' : '▶'}</button><span>{time(position)}</span><input aria-label="播放进度" type="range" min={0} max={duration || 1} value={position} onChange={(event) => {
        const value = Number(event.target.value);
        if (videoRef.current) videoRef.current.currentTime = value / 1000;
        setPosition(value);
        sync(true);
      }} /><span>{time(duration)}</span><select aria-label="播放倍速" value={rate} onChange={(event) => { const value = Number(event.target.value); setRate(value); if (videoRef.current) videoRef.current.playbackRate = value; sync(true); }}>{[0.5, 0.75, 1, 1.25, 1.5, 2].map((value) => <option key={value} value={value}>{value}x</option>)}</select><input aria-label="音量" type="range" min={0} max={1} step={0.05} value={volume} onChange={(event) => { const value = Number(event.target.value); setVolume(value); if (videoRef.current) videoRef.current.volume = value; }} /><button onClick={() => frameRef.current?.requestFullscreen()}>全屏</button></div>
    </div>}
  </section>;
}
