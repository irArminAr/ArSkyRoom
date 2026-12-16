import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, PointerEvent } from 'react';
import { GridLayout, ParticipantTile, RoomAudioRenderer, useLocalParticipant, useParticipants, useRoomContext, useTracks } from '@livekit/components-react';
import { Room as LiveKitRoomClass, RoomEvent, Track } from 'livekit-client';
import { PptxViewer } from '@meshesha/pptxjs/react';
import {
  Activity, ArrowLeft, ArrowRight, BookOpen, Check, ChevronLeft, ChevronRight,
  CircleDot, Download, DoorOpen, ExternalLink, Eye, FileText, FileUp, Film, FolderOpen, Hand, Headphones, Image, Link2, Loader2, Maximize, Mic, MonitorUp, Music2, PenLine,
  Presentation, Radio, Settings, Square, Trash2, Type, Undo2, Upload, UserRound, Video, X, Users, ShieldCheck, Crown, UserCog, Clock, ZoomIn, ZoomOut,
} from 'lucide-react';
import { api, apiBlob, Room, User } from './api';

type ToolName = 'whiteboard' | 'presentations' | 'recordings' | 'attendance' | 'participants' | 'chat' | 'files' | null;
type PermissionKind = 'microphone' | 'camera' | 'screen';
type PermissionRequest = { id: string; targetIdentity: string; requesterName: string; targetName?: string; permission: PermissionKind; status: 'pending' | 'accepted' | 'declined' | 'expired' | 'revoked'; createdAt: string; expiresAt: string };
type PermissionRequestState = { incoming: PermissionRequest[]; outgoing: PermissionRequest[] };
type RoomParticipant = { identity: string; name: string; userId: string; role: 'owner' | 'admin' | 'default'; microphoneEnabled: boolean; cameraEnabled: boolean };
type RoomChatMessage = { id: string; userId: string; username: string; message: string; createdAt: string };
type BannedUser = { id: string; username: string };
type UserMediaRestriction = { id: string; username: string; microphone: boolean; camera: boolean };
type MediaFile = { id: string; name: string; kind: 'image' | 'video' | 'audio' | 'document' | 'link'; mimeType: string; size: number; createdAt: string; createdBy: string; url?: string };
type Point = { x: number; y: number };
type WhiteboardStroke = {
  id: string;
  color: string;
  width: number;
  tool: 'pen' | 'eraser' | 'text';
  text?: string;
  points: Point[];
  username?: string;
  createdAt?: string;
};
type PresentationFile = {
  id: string;
  name: string;
  type: 'pdf' | 'pptx';
  mimeType: string;
  size: number;
  createdAt: string;
  createdBy: string;
};
type Recording = {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  startedAt?: string | null;
  endedAt?: string | null;
  durationMs?: number | null;
  fileSize?: number | null;
  error?: string | null;
};
const WHITEBOARD_TOPIC = 'arskyroom.whiteboard';
const PRESENTATION_TOPIC = 'arskyroom.presentation';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function roleOfDataSender(participant?: unknown) {
  if (!participant || typeof participant !== 'object') return '';
  try {
    const metadata = JSON.parse((participant as { metadata?: string }).metadata || '{}');
    return metadata.role === 'owner' || metadata.role === 'admin' ? metadata.role : '';
  } catch {
    return '';
  }
}

async function publishRoomMessage(room: ReturnType<typeof useRoomContext>, topic: string, value: unknown) {
  const payload = encoder.encode(JSON.stringify(value));
  await room.localParticipant.publishData(payload, { reliable: true, topic });
}


function SkyroomStage({
  user,
  canUseMicrophone,
  canUseCamera,
  canUseScreenShare,
  onOpenChat,
  onLeave,
  onError,
}: {
  user: User;
  canUseMicrophone: boolean;
  canUseCamera: boolean;
  canUseScreenShare: boolean;
  onOpenChat: () => void;
  onLeave: () => void;
  onError: (message: string) => void;
}) {
  const room = useRoomContext();
  const participants = useParticipants();
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant();
  const tracks = useTracks([
    { source: Track.Source.Camera, withPlaceholder: true },
    { source: Track.Source.ScreenShare, withPlaceholder: false },
  ], { onlySubscribed: false });
  const [busy, setBusy] = useState(false);

  async function toggleMedia(source: 'microphone' | 'camera' | 'screen') {
    if (busy) return;
    if (source === 'microphone' && !canUseMicrophone) return;
    if (source === 'camera' && !canUseCamera) return;
    if (source === 'screen' && !canUseScreenShare) return;
    setBusy(true);
    try {
      if (source === 'microphone') await localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled);
      if (source === 'camera') await localParticipant.setCameraEnabled(!isCameraEnabled);
      if (source === 'screen') await localParticipant.setScreenShareEnabled(!isScreenShareEnabled, { audio: true });
    } catch (error) {
      onError(error instanceof Error ? error.message : 'فعال‌سازی رسانه انجام نشد.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="skyroom-stage">
    <div className="skyroom-stage-heading">
      <div className="skyroom-stage-live"><span/> جلسه زنده <i>•</i> {participants.length} شرکت‌کننده</div>
      <div className="skyroom-stage-user">شما: <b>{user.username}</b></div>
    </div>
    <div className="skyroom-stage-grid">
      {tracks.length > 0
        ? <GridLayout tracks={tracks} className="arskyroom-video-grid"><ParticipantTile /></GridLayout>
        : <div className="skyroom-stage-empty"><Video size={34}/><b>در انتظار تصویر شرکت‌کنندگان</b><span>با فعال شدن دوربین، تصویر افراد در این بخش نمایش داده می‌شود.</span></div>}
    </div>
    <RoomAudioRenderer />
    <div className="skyroom-room-controls">
      <button type="button" className={isMicrophoneEnabled ? 'room-media-button' : 'room-media-button off'} disabled={!canUseMicrophone || busy} onClick={() => void toggleMedia('microphone')} title={canUseMicrophone ? 'میکروفون' : 'برای فعال‌سازی باید درخواست را بپذیرید'}>
        <Mic size={17}/><span>{isMicrophoneEnabled ? 'میکروفون روشن' : 'میکروفون خاموش'}</span>
      </button>
      <button type="button" className={isCameraEnabled ? 'room-media-button' : 'room-media-button off'} disabled={!canUseCamera || busy} onClick={() => void toggleMedia('camera')} title={canUseCamera ? 'دوربین' : 'برای فعال‌سازی باید درخواست را بپذیرید'}>
        <Video size={17}/><span>{isCameraEnabled ? 'دوربین روشن' : 'دوربین خاموش'}</span>
      </button>
      <button type="button" className={isScreenShareEnabled ? 'room-media-button selected' : 'room-media-button'} disabled={!canUseScreenShare || busy} onClick={() => void toggleMedia('screen')} title={canUseScreenShare ? 'اشتراک صفحه' : 'برای فعال‌سازی باید درخواست را بپذیرید'}>
        <MonitorUp size={17}/><span>{isScreenShareEnabled ? 'توقف اشتراک' : 'اشتراک صفحه'}</span>
      </button>
      <button type="button" className="room-media-button" onClick={onOpenChat}><BookOpen size={17}/><span>گفتگو</span></button>
      <button type="button" className="room-media-button leave-room" onClick={onLeave}><DoorOpen size={17}/><span>خروج</span></button>
    </div>
  </section>;
}

function ChatPane({ user, code, isModerator }: { user: User; code: string; isModerator: boolean }) {
  const [chatMessages, setChatMessages] = useState<RoomChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const listRef = useRef<HTMLDivElement>(null);
  const shouldStickToBottom = useRef(true);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const result = await api<{ messages: RoomChatMessage[] }>(`/api/rooms/${encodeURIComponent(code)}/messages`);
        if (alive) {
          setChatMessages(result.messages || []);
          setError('');
        }
      } catch (cause) {
        if (alive) setError(cause instanceof Error ? cause.message : 'دریافت گفتگو انجام نشد.');
      } finally {
        if (alive) setLoading(false);
      }
    };
    void poll();
    const timer = window.setInterval(poll, 1800);
    return () => { alive = false; window.clearInterval(timer); };
  }, [code]);

  useEffect(() => {
    const element = listRef.current;
    if (element && shouldStickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [chatMessages]);

  async function deleteMessage(messageId: string) {
    if (!isModerator) return;
    if (!window.confirm('این پیام از گفتگوی جلسه حذف شود؟')) return;
    setError('');
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE' });
      setChatMessages(current => current.filter(message => message.id !== messageId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'حذف پیام انجام نشد.');
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || isSending) return;
    setIsSending(true);
    setError('');
    try {
      const result = await api<{ message: RoomChatMessage }>(`/api/rooms/${encodeURIComponent(code)}/messages`, {
        method: 'POST',
        body: JSON.stringify({ message }),
      });
      setChatMessages(current => [...current.filter(item => item.id !== result.message.id), result.message].slice(-150));
      setDraft('');
      shouldStickToBottom.current = true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'ارسال پیام انجام نشد.');
    } finally {
      setIsSending(false);
    }
  }

  return <div className="tool-pane skyroom-chat-pane" id="arskyroom-chat-pane">
    <div className="skyroom-chat-intro"><b>گفتگوی جلسه</b><span>تاریخچه پیام‌ها برای اعضای جلسه ذخیره می‌شود.</span></div>
    <div className="skyroom-chat-messages" ref={listRef} onScroll={event => {
      const element = event.currentTarget;
      shouldStickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 72;
    }}>
      {loading && chatMessages.length === 0 && <div className="empty small-empty">در حال دریافت گفتگو…</div>}
      {!loading && chatMessages.length === 0 && <div className="empty small-empty">هنوز پیامی ارسال نشده است.</div>}
      {chatMessages.map(message => {
        const mine = message.userId === user.id;
        return <article className={mine ? 'skyroom-chat-message mine' : 'skyroom-chat-message'} key={message.id}>
          <div className="skyroom-chat-message-head">
            <b>{mine ? 'شما' : message.username}</b>
            <time>{new Date(message.createdAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}</time>
          </div>
          <p>{message.message}</p>
          {isModerator && <button type="button" className="skyroom-chat-delete" title="حذف پیام" onClick={() => void deleteMessage(message.id)}><Trash2 size={12}/></button>}
        </article>;
      })}
    </div>
    {error && <div className="error chat-error">{error}</div>}
    <form className="skyroom-chat-compose" onSubmit={submit}>
      <input value={draft} onChange={event => setDraft(event.target.value)} placeholder="پیام خود را بنویسید…" maxLength={2000}/>
      <button type="submit" className="btn btn-primary" disabled={!draft.trim() || isSending}>{isSending ? 'ارسال…' : 'ارسال'}</button>
    </form>
  </div>;
}


function FilePane({ code, isModerator }: { code: string; isModerator: boolean }) {
  const [files, setFiles] = useState<MediaFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [tab, setTab] = useState<'upload' | 'link' | 'list'>('list');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkName, setLinkName] = useState('');
  const [preview, setPreview] = useState<{ file: MediaFile; url: string; blob: Blob } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  const refresh = useCallback(async () => {
    const result = await api<{ files: MediaFile[] }>(`/api/rooms/${encodeURIComponent(code)}/files`);
    setFiles(result.files || []);
  }, [code]);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const result = await api<{ files: MediaFile[] }>(`/api/rooms/${encodeURIComponent(code)}/files`);
        if (alive) {
          setFiles(result.files || []);
          setError('');
        }
      } catch (cause) {
        if (alive) setError(cause instanceof Error ? cause.message : 'دریافت فایل‌ها انجام نشد.');
      } finally {
        if (alive) setLoading(false);
      }
    };
    void poll();
    const timer = window.setInterval(poll, 5000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [code]);

  useEffect(() => () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
  }, [preview]);

  async function uploadFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.namedItem('file') as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) return;
    setUploading(true);
    setError('');
    setMessage('');
    try {
      const body = new FormData();
      body.append('file', file);
      await api(`/api/rooms/${encodeURIComponent(code)}/files`, { method: 'POST', body });
      form.reset();
      await refresh();
      setTab('list');
      setMessage('فایل با موفقیت به جلسه اضافه شد.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'بارگذاری فایل انجام نشد.');
    } finally {
      setUploading(false);
    }
  }

  async function addLink(event: FormEvent) {
    event.preventDefault();
    if (!linkUrl.trim()) return;
    setUploading(true);
    setError('');
    setMessage('');
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/files/link`, {
        method: 'POST',
        body: JSON.stringify({ url: linkUrl, name: linkName }),
      });
      setLinkUrl('');
      setLinkName('');
      await refresh();
      setTab('list');
      setMessage('پیوند به فهرست فایل‌های جلسه اضافه شد.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'افزودن پیوند انجام نشد.');
    } finally {
      setUploading(false);
    }
  }

  async function viewFile(file: MediaFile) {
    if (file.kind === 'link' && file.url) {
      window.open(file.url, '_blank', 'noopener,noreferrer');
      return;
    }
    setPreviewBusy(true);
    setError('');
    try {
      const blob = await apiBlob(`/api/rooms/${encodeURIComponent(code)}/files/${encodeURIComponent(file.id)}/download`);
      const url = URL.createObjectURL(blob);
      setPreview({ file, url, blob });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'نمایش فایل انجام نشد.');
    } finally {
      setPreviewBusy(false);
    }
  }

  async function downloadFile(file: MediaFile) {
    if (file.kind === 'link' && file.url) {
      window.open(file.url, '_blank', 'noopener,noreferrer');
      return;
    }
    setError('');
    try {
      const blob = await apiBlob(`/api/rooms/${encodeURIComponent(code)}/files/${encodeURIComponent(file.id)}/download`);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = file.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'دریافت فایل انجام نشد.');
    }
  }

  async function removeFile(file: MediaFile) {
    if (!window.confirm(`«${file.name}» از جلسه حذف شود؟`)) return;
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/files/${encodeURIComponent(file.id)}`, { method: 'DELETE' });
      await refresh();
      setMessage('مورد انتخاب‌شده حذف شد.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'حذف فایل انجام نشد.');
    }
  }

  return <div className="tool-pane skyroom-files-pane">
    <div className="skyroom-files-heading"><b>مدیریت فایل‌های جلسه</b><span>بارگذاری فایل، افزودن آدرس اینترنتی و فهرست همه موارد</span></div>
    {isModerator && <div className="skyroom-file-tabs">
      <button className={tab === 'upload' ? 'selected' : ''} onClick={() => setTab('upload')}><Upload size={13}/> بارگذاری فایل</button>
      <button className={tab === 'link' ? 'selected' : ''} onClick={() => setTab('link')}><Link2 size={13}/> آدرس اینترنتی</button>
      <button className={tab === 'list' ? 'selected' : ''} onClick={() => setTab('list')}><FolderOpen size={13}/> فهرست فایل‌ها</button>
    </div>}
    {!isModerator && <div className="skyroom-file-tabs"><button className="selected" onClick={() => setTab('list')}><FolderOpen size={13}/> فهرست فایل‌ها</button></div>}
    {isModerator && tab === 'upload' && <form className="skyroom-file-upload" onSubmit={uploadFile}>
      <input name="file" type="file" accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,audio/mpeg,audio/wav,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation" required/>
      <button className="btn btn-primary" disabled={uploading}>{uploading ? 'در حال بارگذاری…' : 'انتخاب و بارگذاری فایل'}</button>
      <small>تصویر، ویدئو، صوت، PDF و PPTX · حداکثر ۵۰ مگابایت برای هر فایل</small>
    </form>}
    {isModerator && tab === 'link' && <form className="skyroom-file-upload" onSubmit={addLink}>
      <label>عنوان پیوند<input value={linkName} onChange={event => setLinkName(event.target.value)} placeholder="مثلاً وب‌سایت یا منبع آموزشی"/></label>
      <label>آدرس اینترنتی<input type="url" required value={linkUrl} onChange={event => setLinkUrl(event.target.value)} placeholder="https://example.com"/></label>
      <button className="btn btn-primary" disabled={uploading || !linkUrl.trim()}>{uploading ? 'در حال ثبت…' : 'افزودن آدرس به جلسه'}</button>
      <small>پیوند فقط ذخیره و در مرورگر اعضا باز می‌شود؛ سرور آن را واکشی نمی‌کند.</small>
    </form>}
    {error && <div className="error">{error}</div>}
    {message && <div className="success-message">{message}</div>}
    {tab === 'list' && <div className="skyroom-file-list">
      <div className="tool-section-title"><b>فهرست فایل‌ها و پیوندها</b><span>{files.length} مورد</span><button className="text-button" onClick={() => void refresh()}>به‌روزرسانی</button></div>
      {loading ? <div className="empty small-empty">در حال دریافت فایل‌ها…</div>
        : files.length === 0 ? <div className="empty small-empty">هنوز فایلی به جلسه اضافه نشده است.</div>
        : files.map(file => <article className="skyroom-file-row" key={file.id}>
          <div className="skyroom-file-kind">{file.kind === 'image' ? <Image size={17}/> : file.kind === 'video' ? <Film size={17}/> : file.kind === 'audio' ? <Music2 size={17}/> : file.kind === 'link' ? <Link2 size={17}/> : <FileText size={17}/>}</div>
          <div className="skyroom-file-info"><b>{file.name}</b><small>{file.kind === 'link' ? file.url : `${formatFileSize(file.size)} · ${file.createdBy}`}</small></div>
          <button type="button" className="tool-chip" onClick={() => void viewFile(file)} disabled={previewBusy}>
            {file.kind === 'link' ? <ExternalLink size={14}/> : <Eye size={14}/>} {file.kind === 'link' ? 'بازکردن' : 'نمایش'}
          </button>
          {file.kind !== 'link' && <button type="button" className="tool-chip" onClick={() => void downloadFile(file)}><Download size={14}/> دریافت</button>}
          {isModerator && <button type="button" className="tool-chip danger-chip" onClick={() => void removeFile(file)}><Trash2 size={14}/> حذف</button>}
        </article>)}
    </div>}
    {preview && <div className="skyroom-file-preview" role="dialog" aria-modal="true" aria-label="پیش‌نمایش فایل">
      <div className="skyroom-file-preview-head"><b>{preview.file.name}</b><button type="button" className="icon-btn" onClick={() => setPreview(null)} aria-label="بستن پیش‌نمایش"><X size={15}/></button></div>
      <div className="skyroom-file-preview-content">
        {preview.file.kind === 'image' && <img src={preview.url} alt={preview.file.name}/>}
        {preview.file.kind === 'video' && <video src={preview.url} controls playsInline/>}
        {preview.file.kind === 'audio' && <audio src={preview.url} controls/>}
        {preview.file.kind === 'document' && preview.file.name.toLowerCase().endsWith('.pptx')
          ? <PptxViewer src={preview.blob} options={{ mode: 'slideshow', scale: 'contain', textDirection: 'auto', dir: 'rtl' }}/>
          : preview.file.kind === 'document' && <iframe src={preview.url} title={preview.file.name}/>}
      </div>
    </div>}
  </div>;
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
type MeetingDeviceKind = 'audioinput' | 'videoinput' | 'audiooutput';

function MeetingSettingsDialog({ onClose }: { onClose: () => void }) {
  const room = useRoomContext();
  const [tab, setTab] = useState<'general' | 'audio-video'>('audio-video');
  const [devices, setDevices] = useState<Record<MeetingDeviceKind, MediaDeviceInfo[]>>({
    audioinput: [],
    videoinput: [],
    audiooutput: [],
  });
  const [active, setActive] = useState<Record<MeetingDeviceKind, string>>({
    audioinput: '',
    videoinput: '',
    audiooutput: '',
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const refreshDevices = useCallback(async (requestPermission = false) => {
    setLoading(true);
    setError('');
    try {
      const [audioinput, videoinput, audiooutput] = await Promise.all([
        LiveKitRoomClass.getLocalDevices('audioinput', requestPermission),
        LiveKitRoomClass.getLocalDevices('videoinput', requestPermission),
        LiveKitRoomClass.getLocalDevices('audiooutput', false),
      ]);
      setDevices({ audioinput, videoinput, audiooutput });
      setActive({
        audioinput: room.getActiveDevice('audioinput') || 'default',
        videoinput: room.getActiveDevice('videoinput') || 'default',
        audiooutput: room.getActiveDevice('audiooutput') || 'default',
      });
      setMessage('فهرست دستگاه‌ها به‌روز شد.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'دریافت دستگاه‌های رسانه انجام نشد.');
    } finally {
      setLoading(false);
    }
  }, [room]);

  useEffect(() => {
    void refreshDevices(false);
    const onDeviceChange = () => { void refreshDevices(false); };
    if (navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
      return () => navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
    }
    return undefined;
  }, [refreshDevices]);

  async function changeDevice(kind: MeetingDeviceKind, deviceId: string) {
    setError('');
    setMessage('');
    try {
      await room.switchActiveDevice(kind, deviceId);
      setActive(current => ({ ...current, [kind]: deviceId }));
      setMessage(kind === 'audioinput' ? 'میکروفون فعال تغییر کرد.'
        : kind === 'videoinput' ? 'دوربین فعال تغییر کرد.'
        : 'بلندگوی فعال تغییر کرد.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تغییر دستگاه انجام نشد.');
      setActive(current => ({
        ...current,
        [kind]: room.getActiveDevice(kind) || 'default',
      }));
    }
  }

  const deviceOptions = (kind: MeetingDeviceKind, emptyLabel: string) => {
    const available = devices[kind];
    return <>
      <option value="default">دستگاه پیش‌فرض</option>
      {available.filter(device => device.deviceId && device.deviceId !== 'default').map((device, index) =>
        <option value={device.deviceId} key={device.deviceId}>
          {device.label || `${emptyLabel} ${index + 1}`}
        </option>
      )}
    </>;
  };

  return <div className="ars-modal-backdrop" role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="ars-modal meeting-settings-modal" role="dialog" aria-modal="true" aria-labelledby="meeting-settings-title">
      <header className="ars-modal-header">
        <div><small>AR SKYROOM</small><h2 id="meeting-settings-title">تنظیمات جلسه</h2></div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="بستن"><X size={17}/></button>
      </header>
      <div className="ars-modal-tabs">
        <button className={tab === 'general' ? 'selected' : ''} onClick={() => setTab('general')}><Settings size={14}/> عمومی</button>
        <button className={tab === 'audio-video' ? 'selected' : ''} onClick={() => setTab('audio-video')}><Video size={14}/> صدا و تصویر</button>
      </div>
      {tab === 'general' ? <div className="ars-modal-content">
        <div className="ars-setting-row"><span>وضعیت اتصال</span><b className={room.state === 'connected' ? 'device-status connected' : 'device-status'}>{room.state === 'connected' ? 'متصل به جلسه' : 'در حال اتصال / قطع'}</b></div>
        <div className="ars-setting-row"><span>نام اتاق رسانه</span><b dir="ltr">{room.name || '—'}</b></div>
        <div className="ars-setting-row"><span>محدودهٔ زمانی</span><b>{Intl.DateTimeFormat().resolvedOptions().timeZone || '—'}</b></div>
        <p className="tool-footnote">برای تغییر دوربین، میکروفون یا بلندگو به زبانهٔ «صدا و تصویر» بروید.</p>
      </div> : <div className="ars-modal-content">
        <div className="ars-device-section">
          <div className="ars-device-label"><Mic size={16}/><div><b>میکروفون</b><small>دستگاه ورودی صدا</small></div></div>
          <select value={active.audioinput || 'default'} onChange={event => void changeDevice('audioinput', event.target.value)}>
            {deviceOptions('audioinput', 'میکروفون')}
          </select>
        </div>
        <div className="ars-device-section">
          <div className="ars-device-label"><Video size={16}/><div><b>دوربین</b><small>دستگاه ورودی تصویر</small></div></div>
          <select value={active.videoinput || 'default'} onChange={event => void changeDevice('videoinput', event.target.value)}>
            {deviceOptions('videoinput', 'دوربین')}
          </select>
        </div>
        <div className="ars-device-section">
          <div className="ars-device-label"><Headphones size={16}/><div><b>بلندگو</b><small>دستگاه خروجی صدا (در مرورگرهای پشتیبانی‌شده)</small></div></div>
          <select value={active.audiooutput || 'default'} onChange={event => void changeDevice('audiooutput', event.target.value)}>
            {deviceOptions('audiooutput', 'بلندگو')}
          </select>
        </div>
        <button type="button" className="btn btn-ghost ars-refresh-devices" onClick={() => void refreshDevices(true)} disabled={loading}>
          {loading ? <Loader2 className="spin" size={14}/> : <Activity size={14}/>}
          {loading ? 'در حال شناسایی…' : 'شناسایی دوباره دستگاه‌ها'}
        </button>
        <p className="tool-footnote">برای نمایش نام دستگاه‌ها ممکن است مرورگر اجازهٔ دسترسی به میکروفون یا دوربین بخواهد. انتخاب دستگاه فقط روی همین مرورگر اعمال می‌شود.</p>
      </div>}
      {message && <div className="ars-modal-message success-message"><Check size={13}/>{message}</div>}
      {error && <div className="ars-modal-message error">{error}</div>}
      <footer className="ars-modal-footer"><button className="btn btn-primary" onClick={onClose}>بستن تنظیمات</button></footer>
    </section>
  </div>;
}

function MeetingAccountDialog({ user, role, roomTitle, onClose }: {
  user: User;
  role: 'owner' | 'admin' | 'default';
  roomTitle: string;
  onClose: () => void;
}) {
  const roleLabel = role === 'owner' ? 'مالک جلسه' : role === 'admin' ? 'مدیر جلسه' : 'شرکت‌کننده';
  return <div className="ars-modal-backdrop" role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="ars-modal account-details-modal" role="dialog" aria-modal="true" aria-labelledby="account-details-title">
      <header className="ars-modal-header">
        <div><small>حساب کاربری</small><h2 id="account-details-title">اطلاعات حساب</h2></div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="بستن"><X size={17}/></button>
      </header>
      <div className="ars-account-avatar">{user.username.slice(0, 1).toUpperCase()}</div>
      <div className="ars-account-name"><b>{user.username}</b><span>{roleLabel}</span></div>
      <div className="ars-account-details">
        <div><span>نام کاربری</span><b>{user.username}</b></div>
        <div><span>شناسه حساب</span><b dir="ltr">{user.id}</b></div>
        <div><span>نقش در این جلسه</span><b>{roleLabel}</b></div>
        <div><span>نام جلسه</span><b>{roomTitle}</b></div>
        <div><span>عضویت از</span><b>{new Date(user.createdAt).toLocaleDateString('fa-IR')}</b></div>
      </div>
      <footer className="ars-modal-footer"><button className="btn btn-primary" onClick={onClose}>متوجه شدم</button></footer>
    </section>
  </div>;
}

export function MeetingWorkspace({
  user,
  room: meetingRoom,
  role,
  onClose,
  onBeforeLeave,
}: {
  user: User;
  room: Room;
  role: 'owner' | 'admin' | 'default';
  onClose: () => void;
  onBeforeLeave: () => void;
}) {
  const room = useRoomContext();
  const liveParticipants = useParticipants();
  const code = meetingRoom.address || meetingRoom.code;
  const [activeTool, setActiveTool] = useState<ToolName>(null);
  const [localRole, setLocalRole] = useState<'owner' | 'admin' | 'default'>(role);
  const [allowedMediaSources, setAllowedMediaSources] = useState<number[]>([]);
  const [mediaStateError, setMediaStateError] = useState('');
  const [requests, setRequests] = useState<PermissionRequestState>({ incoming: [], outgoing: [] });
  const [permissionMessage, setPermissionMessage] = useState('');
  const [permissionError, setPermissionError] = useState('');
  const [closing, setClosing] = useState(false);
  const [bannedUsers, setBannedUsers] = useState<BannedUser[]>([]);
  const [mediaRestrictions, setMediaRestrictions] = useState<UserMediaRestriction[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  useEffect(() => {
    setLocalRole(role);
  }, [role]);

  useEffect(() => {
    const onLocalMetadataChanged = (_previousMetadata: string | undefined, participant: { identity: string; metadata?: string }) => {
      if (participant.identity !== room.localParticipant.identity) return;
      try {
        const metadata = JSON.parse(participant.metadata || '{}');
        const nextRole = metadata.role === 'owner' || metadata.role === 'admin' ? metadata.role : 'default';
        setLocalRole(nextRole);
        if (nextRole === 'default') {
          setAllowedMediaSources([]);
          void Promise.allSettled([
            room.localParticipant.setMicrophoneEnabled(false),
            room.localParticipant.setCameraEnabled(false),
            room.localParticipant.setScreenShareEnabled(false),
          ]);
        }
      } catch {
        setLocalRole('default');
        setAllowedMediaSources([]);
        void Promise.allSettled([
          room.localParticipant.setMicrophoneEnabled(false),
          room.localParticipant.setCameraEnabled(false),
          room.localParticipant.setScreenShareEnabled(false),
        ]);
      }
    };
    room.on(RoomEvent.ParticipantMetadataChanged, onLocalMetadataChanged);
    onLocalMetadataChanged(undefined, room.localParticipant);
    return () => { room.off(RoomEvent.ParticipantMetadataChanged, onLocalMetadataChanged); };
  }, [room]);

  const isOwner = localRole === 'owner' || meetingRoom.ownerId === user.id;
  const isModerator = isOwner || localRole === 'admin';

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const result = await api<{ role: 'owner' | 'admin' | 'default'; canPublish: boolean; canPublishSources: number[] }>(`/api/rooms/${encodeURIComponent(code)}/media-state`);
        if (!alive) return;
        setAllowedMediaSources(result.canPublishSources || []);
        if (result.role !== localRole) setLocalRole(result.role);
        setMediaStateError('');
      } catch (error) {
        if (alive) {
          setAllowedMediaSources([]);
          setMediaStateError(error instanceof Error ? error.message : 'وضعیت مجوز رسانه دریافت نشد.');
        }
      }
    };
    void poll();
    const timer = window.setInterval(poll, 1800);
    return () => { alive = false; window.clearInterval(timer); };
  }, [code, localRole]);

  const refreshBans = useCallback(async () => {
    if (!isOwner) return;
    const result = await api<{ banned: BannedUser[]; restrictions: UserMediaRestriction[] }>(`/api/rooms/${encodeURIComponent(code)}/bans`);
    setBannedUsers(result.banned || []);
    setMediaRestrictions(result.restrictions || []);
  }, [code, isOwner]);

  useEffect(() => {
    if (!isOwner) {
      setBannedUsers([]);
      return;
    }
    let alive = true;
    const poll = async () => {
      try {
        const result = await api<{ banned: BannedUser[]; restrictions: UserMediaRestriction[] }>(`/api/rooms/${encodeURIComponent(code)}/bans`);
        if (alive) {
          setBannedUsers(result.banned || []);
          setMediaRestrictions(result.restrictions || []);
        }
      } catch (error) {
        if (alive) setPermissionError(error instanceof Error ? error.message : 'فهرست مسدودها دریافت نشد.');
      }
    };
    void poll();
    const timer = window.setInterval(poll, 6000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [code, isOwner]);

  async function moderateUser(userId: string, username: string, action: 'ban' | 'unban' | 'kick' | 'mute_microphone' | 'unmute_microphone' | 'mute_camera' | 'unmute_camera') {
    if (!isOwner || !userId) return;
    if (action === 'ban' && !window.confirm(`آیا می‌خواهید ${username} را از این جلسه مسدود کنید؟`)) return;
    if (action === 'kick' && !window.confirm(`آیا می‌خواهید ${username} را موقتاً از جلسه خارج کنید؟`)) return;
    setPermissionError('');
    setPermissionMessage('');
    try {
      const result = await api<{ action: string; removed?: number; mutedTracks?: number }>(`/api/rooms/${encodeURIComponent(code)}/participants/${encodeURIComponent(userId)}/moderation`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      const messages: Record<string, string> = {
        ban: `${username} از این جلسه مسدود شد.`,
        unban: `محدودیت ${username} برداشته شد.`,
        kick: `${username} از جلسه خارج شد.`,
        mute_microphone: `محدودیت مدیریتی میکروفون ${username} اعمال شد.`,
        unmute_microphone: `محدودیت مدیریتی میکروفون ${username} برداشته شد؛ روشن کردن آن با خود کاربر است.`,
        mute_camera: `محدودیت مدیریتی دوربین ${username} اعمال شد.`,
        unmute_camera: `محدودیت مدیریتی دوربین ${username} برداشته شد؛ روشن کردن آن با خود کاربر است.`,
      };
      setPermissionMessage(messages[action] || 'عملیات انجام شد.');
      await refreshBans().catch(() => {});
    } catch (error) {
      setPermissionError(error instanceof Error ? error.message : 'عملیات مدیریت شرکت‌کننده انجام نشد.');
    }
  }
  const canUseMicrophone = allowedMediaSources.includes(2);
  const canUseCamera = allowedMediaSources.includes(1);
  const canUseScreenShare = allowedMediaSources.includes(3) || allowedMediaSources.includes(4);
  const participants = useMemo(() => liveParticipants
    .filter(participant => participant.identity !== room.localParticipant.identity)
    .map(participant => {
      let metadata: Record<string, unknown> = {};
      try { metadata = JSON.parse(participant.metadata || '{}'); } catch { metadata = {}; }
      const participantRole = metadata.role === 'owner' || metadata.role === 'admin' ? metadata.role : 'default';
      return {
        identity: participant.identity,
        name: participant.name || String(metadata.username || participant.identity),
        userId: String(metadata.userId || ''),
        role: participantRole,
        microphoneEnabled: participant.isMicrophoneEnabled,
        cameraEnabled: participant.isCameraEnabled,
      } as RoomParticipant;
    }), [liveParticipants, room.localParticipant.identity]);

  const refreshRequests = useCallback(async () => {
    const next = await api<PermissionRequestState>(`/api/rooms/${encodeURIComponent(code)}/permission-requests`);
    setRequests(next);
  }, [code]);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const next = await api<PermissionRequestState>(`/api/rooms/${encodeURIComponent(code)}/permission-requests`);
        if (alive) setRequests(next);
        if (alive) setPermissionError('');
      } catch (error) {
        if (alive) setPermissionError(error instanceof Error ? error.message : 'دریافت درخواست‌های دسترسی ممکن نشد.');
      }
    };
    void poll();
    const timer = window.setInterval(poll, 1800);
    return () => { alive = false; window.clearInterval(timer); };
  }, [code]);

  useEffect(() => {
    if (requests.incoming.some(request => request.status === 'pending') && activeTool !== 'participants') {
      setActiveTool('participants');
    }
  }, [requests.incoming, activeTool]);

  async function sendPermissionRequest(target: RoomParticipant, permission: PermissionKind) {
    setPermissionError('');
    setPermissionMessage('');
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/permission-requests`, {
        method: 'POST',
        body: JSON.stringify({ targetIdentity: target.identity, permission }),
      });
      setPermissionMessage(`درخواست ${permissionLabel(permission)} برای ${target.name} ارسال شد.`);
      await refreshRequests();
    } catch (error) {
      setPermissionError(error instanceof Error ? error.message : 'ارسال درخواست انجام نشد.');
    }
  }

  async function respondToPermission(request: PermissionRequest, accepted: boolean) {
    setPermissionError('');
    setPermissionMessage('');
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/permission-requests/${encodeURIComponent(request.id)}/respond`, {
        method: 'POST',
        body: JSON.stringify({ accepted }),
      });
      if (accepted && request.permission === 'microphone') {
        await room.localParticipant.setMicrophoneEnabled(true);
        setPermissionMessage('درخواست پذیرفته شد و میکروفون فعال شد.');
      } else if (accepted && request.permission === 'camera') {
        await room.localParticipant.setCameraEnabled(true);
        setPermissionMessage('درخواست پذیرفته شد و دوربین فعال شد.');
      } else if (accepted && request.permission === 'screen') {
        setPermissionMessage('درخواست پذیرفته شد. حالا می‌توانید از دکمه اشتراک صفحه استفاده کنید؛ انتخاب پنجره یا صفحه همچنان با خود شماست.');
      } else {
        setPermissionMessage('درخواست رد شد؛ هیچ دسترسی‌ای فعال نشد.');
      }
      await refreshRequests();
    } catch (error) {
      setPermissionError(error instanceof Error ? error.message : 'ثبت پاسخ یا فعال‌سازی دستگاه انجام نشد.');
      await refreshRequests().catch(() => {});
    }
  }

  async function changeParticipantRole(target: RoomParticipant) {
    if (!isOwner || !target.userId) return;
    const nextRole = target.role === 'admin' ? 'default' : 'admin';
    setPermissionError('');
    setPermissionMessage('');
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/roles/${encodeURIComponent(target.userId)}`, {
        method: 'PUT',
        body: JSON.stringify({ role: nextRole }),
      });
      setPermissionMessage(nextRole === 'admin' ? `${target.name} مدیر جلسه شد.` : `دسترسی مدیریتی ${target.name} برداشته شد.`);
    } catch (error) {
      setPermissionError(error instanceof Error ? error.message : 'تغییر نقش انجام نشد.');
    }
  }

  async function leaveMeeting() {
    onBeforeLeave();
    try { await room.disconnect(); } finally { onClose(); }
  }

  async function closeRoom() {
    if (!isOwner || closing) return;
    if (!window.confirm('با بستن جلسه، همه شرکت‌کنندگان قطع می‌شوند و جلسه از فهرست حذف خواهد شد. ادامه می‌دهید؟')) return;
    setClosing(true);
    setPermissionError('');
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}`, { method: 'DELETE' });
      onClose();
    } catch (error) {
      setPermissionError(error instanceof Error ? error.message : 'بستن جلسه انجام نشد.');
      setClosing(false);
    }
  }

  return <div className="meeting-workspace">
    <div className="meeting-tools-bar">
      <div className="meeting-tools-brand"><Radio size={16}/> <span>{meetingRoom.title}</span></div>
      <button className={!activeTool ? 'meeting-tool-btn selected' : 'meeting-tool-btn'} title="نمای جلسه" aria-label="نمای جلسه" onClick={() => setActiveTool(null)}><Video size={17}/><span>جلسه</span></button>
      <button className={activeTool === 'whiteboard' ? 'meeting-tool-btn selected' : 'meeting-tool-btn'} title="وایت‌برد" onClick={() => setActiveTool('whiteboard')}><PenLine size={17}/><span>تخته</span></button>
      <button className={activeTool === 'presentations' ? 'meeting-tool-btn selected' : 'meeting-tool-btn'} title="ارائه فایل" onClick={() => setActiveTool('presentations')}><Presentation size={17}/><span>ارائه</span></button>
      <button className={activeTool === 'files' ? 'meeting-tool-btn selected' : 'meeting-tool-btn'} title="مدیریت فایل‌ها" onClick={() => setActiveTool('files')}><FileUp size={17}/><span>فایل‌ها</span></button>
      {isOwner && <>
        <button className={activeTool === 'recordings' ? 'meeting-tool-btn selected' : 'meeting-tool-btn'} title="ضبط جلسه" onClick={() => setActiveTool('recordings')}><CircleDot size={17}/><span>ضبط</span></button>
        <button className={activeTool === 'attendance' ? 'meeting-tool-btn selected' : 'meeting-tool-btn'} title="گزارش حضور" onClick={() => setActiveTool('attendance')}><Activity size={17}/><span>حضور</span></button>
      </>}
      <span className="meeting-tools-spacer"/>
      <span className="meeting-role-label">{isOwner ? 'مالک جلسه' : isModerator ? 'مدیر جلسه' : 'شرکت‌کننده'}</span>
      <button className="meeting-tool-btn" title="اطلاعات حساب" onClick={() => setAccountOpen(true)}><UserRound size={17}/></button>
      <button className="meeting-tool-btn" title="تنظیمات صدا و تصویر" onClick={() => setSettingsOpen(true)}><Settings size={17}/></button>
      <button className="meeting-tool-btn" title="شرکت‌کنندگان" onClick={() => document.getElementById('arskyroom-participants-pane')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })}><Users size={17}/></button>
      <button className="meeting-tool-btn" title="گفتگو" onClick={() => document.getElementById('arskyroom-chat-pane')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })}><BookOpen size={17}/></button>
      {isOwner && <button className="meeting-tool-btn meeting-close-room" onClick={closeRoom} disabled={closing} title="بستن جلسه"><Crown size={15}/><span>{closing ? 'در حال بستن…' : 'بستن جلسه'}</span></button>}
      <button className="meeting-tool-btn meeting-leave-room" onClick={leaveMeeting} title="خروج از جلسه"><DoorOpen size={16}/><span>خروج</span></button>
    </div>
    <div className="meeting-workspace-body">
      <main className="meeting-primary-workspace">
        <header className="meeting-primary-heading">
          <div><small>AR SKYROOM · {isOwner ? 'OWNER' : isModerator ? 'ADMIN' : 'DEFAULT'}</small><b>{activeTool === 'whiteboard' ? 'وایت‌برد گروهی' : activeTool === 'presentations' ? 'ارائه و اسلایدها' : activeTool === 'files' ? 'مدیریت فایل‌های جلسه' : activeTool === 'recordings' ? 'ضبط ابری جلسه' : activeTool === 'attendance' ? 'گزارش حضور و غیاب' : 'اتاق جلسه'}</b></div>
          {activeTool && <button className="icon-btn" onClick={() => setActiveTool(null)} title="بازگشت به جلسه"><Video size={15}/> بازگشت</button>}
        </header>
        <div className="meeting-primary-content" key={activeTool || 'stage'}>
          {(!activeTool || activeTool === 'chat' || activeTool === 'participants') && <SkyroomStage
            user={user}
            canUseMicrophone={canUseMicrophone}
            canUseCamera={canUseCamera}
            canUseScreenShare={canUseScreenShare}
            onOpenChat={() => document.getElementById('arskyroom-chat-pane')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })}
            onLeave={leaveMeeting}
            onError={setPermissionError}
          />}
          {activeTool === 'whiteboard' && <WhiteboardPane code={code} canEdit={isModerator} user={user}/>}
          {activeTool === 'presentations' && <PresentationPane code={code} isHost={isOwner}/>}
          {activeTool === 'files' && <FilePane code={code} isModerator={isModerator}/>}
          {activeTool === 'recordings' && isOwner && <RecordingPane code={code}/>}
          {activeTool === 'attendance' && isOwner && <AttendancePane code={code}/>}
        </div>
        {(permissionMessage || permissionError || mediaStateError) && <div className="meeting-inline-status">{permissionMessage && <span className="success-message"><Check size={13}/>{permissionMessage}</span>}{permissionError && <span className="error">{permissionError}</span>}{mediaStateError && <span className="error">{mediaStateError}</span>}</div>}
      </main>
      <aside className="meeting-right-rail">
        <section className="meeting-side-section" id="arskyroom-participants-pane">
          <header className="meeting-side-heading"><b><Users size={14}/> شرکت‌کنندگان</b><span>{participants.length + 1}</span></header>
          <ParticipantsPane
            participants={participants}
            incoming={requests.incoming}
            outgoing={requests.outgoing}
            isOwner={isOwner}
            isModerator={isModerator}
            onRequest={sendPermissionRequest}
            onRespond={respondToPermission}
            onChangeRole={changeParticipantRole}
          bannedUsers={bannedUsers}
          mediaRestrictions={mediaRestrictions}
          onModerate={moderateUser}
            message={permissionMessage}
            error={permissionError}
          />
        </section>
        <section className="meeting-side-section chat-side-section">
          <header className="meeting-side-heading"><b><BookOpen size={14}/> گفتگوی زنده</b><span>{requests.incoming.filter(request => request.status === 'pending').length || ''}</span></header>
          <ChatPane user={user} code={code} isModerator={isModerator}/>
        </section>
      </aside>
    </div>
    {settingsOpen && <MeetingSettingsDialog onClose={() => setSettingsOpen(false)}/>}
    {accountOpen && <MeetingAccountDialog user={user} role={localRole} roomTitle={meetingRoom.title} onClose={() => setAccountOpen(false)}/>}
  </div>;
}

function permissionLabel(permission: PermissionKind) {
  return permission === 'microphone' ? 'میکروفون' : permission === 'camera' ? 'دوربین' : 'اشتراک صفحه';
}

function requestStatusLabel(status: PermissionRequest['status']) {
  return status === 'pending' ? 'در انتظار پاسخ'
    : status === 'accepted' ? 'پذیرفته شد'
    : status === 'declined' ? 'رد شد'
    : status === 'revoked' ? 'لغو شد'
    : 'منقضی شد';
}

function ParticipantsPane({
  participants,
  incoming,
  outgoing,
  isOwner,
  isModerator,
  onRequest,
  onRespond,
  onChangeRole,
  bannedUsers,
  mediaRestrictions,
  onModerate,
  message,
  error,
}: {
  participants: RoomParticipant[];
  incoming: PermissionRequest[];
  outgoing: PermissionRequest[];
  isOwner: boolean;
  isModerator: boolean;
  onRequest: (target: RoomParticipant, permission: PermissionKind) => void;
  onRespond: (request: PermissionRequest, accepted: boolean) => void;
  onChangeRole: (target: RoomParticipant) => void;
  bannedUsers: BannedUser[];
  mediaRestrictions: UserMediaRestriction[];
  onModerate: (userId: string, username: string, action: 'ban' | 'unban' | 'kick' | 'mute_microphone' | 'unmute_microphone' | 'mute_camera' | 'unmute_camera') => void;
  message: string;
  error: string;
}) {
  const [selectedIdentity, setSelectedIdentity] = useState('');
  const pendingIncoming = incoming.filter(request => request.status === 'pending');
  const recentOutgoing = outgoing.slice(0, 8);
  return <div className="tool-pane participants-pane">
    {pendingIncoming.length > 0 && <section className="permission-incoming">
      <div className="tool-section-title"><b><ShieldCheck size={14}/> درخواست اجازه</b><span>{pendingIncoming.length} مورد</span></div>
      {pendingIncoming.map(request => <article className="permission-request-card" key={request.id}>
        <div><b>{request.requesterName}</b><small>درخواست فعال‌سازی {permissionLabel(request.permission)}</small><small className="permission-expiry"><Clock size={12}/> مهلت پاسخ محدود است</small></div>
        <div className="permission-request-actions">
          <button className="btn btn-primary small-btn" onClick={() => onRespond(request, true)}><Check size={13}/> قبول</button>
          <button className="btn btn-ghost small-btn" onClick={() => onRespond(request, false)}><X size={13}/> رد</button>
        </div>
      </article>)}
      <p className="tool-footnote">با رد درخواست، میکروفون، دوربین یا صفحه شما از طرف مدیر فعال نمی‌شود.</p>
    </section>}
    <div className="tool-section-title"><b>افراد حاضر در جلسه</b><span>{participants.length} نفر دیگر</span></div>
    {participants.length === 0 ? <div className="empty small-empty">فعلاً شرکت‌کننده دیگری در جلسه نیست.</div> : <div className="room-participant-list">
      {participants.map(person => {
        const expanded = selectedIdentity === person.identity;
        return <article className={expanded ? 'room-participant expanded' : 'room-participant'} key={person.identity}>
          <button type="button" className="room-participant-main" aria-expanded={expanded}
            onClick={() => setSelectedIdentity(current => current === person.identity ? '' : person.identity)}>
            <span className="room-participant-avatar">{person.name.slice(0, 1).toUpperCase()}</span>
            <div><b>{person.name}</b><small>{person.role === 'admin' ? 'مدیر جلسه' : person.role === 'owner' ? 'مالک جلسه' : 'پیش‌فرض'}</small></div>
            <span className="participant-expand-label">{expanded ? 'بستن' : 'مدیریت'}</span>
          </button>
          {isModerator && person.role === 'default' && expanded && <div className="participant-action-menu">
            <span className="participant-menu-hint">ارسال درخواست؛ فعال‌سازی فقط پس از تأیید خود کاربر</span>
            <button className="tool-chip" onClick={() => onRequest(person, 'microphone')}><Mic size={13}/> درخواست اجازه میکروفون</button>
            <button className="tool-chip" onClick={() => onRequest(person, 'camera')}><Video size={13}/> درخواست اجازه دوربین</button>
            <button className="tool-chip" onClick={() => onRequest(person, 'screen')}><MonitorUp size={13}/> درخواست اشتراک صفحه</button>
          </div>}
          {isOwner && person.userId && person.role !== 'owner' && expanded && <div className="participant-action-menu owner-controls">
            <b className="participant-menu-hint">کنترل‌های مالک جلسه</b>
            <button className="tool-chip" onClick={() => onModerate(person.userId, person.name, mediaRestrictions.some(item => item.id === person.userId && item.microphone) ? 'unmute_microphone' : 'mute_microphone')}>
              <Mic size={13}/>{mediaRestrictions.some(item => item.id === person.userId && item.microphone) ? 'رفع محدودیت میکروفون' : 'محدودکردن میکروفون'}
            </button>
            <button className="tool-chip" onClick={() => onModerate(person.userId, person.name, mediaRestrictions.some(item => item.id === person.userId && item.camera) ? 'unmute_camera' : 'mute_camera')}>
              <Video size={13}/>{mediaRestrictions.some(item => item.id === person.userId && item.camera) ? 'رفع محدودیت دوربین' : 'محدودکردن دوربین'}
            </button>
            <button className="tool-chip" onClick={() => onModerate(person.userId, person.name, 'kick')}><X size={13}/> خروج موقت از جلسه</button>
            <button className="tool-chip danger-chip" onClick={() => onModerate(person.userId, person.name, 'ban')}><ShieldCheck size={13}/> مسدودکردن از جلسه</button>
            <button className="tool-chip role-chip" onClick={() => onChangeRole(person)}>
              <UserCog size={13}/>{person.role === 'admin' ? 'برداشتن نقش مدیر' : 'ارتقای کاربر به مدیر'}
            </button>
          </div>}
        </article>;
      })}
    </div>}
    {isOwner && bannedUsers.length > 0 && <section className="permission-outgoing banned-users">
      <div className="tool-section-title"><b>کاربران مسدودشده</b><span>{bannedUsers.length} نفر</span></div>
      {bannedUsers.map(person => <div className="permission-outgoing-row" key={person.id}>
        <span>{person.username}</span>
        <button className="text-button" onClick={() => onModerate(person.id, person.username, 'unban')}>رفع مسدودی</button>
      </div>)}
    </section>}
    {recentOutgoing.length > 0 && <section className="permission-outgoing">
      <div className="tool-section-title"><b>درخواست‌های ارسال‌شده</b><span>{recentOutgoing.length} مورد</span></div>
      {recentOutgoing.map(request => <div className="permission-outgoing-row" key={request.id}>
        <span>{permissionLabel(request.permission)} · {request.targetName || 'شرکت‌کننده'}</span>
        <small className={request.status}>{requestStatusLabel(request.status)}</small>
      </div>)}
    </section>}
    {!isModerator && <p className="tool-footnote">نقش پیش‌فرض در ابتدا اجازه انتشار صدا، تصویر یا صفحه ندارد. هر رسانه فقط بعد از قبول درخواست جداگانه توسط خود کاربر فعال می‌شود.</p>}
    {isModerator && !isOwner && <p className="tool-footnote">مدیر می‌تواند درخواست دسترسی رسانه بفرستد و وایت‌برد را ویرایش کند؛ تعیین مدیر جدید، ضبط، گزارش حضور و بستن جلسه فقط در اختیار مالک است.</p>}
    {message && <div className="success-message"><Check size={14}/>{message}</div>}
    {error && <div className="error">{error}</div>}
  </div>;
}

function WhiteboardPane({ code, canEdit, user }: { code: string; canEdit: boolean; user: User }) {
  const room = useRoomContext();
  const [strokes, setStrokes] = useState<WhiteboardStroke[]>([]);
  const [color, setColor] = useState('#e9edf7');
  const [width, setWidth] = useState(4);
  const [tool, setTool] = useState<'pen' | 'eraser' | 'text' | 'pan'>('pen');
  const [draft, setDraft] = useState<WhiteboardStroke | null>(null);
  const draftRef = useRef<WhiteboardStroke | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panDragRef = useRef<{ pointerX: number; pointerY: number; originX: number; originY: number } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const canvasWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    api<{ strokes: WhiteboardStroke[] }>(`/api/rooms/${encodeURIComponent(code)}/whiteboard`)
      .then(result => { if (alive) setStrokes(result.strokes || []); })
      .catch(e => { if (alive) setError(e.message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [code]);

  useEffect(() => {
    const onData = (payload: Uint8Array, participant?: unknown, _kind?: unknown, topic?: string) => {
      if (topic !== WHITEBOARD_TOPIC || !roleOfDataSender(participant)) return;
      try {
        const message = JSON.parse(decoder.decode(payload));
        if (message.type === 'stroke' && message.stroke?.id) {
          setStrokes(current => current.some(s => s.id === message.stroke.id) ? current : [...current, message.stroke].slice(-500));
        } else if (message.type === 'remove' && message.id) {
          setStrokes(current => current.filter(stroke => stroke.id !== message.id));
        } else if (message.type === 'clear') {
          setStrokes([]);
        }
      } catch {
        // Ignore invalid packets; the server remains the source of truth for saved strokes.
      }
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => { room.off(RoomEvent.DataReceived, onData); };
  }, [room]);

  useEffect(() => {
    const onFullscreenChange = () => setFullscreen(document.fullscreenElement === canvasWrapRef.current);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const pointFromEvent = (event: PointerEvent<SVGSVGElement>): Point => {
    const svg = event.currentTarget;
    const matrix = svg.getScreenCTM();
    if (matrix) {
      const point = svg.createSVGPoint();
      point.x = event.clientX;
      point.y = event.clientY;
      const local = point.matrixTransform(matrix.inverse());
      return {
        x: Math.max(0, Math.min(1, local.x / 1000)),
        y: Math.max(0, Math.min(1, local.y / 600)),
      };
    }
    const rect = svg.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(rect.width, 1))),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(rect.height, 1))),
    };
  };

  function startStroke(event: PointerEvent<SVGSVGElement>) {
    if ((!canEdit && tool !== 'pan') || busy) return;
    event.preventDefault();
    if (tool === 'pan') {
      event.currentTarget.setPointerCapture(event.pointerId);
      panDragRef.current = {
        pointerX: event.clientX,
        pointerY: event.clientY,
        originX: pan.x,
        originY: pan.y,
      };
      return;
    }
    const first = pointFromEvent(event);
    const text = tool === 'text' ? window.prompt('متن موردنظر برای درج روی تخته:')?.trim() : undefined;
    if (tool === 'text' && !text) return;
    if (tool !== 'text') event.currentTarget.setPointerCapture(event.pointerId);

    const next: WhiteboardStroke = {
      id: crypto.randomUUID(),
      color: tool === 'eraser' ? '#030509' : color,
      width: tool === 'eraser' ? Math.max(16, width * 4) : width,
      tool,
      ...(tool === 'text' ? { text: text!.slice(0, 240) } : {}),
      points: [first],
      username: user.username,
      createdAt: new Date().toISOString(),
    };
    draftRef.current = next;
    setDraft(next);
    if (tool === 'text') requestAnimationFrame(() => { void finishStroke(); });
  }

  function moveStroke(event: PointerEvent<SVGSVGElement>) {
    if (tool === 'pan' && panDragRef.current) {
      event.preventDefault();
      const drag = panDragRef.current;
      setPan({
        x: drag.originX + event.clientX - drag.pointerX,
        y: drag.originY + event.clientY - drag.pointerY,
      });
      return;
    }
    if (!draftRef.current || draftRef.current.tool === 'text') return;
    event.preventDefault();
    const next = { ...draftRef.current, points: [...draftRef.current.points, pointFromEvent(event)].slice(-300) };
    draftRef.current = next;
    setDraft(next);
  }

  async function finishStroke() {
    if (panDragRef.current) {
      panDragRef.current = null;
      return;
    }
    const finished = draftRef.current;
    if (!finished) return;
    draftRef.current = null;
    setDraft(null);
    setBusy(true);
    setError('');
    try {
      const result = await api<{ stroke: WhiteboardStroke }>(`/api/rooms/${encodeURIComponent(code)}/whiteboard/strokes`, {
        method: 'POST',
        body: JSON.stringify({ stroke: finished }),
      });
      setStrokes(current => [...current.filter(s => s.id !== result.stroke.id), result.stroke].slice(-500));
      await publishRoomMessage(room, WHITEBOARD_TOPIC, { type: 'stroke', stroke: result.stroke });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ذخیره قلم انجام نشد.');
    } finally {
      setBusy(false);
    }
  }

  async function undoLastStroke() {
    if (!canEdit || busy || strokes.length === 0) return;
    const target = strokes[strokes.length - 1];
    setBusy(true);
    setError('');
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/whiteboard/strokes/${encodeURIComponent(target.id)}`, { method: 'DELETE' });
      setStrokes(current => current.filter(stroke => stroke.id !== target.id));
      await publishRoomMessage(room, WHITEBOARD_TOPIC, { type: 'remove', id: target.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'برگرداندن آخرین حرکت انجام نشد.');
    } finally {
      setBusy(false);
    }
  }

  async function clearBoard() {
    if (!canEdit || busy) return;
    if (!window.confirm('تمام محتوای تخته برای همهٔ افراد پاک شود؟')) return;
    setBusy(true);
    setError('');
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/whiteboard`, { method: 'DELETE' });
      setStrokes([]);
      await publishRoomMessage(room, WHITEBOARD_TOPIC, { type: 'clear' });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'پاک‌کردن تخته انجام نشد.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === canvasWrapRef.current) await document.exitFullscreen();
      else await canvasWrapRef.current?.requestFullscreen();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'تمام‌صفحه فعال نشد.');
    }
  }

  const drawStroke = (stroke: WhiteboardStroke) => {
    const first = stroke.points[0];
    if (stroke.tool === 'text') {
      return <text key={stroke.id} x={first.x * 1000} y={first.y * 600} fill={stroke.color} fontSize={Math.max(14, stroke.width * 6)} fontWeight="600" direction="rtl" unicodeBidi="plaintext">{stroke.text}</text>;
    }
    const points = stroke.points.map(p => `${p.x * 1000},${p.y * 600}`).join(' ');
    return <polyline key={stroke.id} points={points} fill="none" stroke={stroke.color} strokeWidth={stroke.width} strokeLinecap="round" strokeLinejoin="round"/>;
  };

  return <div className="tool-pane whiteboard-pane">
    <div className="whiteboard-board-layout">
      <div className="whiteboard-toolbar whiteboard-tool-rail">
        <button className={tool === 'pan' ? 'tool-chip selected' : 'tool-chip'} title="جابجایی تخته" onClick={() => setTool('pan')}><Hand size={15}/></button>
        <button className={tool === 'pen' ? 'tool-chip selected' : 'tool-chip'} title="قلم" onClick={() => setTool('pen')} disabled={!canEdit}><PenLine size={15}/></button>
        <button className={tool === 'eraser' ? 'tool-chip selected' : 'tool-chip'} title="پاک‌کن" onClick={() => setTool('eraser')} disabled={!canEdit}><Square size={15}/></button>
        <button className={tool === 'text' ? 'tool-chip selected' : 'tool-chip'} title="نوشتن متن" onClick={() => setTool('text')} disabled={!canEdit}><Type size={15}/></button>
        <label className="color-control" title="رنگ قلم"><input type="color" value={color} disabled={!canEdit} onChange={event => { setColor(event.target.value); setTool('pen'); }}/></label>
        <label className="width-control width-control-vertical"><input aria-label="ضخامت قلم" type="range" min="1" max="12" value={width} disabled={!canEdit} onChange={event => setWidth(Number(event.target.value))}/></label>
        <button className="tool-chip" title="برگرداندن آخرین حرکت" onClick={() => void undoLastStroke()} disabled={!canEdit || busy || strokes.length === 0}><Undo2 size={15}/></button>
        <button className="tool-chip" title="کوچک‌نمایی" onClick={() => setZoom(value => Math.max(0.65, Number((value - 0.15).toFixed(2))))}><ZoomOut size={15}/></button>
        <span className="whiteboard-zoom-value">{Math.round(zoom * 100)}%</span>
        <button className="tool-chip" title="بزرگ‌نمایی" onClick={() => setZoom(value => Math.min(2.5, Number((value + 0.15).toFixed(2))))}><ZoomIn size={15}/></button>
        <button className="tool-chip" title={fullscreen ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'} onClick={() => void toggleFullscreen()}><Maximize size={15}/></button>
        <button className="tool-chip danger-chip" title="پاک‌کردن همه" onClick={() => void clearBoard()} disabled={!canEdit || busy}><Trash2 size={15}/></button>
      </div>
      <div className="whiteboard-canvas-wrap" ref={canvasWrapRef}>
        {loading && <div className="tool-overlay"><Loader2 className="spin" size={18}/> در حال بارگذاری تخته…</div>}
        <svg className={tool === 'pan' ? 'whiteboard-canvas panning' : canEdit ? 'whiteboard-canvas' : 'whiteboard-canvas read-only'} viewBox="0 0 1000 600" preserveAspectRatio="none"
          style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: 'center center' }}
          onPointerDown={startStroke} onPointerMove={moveStroke} onPointerUp={finishStroke}
          onPointerCancel={finishStroke} onContextMenu={event => event.preventDefault()}>
          <rect x="0" y="0" width="1000" height="600" fill="#030509"/>
          {strokes.map(drawStroke)}
          {draft && drawStroke(draft)}
        </svg>
      </div>
    </div>
    <div className="tool-footnote"><span>{strokes.length} حرکت ذخیره‌شده</span><span>{busy ? 'در حال ذخیره…' : canEdit ? 'قلم، متن، پاک‌کن و بزرگ‌نمایی برای همه همگام می‌شود' : 'حالت مشاهده؛ ویرایش فقط برای مالک و مدیران'}</span></div>
    {error && <div className="error">{error}</div>}
  </div>;
}

function PresentationPane({ code, isHost }: { code: string; isHost: boolean }) {
  const room = useRoomContext();
  const [presentations, setPresentations] = useState<PresentationFile[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [fileUrl, setFileUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const pptxRef = useRef<any>(null);
  const activeFile = useMemo(() => presentations.find(item => item.id === activeId) || null, [presentations, activeId]);

  const refresh = useCallback(async () => {
    const result = await api<{
      presentations: PresentationFile[];
      activePresentationId: string | null;
      activePresentationPage: number;
    }>(`/api/rooms/${encodeURIComponent(code)}/presentations`);
    setPresentations(result.presentations || []);
    setActiveId(result.activePresentationId);
    setPage(Number(result.activePresentationPage || 0));
  }, [code]);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const result = await api<{
          presentations: PresentationFile[];
          activePresentationId: string | null;
          activePresentationPage: number;
        }>(`/api/rooms/${encodeURIComponent(code)}/presentations`);
        if (!alive) return;
        setPresentations(result.presentations || []);
        setActiveId(result.activePresentationId);
        setPage(Number(result.activePresentationPage || 0));
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'دریافت فهرست ارائه‌ها ناموفق بود.');
      } finally {
        if (alive) setLoading(false);
      }
    };
    poll();
    const timer = window.setInterval(poll, 3000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [code]);

  useEffect(() => {
    let alive = true;
    setBlob(null);
    setFileUrl('');
    if (!activeId) return () => { alive = false; };
    apiBlob(`/api/rooms/${encodeURIComponent(code)}/presentations/${encodeURIComponent(activeId)}/file`)
      .then(file => { if (alive) setBlob(file); })
      .catch(e => { if (alive) setError(e.message || 'بازکردن فایل ارائه ممکن نشد.'); });
    return () => { alive = false; };
  }, [code, activeId]);

  useEffect(() => {
    if (!blob || activeFile?.type !== 'pdf') return;
    const url = URL.createObjectURL(blob);
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [blob, activeFile?.type]);

  useEffect(() => {
    if (activeFile?.type === 'pptx' && pptxRef.current && typeof pptxRef.current.goTo === 'function') {
      pptxRef.current.goTo(page);
    }
  }, [page, activeFile?.type, blob]);

  useEffect(() => {
    const onData = (payload: Uint8Array, participant?: unknown, _kind?: unknown, topic?: string) => {
      if (topic !== PRESENTATION_TOPIC || roleOfDataSender(participant) !== 'owner') return;
      try {
        const message = JSON.parse(decoder.decode(payload));
        if (message.type === 'page' && Number.isInteger(message.page)) setPage(Math.max(0, message.page));
      } catch {
        // Ignore malformed presentation-control packets.
      }
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => { room.off(RoomEvent.DataReceived, onData); };
  }, [room]);

  async function updatePage(nextPage: number) {
    if (!isHost) return;
    const safePage = Math.max(0, Math.min(2000, Math.trunc(nextPage)));
    setPage(safePage);
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/presentations/page`, {
        method: 'POST',
        body: JSON.stringify({ page: safePage }),
      });
      await publishRoomMessage(room, PRESENTATION_TOPIC, { type: 'page', page: safePage });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'همگام‌سازی صفحه ارائه انجام نشد.');
    }
  }

  async function activate(id: string | null) {
    if (!isHost) return;
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/presentations/${id || 'none'}/activate`, { method: 'POST' });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'انتخاب ارائه انجام نشد.');
    }
  }

  async function uploadFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = form.elements.namedItem('presentation') as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) return;
    const data = new FormData();
    data.append('file', file);
    setUploading(true);
    setError('');
    try {
      const result = await api<{ presentation: PresentationFile }>(`/api/rooms/${encodeURIComponent(code)}/presentations`, {
        method: 'POST',
        body: data,
      });
      await refresh();
      await activate(result.presentation.id);
      if (input) input.value = '';
    } catch (e) {
      setError(e instanceof Error ? e.message : 'بارگذاری فایل انجام نشد.');
    } finally {
      setUploading(false);
    }
  }

  async function deleteFile(id: string) {
    if (!isHost) return;
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/presentations/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'حذف فایل انجام نشد.');
    }
  }

  return <div className="tool-pane presentation-pane">
    {isHost && <form className="upload-presentation" onSubmit={uploadFile}>
      <label className="upload-drop">
        <FileUp size={19}/>
        <span>انتخاب PDF یا PowerPoint</span>
        <small>حداکثر ۶۰ مگابایت</small>
        <input name="presentation" type="file" accept=".pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation" required/>
      </label>
      <button className="btn btn-primary" disabled={uploading}>{uploading ? <Loader2 className="spin" size={15}/> : <Upload size={15}/>} بارگذاری</button>
    </form>}
    <div className="presentation-list">
      <div className="tool-section-title"><b>فایل‌های جلسه</b><span>{presentations.length} فایل</span></div>
      {loading ? <div className="empty small-empty">در حال بارگذاری…</div> : presentations.length === 0 ? <div className="empty small-empty">هنوز فایلی برای ارائه وجود ندارد.</div> : presentations.map(file => <div className={file.id === activeId ? 'presentation-item active' : 'presentation-item'} key={file.id}>
        <span className="presentation-file-icon">{file.type === 'pdf' ? <FileText size={17}/> : <Presentation size={17}/>}</span>
        <button className="presentation-select" onClick={() => activate(file.id)}><b>{file.name}</b><small>{file.type.toUpperCase()} · {(file.size / (1024 * 1024)).toFixed(1)} MB</small></button>
        {isHost && <button className="icon-btn mini-icon" title="حذف فایل" onClick={() => deleteFile(file.id)}><Trash2 size={14}/></button>}
      </div>)}
    </div>
    {activeFile && <div className="presentation-stage">
      <div className="presentation-stage-heading">
        <b>{activeFile.name}</b>
        {isHost && <button className="btn btn-ghost small-btn" onClick={() => activate(null)}>پایان ارائه</button>}
      </div>
      {!blob ? <div className="empty"><Loader2 className="spin" size={18}/> در حال بازکردن فایل…</div> : activeFile.type === 'pdf' ? <iframe className="pdf-frame" key={activeFile.id} src={`${fileUrl}#page=${page + 1}&view=FitH`} title={activeFile.name}/> : <div className="pptx-stage"><PptxViewer ref={pptxRef} src={blob} options={{ mode: 'slideshow', scale: 'contain', textDirection: 'auto', dir: 'rtl', keyboard: true }} onSlideChange={(index: number) => { if (isHost && index !== page) void updatePage(index); }} onError={(event: unknown) => setError(event instanceof Error ? event.message : 'نمایش فایل پاورپوینت با خطا روبه‌رو شد.')}/></div>}
      {isHost && <div className="slide-controls">
        <button className="icon-btn" onClick={() => updatePage(page - 1)} disabled={page <= 0}><ChevronRight size={17}/></button>
        <label>شماره صفحه <input type="number" min="1" max="2001" value={page + 1} onChange={e => updatePage(Math.max(0, Number(e.target.value) - 1))}/></label>
        <button className="icon-btn" onClick={() => updatePage(page + 1)}><ChevronLeft size={17}/></button>
        <span>تغییر صفحه برای همه همگام می‌شود</span>
      </div>}
    </div>}
    {error && <div className="error">{error}</div>}
    {!isHost && <p className="tool-footnote">میزبان فایل و صفحه ارائه را برای همه کنترل می‌کند.</p>}
  </div>;
}

function RecordingPane({ code }: { code: string }) {
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const refresh = useCallback(async () => {
    const result = await api<{ recordings: Recording[] }>(`/api/rooms/${encodeURIComponent(code)}/recordings`);
    setRecordings(result.recordings || []);
  }, [code]);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const result = await api<{ recordings: Recording[] }>(`/api/rooms/${encodeURIComponent(code)}/recordings`);
        if (alive) setRecordings(result.recordings || []);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'دریافت وضعیت ضبط‌ها ناموفق بود.');
      }
    };
    poll();
    const timer = window.setInterval(poll, 4000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [code]);

  const recordingInProgress = recordings.some(item => ['starting', 'recording', 'stopping'].includes(item.status));

  async function startRecording() {
    setBusy(true); setError(''); setMessage('');
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/recordings/start`, { method: 'POST' });
      setMessage('درخواست ضبط به سرور ارسال شد.');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'شروع ضبط انجام نشد.');
    } finally { setBusy(false); }
  }

  async function stopRecording(id: string) {
    setBusy(true); setError('');
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/recordings/${encodeURIComponent(id)}/stop`, { method: 'POST' });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'توقف ضبط انجام نشد.');
    } finally { setBusy(false); }
  }

  async function downloadRecording(id: string) {
    setBusy(true); setError('');
    try {
      const result = await api<{ url: string }>(`/api/rooms/${encodeURIComponent(code)}/recordings/${encodeURIComponent(id)}/download`);
      window.open(result.url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'ساخت لینک دانلود انجام نشد.');
    } finally { setBusy(false); }
  }

  const statusLabel = (status: string) => status === 'recording' ? 'در حال ضبط' : status === 'starting' ? 'در حال شروع' : status === 'stopping' ? 'در حال توقف' : status === 'complete' ? 'آماده دانلود' : status === 'failed' ? 'ناموفق' : status;

  return <div className="tool-pane recording-pane">
    <div className="recording-info"><CircleDot size={22}/><div><b>ضبط ابری جلسه</b><small>فایل پس از پایان ضبط در فضای ابری ذخیره می‌شود.</small></div></div>
    <button className={recordingInProgress ? 'btn btn-danger record-action' : 'btn btn-primary record-action'} onClick={recordingInProgress ? undefined : startRecording} disabled={busy || recordingInProgress}>
      {busy ? <Loader2 className="spin" size={16}/> : <CircleDot size={16}/>} {recordingInProgress ? 'ضبط در حال اجراست' : 'شروع ضبط جلسه'}
    </button>
    <div className="tool-section-title"><b>آرشیو ضبط‌ها</b><button className="text-button" onClick={refresh}>به‌روزرسانی</button></div>
    {recordings.length === 0 ? <div className="empty small-empty">هنوز ضبطی برای این جلسه وجود ندارد.</div> : recordings.map(item => <article className="recording-item" key={item.id}>
      <div className="recording-item-main"><b>{item.title}</b><small>{new Date(item.createdAt).toLocaleString('fa-IR')}</small><span className={item.status === 'complete' ? 'status-pill done' : item.status === 'failed' ? 'status-pill failed' : 'status-pill pending'}>{statusLabel(item.status)}</span>{item.error && <small className="recording-error">{item.error}</small>}</div>
      <div className="recording-item-actions">
        {['starting', 'recording'].includes(item.status) && <button className="icon-btn" title="توقف ضبط" onClick={() => stopRecording(item.id)} disabled={busy}><Square size={15}/></button>}
        {item.status === 'complete' && <button className="btn btn-primary small-btn" onClick={() => downloadRecording(item.id)} disabled={busy}><Download size={14}/> دانلود</button>}
      </div>
    </article>)}
    {message && <div className="success-message"><Check size={14}/>{message}</div>}
    {error && <div className="error">{error}</div>}
  </div>;
}

function AttendancePane({ code }: { code: string }) {
  const [data, setData] = useState<{
    summary: { uniqueParticipants: number; totalConnections: number; totalParticipantMinutes: number; activeParticipants: number };
    participants: { username: string; joins: number; totalSeconds: number; firstJoinedAt: string; currentlyConnected: boolean }[];
  } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    const result = await api<typeof data>(`/api/rooms/${encodeURIComponent(code)}/attendance`);
    setData(result);
  }, [code]);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const result = await api<typeof data>(`/api/rooms/${encodeURIComponent(code)}/attendance`);
        if (alive) setData(result);
        if (alive) setError('');
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'گزارش دریافت نشد.');
      } finally { if (alive) setLoading(false); }
    };
    poll();
    const timer = window.setInterval(poll, 5000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [code]);

  const formatMinutes = (seconds: number) => {
    const total = Math.max(0, Math.floor(seconds / 60));
    return total < 60 ? `${total} دقیقه` : `${Math.floor(total / 60)} ساعت و ${total % 60} دقیقه`;
  };

  function exportCsv() {
    if (!data?.participants.length) return;
    const rows = [
      ['نام کاربری', 'تعداد ورود', 'زمان کل (ثانیه)', 'اولین ورود', 'وضعیت'],
      ...data.participants.map(person => [
        person.username,
        String(person.joins),
        String(person.totalSeconds),
        new Date(person.firstJoinedAt).toLocaleString('fa-IR'),
        person.currentlyConnected ? 'حاضر' : 'خارج شده',
      ]),
    ];
    const csv = '\uFEFF' + rows.map(row =>
      row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(',')
    ).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `arskyroom-attendance-${code}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return <div className="tool-pane attendance-pane">
    <div className="attendance-stats">
      <div><small>شرکت‌کننده‌ها</small><b>{data?.summary.uniqueParticipants ?? '—'}</b></div>
      <div><small>اتصال‌ها</small><b>{data?.summary.totalConnections ?? '—'}</b></div>
      <div><small>حاضر در جلسه</small><b>{data?.summary.activeParticipants ?? '—'}</b></div>
    </div>
    <div className="tool-section-title"><b>فهرست حضور</b><div className="attendance-actions"><button className="text-button" onClick={refresh}>به‌روزرسانی</button><button className="btn btn-ghost small-btn" onClick={exportCsv} disabled={!data?.participants.length}><Download size={13}/> خروجی CSV</button></div></div>
    {loading ? <div className="empty small-empty"><Loader2 className="spin" size={17}/> در حال دریافت گزارش…</div> : !data?.participants.length ? <div className="empty small-empty">هنوز حضور ثبت‌شده‌ای وجود ندارد. این گزارش با رویدادهای اتصال LiveKit به‌روزرسانی می‌شود.</div> : <div className="attendance-list">
      {data.participants.map((person, index) => <article className="attendance-person" key={person.username + index}>
        <span className="attendance-avatar">{person.username.slice(0,1).toUpperCase()}</span>
        <div><b>{person.username}</b><small>{person.joins} بار اتصال · ورود اول: {new Date(person.firstJoinedAt).toLocaleTimeString('fa-IR', {hour:'2-digit',minute:'2-digit'})}</small></div>
        <div className="attendance-duration"><b>{formatMinutes(person.totalSeconds)}</b><small>{person.currentlyConnected ? 'اکنون حاضر' : 'خارج شده'}</small></div>
      </article>)}
    </div>}
    {error && <div className="error">{error}</div>}
    <p className="tool-footnote">زمان حضور از رویدادهای واقعی اتصال رسانه‌ای LiveKit محاسبه می‌شود، نه صرفاً بازشدن صفحه جلسه.</p>
  </div>;
}
