# What to write instead

Sometimes the compiler rejects code that is valid TypeScript. This page shows the most common cases, found while migrating real code, and how to rewrite each one.

For each case you get:

1. the code that is rejected,
2. the compiler's message (produced by the compiler when this site is built, so it is always the current text),
3. a version that compiles with the same meaning.

The test suite checks that each *before* file is rejected with its code and each *after* file compiles.

Every code has a page with the full rule in the [error reference](../../../docs/errors/README.md). Two hints are lint warnings rather than errors: [TSN140 and TSN141](../../../docs/boundary.md#the-hint-xtrjsboundary-cost) point out exports that copy more across the boundary (between JavaScript and native code) than they compute.

<a id="tsn135"></a>

## TSN135: An element that may not exist

When you read past the end of an array, JavaScript gives you `undefined`. A native `number` cannot hold that. Give a default, check the length, or return `number | undefined`.

Before:

<<< @/docs-site/examples/rejections/tsn135-before.xtr.ts

```xtr-diagnostics
rejections/tsn135-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn135-after.xtr.ts

More: [TSN135](../../../docs/errors/TSN135.md).

<a id="tsn110"></a>

## TSN110: A number where an integer is required

With a fraction, JavaScript would truncate, wrap or throw, depending on the method. Say which you want: `i32(x)` truncates and saturates, `x | 0` wraps like JavaScript.

Before:

<<< @/docs-site/examples/rejections/tsn110-before.xtr.ts

```xtr-diagnostics
rejections/tsn110-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn110-after.xtr.ts

More: [TSN110](../../../docs/errors/TSN110.md).

<a id="tsn017"></a>

## TSN017: A part of an object stored or returned

In JavaScript you would get the same object; natively you would get a copy. Build a new value from its fields.

Before:

<<< @/docs-site/examples/rejections/tsn017-before.xtr.ts

```xtr-diagnostics
rejections/tsn017-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn017-after.xtr.ts

More: [TSN017](../../../docs/errors/TSN017.md).

<a id="tsn013"></a>

## TSN013: Two types on the sides of `||`

`n || 'none'` would be a `number | string`, a union XTR does not have. Choose one type.

Before:

<<< @/docs-site/examples/rejections/tsn013-before.xtr.ts

```xtr-diagnostics
rejections/tsn013-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn013-after.xtr.ts

More: [TSN013](../../../docs/errors/TSN013.md).

<a id="tsn011"></a>

## TSN011: `Record<string, T>` and other unsupported types

In JavaScript, objects with dynamic keys put integer-like keys first. Use a `Map`, which has one order everywhere.

Before:

<<< @/docs-site/examples/rejections/tsn011-before.xtr.ts

```xtr-diagnostics
rejections/tsn011-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn011-after.xtr.ts

More: [TSN011](../../../docs/errors/TSN011.md).

<a id="tsn064"></a>

## TSN064: Module state

A top-level `let` would exist twice: once in the JavaScript module and once in Rust. Keep your state in an exported class instance.

Before:

<<< @/docs-site/examples/rejections/tsn064-before.xtr.ts

```xtr-diagnostics
rejections/tsn064-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn064-after.xtr.ts

More: [TSN064](../../../docs/errors/TSN064.md).

<a id="tsn090"></a>

## TSN090: A public field on an exported class

Natively the state lives in Rust, so JavaScript must not see the fields. Make them `#private` and expose getters.

Before:

<<< @/docs-site/examples/rejections/tsn090-before.xtr.ts

```xtr-diagnostics
rejections/tsn090-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn090-after.xtr.ts

More: [TSN090](../../../docs/errors/TSN090.md).

<a id="tsn126"></a>

## TSN126: `JSON.parse` without a type

Natively the text is read straight into the type you declare. So declare one.

Before:

<<< @/docs-site/examples/rejections/tsn126-before.xtr.ts

```xtr-diagnostics
rejections/tsn126-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn126-after.xtr.ts

More: [TSN126](../../../docs/errors/TSN126.md).

<a id="tsn100"></a>

## TSN100: An import from a plain `.ts` file

A plain `.ts` module exists only in JavaScript. Move what native code needs into a `*.xtr.ts` file.

Before:

<<< @/docs-site/examples/rejections/tsn100-before.xtr.ts

```xtr-diagnostics
rejections/tsn100-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn100-after.xtr.ts

With the helper in `math.xtr.ts`:

<<< @/docs-site/examples/rejections/math.xtr.ts

More: [TSN100](../../../docs/errors/TSN100.md).

<a id="tsn099"></a>

## TSN099: A `switch` over a numeric enum without `default`

TypeScript accepts any number as the enum. So JavaScript could fall through every `case` and return `undefined`. Add a `default` that throws or returns.

Before:

<<< @/docs-site/examples/rejections/tsn099-before.xtr.ts

```xtr-diagnostics
rejections/tsn099-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn099-after.xtr.ts

More: [TSN099](../../../docs/errors/TSN099.md).

<a id="tsn116"></a>

## TSN116: A function passed from JavaScript

With a function from JavaScript, native code would have to go back to the JavaScript thread for every call. Keep your functions in the file and pass a value that picks one.

Before:

<<< @/docs-site/examples/rejections/tsn116-before.xtr.ts

```xtr-diagnostics
rejections/tsn116-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn116-after.xtr.ts

More: [TSN116](../../../docs/errors/TSN116.md).

<a id="tsn010"></a>

## TSN010: An async export that changes its parameter

An async export runs on a worker thread while JavaScript keeps running, so it gets copies of your data. Return the new value.

Before:

<<< @/docs-site/examples/rejections/tsn010-before.xtr.ts

```xtr-diagnostics
rejections/tsn010-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn010-after.xtr.ts

More: [TSN010](../../../docs/errors/TSN010.md).

<a id="tsn008"></a>

## TSN008: Regular expressions

XTR has no engine yet with the exact behaviour of Hermes (the JavaScript engine). Use the string methods or a loop over the characters.

Before:

<<< @/docs-site/examples/rejections/tsn008-before.xtr.ts

```xtr-diagnostics
rejections/tsn008-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn008-after.xtr.ts

More: [TSN008](../../../docs/errors/TSN008.md).

<a id="tsn044"></a>

## TSN044: `export default`

Every export is a name in `global.__xtr`, so it needs one. Use a named export.

Before:

<<< @/docs-site/examples/rejections/tsn044-before.xtr.ts

```xtr-diagnostics
rejections/tsn044-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn044-after.xtr.ts

More: [TSN044](../../../docs/errors/TSN044.md).

<a id="tsn001"></a>

## TSN001: `any`

Native code needs a concrete type for every value. Declare the shape of your data.

Before:

<<< @/docs-site/examples/rejections/tsn001-before.xtr.ts

```xtr-diagnostics
rejections/tsn001-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn001-after.xtr.ts

More: [TSN001](../../../docs/errors/TSN001.md).

<a id="tsn003"></a>

## TSN003: `==` and `!=`

Loose equality converts its operands before comparing. Use `===` and `!==`.

Before:

<<< @/docs-site/examples/rejections/tsn003-before.xtr.ts

```xtr-diagnostics
rejections/tsn003-before.xtr.ts
```

After:

<<< @/docs-site/examples/rejections/tsn003-after.xtr.ts

More: [TSN003](../../../docs/errors/TSN003.md).
