// The native save and load of a store (store stage 3, docs/store-format.md): for each exported store, three registry
// functions, methods of the class (the instance is the call's `this`):
//   <Class>__persist__save(name: string): number   queues the write of the file `name` with the store's values of this
//       moment (taken now, on the JavaScript thread; written by the files worker); its ticket for files.wait, or 0 if
//       the name is not valid or the process has no folder (the caller checks the name first, as files.write does).
//   <Class>__persist__load(bytes: Uint8Array): number   0 ok (the fields the file has replace the store's, nobody is
//       notified), 1 damaged, 2 incompatible, 3 newer; then nothing changed.
//   <Class>__persist__bytes(): Uint8Array   the file save would write (tests, and runtimes without a files queue).
// All three throw the twin's TypeError when the store has a type that cannot be saved (`{ no }`).
//
// What is generated per store: its schema as bytes (the reader and the writer of persist-runtime.ts work from it), and
// for each of its types, one function that turns values into columns (save) and one that turns columns into values
// (load). A type used many times (the same Ty and the same shape object) has one pair. Records, unions and tables are
// walked by the Rust types the compiler gives them (classes.ts, types.ts), matched with the shape field by field.
import type ts from 'typescript';
import type { Class } from './classes.ts';
import { isCollectionField } from './classes.ts';
import { type ExportedFn, ident } from './emit.ts';
import { storeShape, type Shape } from './shape.ts';
import { ELEM_BYTES, ELEM_RUST, isArr, isList, isLitTy, isMap, isOpt, isRec, isSet, isTable, isTup, isUni, type Lit, recRs, type RecTy, rustTy, type TableTy, type Ty, type UniTy } from './types.ts';
import { usePersist } from './persist-runtime.ts';

type Loc = { file: string; line: number; col: number };

/** The text of a literal in a message (format.cjs lit). */
function lit(v: Lit): string {
  if (typeof v === 'string') return `'${v}'`;
  return Object.is(v, -0) ? '-0' : String(v);
}

/** What a value must be, in a writer's message (format.cjs expected), for the literal types and their optionals. */
function expected(s: Shape): string {
  if (typeof s === 'string') return { i32: 'an i32', f64: 'a number', bool: 'a boolean', string: 'a string', date: 'a Date' }[s];
  if ('oneOf' in s) return `one of ${(s.oneOf as Lit[]).map(lit).join(' | ')}`;
  if ('optional' in s) return expected(s.optional) + (s.absent === 'undefined' ? ' or undefined' : s.absent === 'null' ? ' or null' : ', null or undefined');
  if ('enum' in s) return 'a number';
  return '';
}

/** UTF-16 code units, as a Rust slice literal. */
function units(s: string): string {
  const u: number[] = [];
  for (let i = 0; i < s.length; i++) u.push(s.charCodeAt(i));
  return `&[${u.join(', ')}]`;
}

/** A Rust string literal (paths in messages): ASCII as it is, anything else escaped. */
function rsStr(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x20 && c < 0x7f && ch !== '"' && ch !== '\\') out += ch;
    else out += `\\u{${(c >= 0xd800 && c <= 0xdfff ? 0xfffd : c).toString(16)}}`;
  }
  return out + '"';
}

/** A Rust f64 literal. */
function rsF64(v: number): string {
  if (Number.isNaN(v)) return 'f64::NAN';
  if (v === Infinity) return 'f64::INFINITY';
  if (v === -Infinity) return 'f64::NEG_INFINITY';
  return `f64::from_bits(0x${new DataView(Float64Array.of(v).buffer).getBigUint64(0, true).toString(16)})`;
}

// ---- The schema (format.cjs typeOut, fieldsOut) ----

const PRIM_TAG: Record<string, number> = { i32: 1, f64: 2, bool: 3, string: 4, date: 5 };
const TYPED_KIND = ['', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array'];

function u32(a: number[], x: number) {
  a.push(x & 0xff, (x >>> 8) & 0xff, (x >>> 16) & 0xff, x >>> 24);
}
function text(a: number[], s: string) {
  u32(a, s.length);
  for (let i = 0; i < s.length; i++) a.push(s.charCodeAt(i) & 0xff, s.charCodeAt(i) >>> 8);
}
function f64(a: number[], v: number) {
  if (Number.isNaN(v)) return void a.push(0, 0, 0, 0, 0, 0, 0xf8, 0x7f);
  a.push(...new Uint8Array(Float64Array.of(v).buffer));
}
function typeOut(a: number[], s: Shape) {
  if (typeof s === 'string') return void a.push(PRIM_TAG[s]);
  if ('oneOf' in s) {
    const vs = s.oneOf as Lit[];
    const prim = typeof vs[0] === 'string' ? 4 : typeof vs[0] === 'number' ? 2 : 3;
    a.push(6, prim);
    u32(a, vs.length);
    for (const v of vs) {
      if (prim === 4) text(a, v as string);
      else if (prim === 3) a.push(v ? 1 : 0);
      else f64(a, v as number);
    }
  } else if ('enum' in s) {
    a.push(16);
    u32(a, s.enum.length);
    for (const [n, v] of s.enum) {
      text(a, n);
      f64(a, v);
    }
  } else if ('optional' in s) {
    a.push(7, s.absent === 'undefined' ? 1 : s.absent === 'null' ? 2 : 3);
    typeOut(a, s.optional);
  } else if ('record' in s) {
    a.push(8);
    fieldsOut(a, s.record);
  } else if ('tuple' in s) {
    a.push(9);
    u32(a, s.tuple.length);
    s.tuple.forEach((x) => typeOut(a, x));
  } else if ('array' in s) {
    a.push(10);
    typeOut(a, s.array);
  } else if ('typed' in s) a.push(11, TYPED_KIND.indexOf(s.typed));
  else if ('map' in s) {
    a.push(12);
    typeOut(a, s.map);
    typeOut(a, s.to);
  } else if ('set' in s) {
    a.push(13);
    typeOut(a, s.set);
  } else if ('union' in s) {
    a.push(14);
    text(a, s.union);
    u32(a, s.variants.length);
    s.variants.forEach((x) => typeOut(a, x));
  } else if ('table' in s) {
    a.push(15);
    text(a, s.table);
    typeOut(a, s.row);
  }
}
function fieldsOut(a: number[], fields: readonly (readonly [string, Shape])[]) {
  u32(a, fields.length);
  for (const [name, t] of fields) {
    text(a, name);
    const at = a.length;
    u32(a, 0);
    typeOut(a, t);
    const len = a.length - at - 4;
    a.splice(at, 4, len & 0xff, (len >>> 8) & 0xff, (len >>> 16) & 0xff, len >>> 24);
  }
}

/** The first `{ no }` in the order the twin normalizes a store's shape (format.cjs normal): its TypeError's message. */
function firstNo(fields: [string, Shape][]): string | undefined {
  const walk = (s: Shape, path: string): string | undefined => {
    if (typeof s !== 'object') return undefined;
    if ('no' in s) return `[xtr] persist: ${path} cannot be saved: ${s.no}`;
    if ('optional' in s) return walk(s.optional, path);
    if ('record' in s) {
      for (const [n, t] of s.record) {
        const w = walk(t, `${path}.${n}`);
        if (w) return w;
      }
      return undefined;
    }
    if ('tuple' in s) {
      for (const [i, t] of s.tuple.entries()) {
        const w = walk(t, `${path}[${i}]`);
        if (w) return w;
      }
      return undefined;
    }
    if ('array' in s) return walk(s.array, `${path}[]`);
    if ('map' in s) return walk(s.map, `${path}{key}`) ?? walk(s.to, `${path}{value}`);
    if ('set' in s) return walk(s.set, `${path}{}`);
    if ('union' in s) {
      for (const v of s.variants) {
        const w = walk(v, path);
        if (w) return w;
      }
      return undefined;
    }
    if ('table' in s) return walk(s.row, `${path}[]`);
    return undefined;
  };
  for (const [n, s] of fields) {
    const w = walk(s, n);
    if (w) return w;
  }
  return undefined;
}

const sameLit = (a: Lit | undefined, b: Lit) => a === b || (typeof a === 'number' && typeof b === 'number' && a !== a && b !== b);

/** The value of a union variant's tag, from its shape. */
function tagValue(v: Shape, tag: string): Lit {
  const t = (v as { record: [string, Shape][] }).record.find((f) => f[0] === tag)![1] as { oneOf?: Lit[]; enum?: [string, number][] };
  return t.oneOf ? t.oneOf[0] : t.enum![0][1];
}

/** The column of a primitive, and how a value of it is read from a record field. */
const DIRECT: Record<string, [string, string]> = { i32: ['I32', ''], f64: ['F64', ''], bool: ['Bool', ''], string: ['Str', '.clone()'], date: ['F64', '.get()'] };

/** The functions that turn values of each type into columns and back, for one store. */
class Gen {
  lines: string[] = [];
  private memo = new Map<string, string>();
  private ids = new Map<object, number>();
  private prefix: string;

  constructor(prefix: string) {
    this.prefix = prefix;
  }

  private id(s: Shape): string {
    if (typeof s !== 'object') return s;
    let k = this.ids.get(s);
    if (k === undefined) this.ids.set(s, (k = this.ids.size));
    return `#${k}`;
  }

  /** The suffix of `tsn_ps_*` (values to columns) and `tsn_pl_*` (columns to values) for `ty` saved as `s`. */
  conv(ty: Ty, s: Shape, tag?: string): string {
    const key = `${rustTy(ty)}|${this.id(s)}|${tag ?? ''}`;
    const known = this.memo.get(key);
    if (known) return known;
    const name = `${this.prefix}_${this.memo.size}`;
    this.memo.set(key, name);
    const T = rustTy(ty);
    const [save, load] = this.bodies(ty, s, tag);
    this.lines.push(`fn tsn_ps_${name}(vs: &[&${T}], p: &TsnPPath, shown: &'static [u16]) -> Result<TsnPCol, TsnErr> {`, ...save.map((l) => `    ${l}`), '}');
    if (isRec(ty) && typeof s === 'object' && 'record' in s) {
      // A record's values also as an iterator (tsn_pi_*), each built when it is taken: a table places its rows straight
      // from the columns, without a Vec of them first.
      this.lines.push(
        `fn tsn_pi_${name}(c: TsnPCol, m: usize) -> impl Iterator<Item = ${T}> {`,
        ...load.map((l) => `    ${l}`),
        '}',
        `fn tsn_pl_${name}(c: TsnPCol, m: usize) -> Vec<${T}> { tsn_pi_${name}(c, m).collect() }`,
      );
    } else this.lines.push(`fn tsn_pl_${name}(c: TsnPCol, m: usize) -> Vec<${T}> {`, ...load.map((l) => `    ${l}`), '}');
    return name;
  }

  private bodies(ty: Ty, s: Shape, tag: string | undefined): [string[], string[]] {
    const bad = '_ => tsn_p_bad()';
    const plain = (kind: string, from: string, to: string): [string[], string[]] => [[`Ok(TsnPCol::${kind}(vs.iter().map(|v| ${from}).collect()))`], [`match c { TsnPCol::${kind}(v) => ${to}, ${bad} }`]];
    if (typeof s === 'string') {
      switch (s) {
        case 'i32': return plain('I32', '**v', 'v');
        case 'f64': return plain('F64', '**v', 'v');
        case 'bool': return plain('Bool', '**v', 'v');
        case 'string': return plain('Str', '(*v).clone()', 'v');
        case 'date': return plain('F64', 'v.get()', 'v.into_iter().map(TsnDate::new).collect()');
      }
    }
    const o = s as Exclude<Shape, string>;
    if ('enum' in o) return plain('F64', '**v', 'v');
    if ('oneOf' in o) {
      const vs = o.oneOf as Lit[];
      const own = `let shown: &[u16] = if shown.is_empty() { ${units(expected(o))} } else { shown };`;
      if (typeof vs[0] === 'string') {
        return [
          [`const V: &[&[u16]] = &[${vs.map((v) => units(v as string)).join(', ')}];`, `if vs.iter().any(|v| !V.contains(&&v[..])) { ${own} return Err(tsn_p_wrong(p, shown)); }`, 'Ok(TsnPCol::Str(vs.iter().map(|v| (*v).clone()).collect()))'],
          [`match c { TsnPCol::Str(v) => v, ${bad} }`],
        ];
      }
      if (typeof vs[0] === 'number') {
        return [
          [`const V: &[f64] = &[${vs.map((v) => rsF64(v as number)).join(', ')}];`, `if vs.iter().any(|v| !V.iter().any(|x| *x == **v)) { ${own} return Err(tsn_p_wrong(p, shown)); }`, 'Ok(TsnPCol::F64(vs.iter().map(|v| **v).collect()))'],
          [`match c { TsnPCol::F64(v) => v, ${bad} }`],
        ];
      }
      return [
        [`const V: &[bool] = &[${vs.join(', ')}];`, `if vs.iter().any(|v| !V.contains(*v)) { ${own} return Err(tsn_p_wrong(p, shown)); }`, 'Ok(TsnPCol::Bool(vs.iter().map(|v| **v).collect()))'],
        [`match c { TsnPCol::Bool(v) => v, ${bad} }`],
      ];
    }
    if ('optional' in o) {
      if (!isOpt(ty)) throw new Error(`persist: an optional shape for ${rustTy(ty)}`);
      const inner = this.conv(ty.opt, o.optional);
      const both = ty.u && ty.n;
      const absent = ty.n && !ty.u ? 2 : 1;
      return [
        [
          'let mut st = Vec::with_capacity(vs.len());',
          `let mut xs: Vec<&${rustTy(ty.opt)}> = Vec::new();`,
          both
            ? 'for v in vs { match v { TsnNu::Val(x) => { st.push(0); xs.push(x); } TsnNu::Undef => st.push(1), TsnNu::Null => st.push(2) } }'
            : `for v in vs { match v { Some(x) => { st.push(0); xs.push(x); } None => st.push(${absent}) } }`,
          `Ok(TsnPCol::Opt(st, Box::new(tsn_ps_${inner}(&xs, p, ${units(expected(o))})?)))`,
        ],
        [
          `match c { TsnPCol::Opt(st, inner) => { let mut it = tsn_pl_${inner}(*inner, tsn_p_opt_states(&st)).into_iter(); st.iter().map(|&x| ${both ? 'match x { 0 => TsnNu::Val(it.next().unwrap()), 1 => TsnNu::Undef, _ => TsnNu::Null }' : 'if x == 0 { Some(it.next().unwrap()) } else { None }'}).collect() } ${bad} }`,
        ],
      ];
    }
    if ('record' in o) {
      if (!isRec(ty)) throw new Error(`persist: a record shape for ${rustTy(ty)}`);
      return this.record(ty, o.record, tag);
    }
    if ('tuple' in o) {
      if (!isTup(ty)) throw new Error(`persist: a tuple shape for ${rustTy(ty)}`);
      const els = o.tuple.map((x, j) => this.conv(ty.tup[j], x));
      return [
        [`Ok(TsnPCol::Tup(vec![${els.map((e, j) => `tsn_ps_${e}(&vs.iter().map(|t| &t.${j}).collect::<Vec<_>>(), &TsnPPath::In(p, "[${j}]"), &[])?`).join(', ')}]))`],
        [
          `let mut s = match c { TsnPCol::Tup(s) => s.into_iter(), ${bad} };`,
          ...els.map((e, j) => `let mut e${j} = tsn_pl_${e}(s.next().unwrap(), m).into_iter();`),
          `(0..m).map(|_| (${els.map((_, j) => `e${j}.next().unwrap(),`).join(' ')})).collect()`,
        ],
      ];
    }
    if ('array' in o) {
      if (!isList(ty)) throw new Error(`persist: an array shape for ${rustTy(ty)}`);
      const inner = this.conv(ty.list, o.array);
      return [
        [
          'let mut ends = Vec::with_capacity(vs.len());',
          `let mut xs: Vec<&${rustTy(ty.list)}> = Vec::new();`,
          'for v in vs { xs.extend(v.iter()); ends.push(xs.len() as u32); }',
          `Ok(TsnPCol::List(ends, Box::new(tsn_ps_${inner}(&xs, &TsnPPath::In(p, "[]"), &[])?)))`,
        ],
        [
          `match c { TsnPCol::List(e, inner) => { let mut it = tsn_pl_${inner}(*inner, e.last().copied().unwrap_or(0) as usize).into_iter(); let mut from = 0u32; e.iter().map(|&to| { let k = (to - from) as usize; from = to; it.by_ref().take(k).collect() }).collect() } ${bad} }`,
        ],
      ];
    }
    if ('typed' in o) {
      if (!isArr(ty)) throw new Error(`persist: a typed array shape for ${rustTy(ty)}`);
      const E = ELEM_RUST[ty.arr], w = ELEM_BYTES[ty.arr];
      return [
        [
          'let mut ends = Vec::with_capacity(vs.len());',
          'let mut raw: Vec<u8> = Vec::new();',
          'let mut n = 0usize;',
          'for v in vs { raw.reserve(v.len() * ' + w + '); for x in v.iter() { raw.extend_from_slice(&x.to_le_bytes()); } n += v.len(); ends.push(n as u32); }',
          'Ok(TsnPCol::Typed(ends, raw))',
        ],
        [
          `match c { TsnPCol::Typed(e, raw) => { let mut from = 0usize; e.iter().map(|&to| { let to = to as usize; let v: Vec<${E}> = raw[from * ${w}..to * ${w}].chunks_exact(${w}).map(|q| ${E}::from_le_bytes(q.try_into().unwrap())).collect(); from = to; v }).collect() } ${bad} }`,
        ],
      ];
    }
    if ('map' in o) {
      if (!isMap(ty)) throw new Error(`persist: a Map shape for ${rustTy(ty)}`);
      const k = this.conv(ty.map, o.map), v = this.conv(ty.val, o.to);
      return [
        [
          'let mut ends = Vec::with_capacity(vs.len());',
          `let (mut ks, mut xs): (Vec<&${rustTy(ty.map)}>, Vec<&${rustTy(ty.val)}>) = (Vec::new(), Vec::new());`,
          'for v in vs { for e in v.alive() { ks.push(&e.0); xs.push(&e.1); } ends.push(ks.len() as u32); }',
          `Ok(TsnPCol::Map(ends, Box::new(tsn_ps_${k}(&ks, &TsnPPath::In(p, "{key}"), &[])?), Box::new(tsn_ps_${v}(&xs, &TsnPPath::In(p, "{value}"), &[])?)))`,
        ],
        [
          `match c { TsnPCol::Map(e, k, v) => { let n = e.last().copied().unwrap_or(0) as usize; let mut ki = tsn_pl_${k}(*k, n).into_iter(); let mut vi = tsn_pl_${v}(*v, n).into_iter(); let mut from = 0u32; e.iter().map(|&to| { let mut x = TsnMap::with_capacity((to - from) as usize); for _ in from..to { x.set(ki.next().unwrap(), vi.next().unwrap()); } from = to; x }).collect() } ${bad} }`,
        ],
      ];
    }
    if ('set' in o) {
      if (!isSet(ty)) throw new Error(`persist: a Set shape for ${rustTy(ty)}`);
      const k = this.conv(ty.set, o.set);
      return [
        [
          'let mut ends = Vec::with_capacity(vs.len());',
          `let mut ks: Vec<&${rustTy(ty.set)}> = Vec::new();`,
          'for v in vs { for e in v.0.alive() { ks.push(&e.0); } ends.push(ks.len() as u32); }',
          `Ok(TsnPCol::Set(ends, Box::new(tsn_ps_${k}(&ks, &TsnPPath::In(p, "{}"), &[])?)))`,
        ],
        [
          `match c { TsnPCol::Set(e, k) => { let mut ki = tsn_pl_${k}(*k, e.last().copied().unwrap_or(0) as usize).into_iter(); let mut from = 0u32; e.iter().map(|&to| { let mut x = TsnSet::new(); for _ in from..to { x.add(ki.next().unwrap()); } from = to; x }).collect() } ${bad} }`,
        ],
      ];
    }
    if ('union' in o) {
      if (!isUni(ty)) throw new Error(`persist: a union shape for ${rustTy(ty)}`);
      return this.union(ty, o.union, o.variants);
    }
    if ('table' in o) {
      if (!isTable(ty)) throw new Error(`persist: a table shape for ${rustTy(ty)}`);
      return this.table(ty, o.row);
    }
    throw new Error(`persist: no columns for ${JSON.stringify(s)}`);
  }

  private record(ty: RecTy, fields: readonly (readonly [string, Shape])[], tag: string | undefined): [string[], string[]] {
    const R = recRs(ty);
    const save: string[] = ['let m = vs.len();'];
    const slots: string[] = [];
    const load: string[] = ['let mut s = match c { TsnPCol::Rec(s) => s, _ => tsn_p_bad() };'];
    const built: string[] = [];
    // Primitive fields are taken in one pass over the records (rows are apart in memory: one pass, not one per field).
    const pass: string[] = [];
    fields.forEach(([name, fs], j) => {
      const f = ty.fields[j];
      if (!f || f.name !== name) throw new Error(`persist: the record ${R} has no field ${name} at ${j}`);
      if (name === tag) return void slots.push('None');
      if (f.constVal !== undefined) {
        // A constant field is not in the Rust struct: its one value, m times.
        const v = f.constVal;
        if (typeof v === 'string') save.push(`let k${j} = TsnStr::from_slice(${units(v)});`), slots.push(`Some(TsnPCol::Str(vec![k${j}; m]))`);
        else if (typeof v === 'number') slots.push(`Some(TsnPCol::F64(vec![${rsF64(v)}; m]))`);
        else slots.push(`Some(TsnPCol::Bool(vec![${v}; m]))`);
        return;
      }
      const c = this.conv(f.ty, fs);
      const id = ident(name);
      // A number, boolean, string or date straight from the records (the common table row): no list of references first.
      const direct = typeof fs === 'string' ? DIRECT[fs] : 'enum' in fs ? DIRECT.f64 : undefined;
      if (direct) {
        save.push(`let mut c${j} = Vec::with_capacity(m);`);
        pass.push(`c${j}.push(r.${id}${direct[1]});`);
        slots.push(`Some(TsnPCol::${direct[0]}(c${j}))`);
      } else slots.push(`Some(tsn_ps_${c}(&vs.iter().map(|r| &r.${id}).collect::<Vec<_>>(), &TsnPPath::In(p, ${rsStr(`.${name}`)}), &[])?)`);
      // A field the file does not have: only an optional that admits undefined (compat checked it).
      const missing = isOpt(f.ty) && f.ty.u ? (f.ty.n ? 'TsnNu::Undef' : 'None') : undefined;
      load.push(`let mut f${j} = match s[${j}].take() { Some(c) => tsn_pl_${c}(c, m), None => ${missing ? `(0..m).map(|_| ${missing}).collect()` : 'tsn_p_bad()'} }.into_iter();`);
      built.push(`${id}: f${j}.next().unwrap()`);
    });
    if (pass.length) save.push(`for r in vs { ${pass.join(' ')} }`);
    save.push(`Ok(TsnPCol::Rec(vec![${slots.join(', ')}]))`);
    load.push(`(0..m).map(move |_| ${R} { ${built.join(', ')} })`);
    return [save, load];
  }

  private union(ty: UniTy, tag: string, variants: readonly Shape[]): [string[], string[]] {
    // The compiler's variant (V0, V1… in ty.vars) of each of the shape's, by the value of the shape's tag.
    const rv = variants.map((v) => {
      const val = tagValue(v, tag);
      const k = ty.vars.findIndex((r) => sameLit(r.fields.find((f) => f.name === tag)?.constVal, val));
      if (k < 0) throw new Error(`persist: no variant of ${ty.rs} with ${tag} = ${lit(val)}`);
      return k;
    });
    const recs = variants.map((v, k) => this.conv(ty.vars[rv[k]], v, tag));
    return [
      [
        'let mut idx = Vec::with_capacity(vs.len());',
        ...rv.map((r, k) => `let mut l${k}: Vec<&${recRs(ty.vars[r])}> = Vec::new();`),
        `for v in vs { match v { ${rv.map((r, k) => `${ty.rs}::V${r}(x) => { idx.push(${k}); l${k}.push(x); }`).join(' ')} } }`,
        `Ok(TsnPCol::Union(idx, vec![${recs.map((c, k) => `Some(tsn_ps_${c}(&l${k}, &TsnPPath::In(p, ${rsStr(`<${tag} = ${lit(tagValue(variants[k], tag))}>`)}), &[])?)`).join(', ')}]))`,
      ],
      [
        `let (idx, recs) = match c { TsnPCol::Union(i, r) => (i, r), _ => tsn_p_bad() };`,
        'let mut recs = recs.into_iter();',
        ...recs.map((c, k) => `let mut l${k} = match recs.next() { Some(Some(c)) => tsn_pl_${c}(c, idx.iter().filter(|&&x| x == ${k}).count()), _ => Vec::new() }.into_iter();`),
        `idx.iter().map(|&k| match k { ${rv.map((r, k) => `${k} => ${ty.rs}::V${r}(l${k}.next().unwrap()),`).join(' ')} _ => tsn_p_bad() }).collect()`,
      ],
    ];
  }

  private table(ty: TableTy, row: Shape): [string[], string[]] {
    const r = this.conv(ty.table, row);
    return [
      [
        `let rows: Vec<&${recRs(ty.table)}> = vs[0].iter().map(|r| &**r).collect();`,
        `Ok(TsnPCol::Table(rows.len(), Box::new(tsn_ps_${r}(&rows, &TsnPPath::In(p, "[]"), &[])?)))`,
      ],
      [`match c { TsnPCol::Table(n, rows) => { let mut t = TsnTable::new(); t.replace_with(tsn_pi_${r}(*rows, n), |r| r.${ident(ty.key)}.clone()); vec![t] } ${'_ => tsn_p_bad()'} }`],
    ];
  }
}

/** The Rust of the native save and load of the exported store `c`, and its three registry functions. */
export function emitPersist(c: Class, ch: ts.TypeChecker | undefined, loc: Loc): { lines: string[]; exports: ExportedFn[] } {
  usePersist();
  const C = c.name;
  const shape = storeShape(c, ch);
  const fields = shape.fields.map(([src, s]) => [src.startsWith('#') ? src.slice(1) : src, s] as [string, Shape]);
  const saved = c.fields.filter((f) => !f.transient);
  const self: Ty = { cls: C };
  const exports: ExportedFn[] = [
    { name: `${C}__persist__save`, params: [self, 'str'], ret: 'f64', paramNames: ['this', 'name'], loc, throws: true, async: false, rust: `tsn_persist_save_${C}`, cls: { name: C, typ: 'persist', key: 'save' } },
    { name: `${C}__persist__load`, params: [self, { arr: 'u8' }], ret: 'i32', paramNames: ['this', 'bytes'], loc, throws: true, async: false, rust: `tsn_persist_load_${C}`, cls: { name: C, typ: 'persist', key: 'load' } },
    { name: `${C}__persist__bytes`, params: [self], ret: { arr: 'u8' }, paramNames: ['this'], loc, throws: true, async: false, rust: `tsn_persist_bytes_${C}`, cls: { name: C, typ: 'persist', key: 'bytes' } },
  ];
  const rc = `::std::rc::Rc<${C}>`;
  const no = firstNo(fields);
  if (no !== undefined) {
    // The twin throws this TypeError for the store's shape, before reading or writing anything: so does native code.
    const err = `Err(TsnErr::with(TsnErrKind::TypeError, TsnStr::from_slice(${units(no)})))`;
    return {
      exports,
      lines: [
        `// ---- ${C}: persist (persist-emit.ts): a type that cannot be saved ----`,
        `pub fn tsn_persist_save_${C}(s: &${rc}, name: TsnStr) -> Result<f64, TsnErr> { ${err} }`,
        `pub fn tsn_persist_load_${C}(s: &${rc}, b: &[u8]) -> Result<i32, TsnErr> { ${err} }`,
        `pub fn tsn_persist_bytes_${C}(s: &${rc}) -> Result<Vec<u8>, TsnErr> { ${err} }`,
        '',
      ],
    };
  }
  const schema: number[] = [];
  fieldsOut(schema, fields);
  while (schema.length % 8) schema.push(0);
  const g = new Gen(C);
  const take: string[] = [];
  const put: string[] = [];
  const set: string[] = [];
  fields.forEach(([name, s], i) => {
    const f = saved[i];
    const k = g.conv(f.ty, s);
    const read = isCollectionField(f.ty) ? `&*s.tsn_ref_${f.rust}()` : `&s.tsn_get_${f.rust}()`;
    take.push(`    out.push(tsn_ps_${k}(&[${read}], &TsnPPath::Root(${rsStr(name)}), &[])?);`);
    put.push(`    let v${i} = cols[${i}].take().map(|c| tsn_pl_${k}(c, 1).pop().unwrap());`);
    set.push(`    if let Some(v) = v${i} { s.tsn_set_${f.rust}(v); }`);
  });
  const S = `TSN_PSCHEMA_${C}`;
  return {
    exports,
    lines: [
      `// ---- ${C}: persist (persist-emit.ts) ----`,
      "#[allow(non_upper_case_globals)]",
      `static ${S}: [u8; ${schema.length}] = [${schema.join(', ')}];`,
      ...g.lines,
      `/// The values of ${C}'s saved fields, as columns: taken on the JavaScript thread, written anywhere.`,
      `fn tsn_pcols_${C}(s: &${C}) -> Result<Vec<TsnPCol>, TsnErr> {`,
      `    let mut out = Vec::with_capacity(${fields.length});`,
      ...take,
      '    Ok(out)',
      '}',
      `pub fn tsn_persist_save_${C}(s: &${rc}, name: TsnStr) -> Result<f64, TsnErr> {`,
      `    let cols = tsn_pcols_${C}(s)?;`,
      `    Ok(tsn_p_save(&${S}, cols, &name) as f64)`,
      '}',
      `pub fn tsn_persist_bytes_${C}(s: &${rc}) -> Result<Vec<u8>, TsnErr> {`,
      `    let cols = tsn_pcols_${C}(s)?;`,
      `    tsn_p_encode(&${S}, &cols).ok_or_else(|| TsnErr::new(TsnErrKind::RangeError, "[xtr] persist: the store file would be larger than 4 GiB"))`,
      '}',
      '/// Every field of the file is read and built before the first is assigned: a file that is not ok changes nothing.',
      `pub fn tsn_persist_load_${C}(s: &${rc}, b: &[u8]) -> Result<i32, TsnErr> {`,
      `    let mut cols = match tsn_p_decode(&${S}, b) { Ok(c) => c, Err(cause) => return Ok(cause as i32) };`,
      ...put,
      ...set,
      '    Ok(0)',
      '}',
      '',
    ],
  };
}
