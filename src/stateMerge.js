// Reaproveita as partes do estado que nao mudaram. O backend e consultado a cada 1,2 s (400 ms com som tocando) e
// cada resposta chega como objetos novos: sem isto o app inteiro redesenhava a cada consulta, mesmo sem nada novo.
// Devolve `prev` (a mesma referencia) quando o conteudo e igual; senao um valor novo que reusa os pedacos iguais.
export function shareRefs(prev, next) {
  if (Object.is(prev, next)) return prev;
  if (!prev || !next || typeof prev !== "object" || typeof next !== "object") return next;
  if (Array.isArray(prev) !== Array.isArray(next)) return next;
  if (Array.isArray(next)) {
    let same = prev.length === next.length;
    const out = next.map((item, index) => {
      const shared = index < prev.length ? shareRefs(prev[index], item) : item;
      if (shared !== prev[index]) same = false;
      return shared;
    });
    return same ? prev : out;
  }
  if (Object.getPrototypeOf(next) !== Object.prototype && Object.getPrototypeOf(next) !== null) return next;
  const nextKeys = Object.keys(next);
  let same = nextKeys.length === Object.keys(prev).length;
  const out = {};
  for (const key of nextKeys) {
    const shared = key in prev ? shareRefs(prev[key], next[key]) : next[key];
    if (shared !== prev[key] || !(key in prev)) same = false;
    out[key] = shared;
  }
  return same ? prev : out;
}

// Como shareRefs, mas ignora campos que mudam toda hora e que a tela nao mostra (ex.: "level", o volume do microfone
// medido a cada consulta). Se so eles mudaram, devolve `prev` e o React nem redesenha.
export function mergeState(prev, next, volatileKeys = ["level"]) {
  const shared = shareRefs(prev, next);
  if (shared === prev || !prev || !shared || typeof shared !== "object") return shared;
  const keys = Object.keys(shared);
  if (keys.length !== Object.keys(prev).length) return shared;
  for (const key of keys) {
    if (!(key in prev)) return shared;
    if (shared[key] !== prev[key] && !volatileKeys.includes(key)) return shared;
  }
  return prev;
}
