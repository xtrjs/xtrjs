# Debugging

Find out why a `*.xtr.ts` file does not do what you expect, and what to do when native code and JavaScript seem to disagree.

**You will learn**

- How to step through your code with breakpoints
- How to tell which version of a function is running
- How to run the native version in Debug, and how to compare it with JavaScript
- How to read an error or a crash that comes from native code
- What you cannot do yet

## What do you want to do?

| I want to… | Use |
|---|---|
| Step through my logic with breakpoints | [Debug it as JavaScript](#step-through-your-code) |
| Know whether a function runs natively | [Check the implementation](#which-version-is-running) |
| Run the native version while I develop | [`XTR_BUILD=always`](#run-the-native-version-in-debug) |
| Compare native and JavaScript in the same build | [The kill switch](#compare-with-javascript) |
| Understand a crash in a Release build | [Read a native error](#read-a-native-error-or-crash) |

## Step through your code

In a Debug build, a `*.xtr.ts` file is plain JavaScript running in Hermes. Everything you use for the rest of your app works on it: breakpoints, the debugger, source maps, `console.log` and Fast Refresh.

Debug it there first. The native version must give exactly the result JavaScript gives, or the compiler rejects the code, so a logic error shows up in JavaScript too and is much easier to follow. See [the core rule](how-it-works.md#the-core-rule).

## Which version is running

Build in Release and look at the system log. It says what happened when the app started:

```sh
xcrun simctl spawn booted log stream | grep xtr   # iOS simulator
adb logcat -s xtr                                # Android
```

- `[xtr] global.__xtr installed (1 function)` means native code is in use.
- Any other line says why it was not: the kill switch is on, the build has no native code, or the bundle and the library were built from different versions of a file.

To check from your own code, import something from a `*.xtr.ts` file first and compare `global.__xtr` with your import. [Setup in detail](getting-started.md#4-write-a-xtrts-file) has a small demo. The [troubleshooting table](troubleshooting.md) lists each message and its fix.

## Run the native version in Debug

By default Debug builds have no native code. To run the native version while you develop, set `XTR_BUILD=always`:

```sh
echo "export XTR_BUILD=always" >> ios/.xcode.env.local     # iOS
echo "XTR_BUILD=always" >> android/gradle.properties        # Android
```

Build as usual, with Metro running. The app now uses the native functions, and the bundle still comes from Metro.

After you edit a `*.xtr.ts` file, Fast Refresh runs the JavaScript version of that file, with a `[xtr]` warning, until you build the app again. Remove the line to go back to JavaScript in Debug. More in [Native code in Debug](how-it-works.md#native-code-in-debug).

## Compare with JavaScript

When you suspect a difference, run the same build both ways. Launch the app with the kill switch and every `*.xtr.ts` file uses its JavaScript version:

```sh
xcrun simctl launch booted <bundle id> -XTRDisabled YES   # iOS
adb shell setprop debug.xtr.disabled 1                     # Android
```

Call the function with the same input in both and compare. If the results differ, you found a bug: it is the one thing the compiler promises not to allow. [Report it](../CONTRIBUTING.md#report-a-bug) with the smallest file that shows it. A few differences are known and listed in [Known differences](language.md#known-differences-between-javascript-and-native).

## Read a native error or crash

- **Errors your code throws** arrive in JavaScript with JavaScript's error classes and Hermes's messages, as if the code had run in JavaScript.
- **`console.log` in a native function** goes to the app's `console`, so it appears in the same place as the rest of your logs.
- **A crash in Release** has native frames that name a Rust function and a line of the generated `lib.rs`. Paste the stack trace into `npx xtr symbolicate` to get your `*.xtr.ts` lines. [Crash reporting](crash-reporting.md) explains how, and how to set up Sentry or Crashlytics.

## What you cannot do yet

You cannot step through native code from the `.xtr.ts` file, or look at its variables with a native debugger. The Release build keeps line tables for the generated Rust, which is enough to name the function and the line of a crash, but not to inspect values. To follow what native code does, debug the JavaScript version, add `console.log` calls, and use the comparison above.

If this limit matters to you, say so in an [issue](https://github.com/xtrjs/xtrjs/issues/new/choose).
