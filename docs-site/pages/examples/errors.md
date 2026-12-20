# Errors and crash reports

`throw`, `try`/`catch`/`finally`, the built-in error classes and your own error classes work as in JavaScript. An error that leaves native code reaches the app as a real JavaScript error of the same class, with the same `message`, and with a `stack` that points at your `*.xtr.ts` file.

<<< @/docs-site/examples/geometry-errors.xtr.ts

## What the app gets

`circleArea(2)`:

<!-- check: errors.area -->
```text
12.566370614359172
```

`circleArea(-1)` throws the `RangeError` from `checkRadius`:

<!-- check: errors.throw -->
```text
RangeError: radius must be positive
```

`areaOrZero(-1)` catches it natively:

<!-- check: errors.zero -->
```text
0
```

`stopName(['Central', 'Market'], 1)`:

<!-- check: errors.name -->
```text
"Market"
```

A custom error class: `try { stopName(['Central'], 5) } catch (e) { [e instanceof UnknownStopError, e instanceof Error, e.name, e.message, e.stopId] }`. The module recreates the error with its own class, so `instanceof` and the fields work as in JavaScript:

<!-- check: errors.custom -->
```json
[true,true,"UnknownStopError","unknown stop 5",5]
```

`finally` runs on every way out, here with a `console.log` that native code sends to the app's own console:

<!-- check: errors.finally -->
```text
"total 15.71"
// console.log: totalArea: 2 of 2 radii
```

<!-- check: errors.stopped -->
```text
"stopped: radius must be positive"
// console.log: totalArea: 1 of 3 radii
```

## What Sentry shows

In a Release build, the `stack` of the error from `circleArea(-1)` starts with the XTR frames, innermost first, in the format of Hermes and V8. These are the first lines of the real `stack` the native code produced in the test (paths are relative to the app's root, so the same error groups together across builds):

<!-- check: errors.stack -->
```text
RangeError: radius must be positive
    at checkRadius (examples/geometry-errors.xtr.ts:17:23)
    at circleArea (examples/geometry-errors.xtr.ts:21:3)
```

Hermes's own frame of the native call (`at circleArea (native)`) and the JavaScript callers follow. `@sentry/react-native` parses these lines like any other frame: function `checkRadius`, file `…/geometry-errors.xtr.ts`, line 17, in-app; Crashlytics and Bugsnag read the same format. Setup, symbols for native crashes and `npx xtr symbolicate` are in [Crash reporting](../../../docs/crash-reporting.md).

## Notes

- Only errors can be thrown ([TSN009](../../../docs/errors/TSN009.md)). A caught error can be tested with `instanceof`, read (`message`, `name`) and rethrown ([TSN048](../../../docs/errors/TSN048.md)).
- A custom error class needs a pure constructor ([TSN062](../../../docs/errors/TSN062.md)): the module runs it again in JavaScript with the same arguments.
- Errors JavaScript itself throws (`reduce` of an empty array, `toFixed(101)`, a wrong `x!`) are the same classes with Hermes's messages. Node and Jest word some of them differently.
- Natively errors are return values, not unwinding: no cost on the success path, except that a loop that may stop at any element cannot be vectorized ([Errors](../../../docs/language.md#errors)).
