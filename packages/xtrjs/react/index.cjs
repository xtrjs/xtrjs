// `xtrjs/react`: the `useStore` hook, the same file in Debug and in Release (ESM `import` and `require`). It imports only
// `react` and `xtrjs/store`, so a bundle holds a single copy of the core and a single `Store` class.
'use strict';

const { useEffect, useMemo, useState, useSyncExternalStore } = require('react');
const { __observe, __rowReader, __closeReader, __openReader } = require('xtrjs/store');

const later = typeof queueMicrotask === 'function' ? queueMicrotask : (f) => Promise.resolve().then(f);

// What `__observe` takes as `previous`, and the function that sets it: the mutation stays where the object is made, so
// the component never modifies a value a hook returned. And the component's reader of rows, the same in every render:
// with an inline selector too, a row that did not change keeps its object between renders (in Release, the bridge's
// cache). The reader of a render that React discards is dropped when the collector frees it.
function lastCommitted() {
  const last = { value: undefined };
  const reader = __rowReader();
  // Unmounting closes the reader, a microtask later: StrictMode (and an Activity shown again) runs the effect's cleanup
  // and then the effect again on the same component, which then keeps its reader and its rows.
  const mounted = { now: false };
  const keep = () => {
    mounted.now = true;
    __openReader(reader);
    return () => {
      mounted.now = false;
      later(() => {
        if (!mounted.now) __closeReader(reader);
      });
    };
  };
  return { last, commit: (value) => { last.value = value; }, reader, keep };
}

/**
 * The result of `selector` over `store`; the component renders again when it changes by value (arrays, plain objects,
 * maps, sets, dates and typed arrays compared at any depth; Object.is for anything else). An inline selector is fine: each render observes with the new one, and an equal result is the object
 * the component last committed, so it neither loops nor hands children a new object. A selector defined outside the
 * component (or kept with useCallback) also avoids subscribing again on every render.
 */
function useStore(store, selector) {
  // The last committed value, written by an effect (never during the render). A render that React discards never
  // writes it, and it only picks which of two equal objects to return, never what the screen shows.
  const { last, commit, reader, keep } = useState(lastCommitted)[0];
  const observer = useMemo(() => __observe(store, selector, last, reader), [store, selector, last, reader]);
  useEffect(keep, [keep]);
  // useSyncExternalStore reads the value again after subscribing: an action between the render and the subscription
  // still reaches the screen. A selector that throws during a notice does not throw from the action: React renders
  // again, and get() throws during the render (an error boundary catches it) unless the parent unmounts this component.
  const value = useSyncExternalStore(observer.listen, observer.get, observer.get);
  useEffect(() => {
    commit(value);
  }, [commit, value]);
  return value;
}

exports.useStore = useStore;
