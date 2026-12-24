import { useEffect, useState } from "react";
import { Cable, ChevronDown, MapPin, MessagesSquare, Wallet, X } from "lucide-react";
import { api, ApiError, money, tokenKey, type Profile, type Session } from "./api";
import { Auth, Connection, ProfileDrawer } from "./Account";
import { Chat } from "./Chat";
import { Panels, PanelTabs } from "./Panels";
import { Brand, DietIcon, diets, allergy } from "./ui";
import { useGenie } from "./useGenie";
import { GroupOrder } from "./GroupOrder";

function Workspace({ session, saved, logout }: { session: Session; saved: (profile: Profile) => void; logout: () => void }) {
  const g = useGenie(session);
  const [modal, setModal] = useState<"profile" | "mcp" | null>(null);
  const close = () => setModal(null);
  const { user } = session;
  return <div className="workspace">
    <header className="top">
      <Brand/>
      <button className="preferences" aria-label="Edit delivery preferences" disabled={g.busy} onClick={() => setModal("profile")}>
        <span><MapPin size={16}/>{user.city}</span>
        <span><DietIcon type={user.diet}/>{diets[user.diet]}</span>
        <span><Wallet size={15}/>{money(user.budget)}</span>
        {user.allergens.map(a => <span className="tag" key={a}>No {allergy(a).toLowerCase()}</span>)}
      </button>
      <div className="tools">
        <button className="secondary slim" aria-label="Connect to MCP" onClick={() => setModal("mcp")}><Cable size={16}/>MCP</button>
        <button className="profile" aria-label="Profile settings" disabled={g.busy} onClick={() => setModal("profile")}>
          <b>{user.name[0]?.toUpperCase()}</b><span>{user.name}</span><ChevronDown size={16}/></button>
      </div>
    </header>
    {g.error && <div className="banner" role="alert">{g.error}<button aria-label="Dismiss" onClick={() => g.setError("")}><X size={16}/></button></div>}
    {!g.connected && <div className="connection" role="status">Connecting to live order updates…</div>}
    <main className={"desk " + (g.mobileChat ? "show-chat" : "show-panel")}>
      <Chat g={g}/><Panels g={g}/>
    </main>
    <nav className={"bottom-nav " + (g.mobileChat ? "chat-selected" : "")} aria-label="Workspace">
      <button onClick={() => g.setMobileChat(true)}><MessagesSquare size={17}/>Chat</button>
      <PanelTabs g={g}/>
    </nav>
    {modal === "profile" && <ProfileDrawer session={session} logout={logout} close={close} saved={profile => { saved(profile); close(); }}/>}
    {modal === "mcp" && <Connection token={session.token} close={close}/>}
  </div>;
}

export function App() {
  const route = /^\/group\/([^/]+)\/?$/i.exec(location.pathname);
  return route ? <GroupOrder code={route[1]!.toUpperCase()}/> : <AccountApp/>;
}

function AccountApp() {
  const [session, setSession] = useState<Session>();
  const [checking, setChecking] = useState(true);
  const [notice, setNotice] = useState("");
  function logout() {
    localStorage.removeItem(tokenKey);
    setSession(undefined); setNotice("");
  }
  useEffect(() => {
    const expired = () => { logout(); setNotice("Your session expired. Sign in again."); };
    window.addEventListener("twiggy:expired", expired);
    const token = localStorage.getItem(tokenKey);
    if (token) {
      api<{ user: Profile }>("/profile", token).then(({ user }) => setSession({ token, user }))
        .catch(err => { if (!(err instanceof ApiError && err.code === "UNAUTHORIZED")) {
          setNotice("Could not restore your session. Reload to retry or sign in.");
        } }).finally(() => setChecking(false));
    } else setChecking(false);
    return () => window.removeEventListener("twiggy:expired", expired);
  }, []);
  if (checking) return <div className="grid min-h-dvh place-items-center"><Brand/></div>;
  if (!session) return <Auth notice={notice} enter={s => { localStorage.setItem(tokenKey, s.token); setSession(s); }}/>;
  return <Workspace key={session.user.id} session={session} saved={user => setSession({ ...session, user })} logout={logout}/>;
}
