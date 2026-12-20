// Fixed part of the xtr package (not generated, and it does not change with the app's .xtr.ts files).
//
// In +load it registers the «Xtr» C++ TurboModule (cpp/XtrModule.h, shared with Android) in React Native's
// global module map (registerCxxModuleToGlobalModuleMap, CxxTurboModuleUtils.h), which RCTTurboModuleManager
// looks up when JS asks for a module. Each .xtr.ts production wrapper calls its synchronous install()
// when evaluated (src/transform.ts), which publishes global.__xtr in the calling runtime. It is the
// same path as Android (android/src/main/cpp/OnLoad.cpp): no swizzling and no private React Native methods.
//
// Kill switch: with NSUserDefaults XTRDisabled = YES (e.g. the launch argument
// `-XTRDisabled YES`) install() installs nothing and the bundle wrapper uses the JS implementation.
//
// Files of persisted stores (cpp/xtr_files.h): the folder is Library/Application Support/xtr-store, and while writes are
// queued the app asks iOS for background time, so a save that starts as the app goes to the background can finish.
#import <Foundation/Foundation.h>
#import <React/RCTUtils.h>
#import <UIKit/UIKit.h>

#include <ReactCommon/CxxTurboModuleUtils.h>

#include <memory>
#include <string>

#include "XtrModule.h"
#include "xtr_files.h"

namespace {

// Only touched on the main thread.
UIBackgroundTaskIdentifier filesTask = UIBackgroundTaskInvalid;

// cpp/xtr_files.h calls it (with its lock held, from the JS thread or the worker) when the queue gets work and when it is
// empty again; the main queue keeps the order. Without UIApplication (an extension) it does nothing.
void filesBusy(bool busy)
{
  dispatch_async(dispatch_get_main_queue(), ^{
    UIApplication *app = RCTSharedApplication();
    if (app == nil) return;
    if (busy && filesTask == UIBackgroundTaskInvalid) {
      __block UIBackgroundTaskIdentifier task = UIBackgroundTaskInvalid;
      task = [app beginBackgroundTaskWithName:@"xtr-store"
                            expirationHandler:^{
                              // Out of time: the write in progress may not finish, and the previous file stays whole.
                              if (filesTask == task) filesTask = UIBackgroundTaskInvalid;
                              [app endBackgroundTask:task];
                            }];
      filesTask = task;
    } else if (!busy && filesTask != UIBackgroundTaskInvalid) {
      [app endBackgroundTask:filesTask];
      filesTask = UIBackgroundTaskInvalid;
    }
  });
}

std::string filesDir()
{
  NSString *support = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject;
  return support == nil ? std::string() : std::string([[support stringByAppendingPathComponent:@"xtr-store"] fileSystemRepresentation]);
}

} // namespace

@interface XtrInstaller : NSObject
@end

@implementation XtrInstaller

+ (void)load
{
  facebook::react::registerCxxModuleToGlobalModuleMap(
      "Xtr", [](std::shared_ptr<facebook::react::CallInvoker> jsInvoker) -> std::shared_ptr<facebook::react::TurboModule> {
        xtr::files::configure({filesDir(), filesBusy});
        xtr::XtrModuleOptions options{
            [] { return static_cast<bool>([[NSUserDefaults standardUserDefaults] boolForKey:@"XTRDisabled"]); },
            [](const std::string &m) { NSLog(@"%s", m.c_str()); },
        };
        return std::make_shared<xtr::XtrModule>(std::move(jsInvoker), std::move(options));
      });
}

@end
