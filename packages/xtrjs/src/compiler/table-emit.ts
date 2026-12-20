// Table<T>, Row<T> and Rows<T> of `xtrjs/store` in Rust (store stage 2, docs/store.md): the operations of a table field,
// the queries over its rows and the reads of a row. The runtime is table-runtime.ts; the twin, store/index.cjs.
//
// - A table is always a `#private` field of a store (TSN152), so each operation borrows the field (fields.ts) only for
//   itself. Its arguments are evaluated first, in order, into temporaries: they may read the table
//   (`patch(id, { price: this.#coins.get(id)!.price + 1 })`), as in JS, where they are evaluated before the method runs.
// - `patch(id, { … })` is direct writes into the row inside `patch_with`, whose closure only assigns the values already
//   computed (it cannot fail), also when the id does not exist.
// - A Row is a shared value (an Rc of the record): reading a field reads it in place, without copying the row. A Rows is a
//   list of rows (types.ts): length, an index, for…of, map and reduce are those of a list; filter, sort and slice give a
//   new Rows and never change their receiver, like the twin's.
// - `rows()[.filter(p)][.sort(cmp)[.slice(0, n)]]` walks the table without the intermediate list, unless a callback can
//   write the table (then the snapshot of the twin). `sort(cmp).slice(0, n)` becomes the stable top-n over keys
//   (`tsn_top_keys`) only if the filter and `n` cannot throw and have no visible effects (`pure`) and the comparator is
//   a key order (`keyOrder`): top-n compares in another order than a full sort, and only for a consistent order is its
//   result the prefix of the full sort. Otherwise the full sort runs, in the twin's order, with the same calls and errors.
// - A sort of rows with a key order sorts the keys of each row with their positions instead of asking the comparator
//   (`sortCode`); a key that is not finite falls back to the merge sort with the comparator (`keyGuard`).
// - `for (const r of this.#t.rows())` walks the table if its body cannot write the table, also through a call; otherwise it
//   iterates a snapshot, like the twin.
import ts from 'typescript';
import { type Ex, type FnEmitter, checker, ident, sl, stripParens } from './emit.ts';
import { collectionField, writesField } from './fields.ts';
import { tableKindOf } from './store.ts';
import { useTable } from './table-runtime.ts';
import { fail, isArr, isCopy, isList, isOpt, isRec, isRow, isTable, type ListTy, type RecTy, recRs, type RowTy, rowsOf, rustTy, type TableTy, type Ty, tyName, tyOfAnnotation } from './types.ts';
import { rsLit } from './unions.ts';

const K = ts.SyntaxKind;

/**
 * What `e` is by its TypeScript type (Table, Row or Rows), checked before the compiler's own type: that one may emit code
 * (and number its temporaries), so files without tables keep the same Rust.
 */
function kindOf(e: ts.Expression) {
  const ch = checker();
  return ch ? tableKindOf(ch, e) : undefined;
}

/** A list of rows: a Rows, or what a list method gives for one (filter, slice). */
export function isRowList(t: Ty | undefined): t is ListTy & { list: RowTy } {
  return isList(t) && isRow(t.list);
}

const optRow = (r: RecTy): Ty => ({ opt: { row: r }, u: true, n: false });
const block = (lines: string[], value: string) => `{ ${lines.join(' ')} ${value} }`;

/** `x.m(…)` on a table field, or filter, sort and slice on a Rows; undefined for any other call. */
export function tableCall(fe: FnEmitter, n: ts.CallExpression, expected: Ty | undefined, statement: boolean): Ex | undefined {
  const f = n.expression;
  if (!ts.isPropertyAccessExpression(f)) return undefined;
  const name = f.name.text;
  const k = kindOf(f.expression);
  if (k !== 'Table' && !(k === 'Rows' && (name === 'filter' || name === 'sort' || name === 'slice'))) return undefined;
  const t = fe.recvType(f.expression);
  if (isTable(t)) {
    useTable();
    return tableMethod(fe, n, f.expression, name, t);
  }
  if (isRowList(t) && (name === 'filter' || name === 'sort' || name === 'slice')) {
    const ch = chainOf(fe, n);
    if (ch) {
      const r = fused(fe, n, ch);
      if (r) return r;
    }
    return rowsMethod(fe, n, f.expression, name, t, expected, statement);
  }
  return undefined;
}

/** `this.#t.size`. */
export function tableSize(fe: FnEmitter, n: ts.PropertyAccessExpression): Ex | undefined {
  if (n.name.text !== 'size' || kindOf(n.expression) !== 'Table' || !isTable(fe.recvType(n.expression))) return undefined;
  useTable();
  const pre: string[] = [];
  const g = fe.place(n.expression, pre, false);
  return { code: block(pre, `${g}.size()`), ty: 'i32' };
}

function tableMethod(fe: FnEmitter, n: ts.CallExpression, recvE: ts.Expression, name: string, t: TableTy): Ex {
  const a = n.arguments;
  const nargs = (k: number) => {
    if (a.length !== k) fail(n, 'TSN013', `${name} expects ${k} ${k === 1 ? 'argument' : 'arguments'}, got ${a.length}`);
  };
  const T = t.table;
  const key: Ty = t.keyTy;
  const id = fe.uid++;
  const pre: string[] = [];
  const before = fe.preEvaluated.length;
  // An argument evaluated before the table is borrowed (it may read it); TSN065 does not count it in the borrow.
  let k = 0;
  const ahead = (x: ts.Expression, ty: Ty, code: string) => {
    const v = `tsn_h${id}_${k++}`;
    pre.push(`let ${v}: ${rustTy(ty)} = ${code};`);
    fe.preEvaluated.push(x);
    return v;
  };
  try {
    switch (name) {
      case 'get':
      case 'has':
      case 'remove': {
        nargs(1);
        const kv = ahead(a[0], key, fe.want(a[0], key));
        const g = fe.place(recvE, pre, name === 'remove');
        return { code: block(pre, `${g}.${name}(&${kv})`), ty: name === 'get' ? optRow(T) : 'bool' };
      }
      case 'set': {
        nargs(1);
        const v = ahead(a[0], T, owned(fe, a[0], T));
        const kv = `tsn_k${id}`;
        pre.push(`let ${kv}: ${rustTy(key)} = ${v}.${ident(t.key)}.clone();`);
        const g = fe.place(recvE, pre, true);
        return { code: block(pre, `${g}.set(${kv}, ${v});`), ty: 'void' };
      }
      case 'patch': {
        nargs(2);
        const kv = ahead(a[0], key, fe.want(a[0], key));
        const lit = stripParens(a[1]);
        if (!ts.isObjectLiteralExpression(lit)) return fail(a[1], 'TSN152', 'patch takes an object literal with the fields to change');
        // The values, in source order, before anything is written: the closure of patch_with only assigns them.
        const writes: string[] = [];
        for (const p of lit.properties) {
          const [nm, value] = ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) ? [p.name.text, p.initializer] : ts.isShorthandPropertyAssignment(p) ? [p.name.text, p.name] : [undefined, undefined];
          if (nm === undefined || value === undefined) return fail(p, 'TSN152', 'patch takes `field: value` and `field` only');
          const fld = T.fields.find((x) => x.name === nm);
          if (!fld) return fail(p, 'TSN152', `${T.rec} has no field "${nm}"`);
          // An unproven element (`prices[i]`): JS would write undefined into a field that cannot hold it (TSN135).
          const read = stripParens(value);
          if (!isOpt(fld.ty) && ts.isElementAccessExpression(read) && isOpt(fe.ex(value, fld.ty).ty)) fe.noSubstitute(read);
          const v = ahead(value, fld.ty, fe.want(value, fld.ty));
          // A field of a literal type is not stored: its value is its type.
          if (fld.constVal === undefined) writes.push(`tsn_r.${ident(fld.name)} = ${v};`);
        }
        fe.preEvaluated.push(lit);
        const g = fe.place(recvE, pre, true);
        const f = writes.length ? `|tsn_r: &mut ${recRs(T)}| { ${writes.join(' ')} }` : `|_: &mut ${recRs(T)}| {}`;
        return { code: block(pre, `${g}.patch_with(&${kv}, ${f})`), ty: 'bool' };
      }
      case 'clear': {
        nargs(0);
        const g = fe.place(recvE, pre, true);
        return { code: block(pre, `${g}.clear();`), ty: 'void' };
      }
      case 'replaceAll': {
        nargs(1);
        const list: Ty = { list: T };
        const from = fe.recvType(a[0]);
        // Rows of this row type (`replaceAll(this.#t.rows().filter(p))`): read and copied into records before the table
        // is written, as the twin reads them before clearing; no borrow of the table is held across the write.
        const rows = isRowList(from) && recRs(from.list.row) === recRs(T);
        const v = ahead(a[0], list, rows ? `${fe.want(a[0], from)}.iter().map(|tsn_r| (**tsn_r).clone()).collect::<Vec<${recRs(T)}>>()` : owned(fe, a[0], list));
        const g = fe.place(recvE, pre, true);
        return { code: block(pre, `${g}.replace_all(${v}, |tsn_r: &${recRs(T)}| tsn_r.${ident(t.key)}.clone());`), ty: 'void' };
      }
      case 'rows': {
        nargs(0);
        const g = fe.place(recvE, pre, false);
        return { code: block(pre, `${g}.rows()`), ty: rowsOf(T) };
      }
      case 'pick': {
        nargs(1);
        // The keys: an array, or an Int32Array (also a view of one) for an i32 key.
        const at = fe.recvType(a[0]);
        let typed: string | undefined;
        if (key === 'i32' && isArr(at) && at.arr === 'i32') {
          if (fe.isSubarray(a[0])) {
            const r = fe.recv(a[0], false);
            pre.push(...r.pre);
            typed = `${sl(r)}.to_vec()`;
          } else typed = `(${fe.want(a[0], at)}).to_vec()`;
        }
        const ids = ahead(a[0], { list: key }, typed ?? owned(fe, a[0], { list: key }, true));
        const g = fe.place(recvE, pre, false);
        return { code: block(pre, `${g}.pick(${ids}.iter().cloned())`), ty: rowsOf(T) };
      }
    }
    return fail(n, 'TSN099', `${name} is not a method of a table: a table has set, patch, remove, clear, replaceAll, get, has, rows, pick and size`);
  } finally {
    fe.preEvaluated.length = before;
  }
}

/**
 * The value of `x` as a new `t` that the table keeps (set, replaceAll) or reads (pick): the twin copies what it is given,
 * so a record or an array that is not new is cloned, and a row is copied into its record.
 */
function owned(fe: FnEmitter, x: ts.Expression, t: Ty, borrowed = false): string {
  const code = fe.want(x, t);
  const e = stripParens(x);
  const fresh = ts.isObjectLiteralExpression(e) || ts.isArrayLiteralExpression(e) || ts.isCallExpression(e) || ts.isAsExpression(e) || isRow(fe.recvType(e));
  if (fresh || borrowed) return borrowed && !fresh ? `(${code}).to_vec()` : code;
  return isList(t) ? `(${code}).to_vec()` : `(${code}).clone()`;
}

// ---------------------------------------------------------------------------------------------- rows

/**
 * `r.f` on a Row: the field, read in place (a string is shared). Without `b` (the receiver already emitted), only a variable
 * that holds a row, which is not cloned to read one field; undefined if `n` is not a field of a row.
 */
export function rowField(fe: FnEmitter, n: ts.PropertyAccessExpression, b?: Ex): Ex | undefined {
  const x = stripParens(n.expression);
  let base: string;
  let t: Ty | undefined;
  if (b) {
    if (!isRow(b.ty)) return undefined;
    [base, t] = [`(${b.code})`, b.ty];
  } else {
    const local = ts.isIdentifier(x) ? fe.lookup(x.text) : undefined;
    const info = ts.isIdentifier(x) ? fe.info(x.text) : undefined;
    if (!isRow(local) || !info || info.cell || info.maybe) return undefined;
    [base, t] = [fe.varRs((x as ts.Identifier).text), local];
  }
  const f = t.row.fields.find((g) => g.name === n.name.text);
  if (!f) return fail(n.name, 'TSN013', `${t.row.rec} has no field "${n.name.text}"`);
  if (f.constVal !== undefined) return { code: rsLit(f.constVal), ty: f.ty };
  const shares = (u: Ty) => u === 'str' || (isOpt(u) && u.opt === 'str');
  return { code: `${base}.${ident(f.name)}${shares(f.ty) ? '.clone()' : ''}`, ty: f.ty };
}

/** A row where its plain record is expected (a copy: JavaScript gets a new, unfrozen object), or undefined. */
export function rowAsRecord(code: string, from: Ty, to: Ty): string | undefined {
  if (isRow(from) && isRec(to) && recRs(from.row) === recRs(to)) return `(*(${code})).clone()`;
  if (isRow(from) && isOpt(to) && !(to.u && to.n) && isRec(to.opt) && recRs(from.row) === recRs(to.opt)) return `Some((*(${code})).clone())`;
  if (isOpt(from) && isOpt(to) && from.u === to.u && from.n === to.n && isRow(from.opt) && isRec(to.opt) && recRs(from.opt.row) === recRs(to.opt)) {
    return from.u && from.n ? undefined : `(${code}).map(|tsn_r| (*tsn_r).clone())`;
  }
  return undefined;
}

/** `r as Coin`, `<Coin>r`, `r as Coin | undefined` on a row: its copy (store.ts allows it only as a member's result). */
export function rowAssertion(fe: FnEmitter, n: ts.Expression): Ex | undefined {
  if ((!ts.isAsExpression(n) && !ts.isTypeAssertionExpression(n)) || kindOf(n.expression) !== 'Row') return undefined;
  const r = fe.recvType(n.expression);
  if (!isRow(r) && !(isOpt(r) && isRow(r.opt))) return undefined;
  const to = tyOfAnnotation(n.type, fe.records);
  const inner = fe.ex(n.expression);
  if (tyName(to) === tyName(inner.ty)) return inner;
  const code = rowAsRecord(inner.code, inner.ty, to);
  return code === undefined ? fail(n, 'TSN154', `a row asserted to ${tyName(to)}: assert it to its record (${tyName(isRow(r) ? r.row : (r as { opt: RowTy }).opt.row)})`) : { code, ty: to };
}

/** filter, sort and slice of a Rows that is not a walk over the table: a new Rows; the receiver does not change. */
function rowsMethod(fe: FnEmitter, n: ts.CallExpression, recvE: ts.Expression, name: string, t: ListTy & { list: RowTy }, expected: Ty | undefined, statement: boolean): Ex {
  const rec = t.list.row;
  if (name !== 'sort') {
    const r = fe.listMethod(n, recvE, name, expected, statement);
    return { ...r, ty: rowsOf(rec) };
  }
  const a = n.arguments;
  if (a.length !== 1) fail(n, 'TSN013', `sort of Rows expects 1 argument (the comparator), got ${a.length}`);
  const r = fe.recvList(recvE);
  const id = fe.uid++;
  const o = `tsn_o${id}`;
  const c = fe.withFrozen(r.root, 'all', `the comparator of ${recvE.getText()}.sort`, () => fe.callback(a[0], cmpArgs(rec, a[0]), 'cmp', true));
  return { code: block([...r.pre, `let mut ${o}: ${rustTy(t)} = ${r.fresh ? r.base : `${r.base}.to_vec()`};`, sortCode(fe, o, rec, c, a[0])], o), ty: rowsOf(rec) };
}

/**
 * A comparator's arguments: the two rows (shared). A pure comparator only reads their fields: it receives the records
 * themselves (`&T`, as top-n's), so a comparison clones no row.
 */
function cmpArgs(rec: RecTy, cmp: ts.Expression): { code: string; ty: Ty; borrow?: boolean }[] {
  if (!pure(cmp, true)) return [{ code: 'tsn_a.clone()', ty: { row: rec } }, { code: 'tsn_b.clone()', ty: { row: rec } }];
  const arg = (v: string) => ({ code: isCopy(rec) ? `*&**${v}` : `&**${v}`, ty: rec as Ty, borrow: true });
  return [arg('tsn_a'), arg('tsn_b')];
}

/**
 * The stable merge sort of the list `o` of rows (`tsn_sort_list`, as the twin's `sort`); a comparator that throws, `_try`.
 * A key order (`keyOrder`): the keys of each row read once and sorted with their positions, so that comparing reads no
 * row; with a key that is not finite, the merge sort (`keyGuard`).
 */
function sortCode(fe: FnEmitter, o: string, rec: RecTy, c: Ex & { throws?: boolean }, cmp: ts.Expression): string {
  const R = `TsnRow<${recRs(rec)}>`;
  const merge = c.throws
    ? `${fe.prop(`tsn_sort_list_try(&mut ${o}, |tsn_a: &${R}, tsn_b: &${R}| -> Result<f64, TsnErr> { Ok(${c.code}) })`)};`
    : `tsn_sort_list(&mut ${o}, |tsn_a: &${R}, tsn_b: &${R}| -> f64 { ${c.code} });`;
  const keys = c.throws ? undefined : keyOrder(cmp, rec);
  if (!keys) return merge;
  const { tuple, finite } = keyGuard(keys, 'tsn_x');
  const p = `tsn_p${fe.uid++}`;
  const order = `${o}.iter().enumerate().map(|(tsn_i, tsn_r)| { let tsn_x: &${recRs(rec)} = &**tsn_r; if ${finite} { Some((${tuple}, tsn_i as u32)) } else { None } }).collect::<Option<Vec<_>>>().map(|tsn_ks| tsn_key_order(tsn_ks, ${keyCmp(keys)}))`;
  return `match ${order} { Some(${p}) => tsn_permute(&mut ${o}, &${p}), None => { ${merge} } }`;
}

// ---------------------------------------------------------------------------------------------- walks over the table

/** `this.#t.rows()[.filter(p)][.sort(cmp)[.slice(0, n)]]`, at least one method after rows(), or `this.#t.rows().slice(s, e)`. */
type Chain = { table: ts.Expression; filter?: ts.CallExpression; sort?: ts.CallExpression; slice?: ts.CallExpression };

function chainOf(fe: FnEmitter, n: ts.CallExpression): Chain | undefined {
  const calls: ts.CallExpression[] = [];
  let x: ts.Expression = n;
  for (;;) {
    x = stripParens(x);
    if (!ts.isCallExpression(x) || !ts.isPropertyAccessExpression(x.expression)) return undefined;
    calls.unshift(x);
    if (x.expression.name.text === 'rows') break;
    x = x.expression.expression;
  }
  const rows = calls[0];
  const table = (rows.expression as ts.PropertyAccessExpression).expression;
  if (rows.arguments.length !== 0 || calls.length < 2 || !isTable(fe.recvType(table)) || !collectionField(fe, table)) return undefined;
  const name = (c: ts.CallExpression | undefined) => (c ? (c.expression as ts.PropertyAccessExpression).name.text : undefined);
  const ch: Chain = { table };
  let i = 1;
  if (name(calls[i]) === 'filter') ch.filter = calls[i++];
  if (name(calls[i]) === 'sort') {
    ch.sort = calls[i++];
    if (name(calls[i]) === 'slice') ch.slice = calls[i++];
  } else if (i === 1 && name(calls[i]) === 'slice') ch.slice = calls[i++];
  if (i !== calls.length) return undefined;
  if (ch.filter && ch.filter.arguments.length !== 1) return undefined;
  if (ch.sort && ch.sort.arguments.length !== 1) return undefined;
  // After a sort, only slice(0, n) is a top-n; slice(n) and slice(s, e) are not fused.
  if (ch.sort && ch.slice && !(ch.slice.arguments.length === 2 && zero(ch.slice.arguments[0]))) return undefined;
  // rows().slice(s?, e?) alone: the rows of that window, with arguments that cannot write anything.
  if (!ch.sort && ch.slice && (ch.slice.arguments.length > 2 || !ch.slice.arguments.every((a) => pure(a)))) return undefined;
  return ch;
}

const zero = (e: ts.Expression) => {
  const x = stripParens(e);
  return ts.isNumericLiteral(x) && Number(x.text) === 0;
};

/** The walk of a chain over the table; undefined if a callback (or `n` of slice) can write the table: the snapshot then. */
function fused(fe: FnEmitter, n: ts.CallExpression, ch: Chain): Ex | undefined {
  if (writesField(fe, ch.table, n)) return undefined;
  useTable();
  const rec = (fe.recvType(ch.table) as TableTy).table;
  const T = recRs(rec);
  const R = `TsnRow<${T}>`;
  const id = fe.uid++;
  const [o, k, w, nv] = [`tsn_o${id}`, `tsn_k${id}`, `tsn_w${id}`, `tsn_n${id}`];
  const pre: string[] = [];
  // The table is borrowed while the whole chain runs (TSN065 checks it: reads only).
  const g = fe.placeIn(ch.table, pre, false, n);
  if (ch.slice && !ch.sort) {
    // rows().slice(s, e): only the rows of the window are read, not a snapshot of all of them.
    const [s, e] = ch.slice.arguments;
    const [sv, ev] = [`tsn_s${id}`, `tsn_e${id}`];
    pre.push(`let ${sv}: i32 = ${s ? fe.want(s, 'i32') : '0_i32'};`, `let ${ev}: i32 = ${e ? fe.want(e, 'i32') : 'i32::MAX'};`);
    return { code: block(pre, `${g}.rows_in(tsn_range(${g}.size() as usize, ${sv}, ${ev}))`), ty: rowsOf(rec) };
  }
  const pfn = ch.filter?.arguments[0];
  const cfn = ch.sort?.arguments[0];
  const keys = cfn ? keyOrder(cfn, rec) : undefined;
  const top = ch.slice && keys && (!pfn || pure(pfn, true)) && pure(ch.slice.arguments[1]);
  // The stable top-n over keys: the callbacks receive the records (`&T`), in closures that cannot fail. A pure callback
  // whose Rust can still fail (not expected) takes the full sort below instead, as the twin does.
  const arg = (v: string) => ({ code: isCopy(rec) ? `*${v}` : v, ty: rec as Ty, borrow: true });
  const p = top && pfn ? fe.callback(pfn, [arg('tsn_x'), { code: `(${k} as i32)`, ty: 'i32' }], 'bool', true) : undefined;
  const c = top ? fe.callback(cfn!, [arg('tsn_a'), arg('tsn_b')], 'cmp', true) : undefined;
  if (c && !p?.throws && !c.throws) {
    pre.push(`let ${nv}: i32 = ${fe.want(ch.slice!.arguments[1], 'i32')};`);
    // The rows by reference, with their keys: top-n clones only those it keeps.
    const { tuple, finite } = keyGuard(keys!, 'tsn_x');
    const keyed = `{ let tsn_x: &${T} = &**tsn_r; if ${finite} { Some((${tuple}, tsn_r)) } else { None } }`;
    const [iter, kiter] = p
      ? [
          `${g}.iter().enumerate().filter_map(|(${k}, tsn_r)| { let tsn_x: &${T} = &**tsn_r; if ${p.code} { Some(tsn_r) } else { None } })`,
          `${g}.iter().enumerate().filter_map(|(${k}, tsn_r)| { let tsn_x: &${T} = &**tsn_r; if ${p.code} { Some(${keyed}) } else { None } })`,
        ]
      : [`${g}.iter()`, `${g}.iter().map(|tsn_r| ${keyed})`];
    const cmp = (a: string, b: string, ty: string) => `|${a}: &${ty}, ${b}: &${ty}|`;
    // A negative n counts from the end of the whole sorted list (JavaScript's slice), and a key that is not finite
    // needs the comparator itself (`keyGuard`): the merge sort, then the cut (the callbacks are pure, so running them
    // again is not observable).
    const all = `{ let mut ${o}: Vec<${R}> = ${iter}.cloned().collect(); tsn_sort_list(&mut ${o}, ${cmp('tsn_p', 'tsn_q', R)} -> f64 { let tsn_a: &${T} = &**tsn_p; let tsn_b: &${T} = &**tsn_q; ${c.code} }); let tsn_e = tsn_range(${o}.len(), 0_i32, ${nv}).end; ${o}.truncate(tsn_e); ${o} }`;
    const sel = `if ${nv} >= 0 { tsn_top_keys(${kiter}, ${nv} as usize, ${keyCmp(keys!)}) } else { None }`;
    return { code: block(pre, `match ${sel} { Some(tsn_v) => tsn_v, None => ${all} }`), ty: rowsOf(rec) };
  }
  // In the twin's order: the filter over every row, then the full sort, then the slice.
  const lines = [...pre, `let mut ${o}: Vec<${R}> = Vec::new();`];
  if (pfn) {
    const p = fe.callback(pfn, [{ code: `${w}.clone()`, ty: { row: rec } }, { code: `(${k} as i32)`, ty: 'i32' }], 'bool');
    lines.push(`let mut ${k}: usize = 0;`, `for ${w} in ${g}.iter() { if ${p.code} { ${o}.push(${w}.clone()); } ${k} += 1; }`);
  } else lines.push(`${o}.extend(${g}.iter().cloned());`);
  if (cfn) lines.push(sortCode(fe, o, rec, fe.callback(cfn, cmpArgs(rec, cfn), 'cmp', true), cfn));
  if (ch.slice) lines.push(`let ${nv}: i32 = ${fe.want(ch.slice.arguments[1], 'i32')};`, `let tsn_e = tsn_range(${o}.len(), 0_i32, ${nv}).end;`, `${o}.truncate(tsn_e);`);
  return { code: block(lines, o), ty: rowsOf(rec) };
}

/**
 * `for (const r of this.#t.rows())` (also `for (const { price } of …)`): a walk over the table while its body runs, if the body cannot write the table
 * (also through a call); false otherwise (the caller iterates the snapshot of rows(), like the twin).
 */
export function forOfTable(fe: FnEmitter, n: ts.ForOfStatement, label: string, source: ts.Expression, name: string, isConst: boolean, body: () => void): boolean {
  const x = stripParens(source);
  if (!ts.isCallExpression(x) || !ts.isPropertyAccessExpression(x.expression) || x.expression.name.text !== 'rows' || x.arguments.length !== 0) return false;
  const table = x.expression.expression;
  const t = fe.recvType(table);
  if (!isTable(t) || !collectionField(fe, table) || writesField(fe, table, n.statement) || writesField(fe, table, n.initializer)) return false;
  useTable();
  const id = fe.uid++;
  const it = `tsn_it${id}`;
  fe.line('{');
  fe.depth++;
  const pre: string[] = [];
  const g = fe.placeIn(table, pre, false, n);
  pre.forEach((l) => fe.line(l));
  fe.line(`let mut ${it} = ${g}.iter();`);
  fe.line(`${label}: loop {`);
  fe.scoped(() => {
    fe.line(`let ${isConst ? '' : 'mut '}${ident(name)}: TsnRow<${recRs(t.table)}> = match ${it}.next() { Some(tsn_x) => tsn_x.clone(), None => break ${label} };`);
    fe.declare(name, { row: t.table });
    // `for (const { price } of this.#t.rows())`: the hidden name of the row, destructured on each step.
    const p = fe.forOfPatterns.get(n);
    if (p) fe.destructure(p.pat, ident(p.name), { row: t.table }, !isConst);
    body();
  });
  fe.line('}');
  fe.depth--;
  fe.line('}');
  return true;
}

/**
 * A callback (or the `n` of slice) that cannot throw and has no visible effects, by its syntax: an arrow function whose
 * body is an expression (or `{ return e; }`) of literals, names, fields (of its parameters, of rows, of `this`), arithmetic,
 * comparisons, logic, `?:` and Math functions. Its parameters are only read through their fields. Anything else (a call,
 * an element, `!`, a string concatenation that may exceed the length limit…) is not pure.
 */
export function pure(e: ts.Expression, callback = false): boolean {
  const ch = checker();
  if (!ch) return false;
  const x = stripParens(e);
  if (ts.isArrowFunction(x) || ts.isFunctionExpression(x)) {
    if (x.asteriskToken || x.modifiers?.length || x.typeParameters) return false;
    const params = new Set<string>();
    for (const p of x.parameters) {
      if (!ts.isIdentifier(p.name) || p.type || p.initializer || p.dotDotDotToken || p.questionToken) return false;
      params.add(p.name.text);
    }
    let body: ts.Expression | undefined;
    if (ts.isBlock(x.body)) {
      const s = x.body.statements;
      body = s.length === 1 && ts.isReturnStatement(s[0]) ? s[0].expression : undefined;
    } else body = x.body;
    return body !== undefined && pureExpr(body, params, ch);
  }
  return !callback && pureExpr(x, new Set(), ch);
}

/** A term of a key order: a field, its type, and whether it sorts descending (`b.f - a.f`). */
export type KeyTerm = { field: string; ty: 'i32' | 'f64' | 'str'; desc: boolean };

/**
 * A comparator that is a key order, by its syntax: its terms, or undefined. `(a, b) => a.f - b.f` (or `b.f - a.f`) on
 * a number field, `a.f < b.f ? -1 : a.f > b.f ? 1 : 0` (either way round, or with `b` first) on a string field, and `||`
 * chains of them. Its parameters are unannotated and its body one expression. For keys that are not NaN nor infinite,
 * such a comparator is the lexicographic order of the keys: a number difference has the sign of the comparison of its
 * operands (exact for i32, which the emitted code subtracts as f64; never 0 for two different finite f64, and -0 - 0 is
 * a 0), and `||` goes on to the next term exactly when they are equal. Top-n then gives the prefix of the full sort,
 * and the keys sorted with their positions give the stable merge sort's order. Not for other keys: see `keyGuard`.
 */
export function keyOrder(e: ts.Expression, rec: RecTy): KeyTerm[] | undefined {
  const x = stripParens(e);
  if (!ts.isArrowFunction(x) || x.parameters.length !== 2 || x.typeParameters) return undefined;
  const [a, b] = x.parameters.map((p) => (ts.isIdentifier(p.name) && !p.type && !p.initializer && !p.dotDotDotToken && !p.questionToken ? p.name.text : undefined));
  if (!a || !b || a === b) return undefined;
  const body = ts.isBlock(x.body) ? (x.body.statements.length === 1 && ts.isReturnStatement(x.body.statements[0]) ? x.body.statements[0].expression : undefined) : x.body;
  if (!body) return undefined;
  // `p.f` with `p` a parameter: [parameter, field type].
  const field = (y: ts.Expression): [string, Ty, string] | undefined => {
    const z = stripParens(y);
    if (!ts.isPropertyAccessExpression(z) || !ts.isIdentifier(z.expression) || (z.expression.text !== a && z.expression.text !== b)) return undefined;
    const f = rec.fields.find((g) => g.name === z.name.text);
    return f && f.constVal === undefined ? [z.expression.text, f.ty, f.name] : undefined;
  };
  // Both sides read the same field, one of each parameter.
  const pair = (l: ts.Expression, r: ts.Expression) => {
    const [p, q] = [field(l), field(r)];
    return p && q && p[0] !== q[0] && p[2] === q[2] ? p[1] : undefined;
  };
  const sign = (y: ts.Expression): number => {
    const z = stripParens(y);
    if (ts.isNumericLiteral(z)) return Math.sign(Number(z.text));
    if (ts.isPrefixUnaryExpression(z) && z.operator === K.MinusToken && ts.isNumericLiteral(z.operand)) return -Math.sign(Number(z.operand.text));
    return NaN;
  };
  // Whether the first operand of a pair reads parameter `b`: the term then sorts descending.
  const desc = (l: ts.Expression) => field(l)![0] === b;
  const term = (y: ts.Expression): KeyTerm | undefined => {
    const z = stripParens(y);
    if (ts.isBinaryExpression(z) && z.operatorToken.kind === K.MinusToken) {
      const t = pair(z.left, z.right);
      return t === 'i32' || t === 'f64' ? { field: field(z.left)![2], ty: t, desc: desc(z.left) } : undefined;
    }
    // `X < Y ? -1 : X > Y ? 1 : 0` (or with > first) on a string field: no NaN, a total order.
    if (ts.isConditionalExpression(z) && ts.isBinaryExpression(z.condition) && ts.isConditionalExpression(stripParens(z.whenFalse))) {
      const inner = stripParens(z.whenFalse) as ts.ConditionalExpression;
      const c1 = z.condition;
      const c2 = stripParens(inner.condition);
      if (!ts.isBinaryExpression(c2) || pair(c1.left, c1.right) !== 'str' || sign(inner.whenFalse) !== 0) return undefined;
      const lt = (c: ts.BinaryExpression) => c.operatorToken.kind === K.LessThanToken;
      const gt = (c: ts.BinaryExpression) => c.operatorToken.kind === K.GreaterThanToken;
      const same = c1.left.getText() === c2.left.getText() && c1.right.getText() === c2.right.getText();
      const ok = same && ((lt(c1) && gt(c2) && sign(z.whenTrue) < 0 && sign(inner.whenTrue) > 0) || (gt(c1) && lt(c2) && sign(z.whenTrue) > 0 && sign(inner.whenTrue) < 0));
      return ok ? { field: field(c1.left)![2], ty: 'str', desc: desc(c1.left) } : undefined;
    }
    return undefined;
  };
  const terms: ts.Expression[] = [];
  const split = (y: ts.Expression) => {
    const z = stripParens(y);
    if (ts.isBinaryExpression(z) && z.operatorToken.kind === K.BarBarToken) {
      split(z.left);
      split(z.right);
    } else terms.push(z);
  };
  split(body);
  const keys = terms.map(term);
  return keys.every((k) => k !== undefined) ? (keys as KeyTerm[]) : undefined;
}

/**
 * The keys of the row `x` (a `&T`) for a key order, as a tuple (text borrowed, not cloned), and the condition under
 * which they stand for the comparator. A NaN key makes the comparator inconsistent (NaN - y is NaN, which the merge
 * sort reads as a tie and `||` as falsy, so a NaN row ties with everything without the others tying among
 * themselves): its result then depends on the order in which the merge sort asks, and only the merge sort itself gives
 * the twin's. Two equal infinities give a NaN difference too (Infinity - Infinity). So with a key that is not finite
 * the caller falls back to the merge sort with the real comparator; finite keys never give NaN.
 */
function keyGuard(keys: KeyTerm[], x: string): { tuple: string; finite: string } {
  const read = (k: KeyTerm) => (k.ty === 'str' ? `&*${x}.${ident(k.field)}` : `${x}.${ident(k.field)}`);
  const f64s = keys.filter((k) => k.ty === 'f64').map((k) => `${x}.${ident(k.field)}.is_finite()`);
  return { tuple: `(${keys.map(read).join(', ')},)`, finite: f64s.length ? f64s.join(' && ') : 'true' };
}

/** The order of two key tuples of `keyGuard` (keys known to be finite): the lexicographic order of the terms. */
function keyCmp(keys: KeyTerm[]): string {
  const one = (k: KeyTerm, i: number) => {
    const [p, q] = k.desc ? ['tsn_y', 'tsn_x'] : ['tsn_x', 'tsn_y'];
    return k.ty === 'f64' ? `${p}.${i}.partial_cmp(&${q}.${i}).unwrap_or(::std::cmp::Ordering::Equal)` : `${p}.${i}.cmp(&${q}.${i})`;
  };
  return `|tsn_x, tsn_y| ${keys.map(one).reduce((acc, t) => `${acc}.then_with(|| ${t})`)}`;
}

const PURE_BINARY = new Set([
  K.PlusToken, K.MinusToken, K.AsteriskToken, K.SlashToken, K.PercentToken, K.LessThanToken, K.GreaterThanToken, K.LessThanEqualsToken, K.GreaterThanEqualsToken,
  K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken,
  K.AmpersandToken, K.BarToken, K.CaretToken, K.LessThanLessThanToken, K.GreaterThanGreaterThanToken, K.GreaterThanGreaterThanGreaterThanToken,
]);

function pureExpr(e: ts.Expression, params: Set<string>, ch: ts.TypeChecker): boolean {
  const x = stripParens(e);
  const sub = (y: ts.Expression) => pureExpr(y, params, ch);
  if (ts.isNumericLiteral(x) || ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x) || x.kind === K.TrueKeyword || x.kind === K.FalseKeyword || x.kind === K.NullKeyword) return true;
  if (ts.isIdentifier(x)) return !params.has(x.text);
  if (ts.isConditionalExpression(x)) return sub(x.condition) && sub(x.whenTrue) && sub(x.whenFalse);
  if (ts.isPrefixUnaryExpression(x)) return [K.ExclamationToken, K.MinusToken, K.PlusToken, K.TildeToken].includes(x.operator) && sub(x.operand);
  if (ts.isBinaryExpression(x)) {
    if (!PURE_BINARY.has(x.operatorToken.kind)) return false;
    // A string concatenation can exceed the length limit (a RangeError).
    if (x.operatorToken.kind === K.PlusToken && ch.getTypeAtLocation(x).flags & ts.TypeFlags.StringLike) return false;
    return sub(x.left) && sub(x.right);
  }
  if (ts.isPropertyAccessExpression(x)) {
    if (x.questionDotToken) return false;
    const recv = stripParens(x.expression);
    // A field of a parameter, of `this`, or of another value; never an accessor or a method (a call).
    const d = ch.getSymbolAtLocation(x.name)?.valueDeclaration;
    if (!d || !(ts.isPropertyDeclaration(d) || ts.isPropertySignature(d) || ts.isPropertyAssignment(d) || ts.isShorthandPropertyAssignment(d))) {
      // `length` of a string or an array, and the fields of a mapped type (Row<T>) have no plain declaration.
      const own = ch.getSymbolAtLocation(x.name);
      if (!own || own.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Accessor | ts.SymbolFlags.Function)) return false;
    }
    if (ts.isIdentifier(recv) && params.has(recv.text)) return true;
    if (recv.kind === K.ThisKeyword) return true;
    return sub(recv);
  }
  if (ts.isCallExpression(x)) {
    const f = stripParens(x.expression);
    // A function of Math (not random, which changes the generator's state).
    return ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === 'Math' && f.name.text !== 'random' && x.arguments.every((y) => !ts.isSpreadElement(y) && sub(y));
  }
  return false;
}

// ---------------------------------------------------------------------------------------------- the boundary

/**
 * The plain type of a result that holds rows (a Row, an optional Row, Rows): its record, or an array of them, which is
 * what JavaScript sees of it. undefined for any other type.
 */
export function plainRet(t: Ty): Ty | undefined {
  if (isRow(t)) return t.row;
  if (isOpt(t) && isRow(t.opt)) return { ...t, opt: t.opt.row };
  if (isRowList(t)) return { list: t.list.row };
  return undefined;
}

/**
 * An export whose result holds rows, with its plain result type and the original in `rowRet`: ffi.ts encodes the
 * original, rows with their versions (XTR_ROW, XTR_ROWS), and the bridge builds frozen objects that it reuses.
 */
export function plainExport<E extends { ret: Ty; rowRet?: Ty }>(e: E): E {
  const p = plainRet(e.ret);
  return p ? { ...e, ret: p, rowRet: e.ret } : e;
}
