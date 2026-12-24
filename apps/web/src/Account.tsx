import { useState, type FormEvent } from "react";
import { ALLERGEN_VALUES, CITY_DEFAULTS, CITY_VALUES, DIET_VALUES, type City, type Diet } from "@twiggy/shared";
import {
  ArrowRight, Check, CheckCheck, ChevronDown, Copy, Eye, EyeOff, FlaskConical, IndianRupee,
  LockKeyhole, LogOut, Mail, MapPin, ShieldCheck, UserRound,
} from "lucide-react";
import { api, reason, type Profile, type Session } from "./api";
import { Alert, allergy, Brand, DietIcon, diets, Overlay } from "./ui";

function Preferences({ profile }: { profile?: Profile }) {
  const [city, setCity] = useState<City>(profile?.city ?? "Bengaluru");
  const [diet, setDiet] = useState<Diet>(profile?.diet ?? "veg");
  const [address, setAddress] = useState(profile?.address ?? "");
  return <>
    <div className="grid grid-cols-2 gap-3">
      <label>City<div className="field"><MapPin/><select name="city" value={city} onChange={e => {
        const next = e.target.value as City;
        setCity(next);
        setAddress(next === profile?.city ? profile.address : CITY_DEFAULTS[next].address);
      }}>{CITY_VALUES.map(c => <option key={c}>{c}</option>)}</select><ChevronDown className="end"/></div></label>
      <label>Order budget<div className="field"><IndianRupee/><input name="budget" required type="number"
        min={0} max={2147483647} defaultValue={profile?.budget ?? 500}/></div></label>
    </div>
    {profile && <label>Delivery address<input required name="address" maxLength={1000}
      value={address} onChange={e => setAddress(e.target.value)}/></label>}
    <label>Diet<div className="field"><DietIcon type={diet}/>
      <select name="diet" value={diet} onChange={e => setDiet(e.target.value as Diet)}>
        {DIET_VALUES.map(d => <option key={d} value={d}>{diets[d]}</option>)}
      </select><ChevronDown className="end"/></div></label>
    <fieldset><legend>Allergens to avoid <small>Optional</small></legend>
      <div className="flex flex-wrap gap-2">{ALLERGEN_VALUES.map(a => <label className="choice" key={a}>
        <input type="checkbox" name="allergens" value={a} defaultChecked={profile?.allergens.includes(a)}/>
        <Check size={14}/>{allergy(a)}
      </label>)}</div>
    </fieldset>
  </>;
}

function readForm(form: HTMLFormElement) {
  const data = new FormData(form);
  return { ...Object.fromEntries(data), ...(data.has("city") && {
    budget: Number(data.get("budget")), allergens: data.getAll("allergens"),
  }) };
}
function Name({ value }: { value?: string }) {
  return <label>Full name<div className="field"><UserRound/><input required name="name" autoComplete="name"
    placeholder="Your name" defaultValue={value} maxLength={160}/></div></label>;
}

const modes = { login: "Sign In", signup: "Sign Up", eval: "Quick Eval Sandbox" };
type Mode = keyof typeof modes;
export function Auth({ enter, notice }: { enter: (session: Session) => void; notice: string }) {
  const [mode, setMode] = useState<Mode>("login");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(notice);
  const [show, setShow] = useState(false);
  function switchTo(tab: Mode) { setMode(tab); setError(""); setShow(false); }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    setPending(true); setError("");
    try {
      const body = readForm(e.currentTarget);
      const reply = await api<Session & { profile?: Profile }>(mode === "eval" ? "/eval/token" : "/auth/" + mode,
        "", "POST", body);
      enter({ token: reply.token, user: reply.profile ?? reply.user });
    } catch (e) { setError(reason(e)); }
    finally { setPending(false); }
  }
  const login = mode === "login", sandbox = mode === "eval";
  return <main className="auth">
    <section className="story">
      <Brand/>
      <div className="story-center">
        <div className="illustration"><img src="/genie.png" alt="Genie holding a bowl of biryani"/></div>
        <h2>Your cravings.<br/><em>Genie’s magic.</em></h2>
        <p>Find food that fits your taste, diet and budget.<br/>Just tell Genie what you’re in the mood for.</p>
      </div>
    </section>
    <section className="gate">
      <div className="gate-inner">
        <h1>{login ? "Welcome back" : sandbox ? "Try Genie" : "Create your account"}</h1>
        <p>{login ? "Sign in to start ordering with Genie." : sandbox ? "Set up a fresh test profile. No email needed." : "Tell Genie a little about yourself."}</p>
        <nav className="switcher" aria-label="Account access">
          {(Object.keys(modes) as Mode[]).map(tab => <button key={tab} disabled={pending} aria-pressed={mode === tab}
            onClick={() => switchTo(tab)}>{tab === "eval" && <FlaskConical size={16}/>}{modes[tab]}</button>)}
        </nav>
        <form className="form" key={mode} onSubmit={submit}>
          {mode === "signup" && <Name/>}
          {!sandbox && <>
            <label>Email address<div className="field"><Mail/><input required type="email" autoComplete="email"
              name="email" placeholder="you@example.com" maxLength={254}/></div></label>
            <label>Password<div className="field"><LockKeyhole/><input required name="password" type={show ? "text" : "password"}
              autoComplete={login ? "current-password" : "new-password"} placeholder={login ? "Enter your password" : "At least 8 characters"}
              minLength={8} maxLength={1024}/>
              <button className="end icon" type="button" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"}>
                {show ? <EyeOff/> : <Eye/>}</button></div></label>
          </>}
          {!login && <Preferences/>}
          <Alert>{error}</Alert>
          <button className="primary large" disabled={pending}>{pending ? "Please wait…" :
            login ? "Sign In" : sandbox ? "Start Sandbox" : "Create Account"}<ArrowRight size={19}/></button>
        </form>
        <div className="alternate">{login ? "New to Twiggy Genie? " : "Already have an account? "}
          <button className="link" disabled={pending} onClick={() => switchTo(login ? "signup" : "login")}>{login ? "Sign up" : "Sign in"}</button></div>
      </div>
    </section>
  </main>;
}

export function ProfileDrawer({ session, close, saved, logout }: {
  session: Session; close: () => void; saved: (p: Profile) => void; logout: () => void;
}) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError(""); setPending(true);
    try {
      const { user } = await api<{ user: Profile }>("/profile", session.token, "PATCH", readForm(e.currentTarget));
      saved(user);
    } catch (err) { setError(reason(err)); }
    finally { setPending(false); }
  }
  return <Overlay title="Profile settings" drawer close={close}>
    <form className="form" onSubmit={save}>
      <Name value={session.user.name}/>
      <Preferences profile={session.user}/>
      <Alert>{error}</Alert>
      <button className="primary" disabled={pending}>{pending ? "Saving…" : "Save changes"}</button>
      <button className="secondary" type="button" onClick={logout}><LogOut size={17}/>Sign out</button>
    </form>
  </Overlay>;
}

export function Connection({ token, close }: { token: string; close: () => void }) {
  const [copied, setCopied] = useState("");
  const [warning, setWarning] = useState("");
  const [reveal, setReveal] = useState(false);
  return <Overlay title="Connect to MCP" close={close}>
    <p className="muted mb-5">Choose Streamable HTTP in MCP Inspector and use Bearer authentication.</p>
    {Object.entries({ "Server URL": location.origin + "/mcp", "Bearer token": token }).map(([key, value]) =>
      <div className="mb-4" key={key}>
        <div className="row-between mb-2"><strong>{key}</strong>
          {value === token && <button className="link" onClick={() => setReveal(!reveal)}>{reveal ? "Hide" : "Reveal"}</button>}</div>
        <div className="flex gap-2"><input readOnly aria-label={key} type={value === token && !reveal ? "password" : "text"}
          onFocus={e => e.target.select()} value={value}/>
          <button className="secondary" aria-label={"Copy " + key} onClick={async () => {
            try { await navigator.clipboard.writeText(value); setCopied(key); setWarning(""); }
            catch { setWarning("Clipboard access is unavailable. Select the field and copy it manually."); }
          }}>{copied === key ? <><CheckCheck/>Copied</> : <><Copy/>Copy</>}</button></div>
      </div>)}
    <Alert>{warning}</Alert>
    <p className="flex items-start gap-2 muted text-sm"><ShieldCheck size={18}/>Keep this token private. It grants access to your account and orders.</p>
  </Overlay>;
}
