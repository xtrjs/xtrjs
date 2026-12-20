// The JavaScript side of cpp/xtr_files.h: the object `Xtr.files()` returns to xtrjs/store (store/files.cjs), with the
// same shape and the same errors as the in-memory one store/files.cjs uses in Node, Jest and Vitest:
//   kind: 'native'
//   read(name): ArrayBuffer | null            write(name, body: ArrayBuffer): ticket
//   wait(ticket): void (throws its error)     failed(name): string | null
//   keep(name): string                        crc32c(buffer: ArrayBuffer, from, to): number
//   units(strings): { ends: Uint32Array; units: Uint16Array }
//   strings(ends: Uint32Array, units: Uint16Array | Uint8Array): string[]
#pragma once

#include <jsi/jsi.h>

namespace xtr::files {

/** A new files object for `rt`, or null if the process has no folder (configure() was not called). */
facebook::jsi::Value object(facebook::jsi::Runtime &rt);

} // namespace xtr::files
