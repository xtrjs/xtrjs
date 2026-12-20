// FFI layer (`extern "C"`), C header and JSI bridge for calling the generated Rust from Hermes.
// Memory layout and ownership: see the comment at the top of the generated runtime (RS_RUNTIME) below.
import type { Diagnostic } from './diagnostics.ts';
import { ident, type ExportedFn } from './emit.ts';
import { DATE_FFI_RUST, ENGINE_RUST, dateNoCross, usesDates } from './dates-ffi.ts';
import { ABI_ARRAY, ARRAY_NAME, shared, ELEM_BYTES, ELEM_RUST, ELEMS, type Elem, isArr, isCls, isCopy, isFlatRec, isList, isLitTy, isMap, isObj, isOpt, isRec, isRow, isSet, isTup, isUni, byRef, recRs, type RecTy, type Ty, tyName } from './types.ts';
import { rsLit, withoutLiterals, boundaryFieldType } from './unions.ts';
import { isRowList } from './table-emit.ts';
import { PERSIST_FFI } from './persist-runtime.ts';

/** FFI runtime symbols that already exist with the `xtr_` prefix: an export with that name would clash. */
/** Suffix of each element type in the C layer's names (XtrF64Array, xtr_free_f64…). */
const SUFFIX: Record<Elem, string> = { f64: 'f64', i32: 'i32', f32: 'f32', i8: 'i8', i16: 'i16', u8: 'u8', u8c: 'u8c', u16: 'u16', u32: 'u32' };
const RESERVED = new Set([...ELEMS.map((e) => `free_${SUFFIX[e]}`), 'free_string', 'free_error', 'free_array', 'install', 'registry', 'handles_live', 'nodes_live', 'strings_read']);
const C_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CPP_KW = new Set(
  ('alignas alignof and asm auto bool break case catch char class const constexpr continue default delete do double ' +
    'else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept ' +
    'not nullptr operator or private protected public register restrict return short signed sizeof static struct ' +
    'switch template this throw true try typedef typeid typename union unsigned using virtual void volatile while ' +
    'err rt args count').split(' '),
);

/** Checks that each export can be exposed through C and through JSI. */
export function checkFfi(exports: ExportedFn[]): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const seen = new Map<string, ExportedFn>();
  for (const f of exports) {
    if (!C_IDENT.test(f.name)) {
      diags.push({ ...f.loc, code: 'TSN040', message: `"${f.name}" cannot be exported through the FFI: the name must be ASCII (letters, digits and _) to form the C symbol xtr_${f.name}` });
      continue;
    }
    if (RESERVED.has(f.name)) {
      diags.push({ ...f.loc, code: 'TSN041', message: `"${f.name}" clashes with the FFI runtime symbol xtr_${f.name}: rename the function` });
      continue;
    }
    const other = seen.get(f.name);
    const persist = other && [f, other].find((x) => x.cls?.typ === 'persist');
    if (other && persist) {
      // A member of an exported store named like its native save and load (persist-emit.ts).
      const member = persist === f ? other : f;
      diags.push({ ...member.loc, code: 'TSN042', message: `"${f.name}" is reserved for the native save and load of the store ${persist.cls!.name}: rename its member ${f.name.slice(persist.cls!.name.length + 2)}` });
      continue;
    }
    if (other) {
      diags.push({ ...f.loc, code: 'TSN042', message: `"${f.name}" is already exported in ${other.loc.file}:${other.loc.line}: exports share the namespace of C and of global.__xtr` });
      continue;
    }
    seen.set(f.name, f);
    for (const t of [...f.params, f.ret]) {
      const wrong = recsOf([t]).find((r) => [r.rec, ...r.fields.map((x) => x.name)].some((n) => !C_IDENT.test(n)));
      if (wrong) {
        const bad = [wrong.rec, ...wrong.fields.map((x) => x.name)].filter((n) => !C_IDENT.test(n));
        diags.push({ ...f.loc, code: 'TSN040', message: `"${f.name}" uses the record ${wrong.rec}, which cannot cross the FFI: its name and its field names must be ASCII (letters, digits and _); not ${bad.map((n) => `"${n}"`).join(', ')}` });
        break;
      }
      if (!ffiTy(t, true)) {
        diags.push({ ...f.loc, code: 'TSN043', message: `"${f.name}" uses a type that cannot cross the FFI boundary; only i32, f64, boolean, string, Date, typed arrays, records, Array<T>, Map<K, V> and Set<T> of them (and T | undefined, T | null of them) can` });
        break;
      }
    }
    const date = dateNoCross(f);
    if (date) diags.push({ ...f.loc, code: 'TSN072', message: date });
  }
  return diags;
}

function ffiTy(t: Ty, top = false): boolean {
  if (t === 'i32' || t === 'f64' || t === 'bool' || t === 'str' || t === 'date') return true;
  if (t === 'void') return top;
  // A standalone instance of an exported class (state.ts already checked where it can go): a handle (XTR_HANDLE).
  if (isCls(t)) return top;
  // A writable typed array only as a parameter (it is written in the caller's memory); inside another value it is copied.
  if (isArr(t)) return top || !t.mut;
  if (isRec(t)) return t.fields.every((f) => ffiTy(f.ty));
  if (isList(t)) return ffiTy(t.list);
  if (isMap(t)) return ffiTy(t.map) && ffiTy(t.val);
  if (isSet(t)) return ffiTy(t.set);
  if (isOpt(t)) return ffiTy(t.opt);
  if (isTup(t)) return t.tup.every((x) => ffiTy(x));
  if (isUni(t)) return t.vars.every((x) => ffiTy(x));
  if (isLitTy(t)) return true;
  return false;
}

/** The records of some types, including those nested in others (fields, elements), without repeats. */
function recsOf(ts_: Ty[], m = new Map<string, RecTy>()): RecTy[] {
  for (const t of ts_) {
    if (isRec(t)) {
      if (m.has(recRs(t))) continue;
      m.set(recRs(t), t);
      recsOf(t.fields.map((f) => f.ty), m);
    } else if (isRow(t)) recsOf([t.row], m);
    else if (isList(t)) recsOf([t.list], m);
    else if (isMap(t)) recsOf([t.map, t.val], m);
    else if (isSet(t)) recsOf([t.set], m);
    else if (isOpt(t)) recsOf([t.opt], m);
    else if (isTup(t)) recsOf(t.tup, m);
    else if (isUni(t)) recsOf(t.vars, m);
  }
  return [...m.values()];
}

/**
 * An export with some Array<T>, Map, Set or record with non-scalar fields, or with a parameter that changes and the
 * bridge writes back (`byRef`, a flat record too): it is only called through the registry (values are copied into
 * nested XtrValues); it has no direct C symbol xtr_<name> and no prototype in xtr.h.
 */
export function isComplex(f: ExportedFn): boolean {
  return f.rowRet !== undefined || [...f.params, f.ret].some((t) => t === 'date' || isCls(t) || isList(t) || isMap(t) || isSet(t) || isOpt(t) || (isRec(t) && !isFlatRec(t)) || byRef(t) || isTup(t) || isUni(t) || isLitTy(t));
}

const C_SCALAR: Record<string, string> = { i32: 'int32_t', f64: 'double', bool: 'bool', void: 'void', str: 'XtrString' };
const RS_ARRAY = Object.fromEntries(ELEMS.map((e) => [e, `Xtr${e === 'u8c' ? 'U8Clamped' : SUFFIX[e].toUpperCase()}Array`])) as Record<Elem, string>;
const C_ELEM: Record<Elem, string> = { f64: 'double', i32: 'int32_t', f32: 'float', i8: 'int8_t', i16: 'int16_t', u8: 'uint8_t', u8c: 'uint8_t', u16: 'uint16_t', u32: 'uint32_t' };

/** A record in C: `xtr_<Name>` (clashing with nothing in C) and the fields with their names, plus a trailing `_` if a keyword. */
const cRec = (r: RecTy) => `xtr_${recRs(r)}`;
const cField = (n: string) => (CPP_KW.has(n) ? `${n}_` : n);

/** The records the exports use, without repeats, in order of appearance. */
function recordsOf(exports: ExportedFn[]): RecTy[] {
  return recsOf(exports.flatMap((f) => [...f.params, retOf(f)]));
}

/**
 * The type with which the result crosses: a result that holds rows (Row, Row | undefined, Rows) crosses as rows
 * (XTR_ROW, XTR_ROWS), each with its version, so that the bridge can give the same frozen object while the row does
 * not change; `ret` is then the plain type (table-emit.ts, plainExport).
 */
const retOf = (f: ExportedFn): Ty => f.rowRet ?? f.ret;

/** Parameter names in C: the TS ones if they are valid and do not clash; otherwise a0, a1… */
function cNames(f: ExportedFn): string[] {
  const base = f.paramNames.map((n, i) => (C_IDENT.test(n) && !CPP_KW.has(n) ? n : `a${i}`));
  const flattened = f.params.flatMap((t, i) => (isArr(t) || t === 'str' ? [`${base[i]}_ptr`, `${base[i]}_len`] : [base[i]]));
  return new Set(flattened).size === flattened.length ? base : f.params.map((_, i) => `a${i}`);
}

function cRet(t: Ty): string {
  return isArr(t) ? RS_ARRAY[t.arr] : isRec(t) ? cRec(t) : C_SCALAR[t as string];
}

function cProto(f: ExportedFn): string {
  const names = cNames(f);
  const ps = f.params.flatMap((t, i) =>
    isArr(t)
      ? [`${t.mut ? '' : 'const '}${C_ELEM[t.arr]} *${names[i]}_ptr`, `size_t ${names[i]}_len`]
      : t === 'str' ? [`const uint16_t *${names[i]}_ptr`, `size_t ${names[i]}_len`] : [`${cRet(t)} ${names[i]}`],
  );
  return `${cRet(f.ret)} xtr_${f.name}(${[...ps, 'XtrError *err'].join(', ')})`;
}

function tsTy(t: Ty): string {
  return isArr(t) ? ARRAY_NAME[t.arr] : isRec(t) ? t.rec : t === 'bool' ? 'boolean' : t === 'str' ? 'string' : typeof t === 'object' || t === 'date' ? tyName(t) : t;
}

function signature(f: ExportedFn): string {
  const p = (t: Ty, i: number) => `${f.paramNames[i]}: ${tsTy(t)}${isArr(t) && t.mut ? ' (written in place)' : byRef(t) ? ' (changed, written back)' : ''}`;
  return `${f.async ? 'async ' : ''}${f.name}(${f.params.map(p).join(', ')}): ${f.async ? `Promise<${tsTy(retOf(f))}>` : tsTy(retOf(f))}`;
}

// ---------------------------------------------------------------- Rust

const RS_RUNTIME = `// FFI layer generated by xtr --jsi. Do not edit by hand.
// Memory: array inputs belong to the caller and are read without copying; returned arrays belong to Rust
// (a leaked Box<[T]>) and are freed with xtr_free_f64, xtr_free_i32… (one per element type). A panic does not cross the boundary:
// it is caught and returned in XtrError (code = 1, message = panic text, free with xtr_free_error). A JS error
// thrown by the code (throw new RangeError("…")) comes back with its class's code (2 Error … 8 URIError) and its message
// (NULL if it was created without a message), so the bridge throws an error of the same class in JS; an uncaught
// exception from the runtime's console, with XTR_HOST_THROW(n, class) (cpp/xtr_abi.h), so the bridge rethrows it.
#![allow(clippy::missing_safety_doc)]

use std::ffi::{c_char, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr::null_mut;

${ELEMS.map((e) => `#[repr(C)]\npub struct ${RS_ARRAY[e]} {\n    pub ptr: *mut ${ELEM_RUST[e]},\n    pub len: usize,\n}\n\n`).join('')}/// A string (UTF-16, as in JS): as an argument, the caller's memory; as a result, Rust's (xtr_free_string).
#[repr(C)]
pub struct XtrString {
    pub ptr: *mut u16,
    pub len: usize,
}

/// message: UTF-8 (for C and panics; in a JS error lone surrogates come out as U+FFFD). message16: the
/// exact message of a JS error in UTF-16 (ABI 7), NULL if it has none; freed with xtr_free_string. stack: the XTR
/// frames of a JS error (ABI 8, docs/crash-reporting.md), lines \`    at f (file:line:column)\` in UTF-8, NULL
/// with no frames; freed with xtr_free_error.
#[repr(C)]
pub struct XtrError {
    pub code: i32,
    pub message: *mut c_char,
    pub message16: *mut u16,
    pub message16_len: usize,
    pub stack: *mut c_char,
}

pub const XTR_OK: i32 = 0;
pub const XTR_PANIC: i32 = 1;
// XTR_ERROR (2) … XTR_OTHER_VALUE (9): the discriminants of crate::TsnErrKind (TsnErr::code adds the host's n).

/// Read-only view over the caller's memory. Called inside catch_unwind: a null pointer
/// with length > 0 or a misaligned one is a panic (which comes back as an error), not undefined behaviour.
unsafe fn xtr_slice<'a, T>(ptr: *const T, len: usize) -> &'a [T] {
    if len == 0 {
        return &[];
    }
    if ptr.is_null() {
        panic!("null pointer with length {}", len);
    }
    if (ptr as usize) % std::mem::align_of::<T>() != 0 {
        panic!("misaligned pointer for {}", std::any::type_name::<T>());
    }
    std::slice::from_raw_parts(ptr, len)
}

/// Writable view over the caller's memory (a parameter the function writes in place).
unsafe fn xtr_slice_mut<'a, T>(ptr: *mut T, len: usize) -> &'a mut [T] {
    if len == 0 {
        return &mut [];
    }
    if ptr.is_null() {
        panic!("null pointer with length {}", len);
    }
    if (ptr as usize) % std::mem::align_of::<T>() != 0 {
        panic!("misaligned pointer for {}", std::any::type_name::<T>());
    }
    std::slice::from_raw_parts_mut(ptr, len)
}

/// A writable array cannot share memory with another array argument: in Rust it would be undefined
/// behaviour (in JS, the same array). The JSI bridge already checks it; this protects C callers.
fn xtr_no_alias(w: &str, wp: usize, wbytes: usize, o: &str, op: usize, obytes: usize) {
    if wbytes > 0 && obytes > 0 && wp < op + obytes && op < wp + wbytes {
        panic!("\\"{}\\" is written in place and shares memory with \\"{}\\": pass different arrays", w, o);
    }
}

${ELEMS.map(
  (e) => `fn xtr_out_${SUFFIX[e]}(v: Vec<${ELEM_RUST[e]}>) -> ${RS_ARRAY[e]} {
    let b = v.into_boxed_slice();
    let len = b.len();
    ${RS_ARRAY[e]} { ptr: Box::into_raw(b) as *mut ${ELEM_RUST[e]}, len }
}

#[no_mangle]
pub unsafe extern "C" fn xtr_free_${SUFFIX[e]}(a: ${RS_ARRAY[e]}) {
    if !a.ptr.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(a.ptr, a.len)));
    }
}

`,
).join('')}fn xtr_out_string(s: crate::TsnStr) -> XtrString {
    let b = s.into_vec().into_boxed_slice();
    let len = b.len();
    XtrString { ptr: Box::into_raw(b) as *mut u16, len }
}

#[no_mangle]
pub unsafe extern "C" fn xtr_free_string(s: XtrString) {
    if !s.ptr.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(s.ptr, s.len)));
    }
}

#[no_mangle]
pub unsafe extern "C" fn xtr_free_error(message: *mut c_char) {
    if !message.is_null() {
        drop(CString::from_raw(message));
    }
}

/// Runs f catching a panic. On panic it returns \`empty\` and leaves the message in *err.
/// The cycle mark (classes): when the call ends, the instances created in it that are still alive can only
/// be in a cycle (none leaves the call), and they are emptied so that Rc frees them.
unsafe fn xtr_run<R>(err: *mut XtrError, empty: R, f: impl FnOnce() -> R) -> R {
    match catch_unwind(AssertUnwindSafe(move || { let _tsn_m = crate::tsn_cycles_mark(); f() })) {
        Ok(v) => {
            if !err.is_null() {
                *err = XtrError { code: XTR_OK, message: null_mut(), message16: null_mut(), message16_len: 0, stack: null_mut() };
            }
            v
        }
        Err(p) => {
            // A string length-limit error that propagated without a Result (TsnLimit): the JS error, not a panic.
            let p = match p.downcast::<crate::TsnLimit>() {
                Ok(l) => {
                    xtr_error_js(err, l.0);
                    return empty;
                }
                Err(p) => p,
            };
            // The stack RangeError of a recursive function called as a function value (recursion.ts): the JS error.
            if p.is::<crate::TsnStackPanic>() {
                let _ = catch_unwind(AssertUnwindSafe(move || drop(p)));
                xtr_error_js(err, crate::tsn_err_stack());
                return empty;
            }
            let msg = if let Some(s) = p.downcast_ref::<&str>() {
                s.to_string()
            } else if let Some(s) = p.downcast_ref::<String>() {
                s.clone()
            } else {
                "panic without a message".to_string()
            };
            // The payload is dropped here, inside a catch_unwind in case its destructor panics.
            let _ = catch_unwind(AssertUnwindSafe(move || drop(p)));
            if !err.is_null() {
                let c = CString::new(msg.replace('\\0', " ")).unwrap_or_default();
                *err = XtrError { code: XTR_PANIC, message: c.into_raw(), message16: null_mut(), message16_len: 0, stack: null_mut() };
            }
            empty
        }
    }
}

/// A JS error leaving an exported function, in *err. A single (cold) copy for all functions: each
/// export's code just calls it.
#[cold]
#[inline(never)]
unsafe fn xtr_error_js(err: *mut XtrError, e: crate::TsnErr) {
    if err.is_null() {
        return;
    }
    let message = match e.message_utf8() {
        Some(m) => CString::new(m.replace('\0', " ")).unwrap_or_default().into_raw(),
        None => null_mut(),
    };
    // An error of a custom class (XTR_CUSTOM_ERROR): message16 carries its payload for the JS wrapper.
    let m16 = match (e.payload(), e.message()) {
        (Some(p), _) => xtr_out_string(crate::TsnStr::from_vec(p)),
        (None, Some(m)) => xtr_out_string(m.clone()),
        (None, None) => XtrString { ptr: null_mut(), len: 0 },
    };
    // The XTR frames (the bridge appends them to the JS error's \`stack\`); nothing if the error comes from the host.
    let stack = match e.stack() {
        Some(p) if e.host_n() == 0 => CString::new(p.replace('\0', " ")).unwrap_or_default().into_raw(),
        _ => null_mut(),
    };
    *err = XtrError { code: e.code(), message, message16: m16.ptr, message16_len: m16.len, stack };
}

/// Like xtr_run, for a function that can throw a JS error: the error comes back in *err with its class's code.
unsafe fn xtr_run_res<R>(err: *mut XtrError, empty: R, f: impl FnOnce() -> Result<R, crate::TsnErr>) -> R {
    match xtr_run(err, None, || Some(f())) {
        Some(Ok(v)) => v,
        Some(Err(e)) => {
            xtr_error_js(err, e);
            empty
        }
        None => empty,
    }
}
`;

function rsEmpty(t: Ty): string {
  if (isArr(t)) return `${RS_ARRAY[t.arr]} { ptr: null_mut(), len: 0 }`;
  if (t === 'str') return 'XtrString { ptr: null_mut(), len: 0 }';
  if (isRec(t)) return `crate::${recRs(t)} { ${t.fields.map((f) => `${ident(f.name)}: ${f.ty === 'f64' ? 'f64::NAN' : f.ty === 'i32' ? '0' : 'false'}`).join(', ')} }`;
  return t === 'f64' ? 'f64::NAN' : t === 'i32' ? '0' : t === 'bool' ? 'false' : '()';
}

function rsExtern(f: ExportedFn): string {
  const ps: string[] = [];
  const args: string[] = [];
  const checks: string[] = [];
  f.params.forEach((t, i) => {
    if (isArr(t)) {
      ps.push(`a${i}_ptr: *${t.mut ? 'mut' : 'const'} ${ELEM_RUST[t.arr]}`, `a${i}_len: usize`);
      args.push(`xtr_slice${t.mut ? '_mut' : ''}(a${i}_ptr, a${i}_len)`);
      if (t.mut) {
        f.params.forEach((u, j) => {
          if (j === i || !isArr(u) || (u.mut && j < i)) return;
          const n = (k: number) => JSON.stringify(C_IDENT.test(f.paramNames[k]) ? f.paramNames[k] : `#${k}`);
          checks.push(`xtr_no_alias(${n(i)}, a${i}_ptr as usize, a${i}_len * ${ELEM_BYTES[t.arr]}, ${n(j)}, a${j}_ptr as usize, a${j}_len * ${ELEM_BYTES[u.arr]});`);
        });
      }
    } else if (t === 'str') {
      // It is copied: the XTR string is its own (the caller's is only valid during the call).
      ps.push(`a${i}_ptr: *const u16`, `a${i}_len: usize`);
      args.push(`crate::TsnStr::from_slice(xtr_slice(a${i}_ptr, a${i}_len))`);
    } else if (isRec(t)) {
      ps.push(`a${i}: crate::${recRs(t)}`);
      args.push(`a${i}`);
    } else {
      ps.push(`a${i}: ${t === 'bool' ? 'bool' : t}`);
      args.push(`a${i}`);
    }
  });
  ps.push('err: *mut XtrError');
  const callCode = `crate::${ident(f.name)}(${args.join(', ')})`;
  const output = isArr(f.ret) ? `xtr_out_${SUFFIX[f.ret.arr]}` : f.ret === 'str' ? 'xtr_out_string' : undefined;
  let body = !output ? callCode : f.throws ? `${callCode}.map(${output})` : `${output}(${callCode})`;
  if (checks.length) body = `{ ${checks.join(' ')} ${body} }`;
  const ret = isArr(f.ret) ? ` -> ${RS_ARRAY[f.ret.arr]}` : f.ret === 'str' ? ' -> XtrString' : isRec(f.ret) ? ` -> crate::${recRs(f.ret)}` : f.ret === 'void' ? '' : ` -> ${f.ret === 'bool' ? 'bool' : f.ret}`;
  return [
    `/// ${signature(f)}`,
    '#[no_mangle]',
    `pub unsafe extern "C" fn xtr_${f.name}(${ps.join(', ')})${ret} {`,
    `    xtr_run${f.throws ? '_res' : ''}(err, ${rsEmpty(f.ret)}, || ${body})`,
    '}',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- registry (fixed ABI from cpp/xtr_abi.h)

/**
 * Type code in the registry ABI (XTR_VOID, XTR_I32…). Arrays: Float64Array 4 and Int32Array 5 (6 and 7
 * writable); the other element types 9 to 15, and writable ones 16 more (25 to 31).
 */
export function codeOf(t: Ty): number {
  if (isArr(t)) {
    const c = ABI_ARRAY[t.arr];
    return t.mut ? (c < 8 ? c + 2 : c + 16) : c;
  }
  if (isRec(t)) return 8;
  // A row of a table (XTR_ROW) and a list of them (XTR_ROWS): see cpp/xtr_abi.h.
  if (isRow(t)) return 130;
  if (isRowList(t)) return 131;
  if (isList(t)) return 33;
  if (isMap(t)) return 34;
  if (isSet(t)) return 35;
  if (t === 'str') return 36; // XTR_STRING16
  if (t === 'date') return 70; // XTR_DATE
  if (isCls(t)) return 110; // XTR_HANDLE (state.ts)
  // Unions and tuples (unions.ts): XTR_TUPLE, XTR_UNION, XTR_LITERALS.
  if (isTup(t)) return 120;
  if (isUni(t)) return 121;
  if (isLitTy(t)) return 122;
  // XTR_OPTIONAL (T | undefined), XTR_NULLABLE (T | null), XTR_NULLISH (T | null | undefined).
  if (isOpt(t)) return t.u && t.n ? 39 : t.u ? 37 : 38;
  return { void: 0, i32: 1, f64: 2, bool: 3 }[t as 'void' | 'i32' | 'f64' | 'bool'];
}

const RS_REGISTRY = `
// ---- Registry: the table walked by the fixed JSI installer (packages/xtrjs/cpp/xtr_abi.h). ----

// ==== ABI VERSION: the only place in Rust; the other is XTR_ABI_VERSION in cpp/xtr_abi.h. ====
pub const XTR_ABI_VERSION: u32 = 10;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct XtrArray {
    pub ptr: *mut std::ffi::c_void,
    pub len: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub union XtrValue {
    pub i32: i32,
    pub f64: f64,
    pub b: bool,
    pub array: XtrArray,
    pub record: *mut XtrValue,
}

/// Shape of a record (type XTR_RECORD = 8): names and types of its fields (the code, and the full type in fields).
#[repr(C)]
pub struct XtrRecordType {
    pub name: *const c_char,
    pub count: u32,
    pub field_names: *const *const c_char,
    pub field_types: *const u8,
    pub fields: *const XtrType,
}

/// A full type: kind is the code (XTR_I32 … XTR_SET); elem, that of the elements (Array, Set) or of the keys
/// (Map); value, that of the values (Map); record, the shape (XTR_RECORD).
#[repr(C)]
pub struct XtrType {
    pub kind: u8,
    pub elem: *const XtrType,
    pub value: *const XtrType,
    pub record: *const XtrRecordType,
}

/// args: the arguments; those of a parameter that is written back (param_flags) come out with their final value.
pub type XtrCall = unsafe extern "C" fn(*mut XtrValue, *mut XtrValue, *mut XtrError);

#[repr(C)]
pub struct XtrFunction {
    pub name: *const c_char,
    pub hash: *const c_char,
    pub arity: u32,
    pub params: *const u8,
    pub param_names: *const *const c_char,
    pub ret: u8,
    pub call: XtrCall,
    pub param_records: *const *const XtrRecordType,
    pub ret_record: *const XtrRecordType,
    pub param_types: *const *const XtrType,
    pub ret_type: *const XtrType,
    /// XTR_FN_ASYNC (1): \`export async function\`, the bridge runs it on a worker thread and returns a Promise.
    pub flags: u8,
    /// arity codes (XTR_PARAM_WRITEBACK = 1: the call leaves the parameter's final value in args[k]), or NULL.
    pub param_flags: *const u8,
}

#[repr(C)]
pub struct XtrRegistry {
    pub abi_version: u32,
    pub count: u32,
    pub functions: *const XtrFunction,
    pub free_array: unsafe extern "C" fn(u8, XtrArray),
    pub free_error: unsafe extern "C" fn(*mut c_char),
    /// Sets the thread's console host and returns the previous one; None (NULL) if the code does not call console.
    pub set_host: Option<unsafe extern "C" fn(*const crate::tsn_console::Host) -> *const crate::tsn_console::Host>,
    /// The memory of the nested values of this thread's last call result (NULL if none); the bridge
    /// takes it right when the call returns, builds the JS value and releases it with free_output.
    pub take_output: unsafe extern "C" fn() -> *mut std::ffi::c_void,
    pub free_output: unsafe extern "C" fn(*mut std::ffi::c_void),
    /// Sets the Promise.all executor (cpp/xtr_abi.h, XtrExecutor).
    pub set_executor: Option<unsafe extern "C" fn(*const crate::tsn_async::Executor)>,
    /// The calling JS engine ("hermes <version>"): picks the local-time rule for dates (dates-runtime.ts).
    pub set_engine: Option<unsafe extern "C" fn(*const c_char)>,
    /// Frees an instance of an exported class (XTR_HANDLE, docs/language.md#exported-classes-state-across-calls); None if there are no exported classes.
    pub free_handle: Option<unsafe extern "C" fn(*mut std::ffi::c_void)>,
    /// The estimated native memory of an exported instance, in bytes (appended at the end of ABI 7); None if not applicable.
    pub handle_size: Option<unsafe extern "C" fn(*mut std::ffi::c_void) -> usize>,
    /// The bridge takes ownership of a typed array from a call's output (appended at the end of ABI 7).
    pub take_output_array: Option<unsafe extern "C" fn(*mut std::ffi::c_void, *const std::ffi::c_void) -> bool>,
    /// Gives the crate xtr_files_write, for the native save of its stores (ABI 10); None if it has no stores.
    pub set_files: Option<unsafe extern "C" fn(Option<XtrFilesWrite>)>,
}

/// A store file's bytes, given on the files worker (XtrFileProduce in cpp/xtr_abi.h), and what frees their context.
pub type XtrFileSink = unsafe extern "C" fn(*mut std::ffi::c_void, *const u8, usize);
pub type XtrFileProduce = unsafe extern "C" fn(*mut std::ffi::c_void, *mut std::ffi::c_void, XtrFileSink) -> i32;
pub type XtrFileRelease = unsafe extern "C" fn(*mut std::ffi::c_void);
/// Queues the write of a store file (xtr_files_write in cpp/xtr_abi.h).
pub type XtrFilesWrite = unsafe extern "C" fn(*const c_char, usize, *mut std::ffi::c_void, XtrFileProduce, Option<XtrFileRelease>) -> u64;

unsafe extern "C" fn xtr_set_executor(e: *const crate::tsn_async::Executor) {
    crate::tsn_async::set_executor(e)
}

/// Owner of the XtrValue blocks (and of the typed array copies) of a nested result. Typed arrays are kept
/// separately (\`arrays\`, by their pointer): the bridge can take one (xtr_take_output_array) and hand it to JS without copying;
/// those it does not take are freed with the arena. \`js\`: when encoding the result, a string that is still a
/// parameter's comes out as its reference (XTR_STRING_REF_LEN) instead of being copied.
#[derive(Default)]
pub struct XtrArena {
    blocks: Vec<Box<dyn std::any::Any>>,
    arrays: std::collections::HashMap<usize, (usize, unsafe fn(*mut std::ffi::c_void, usize))>,
    js: bool,
}

unsafe fn xtr_release_array<T>(p: *mut std::ffi::c_void, len: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(p as *mut T, len)));
}

impl XtrArena {
    fn keep<T: 'static>(&mut self, v: Vec<T>) -> XtrArray {
        let mut b = v.into_boxed_slice();
        let a = XtrArray { ptr: b.as_mut_ptr() as *mut std::ffi::c_void, len: b.len() };
        self.blocks.push(Box::new(b));
        a
    }
    /// A typed array of the result, in its own memory (a Box<[T]>, like those freed with free_array).
    fn keep_typed<T: 'static>(&mut self, v: Vec<T>) -> XtrArray {
        if v.is_empty() {
            return XtrArray { ptr: null_mut(), len: 0 };
        }
        let len = v.len();
        let p = Box::into_raw(v.into_boxed_slice()) as *mut T as *mut std::ffi::c_void;
        self.arrays.insert(p as usize, (len, xtr_release_array::<T>));
        XtrArray { ptr: p, len }
    }
    fn is_empty(&self) -> bool { self.blocks.is_empty() && self.arrays.is_empty() }
}

impl Drop for XtrArena {
    fn drop(&mut self) {
        for (p, (len, release)) in self.arrays.drain() {
            unsafe { release(p as *mut std::ffi::c_void, len) };
        }
    }
}

/// A string of a result: the JS reference of a parameter that did not change (without copying it), or its units.
fn xtr_enc_str(s: &crate::TsnStr, a: &mut XtrArena) -> XtrValue {
    let js = s.js();
    if a.js && !js.is_null() {
        return XtrValue { array: XtrArray { ptr: js as *mut std::ffi::c_void, len: usize::MAX } };
    }
    XtrValue { array: a.keep(s.to_vec()) }
}

/// A returned string: like xtr_enc_str, but the copy is Rust memory that the bridge releases with free_array.
fn xtr_out_str_js(s: crate::TsnStr) -> XtrArray {
    let js = s.js();
    if !js.is_null() {
        return XtrArray { ptr: js as *mut std::ffi::c_void, len: usize::MAX };
    }
    let o = xtr_out_string(s);
    XtrArray { ptr: o.ptr as *mut std::ffi::c_void, len: o.len }
}

/// The bridge takes the typed array \`p\` from the output \`out\` (it releases it with free_array); false if it is not from it.
unsafe extern "C" fn xtr_take_output_array(out: *mut std::ffi::c_void, p: *const std::ffi::c_void) -> bool {
    if out.is_null() || p.is_null() {
        return false;
    }
    (*(out as *mut XtrArena)).arrays.remove(&(p as usize)).is_some()
}

/// The JS strings the native code has read (tests).
#[no_mangle]
pub extern "C" fn xtr_strings_read() -> usize {
    crate::tsn_str_reads()
}

thread_local! {
    static XTR_OUT: std::cell::RefCell<Option<Box<XtrArena>>> = const { std::cell::RefCell::new(None) };
}

fn xtr_save(a: XtrArena) {
    if !a.is_empty() {
        XTR_OUT.with(|o| *o.borrow_mut() = Some(Box::new(a)));
    }
}

unsafe extern "C" fn xtr_take_output() -> *mut std::ffi::c_void {
    match XTR_OUT.with(|o| o.borrow_mut().take()) {
        Some(b) => Box::into_raw(b) as *mut std::ffi::c_void,
        None => null_mut(),
    }
}

unsafe extern "C" fn xtr_free_output(p: *mut std::ffi::c_void) {
    if !p.is_null() {
        drop(Box::from_raw(p as *mut XtrArena));
    }
}

/// A block (the fields of a record, the elements of an Array) that arrives as the caller's XtrValues.
unsafe fn xtr_values<'a>(p: *const XtrValue, len: usize) -> &'a [XtrValue] {
    xtr_slice(p, len)
}

unsafe extern "C" fn xtr_set_host(h: *const crate::tsn_console::Host) -> *const crate::tsn_console::Host {
    crate::tsn_console::set_host(h)
}

/// Pointer to a static literal: it can be shared across threads (it is never written).
#[repr(transparent)]
pub struct XtrStatic<T>(pub T);
unsafe impl<T> Sync for XtrStatic<T> {}

unsafe extern "C" fn xtr_free_array(t: u8, a: XtrArray) {
    match t {
${ELEMS.map((e) => `        ${ABI_ARRAY[e]} => xtr_free_${SUFFIX[e]}(${RS_ARRAY[e]} { ptr: a.ptr as *mut ${ELEM_RUST[e]}, len: a.len }),\n`).join('')}        36 => xtr_free_string(XtrString { ptr: a.ptr as *mut u16, len: a.len }),
        _ => {}
    }
}
`;

/** The registry's runtime for rows (XTR_ROW, XTR_ROWS), only in programs whose exports return them. */
const RS_ROWS = `
impl XtrArena {
    /// Keeps a value alive until the bridge has built the JavaScript result: the rows of a result, whose strings
    /// the result points into (xtr_enc_str_in).
    fn hold<T: 'static>(&mut self, x: T) {
        self.blocks.push(Box::new(x));
    }
}

/// A string of a row of the result: its own units, not copied (the arena holds the row, XtrArena::hold), or the JS
/// reference of a parameter.
fn xtr_enc_str_in(s: &crate::TsnStr, a: &mut XtrArena) -> XtrValue {
    let js = s.js();
    if a.js && !js.is_null() {
        return XtrValue { array: XtrArray { ptr: js as *mut std::ffi::c_void, len: usize::MAX } };
    }
    let u: &[u16] = s;
    XtrValue { array: XtrArray { ptr: u.as_ptr() as *mut std::ffi::c_void, len: u.len() } }
}
`;

/** Rust C literal (NUL-terminated) for an already validated identifier or fingerprint. */
function cLit(s: string): string {
  return `b"${s}\\0".as_ptr() as *const c_char`;
}

function rsCall(f: ExportedFn, i: number): string {
  const args = f.params.flatMap((t, k) => {
    const a = `(*args.add(${k}))`;
    if (isArr(t)) return [`${a}.array.ptr as *${t.mut ? 'mut' : 'const'} ${ELEM_RUST[t.arr]}`, `${a}.array.len`];
    if (t === 'str') return [`${a}.array.ptr as *const u16`, `${a}.array.len`];
    if (isRec(t)) {
      // The fields arrive as consecutive XtrValues, in declaration order.
      const fields = t.fields.map((f, j) => `${ident(f.name)}: (*${a}.record.add(${j})).${f.ty === 'bool' ? 'b' : f.ty}`);
      return [`crate::${recRs(t)} { ${fields.join(', ')} }`];
    }
    return [`${a}.${t === 'bool' ? 'b' : t}`];
  });
  const callCode = `xtr_${f.name}(${[...args, 'err'].join(', ')})`;
  let body: string;
  if (f.ret === 'void') body = `    ${callCode};`;
  else if (isArr(f.ret) || f.ret === 'str') body = `    let r = ${callCode};\n    (*ret).array = XtrArray { ptr: r.ptr as *mut std::ffi::c_void, len: r.len };`;
  else if (isRec(f.ret)) {
    // The caller leaves room in (*ret).record for the fields (XtrRecordType.count values).
    const fields = f.ret.fields.map((x, j) => `    (*o.add(${j})).${x.ty === 'bool' ? 'b' : x.ty} = r.${ident(x.name)};`);
    body = [`    let r = ${callCode};`, '    let o = (*ret).record;', ...fields].join('\n');
  }
  else body = `    (*ret).${f.ret === 'bool' ? 'b' : f.ret} = ${callCode};`;
  return [
    `unsafe extern "C" fn xtr_call_${i}(args: *mut XtrValue, ret: *mut XtrValue, err: *mut XtrError) {`,
    '    let _ = (args, ret);',
    body,
    '}',
  ].join('\n');
}

/** Rust for a type, with paths from the ffi module. */
function rsTy(t: Ty): string {
  if (isOpt(t)) return t.u && t.n ? `crate::TsnNu<${rsTy(t.opt)}>` : `Option<${rsTy(t.opt)}>`;
  if (isRow(t)) return `crate::TsnRow<${rsTy(t.row)}>`;
  if (isList(t)) return `Vec<${rsTy(t.list)}>`;
  if (isMap(t)) return `crate::TsnMap<${rsTy(t.map)}, ${rsTy(t.val)}>`;
  if (isSet(t)) return `crate::TsnSet<${rsTy(t.set)}>`;
  if (isArr(t)) return `Vec<${ELEM_RUST[t.arr]}>`;
  if (isRec(t)) return `crate::${recRs(t)}`;
  if (isCls(t)) return `::std::rc::Rc<crate::${t.cls}>`;
  if (isTup(t)) return `(${t.tup.map((x) => `${rsTy(x)},`).join(' ')})`;
  if (isUni(t)) return `crate::${t.rs}`;
  if (isLitTy(t)) return rsTy(t.lit);
  if (typeof t === 'object') throw new Error(`internal: ${tyName(t)} at the boundary`);
  return t === 'bool' ? 'bool' : t === 'void' ? '()' : t === 'str' ? 'crate::TsnStr' : t === 'date' ? 'crate::TsnDate' : t;
}

const VALUE_FIELD = (t: Ty) => (t === 'bool' ? 'b' : t);

/**
 * The registry boundary types: one static XtrType per type (XTR_TY_<n>) and, for non-scalar
 * ones, a decoder (caller's XtrValue → Rust value) and an encoder (value → XtrValue in the arena).
 */
class Types {
  private list: Ty[] = [];
  private keys = new Map<string, number>();
  private recs: RecTy[];
  constructor(recs: RecTy[]) {
    this.recs = recs;
  }
  private key(t: Ty): string {
    // A literal and its base type are named differently ('a' | 'b', string); a union, by its Rust name.
    // Records by their Rust name: a union's variants are named like the union in messages.
    if (isArr(t)) return `${tyName(t)}${t.mut ? '!' : ''}`;
    if (isUni(t)) return `union ${t.rs}`;
    if (isRec(t)) return `record ${recRs(t)}`;
    if (isLitTy(t)) return `literals ${t.lit} ${JSON.stringify(t.vals)}`;
    if (isRow(t)) return `Row<${this.key(t.row)}>`;
    if (isList(t)) return `Array<${this.key(t.list)}>`;
    if (isMap(t)) return `Map<${this.key(t.map)}, ${this.key(t.val)}>`;
    if (isSet(t)) return `Set<${this.key(t.set)}>`;
    if (isOpt(t)) return `${this.key(t.opt)}${t.n ? ' | null' : ''}${t.u ? ' | undefined' : ''}`;
    if (isTup(t)) return `[${t.tup.map((x) => this.key(x)).join(', ')}]`;
    return tyName(t);
  }
  /** The shapes (XtrRecordType) of tuples, unions and literals: XTR_SHAPE_<i> of type i. */
  private shapes: string[] = [];
  index(t: Ty): number {
    const k = this.key(t);
    const existing = this.keys.get(k);
    if (existing !== undefined) return existing;
    if (isList(t)) this.index(t.list);
    else if (isRow(t)) this.index(t.row);
    else if (isMap(t)) (this.index(t.map), this.index(t.val));
    else if (isSet(t)) this.index(t.set);
    else if (isOpt(t)) this.index(t.opt);
    else if (isRec(t)) for (const f of t.fields) this.index(boundaryFieldType(f));
    else if (isTup(t)) for (const x of t.tup) this.index(x);
    else if (isUni(t)) for (const x of t.vars) this.index(x);
    else if (isLitTy(t)) this.index(t.lit);
    const i = this.list.length;
    this.list.push(t);
    this.keys.set(k, i);
    return i;
  }
  ptr(t: Ty): string {
    return `&XTR_TY_${this.index(t)}.0 as *const XtrType`;
  }
  recPtr(t: RecTy): string {
    return `&XTR_REC_${this.recs.findIndex((r) => recRs(r) === recRs(t))}.0 as *const XtrRecordType`;
  }
  literal(t: Ty): string {
    const nul = 'std::ptr::null()';
    const elem = isList(t) ? this.ptr(t.list) : isRow(t) ? this.ptr(t.row) : isMap(t) ? this.ptr(t.map) : isSet(t) ? this.ptr(t.set) : isOpt(t) ? this.ptr(t.opt) : isLitTy(t) ? this.ptr(t.lit) : nul;
    // XTR_HANDLE: record is the class's shape (its name, no fields), which identifies it. A tuple, a union or some
    // literals: their shape (XTR_SHAPE_<i>, see statics).
    const record = isRec(t) ? this.recPtr(t) : isCls(t) ? `&XTR_CLS_${indexClass(t.cls)}.0 as *const XtrRecordType` : isTup(t) || isUni(t) || isLitTy(t) ? `&XTR_SHAPE_${this.index(t)}.0 as *const XtrRecordType` : nul;
    return `XtrType { kind: ${codeOf(t)}, elem: ${elem}, value: ${isMap(t) ? this.ptr(t.val) : nul}, record: ${record} }`;
  }
  statics(): string[] {
    const out: string[] = [];
    for (let i = 0; i < this.list.length; i++) out.push(`static XTR_TY_${i}: XtrStatic<XtrType> = XtrStatic(${this.literal(this.list[i])});`);
    // The shapes (cpp/xtr_abi.h): a tuple, its elements ("0", "1"…); a union, the tag's name and its
    // variants (each an XTR_RECORD); some literals, their text (UTF-8; for numbers, the shortest text that yields them).
    for (let i = 0; i < this.list.length; i++) {
      const t = this.list[i];
      let name: string, names: string[], types: Ty[];
      if (isTup(t)) [name, names, types] = [tyName(t), t.tup.map((_, k) => String(k)), t.tup];
      else if (isUni(t)) [name, names, types] = [t.tag, t.vars.map((r) => r.rec), t.vars];
      else if (isLitTy(t)) [name, names, types] = ['', t.vals.map((v) => String(v)), []];
      else continue;
      const lit = (x: string) => `b"${[...new TextEncoder().encode(x)].map((c) => `\\x${c.toString(16).padStart(2, '0')}`).join('')}\\0".as_ptr() as *const c_char`;
      out.push(
        `static XTR_SHAPE_NAMES_${i}: [XtrStatic<*const c_char>; ${names.length}] = [${names.map((x) => `XtrStatic(${lit(x)})`).join(', ')}];`,
        `static XTR_SHAPE_TYPES_${i}: [u8; ${types.length}] = [${types.map(codeOf).join(', ')}];`,
        `static XTR_SHAPE_FIELDS_${i}: [XtrStatic<XtrType>; ${types.length}] = [${types.map((x) => `XtrStatic(${this.literal(x)})`).join(', ')}];`,
        `static XTR_SHAPE_${i}: XtrStatic<XtrRecordType> = XtrStatic(XtrRecordType { name: ${lit(name)}, count: ${names.length}, field_names: XTR_SHAPE_NAMES_${i}.as_ptr() as *const *const c_char, field_types: ${types.length ? `XTR_SHAPE_TYPES_${i}.as_ptr()` : 'std::ptr::null()'}, fields: ${types.length ? `XTR_SHAPE_FIELDS_${i}.as_ptr() as *const XtrType` : 'std::ptr::null()'} });`,
      );
    }
    return out;
  }
  /** Expression that decodes the XtrValue `v` (an expression of type XtrValue). */
  dec(t: Ty, v: string): string {
    // Literals: their base type (the bridge already checked the value).
    if (isLitTy(t)) return this.dec(t.lit, v);
    if (t === 'i32' || t === 'f64' || t === 'bool') return `${v}.${VALUE_FIELD(t)}`;
    if (isArr(t)) return `xtr_slice(${v}.array.ptr as *const ${ELEM_RUST[t.arr]}, ${v}.array.len).to_vec()`;
    // A string (XTR_STRING16): its units are copied into a TsnStr (the caller's memory is only valid during the call).
    if (t === 'str') return `crate::TsnStr::from_slice(xtr_slice(${v}.array.ptr as *const u16, ${v}.array.len))`;
    if (t === 'date') return `xtr_dec_date(${v})`;
    return `xtr_dec_${this.index(t)}(${v})`;
  }
  /** Expression that encodes `r` (an expression of type &T) into an XtrValue, with the memory in the arena `a`. */
  enc(t: Ty, r: string): string {
    if (isLitTy(t)) return this.enc(t.lit, r);
    if (t === 'i32' || t === 'f64' || t === 'bool') return `XtrValue { ${VALUE_FIELD(t)}: *${r} }`;
    // A typed array, in its own memory: the bridge takes it without copying (xtr_take_output_array).
    if (isArr(t)) return `XtrValue { array: a.keep_typed((${r}).to_vec()) }`;
    if (t === 'str') return `xtr_enc_str(${r}, a)`;
    if (t === 'date') return `xtr_enc_date(${r}, a)`;
    return `xtr_enc_${this.index(t)}(${r}, a)`;
  }
  /**
   * The XtrValue of field `f` of the record `r` (an expression of type &T). A constant field (`kind: 'stop'`) takes its
   * slot in the block: when creating the JS object, it is its literal. `inRow`: the record is a row the arena holds, so
   * its strings are not copied (xtr_enc_str_in).
   */
  private fieldVal(f: RecTy['fields'][number], r: string, inRow: boolean): string {
    if (f.constVal === undefined) {
      const x = `&${r}.${ident(f.name)}`;
      if (!inRow) return this.enc(f.ty, x);
      if (f.ty === 'str') return `xtr_enc_str_in(${x}, a)`;
      if (isOpt(f.ty) && f.ty.opt === 'str') {
        const t = f.ty;
        const state = t.u && t.n ? `match ${x} { crate::TsnNu::Undef => (0, None), crate::TsnNu::Null => (1, None), crate::TsnNu::Val(s) => (2, Some(s)) }` : `match ${x} { None => (${t.u ? 0 : 1}, None), Some(s) => (2, Some(s)) }`;
        return `{ let (e, s) = ${state}; let s = match s { Some(s) => xtr_enc_str_in(s, a), None => XtrValue { i32: 0 } }; let v: Vec<XtrValue> = vec![XtrValue { i32: e }, s]; XtrValue { record: a.keep(v).ptr as *mut XtrValue } }`;
      }
      return this.enc(f.ty, x);
    }
    if (typeof f.constVal !== 'string') return this.enc(boundaryFieldType(f), `&${rsLit(f.constVal)}`);
    const us = Array.from({ length: f.constVal.length }, (_, k) => `${f.constVal!.toString().charCodeAt(k)}_u16`);
    return `XtrValue { array: a.keep::<u16>(vec![${us.join(', ')}]) }`;
  }
  functions(): string[] {
    const out: string[] = [];
    // A type's functions may register new types (no: index() already walked the children), so one pass is enough.
    for (let i = 0; i < this.list.length; i++) {
      const t = this.list[i];
      const T = rsTy(t);
      if (isRow(t)) {
        // XTR_ROW: [version, the fields…] in one block. Rows are only results: the decoder (of an optional row) never runs.
        out.push(
          `unsafe fn xtr_dec_${i}(_v: XtrValue) -> ${T} {\n    unreachable!("a row only crosses as a result")\n}`,
          `unsafe fn xtr_enc_${i}(r: &${T}, a: &mut XtrArena) -> XtrValue {
    let _ = &a;
    let v: Vec<XtrValue> = vec![XtrValue { f64: r.ver() as f64 }, ${t.row.fields.map((f) => this.fieldVal(f, 'r', true)).join(', ')}];
    XtrValue { record: a.keep(v).ptr as *mut XtrValue }
}`,
        );
      } else if (isRowList(t)) {
        // XTR_ROWS: the rows' blocks ([version, the fields…] each) in a single allocation, and the list pointing to them.
        const k = t.list.row.fields.length + 1;
        out.push(
          `unsafe fn xtr_dec_${i}(_v: XtrValue) -> ${T} {\n    unreachable!("rows only cross as a result")\n}`,
          `unsafe fn xtr_enc_${i}(r: &${T}, a: &mut XtrArena) -> XtrValue {
    let mut cells: Vec<XtrValue> = Vec::with_capacity(r.len() * ${k});
    for x in r.iter() {
        cells.push(XtrValue { f64: x.ver() as f64 });
${t.list.row.fields.map((f) => `        cells.push(${this.fieldVal(f, 'x', true)});
`).join('')}    }
    let p = a.keep(cells).ptr as *mut XtrValue;
    let v: Vec<XtrValue> = (0..r.len()).map(|i| XtrValue { record: p.add(i * ${k}) }).collect();
    XtrValue { array: a.keep(v) }
}`,
        );
      } else if (isList(t)) {
        out.push(
          `unsafe fn xtr_dec_${i}(v: XtrValue) -> ${T} {\n    xtr_values(v.array.ptr as *const XtrValue, v.array.len).iter().map(|x| ${this.dec(t.list, '(*x)')}).collect()\n}`,
          `unsafe fn xtr_enc_${i}(r: &${T}, a: &mut XtrArena) -> XtrValue {\n    let v: Vec<XtrValue> = r.iter().map(|x| ${this.enc(t.list, 'x')}).collect();\n    XtrValue { array: a.keep(v) }\n}`,
        );
      } else if (isMap(t)) {
        // XTR_MAP: 2 * len values (key, value) in insertion order; len is the number of entries.
        out.push(
          `unsafe fn xtr_dec_${i}(v: XtrValue) -> ${T} {\n    let s = xtr_values(v.array.ptr as *const XtrValue, v.array.len * 2);\n    let mut m: ${T} = <${T}>::new();\n    for e in s.chunks_exact(2) {\n        m.set(${this.dec(t.map, 'e[0]')}, ${this.dec(t.val, 'e[1]')});\n    }\n    m\n}`,
          `unsafe fn xtr_enc_${i}(r: &${T}, a: &mut XtrArena) -> XtrValue {\n    let mut v: Vec<XtrValue> = Vec::with_capacity(r.size() as usize * 2);\n    for e in r.alive() {\n        v.push(${this.enc(t.map, '&e.0')});\n        v.push(${this.enc(t.val, '&e.1')});\n    }\n    let mut x = a.keep(v);\n    x.len /= 2;\n    XtrValue { array: x }\n}`,
        );
      } else if (isSet(t)) {
        // The elements exactly as they are in the JS Set (add_raw): a Set built in Hermes with new Set(array) can
        // hold -0 (see TsnSet::add_raw).
        out.push(
          `unsafe fn xtr_dec_${i}(v: XtrValue) -> ${T} {\n    let mut m: ${T} = <${T}>::new();\n    for x in xtr_values(v.array.ptr as *const XtrValue, v.array.len) {\n        m.add_raw(${this.dec(t.set, '(*x)')});\n    }\n    m\n}`,
          `unsafe fn xtr_enc_${i}(r: &${T}, a: &mut XtrArena) -> XtrValue {\n    let v: Vec<XtrValue> = r.alive().map(|x| ${this.enc(t.set, '&x')}).collect();\n    XtrValue { array: a.keep(v) }\n}`,
        );
      } else if (isOpt(t)) {
        // Two XtrValues: [0].i32 is the state (0 undefined, 1 null, 2 present) and [1] the value (cpp/xtr_abi.h).
        const nu = t.u && t.n;
        const nothing = nu ? 'match c[0].i32 { 0 => crate::TsnNu::Undef, 1 => crate::TsnNu::Null' : 'match c[0].i32 { 0 | 1 => None';
        const someArm = nu ? `crate::TsnNu::Val(${this.dec(t.opt, 'c[1]')})` : `Some(${this.dec(t.opt, 'c[1]')})`;
        const state = nu ? 'match r { crate::TsnNu::Undef => (0, None), crate::TsnNu::Null => (1, None), crate::TsnNu::Val(x) => (2, Some(x)) }'
          : `match r { None => (${t.u ? 0 : 1}, None), Some(x) => (2, Some(x)) }`;
        out.push(
          `unsafe fn xtr_dec_${i}(v: XtrValue) -> ${T} {
    let c = xtr_values(v.record, 2);
    ${nothing}, _ => ${someArm} }
}`,
          `unsafe fn xtr_enc_${i}(r: &${T}, a: &mut XtrArena) -> XtrValue {
    let (e, x) = ${state};
    let v: Vec<XtrValue> = vec![XtrValue { i32: e }, match x { Some(x) => ${this.enc(t.opt, 'x')}, None => XtrValue { i32: 0 } }];
    XtrValue { record: a.keep(v).ptr as *mut XtrValue }
}`,
        );
      } else if (isTup(t)) {
        // XTR_TUPLE: a block with one value per element, like a record's fields.
        const n = t.tup.length;
        out.push(
          `unsafe fn xtr_dec_${i}(v: XtrValue) -> ${T} {\n    let c = xtr_values(v.record, ${n});\n    (${t.tup.map((x, j) => `${this.dec(x, `c[${j}]`)},`).join(' ')})\n}`,
          `unsafe fn xtr_enc_${i}(r: &${T}, a: &mut XtrArena) -> XtrValue {\n    let v: Vec<XtrValue> = vec![${t.tup.map((x, j) => this.enc(x, `&r.${j}`)).join(', ')}];\n    XtrValue { record: a.keep(v).ptr as *mut XtrValue }\n}`,
        );
      } else if (isUni(t)) {
        // XTR_UNION: [variant (i32), the variant's record].
        out.push(
          `unsafe fn xtr_dec_${i}(v: XtrValue) -> ${T} {\n    let c = xtr_values(v.record, 2);\n    match c[0].i32 {\n${t.vars.map((r, k) => `        ${k} => ${T}::V${k}(${this.dec(r, 'c[1]')}),\n`).join('')}        _ => panic!("unknown variant of ${t.uni}"),\n    }\n}`,
          `unsafe fn xtr_enc_${i}(r: &${T}, a: &mut XtrArena) -> XtrValue {\n    let v: Vec<XtrValue> = match r {\n${t.vars.map((r, k) => `        ${T}::V${k}(x) => vec![XtrValue { i32: ${k} }, ${this.enc(r, 'x')}],\n`).join('')}    };\n    XtrValue { record: a.keep(v).ptr as *mut XtrValue }\n}`,
        );
      } else if (isRec(t)) {
        const n = t.fields.length;
        // A constant field (`kind: 'stop'`) takes its slot in the block: on read it is ignored (the bridge checked its value).
        const fields = t.fields.filter((f) => f.constVal === undefined).map((f) => `${ident(f.name)}: ${this.dec(f.ty, `c[${t.fields.indexOf(f)}]`)}`);
        const val = (f: (typeof t.fields)[number]) => this.fieldVal(f, 'r', false);
        const vals = t.fields.map(val);
        out.push(
          `unsafe fn xtr_dec_${i}(v: XtrValue) -> ${T} {\n    let c = xtr_values(v.record, ${n});\n    let _ = &c;\n    ${T} { ${fields.join(', ')} }\n}`,
          `unsafe fn xtr_enc_${i}(r: &${T}, a: &mut XtrArena) -> XtrValue {\n    let _ = (&r, &a);\n    let v: Vec<XtrValue> = vec![${vals.join(', ')}];\n    XtrValue { record: a.keep(v).ptr as *mut XtrValue }\n}`,
          `/// The fields of a returned record, in the space the caller leaves.\nunsafe fn xtr_fields_${i}(r: &${T}, o: *mut XtrValue, a: &mut XtrArena) {\n    let _ = (&r, &o, &a);\n${t.fields.map((f, j) => `    *o.add(${j}) = ${val(f)};\n`).join('')}}`,
        );
      }
    }
    return out;
  }
}

/** The registry call for an export with nested values: decodes them, calls and encodes the result. */
function rsComplexCall(f: ExportedFn, i: number, types: Types): string {
  const pre: string[] = [];
  const args = f.params.map((tf, k) => {
    const a = `(*args.add(${k}))`;
    // Literals (LitTy) only change what the bridge checks: the value is that of their base type.
    const t = withoutLiterals(tf);
    if (isArr(t)) return `xtr_slice${t.mut ? '_mut' : ''}(${a}.array.ptr as *${t.mut ? 'mut' : 'const'} ${ELEM_RUST[t.arr]}, ${a}.array.len)`;
    // An instance of an exported class: the same one, borrowed (the bridge checked its class).
    if (isCls(t)) return `xtr_handle_${t.cls}(${a}.array.ptr)`;
    // A string by reference (XTR_PARAM_STRING_REF): without copying it; it is read if the code needs it.
    if (stringByRef(f, k)) {
      pre.push(`let p${k}: crate::TsnStr = crate::TsnStr::from_js(${a}.array.ptr as *const crate::TsnJsStr);`);
      return `p${k}`;
    }
    pre.push(`let ${byRef(t) ? 'mut ' : ''}p${k}: ${rsTy(t)} = ${types.dec(tf, a)};`);
    if (byRef(t)) return `&mut p${k}`;
    // An optional of a non-Copy object is borrowed as Option<&T> (rustParamTy).
    if (isOpt(t) && !isCopy(t.opt) && !shared(t.opt)) return `p${k}.as_ref()`;
    return isObj(t) && !isCopy(t) ? `&p${k}` : `p${k}`;
  });
  // Writable typed arrays do not share memory with other typed arrays (the other values are already copies).
  const checks: string[] = [];
  f.params.forEach((t, k) => {
    if (!isArr(t) || !t.mut) return;
    f.params.forEach((u, j) => {
      if (j === k || !isArr(u) || (u.mut && j < k)) return;
      const n = (m: number) => JSON.stringify(C_IDENT.test(f.paramNames[m]) ? f.paramNames[m] : `#${m}`);
      checks.push(`xtr_no_alias(${n(k)}, (*args.add(${k})).array.ptr as usize, (*args.add(${k})).array.len * ${ELEM_BYTES[t.arr]}, ${n(j)}, (*args.add(${j})).array.ptr as usize, (*args.add(${j})).array.len * ${ELEM_BYTES[u.arr]});`);
    });
  });
  // Write-back: the final value of each parameter that changes goes to args[k] (in the output arena), also if the
  // function throws (in JS the changes made before the error remain); on a panic nothing is written.
  const writeback = f.params.flatMap((t, k) => (byRef(t) ? [`*args.add(${k}) = ${types.enc(t, `&p${k}`)};`] : []));
  const call0 = `crate::${f.rust ?? ident(f.name)}(${args.join(', ')})`;
  let callCode = `${call0}${f.throws ? '?' : ''}`;
  // The string-limit error that propagates by unwinding (TsnLimit) is caught here if there is a write-back:
  // like any other error, after writing the changes.
  const res = f.throws || (f.limit === true && writeback.length > 0);
  if (writeback.length) {
    const r0 = f.limit ? `crate::tsn_catch(|| ${call0})${f.throws ? '.and_then(|xtr_r| xtr_r)' : ''}` : call0;
    pre.push(`let xtr_r = ${r0};`, ...writeback);
    if (res) pre.push('let xtr_r = match xtr_r { Ok(v) => v, Err(e) => { xtr_save(arena); return Err(e); } };');
    callCode = 'xtr_r';
  }
  const t = retOf(f);
  let end: string;
  if (t === 'void') end = `${callCode};`;
  else if (t === 'i32' || t === 'f64' || t === 'bool') end = `(*ret).${VALUE_FIELD(t)} = ${callCode};`;
  else if (isArr(t)) end = `let o = xtr_out_${SUFFIX[t.arr]}(${callCode});\n        (*ret).array = XtrArray { ptr: o.ptr as *mut std::ffi::c_void, len: o.len };`;
  // A returned string belongs to Rust, as in the other functions: the caller releases it with free_array(XTR_STRING16).
  // If it is a parameter that came by reference and did not change, its reference comes out (the bridge returns the same JS string).
  else if (t === 'str') end = `(*ret).array = xtr_out_str_js(${callCode});`;
  else if (isRec(t)) end = `let r = ${callCode};\n        xtr_fields_${types.index(t)}(&r, (*ret).record, a);`;
  // A constructor (XTR_FN_CONSTRUCTOR): the new instance, in a box that the bridge stores in the JS object.
  else if (isCls(t)) end = `let r = ${callCode};\n        (*ret).array = XtrArray { ptr: xtr_handle_new(TsnHandle::${t.cls}(r)), len: 0 };`;
  // A result that holds rows: the arena keeps them (their strings are not copied) until the bridge has read it.
  else end = `let r = ${callCode};\n        *ret = ${types.enc(t, '&r')};${f.rowRet ? '\n        a.hold(r);' : ''}`;
  // With dates, the call's table (dates-ffi.ts): before reading the arguments; released at the end.
  // With strings by reference, the frame: at the end, those still alive are read (before they stop being valid). It is created
  // before reading them, so it is dropped after them. When encoding the result (not the write-back), a string
  // that is still a parameter's comes out as its reference.
  const frame = usesStringsByRef(f) ? ['let _tsn_strings = crate::TsnStrFrame::updated();'] : [];
  const body = [...frame, ...(usesDates(f) ? ['let _xtr_dates = XtrDates::fresh();'] : []), ...checks, ...pre, ...(frame.length ? ['a.js = true;'] : []), end, 'xtr_save(arena);'];
  return [
    `unsafe extern "C" fn xtr_call_${i}(args: *mut XtrValue, ret: *mut XtrValue, err: *mut XtrError) {`,
    '    let _ = (args, ret);',
    `    xtr_run${res ? '_res' : ''}(err, (), || {`,
    '        let mut arena = XtrArena::default();',
    '        let a = &mut arena;',
    '        let _ = &a;',
    ...body.map((l) => `        ${l}`),
    ...(res ? ['        Ok(())'] : []),
    '    })',
    '}',
  ].join('\n');
}

/** The exported classes of the registry being emitted (XTR_CLS_<i>, variants of TsnHandle). */
let CLASSES_H: string[] = [];
function indexClass(c: string): number {
  const i = CLASSES_H.indexOf(c);
  if (i < 0) throw new Error(`internal: the class ${c} is not exported`);
  return i;
}

/**
 * The instances of exported classes (docs/language.md#exported-classes-state-across-calls): a box with the instance's Rc, which the bridge stores as the
 * JS object's native state and frees with free_handle (on the JS thread). xtr_handles_live counts the live ones (tests).
 */
function rsHandles(classes: string[]): string {
  const alive = `static XTR_HANDLES_LIVE: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// The exported class instances still alive in Rust (those the bridge has not freed yet).
#[no_mangle]
pub extern "C" fn xtr_handles_live() -> usize {
    XTR_HANDLES_LIVE.load(std::sync::atomic::Ordering::Relaxed)
}

/// The cycle collection nodes still alive on the calling thread (for tests: docs/language.md#exported-classes-state-across-calls).
#[no_mangle]
pub extern "C" fn xtr_nodes_live() -> usize {
    crate::tsn_cycles_alive()
}`;
  if (!classes.length) return alive;
  return `${alive}

/// An instance of an exported class (XTR_HANDLE): the reference held by the JS object.
pub enum TsnHandle {
${classes.map((c) => `    ${c}(::std::rc::Rc<crate::${c}>),\n`).join('')}}

fn xtr_handle_new(h: TsnHandle) -> *mut std::ffi::c_void {
    // The call creates stored state: whatever it created and is still alive is collected with counts (classes.ts, tsn_cycles_state).
    crate::tsn_cycles_state();
    XTR_HANDLES_LIVE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    Box::into_raw(Box::new(h)) as *mut std::ffi::c_void
}

unsafe extern "C" fn xtr_free_handle(p: *mut std::ffi::c_void) {
    if p.is_null() {
        return;
    }
    let _ = catch_unwind(AssertUnwindSafe(|| {
        let h = Box::from_raw(p as *mut TsnHandle);
        // An instance of a hierarchy that can form cycles and that something else still holds: it may be in a cycle
        // (a function in one of its fields that stores it…). The next call starts with a full collection.
        let mut node = false;
        match &*h {
${classes.map((c) => `            TsnHandle::${c}(x) => { crate::TsnChildren::tsn_children(x, &mut |_| node = true); node = node && ::std::rc::Rc::strong_count(x) > 1; }
`).join('')}        }
        drop(h);
        if node { crate::tsn_cycles_pending(); }
    }));
    XTR_HANDLES_LIVE.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
}

/// The estimated native memory an exported instance keeps alive (memory.ts): the bridge reports it to Hermes
/// (setExternalMemoryPressure) so it collects it in time.
unsafe extern "C" fn xtr_handle_size(p: *mut std::ffi::c_void) -> usize {
    if p.is_null() {
        return 0;
    }
    catch_unwind(AssertUnwindSafe(|| match &*(p as *const TsnHandle) {
${classes.map((c) => `        TsnHandle::${c}(x) => crate::tsn_size_root(x, |r, p| r.tsn_size_fields(p)),
`).join('')}    }))
    .unwrap_or(0)
}

${classes
  .map(
    (c) => `/// The ${c} instance of an argument (the bridge already checked the class).
unsafe fn xtr_handle_${c}<'a>(p: *mut std::ffi::c_void) -> &'a ::std::rc::Rc<crate::${c}> {
    if p.is_null() {
        panic!("null ${c} instance");
    }
    // The call receives stored state: what it creates may remain in it (classes.ts, tsn_cycles_state).
    crate::tsn_cycles_state();
    #[allow(unreachable_patterns)]
    match &*(p as *const TsnHandle) {
        TsnHandle::${c}(x) => x,
        _ => panic!("not a ${c} instance"),
    }
}`,
  )
  .join('\n\n')}

${classes.map((c, i) => `static XTR_CLS_${i}: XtrStatic<XtrRecordType> = XtrStatic(XtrRecordType { name: ${cLit(c)}, count: 0, field_names: std::ptr::null(), field_types: std::ptr::null(), fields: std::ptr::null() });`).join('\n')}`;
}

/**
 * Parameter k is a string that arrives by reference (XTR_PARAM_STRING_REF, cpp/xtr_abi.h): not copied on entry,
 * in synchronous functions (an async one copies its arguments before leaving the JS thread).
 */
function stringByRef(f: ExportedFn, k: number): boolean {
  return !f.async && f.params[k] === 'str';
}
function usesStringsByRef(f: ExportedFn): boolean {
  return f.params.some((_, k) => stringByRef(f, k));
}
function withFlags(f: ExportedFn): boolean {
  return f.params.some(byRef) || usesStringsByRef(f);
}

function emitRustRegistry(exports: ExportedFn[], hashes: Record<string, string>): string {
  CLASSES_H = [...new Set(exports.flatMap((f) => [...f.params, f.ret]).filter(isCls).map((t) => t.cls))];
  const parts: string[] = [RS_REGISTRY, ...(exports.some((f) => f.rowRet) ? [RS_ROWS] : []), rsHandles(CLASSES_H)];
  const recs = recordsOf(exports);
  const types = new Types(recs);
  for (const f of exports) for (const t of [...f.params, retOf(f)]) types.index(t);
  recs.forEach((r, k) => {
    parts.push(
      `static XTR_REC_NAMES_${k}: [XtrStatic<*const c_char>; ${r.fields.length}] = [${r.fields.map((f) => `XtrStatic(${cLit(f.name)})`).join(', ')}];`,
      `static XTR_REC_TYPES_${k}: [u8; ${r.fields.length}] = [${r.fields.map((f) => codeOf(boundaryFieldType(f))).join(', ')}];`,
      `static XTR_REC_FIELDS_${k}: [XtrStatic<XtrType>; ${r.fields.length}] = [${r.fields.map((f) => `XtrStatic(${types.literal(boundaryFieldType(f))})`).join(', ')}];`,
      `static XTR_REC_${k}: XtrStatic<XtrRecordType> = XtrStatic(XtrRecordType { name: ${cLit(r.rec)}, count: ${r.fields.length}, field_names: XTR_REC_NAMES_${k}.as_ptr() as *const *const c_char, field_types: XTR_REC_TYPES_${k}.as_ptr(), fields: XTR_REC_FIELDS_${k}.as_ptr() as *const XtrType });`,
    );
  });
  parts.push(...types.statics());
  const recPtr = (t: Ty) => (isRec(t) ? types.recPtr(t) : 'std::ptr::null()');
  exports.forEach((f, i) => {
    parts.push(`static XTR_PRECS_${i}: [XtrStatic<*const XtrRecordType>; ${f.params.length}] = [${f.params.map((t) => `XtrStatic(${recPtr(t)})`).join(', ')}];`);
    parts.push(`static XTR_PTYPES_${i}: [XtrStatic<*const XtrType>; ${f.params.length}] = [${f.params.map((t) => `XtrStatic(${types.ptr(t)})`).join(', ')}];`);
    const h = hashes[f.name] ?? '';
    if (!/^[0-9a-f]*$/.test(h) || !C_IDENT.test(f.name)) throw new Error(`invalid hash for "${f.name}": ${JSON.stringify(h)}`);
    parts.push(`static XTR_PARAMS_${i}: [u8; ${f.params.length}] = [${f.params.map(codeOf).join(', ')}];`);
    if (withFlags(f)) parts.push(`static XTR_PFLAGS_${i}: [u8; ${f.params.length}] = [${f.params.map((t, k) => (byRef(t) ? 1 : 0) | (stringByRef(f, k) ? 2 : 0)).join(', ')}];`);
    const names = f.paramNames.map((n) => (C_IDENT.test(n) ? n : 'arg'));
    parts.push(`static XTR_NAMES_${i}: [XtrStatic<*const c_char>; ${f.params.length}] = [${names.map((n) => `XtrStatic(${cLit(n)})`).join(', ')}];`);
    parts.push(isComplex(f) || usesStringsByRef(f) ? rsComplexCall(f, i, types) : rsCall(f, i));
  });
  parts.push(...types.functions(), ENGINE_RUST);
  // Stores with native save and load (persist-emit.ts): the files queue reaches them through the registry.
  const persisted = exports.some((f) => f.cls?.typ === 'persist');
  if (persisted) parts.push(PERSIST_FFI);
  if (exports.some(usesDates)) parts.push(DATE_FFI_RUST);
  const rows = exports.map(
    (f, i) =>
      `    XtrFunction { name: ${cLit(f.name)}, hash: ${cLit(hashes[f.name] ?? '')}, arity: ${f.params.length}, params: XTR_PARAMS_${i}.as_ptr(), param_names: XTR_NAMES_${i}.as_ptr() as *const *const c_char, ret: ${codeOf(retOf(f))}, call: xtr_call_${i}, param_records: XTR_PRECS_${i}.as_ptr() as *const *const XtrRecordType, ret_record: ${recPtr(retOf(f))}, param_types: XTR_PTYPES_${i}.as_ptr() as *const *const XtrType, ret_type: ${types.ptr(retOf(f))}, flags: ${(f.async ? 1 : 0) | (f.cls ? (f.cls.typ === 'new' ? 2 : 4) : 0)}, param_flags: ${withFlags(f) ? `XTR_PFLAGS_${i}.as_ptr()` : 'std::ptr::null()'} },`,
  );
  parts.push(
    `static XTR_FUNCTIONS: XtrStatic<[XtrFunction; ${exports.length}]> = XtrStatic([\n${rows.join('\n')}\n]);`,
    `static XTR_REGISTRY: XtrStatic<XtrRegistry> = XtrStatic(XtrRegistry {
    abi_version: XTR_ABI_VERSION,
    count: ${exports.length},
    functions: XTR_FUNCTIONS.0.as_ptr(),
    free_array: xtr_free_array,
    free_error: xtr_free_error,
    set_host: if crate::tsn_console_used { Some(xtr_set_host) } else { None },
    take_output: xtr_take_output,
    free_output: xtr_free_output,
    set_executor: Some(xtr_set_executor),
    set_engine: Some(xtr_set_engine),
    free_handle: ${CLASSES_H.length ? 'Some(xtr_free_handle)' : 'None'},
    handle_size: ${CLASSES_H.length ? 'Some(xtr_handle_size)' : 'None'},
    take_output_array: Some(xtr_take_output_array),
    set_files: ${persisted ? 'Some(xtr_set_files)' : 'None'},
});`,
    `/// The function table of this app (ABI from xtr_abi.h).
#[no_mangle]
pub extern "C" fn xtr_registry() -> *const XtrRegistry {
    &XTR_REGISTRY.0
}`,
  );
  return parts.join('\n\n') + '\n';
}

/**
 * Contents of src/ffi.rs: the FFI runtime, one extern "C" function per export and the registry
 * (xtr_registry) walked by the fixed JSI installer. `hashes`: fingerprint of each export's .ts.
 */
export function emitFfiRust(exports: ExportedFn[], hashes: Record<string, string> = {}): string {
  return [RS_RUNTIME, ...exports.filter((f) => !isComplex(f)).map(rsExtern), emitRustRegistry(exports, hashes)].join('\n');
}

// ---------------------------------------------------------------- C header

/** Contents of include/xtr.h. */
export function emitHeader(exports: ExportedFn[]): string {
  return `/* Generated by xtr --jsi. Do not edit by hand. */
#ifndef XTR_H
#define XTR_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Array returned by Rust: the memory belongs to Rust; free it with xtr_free_<type> (xtr_free_f64…). */
${ELEMS.map((e) => `typedef struct ${RS_ARRAY[e]} {\n  ${C_ELEM[e]} *ptr;\n  size_t len;\n} ${RS_ARRAY[e]};\n\n`).join('')}/* UTF-16 string (as in JS, with lone surrogates). Returned by Rust: free it with xtr_free_string. */
typedef struct XtrString {
  uint16_t *ptr;
  size_t len;
} XtrString;

/* code = XTR_OK, XTR_PANIC or the class of a JS error thrown with throw (XTR_ERROR … XTR_URI_ERROR); message
   (only on error; NULL if the error has no message; UTF-8) is freed with xtr_free_error. With a JS error,
   message16/message16_len is the exact message in UTF-16 (NULL if none), freed with xtr_free_string, and stack
   its XTR frames (lines "    at f (file:line:column)", UTF-8; NULL with no frames), freed with
   xtr_free_error. err may be NULL. */
typedef struct XtrError {
  int32_t code;
  char *message;
  uint16_t *message16;
  size_t message16_len;
  char *stack;
} XtrError;

#define XTR_OK 0
#define XTR_PANIC 1
#define XTR_ERROR 2
#define XTR_EVAL_ERROR 3
#define XTR_RANGE_ERROR 4
#define XTR_REFERENCE_ERROR 5
#define XTR_SYNTAX_ERROR 6
#define XTR_TYPE_ERROR 7
#define XTR_URI_ERROR 8
#define XTR_OTHER_VALUE 9
/* An error of a custom error class: message16 is its payload {"c":"E","a":[…]}; see cpp/xtr_abi.h. */
#define XTR_CUSTOM_ERROR 50
/* A host exception (the runtime's console) that the code did not catch: (n << 8) | class; see cpp/xtr_abi.h. */
#define XTR_HOST_THROWN(code) ((uint32_t)(code) >> 8)

${ELEMS.map((e) => `void xtr_free_${SUFFIX[e]}(${RS_ARRAY[e]} a);\n`).join('')}void xtr_free_string(XtrString s);
void xtr_free_error(char *message);

${recordsOf(exports.filter((f) => !isComplex(f)))
  .filter(isFlatRec)
  .map((r) => `/* record ${r.rec} (by value) */\ntypedef struct ${cRec(r)} {\n${r.fields.map((x) => `  ${C_SCALAR[x.ty as string]} ${cField(x.name)};\n`).join('')}} ${cRec(r)};\n`)
  .join('\n')}
/* Array inputs belong to the caller (they are not copied): read-only (const) or, if the function writes to
   them, writable in place; a writable array cannot share memory with another array argument
   (error). On error an array {NULL, 0}, NaN, 0 or false is returned, depending on the type. */
${exports
  .filter((f) => !isComplex(f))
  .map((f) => `/* ${signature(f)} */\n${cProto(f)};`)
  .join('\n\n')}
${exports
  .filter(isComplex)
  .map((f) => `/* ${signature(f)}: only through xtr_registry() (Array, Map, Set or nested values are copied as XtrValue trees). */`)
  .join('\n')}

#ifdef __cplusplus
}
#endif

#endif /* XTR_H */
`;
}
