// libxtr_app.a without Rust (Debug builds, XTR_BUILD=never and slices with no Rust target): there is no
// registry and the installer does not publish global.__xtr, so the app uses JavaScript. See xtr-stub.sh.
#include <stddef.h>

#include "xtr_abi.h"

const XtrRegistry *xtr_registry(void) { return NULL; }
