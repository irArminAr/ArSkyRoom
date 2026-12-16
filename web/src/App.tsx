import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { LiveKitRoom } from '@livekit/components-react';
import { Activity, ArrowLeft, BookOpen, Check, Copy, DoorOpen, Headphones, LockKeyhole, LogOut, MonitorUp, Plus, Radio, ShieldCheck, Sparkles, Users, Video } from 'lucide-react';
import { api, clearSession, getSavedUser, getToken, Room, saveSession, User } from './api';
const MeetingWorkspace = lazy(() => import('./MeetingTools').then(module => ({ default: module.MeetingWorkspace })));

function App() {
  const [user, setUser] = useState<User | null>(getSavedUser());
  const [authReady, setAuthReady] = useState(() => !getToken());
  useEffect(() => {
    if (!getToken()) {
      setAuthReady(true);
      return;
    }
    api<{ user: User }>('/api/me').then(({ user: current }) => {
      setUser(current);
      localStorage.setItem('arskyroom_user', JSON.stringify(current));
    }).catch(() => {
      clearSession();
      setUser(null);
    }).finally(() => setAuthReady(true));
  }, []);
  const signOut = () => { clearSession(); setUser(null); };
  if (!authReady) return <div className="app-loading"><Video size={28}/><b>در حال بررسی نشست کاربری…</b></div>;
  return <Routes>
    <Route path="/" element={<Home user={user} />} />
    <Route path="/login" element={user ? <Navigate to="/dashboard" replace /> : <Auth onAuth={setUser} />} />
    <Route path="/dashboard" element={user ? <Dashboard user={user} onSignOut={signOut} /> : <Navigate to="/login" replace />} />
    <Route path="/admin" element={user?.role === 'admin' ? <Admin /> : <Navigate to="/dashboard" replace />} />
    <Route path="/room/:code" element={user ? <Meeting user={user} /> : <Navigate to="/login" replace />} />
    <Route path="/:code" element={user ? <Meeting user={user} /> : <Navigate to="/login" replace />} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>;
}

function Brand() {
  return <Link className="brand" to="/"><span className="brand-icon"><Video size={20} /></span><span>Ar <b>SkyRoom</b><small>فضای حرفه‌ای گفتگو</small></span></Link>;
}

function Home({ user }: { user: User | null }) {
  const go = useNavigate();
  return <main className="home">
    <nav className="nav wrap"><Brand /><div className="nav-links"><a href="#features">امکانات</a><a href="#about">درباره ما</a></div><button className="btn btn-primary" onClick={() => go(user ? '/dashboard' : '/login')}>{user ? 'ورود به پنل' : 'ورود / ثبت‌نام'} <ArrowLeft size={16}/></button></nav>
    <section className="hero wrap">
      <div className="hero-copy"><span className="eyebrow"><i/> جلسه و کلاس آنلاین، بدون پیچیدگی</span><h1>هر گفتگو،<br/><em>یک قدم نزدیک‌تر.</em></h1><p>جلسه برگزار کن، آموزش بده و با تیمت در ارتباط باش؛ همه‌چیز در یک فضای ساده و یکپارچه.</p><div className="hero-actions"><button className="btn btn-primary btn-large" onClick={() => go(user ? '/dashboard' : '/login')}>شروع رایگان <ArrowLeft size={18}/></button><a className="btn btn-ghost btn-large" href="#features">آشنایی با امکانات</a></div><div className="proof"><ShieldCheck size={18}/><span>فضایی برای کلاس، جلسه و همکاری از هرجا</span></div></div>
      <div className="hero-art"><div className="glow"/><div className="preview"><header><span>● ● ●</span><b>جلسه تیم محصول</b><i>LIVE</i></header><div className="preview-grid"><div className="person p1">آ<span>آرمان · میزبان</span></div><div className="person p2">م<span>مریم</span></div><div className="person p3">س<span>سام</span></div><div className="screen"><MonitorUp size={28}/><b>اشتراک صفحه</b><small>ارائه در حال نمایش</small></div></div><footer><Headphones/><Video/><MonitorUp/><Radio/><DoorOpen/></footer></div><div className="float float-a"><Sparkles size={17}/> همکاری آسان</div><div className="float float-b"><Activity size={17}/> ارتباط زنده</div></div>
    </section>
    <section className="features wrap" id="features"><div className="section-title"><span>همه ابزارها، یکجا</span><h2>برای ارتباطی که جریان دارد</h2><p>از اولین سلام تا آخرین اسلاید، ابزارهای موردنیاز جلسه همراه تو هستند.</p></div><div className="feature-grid"><Feature icon={<Video/>} title="تماس صوتی و تصویری" text="ارتباط زنده با اعضای جلسه و کنترل دوربین و میکروفون."/><Feature icon={<MonitorUp/>} title="اشتراک‌گذاری صفحه" text="ارائه محتوا و نمایش صفحه برای همکاری بهتر."/><Feature icon={<Radio/>} title="گفتگوی درون جلسه" text="پیام‌رسانی در کنار تماس، بدون خروج از اتاق."/><Feature icon={<BookOpen/>} title="فضای آموزشی" text="ساخت اتاق برای کلاس، وبینار و جلسه گروهی."/></div></section>
    <section className="cta wrap" id="about"><div><span>Ar SkyRoom</span><h2>گفتگوی بعدی را همین‌جا شروع کن.</h2><p>یک اتاق بساز و فضای همکاری خودت را شکل بده.</p></div><button className="btn btn-primary btn-large" onClick={() => go(user ? '/dashboard' : '/login')}>شروع رایگان <ArrowLeft size={18}/></button></section>
    <footer className="footer wrap"><Brand/><span>© {new Date().getFullYear()} Ar SkyRoom</span></footer>
  </main>;
}

function Feature({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return <article className="feature"><span>{icon}</span><h3>{title}</h3><p>{text}</p></article>;
}

function Auth({ onAuth }: { onAuth: (user: User) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  async function submit(event: FormEvent) {
    event.preventDefault(); setError(''); setBusy(true);
    try {
      const result = await api<{ token: string; user: User }>(`/api/auth/${mode}`, {
        method: 'POST',
        body: JSON.stringify(mode === 'register' ? { username, password, confirmPassword } : { username, password }),
      });
      saveSession(result.token, result.user); onAuth(result.user); nav('/dashboard');
    } catch (e) { setError(e instanceof Error ? e.message : 'مشکلی پیش آمد.'); }
    finally { setBusy(false); }
  }
  return <main className="auth-page"><div className="auth-panel"><Brand/><div className="auth-heading"><span className="eyebrow">به جمع ما بپیوند</span><h1>{mode === 'login' ? 'خوش برگشتی!' : 'حساب خودت را بساز'}</h1><p>{mode === 'login' ? 'برای ورود، نام کاربری و رمز عبورت را وارد کن.' : 'فقط با نام کاربری و رمز عبور ثبت‌نام کن.'}</p></div>
    <div className="tabs"><button className={mode === 'login' ? 'selected' : ''} onClick={() => {setMode('login');setError('');}}>ورود</button><button className={mode === 'register' ? 'selected' : ''} onClick={() => {setMode('register');setError('');}}>ثبت‌نام</button></div>
    <form onSubmit={submit} className="form"><label>نام کاربری<input autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} placeholder="نام کاربری خود را وارد کنید" minLength={3} maxLength={24} required /></label><label>رمز عبور<input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={e => setPassword(e.target.value)} placeholder="حداقل ۸ نویسه" minLength={8} required /></label>{mode === 'register' && <label>تکرار رمز عبور<input type="password" autoComplete="new-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} placeholder="رمز عبور را دوباره وارد کن" minLength={8} required /></label>}
    {error && <div className="error">{error}</div>}<button className="btn btn-primary submit" disabled={busy}>{busy ? 'در حال بررسی…' : mode === 'login' ? 'ورود به حساب' : 'ساخت حساب'} <ArrowLeft size={17}/></button></form>
    <p className="auth-note"><LockKeyhole size={14}/> حساب کاربری تاریخ انقضا ندارد؛ فقط نشست ورود پس از ۷ روز نیاز به ورود دوباره دارد.</p><Link className="back-link" to="/">بازگشت به صفحه اصلی</Link></div></main>;
}

function Dashboard({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [address, setAddress] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [maxParticipants, setMaxParticipants] = useState('20');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const nav = useNavigate();
  const owned = useMemo(() => rooms.filter(r => r.ownerId === user.id), [rooms, user.id]);
  const base = window.location.origin + import.meta.env.BASE_URL;
  const refresh = () => api<{ rooms: Room[] }>('/api/rooms').then(r => setRooms(r.rooms)).catch(e => setError(e.message)).finally(() => setLoading(false));
  useEffect(() => { refresh(); }, []);
  async function createRoom(event: FormEvent) {
    event.preventDefault(); setError('');
    try {
      const { room } = await api<{ room: Room }>('/api/rooms', { method: 'POST', body: JSON.stringify({ title, address, description, visibility, maxParticipants: Number(maxParticipants) }) });
      setRooms(current => [room, ...current]); setShowCreate(false); setTitle(''); setAddress(''); setDescription('');
      nav(`/${encodeURIComponent(room.address || room.code)}`);
    } catch (e) { setError(e instanceof Error ? e.message : 'ساخت جلسه ناموفق بود.'); }
  }
  async function copyRoom(room: Room) {
    const url = base.replace(/\/$/, '') + '/' + encodeURIComponent(room.address || room.code);
    await navigator.clipboard.writeText(url); setCopied(room.id); window.setTimeout(() => setCopied(''), 1800);
  }
  return <main className="app-shell"><aside className="side"><Brand/><div className="side-label">منوی اصلی</div><Link className="side-link active" to="/dashboard"><Activity size={17}/> پیشخوان</Link>{user.role === 'admin' && <Link className="side-link" to="/admin"><ShieldCheck size={17}/> مدیریت</Link>}<div className="side-bottom"><div className="user-chip"><span>{user.username.slice(0,1).toUpperCase()}</span><div><b>{user.username}</b><small>{user.role === 'admin' ? 'مدیر سامانه' : 'پیش‌فرض'}</small></div></div><button className="side-link" onClick={() => {onSignOut();nav('/login');}}><LogOut size={17}/> خروج از حساب</button></div></aside>
    <section className="workspace"><header className="topbar"><div><span className="eyebrow">فضای کاری تو</span><h1>سلام، {user.username} 👋</h1></div><button className="btn btn-primary" onClick={() => setShowCreate(true)} disabled={owned.length >= 4}><Plus size={17}/> ساخت جلسه جدید</button></header>
      <div className="content"><section className="welcome-card"><div><span>Ar SkyRoom</span><h2>اینجا گفتگوها شروع می‌شوند.</h2><p>جلسه آنلاین خودت را بساز و لینک اختصاصی را با دیگران به اشتراک بگذار.</p></div><div className="welcome-symbol"><Video size={54}/></div></section>
      <div className="stat-row"><div className="stat"><span><Radio/></span><small>جلسه‌های ساخته‌شده</small><b>{owned.length} <i>/ ۴</i></b></div><div className="stat"><span><Users/></span><small>ظرفیت هر جلسه</small><b>تا ۱۰۰ نفر</b></div><div className="stat"><span><Activity/></span><small>حذف خودکار جلسه</small><b>پس از ۳ روز عدم استفاده</b></div></div>
      <div className="list-heading"><div><span className="eyebrow">مدیریت اتاق‌ها</span><h2>جلسه‌های تو</h2></div><span className="count">{owned.length} از ۴</span></div>
      {loading ? <div className="empty">در حال بارگذاری جلسه‌ها…</div> : owned.length === 0 ? <div className="empty empty-card"><div className="empty-icon"><Video size={25}/></div><h3>هنوز جلسه‌ای نساختی</h3><p>اولین جلسه‌ات را بساز و لینک آن را به اشتراک بگذار.</p><button className="btn btn-primary" onClick={() => setShowCreate(true)}><Plus size={16}/> ساخت اولین جلسه</button></div> : <div className="rooms">{owned.map(room => <article className="room-card" key={room.id}><div className="room-icon"><Video size={20}/></div><div className="room-main"><div className="room-title"><h3>{room.title}</h3><span className={room.visibility}>{room.visibility === 'public' ? 'عمومی' : 'خصوصی'}</span></div><code>/{room.address || room.code}</code><small>ظرفیت {room.maxParticipants} نفر · ساخته‌شده در {new Date(room.createdAt).toLocaleDateString('fa-IR')}</small></div><div className="room-actions"><button className="icon-btn" title="کپی لینک" onClick={() => copyRoom(room)}>{copied === room.id ? <Check size={17}/> : <Copy size={17}/>}</button><button className="btn btn-primary" onClick={() => nav('/' + encodeURIComponent(room.address || room.code))}>ورود <ArrowLeft size={15}/></button></div></article>)}</div>}
      {error && <div className="error page-error">{error}</div>}
      {showCreate && <div className="modal-backdrop" onMouseDown={e => {if(e.target === e.currentTarget)setShowCreate(false);}}><section className="modal"><header><div><span className="eyebrow">اتاق جدید</span><h2>ساخت جلسه آنلاین</h2></div><button className="icon-btn" onClick={() => setShowCreate(false)}>×</button></header><form className="form" onSubmit={createRoom}><label>نام جلسه<input value={title} onChange={e=>setTitle(e.target.value)} minLength={3} maxLength={90} required placeholder="مثلاً جلسه هفتگی تیم"/></label><label>نشانی اختصاصی<input value={address} onChange={e=>setAddress(e.target.value)} minLength={3} maxLength={50} required placeholder="team-meeting" dir="ltr"/><small className="hint">لینک جلسه: {base.replace(/\/$/,'')}/{address || 'your-meeting'}</small></label><label>توضیحات<textarea value={description} onChange={e=>setDescription(e.target.value)} maxLength={280} placeholder="توضیح کوتاه درباره جلسه (اختیاری)"/></label><div className="two-cols"><label>ظرفیت<select value={maxParticipants} onChange={e=>setMaxParticipants(e.target.value)}><option value="10">۱۰ نفر</option><option value="20">۲۰ نفر</option><option value="50">۵۰ نفر</option><option value="100">۱۰۰ نفر</option></select></label><label>دسترسی<select value={visibility} onChange={e=>setVisibility(e.target.value as 'private'|'public')}><option value="private">خصوصی</option><option value="public">عمومی</option></select></label></div>{error && <div className="error">{error}</div>}<button className="btn btn-primary submit"><Plus size={16}/> ساخت جلسه</button></form></section></div>}
    </div></section></main>;
}

function Meeting({ user }: { user: User }) {
  const { code = '' } = useParams();
  const [details, setDetails] = useState<{ token: string; serverUrl: string; role: 'owner' | 'admin' | 'default'; room: Room; iceServers: RTCIceServer[]; relayConfigured: boolean; relayError: string } | null>(null);
  const [error, setError] = useState('');
  const [connectionError, setConnectionError] = useState('');
  const [connectionState, setConnectionState] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [forceRelayOnly, setForceRelayOnly] = useState(false);
  const relayFallbackTried = useRef(false);
  const expectedDisconnect = useRef(false);
  const nav = useNavigate();

  function exitMeeting() {
    expectedDisconnect.current = true;
    nav('/dashboard');
  }

  async function fetchMeetingDetails() {
    const { room } = await api<{ room: Room }>(`/api/rooms/${encodeURIComponent(code)}`);
    const result = await api<{ token: string; serverUrl: string; role: 'owner' | 'admin' | 'default'; room: Room }>(
      `/api/rooms/${encodeURIComponent(code)}/token`,
      { method: 'POST', body: JSON.stringify({ inviteCode: code }) }
    );
    let relay: { configured: boolean; iceServers: RTCIceServer[] } = { configured: false, iceServers: [] };
    let relayError = '';
    try {
      relay = await api<{ configured: boolean; iceServers: RTCIceServer[] }>(
        `/api/rooms/${encodeURIComponent(code)}/ice-servers`,
        { method: 'POST', body: JSON.stringify({ inviteCode: code }) }
      );
    } catch (cause) {
      // TURN is a media fallback. A temporary TURN API failure must not block room signalling.
      relayError = cause instanceof Error ? cause.message : 'دریافت اطلاعات مسیر جایگزین انجام نشد.';
    }
    return {
      ...result,
      room,
      iceServers: relay.iceServers || [],
      relayConfigured: relay.configured === true,
      relayError,
    };
  }

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const next = await fetchMeetingDetails();
        if (alive) {
          setDetails(next);
          setConnectionState('connecting');
          setError('');
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : 'ورود به جلسه ممکن نشد.');
      }
    })();
    return () => { alive = false; };
  }, [code]);

  async function retryConnection(useRelay = forceRelayOnly) {
    if (retrying) return;
    expectedDisconnect.current = false;
    if (useRelay) setForceRelayOnly(true);
    setRetrying(true);
    setConnectionError('');
    setConnectionState('connecting');
    try {
      const next = await fetchMeetingDetails();
      setDetails(next);
      setConnectionAttempt(value => value + 1);
    } catch (e) {
      setConnectionError(e instanceof Error ? e.message : 'گرفتن توکن تازه برای ورود ناموفق بود.');
      setConnectionState('disconnected');
    } finally {
      setRetrying(false);
    }
  }

  function handleConnectionFailure(message: string, relayConfigured: boolean, relayError = '') {
    if (expectedDisconnect.current) return;
    if (relayConfigured && !relayFallbackTried.current) {
      relayFallbackTried.current = true;
      setForceRelayOnly(true);
      setConnectionState('connecting');
      setConnectionError('مسیر مستقیم شبکه پاسخ نداد؛ در حال امتحان مسیر رلهٔ TURN/TLS…');
      void retryConnection(true);
      return;
    }
    setConnectionState('disconnected');
    setConnectionError(relayConfigured
      ? `${message} مسیر TURN/TLS هم پاسخ نداد؛ شبکه یا سرویس رله را بررسی کنید.`
      : `${message} مسیر رسانهٔ TURN/TLS روی سرور تنظیم نشده است. ${relayError || 'در شبکه‌هایی که پورت رسانه را می‌بندند، بدون TURN اتصال برقرار نمی‌شود.'}`);
  }

  useEffect(() => {
    if (!details || connectionState !== 'connecting') return;
    const timeout = window.setTimeout(() => {
      handleConnectionFailure(
        'اتصال رسانه در ۱۵ ثانیه برقرار نشد.',
        details.relayConfigured,
        details.relayError,
      );
    }, 15000);
    return () => window.clearTimeout(timeout);
  }, [details, connectionState, connectionAttempt]);

  if (error) return <div className="meeting-state"><h2>ورود به جلسه ممکن نشد</h2><p>{error}</p><button className="btn btn-primary" onClick={() => nav('/dashboard')}>بازگشت به پیشخوان</button></div>;
  if (!details) return <div className="meeting-state">در حال آماده‌سازی اتصال جلسه…</div>;
  return <main className="meeting-page">
    <header>
      <Brand/>
      <div><b>{details.room.title}</b><small>شرکت‌کننده: {user.username} · نقش: {details.role === 'owner' ? 'مالک' : details.role === 'admin' ? 'مدیر جلسه' : 'پیش‌فرض'}</small></div>
      <button className="btn btn-danger" onClick={exitMeeting}><DoorOpen size={16}/> خروج از جلسه</button>
    </header>
    <div className="livekit-wrap">
      <LiveKitRoom
        key={connectionAttempt}
        token={details.token}
        serverUrl={details.serverUrl}
        connect
        connectOptions={details.iceServers.length > 0 ? {
          rtcConfig: {
            iceServers: details.iceServers,
            // Railway's SFU is configured for TCP media; prefer the relay path whenever TURN exists.
            ...(details.relayConfigured || forceRelayOnly ? { iceTransportPolicy: 'relay' as RTCIceTransportPolicy } : {}),
          },
        } : undefined}
        onConnected={() => { setConnectionState('connected'); setConnectionError(''); }}
        onError={(cause) => {
          if (!expectedDisconnect.current) {
            handleConnectionFailure(cause.message || 'اتصال به سرور تماس برقرار نشد.', details.relayConfigured, details.relayError);
          }
        }}
        onDisconnected={(reason) => {
          if (expectedDisconnect.current) return;
          handleConnectionFailure(
            reason ? `اتصال رسانه قطع شد: ${String(reason)}` : 'اتصال رسانه قطع شد.',
            details.relayConfigured,
            details.relayError,
          );
        }}
      >
        <Suspense fallback={<div className="meeting-tools-loading">در حال بارگذاری ابزارهای جلسه…</div>}>
          <MeetingWorkspace user={user} room={details.room} role={details.role} onBeforeLeave={() => { expectedDisconnect.current = true; }} onClose={exitMeeting} />
        </Suspense>
      </LiveKitRoom>
    </div>
    {connectionState !== 'connected' && <div className="meeting-connection-banner">
      <div><b>{connectionState === 'connecting' ? 'در حال اتصال به جلسه' : 'اتصال به جلسه برقرار نشد'}</b><span>{connectionError || 'در حال برقراری ارتباط امن و رسانه‌ای…'}{forceRelayOnly || details.relayConfigured ? ' · مسیر رلهٔ TURN/TLS انتخاب شده است.' : !details.relayConfigured ? ' · TURN/TLS تنظیم نیست؛ در برخی شبکه‌ها تماس تصویری وصل نخواهد شد.' : ''}</span></div>
      {connectionState === 'disconnected' && <button className="btn btn-primary" onClick={() => retryConnection()} disabled={retrying}>{retrying ? 'در حال تلاش…' : 'تلاش دوباره'}</button>}
    </div>}
  </main>;
}

function Admin() {
  const [data, setData] = useState<{ users: User[]; rooms: Room[]; stats: { users: number; rooms: number; admins: number } } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api<typeof data>('/api/admin/overview').then(setData).catch(e => setError(e.message)); }, []);
  return <main className="admin-page"><header><Brand/><Link className="btn btn-ghost" to="/dashboard">بازگشت به پیشخوان</Link></header><section><span className="eyebrow">مدیریت سامانه</span><h1>پنل مدیریت Ar SkyRoom</h1>{error && <div className="error">{error}</div>}{data ? <><div className="stat-row"><div className="stat"><small>کاربران</small><b>{data.stats.users}</b></div><div className="stat"><small>جلسه‌ها</small><b>{data.stats.rooms}</b></div><div className="stat"><small>مدیران</small><b>{data.stats.admins}</b></div></div><h2>کاربران</h2><div className="table-wrap"><table><thead><tr><th>نام کاربری</th><th>نقش</th><th>شناسه</th></tr></thead><tbody>{data.users.map(u=><tr key={u.id}><td>{u.username}</td><td>{u.role === 'admin' ? 'مدیر سامانه' : 'پیش‌فرض'}</td><td>{u.id.slice(0,8)}</td></tr>)}</tbody></table></div><h2>جلسه‌ها</h2><div className="table-wrap"><table><thead><tr><th>عنوان</th><th>نشانی</th><th>سازنده</th><th>آخرین استفاده</th></tr></thead><tbody>{data.rooms.map((r:any)=><tr key={r.id}><td>{r.title}</td><td dir="ltr">/{r.address || r.code}</td><td>{r.ownerName}</td><td>{new Date(r.lastActivityAt || r.createdAt).toLocaleString('fa-IR')}</td></tr>)}</tbody></table></div></> : !error && <div className="empty">در حال دریافت اطلاعات…</div>}</section></main>;
}

export default App;
