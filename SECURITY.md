# Security policy

## Supported versions

XTR is in beta: only the latest release receives fixes.

## Reporting a vulnerability

Please do not open a public issue. Report it privately through
[GitHub's private vulnerability reporting](https://github.com/xtrjs/xtrjs/security/advisories/new) for this
repository, with the steps to reproduce it and the XTR, React Native and platform versions.

Relevant areas include memory safety in the generated Rust or in the JSI bridge (`packages/xtrjs/cpp`), code that the
compiler accepts and that behaves differently natively in a way an attacker can use, and the build steps that run on a
developer's machine (`xtr init`, the Xcode build phase, the Gradle task).

You will get an answer within seven days. Once a fix is released, the advisory is published with credit to the
reporter, unless you prefer otherwise.
