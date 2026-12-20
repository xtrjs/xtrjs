# The store file format

`persist(store, { name })` keeps a store in one binary file. Two programs write and read it: the JavaScript twin
(`packages/xtrjs/store/format.cjs`, in Debug, Jest, Vitest and a JavaScript-only update of a Release app) and the Rust
code the compiler generates for each store class (Release). **Both write exactly the same bytes for the same state, and
each reads the other's files with the same result.** This page is the specification for both: the types, the bytes of
every type, one file annotated byte by byte, the writer's rules, the reader's checks in their order and the
compatibility rules. It is meant to be enough to write the Rust side without reading the twin. The tests are
`tests/store-format.test.ts`; the reference files `tests/fixtures/store-format/*.xtrs` must never change, and
`hand.xtrs` was written by hand from this page, not by the writer.

Format version: **1**.

## The shape of a store

The compiler describes each store field with a `Shape`; the file stores the same description, so that another version
of the app can read it.

```ts
type RecordShape = { record: readonly (readonly [name: string, type: Shape])[] }; // fields in declaration order, at least one

type Shape =
  | 'i32' | 'f64' | 'bool' | 'string' | 'date'                // number is 'f64'; boolean is 'bool'; Date is 'date'
  | { oneOf: readonly string[] }                              // a union of string literals, or a string enum
  | { oneOf: readonly number[] }                              // a union of number literals
  | { oneOf: readonly boolean[] }                             // the literal type true, or false
  | { enum: readonly (readonly [name: string, value: number])[] } // a numeric enum: its members, in declaration order
  | { optional: Shape; absent: 'undefined' | 'null' | 'both' } // T | undefined, T | null, T | null | undefined
  | RecordShape                                               // a record (type alias or interface), also derived ones
  | { tuple: readonly Shape[] }                               // [A, B, …], at least one element
  | { array: Shape }                                          // Array<T>, T[], ReadonlyArray<T>
  | { typed: 'Int8Array' | 'Uint8Array' | 'Uint8ClampedArray' | 'Int16Array' | 'Uint16Array'
           | 'Int32Array' | 'Uint32Array' | 'Float32Array' | 'Float64Array' }
  | { map: Shape; to: Shape }                                 // Map<K, V>
  | { set: Shape }                                            // Set<T>
  | { union: string; variants: readonly RecordShape[] }       // a discriminated union: the tag field's name, its records
  | { table: string; row: RecordShape }                       // Table<T> keyed by that field; only a field of the store
  | { no: string };                                           // a type that cannot be saved, and why

type StoreShape = Record<string, Shape>;                      // by field name, in the order of Object.keys
```

Rules the compiler follows, and that `encode` and `decode` check (a `TypeError` that names the field, `[xtr] persist:
<path>: …`, never a file problem):

- `oneOf` has at least one value, all of one primitive type, none repeated (`===`); a number `oneOf` has no `NaN` and no
  `-0`. It is closed: a value is one of its values. A string `enum` is a `oneOf` of its values (matched by value, like
  a union of string literals); a single literal (`kind: 'stop'`) is a `oneOf` of one value. `boolean` itself is
  `'bool'`, not `oneOf`.
- `enum` is a numeric enum: at least one member, distinct names, each value a number that is not `-0` (two names may
  have one value: `enum E { A = 1, B = 1 }`; a value may be `NaN`). It is open: a value of the type is any number, as
  TypeScript allows. **The compiler gives every member's name and its computed value, in declaration order**
  (`enum E { A, B = 5, C }` is `{ enum: [['A', 0], ['B', 5], ['C', 6]] }`), also for members with computed
  initializers. A union of number literals stays a `oneOf`; a `const enum` is an `enum` too.
- `optional` is never directly inside another `optional`: `(T | null) | undefined` is `absent: 'both'`.
- A record and a tuple have at least one field; record field names are distinct; `__proto__` is an ordinary name.
- A `map` key and a `set` element are `'i32'`, `'f64'`, `'bool'`, `'string'`, a `oneOf` or an `enum`.
- A `union` has at least one variant; each variant is a record with a field named by `union` whose type is a `oneOf` of
  exactly one value or an `enum` of exactly one member (`{ dir: Dir.Up }` is `['dir', { enum: [['Up', 0]] }]`); the tags
  are distinct, all `oneOf` of one primitive type or all `enum`.
- A `table` is only a field of the store; its key names a field of `row` whose type is exactly `'i32'` or `'string'`.
- **Depth.** A type is at most **64 levels** deep. A type with no inner type (`'i32'`, a `oneOf`, an `enum`, a `typed`)
  is 1 level; every inner type is one level below the type that holds it: the element of an `array`, `set` or
  `optional`, each element of a `tuple`, the key and the value of a `map`, each field of a record, each variant record
  of a `union` and the row of a `table`. A store field is at level 1. So `{ array: { array: 'i32' } }` has 3 levels,
  `{ record: [['a', { record: [['b', 'i32']] }]] }` has 3 (record, record, `i32`), and `'i32'` inside 63 arrays, or
  inside 63 records, has 64 and is the deepest allowed; inside 64 is an error in the app and damage in a file. The
  file's schema counts the same way.
- **Recursive types are not supported**: the language already rejects a record that contains itself
  ([TSN045](errors/TSN045.md)), so a store never has one; a `Shape` object that contains itself is reported as nested
  too deep.

### How the compiler builds a shape

The same store has the same shape in every build, whatever other files are compiled with it and in whatever order:

- **Literals.** A `oneOf`'s values are sorted: strings by UTF-16 code unit, numbers ascending, `false` before `true`. A
  number literal that is `NaN` cannot be a `oneOf` value: its type is `{ no }`. `Infinity` and `-Infinity` are values
  like any other.
- **Enums.** Members in declaration order, aliases included (`enum E { A, B = 0 }` is `[['A', 0], ['B', 0]]`). A member
  of a numeric enum is never saved by its value alone: a type whose values are members of one enum is that `enum`, and
  a type that mixes them with numbers or with members of another enum (`1 | D.A`, `D.A | E.X`), wherever it is (a field,
  a record's field, an array's element, a `Map` key or value, a `Set` element, inside an `optional`), is `{ no }`: after
  the enum is renumbered, a saved member would load as another one.
- **Union tags.** The tag is the field that tells the variants apart with values of one kind (all members of one numeric
  enum, or none); when several fields do, the first of their names by UTF-16 code unit. If only fields that mix members
  of a numeric enum with numbers or with another enum's members tell them apart, the union is `{ no }`, for the same
  reason as above. Adding a variant can change which fields tell them apart, and so the tag: a file saved with the old
  tag is then incompatible with the new shape. A tag written with an enum member is an `enum` of one member: the first
  member, in declaration order, with that value (`enum Dir { Down = 5, Back = 5 }`: `{ dir: Dir.Back }` is
  `[['Down', 5]]`).
- **Variants.** In the order of their tag's value, as `oneOf` values are sorted (an `enum` tag by its value, `NaN` last).
- **Fields without an annotation.** A store field declared without a type has the base type of its value, the one the
  language gives it: `readonly #limit = 5` is `'f64'` and `#name = ''` is `'string'`, never a `oneOf` of that value, so
  changing the constant does not change the shape. An annotation with a literal type (`#v: 1 = 1`) keeps it.

### Types that are `{ no }`

The compiler gives `{ no: reason }` for a field type that cannot be saved; `persist` (and `encode`, `decode`) throw
`[xtr] persist: <field> cannot be saved: <reason>`. Everything the language allows in a store field and that is plain
data has a shape. These do not:

| type | reason to give |
|---|---|
| a function or a closure | `a function` |
| an instance of a class (also another store, an error class) | `a class instance` |
| `Intl.NumberFormat`, `Intl.DateTimeFormat`, `Intl.Collator` | `an Intl object` |
| a type the compiler cannot describe for any other reason | its own words |

Anything with one of these inside (an array of functions, a record with an `Intl` field) is `{ no }` too, at the place
where it is. Such a field has to be declared `Transient<T>`.

## Layout

Every number is little-endian. No integer has a variable size. Every column starts at a multiple of 8 bytes from the
start of the file, so Rust reads it with normal loads and JavaScript sees it as a typed array over the same
`ArrayBuffer`, without copying.

```
header (24 bytes in version 1)
  0  "XTRS"            58 54 52 53
  4  u32 checksum      CRC-32C (Castagnoli, reflected polynomial 0x82F63B78) of bytes 8 to the end of the file
  8  u16 version       1
  10 u16 header size   24; a reader skips the bytes from 24 to this size
  12 u32 required      flags a reader must understand to read the file: 0
  16 u32 optional      flags a reader may ignore: 0
  20 u32 file size     the size of the whole file
schema (at the header size)
  the store's fields   u32 F, then F × (text name, u32 T, T bytes: the field's type)
  zero bytes up to a multiple of 8
data: the store's F fields, in the order of the schema, each in a field block with n = 1
```

A **field block** holds one field's data, for a store field and for a record field alike:

```
u32 L      bytes of the columns that follow (a multiple of 8)
u32 flags  0
L bytes    the field's columns
```

**What stays the same in every version: the magic at 0 and the version at 8.** A reader checks the version first, so a
later version may change anything else, the checksum included, and an older reader still reads its files as *newer*.
Room for later versions without a new version number:

- **Required flags** (offset 12): a bit this version does not know makes the file *newer*. Bit 0 is reserved for
  compression and bit 1 for encryption of the data; version 1 knows no bit.
- **Optional flags** (offset 16): ignored by a reader that does not know them.
- **Header size** (offset 10): a later header can be longer (a multiple of 8, at least 24); a reader skips what it does
  not know.
- **Every field, of the store or of a record, has the length of its type and of its data** (`T` and the block's `L`).
  A field whose type has something this version does not know (a type tag, a literal's primitive, a typed array kind)
  is *newer* only when the app reads it; when the app does not have that field, it is skipped by its lengths.
- **Field flags**: a bit that is not 0 makes the field *newer* when the app reads it; a skipped field's flags are not
  looked at.
- **Column encodings** (below): an encoding the reader does not know is *newer* in a column it reads.

### The schema

A **text** is `u32 k` and then `k` UTF-16 code units of 2 bytes each (lone surrogates allowed). **Fields** are `u32 k`
and then k × (text name, `u32 T`, the field's type in exactly T bytes). A **type** is one tag byte and what that tag
needs:

| tag | type | then |
|---|---|---|
| 1 | `i32` | |
| 2 | `f64` | |
| 3 | `bool` | |
| 4 | `string` | |
| 5 | `date` | |
| 6 | `oneOf` | `u8` primitive (4 string, 2 f64, 3 bool) · `u32 k` · k values: a text, 8 bytes of an f64, or one byte 0/1 |
| 7 | `optional` | `u8` absent (1 `undefined`, 2 `null`, 3 both) · the inner type |
| 8 | record | its fields |
| 9 | tuple | `u32 k` · k types |
| 10 | array | the element type |
| 11 | typed array | `u8` kind: 1 Int8, 2 Uint8, 3 Uint8Clamped, 4 Int16, 5 Uint16, 6 Int32, 7 Uint32, 8 Float32, 9 Float64 |
| 12 | `Map` | the key type · the value type |
| 13 | `Set` | the element type |
| 14 | union | text: the tag field · `u32 k` · k records (tag 8 and its fields), each with its tag field |
| 15 | table | text: the key field · the row record (tag 8 and its fields) |
| 16 | `enum` | `u32 k` · k × (text name, 8 bytes of an f64 value) |

The schema is the app's `Shape`, field by field, values, members and variants in the order the shape gives them.

### Columns

A **column** is an 8-byte header and its payload:

```
u32 C      payload bytes
u8  enc    0, except text columns: 1 Latin-1, 2 UTF-16
3 × 0
C bytes    payload
zero bytes up to a multiple of 8
```

A type at a place with **n values** (a store field has n = 1; the elements of the arrays below have their total count)
writes these columns and blocks, in this order:

| type | columns |
|---|---|
| `i32` | n × i32 |
| `f64` | n × f64 |
| `bool` | a bitmap: ⌈n / 8⌉ bytes; value i is bit `1 << (i & 7)` of byte `i >> 3`; the unused bits are 0 |
| `string` | enc 1 or 2: n × u32 *ends* (the units of strings 0..i together), then the units: 1 byte each (enc 1) or 2 (enc 2) |
| `date` | n × f64, the time values (`getTime()`) |
| `oneOf` | by value: the column of its primitive (`string`, `f64` or `bool`) |
| `enum` | n × f64, the values |
| `optional` | a bitmap of the present values; with `absent: both`, a second bitmap with 1 for `null` (0 for `undefined` and for present values); then the inner type with m = the number of present values, in order |
| record | for each field, in the order of the record, a **field block** with that field's columns for n values |
| tuple | each element's columns in order, each with n values |
| array | n × u32 ends (elements of arrays 0..i together); then the element type with m = the last end (0 if n = 0) |
| typed array | n × u32 ends; then one column of the m elements, raw, of the array's width |
| `Map` | n × u32 ends; the key type with m values; the value type with m values (entries in the map's order) |
| `Set` | n × u32 ends; the element type with m values |
| union | n × u32: the number of each value's variant, in the order of the schema; then, for each variant in order, its record **without the tag field**, with as many values as there are of that variant, in order (a variant with only its tag has nothing) |
| table | n × u32 ends (n is 1: the number of rows); then the row record with one value per row, in the table's order |

Every type gives each of its n values at least one bit of its first column, so **a field block of n values holds at
least ⌈n / 8⌉ bytes**. A reader relies on this when it skips a field (and a later version must keep it).

## A file, byte by byte

<!-- small.xtrs -->
`tests/fixtures/store-format/small.xtrs`, 264 bytes: the store

```ts
{ n: 'i32', tags: { array: { optional: 'string', absent: 'undefined' } }, t: { table: 'id', row: { record: [['id', 'i32'], ['ok', 'bool']] } } }
```

with `n = 7`, `tags = ['é', undefined]` and one row `{ id: 3, ok: true }`. The test reads this listing and compares it
with the file.

```
offset  bytes                                     meaning
0x00    58 54 52 53                               # "XTRS"
0x04    4d ae ab f8                               # CRC-32C of 0x08..0x108 = 0xF8ABAE4D
0x08    01 00                                     # version 1
0x0a    18 00                                     # header size 24
0x0c    00 00 00 00                               # required flags 0
0x10    00 00 00 00                               # optional flags 0
0x14    08 01 00 00                               # the file has 264 bytes
        -- schema --
0x18    03 00 00 00                               # 3 fields
0x1c    01 00 00 00 6e 00                         # "n"
0x22    01 00 00 00                               # its type: 1 byte
0x26    01                                        # i32
0x27    04 00 00 00 74 00 61 00 67 00 73 00       # "tags"
0x33    04 00 00 00                               # its type: 4 bytes
0x37    0a                                        # array of
0x38    07 01                                     # optional, absent: undefined, of
0x3a    04                                        # string
0x3b    01 00 00 00 74 00                         # "t"
0x41    28 00 00 00                               # its type: 40 bytes
0x45    0f                                        # table
0x46    02 00 00 00 69 00 64 00                   # key "id"
0x4e    08 02 00 00 00                            # record of 2 fields
0x53    02 00 00 00 69 00 64 00                   # "id"
0x5b    01 00 00 00 01                            # its type: 1 byte, i32
0x60    02 00 00 00 6f 00 6b 00                   # "ok"
0x68    01 00 00 00 03                            # its type: 1 byte, bool
0x6d    00 00 00                                  # zeros up to 0x70
        -- field n --
0x70    10 00 00 00 00 00 00 00                   # field block: 16 bytes of columns; flags 0
0x78    04 00 00 00 00 00 00 00                   # column: 4 bytes, enc 0
0x80    07 00 00 00 00 00 00 00                   # 7, and 4 zeros of padding
        -- field tags --
0x88    30 00 00 00 00 00 00 00                   # field block: 48 bytes
0x90    04 00 00 00 00 00 00 00                   # column: 4 bytes (the array's ends)
0x98    02 00 00 00 00 00 00 00                   # ends [2]: one array of 2 elements
0xa0    01 00 00 00 00 00 00 00                   # column: 1 byte (presence of the 2 elements)
0xa8    01 00 00 00 00 00 00 00                   # bit 0 set: element 0 present, element 1 undefined
0xb0    05 00 00 00 01 00 00 00                   # column: 5 bytes, enc 1 (Latin-1), the 1 present string
0xb8    01 00 00 00 e9 00 00 00                   # ends [1]; unit 0xE9 'é'; padding
        -- field t --
0xc0    40 00 00 00 00 00 00 00                   # field block: 64 bytes
0xc8    04 00 00 00 00 00 00 00                   # column: 4 bytes (the table's ends)
0xd0    01 00 00 00 00 00 00 00                   # 1 row
0xd8    10 00 00 00 00 00 00 00                   # field block of the row's id: 16 bytes
0xe0    04 00 00 00 00 00 00 00                   # column: 4 bytes
0xe8    03 00 00 00 00 00 00 00                   # 3
0xf0    10 00 00 00 00 00 00 00                   # field block of the row's ok: 16 bytes
0xf8    01 00 00 00 00 00 00 00                   # column: 1 byte
0x100   01 00 00 00 00 00 00 00                   # true; the end of the file at 0x108
```

## The writer's rules

The same state gives the same bytes, in any engine and in Rust:

1. **Order.** Store fields in the order of the shape (`Object.keys`); record fields, tuple elements, `oneOf` values,
   `enum` members and union variants in the shape's order. Array elements, `Map` entries and `Set` elements in their
   iteration order; table rows in the table's order. A union writes its variants' records in the order of the
   variants, each with its values in the order they appear.
2. **Zeros.** Every padding byte, reserved byte and unused bitmap bit is 0. All flags are 0; the header size is 24.
3. **Numbers.** `f64` columns, `date` columns, `enum` columns and Float64Array elements write every NaN as
   `0x7FF8000000000000` (bytes `00 00 00 00 00 00 f8 7f`), whatever its payload; Float32Array writes every NaN as
   `0x7FC00000`. **`-0` is written as `+0`** in a `Map` key, a `Set` element, a number `oneOf` and an `enum` (a key is
   compared with SameValueZero, and a literal or member is never `-0`, so these places hold only one zero; engines
   differ in which zero they keep in a `Map` or `Set`). Everywhere else `-0` is kept: an `f64`, a typed array element
   (a `date` value is never −0). An `i32` has no `-0`: it is written as 0. Other values are their IEEE bits. A `date` is
   its time value, NaN for an invalid date.
4. **Text.** A text column is Latin-1 (enc 1, one byte per unit) when **every** code unit of the column is below 256,
   an empty column included; otherwise UTF-16 (enc 2), unit for unit, lone surrogates included. Never UTF-8.
5. **Optional.** `undefined` and `null` are absent; for `absent: 'undefined'` a `null` is an error, and the reverse.
6. **Records.** A record value is a plain object: its prototype is `Object.prototype` or `null` (a frozen object is
   fine). An array, a `Map`, a `Date`, a class instance or anything else is an error, `<path> must be a record (a plain
   object)`.
7. **Tables.** The twin passes a table as its `Map` from key to row, or as an array of rows; either way the rows in
   order. In a `Map`, every row's key field must be its key (`row[key] === mapKey`), otherwise `<path>: the row at key
   k has <key> v`; in an array, a key that repeats is `<path>: the key k is repeated`.
8. **Checksum.** The CRC-32C of bytes 8 to the end, written last.
9. **Values that do not match the shape are errors, never written** (`TypeError`, `[xtr] persist: <path> must be …`,
   where the path is like `items[].name`): an `i32` that is not an integer in range, a value that is not of the
   primitive type (an `enum` value is any number), a `oneOf` value that is not one of the values, a union value whose
   tag is not a variant, a tuple of another length. A value that contains itself is reported as `[xtr] persist:
   <field> contains a cycle`. Two fields that hold the same array or record are written as two copies, and read back as
   two.
10. **Sizes.** A column, a field block or the whole file past 2^32 − 1 bytes is a `RangeError`. Compute every size and
    offset in 64 bits (or exactly, as JavaScript numbers do): a u32 count times 8 does not fit in 32 bits.

## Reading

`decode(shape, file)` gives one of:

- `{ ok }`: the fields the file has and the app has, as the app's types, in the app's field order. A table is a `Map`
  from key to row, in order, each row a frozen object with the app's fields in declaration order (what the twin's
  `Table` keeps). Other records are plain objects; arrays, maps, sets, dates and typed arrays are new objects. A field
  of the app that the file does not have is left out: it keeps its constructor value.
- `{ cause: 'incompatible', detail, old }`: the file is sound but cannot be read as the app's types. `old` is every
  field of the file with the file's types, as ordinary values, tables as arrays of rows; a field (of the store or of a
  record) whose type is unknown to this version is left out of `old`.
- `{ cause: 'damaged', detail }` and `{ cause: 'newer', detail }`, without `old`.

`detail` is English text for the developer, such as `items[].price: f64 in the file, i32 in the app`. **Rust only has
to decide `ok` or the cause**: when Rust does not give `ok`, the twin decodes the same bytes for `detail` and `old`.
So the causes must agree exactly, and a file with several problems must give the same cause in both: the steps below
are the one order in which every check is made, and **the first problem found decides the cause**. The texts only
matter in the twin.

### What a reader accepts that a writer never writes

A reader accepts any NaN payload in any f64 or f32 (and gives it as NaN), and accepts a UTF-16 text column (enc 2)
whose units are all below 256, an empty one included. It accepts a header longer than 24 bytes and optional flags that
are not 0. A `-0` where the writer writes `+0` is read as `+0` (and Rust must give `+0` too: a `Map` or `Set` built
with `set`/`add` keeps `+0` in every engine, while `new Set(array)` keeps `-0` in Hermes).

### The steps

1. **Magic.** Shorter than 10 bytes, or not `XTRS`: damaged.
2. **Version** (u16 at 8): above 1, **newer**, and nothing else is read.
3. **Checksum**: the CRC-32C of bytes 8 to the end not equal to the u32 at 4: damaged.
4. **Header.** Version 0: damaged. Shorter than 24 bytes: damaged. A required flag that is not 0: **newer**. The file
   size at 20 not the size of the file: damaged. A header size below 24, not a multiple of 8 or past the end: damaged.
5. **Schema.** The store's fields are read at the header size, as described in [Reading a type](#reading-a-type), every
   field's type included, also of fields the app does not have: any damage in the schema is damaged. A field whose
   type has something unknown is not a problem yet: its type is *unknown*. Then the padding up to a multiple of 8
   must be zeros: damaged otherwise.
6. **Store field blocks.** From the end of the padding, one block per store field: each with 8 bytes for its header,
   `L` a multiple of 8 and within the file; the last block must end exactly at the end of the file. Damaged otherwise.
   Their flags are not looked at here.
7. **Compatibility of the types**: the store fields the app has and the file has, in the **app's** field order, each
   compared as in [Compatibility](#compatibility), depth first in the order given there. The first problem decides:
   a file type that is unknown where the app has the field is **newer**; any other problem is incompatible and leads
   to step 9.
8. **Values.** The store fields that the app has, in the **file's** order, each read as in
   [Reading the data](#reading-the-data) (the blocks of the other store fields are not read). A problem that makes the
   file incompatible leads to step 9; damaged or newer is the result. When every field is read, the result is `ok`.
9. **Old data.** When step 7 or 8 found the file incompatible, every store field is read again with the file's own
   types, in the file's order, as in [Reading the data](#reading-the-data) with the app's types equal to the file's:
   a store field or record field whose type is unknown is skipped (and left out of `old`). If that finds damage the
   result is **damaged**; if it finds a newer field flag or column encoding, **newer**; otherwise **incompatible**, with
   the detail of the problem found in step 7 or 8 and the old data. So a file that is incompatible and damaged
   anywhere in its data is damaged; damage in the schema was already found in step 5, also in a field the app lacks.

A file that is damaged only inside the blocks of fields the app no longer has, and is otherwise compatible, reads as
`ok` (the checksum matched, so this needs a hostile file).

### Reading a type

Types are read in byte order. Each check is made **as soon as the bytes it needs are read**, except the checks marked
*after*, which compare a type's parts and are made **once its last inner type has been read**. A type at level > 64 is
damaged before its tag byte is read. Reading past the end of the bytes a type has (its field's `T`, or the schema)
is damaged at that read. Every count of things is checked against the bytes left before anything is built, with the
least bytes each takes: fields 9 (text 4, `T` 4, a tag 1), enum members 12, values, types and variants 1, text units 2.

| tag | checks, in order |
|---|---|
| unknown tag | **newer** |
| 1–5 | none |
| 6 `oneOf` | the primitive: not 2, 3 or 4 is **newer**; the count; each value as read (a boolean byte above 1 is damaged); *after*: at least one value, no `NaN` or `-0` among numbers, no repeated value |
| 7 `optional` | the absent byte: not 1, 2 or 3 is damaged; the inner type; *after*: the inner type is not an optional |
| 8 record | its fields (below: the count, at least 1, then each field); *after*: distinct names |
| 9 tuple | the count, at least 1; the types |
| 10 array, 13 `Set` | the element type; *after* (`Set`): the element type is a key type |
| 11 typed array | the kind: not 1–9 is **newer** |
| 12 `Map` | the key type; the value type; *after*: the key type is a key type |
| 14 union | the tag field's name; the count, at least 1; each variant: its tag byte must be 8, then its fields; *after*: a variant whose tag field's type is unknown makes the union unknown (**newer**); then each variant has the tag field with one `oneOf` value or one `enum` member, all of one kind, the tag values distinct |
| 15 table | at a level other than 1 (a store field): damaged, before anything else; the key field's name; the row's tag byte must be 8, then its fields; *after*: a key field whose type is unknown makes the table unknown (**newer**); then the key field is a field of type `i32` or `string` |
| 16 `enum` | the count; each member's name and value; *after*: at least one member, distinct names, no `-0` value |

**Fields** (of a record or of the store): the count; then for each field, its name, its `T` (0 is damaged; past the
bytes left is damaged) and its type, read within exactly those T bytes. A **newer** problem while reading the field's
type stops there: the field's type is *unknown* and reading continues after its T bytes. The type must fill exactly
its T bytes: damaged otherwise. Then, **once every field has been read** (the last field's type included, known or
unknown), the names must be distinct: damaged otherwise. This holds for the store's fields (so a repeated store field
name is found after every store field's type, and damage in a later type is found first) and for a record's fields
alike. So a newer problem never leaves a field: inside a field it only makes that field unknown, and damage anywhere in
the schema is damaged.

### Reading the data

A type's data is read in the order its columns and blocks are written ([Columns](#columns)), with these checks:

- **A field block** (of the store, step 6; of a record, here): 8 bytes for its header within the enclosing block; `L`
  a multiple of 8 within the enclosing block. A field the app does not read (it does not have it, or reading the old
  data and its type is unknown) is **skipped**: its block must hold at least ⌈n / 8⌉ bytes for its record's n values
  (damaged otherwise), and nothing else in it is looked at: not its flags, columns or values. A field the app reads:
  its flags not 0 is **newer**; then its columns; then the block must end exactly after them (damaged otherwise).
- **A column**, in this order: 8 bytes for its header within the block; its 3 reserved bytes zero; `C` within the
  block; its padding zero; its encoding (0, or 1 or 2 for a text column), another value is **newer**; then its size
  exactly what its count needs (4n, 8n, ⌈n/8⌉, or for text 4n + units × width) before any value is built. Damaged
  otherwise.
- **The values of a column**, right after its header, before the next column, in two passes. First the damage checks,
  for **every** value of the column: ends never go back (and a text column's last end equals its units); unused bitmap
  bits are 0; a `null` bit is never set for a present value; a union variant number is below the number of variants; a
  `date` is NaN or an integer within ±8.64e15 and not −0; a `oneOf` value that is not among the file's own values.
  Then, only if none failed, the conversions of [Compatibility](#compatibility) that look at values, value by value: a
  `oneOf` or `enum` value the app cannot take is incompatible. So the cause never depends on the order of the values
  in a column. A union value of a variant the app does not have is incompatible, checked when that variant's record is
  reached (after the earlier variants' records are read, in the order of the variants).
- **After the whole `Map` or `Set` column** (its key and value columns read), again in two passes over every `Map` or
  `Set` of the column: first a key repeated among the file's values (SameValueZero, `-0` read as `+0`) in any of them is
  damaged; then a key repeated among the values converted to the app's type in any of them is incompatible (`two keys
  of the file are one key in the app`). The only conversion that can merge
  two keys is an `enum` read as another `enum` by member name (members that had different values and have one value in
  the app); every other conversion keeps distinct keys distinct.
- **After the whole table** (its row record read): a repeated key is damaged. A table's key is never converted (it is
  an `i32` or `string` in both), so keys cannot merge.

**No allocation is larger than what the file holds.** Every count is checked against the bytes left before anything is
built (schema counts as above, column sizes against their counts, and a skipped block against its record's count), so
the values a reader builds are the values the bytes describe: a few megabytes of `Array<{ b: boolean }>` can describe
hundreds of millions of records (one bit each), and a reader builds them, but never more than that.

## Compatibility

Types are compared before any value is read, at any depth: store fields and record fields by name (the order does not
matter), tuple elements by position, union variants by tag. This is the whole list of what is compatible; any other
difference is incompatible.

| file | app | result |
|---|---|---|
| a field of the store that the file does not have | | left out: the constructor value |
| a record field that the file does not have, typed `T \| undefined` or `T \| null \| undefined` | | `undefined` |
| a record field that the file does not have, of any other type | | incompatible (`a new required field`) |
| a field (store or record) that the app does not have | | skipped; not in `ok` |
| a field (store or record) whose type is unknown, that the app has | | **newer** |
| `T` or an optional form of `T` | an optional form of `T` (or `T`) that admits every absent value of the file's | converts: see below |
| `i32` | `f64` | converts, also as a `Map` key or `Set` element and inside anything |
| `oneOf` | `oneOf` of the same primitive | compatible; values are checked as they are read (below) |
| a number `oneOf` or `enum` | a number `oneOf` or `enum` | compatible; values are checked as they are read (below) |
| union on the same tag field, tags of the same primitive | | variants matched (below); a file variant the app has: its record compared as a record (without the tag); a file variant the app does not have: incompatible if a value uses it |
| table | table with the same key field | the rows compared as records |
| a type and the same type | | compatible, comparing what is inside |
| anything else | | incompatible: another primitive, `f64` to `i32`, an optional form to a narrower one, another typed array kind, a tuple of another length, an array to a `Set`, a `oneOf` or `enum` to its primitive and back, a number `oneOf` to a string one, another table key, another union tag field |

**The order of the comparison** (step 7; the first problem decides): an unknown file type first (newer); then optional
forms (the absent values, then the inner types); then the kind of type; then, inside: a record's fields in the
**app's** order (a missing one checked at its place); a tuple's length, then its elements in order; a `Map`'s key, then
its value; a union's tag field and tag primitive, then the file's variants in the file's order, each that the app has
compared as a record; a table's key field, then its row.

**Optional forms.** Give each form the absent values it admits: `T` none, `T | undefined` {undefined}, `T | null`
{null}, `T | null | undefined` {undefined, null}. The file's form converts to the app's when the app's admits every
absent value the file's does, and the inner types are compatible. So `T` converts to all three optional forms, `T |
undefined` and `T | null` to `T | null | undefined`; an optional form to `T`, `T | null | undefined` to a one-absent
form, and `T | undefined` to `T | null` (and back) are incompatible. Absent values keep what they were.

**Values of a `oneOf` (string, boolean or number) read as a `oneOf`.** By value (`===`): a value the app has is read; a
value the file's type has and the app's does not is incompatible (`'walk' is in the file and not in the app`). A string
`enum` is a string `oneOf`, so it is matched by value too: renaming a member keeps its value, changing a value removes
one and adds another.

**Values of a numeric `enum` read as an `enum`: by member name.** Values are compared with SameValueZero (`NaN` equals
`NaN`, so a `NaN` member matches a `NaN` value; `-0` was read as `+0`). For each value in the file, take the file's
members with that value (one, or several aliases):

- None (the value was not a member: an enum holds any number): it is read as it is, unless the app's enum has a member
  with that value, which is incompatible (`7 was not a member in the file and is S in the app`).
- Otherwise look up their names in the app. No name is left: incompatible (`B is in the file and not in the app`).
  The names left have one value in the app: the value is read as that value, so a member that moved (`enum { A, B }` to
  `enum { A, X, B }`) keeps its meaning. They have different values: incompatible (`the members A and B had one value
  in the file and have different values in the app`).

As `Map` keys or `Set` elements, two members that the app gives one value can merge two keys: see
[Reading the data](#reading-the-data).

**Values of a number `oneOf` read as an `enum`**: by value, every value kept (an enum holds any number). **Values of an
`enum` read as a number `oneOf`**: by value; a value the `oneOf` does not have is incompatible.

**Union variants.** The two unions must have the same tag field and tags of the same primitive (string, boolean, or
number, where number `oneOf` and `enum` tags count as one). When both are tagged by `enum` members, the variants are
matched by the member's name, and the value read is the app's; otherwise by the tag's value.

Both directions follow the same rules, so going back to an older version of the app is as safe as going forward: what
the older app cannot represent (a value of a newer union member or enum member, an optional that it has as required, an
`f64` it has as `i32`) is incompatible, never read wrong. Renaming a field is removing one field and adding another.

## Limits

- 64 levels in a shape or a schema ([Depth](#the-shape-of-a-store)).
- Counts and lengths are u32: at most 2^32 − 1 values in one column, and a file of at most 4 GiB − 1 bytes.
- Little-endian machines only (every phone and Mac); the twin throws on a big-endian one.

## The JavaScript twin

`packages/xtrjs/store/format.cjs`, internal (not in the package's `exports`; `store/index.cjs` requires it):

```ts
encode(shape: StoreShape, state: Record<string, unknown>, helpers?: Helpers): ArrayBuffer;
decode(shape: StoreShape, file: ArrayBuffer, helpers?: Helpers):
  | { ok: Record<string, unknown> }
  | { cause: 'damaged' | 'incompatible' | 'newer'; detail: string; old?: Record<string, unknown> };
type Helpers = {
  crc32c(b: ArrayBuffer, from: number, to: number): number;
  units(s: string[]): { ends: Uint32Array; units: Uint16Array };
  strings(ends: Uint32Array, units: Uint16Array | Uint8Array): string[];
};
```

`helpers` defaults to `store/bytes.cjs`, the same three functions in plain JavaScript; the native module `Xtr` gives
faster ones with the same results. `strings` is only called with ends and units that were checked first. To decide
Latin-1 the writer looks for a unit above 255 in the column's strings joined at most 2^20 units at a time, so a column
of any size is fine.

Measured on the Mac (Apple M1 Pro), Hermes 260318099.0.5, `hermesc -O` bytecode, the medians of 7 runs in one process, taking
the best of 6 such processes because the machine was busy,
with 100 000 rows `{ id: i32; name: string; price: f64; category: i32 }` (ASCII names of 8–20 characters), a 3.4 MB
file:

| ms | this twin, JavaScript helpers | without the CRC (done natively) | the spike's twin |
|---|---|---|---|
| encode | 208 | 141 | 136 (without the CRC) |
| CRC-32C in JavaScript | 66 | | 68 |
| decode | 154 | 87 | 119 (with the CRC) |

“This twin” is the JavaScript implementation of the format; “the spike” is the earlier prototype written to try the
format out.

Encoding is mostly reading each code unit (`charCodeAt`: ~85–95 ms, which the native `units` removes). Decoding is
mostly making the strings (~30 ms) and the rows (~35 ms: a generic loop over the fields; an object literal per row
type, which the compiler could emit, takes ~15 ms).
