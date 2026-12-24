const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** As a spreadsheet's General: no more digits than needed. */
function general(v: number): string {
  if (v !== 0 && (Math.abs(v) >= 1e11 || Math.abs(v) < 1e-9)) return v.toExponential(2).replace("e+", "E+").replace("e-", "E-");
  return String(Number(v.toPrecision(10)));
}

const TOKENS = /\[(?:h+|m+|s+)\]|\.0+|yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|AM\/PM/gi;

function date(v: number, code: string): string {
  // Day 60 is a 29 February 1900 that never was: later serials count from 30 December 1899.
  const d = new Date(Math.round((v - 25_569) * 86_400) * 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  let time = false;
  // Whole seconds, so that 1:12:00 never reads 1:11:59; elapsed time counts past the day.
  const elapsed = Math.round(Math.abs(v) * 86_400);
  return code.replace(TOKENS, (t, at: number) => {
    const k = t.toLowerCase();
    if (k[0] === "[") {
      time = true;
      return String(Math.floor(elapsed / { h: 3600, m: 60, s: 1 }[k[1] as "h" | "m" | "s"])).padStart(k.length - 2, "0");
    }
    if (k[0] === ".") return "";
    if (k[0] === "m" && k.length < 3 && /^[^a-z]*s/i.test(code.slice(at + t.length))) time = true;
    if (k[0] === "h") {
      time = true;
      const hour = /am\/pm/i.test(code) ? d.getUTCHours() % 12 || 12 : d.getUTCHours();
      return k === "hh" ? two(hour) : String(hour);
    }
    if (time && k[0] === "m" && k.length < 3) return k === "mm" ? two(d.getUTCMinutes()) : String(d.getUTCMinutes());
    switch (k) {
      case "yyyy": return String(d.getUTCFullYear());
      case "yy": return two(d.getUTCFullYear() % 100);
      case "mmmm": return MONTHS[d.getUTCMonth()];
      case "mmm": return MONTHS[d.getUTCMonth()].slice(0, 3);
      case "mm": return two(d.getUTCMonth() + 1);
      case "m": return String(d.getUTCMonth() + 1);
      case "dddd": return DAYS[d.getUTCDay()];
      case "ddd": return DAYS[d.getUTCDay()].slice(0, 3);
      case "dd": return two(d.getUTCDate());
      case "d": return String(d.getUTCDate());
      case "ss": return two(d.getUTCSeconds());
      case "s": return String(d.getUTCSeconds());
      default: return d.getUTCHours() < 12 ? "AM" : "PM";
    }
  });
}

/** A number written with a spreadsheet format code, for chart labels. */
export function formatNumber(v: number, code: string | undefined): string {
  if (!code || /^general$/i.test(code.trim())) return general(v);
  const sections = code.split(";");
  const pick = v < 0 && sections[1] ? 1 : v === 0 && sections[2] ? 2 : 0;
  // Colours and locales go; [$€-407] keeps its currency.
  const section = sections[pick].replace(/\[\$([^\]-]*)[^\]]*\]/g, '"$1"').replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, "").replace(/_./g, " ").replace(/\*./g, "");
  const bare = section.replace(/"[^"]*"|\\./g, "");
  if (/[ymdhs]/i.test(bare) && !/[0#?]/.test(bare.replace(/s\.0+/i, "s"))) {
    const kept: string[] = [];
    const masked = section.replace(/"([^"]*)"|\\(.)/g, (_, a?: string, b?: string) => `\u0001${kept.push(a ?? b ?? "") - 1}\u0002`);
    return date(v, masked).replace(/\u0001(\d+)\u0002/g, (_, i: string) => kept[Number(i)]).trim();
  }
  const m = /[0#?][0#?,]*(?:\.[0#?]*,*)?(?:E[+-]0+)?/.exec(bare);
  if (!m) return section.replace(/"|\\/g, "").replace("General", general(v)).trim();
  const pattern = m[0];
  let n = pick === 1 ? Math.abs(v) : v;
  n *= 100 ** (bare.match(/%/g)?.length ?? 0);
  // Commas after the last digit, before or after the decimals, divide by a thousand each.
  n /= 1000 ** pattern.split(".").reduce((a, part) => a + (/,*$/.exec(part)?.[0].length ?? 0), 0);
  const [, decimals = ""] = pattern.replace(/E.*|,/g, "").split(".");
  const least = decimals.replace(/#/g, "").length;
  let out: string;
  if (pattern.includes("E")) out = n.toExponential(decimals.length).replace("e", "E");
  else {
    out = Math.abs(n).toFixed(Math.min(20, decimals.length));
    while (out.includes(".") && out.length - out.indexOf(".") - 1 > least && out.endsWith("0")) out = out.slice(0, -1);
    out = out.replace(/\.$/, "");
    if (/[0#?],[0#?]/.test(pattern)) out = out.replace(/^\d+/, (d) => d.replace(/\B(?=(\d{3})+$)/g, ","));
    if (n < 0 && Number(out.replace(/,/g, "")) !== 0) out = `-${out}`;
  }
  // The number takes the place of its pattern, the rest is literal.
  let done = false;
  return section
    .replace(/"([^"]*)"|\\(.)|([0#?][0#?,]*(?:\.[0#?]*,*)?(?:E[+-]0+)?)/g, (_, a?: string, b?: string, digits?: string) => {
      if (digits === undefined) return a ?? b ?? "";
      if (done) return "";
      done = true;
      return out;
    })
    .trim();
}
