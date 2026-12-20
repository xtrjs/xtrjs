// Links libxtr_app.a, the library the XTR build phase writes into the products directory.
// The assembler directive leaves an LC_LINKER_OPTION (-lxtr_app) in the object file: neither the Podfile nor the
// project need flags or header paths, with CocoaPods (static pod) or in the app target (SwiftPM).
// The class makes -ObjC load this object from libXtr.a, and the linker option with it.
#import <Foundation/Foundation.h>

__asm__(".linker_option \"-lxtr_app\"");

@interface XtrAppLibraryLink : NSObject
@end

@implementation XtrAppLibraryLink
@end
