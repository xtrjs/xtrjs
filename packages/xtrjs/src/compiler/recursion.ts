// Deep recursion: the same RangeError as JavaScript instead of overflowing the native stack.
//
// In JavaScript, recursion that goes too deep throws `RangeError: Maximum call stack size exceeded`, which a `catch`
// can handle. Natively, left alone, it would overflow the thread's stack and kill the process (SIGSEGV/SIGBUS: not a
// panic, and catch_unwind cannot see it). So every function that can recurse (it sits on a cycle of the call graph:
// itself, mutual recursion, methods, local functions, functions as values) compares the stack pointer with a limit and,
// past it, throws that RangeError, which a `catch` can handle (emit.ts).
//
// - The graph is built during the emission fixed point (emit.ts, inferWritables): every call emitted by a
//   function's emitter (`FnEmitter.self`) adds an edge. A call to a function value goes to the `IND` node, which reaches
//   every function used as a value. The functions on a cycle (a strongly connected component with more than one node, or
//   with a self-loop) are marked `stack` and `throws`. The graph covers the whole program: a file that uses as a value a
//   function from another, already emitted file can close a cycle that only passes through that file's functions (with no
//   check); in that case the value's closure checks the stack itself (`inCycle`, closures.ts).
// - Cost: the function is split in two. `f(…)` reads the thread's limit (a thread-local), compares it and calls
//   `tsn_r_f(…, tsn_pl)`; inside the cycle, calls go straight to `tsn_r_g(…, tsn_stack_step(tsn_pl))` without reading the
//   thread-local (on Apple, a call to `tlv_get_addr`: about 2 ns, as much as a whole fib call). The low 4 bits of
//   `tsn_pl` count the levels until the next look at the stack pointer (every 16, in a cold function). The check happens
//   at the call, not on entry: reading the stack pointer before the base case forces LLVM to set up the frame before it
//   (a tree with half its calls at leaves ran 1.5 times slower).
// - Two modes. A top-level function that throws nothing else and has no `try` (`panic`) carries no Result inside: when
//   the stack runs out, `tsn_stack_check_p` unwinds with a marker (`resume_unwind`, bypassing the panic hook) and the `f`
//   wrapper catches it and returns the RangeError as an error. With Result inside, fib ran 3 times slower. The rest
//   (local functions, those that throw or catch) carry Result inside too, so that a `try` inside the recursion catches
//   the error in the deepest frame, as in JavaScript. Calls between modes go through the wrapper.
// - The limit: the low end of the thread's stack (pthread) plus a margin, min(size / 4, 256 KB), for whatever runs
//   below the last check (non-recursive functions, runtime helpers, a console call in Hermes). It is computed once per
//   thread. Without that data (another platform), the limit is 256 KB below the first use.
// - The depth at which it triggers is not Hermes's (which counts its own register stack): documented in
//   docs/language.md, Known differences.
import type { Sig } from './emit.ts';

/** The node for calls to function values: it can be any function used as a value. */
const IND = Symbol('function value');
type Node = Sig | typeof IND;

let EDGES = new Map<Node, Set<Node>>();
let TAKEN = new Set<Sig>();

/**
 * The function types (their Rust type) of values whose closure can exit with the marked stack panic (a recursive
 * function used as a value): a call to a value of that type catches it and returns it as the RangeError, so that a
 * `catch` sees it (closures.ts, `callValue`).
 */
let STACK_VALUES = new Set<string>();
let GREW = false;

export function markStackValue(rsType: string) {
  if (STACK_VALUES.has(rsType)) return;
  STACK_VALUES.add(rsType);
  GREW = true;
}

export function stackValue(rsType: string): boolean {
  return STACK_VALUES.has(rsType);
}

/**
 * The function types of values whose closure can raise the string-length limit error by unwinding (a `limit`
 * function, emit.ts): a call to a value of that type inside a try catches it there.
 */
let LIMIT_VALUES = new Set<string>();

export function markLimitValue(rsType: string) {
  if (LIMIT_VALUES.has(rsType)) return;
  LIMIT_VALUES.add(rsType);
  GREW = true;
}

export function limitValue(rsType: string): boolean {
  return LIMIT_VALUES.has(rsType);
}

/** Whether a new type was marked since the last query: the emit.ts fixed point then runs another pass. */
export function stackValuesGrew(): boolean {
  const c = GREW;
  GREW = false;
  return c;
}

/** At the start of a program (the graph spans all its files: a function value can cross from one file to another). */
export function resetStack() {
  EDGES = new Map();
  TAKEN = new Set();
  STACK_VALUES = new Set();
  LIMIT_VALUES = new Set();
  GREW = false;
  LATEST = new Set();
}

/** A call from `from` to `a` (a dispatcher or a `new` calls its implementations: `targets`). */
export function addCall(from: Sig, a: Sig) {
  let s = EDGES.get(from);
  if (!s) EDGES.set(from, (s = new Set()));
  if (a.rs?.startsWith('(')) {
    s.add(IND);
    return;
  }
  for (const t of a.targets ?? [a]) s.add(t);
}

/** `f` is used as a value (or is exported: another file could use it as a value). */
export function taken(f: Sig) {
  TAKEN.add(f);
}

let LATEST = new Set<Sig>();

/** `f` is on a cycle according to the last computation (`recursive`). */
export function inCycle(f: Sig): boolean {
  return LATEST.has(f);
}

/** The functions that sit on a cycle of the graph (Tarjan). */
export function recursive(): Set<Sig> {
  const successors = (n: Node): Iterable<Node> => (n === IND ? TAKEN : (EDGES.get(n) ?? []));
  const nodes = new Set<Node>([...EDGES.keys(), ...TAKEN, IND]);
  const index = new Map<Node, number>();
  const low = new Map<Node, number>();
  const onStack = new Set<Node>();
  const stack: Node[] = [];
  const out = new Set<Sig>();
  let k = 0;
  // Iterative: a program with many functions does not overflow Node's stack.
  for (const root of nodes) {
    if (index.has(root)) continue;
    const frames: { n: Node; it: Iterator<Node> }[] = [];
    const enter = (n: Node) => {
      index.set(n, k);
      low.set(n, k);
      k++;
      stack.push(n);
      onStack.add(n);
      frames.push({ n, it: successors(n)[Symbol.iterator]() });
    };
    enter(root);
    while (frames.length) {
      const m = frames[frames.length - 1];
      const r = m.it.next();
      if (!r.done) {
        const w = r.value;
        if (!index.has(w)) enter(w);
        else if (onStack.has(w)) low.set(m.n, Math.min(low.get(m.n)!, index.get(w)!));
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent) low.set(parent.n, Math.min(low.get(parent.n)!, low.get(m.n)!));
      if (low.get(m.n) !== index.get(m.n)) continue;
      const comp: Node[] = [];
      let w: Node;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
      } while (w !== m.n);
      const selfLoop = comp.length === 1 && [...successors(comp[0])].includes(comp[0]);
      if (comp.length > 1 || selfLoop) for (const x of comp) if (x !== IND) out.add(x);
    }
  }
  LATEST = out;
  return out;
}

/** The Rust name of the half that checks the stack (`tsn_r_f`; with a path, on its last segment). */
export function rsStack(rs: string): string {
  const i = rs.lastIndexOf('::');
  return i < 0 ? `tsn_r_${rs}` : `${rs.slice(0, i + 2)}tsn_r_${rs.slice(i + 2)}`;
}

/** The check on entry to a function that checks the stack against the limit `lim`. */
export const stackGuard = (lim: string) => `if tsn_sp() <= ${lim} { return Err(tsn_err_stack()); }`;

/**
 * A recursive function split in two: `name` (the one everything outside the cycle calls, with its usual type) reads
 * the thread's limit and calls `tsn_r_name`, which receives it and checks it on entry. `params`: the Rust ones
 * (`mut x: T`); `args`: their names.
 */
export function partition(pub: string, name: string, params: string[], args: string[], ret: string, attributes: string[], body: string[], retInside?: string): string[] {
  const r = rsStack(name);
  const outside = params.map((p) => p.replace(/^mut /, ''));
  const callCode = `${r}(${[...args, 'tsn_pl'].join(', ')})`;
  // No Result inside (`retInside`): the wrapper catches the marked stack panic and returns it as the error.
  const wrapping = retInside === undefined ? callCode : `tsn_stack_catch(move || ${callCode})`;
  return [
    '#[inline(always)]',
    `${pub}fn ${name}(${outside.join(', ')})${ret} { let tsn_pl = tsn_stack_lim(); if tsn_sp() <= tsn_pl { return Err(tsn_err_stack()); } ${wrapping} }`,
    ...attributes,
    `fn ${r}(${[...params, 'tsn_pl: usize'].join(', ')})${retInside ?? ret} {`,
    ...body,
    '}',
    '',
  ];
}

/**
 * A call inside the cycle, to the other half (`tsn_r_g(…, tsn_pl)`): the check goes here, in the caller, not on entry
 * to the function. That way a call that returns right away (the base case: `if (n < 2) return n`) pays nothing: if the
 * body started by reading the stack pointer, LLVM could not defer the prologue (saving registers) until after the base
 * case, and a tree traversal, with half its calls at leaves, ran 14 times slower. `panic`: the called function does
 * not return Result (the marked panic); otherwise, the error as a value, in the same place.
 */
export function stackCall(code: string, panic: boolean): string {
  if (panic) return code.replace(/tsn_pn\)$/, 'tsn_stack_step_p(tsn_pl))');
  return `{ let tsn_pn = tsn_stack_step(tsn_pl); if tsn_pn == 0 { Err(tsn_err_stack()) } else { ${code} } }`;
}

/** The runtime: the stack pointer, each thread's limit and the error. */
export const STACK_RUNTIME = `
/// The stack pointer (approximate: this frame's). See recursion.ts.
#[inline(always)]
pub fn tsn_sp() -> usize {
    #[allow(unused_assignments)]
    let mut s: usize = 0;
    #[cfg(any(target_arch = "aarch64", target_arch = "arm"))]
    unsafe { ::std::arch::asm!("mov {}, sp", out(reg) s, options(pure, nomem, nostack, preserves_flags)); }
    #[cfg(target_arch = "x86_64")]
    unsafe { ::std::arch::asm!("mov {}, rsp", out(reg) s, options(pure, nomem, nostack, preserves_flags)); }
    #[cfg(target_arch = "x86")]
    unsafe { ::std::arch::asm!("mov {}, esp", out(reg) s, options(pure, nomem, nostack, preserves_flags)); }
    #[cfg(not(any(target_arch = "aarch64", target_arch = "arm", target_arch = "x86_64", target_arch = "x86")))]
    { let x = 0u8; s = ::std::hint::black_box(&x) as *const u8 as usize; }
    s
}

thread_local! {
    /// This thread's stack limit (0: not computed yet).
    static TSN_STACK_LIM: ::std::cell::Cell<usize> = const { ::std::cell::Cell::new(0) };
}

/// How many recursion levels between looks at the stack pointer, minus one (\`tsn_stack_step\`). Between two looks the
/// stack grows by at most 16 frames: with the margin below, each frame can take up to 8 KB on a 512 KB thread.
const TSN_STACK_STEP: usize = 15;

/// What is left free below the last check: min(size / 4, 256 KB).
const TSN_STACK_MARGIN: usize = 256 * 1024;

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn tsn_stack_bounds() -> Option<(usize, usize)> {
    extern "C" {
        fn pthread_self() -> usize;
        fn pthread_get_stackaddr_np(t: usize) -> usize;
        fn pthread_get_stacksize_np(t: usize) -> usize;
    }
    // stackaddr is the high end (the stack grows downwards).
    let (high, size) = unsafe { let t = pthread_self(); (pthread_get_stackaddr_np(t), pthread_get_stacksize_np(t)) };
    if high == 0 || size == 0 || size > high { None } else { Some((high - size, size)) }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn tsn_stack_bounds() -> Option<(usize, usize)> {
    extern "C" {
        fn pthread_self() -> usize;
        fn pthread_getattr_np(t: usize, attr: *mut u8) -> i32;
        fn pthread_attr_getstack(attr: *const u8, addr: *mut usize, size: *mut usize) -> i32;
        fn pthread_attr_destroy(attr: *mut u8) -> i32;
    }
    // pthread_attr_t: 56 or 64 bytes in 64-bit glibc and bionic, 24/36 on 32 bits; 128 aligned bytes is plenty.
    #[repr(C, align(16))]
    struct Attr([u8; 128]);
    let mut a = Attr([0; 128]);
    let (mut low, mut size) = (0usize, 0usize);
    unsafe {
        if pthread_getattr_np(pthread_self(), a.0.as_mut_ptr()) != 0 { return None; }
        let r = pthread_attr_getstack(a.0.as_ptr(), &mut low, &mut size);
        pthread_attr_destroy(a.0.as_mut_ptr());
        if r != 0 { return None; }
    }
    if low == 0 || size == 0 { None } else { Some((low, size)) }
}

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "linux", target_os = "android")))]
fn tsn_stack_bounds() -> Option<(usize, usize)> { None }

#[cold]
#[inline(never)]
fn tsn_stack_compute() -> usize {
    let sp = tsn_sp();
    let lim = match tsn_stack_bounds() {
        // A stack this frame is not part of (odd data): treat it as if there were no data.
        Some((low, size)) if sp > low && sp - low <= size => low + (size / 4).min(TSN_STACK_MARGIN),
        _ => sp.saturating_sub(TSN_STACK_MARGIN),
    };
    // Aligned to 64: the low 6 bits of \`tsn_pl\` count the calls until the next check (\`tsn_stack_step\`).
    let lim = (lim & !(TSN_STACK_STEP | 32)).max(64);
    let _ = TSN_STACK_LIM.try_with(|c| c.set(lim));
    lim
}

/// This thread's stack limit: \`tsn_sp() <= tsn_stack_lim()\` means an almost full stack.
#[inline(always)]
pub fn tsn_stack_lim() -> usize {
    let l = TSN_STACK_LIM.try_with(|c| c.get()).unwrap_or(0);
    if l != 0 { l } else { tsn_stack_compute() }
}

/// The JavaScript error (the Hermes and V8 message).
#[cold]
#[inline(never)]
pub fn tsn_err_stack() -> TsnErr { TsnErr::new(TsnErrKind::RangeError, "Maximum call stack size exceeded") }

/// The stack error in a recursive function called as a function value, which cannot return an error (closures.ts):
/// a panic whose payload is this marker; the boundary (ffi.rs, xtr_run) turns it into the same JS RangeError.
pub struct TsnStackPanic;

/// The \`tsn_pl\` of a call inside the cycle: the stack limit (aligned to 64) and, in the low bits, how many deeper
/// calls remain before looking at the stack pointer. 0: the stack ran out. See \`stackCall\` in recursion.ts.
#[inline(always)]
pub fn tsn_stack_step(pl: usize) -> usize { if pl & TSN_STACK_STEP != 0 { pl - 1 } else { tsn_stack_check(pl) } }

#[cold]
#[inline(never)]
fn tsn_stack_check(pl: usize) -> usize { if tsn_sp() <= pl { 0 } else { pl | TSN_STACK_STEP } }

/// The same for a function without Result: when the stack runs out, the marked panic is raised from inside
/// \`tsn_stack_check_p\`. It matters that the call is not \`-> !\` in the recursive function: with a path that never
/// returns, LLVM no longer defers the prologue until after the base case, and \`fib\` ran twice as slow.
#[inline(always)]
pub fn tsn_stack_step_p(pl: usize) -> usize { if pl & TSN_STACK_STEP != 0 { pl - 1 } else { tsn_stack_check_p(pl) } }

#[cold]
#[inline(never)]
fn tsn_stack_check_p(pl: usize) -> usize { if tsn_sp() <= pl { tsn_overflow() } else { pl | TSN_STACK_STEP } }

/// The stack of a recursive function without Result ran out: the marked panic, bypassing the panic hook
/// (\`resume_unwind\`: nothing is written to stderr or reaches a crash report), up to the wrapper (\`tsn_stack_catch\`) or
/// the bridge.
#[cold]
#[inline(never)]
pub fn tsn_overflow() -> ! { ::std::panic::resume_unwind(Box::new(TsnStackPanic)) }

/// The wrapper of a recursive function without Result: its marked panic is the stack RangeError; any other panic
/// continues on its way.
#[inline(always)]
/// Also the string-length limit error that propagates by unwinding (TsnLimit, emit.ts).
pub fn tsn_stack_catch<T>(f: impl FnOnce() -> T) -> Result<T, TsnErr> {
    match ::std::panic::catch_unwind(::std::panic::AssertUnwindSafe(f)) {
        Ok(v) => Ok(v),
        Err(p) => tsn_caught(p),
    }
}

/// An error that cannot leave as a Result (a function value's closure, a recursive function without Result): it
/// propagates by unwinding with the error itself (the stack one or the string-length limit one), up to whoever catches it.
#[cold]
#[inline(never)]
pub fn tsn_stack_panic(e: TsnErr) -> ! {
    ::std::panic::resume_unwind(Box::new(TsnLimit(e)))
}
`;
