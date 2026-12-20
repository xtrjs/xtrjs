# Installation

Add XTR to an app you already have. This page is only the steps.

**You will learn**

- How to add XTR to a React Native app
- How to check that your setup is ready
- What Android and Expo apps need

## Before you start

You need:

- A React Native app, version 0.88 or newer, with the New Architecture and Hermes
- Node.js 22.18 or newer
- For iOS: a Mac with Xcode

XTR is in public beta.

Prefer to let an AI agent do it? See [Set up with an AI agent](ai-setup.md).

## 1. Add XTR to your app

In your app's folder, install the package and let XTR configure the project:

```sh
npm install xtrjs@beta
npx xtr init
```

If your app uses CocoaPods, install the pods:

```sh
cd ios && pod install && cd ..
```

## 2. Install Rust

Release builds compile your code with Rust. Install it with [rustup](https://rustup.rs), then add the iOS targets:

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
```

Debug builds and tests do not need Rust.

## 3. Check your setup

```sh
npx xtr doctor
```

It checks your tools and your app. Each problem comes with a `fix:` line. When all is well it ends with `Everything is ready.`

Then restart Metro once, so it picks up the new setup:

```sh
npx react-native start --reset-cache
```

## Android

You also need JDK 17 or newer, the Android SDK with `ANDROID_HOME` set, and NDK 28 or newer. Gradle uses exactly the NDK version that `ndkVersion` names in `android/build.gradle`, so set it to the version you installed if they differ.

Then add the Android build tools for Rust:

```sh
cargo install cargo-ndk
rustup target add armv7-linux-androideabi aarch64-linux-android i686-linux-android x86_64-linux-android
```

There is nothing else to edit in your Android project. Run `npx xtr doctor` again to check.

## Expo

XTR works with development builds. Expo Go runs your code as JavaScript only.

```sh
npm install xtrjs@beta
npx xtr init
npx expo prebuild
```

For options and EAS Build, see [Expo](getting-started.md#expo).

## Next steps

- [Quick start](quick-start.md): write your first native function
- [Setup in detail](getting-started.md): what each command changes, and how to check that native code runs
- [Troubleshooting](troubleshooting.md): when something does not work
