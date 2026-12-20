// Mode "store": a store (checks/store.xtr.ts) shown with useStore, and a button that calls one of its actions. Each value
// the screen shows is logged with the implementation running it (native in Release, JavaScript in Debug), and the
// text carries it too, so a test can read it from the accessibility tree. The counter is saved (persist, name
// 'storecheck'): for the manual test, tap, go to the app switcher, kill the app at once, and reopen it. The count stays.
import React, { useEffect } from 'react';
import { Button, StyleSheet, Text, View } from 'react-native';
import { persist } from 'xtrjs/store/persist';
import { useStore } from 'xtrjs/react';
import * as tapsModule from './checks/store.xtr';
import { log } from './bench';

const counter = new tapsModule.TapCounter();
persist(counter, { name: 'storecheck' });
const taps = (c: tapsModule.TapCounter) => c.taps;
const implementation = (tapsModule as unknown as { __xtrN?: boolean }).__xtrN === true ? 'native' : 'js';

export function StoreCheck() {
  const n = useStore(counter, taps);
  useEffect(() => {
    log('store', `taps ${n}`, implementation, `__DEV__=${__DEV__}`);
  }, [n]);
  return (
    <View style={styles.c}>
      <Text style={styles.t} accessibilityLabel={`taps ${n} ${implementation}`}>{`taps ${n} (${implementation})`}</Text>
      <Button title="Tap" onPress={() => counter.tap()} />
    </View>
  );
}

const styles = StyleSheet.create({
  c: { padding: 24, paddingTop: 96, gap: 16 },
  t: { fontSize: 20 },
});
