# Compiler diagnostics

Every diagnostic of the compiler, of `xtr build` and of the Metro integration has the form

```
<file>:<line>:<column> <CODE> <message>
  help: see <absolute path to docs/errors>/<CODE>.md
```

For a restriction that is *pending*, the help line is:

```
  help: not supported yet — contributions welcome, see <absolute path to docs/errors>/<CODE>.md
```

Codes `TSNxxx` come from the rules of the XTR language and have a page here. Codes `TSxxxx` (for example `TS2322`) are ordinary TypeScript type errors reported by the TypeScript checker; see the TypeScript documentation for them.

**Status** says whether the restriction is part of the language (*by design*) or something not implemented yet (*pending*). For pending ones the help line says so, as shown above.

These pages are also shipped inside the `xtrjs` package: `node_modules/xtrjs/docs/errors/`.

| code | title | status |
|---|---|---|
| [TSN001](TSN001.md) | `any` is not allowed | by design |
| [TSN002](TSN002.md) | `eval` is not allowed | by design |
| [TSN003](TSN003.md) | Use `===` and `!==` | by design |
| [TSN004](TSN004.md) | `delete` is not allowed | by design |
| [TSN005](TSN005.md) | `this` outside a class | by design |
| [TSN006](TSN006.md) | Class form not supported | pending |
| [TSN007](TSN007.md) | Named function expressions and methods used as values are not supported yet | pending |
| [TSN008](TSN008.md) | Regular expressions and tagged templates are not supported | pending |
| [TSN009](TSN009.md) | Only errors can be thrown | by design |
| [TSN010](TSN010.md) | This form of `async`/`await` or `Promise` is not supported | by design |
| [TSN011](TSN011.md) | Unsupported type | by design |
| [TSN012](TSN012.md) | Missing type annotation or initializer | by design |
| [TSN013](TSN013.md) | Type mismatch | by design |
| [TSN014](TSN014.md) | Integer literal out of range for `i32` | by design |
| [TSN015](TSN015.md) | Array parameters, and parameters that are changed, cannot be reassigned | by design |
| [TSN016](TSN016.md) | The same array or object is passed to a parameter that is changed and to another parameter | by design |
| [TSN017](TSN017.md) | Arrays, records and other objects cannot be copied or aliased | by design |
| [TSN018](TSN018.md) | Negative index | by design |
| [TSN019](TSN019.md) | `var` is not allowed | by design |
| [TSN020](TSN020.md) | Reserved name | by design |
| [TSN021](TSN021.md) | `+` and `-` giving an `i32` must be inside `\| 0` | by design |
| [TSN022](TSN022.md) | `*` giving an `i32` must use `Math.imul` | by design |
| [TSN023](TSN023.md) | `/` and `%` giving an `i32` must be directly inside `\| 0` | by design |
| [TSN024](TSN024.md) | Negating an `i32` into an `i32` must be inside `\| 0` | by design |
| [TSN025](TSN025.md) | `Math.abs` of an `i32` into an `i32` must be inside `\| 0` | by design |
| [TSN027](TSN027.md) | Compound assignment on an `i32` | by design |
| [TSN028](TSN028.md) | Array literal that native code cannot build | by design |
| [TSN029](TSN029.md) | `push` does not exist on a typed array | by design |
| [TSN030](TSN030.md) | Unsupported way of creating a typed array | by design |
| [TSN031](TSN031.md) | Variable declared directly in a `case` clause | by design |
| [TSN032](TSN032.md) | Collection reassigned inside the `for … of` that iterates over it | by design |
| [TSN033](TSN033.md) | This function is not a value | by design |
| [TSN034](TSN034.md) | A sort comparator writes a variable declared outside it | by design |
| [TSN040](TSN040.md) | Exported name is not ASCII | by design |
| [TSN041](TSN041.md) | Exported name clashes with the runtime | by design |
| [TSN042](TSN042.md) | Two files export the same name | by design |
| [TSN043](TSN043.md) | Type cannot cross the JavaScript boundary | by design |
| [TSN044](TSN044.md) | Export form not supported | by design |
| [TSN045](TSN045.md) | Unsupported type declaration | pending |
| [TSN046](TSN046.md) | Read-only value | by design |
| [TSN047](TSN047.md) | Invalid record literal | by design |
| [TSN048](TSN048.md) | A caught error can only be tested, read (`message`, `name`) or rethrown | pending |
| [TSN049](TSN049.md) | Unsupported error construction | pending |
| [TSN050](TSN050.md) | Argument that cannot be passed to `console` | by design |
| [TSN051](TSN051.md) | Collection changed while it is being iterated | by design |
| [TSN052](TSN052.md) | Array with empty slots | by design |
| [TSN053](TSN053.md) | `sort()` without a comparator on an `Array` of records or arrays | pending |
| [TSN054](TSN054.md) | A callback assigns an optional variable declared outside it | by design |
| [TSN060](TSN060.md) | `this` used before the object is complete | by design |
| [TSN061](TSN061.md) | Class member not supported | pending |
| [TSN062](TSN062.md) | Custom error class restriction | by design |
| [TSN063](TSN063.md) | Class instance at the JavaScript boundary | pending |
| [TSN064](TSN064.md) | Module state | by design |
| [TSN065](TSN065.md) | A collection field is used while it is being changed | by design |
| [TSN071](TSN071.md) | `Date` method not supported | by design |
| [TSN072](TSN072.md) | `Date` parameter of an `async` export used in a way that cannot be exact | pending |
| [TSN080](TSN080.md) | `Intl` API that Hermes does not implement | by design |
| [TSN081](TSN081.md) | `Intl` use not supported natively yet | pending |
| [TSN082](TSN082.md) | The type arguments of a generic cannot be known | by design |
| [TSN083](TSN083.md) | Generic form not supported yet | pending |
| [TSN090](TSN090.md) | Field of an exported class that JavaScript could see | by design |
| [TSN091](TSN091.md) | Exported class form not supported yet | pending |
| [TSN095](TSN095.md) | An object changes while a variable still refers to a part of it | by design |
| [TSN096](TSN096.md) | An export changes a parameter that holds a typed array | pending |
| [TSN099](TSN099.md) | Construct not supported by the compiler | pending |
| [TSN100](TSN100.md) | Import that native code cannot follow | by design |
| [TSN101](TSN101.md) | Import form not supported yet | pending |
| [TSN102](TSN102.md) | Top-level constant value not supported yet | pending |
| [TSN110](TSN110.md) | An integer is needed here and this number may not be one | by design |
| [TSN115](TSN115.md) | A function value cannot share this variable yet | pending |
| [TSN116](TSN116.md) | Functions do not cross the JavaScript boundary | by design |
| [TSN117](TSN117.md) | A local function is called before a variable it uses exists | by design |
| [TSN118](TSN118.md) | This use of a local function or a function value is not supported yet | pending |
| [TSN120](TSN120.md) | Unsupported union | pending |
| [TSN121](TSN121.md) | Union of records without a discriminant | by design |
| [TSN122](TSN122.md) | Unsupported use of a tuple | pending |
| [TSN123](TSN123.md) | Field with a literal type | by design |
| [TSN124](TSN124.md) | Changed parameter with a union, tuple or literal type | pending |
| [TSN125](TSN125.md) | Value that JSON.stringify cannot give natively | by design |
| [TSN126](TSN126.md) | JSON.parse without a type, or into a type JSON cannot give | by design |
| [TSN127](TSN127.md) | `replacer`, `reviver` or a `space` with side effects | pending |
| [TSN128](TSN128.md) | Instance whose key order depends on how its fields are compiled | by design |
| [TSN135](TSN135.md) | An element that may not exist, used where undefined cannot be reproduced | by design |
| [TSN136](TSN136.md) | A narrowing that a call may undo | by design |
| [TSN150](TSN150.md) | The XTR prelude used as a value outside a `*.xtr.ts` file | by design |
| [TSN151](TSN151.md) | A store created or kept outside JavaScript | by design |
| [TSN152](TSN152.md) | A table outside a field of a store, or used another way | by design |
| [TSN153](TSN153.md) | A table row that is not a flat record | pending |
| [TSN154](TSN154.md) | A row kept, changed or used as an array | by design |
| [TSN155](TSN155.md) | `Transient<T>` outside the type of a store's field | by design |

TSN150 is reported by the ESLint rule `xtrjs/no-prelude-outside` in ordinary `.ts` files, not by the compiler. The ESLint rule `xtrjs/boundary-cost` gives two **warnings**, TSN140 and TSN141. They are not errors and have no page here: see [TSN140](../boundary.md#tsn140) and [TSN141](../boundary.md#tsn141) in [Designing functions that cross the boundary little](../boundary.md).

**Retired codes** have no page: the compiler no longer emits them. They are TSN026 (bitwise operators on numbers, which are now exact through `ToInt32`), TSN092 (state with cycles, which is now collected) and TSN129 (`JSON.stringify` of a record type that some `JSON.parse` reads: a parsed record written back now gives the same text natively and in JavaScript, see [JSON](../language.md#json)).
