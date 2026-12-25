import { Cloud, CloudRain, Sun, Utensils } from "lucide-react";
import type { Genie } from "./useGenie";

export function ContextBar({ g }: { g: Genie }) {
  const data = g.context;
  if (!data) return null;
  const { condition, temperature_c, source } = data.weather;
  const Icon = condition === "Rain" || condition === "Thunderstorms" ? CloudRain : condition === "Clear" ? Sun : Cloud;
  return <div className="context-bar">
    <div className="context-info">
      <span title={`${data.ist_hour}:00 IST in ${data.city}`}><Utensils size={14}/>{data.time_slot}</span>
      {source === "fallback" ? <span title="Suggestions use the time and your profile"><Cloud size={15}/>Weather offline</span> :
        source === "met.no" ? <a href="https://api.met.no/doc/TermsOfService" target="_blank" rel="noreferrer"
          title={data.city + " forecast adapted from MET Norway · CC BY 4.0"}>
          <Icon size={15}/>{temperature_c}°C · {condition} <small>MET Norway</small>
        </a> :
        <a href="https://open-meteo.com/" target="_blank" rel="noreferrer" title={data.city + " weather from Open-Meteo"}>
          <Icon size={15}/>{temperature_c}°C · {condition} <small>Open-Meteo</small>
        </a>}
    </div>
    <div className="context-chips">{data.suggestions.map(s =>
      <button key={s.tag} title={s.prompt} disabled={g.busy || g.loading} onClick={() => g.send(s.prompt)}>{s.label}</button>)}
    </div>
  </div>;
}
