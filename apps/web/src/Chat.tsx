import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, ArrowUpRight, Check, ChevronDown, CircleAlert, ClipboardList, Clock3, Flame, History,
  Leaf, LoaderCircle, MapPin, PackageCheck, Plus, Sparkles, Truck, Utensils, X } from "lucide-react";
import type { OrderStatus } from "@twiggy/shared";
import { money, type Message, type Milestone, type Preview, type Trace } from "./api";
import { DietIcon, diets } from "./ui";
import type { Genie } from "./useGenie";
import { VoiceControls } from "./VoiceControls";
import { ContextBar } from "./ContextBar";

export const statuses: Record<OrderStatus, string> = {
  PLACED: "Order placed", ACCEPTED: "Order accepted", PREPARING: "Preparing your food",
  OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered", CANCELLED: "Order cancelled",
};
const confirmation = "Yes, confirm and place the order";
const cancelPreview = "Do not place this order. Keep my cart as it is.";

function Suggestions({ g }: { g: Genie }) {
  const { user } = g;
  const except = user.allergens.length ? ", no " + user.allergens.map(a => a.replace("_", " ")).join(" or ") : "";
  const limit = Math.min(300, user.budget);
  const prompts = [
    { icon: Flame, label: `Spicy under ${money(limit)}`, text: `Order something spicy under ${money(limit)} in 30 minutes${except}.` },
    { icon: Leaf, label: "Light Jain lunch", text: "Get me a light Jain lunch." },
    { icon: History, label: "My usual order", text: "What's my usual order?" },
    { icon: Truck, label: "Track my order", text: "Track my order." },
  ];
  return <div className="welcome">
    <img src="/genie.png" alt="" width={162}/>
    <h1>What are you <em>craving?</em></h1>
    <p>Tell me what sounds good. I’ll check your {diets[user.diet].toLowerCase()} preferences and budget.</p>
    <div className="suggestions">
      {prompts.map(({ icon: Icon, label, text }) => <button key={label} title={text} disabled={g.busy}
        onClick={() => g.send(text)}><span><Icon size={19}/></span>{label}<ArrowUpRight size={16}/></button>)}
    </div>
  </div>;
}

const progress: Record<string, string> = {
  search_restaurants: "Checking local matches…", get_menu: "Comparing dishes…",
  add_to_cart: "Checking the cart total…", view_cart: "Reviewing your cart…",
  preview_order: "Preparing your summary…", place_order: "Checking order status…",
  track_order: "Looking up your order…", cancel_order: "Checking cancellation status…",
};

function outcome(t: Trace) {
  const r = t.result;
  if (!r) return progress[t.name];
  if (t.isError) return "";
  if (typeof r.total_matches === "number") return r.total_matches + (r.total_matches === 1 ? " match" : " matches");
  if (Array.isArray(r.dishes)) return r.dishes.length + (r.dishes.length === 1 ? " dish" : " dishes");
  if (typeof r.status === "string" && Object.hasOwn(statuses, r.status)) return statuses[r.status as OrderStatus];
  if (typeof r.total === "number") return money(r.total) +
    (r.estimated_eta_minutes ? " · " + r.estimated_eta_minutes + " min" : "");
  return "";
}

function Tool({ entry: t }: { entry: Trace }) {
  const waiting = t.isError === undefined;
  return <details className={"trace " + (t.isError ? "blocked" : "")}>
    <summary>
      <ChevronDown size={14}/><code>{t.name}</code>
      <span>{outcome(t)}</span>
      <small>{t.durationMs !== undefined && `${t.durationMs} ms`}</small>
      <b>{waiting ? "Running" : t.guardrailTriggered ? "Guardrail Blocked" : t.isError ? "Error" : "OK"}</b>
      {t.errorCode && <code className="code">{t.errorCode}</code>}
    </summary>
    <pre>{JSON.stringify({ args: t.args, result: t.result }, null, 2)}</pre>
  </details>;
}

function Approval({ g, preview: p, current, again = false }: { g: Genie; preview: Preview; current: boolean; again?: boolean }) {
  const [expired, setExpired] = useState(() => Date.parse(p.expires_at) <= Date.now());
  useEffect(() => {
    if (!current) return;
    const remaining = Date.parse(p.expires_at) - Date.now();
    const timer = setTimeout(() => setExpired(true), Math.max(remaining, 0));
    return () => clearTimeout(timer);
  }, [current, p.expires_at]);
  const changed = !g.cart || p.total !== g.cart.total || p.items.length !== g.cart.items.length ||
    p.items.some(i => !g.cart?.items.some(j => i.dish_id === j.dish_id && i.quantity === j.quantity));
  const active = current && !expired && !changed;
  const warnings = [...p.warnings];
  if (p.total > g.user.budget && p.user_budget !== g.user.budget) warnings.push("Above your current budget of " + money(g.user.budget) + ".");
  return <section className={"preview" + (active ? " active" : "")}>
    {active && <div className="review-label">{again ? "Second confirmation" : "Review before ordering"}</div>}
    <div className="row-between"><strong>{p.restaurant_name}</strong><span className="eta"><Clock3/>{p.estimated_eta_minutes} min</span></div>
    <div className="my-3 space-y-2">{p.items.map(i => <div key={i.dish_id} className="row-between">
      <span className="flex items-center gap-2"><DietIcon type={i.veg_type}/>{i.quantity} × {i.name}</span>{money(i.line_total)}
    </div>)}</div>
    <div className="row-between total"><strong>Total</strong><strong>{money(p.total)}</strong></div>
    <p className="address"><MapPin size={16}/>{p.delivery_address}</p>
    {warnings.length > 0 && <div className="warning"><CircleAlert size={16}/><span>{warnings.join(" ")} {again ?
      "Confirm again to continue." : "A second confirmation is required."}</span></div>}
    {active ? <div className="flex flex-wrap gap-2 mt-3">
      <button className="primary grow" disabled={g.busy} onClick={() => g.send(confirmation)}><Check size={17}/>
        {again ? "Confirm again & place order" : "Confirm & Place Order"}</button>
      <button className="secondary" disabled={g.busy} onClick={() => g.send(cancelPreview)}>Cancel</button>
    </div> : <small>{!current ? "Previous preview" : expired ? "Preview expired. Request a new preview." : "Cart changed. Request a new preview."}</small>}
  </section>;
}

function Update({ event, open }: { event: Milestone; open: () => void }) {
  const Icon = { PLACED: ClipboardList, ACCEPTED: Check, PREPARING: Utensils, OUT_FOR_DELIVERY: Truck,
    DELIVERED: PackageCheck, CANCELLED: X }[event.status];
  return <button className={"update " + (event.status === "CANCELLED" ? "cancelled" : "")} onClick={open}>
    <Icon size={19}/><span>{statuses[event.status]}<small>#{event.order_id.slice(-8)}</small></span>
    <time>{new Date(event.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
    <ArrowUpRight size={16}/>
  </button>;
}
function richText(text: string): ReactNode {
  return text.replace(/^\*\s+/gm, "• ").split(/(\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g).map((s,i) =>
    i % 2 === 0 ? s : s.startsWith("**") ? <strong key={i}>{s.slice(2,-2)}</strong>
      : <i key={i}>{s.slice(1,-1)}</i>);
}
function previewOf(message?: Message) {
  const last = message?.tool_calls?.findLast(c => c.isError === false &&
    ["preview_order", "add_to_cart", "place_order"].includes(c.name));
  if (last?.name === "preview_order") return last.result as Preview;
}

export function Chat({ g }: { g: Genie }) {
  const [text, setText] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const messages = g.feed.filter((m): m is Message => "role" in m);
  const last = messages.at(-1);
  const again = (last?.content.endsWith("Please confirm again. Should I place this order?") ||
    last?.content.endsWith("Ek baar aur confirm karein. Order kar doon?"))
    ? previewOf(messages.at(-3)) : undefined;
  useEffect(() => {
    const el = scroll.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [g.feed, g.loading, g.mobileChat, g.busy]);
  function submit() {
    if (!text.trim() || g.busy || g.loading) return;
    stick.current = true;
    void g.send(text); setText("");
  }
  return <section className="chat surface" aria-label="Genie chat">
    <header className="row-between chat-head">
      <div className="flex items-center gap-2"><Sparkles size={20} className="orange"/><h2>Genie Chat</h2></div>
      <button className="secondary slim" disabled={g.busy || g.loading} onClick={() => {
        stick.current = true; setText(""); g.startFresh();
      }}><Plus size={16}/>New Chat</button>
    </header>
    <ContextBar g={g}/>
    <div className="feed" ref={scroll} onScroll={e => {
      const el = e.currentTarget;
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    }}>
      {g.loading ? <p className="muted m-auto">Loading chat…</p> : !g.feed.length ? <Suggestions g={g}/> :
      <div className="thread" role="log" aria-label="Conversation">
        {g.feed.map(m => {
          if ("status" in m) return <Update key={m.order_id + m.status} event={m} open={() => g.showPanel("orders")}/>;
          if (m.role === "user") return <div key={m.id} className="user-msg">{m.content}</div>;
          const p = previewOf(m);
          return <article key={m.id} className="answer">
            <div className="avatar"><img src="/genie.png" alt="Genie"/></div>
            <div className="min-w-0 grow">
              <strong>Genie</strong>
              {m.tool_calls?.map(t => <Tool key={t.id} entry={t}/>)}
              {m.content ? <div className={"reply " + (m.failed ? "danger" : "")}>{richText(m.content)}</div>
                : <span className="thinking" role="status"><LoaderCircle size={15} className="animate-spin"/>
                  {progress[m.tool_calls?.at(-1)?.name ?? ""] ?? "Reading your request…"}</span>}
              {p && <Approval g={g} preview={p} current={m === last && !m.failed}/>}
              {m === last && again && <Approval g={g} preview={again} current again/>}
            </div>
          </article>;
        })}
      </div>}
    </div>
    <footer className="composer">
      <form onSubmit={e => { e.preventDefault(); submit(); }}>
        <VoiceControls key={g.sessionId} g={g} onTranscript={value => setText(old => [old.trim(), value].filter(Boolean).join(" "))}/>
        <textarea rows={1} aria-label="Message Genie" placeholder="Ask Genie about food or orders…"
          value={text} maxLength={4000} onChange={e => setText(e.target.value)} onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
          }}/>
        <button className="primary send" aria-label="Send message" disabled={g.loading || g.busy || !text.trim()}>
          <ArrowUp size={21}/></button>
      </form>
      <small>Genie will ask before placing any order.</small>
    </footer>
  </section>;
}
