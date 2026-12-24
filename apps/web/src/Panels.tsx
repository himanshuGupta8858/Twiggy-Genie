import { useEffect, useState } from "react";
import { ArrowLeft, ChevronRight, Clock3, CookingPot, MapPin, Minus, Plus, ReceiptText,
  Search, ShieldCheck, ShoppingBasket, Sparkles, Star, Trash2, Utensils } from "lucide-react";
import type { Allergen, OrderStatus } from "@twiggy/shared";
import { api, money, reason, type Food, type Order, type Place } from "./api";
import { Alert, allergy, DietIcon, Spice } from "./ui";
import { statuses } from "./Chat";
import { HostGroup } from "./GroupOrder";
import type { Genie, Panel } from "./useGenie";

export const panels = {
  cart: { label: "Cart", Icon: ShoppingBasket }, browse: { label: "Browse", Icon: Utensils },
  orders: { label: "Orders", Icon: ReceiptText },
};
export function PanelTabs({ g }: { g: Genie }) {
  const qty = g.cart?.items.reduce((n,item) => n + item.quantity, 0) ?? 0;
  const active = g.orders.filter(o => !["CANCELLED", "DELIVERED"].includes(o.status)).length;
  return (Object.keys(panels) as Panel[]).map(tab => {
    const { Icon, label } = panels[tab];
    const count = tab === "cart" ? qty : tab === "orders" ? active : 0;
    return <button key={tab} className={g.panel === tab ? "selected" : ""} onClick={() => g.showPanel(tab)}>
      <Icon size={17}/>{label}{count > 0 && <b>{count}</b>}</button>;
  });
}

function Ingredients({ list, user }: { list: Allergen[]; user: Allergen[] }) {
  return <>{list.map(a => <span key={a} className={user.includes(a) ? "tag danger" : "tag"}>{allergy(a)}</span>)}</>;
}
function CartView({ g }: { g: Genie }) {
  const { cart, user, busy } = g;
  if (!cart) return <p className="muted m-auto">Loading cart…</p>;
  const change = (dish_id: string, quantity: number) => g.changeCart({ dish_id, quantity, mode: "set" });
  return <>
    <HostGroup g={g}/>
    {!cart.items.length ? <div className="empty">
      <div className="empty-art"><ShoppingBasket size={51} strokeWidth={1.5}/><Sparkles size={19}/></div>
      <h3>Your cart is empty</h3><p>Ask Genie for a recommendation or pick a dish from the menu.</p>
      <button className="secondary" onClick={() => g.showPanel("browse")}><CookingPot size={17}/>Browse menu</button>
    </div> : <div className="cart-items">
      <div className="row-between"><h3>{cart.restaurant?.name}</h3>
        <button className="link" disabled={busy} onClick={() => g.changeCart()}>Clear cart</button></div>
      <span className="eta mt-2"><Clock3/>{cart.estimated_eta_minutes} min delivery</span>
      {cart.items.map(item => <article key={item.dish_id} className="line">
        <div className="row-between">
          <strong className="flex gap-2 items-center"><DietIcon type={item.veg_type}/>{item.name}</strong>
          <strong>{money(item.line_total)}</strong>
        </div>
        <div className="tags"><Spice level={item.spice_level}/>{item.jain_friendly && <span className="tag green">Jain</span>}
          <Ingredients list={item.allergens} user={user.allergens}/></div>
        <div className="row-between">
          <div className="quantity">
            <button disabled={busy} aria-label={"Decrease " + item.name} onClick={() => change(item.dish_id, item.quantity - 1)}><Minus/></button>
            <b>{item.quantity}</b>
            <button disabled={busy} aria-label={"Increase " + item.name} onClick={() => change(item.dish_id, item.quantity + 1)}><Plus/></button>
          </div>
          <button className="icon" aria-label={"Remove " + item.name} disabled={busy} onClick={() => change(item.dish_id, 0)}><Trash2 size={17}/></button>
        </div>
      </article>)}
    </div>}
    <div className="budget">
      <div className="row-between"><h3>Cart total</h3><h3>{money(cart.total)}</h3></div>
      <div className="meter"><i className={cart.exceeds_budget ? "over" : ""} style={{
        width: Math.min(100, 100 * cart.total / Math.max(user.budget, 1)) + "%",
      }}/></div>
      <div className="row-between text-sm muted"><span>Budget {money(user.budget)}</span>
        <span className={cart.exceeds_budget ? "danger" : ""}>{money(Math.abs(user.budget - cart.total))} {cart.exceeds_budget ? "over" : "left"}</span></div>
      <p className={cart.exceeds_2000_limit ? "warning" : "safety"}>
        <ShieldCheck size={16}/>{cart.exceeds_2000_limit ? "Above ₹2,000. Confirm twice to order." :
          "Extra confirmation above your budget or ₹2,000"}</p>
      {cart.items.length > 0 && <button className="primary w-full mt-4" disabled={busy || g.loading}
        onClick={() => g.send("Preview my current cart for checkout. Do not place it yet.")}>Review with Genie<ChevronRight size={18}/></button>}
    </div>
  </>;
}

function Browse({ g }: { g: Genie }) {
  const [places, setPlaces] = useState<Place[]>([]);
  const [place, setPlace] = useState<Place>();
  const [foods, setFoods] = useState<Food[]>([]);
  const [query, setQuery] = useState("");
  const [safeOnly, setSafeOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError("");
    const timer = setTimeout(async () => {
      try {
        const path = place ? "/restaurants/" + place.id + "/menu" : "/restaurants";
        const data = await api<{ dishes: Food[]; restaurants: Place[] }>(path + "?query=" + encodeURIComponent(query)
          + (place ? "&safe_only=" + safeOnly : "&include_closed=true"), g.token, "GET", undefined, controller.signal);
        if (place) setFoods(data.dishes);
        else setPlaces(data.restaurants);
      } catch (e) { if (!controller.signal.aborted) setError(reason(e)); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    }, query ? 200 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [place, query, g.user, g.token, safeOnly]);
  function choose(next?: Place) { setQuery(""); setPlace(next); setLoading(true); }
  function add(food: Food) {
    const current = g.cart?.restaurant;
    const replace = !!current && current.id !== food.restaurant_id;
    if (replace && !window.confirm(`Replace your cart from ${current.name} with ${food.name}?`)) return;
    void g.changeCart({ dish_id: food.id, quantity: 1, mode: "add", replace_cart: replace });
  }
  return <div className="browse">
    {place ? <div className="flex items-center gap-2"><button className="icon" aria-label="All restaurants"
      onClick={() => choose()}><ArrowLeft size={18}/></button><h3>{place.name}</h3></div> :
      <h3>Explore {g.user.city}</h3>}
    <div className="field mt-4"><Search/><input value={query} aria-label="Search menu" placeholder={place ? "Search dishes" :
      "Restaurant, dish or cuisine"} onChange={e => setQuery(e.target.value)}/></div>
    {place && <label className="my-4 flex items-center gap-2"><input type="checkbox" checked={safeOnly}
      onChange={e => setSafeOnly(e.target.checked)}/>Only show dishes that fit my profile</label>}
    {error ? <Alert>{error}</Alert> : loading ? <p className="muted py-6">Loading menu…</p> :
      !(place ? foods : places).length ? <p className="muted py-6">No matches found.</p> :
      !place ? places.map(p => <button className="place" key={p.id} onClick={() => choose(p)}>
        <span><strong>{p.name}</strong><small>{p.cuisine} · {p.matching_safe_dish_count} suitable dishes</small>
          <small>{p.is_open ? p.estimated_eta_min ? `From ${p.estimated_eta_min} min` : "Open" : "Closed"}</small></span>
        <span className="rating"><Star size={13} fill="currentColor"/>{p.rating}</span><ChevronRight size={15}/>
      </button>) : foods.map(f => <article key={f.id} className="line">
        <div className="row-between"><strong className="flex items-center gap-2"><DietIcon type={f.veg_type}/>{f.name}</strong>
          <strong>{money(f.price)}</strong></div>
        <div className="tags"><Spice level={f.spice_level}/>{f.jain_friendly && <span className="tag green">Jain</span>}
          <Ingredients list={f.allergens} user={g.user.allergens}/></div>
        <div className="row-between">
          <span className="eta"><Clock3/>{f.eta_minutes} min</span>
          <button disabled={g.busy || !g.cart || !f.is_safe_for_user || !place.is_open} className="secondary slim"
            aria-label={"Add " + f.name} onClick={() => add(f)}>
            {!place.is_open ? "Closed" : f.is_safe_for_user ? <><Plus size={16}/>Add</> : "Blocked"}</button>
        </div>
        {f.safety_violations.length > 0 && <p className="danger mt-2 text-sm">{f.safety_violations.map(v => v.message).join(" ")}</p>}
      </article>)}
  </div>;
}

const stages: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
function OrderCard({ order, g, now }: { order: Order; g: Genie; now: number }) {
  const i = stages.indexOf(order.status);
  const eta = Math.max(0, Math.ceil(order.eta_minutes - (now - Date.parse(order.created_at)) / 60000));
  return <article className="order">
    <div className="row-between"><strong>{statuses[order.status]}</strong>
      {i >= 0 && i < 4 && <span className="eta"><Clock3/>{eta} min left</span>}</div>
    <small title={order.order_id}>#{order.order_id.slice(-8)} · {new Date(order.created_at).toLocaleString("en-IN",
      { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</small>
    {i >= 0 && <ol className="stepper">{stages.map((s,j) => <li key={s} title={statuses[s]}
      className={i >= j ? "reached" : ""} aria-current={i === j ? "step" : undefined}>
      <i/>{["Placed", "Accepted", "Preparing", "On the way", "Delivered"][j]}</li>)}</ol>}
    <p>{order.items.map(item => item.quantity + " × " + item.name).join(", ")}</p>
    <p className="address"><MapPin size={15}/>{order.delivery_address}</p>
    <div className="row-between"><strong>{money(order.total)}</strong>
      {i >= 0 && i < 3 && <button disabled={g.busy} className="link danger"
        onClick={() => { if (window.confirm("Cancel this order?")) void g.cancelOrder(order.order_id); }}>Cancel Order</button>}
    </div>
  </article>;
}
function Orders({ g }: { g: Genie }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 15000); return () => clearInterval(t); }, []);
  return g.orders.length ? <div className="orders">
    {["Active", "Past"].map((group,i) => {
      const orders = g.orders.filter(o => ["DELIVERED","CANCELLED"].includes(o.status) === !!i);
      return orders.length > 0 && <section key={group}><h3>{group} orders</h3>
        {orders.map(o => <OrderCard key={o.order_id} g={g} order={o} now={now}/>)}</section>;
    })}
  </div> : <div className="empty"><div className="empty-art"><ReceiptText size={45}/></div>
    <h3>No orders yet</h3><p>Follow your delivery here after you place an order.</p></div>;
}

export function Panels({ g }: { g: Genie }) {
  return <aside className="side surface" aria-label="Order tools">
    <nav aria-label="Shopping"><PanelTabs g={g}/></nav>
    <div className="panel-body" key={g.panel}>{g.panel === "cart" ? <CartView g={g}/> : g.panel === "orders" ?
      <Orders g={g}/> : <Browse key={JSON.stringify(g.user)} g={g}/>}</div>
  </aside>;
}
