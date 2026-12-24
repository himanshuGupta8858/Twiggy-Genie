import { useEffect, useRef, type ReactNode } from "react";
import { CircleAlert, Flame, Leaf, X } from "lucide-react";
import type { Allergen, Diet, Dish } from "@twiggy/shared";

export const diets = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-veg" };
export const allergy = (a: Allergen) => a === "tree_nut" ? "Tree nuts" : a[0]!.toUpperCase() + a.slice(1);
export function Brand() {
  return <div className="brand"><img src="/genie.svg" alt="" width="40" height="40" />
    <span>Twiggy <em>Genie</em></span></div>;
}
export function DietIcon({ type }: { type: Diet | Dish["veg_type"] }) {
  const kind = type === "egg" ? "eggetarian" : type;
  return <span title={diets[kind]} role="img" aria-label={diets[kind]} className={"food-icon " + kind}>
    {kind === "jain" ? <Leaf size={12}/> : <i/>}</span>;
}
export function Spice({ level }: { level: number }) {
  return <span title={`Spice level ${level}/5`} className="spice"><Flame size={14} />
    {[1,2,3,4,5].map(i => <i key={i} className={level >= i ? "hot" : ""} />)} {level}/5</span>;
}
export function Alert({ children }: { children: ReactNode }) {
  return children ? <div className="alert" role="alert"><CircleAlert size={17}/><span>{children}</span></div> : null;
}
export function Overlay({ title, drawer, close, children }: {
  title: string; drawer?: boolean; close: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog ref={dialog} aria-label={title} className={drawer ? "drawer" : "modal"}
    onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => { if (e.target === dialog.current) close(); }}>
    <div className="dialog-body">
      <div className="row-between mb-6"><h2>{title}</h2>
        <button className="icon" aria-label="Close" onClick={close}><X/></button></div>
      {children}
    </div>
  </dialog>;
}
