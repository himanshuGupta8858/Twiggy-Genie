import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Copy, Minus, Plus, Search, ShoppingBasket, Users, X } from "lucide-react";
import type { Dish, Restaurant } from "@twiggy/shared";
import { api, money, reason } from "./api";
import { Alert, allergy, Brand, DietIcon, Spice } from "./ui";
import type { Genie } from "./useGenie";

type Place = Pick<Restaurant, "id" | "name" | "is_open" | "cuisine" | "rating">;
type Item = {
  participant_name: string; dish_id: string; quantity: number; line_total: number; name: string; is_safe_for_host: boolean;
};
type Group = {
  code: string; host_name: string; status: "OPEN" | "IMPORTED"; city: string; restaurant: Place | null;
  restaurants: Place[]; menu: (Dish & { is_safe_for_host: boolean; eta_minutes: number })[];
  items: Item[]; subtotal: number; participant_count: number;
};
const groupPath = (code: string) => "/group-orders/" + encodeURIComponent(code);
const shareUrl = (code: string) => location.origin + "/group/" + encodeURIComponent(code);

function useGroup(code: string, candidate = "") {
  const [group, setGroup] = useState<Group>();
  const [error, setError] = useState("");
  const [live, setLive] = useState(false);
  const revision = useRef(0);
  const reload = useCallback(async () => {
    if (!code) return;
    const id = ++revision.current;
    try {
      const view = await api<Group>(groupPath(code) + (candidate ? "?restaurant_id=" + encodeURIComponent(candidate) : ""));
      if (id === revision.current) { setGroup(view); setError(""); }
    } catch (e) { if (id === revision.current) setError(reason(e)); }
  }, [code, candidate]);
  useEffect(() => {
    setGroup(undefined); setError(""); setLive(false);
    void reload();
    return () => { revision.current++; };
  }, [reload]);
  const open = group?.status === "OPEN" && group.code === code;
  useEffect(() => {
    if (!open) return;
    const events = new EventSource("/api" + groupPath(code) + "/stream");
    events.onopen = () => { setLive(true); void reload(); };
    events.addEventListener("group_updated", reload);
    events.onerror = () => setLive(false);
    return () => events.close();
  }, [code, open, reload]);
  return { group, error, live, reload };
}

function LinkActions({ code, host }: { code: string; host?: boolean }) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const link = shareUrl(code);
  return <div className="link-actions">
    <a href={link} target={host ? "_blank" : "_self"} rel="noreferrer" title="Open group link">{code}<ArrowUpRight size={14}/></a>
    <button className="secondary slim" onClick={async () => {
      try { await navigator.clipboard.writeText(link); setCopied(true); }
      catch { setManual(true); }
    }}>{copied ? <Check size={15}/> : <Copy size={15}/>}{copied ? "Copied" : "Copy Link"}</button>
    {manual && <input aria-label="Share link" readOnly value={link} onFocus={e => e.target.select()}/>}
  </div>;
}
function Live({ group, live }: { group: Group; live: boolean }) {
  return <span className={"live " + (live ? "green" : "")}>
    {group.status !== "OPEN" ? "Imported" : live ? "Live" : "Connecting…"}
  </span>;
}
function Contents({ group }: { group: Group }) {
  const count = group.items.reduce((sum, i) => sum + i.quantity, 0);
  return <div className="group-list" aria-live="polite">
    {!group.items.length ? <p className="muted text-sm">Share the link to get everyone’s picks.</p> :
      Array.from(new Set(group.items.map(i => i.participant_name))).map(name =>
        <div className="person" key={name}>
          <strong>{name}</strong>
          {group.items.filter(i => i.participant_name === name).map(i => <div className="row-between" key={i.dish_id}>
            <span>{i.quantity} × {i.name}{!i.is_safe_for_host && <small className="danger block">Excluded at import</small>}</span>
            <span>{money(i.line_total)}</span>
          </div>)}
        </div>)}
    <div className="row-between group-total">
      <span>{group.participant_count} {group.participant_count === 1 ? "person" : "people"} · {count} {count === 1 ? "item" : "items"}</span>
      <strong>{money(group.subtotal)}</strong>
    </div>
  </div>;
}

export function HostGroup({ g }: { g: Genie }) {
  const key = "twiggy.group." + g.user.id;
  const [code, setCode] = useState(() => localStorage.getItem(key) || "");
  const { group, error, live, reload } = useGroup(code);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState("");
  const [receipt, setReceipt] = useState<Awaited<ReturnType<Genie["importGroup"]>>>();
  const added = receipt?.imported_items.reduce((sum, i) => sum + i.quantity, 0) ?? 0;
  function reset() {
    localStorage.removeItem(key); setCode(""); setIssue(""); setReceipt(undefined);
  }
  async function create() {
    setPending(true); setIssue("");
    try {
      const next = await api<{ code: string }>("/group-orders", g.token, "POST", {});
      localStorage.setItem(key, next.code); setCode(next.code);
    } catch (e) { setIssue(reason(e)); }
    finally { setPending(false); }
  }
  async function bringIn() {
    setIssue("");
    try {
      const result = await g.importGroup(code);
      if (result) { setReceipt(result); localStorage.removeItem(key); await reload(); }
    } catch (e) { setIssue(reason(e)); }
  }
  return <section className="host-group">
    {!code ? <button className="group-start" disabled={pending || g.busy} onClick={create}>
      <Users size={18}/>{pending ? "Creating link…" : "Group Order"}<Plus size={16}/></button>
      : <div className="host-box">
        <div className="row-between"><strong>Group order</strong>
          {group && <Live group={group} live={live}/>}
          {(receipt || error || group?.status === "IMPORTED") && <button className="icon" aria-label="Dismiss group" onClick={reset}><X/></button>}
        </div>
        {receipt ? <div role="status">
          <p className="text-sm my-2">{added} {added === 1 ? "item" : "items"} added to your cart.</p>
          {receipt.skipped_unsafe_items.map(i => <div className="warning mb-2" key={i.participant_name + i.dish_id}>
            Skipped {i.name} ({i.participant_name}). {i.violations.map(v => v.message).join(" ")}
          </div>)}
        </div> : group && <>
          <LinkActions code={code} host/>
          <p className="text-sm muted">{group.restaurant?.name ?? "The first dish sets the restaurant."}</p>
          <Contents group={group}/>
          {group.status === "OPEN" && <button className="primary w-full" disabled={g.busy || !group.items.length}
            onClick={bringIn}><ShoppingBasket size={16}/>Import Group Cart</button>}
        </>}
      </div>}
    <Alert>{issue || error}</Alert>
  </section>;
}

export function GroupOrder({ code }: { code: string }) {
  const [candidate, setCandidate] = useState("");
  const [query, setQuery] = useState("");
  const [name, setName] = useState(() => sessionStorage.getItem("twiggy.guest." + code) ?? "");
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const { group, error, live, reload } = useGroup(code, candidate);
  const place = group?.restaurant ?? group?.restaurants.find(r => r.id === candidate);
  async function edit(id: string, quantity: number) {
    if (!name.trim() || busy) return;
    setIssue(""); setBusy(true);
    try {
      await api(groupPath(code) + "/items", "", "POST", {
        participant_name: name.trim(), dish_id: id, quantity, mode: "set",
      });
      sessionStorage.setItem("twiggy.guest." + code, name.trim());
    } catch (err) { setIssue(reason(err)); }
    finally { await reload(); setBusy(false); }
  }
  return <main className="group-page">
    <header className="row-between"><Brand/><LinkActions code={code}/></header>
    <Alert>{error}</Alert>
    {!group ? !error && <p className="muted p-6">Opening group…</p> :
    <div className="group-layout">
      <section className="guest-main">
        <div className="group-intro">
          <img src="/genie.png" alt=""/>
          <div><div className="eyebrow"><Users size={15}/>{group.city} · Group order</div>
            <h1>{group.host_name}’s table</h1>
            <p>{group.status === "OPEN" ? "Add your picks. Your host will review the cart before ordering."
              : "The host has imported the cart. This group is closed."}</p>
          </div>
        </div>
        {group.status === "OPEN" && <>
          <div className="guest-setup">
            <label>Your name<input maxLength={80} placeholder="Enter your name" value={name}
              onChange={e => setName(e.target.value)}/></label>
            {group.restaurant ? <div><strong>Restaurant</strong><p>{place?.name}</p></div> :
            <label>Restaurant<select aria-label="Choose restaurant" value={candidate}
              onChange={e => { setCandidate(e.target.value); setQuery(""); }}>
              <option value="">Choose a restaurant</option>
              {group.restaurants.map(r => <option key={r.id} value={r.id}>{r.name} · {r.cuisine}</option>)}
            </select></label>}
          </div>
          <p className="muted text-sm">{group.restaurant ? "The group is ordering from one restaurant." :
            "The first dish sets the restaurant for everyone."} Use a distinct name. Anyone with this link can view and edit picks.</p>
          <Alert>{issue}</Alert>
          {place && <>
            <div className="row-between menu-title"><h2>Menu</h2><div className="field"><Search/>
              <input aria-label="Search group menu" placeholder="Search dishes" value={query} onChange={e => setQuery(e.target.value)}/></div></div>
            <p className="text-sm muted">Check the listed allergens for yourself. Dishes that conflict with the host’s profile will be skipped.</p>
            {group.menu.filter(d => d.name.toLowerCase().includes(query.trim().toLowerCase())).map(d => {
              const qty = group.items.find(i => i.dish_id === d.id && i.participant_name === name.trim())?.quantity ?? 0;
              return <article className="line row-between" key={d.id}>
                <div><strong className="flex items-center gap-2"><DietIcon type={d.jain_friendly ? "jain" : d.veg_type}/>{d.name}</strong>
                  <div className="tags"><Spice level={d.spice_level}/><span>{d.eta_minutes} min</span>
                    {d.allergens.map(a => <span key={a} className="tag">{allergy(a)}</span>)}</div>
                  {!d.is_safe_for_host && <small className="danger">Won’t be imported</small>}
                </div>
                <div className="grid justify-items-end gap-2">
                  <strong>{money(d.price)}</strong>
                  {qty ? <div className="quantity">
                    <button disabled={busy} aria-label={"Decrease " + d.name} onClick={() => edit(d.id, qty - 1)}><Minus/></button>
                    {qty}
                    <button disabled={busy} aria-label={"Increase " + d.name} onClick={() => edit(d.id, qty + 1)}><Plus/></button>
                  </div> : <button className="secondary slim" disabled={busy || !name.trim() || !place.is_open}
                    aria-label={"Add " + d.name} onClick={() => edit(d.id, 1)}><Plus size={14}/>Add</button>}
                </div>
              </article>;
            })}
          </>}
        </>}
      </section>
      <aside className="group-basket">
        <div className="row-between"><h2>Group cart</h2><Live group={group} live={live}/></div>
        <Contents group={group}/>
      </aside>
    </div>}
  </main>;
}
