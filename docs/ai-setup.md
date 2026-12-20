# Set up with an AI agent

A coding agent can install XTR in your app for you. Copy the prompt, give it to an agent that can run commands in your project, and let it work.

**You will learn**

- What to tell your agent
- How to know it really worked

## The prompt

```text
Install XTR (https://github.com/xtrjs/xtrjs) in this React Native app.
Follow the instructions for agents at https://xtrjs.github.io/xtrjs/ai-setup exactly.
Do not say it works until you have seen the log line that proves native code was installed.
If a step fails or needs my permission, stop and show me the output.
```

When the agent finishes, ask it for the output of `npx xtr doctor` and the log line `[xtr] global.__xtr installed`.

The rest of this page is for the agent.

## Instructions for the agent

Do the steps in order. After each one, check the result before you go on. Never set `XTR_BUILD=never` to get past an error: that removes the native code.

### 1. Look at the app

Read `package.json`.

- `react-native` must be 0.88 or newer. The app must use the New Architecture and Hermes. If not, stop and tell the user.
- If it depends on `expo`, this is an Expo app.
- `node --version` must be 22.18 or newer.

Ask the user which platform to check (iOS, Android or both) if it is not clear.

### 2. Check the tools

- `rustup --version`. If it is missing, ask the user before installing it from https://rustup.rs.
- iOS: `xcodebuild -version`, then `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`.
- Android: `echo $ANDROID_HOME`, `java -version` (17 or newer), `ls $ANDROID_HOME/ndk` (28 or newer). Then `cargo install cargo-ndk` and `rustup target add armv7-linux-androideabi aarch64-linux-android i686-linux-android x86_64-linux-android`.

### 3. Install and configure

In the app's folder:

```sh
npm install xtrjs@beta
npx xtr --version
npx xtr init
```

Use the app's own package manager if it is not npm (with pnpm: `pnpm add xtrjs@beta`).

Read the output of `init`. If a line says `needs a manual change`, make the change that line describes (for `babel.config.js`: add `'xtrjs/babel'` to its `plugins`), then run `npx xtr init` again.

Then:

- CocoaPods app: `cd ios && pod install && cd ..`
- Expo app: `npx expo prebuild`
- Set `ndkVersion` in `android/build.gradle` to an installed NDK, 28 or newer. In Expo, see https://xtrjs.github.io/xtrjs/getting-started#config-plugin-options.

### 4. Run doctor

```sh
npx xtr doctor
```

Check: it exits with code 0. If not, apply each `fix:` line and run it again.

### 5. Add a check function

Create `src/xtrCheck.xtr.ts`:

```ts
export function xtrCheck(a: number, b: number): number {
  return a + b;
}
```

Call it where the app starts, for example at the top of `App.tsx` (adjust the path):

```ts
import { xtrCheck } from './src/xtrCheck.xtr';

console.log('xtrCheck', xtrCheck(1.5, 2.25));
```

The call matters: native functions are installed the first time the app uses a `.xtr.ts` file.

### 6. Build for Release and read the log

Stop Metro first.

**iOS**, on a simulator:

```sh
npx react-native run-ios --mode Release --no-packager
```

Then start the log in the background, and close and open the app. Replace the process name and bundle identifier with the app's:

```sh
xcrun simctl spawn booted log stream --level debug --style compact --predicate 'process == "ExampleApp"' > xtr-log.txt &
xcrun simctl terminate booted org.reactjs.native.example.ExampleApp
xcrun simctl launch booted org.reactjs.native.example.ExampleApp
sleep 10
grep '\[xtr\]' xtr-log.txt
```

Stop the log process when you are done, and delete `xtr-log.txt`.

**Android**:

```sh
npx react-native run-android --mode release
adb logcat -d -s xtr
```

With Expo, build with `npx expo run:ios --configuration Release` or `npx expo run:android --variant release`.

**It worked** if the log shows:

```text
[xtr] global.__xtr installed (1 function)
```

The number is higher if the app already has other exports. Any other `[xtr]` line says why native code was not installed: look it up in https://xtrjs.github.io/xtrjs/troubleshooting.

### 7. Clean up and report

Delete `src/xtrCheck.xtr.ts` and the two lines you added. Then tell the user:

- which platforms you checked, and on which simulator, emulator or device
- the output of `npx xtr doctor`
- the log line you saw
- the files you changed
- anything you could not do
