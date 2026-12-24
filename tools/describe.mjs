import { PROTO_BUNDLE as BUNDLE, readProtocolSource } from '../src/protocol-source.mjs';

// The proto bundle is protobufjs `-t static-module` output: no reflection metadata at
// all, only hard-coded encode/decode bodies per type. Field numbers and names therefore
// have to be read back out of those bodies.

// 微信与抖音的包压缩出来的变量名不同（微信 `t.string()`、`tf.protocol.X`、`i>>>3`，
// 抖音 `e.string()`、`i.protocol.X`、`a>>>3`），所以变量位置一律按任意标识符匹配。
const WIRE_CALL = /[\w$]+\.uint32\((\d+)\)\.([A-Za-z0-9_]+)\([\w$]+\.([A-Za-z0-9_.]+)/g;
const CASE_SCALAR = /case (\d+):[\w$]+\.([A-Za-z0-9_]+)=[\w$]+\.([A-Za-z0-9_]+)\(\)/g;
const CASE_ARRAY = /case (?<num>\d+):(?<obj>[\w$]+)\.(?<field>[A-Za-z0-9_]+)&&\k<obj>\.\k<field>\.length\|\|\(\k<obj>\.\k<field>=\[\]\),\k<obj>\.\k<field>\.push\([\w$]+\.protocol\.(?<type>[A-Za-z0-9_]+)\.decode/g;
const CASE_MSG = /case (\d+):[\w$]+\.([A-Za-z0-9_]+)=[\w$]+\.protocol\.([A-Za-z0-9_]+)\.decode/g;
const CASE_COND = /case (\d+):/g;

const source = readProtocolSource();

// 类型挂在一个命名空间对象上，微信包里叫 `i`，抖音包里叫 `s`；取声明次数最多的那个。
function namespaceName() {
  const counts = new Map();
  for (const match of source.matchAll(/[,;{(\s]([A-Za-z_$][\w$]*)\.[A-Z][A-Za-z0-9_]*=function\(\)\{/g)) {
    counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'i';
}

const ns = namespaceName();
const nsPattern = ns.replace(/\$/g, '\\$');
const indexes = new Map();
// 前缀有两种：组内其余项是 `,i.X=...`（抖音组首是 `return s.X=...`），微信组首是 `}).X=...`（见 findType）。
for (const match of source.matchAll(new RegExp(`(?:^|[,;{(\\s]${nsPattern}\\.|\\}\\)\\.)([A-Za-z0-9_]+)=function\\(\\)\\{`, 'g'))) {
  indexes.set(match[1], match.index + match[0].length - 1);
}
const NEXT_TYPE = new RegExp(`(?:,${nsPattern}\\.|\\}\\)\\.)[A-Za-z0-9_]+=function\\(\\)\\{`, 'g');

function typeNames() {
  return [...indexes.keys()].sort();
}

// 微信包按对象字面量成组声明类型，组里的第一项写成 `((i={}).X=function(){`，
// 其余项写成 `,i.X=function(){`。只认前一种前缀会漏掉每组第一个类型
// （AchievementInfoRequest 就是这么被漏掉的），所以两种都试。
function findType(name) {
  let start = -1;
  for (const prefix of [`${ns}.${name}=function(){`, `}).${name}=function(){`]) {
    const at = source.indexOf(prefix);
    if (at >= 0 && (start < 0 || at < start)) start = at;
  }
  if (start < 0) return null;
  NEXT_TYPE.lastIndex = start + 1;
  const next = NEXT_TYPE.exec(source);
  const end = next ? next.index : source.length;
  return source.slice(start, end);
}

function fields(name) {
  const raw = findType(name);
  if (!raw) throw new Error(`unknown type: ${name}`);
  // protobufjs emits `switch (i>>>3) { case N: ... }` for multi-field types but a bare
  // `i>>>3==N? ... :` ternary (WeChat) or `if(a>>>3==N) ... else` (Douyin) when the type
  // has a single field. Normalise so one set of patterns covers all of them.
  const body = raw.replace(/(?:if\()?[\w$]+>>>3==(\d+)(?:\?\(?|\))/g, 'case $1:');
  const out = new Map();
  const ensure = (number) => {
    if (!out.has(number)) out.set(number, { number, name: null, kind: 'unknown', type: null });
    return out.get(number);
  };

  for (const match of body.matchAll(WIRE_CALL)) {
    const field = ensure(Number(match[1]) >> 3);
    const call = match[2];
    const path = match[3];
    if (field.name === null && !path.includes('.')) field.name = path;
    field.wire = call;
  }
  for (const match of body.matchAll(CASE_ARRAY)) {
    const field = ensure(Number(match.groups.num));
    field.name = match.groups.field;
    field.kind = 'repeated';
    field.type = match.groups.type;
  }
  for (const match of body.matchAll(CASE_MSG)) {
    const field = ensure(Number(match[1]));
    field.name = match[2];
    field.kind = 'message';
    field.type = match[3];
  }
  for (const match of body.matchAll(CASE_SCALAR)) {
    const field = ensure(Number(match[1]));
    field.name = match[2];
    field.kind = 'scalar';
    field.type = match[3];
  }

  const required = new Set(
    [...body.matchAll(/missing required '([A-Za-z0-9_]+)'/g)].map((match) => match[1]),
  );
  // proto2 `required` also shows up as an unguarded assignment in encode: no
  // `Object.hasOwnProperty.call(e,"x")` guard in front of it.
  const hasOwn = new Set(
    [...body.matchAll(/Object\.hasOwnProperty\.call\(e,"([A-Za-z0-9_]+)"\)/g)].map((match) => match[1]),
  );

  return [...out.values()]
    .sort((a, b) => a.number - b.number)
    .map((field) => ({ ...field, required: field.name ? required.has(field.name) : false, optional: field.name ? hasOwn.has(field.name) : false }));
}

if (process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replace(/\\/g, '/')}`).href) {
  const args = process.argv.slice(2);
  if (args[0] === '--list') {
    const needle = (args[1] ?? '').toLowerCase();
    for (const name of typeNames()) if (name.toLowerCase().includes(needle)) console.log(name);
  } else {
    for (const name of args) {
      const list = fields(name);
      console.log(`\n=== ${name} (${list.length} fields) ===`);
      for (const field of list) {
        const flags = [field.required ? 'required' : '', field.optional ? 'optional' : ''].filter(Boolean).join(',');
        console.log(`  ${String(field.number).padStart(3)}  ${(field.name ?? '?').padEnd(24)} ${String(field.kind).padEnd(9)} ${String(field.type ?? field.wire ?? '').padEnd(22)} ${flags}`);
      }
    }
  }
}

export { BUNDLE, fields, findType, typeNames };
