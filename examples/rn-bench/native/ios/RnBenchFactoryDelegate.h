// The benchmark's RCTReactNativeFactory delegate: installs global.__xtrOut. It has nothing to do with
// XTR (the Xtr pod installs global.__xtr on its own, without the app doing anything).
#import <UIKit/UIKit.h>

#if __has_include(<React_RCTAppDelegate/RCTDefaultReactNativeFactoryDelegate.h>)
#import <React_RCTAppDelegate/RCTDefaultReactNativeFactoryDelegate.h>
#else
#import <React-RCTAppDelegate/RCTDefaultReactNativeFactoryDelegate.h>
#endif

NS_ASSUME_NONNULL_BEGIN

@interface RnBenchFactoryDelegate : RCTDefaultReactNativeFactoryDelegate
@end

NS_ASSUME_NONNULL_END
