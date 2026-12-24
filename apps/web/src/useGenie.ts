import { useCallback, useEffect, useRef, useState } from "react";
import { api, reason, streamChat, type Cart, type Language, type MealContext, type Message, type Milestone, type Order,
  type Session } from "./api";

export type FeedItem = Message | Milestone;
export type Panel = "cart" | "browse" | "orders";
const keyOf = ({ order_id, status }: Milestone) => order_id + ":" + status;

export function useGenie({ token, user }: Session) {
  const [cart, setCart] = useState<Cart>();
  const [orders, setOrders] = useState<Order[]>([]);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [panel, setPanel] = useState<Panel>("cart");
  const [mobileChat, setMobileChat] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [connected, setConnected] = useState(false);
  const [context, setContext] = useState<MealContext>();
  const [language, setLanguage] = useState<Language>("en-IN");
  const [finishedReply, setFinishedReply] = useState<{ id: string; text: string }>();
  const seen = useRef(new Set<string>());
  const conversation = useRef<AbortController | null>(null);
  const sessionKey = "twiggy.session." + user.id;
  const [sessionId, setSessionId] = useState(() => localStorage.getItem(sessionKey) || "default");
  const ordersRequest = useRef(0);
  const cartRequest = useRef(0);
  useEffect(() => {
    const control = new AbortController();
    setContext(undefined);
    async function refresh() {
      try {
        const data = await api<MealContext>("/context/suggestions", token, "GET", undefined, control.signal);
        if (!control.signal.aborted) setContext(data);
      } catch { if (!control.signal.aborted) setContext(undefined); }
    }
    void refresh();
    const timer = setInterval(refresh, 60_000);
    return () => { clearInterval(timer); control.abort(); };
  }, [token, user]);
  const updateCart = useCallback((value: Cart) => {
    cartRequest.current++;
    setCart(value);
  }, []);
  const reloadCart = useCallback(async () => {
    const n = ++cartRequest.current;
    const next = await api<Cart>("/cart", token);
    if (cartRequest.current === n) setCart(next);
  }, [token]);
  const milestone = useCallback((event: Milestone) => {
    const key = keyOf(event);
    if (seen.current.has(key)) return;
    seen.current.add(key);
    setFeed(old => [...old, event]);
    setOrders(old => old.map(o => o.order_id === event.order_id && o.updated_at <= event.at ?
      { ...o, status: event.status, updated_at: event.at } : o));
  }, []);
  const reloadOrders = useCallback(async (catchUp = false) => {
    const n = ++ordersRequest.current;
    const { orders: list } = await api<{ orders: Order[] }>("/orders", token);
    if (n !== ordersRequest.current) return;
    const events = list.flatMap(o => o.status_history.map(h => ({ ...h, order_id: o.order_id })));
    for (const event of events.sort((a,b) => a.at.localeCompare(b.at))) {
      if (catchUp) milestone(event);
      else seen.current.add(keyOf(event));
    }
    setOrders(list);
  }, [token, milestone]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    api<{ messages: Message[] }>("/chat/history?session_id=" + encodeURIComponent(sessionId),
      token, "GET", undefined, controller.signal)
      .then(({ messages }) => {
        if (!controller.signal.aborted) setFeed(old => [...messages, ...old.filter(e => "status" in e)]);
      })
      .catch(err => { if (!controller.signal.aborted) setError(reason(err)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [token, sessionId, user]);

  useEffect(() => {
    void reloadCart().catch(e => setError(reason(e)));
  }, [reloadCart, user]);

  useEffect(() => {
    let closed = false;
    const source = new EventSource("/api/events?token=" + encodeURIComponent(token));
    const initial = reloadOrders().catch(e => setError(reason(e)));
    source.onopen = async () => {
      setConnected(true);
      await initial;
      if (!closed) void reloadOrders(true).catch(e => setError(reason(e)));
    };
    source.onerror = () => setConnected(false);
    source.addEventListener("order_status", event => {
      const item: Milestone = JSON.parse(event.data);
      milestone(item);
      void reloadOrders().catch(e => setError(reason(e)));
      if (item.status === "PLACED") void reloadCart().catch(e => setError(reason(e)));
    });
    function refresh() {
      void Promise.all([reloadOrders(true), reloadCart()]).catch(e => setError(reason(e)));
    }
    window.addEventListener("focus", refresh);
    return () => {
      closed = true; source.close(); conversation.current?.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [token, milestone, reloadOrders, reloadCart]);

  function startFresh() {
    if (busy) return;
    const id = crypto.randomUUID();
    localStorage.setItem(sessionKey, id);
    setFinishedReply(undefined);
    setError(""); setFeed([]); setSessionId(id); setMobileChat(true);
  }
  function showPanel(tab: Panel) { setPanel(tab); setMobileChat(false); setError(""); }

  async function send(value: string) {
    const message = value.trim();
    if (!message || busy || loading || conversation.current) return;
    const controller = new AbortController();
    conversation.current = controller;
    setFinishedReply(undefined);
    setMobileChat(true); setBusy(true); setError("");
    const id = crypto.randomUUID();
    setFeed(old => [...old, { role: "user", id: id + "-user", content: message, tool_calls: null },
      { role: "assistant", id, content: "", tool_calls: [] }]);
    const edit = (fn: (m: Message) => Message) => setFeed(old =>
      old.map(m => "id" in m && m.id === id ? fn(m) : m));
    try {
      await streamChat(token, message, sessionId, controller.signal, {
        time_of_day: context?.time_slot ?? null, weather: context?.weather ?? null, language_hint: language,
      }, {
        text_delta: ({ delta }) => edit(m => ({ ...m, content: m.content + delta })),
        tool_call: call => edit(m => ({ ...m, tool_calls: [...m.tool_calls ?? [], call] })),
        tool_result: result => edit(m => ({ ...m, tool_calls:
          m.tool_calls?.map(c => c.id === result.id ? { ...c, ...result } : c) ?? [] })),
        cart_updated: ({ cart }) => { updateCart(cart); setPanel("cart"); },
        order_placed: ({ order }) => {
          milestone({ order_id: order.order_id, status: order.status, at: order.updated_at });
          void reloadOrders().catch(e => setError(reason(e)));
        },
        done: result => {
          setFinishedReply({ id, text: result.reply });
          edit(m => ({ ...m, content: result.reply, tool_calls: result.tool_calls }));
          updateCart(result.cart);
          if (result.order) {
            setPanel("orders");
            void reloadOrders().catch(e => setError(reason(e)));
          }
        },
        error: e => { throw new Error(e.message); },
      });
    } catch (err) {
      if (!controller.signal.aborted) {
        edit(m => ({ ...m, failed: true, content: [m.content, reason(err)].filter(Boolean).join("\n") }));
        await Promise.allSettled([reloadCart(), reloadOrders(true)]);
      }
    } finally {
      conversation.current = null; setBusy(false);
    }
  }

  async function changeCart(body?: { dish_id: string; quantity: number; mode: "set" | "add"; replace_cart?: boolean }) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const cart = body ? await api<Cart>("/cart/items", token, "POST", body) : await api<Cart>("/cart", token, "DELETE");
      updateCart(cart);
      if (body?.mode === "add") setPanel("cart");
    } catch (err) { setError(reason(err)); }
    finally { setBusy(false); }
  }
  async function cancelOrder(id: string) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const o = await api<Order>("/orders/" + encodeURIComponent(id) + "/cancel", token, "POST", {});
      milestone({ order_id: id, status: o.status, at: o.updated_at });
    } catch (err) { setError(reason(err)); }
    finally {
      await reloadOrders().catch(e => setError(reason(e)));
      setBusy(false);
    }
  }

  async function importGroup(code: string) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api<{
        cart: Cart; imported_items: { quantity: number }[];
        skipped_unsafe_items: { dish_id: string; name: string; participant_name: string; violations: { message: string }[] }[];
      }>("/group-orders/" + encodeURIComponent(code) + "/import-to-cart", token, "POST", {});
      updateCart(result.cart);
      return result;
    } finally { setBusy(false); }
  }

  return { cart, orders, feed, panel, mobileChat, setMobileChat, connected, loading, error, setError, busy,
    context, language, setLanguage, finishedReply, importGroup, sessionId,
    showPanel, startFresh, send, cancelOrder, changeCart, token, user };
}
export type Genie = ReturnType<typeof useGenie>;
